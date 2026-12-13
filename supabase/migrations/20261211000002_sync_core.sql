-- Sync core (P2-M1). Every row has ONE writer device; the cloud keeps the latest state per row.
-- Devices never hold the service-role key: the `sync-*` Edge Functions call the functions below.
-- Business data is NEVER readable by admins (no admin policy here): only the owning owner.

create sequence public.sync_seq;

create table public.sync_rows (
  server_seq bigint primary key default nextval('public.sync_seq'),
  owner_id   uuid not null references public.owners (id) on delete restrict,
  store_id   uuid not null references public.stores (id) on delete restrict,
  table_name text not null,
  row_id     text not null check (char_length(row_id) between 1 and 64),
  device_id  text not null check (char_length(device_id) between 1 and 64),
  op         text not null check (op in ('insert', 'update', 'delete')),
  payload    jsonb not null,
  outbox_id  text not null,
  received_at timestamptz not null default now(),
  unique (store_id, table_name, row_id)
);
create index sync_rows_pull_idx on public.sync_rows (store_id, server_seq);
create index sync_rows_table_idx on public.sync_rows (store_id, table_name);

-- Idempotency: an outbox id that was applied once is never applied again.
create table public.sync_applied (
  outbox_id  text not null,
  store_id   uuid not null references public.stores (id) on delete cascade,
  applied_at timestamptz not null default now(),
  primary key (store_id, outbox_id)
);

create table public.store_devices (
  store_id   uuid not null references public.stores (id) on delete cascade,
  device_id  text not null,
  first_seen timestamptz not null default now(),
  last_seen  timestamptz not null default now(),
  primary key (store_id, device_id)
);

-- Cloud -> desktop commands (owner phone app queues them; the desktop applies and acknowledges).
create table public.store_commands (
  id        uuid primary key default gen_random_uuid(),
  owner_id  uuid not null references public.owners (id) on delete restrict,
  store_id  uuid not null references public.stores (id) on delete cascade,
  kind      text not null check (kind in ('price.update', 'user.disable', 'product.disable', 'backup.request', 'report.refresh')),
  args      jsonb not null default '{}'::jsonb check (pg_column_size(args) < 4096),
  status    text not null default 'pending' check (status in ('pending', 'done', 'failed', 'unsupported')),
  issued_at timestamptz not null default now(),
  acked_at  timestamptz
);
create index store_commands_pending_idx on public.store_commands (store_id, issued_at) where status = 'pending';

-- Small nightly aggregate: what the owner's phone reads (never raw sale lines).
create table public.daily_store_stats (
  store_id      uuid not null references public.stores (id) on delete cascade,
  owner_id      uuid not null references public.owners (id) on delete restrict,
  day           date not null,
  sales_count   integer not null,
  gross_centimes bigint not null,
  refunds_centimes bigint not null,
  net_centimes  bigint not null,
  cost_centimes bigint not null,
  profit_centimes bigint not null,
  credit_centimes bigint not null,
  updated_at    timestamptz not null default now(),
  primary key (store_id, day)
);

-- ---------------------------------------------------------------- RLS
alter table public.sync_rows enable row level security;        alter table public.sync_rows force row level security;
alter table public.sync_applied enable row level security;     alter table public.sync_applied force row level security;
alter table public.store_devices enable row level security;    alter table public.store_devices force row level security;
alter table public.store_commands enable row level security;   alter table public.store_commands force row level security;
alter table public.daily_store_stats enable row level security; alter table public.daily_store_stats force row level security;

revoke all on public.sync_rows, public.sync_applied, public.store_devices, public.store_commands, public.daily_store_stats from anon, authenticated, public;
grant select on public.sync_rows, public.store_devices, public.daily_store_stats to authenticated;
grant select on public.store_commands to authenticated;
grant insert (store_id, kind, args) on public.store_commands to authenticated;

create policy sync_rows_owner_read on public.sync_rows for select to authenticated using (owner_id = public.current_owner_id());
create policy store_devices_owner_read on public.store_devices for select to authenticated
  using (store_id in (select s.id from public.stores s where s.owner_id = public.current_owner_id()));
create policy daily_stats_owner_read on public.daily_store_stats for select to authenticated using (owner_id = public.current_owner_id());
create policy commands_owner_read on public.store_commands for select to authenticated using (owner_id = public.current_owner_id());
-- owner_id is filled by a trigger from the store, so a client cannot claim another owner's store.
create policy commands_owner_insert on public.store_commands for insert to authenticated
  with check (owner_id = public.current_owner_id() and status = 'pending'
              and store_id in (select s.id from public.stores s where s.owner_id = public.current_owner_id() and s.deleted_at is null));

create function public.commands_fill_owner() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  new.owner_id := (select s.owner_id from public.stores s where s.id = new.store_id);
  new.status := 'pending'; new.acked_at := null;
  return new;
end $$;
create trigger commands_fill_owner before insert on public.store_commands for each row execute function public.commands_fill_owner();

-- ---------------------------------------------------------------- functions for Edge Functions only
create or replace function public.sync_allowed_tables() returns text[] language sql immutable as $$
  select array['stores','categories','products','product_barcodes','product_batches','stock_movements','shifts','cash_movements',
               'suppliers','customers','customer_ledger','supplier_ledger','sales','sale_lines','sale_payments',
               'purchases','purchase_lines','stocktakes','stocktake_lines','users','audit_log']
$$;

-- Applies one batch atomically and idempotently. p_claimed_owner is the owner_id inside the store token:
-- it must match the store's real owner, or nothing is written.
create or replace function public.sync_apply_batch(p_store_id uuid, p_claimed_owner uuid, p_device_id text, p_rows jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_owner uuid; v_status text; r jsonb; v_accepted jsonb := '[]'; v_rejected jsonb := '[]'; v_oid text; v_max bigint := 0;
begin
  select s.owner_id, o.status into v_owner, v_status
    from public.stores s join public.owners o on o.id = s.owner_id
   where s.id = p_store_id and s.deleted_at is null;
  if v_owner is null or v_owner <> p_claimed_owner then raise exception 'store/owner mismatch' using errcode = '42501'; end if;
  if v_status <> 'active' then raise exception 'owner suspended' using errcode = '42501'; end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 500 then raise exception 'bad batch' using errcode = '22023'; end if;

  insert into public.store_devices (store_id, device_id) values (p_store_id, p_device_id)
    on conflict (store_id, device_id) do update set last_seen = now();

  for r in select * from jsonb_array_elements(p_rows) loop
    v_oid := r ->> 'id';
    if v_oid is null or not coalesce((r ->> 'table_name') = any (public.sync_allowed_tables()), false) then
      v_rejected := v_rejected || jsonb_build_array(jsonb_build_object('id', v_oid, 'code', 'TABLE_NOT_SYNCED'));
      continue;
    end if;
    if r ->> 'op' not in ('insert', 'update', 'delete') or jsonb_typeof(r -> 'payload') <> 'object' or coalesce(r ->> 'row_id', '') = '' then
      v_rejected := v_rejected || jsonb_build_array(jsonb_build_object('id', v_oid, 'code', 'BAD_ROW'));
      continue;
    end if;
    if exists (select 1 from public.sync_applied a where a.store_id = p_store_id and a.outbox_id = v_oid) then
      v_accepted := v_accepted || to_jsonb(v_oid);   -- replay: already applied
      continue;
    end if;
    insert into public.sync_rows (owner_id, store_id, table_name, row_id, device_id, op, payload, outbox_id)
    values (v_owner, p_store_id, r ->> 'table_name', r ->> 'row_id', p_device_id, r ->> 'op', r -> 'payload', v_oid)
    on conflict (store_id, table_name, row_id) do update
      set op = excluded.op, payload = public.sync_rows.payload || excluded.payload, device_id = excluded.device_id, outbox_id = excluded.outbox_id,
          server_seq = nextval('public.sync_seq'), received_at = now();
    insert into public.sync_applied (outbox_id, store_id) values (v_oid, p_store_id);
    v_accepted := v_accepted || to_jsonb(v_oid);
  end loop;
  select coalesce(max(server_seq), 0) into v_max from public.sync_rows where store_id = p_store_id;
  return jsonb_build_object('accepted', v_accepted, 'rejected', v_rejected, 'server_seq', v_max);
end $$;

-- What OTHER tills of the same store changed since `p_since` (so two PCs share stock and sales).
create or replace function public.sync_pull_peers(p_store_id uuid, p_claimed_owner uuid, p_device_id text, p_since bigint, p_limit int default 500)
returns table (server_seq bigint, table_name text, row_id text, op text, payload jsonb, device_id text)
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not exists (select 1 from public.stores s where s.id = p_store_id and s.owner_id = p_claimed_owner and s.deleted_at is null) then
    raise exception 'store/owner mismatch' using errcode = '42501';
  end if;
  return query
    select x.server_seq, x.table_name, x.row_id, x.op, x.payload, x.device_id
      from public.sync_rows x
     where x.store_id = p_store_id and x.device_id <> p_device_id and x.server_seq > p_since
       and x.table_name <> 'audit_log'
     order by x.server_seq
     limit least(greatest(p_limit, 1), 1000);
end $$;

-- Commands waiting for a till, and their acknowledgement.
create or replace function public.sync_pending_commands(p_store_id uuid, p_claimed_owner uuid)
returns setof public.store_commands language sql security definer set search_path = public, pg_temp as $$
  select c.* from public.store_commands c
   where c.store_id = p_store_id and c.owner_id = p_claimed_owner and c.status = 'pending' order by c.issued_at limit 100
$$;
create or replace function public.sync_ack_command(p_store_id uuid, p_claimed_owner uuid, p_id uuid, p_status text)
returns boolean language sql security definer set search_path = public, pg_temp as $$
  with u as (update public.store_commands set status = p_status, acked_at = now()
              where id = p_id and store_id = p_store_id and owner_id = p_claimed_owner and status = 'pending'
                and p_status in ('done', 'failed', 'unsupported') returning 1)
  select exists (select 1 from u)
$$;

-- Nightly roll-up (Algeria = Africa/Algiers). Sign-agnostic: refunds are summed in absolute value.
create or replace function public.rollup_daily(p_day date) returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare n integer;
begin
  insert into public.daily_store_stats (store_id, owner_id, day, sales_count, gross_centimes, refunds_centimes, net_centimes, cost_centimes, profit_centimes, credit_centimes)
  select r.store_id, r.owner_id, p_day,
         count(*) filter (where r.payload ->> 'doc_type' = 'sale'),
         coalesce(sum(abs((r.payload ->> 'total_centimes')::bigint)) filter (where r.payload ->> 'doc_type' = 'sale'), 0),
         coalesce(sum(abs((r.payload ->> 'total_centimes')::bigint)) filter (where r.payload ->> 'doc_type' in ('return', 'void')), 0),
         0, 0, 0,
         coalesce(sum(abs((r.payload ->> 'credit_centimes')::bigint)) filter (where r.payload ->> 'doc_type' = 'sale'), 0)
    from public.sync_rows r
   where r.table_name = 'sales' and r.op <> 'delete'
     and ((r.payload ->> 'occurred_at')::timestamptz at time zone 'Africa/Algiers')::date = p_day
   group by r.store_id, r.owner_id
  on conflict (store_id, day) do update
    set sales_count = excluded.sales_count, gross_centimes = excluded.gross_centimes,
        refunds_centimes = excluded.refunds_centimes, credit_centimes = excluded.credit_centimes, updated_at = now();
  get diagnostics n = row_count;
  -- net / cost / profit need the signed cost: recompute from the same rows.
  update public.daily_store_stats d set
    cost_centimes = c.cost,
    net_centimes = d.gross_centimes - d.refunds_centimes,
    profit_centimes = (d.gross_centimes - d.refunds_centimes) - c.cost
  from (select r.store_id,
               coalesce(sum(abs((r.payload ->> 'cost_centimes')::bigint)) filter (where r.payload ->> 'doc_type' = 'sale'), 0)
             - coalesce(sum(abs((r.payload ->> 'cost_centimes')::bigint)) filter (where r.payload ->> 'doc_type' in ('return', 'void')), 0) as cost
          from public.sync_rows r
         where r.table_name = 'sales' and r.op <> 'delete'
           and ((r.payload ->> 'occurred_at')::timestamptz at time zone 'Africa/Algiers')::date = p_day
         group by r.store_id) c
  where d.store_id = c.store_id and d.day = p_day;
  return n;
end $$;

revoke all on function public.sync_apply_batch(uuid, uuid, text, jsonb), public.sync_pull_peers(uuid, uuid, text, bigint, int),
  public.sync_pending_commands(uuid, uuid), public.sync_ack_command(uuid, uuid, uuid, text), public.rollup_daily(date),
  public.sync_allowed_tables() from public, anon, authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.sync_apply_batch(uuid, uuid, text, jsonb), public.sync_pull_peers(uuid, uuid, text, bigint, int),
      public.sync_pending_commands(uuid, uuid), public.sync_ack_command(uuid, uuid, uuid, text), public.rollup_daily(date) to service_role;
  end if;
end $$;
