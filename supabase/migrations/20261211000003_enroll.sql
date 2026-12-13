-- Enrolment (P2-M3): one-time codes, revocable store tokens, rate limiting.
-- Codes are shown ONCE to the admin and stored only as a SHA-256 hash.

create table public.enroll_codes (
  code_hash  text primary key,
  owner_id   uuid not null references public.owners (id) on delete cascade,
  store_id   uuid references public.stores (id) on delete cascade,   -- set = "join this store"; null = "create a new store"
  expires_at timestamptz not null,
  used_at    timestamptz,
  created_at timestamptz not null default now()
);
create table public.enroll_attempts (
  id       bigint generated always as identity primary key,
  ip_hash  text not null,
  ok       boolean not null,
  at       timestamptz not null default now()
);
create index enroll_attempts_ip_idx on public.enroll_attempts (ip_hash, at);
create table public.store_tokens (
  jti        uuid primary key,
  owner_id   uuid not null references public.owners (id) on delete cascade,
  store_id   uuid not null references public.stores (id) on delete cascade,
  device_id  text not null,
  machine_id text,
  issued_at  timestamptz not null default now(),
  revoked_at timestamptz
);
create index store_tokens_store_idx on public.store_tokens (store_id);

alter table public.enroll_codes enable row level security;    alter table public.enroll_codes force row level security;
alter table public.enroll_attempts enable row level security; alter table public.enroll_attempts force row level security;
alter table public.store_tokens enable row level security;    alter table public.store_tokens force row level security;
revoke all on public.enroll_codes, public.enroll_attempts, public.store_tokens from anon, authenticated, public;
-- Admins may LIST tokens of a store to revoke one (no secrets inside); owners may see their own devices.
grant select on public.store_tokens to authenticated;
create policy store_tokens_owner_read on public.store_tokens for select to authenticated using (owner_id = public.current_owner_id());
create policy store_tokens_admin_read on public.store_tokens for select to authenticated using (public.is_admin());

-- Admin creates a code (plain text returned once). Joining an existing store needs p_store_id.
create or replace function public.admin_create_enroll_code(p_owner_id uuid, p_store_id uuid default null, p_valid_hours int default 72)
returns text language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare v_code text; begin
  if not public.is_admin() then raise exception 'not allowed' using errcode = '42501'; end if;
  if p_store_id is not null and not exists (select 1 from public.stores s where s.id = p_store_id and s.owner_id = p_owner_id and s.deleted_at is null) then
    raise exception 'store does not belong to owner' using errcode = '22023';
  end if;
  v_code := upper(substr(encode(gen_random_bytes(8), 'hex'), 1, 4) || '-' || substr(encode(gen_random_bytes(8), 'hex'), 1, 4) || '-' || substr(encode(gen_random_bytes(8), 'hex'), 1, 4));
  insert into public.enroll_codes (code_hash, owner_id, store_id, expires_at)
    values (encode(digest(v_code, 'sha256'), 'hex'), p_owner_id, p_store_id, now() + make_interval(hours => least(greatest(p_valid_hours, 1), 720)));
  perform public.admin_log('enroll_code.created', 'owners', p_owner_id::text, jsonb_build_object('join', p_store_id is not null));
  return v_code;
end $$;

-- Service-role only. More than 10 failed tries per IP in an hour => locked out.
create or replace function public.consume_enroll_code(p_code text, p_ip_hash text, p_store_name text, p_device_id text, p_machine_id text)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare v public.enroll_codes; v_store uuid; v_jti uuid := gen_random_uuid(); v_status text;
begin
  if (select count(*) from public.enroll_attempts where ip_hash = p_ip_hash and not ok and at > now() - interval '1 hour') >= 10 then
    raise exception 'rate limited' using errcode = '54000';
  end if;
  select * into v from public.enroll_codes where code_hash = encode(digest(upper(trim(p_code)), 'sha256'), 'hex') for update;
  if not found or v.used_at is not null or v.expires_at < now() then
    insert into public.enroll_attempts (ip_hash, ok) values (p_ip_hash, false);
    return jsonb_build_object('error', 'invalid_code');   -- returned, not raised: a raise would roll the attempt log back
  end if;
  select status into v_status from public.owners where id = v.owner_id;
  if v_status <> 'active' then
    insert into public.enroll_attempts (ip_hash, ok) values (p_ip_hash, false);
    return jsonb_build_object('error', 'invalid_code');
  end if;
  if v.store_id is null then
    insert into public.stores (owner_id, name) values (v.owner_id, left(coalesce(nullif(trim(p_store_name), ''), 'Store'), 80)) returning id into v_store;
  else v_store := v.store_id; end if;
  update public.enroll_codes set used_at = now() where code_hash = v.code_hash;
  insert into public.store_tokens (jti, owner_id, store_id, device_id, machine_id) values (v_jti, v.owner_id, v_store, p_device_id, p_machine_id);
  insert into public.enroll_attempts (ip_hash, ok) values (p_ip_hash, true);
  return jsonb_build_object('owner_id', v.owner_id, 'store_id', v_store, 'jti', v_jti, 'joined', v.store_id is not null);
end $$;

create or replace function public.store_token_valid(p_jti uuid, p_store_id uuid, p_owner_id uuid)
returns boolean language sql stable security definer set search_path = public, extensions, pg_temp as $$
  select exists (select 1 from public.store_tokens t join public.owners o on o.id = t.owner_id
                  where t.jti = p_jti and t.store_id = p_store_id and t.owner_id = p_owner_id and t.revoked_at is null and o.status = 'active')
$$;

create or replace function public.admin_revoke_store_token(p_jti uuid) returns void
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
begin
  if not public.is_admin() then raise exception 'not allowed' using errcode = '42501'; end if;
  update public.store_tokens set revoked_at = now() where jti = p_jti and revoked_at is null;
  perform public.admin_log('store_token.revoked', 'store_tokens', p_jti::text, '{}'::jsonb);
end $$;

revoke all on function public.admin_create_enroll_code(uuid, uuid, int), public.consume_enroll_code(text, text, text, text, text),
  public.store_token_valid(uuid, uuid, uuid), public.admin_revoke_store_token(uuid) from public, anon, authenticated;
grant execute on function public.admin_create_enroll_code(uuid, uuid, int), public.admin_revoke_store_token(uuid) to authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.consume_enroll_code(text, text, text, text, text), public.store_token_valid(uuid, uuid, uuid) to service_role;
  end if;
end $$;
