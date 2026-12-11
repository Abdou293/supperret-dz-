-- GroceryPOS DZ — vendor admin core (Phase 2, M6 foundation).
-- Strict Row Level Security: every table has RLS ON and FORCED, anon has nothing,
-- and vendor-admin access additionally requires a verified second factor (aal2) AT THE DATABASE.

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------- tables
create table public.admins (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

create table public.owners (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid unique references auth.users (id) on delete set null,
  name       text not null check (char_length(name) between 2 and 80),
  email      text check (email is null or char_length(email) <= 254),
  phone      text check (phone is null or char_length(phone) <= 30),
  status     text not null default 'active' check (status in ('active', 'suspended')),
  note       text check (note is null or char_length(note) <= 500),
  created_at timestamptz not null default now()
);

create table public.stores (
  id         uuid primary key default gen_random_uuid(),
  owner_id   uuid not null references public.owners (id) on delete restrict,
  name       text not null check (char_length(name) between 2 and 80),
  city       text check (city is null or char_length(city) <= 60),
  created_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index stores_owner_idx on public.stores (owner_id);

-- A record of licences issued with the offline generator. Metadata only: the private
-- signing key and the licence text itself never live here.
create table public.licenses (
  id              uuid primary key default gen_random_uuid(),
  owner_id        uuid not null references public.owners (id) on delete restrict,
  store_id        uuid references public.stores (id) on delete set null,
  license_id      text not null unique check (char_length(license_id) <= 64),
  machine_id      text not null check (char_length(machine_id) <= 40),
  issued_at       timestamptz not null default now(),
  sync_expires_on date,
  revoked_at      timestamptz,
  note            text check (note is null or char_length(note) <= 500)
);
create index licenses_owner_idx on public.licenses (owner_id);

create table public.admin_audit (
  id        bigint generated always as identity primary key,
  admin_id  uuid not null,
  action    text not null check (char_length(action) <= 60),
  entity    text check (entity is null or char_length(entity) <= 40),
  entity_id text check (entity_id is null or char_length(entity_id) <= 64),
  details   jsonb not null default '{}'::jsonb,
  at        timestamptz not null default now()
);

-- ---------------------------------------------------------------- helpers
-- Is the caller a vendor admin who has passed the second factor? SECURITY DEFINER so it
-- can read `admins` even though clients cannot. `search_path` pinned against hijacking.
create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(auth.jwt() ->> 'aal', '') = 'aal2'
     and exists (select 1 from public.admins a where a.user_id = auth.uid());
$$;

-- The owner row of the caller (null for anyone who is not an active owner).
create or replace function public.current_owner_id() returns uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select o.id from public.owners o where o.user_id = auth.uid() and o.status = 'active';
$$;

revoke all on function public.is_admin() from public, anon;
revoke all on function public.current_owner_id() from public, anon;
grant execute on function public.is_admin() to authenticated;
grant execute on function public.current_owner_id() to authenticated;

-- Admin actions are logged through this function only (admins cannot write the table directly).
create or replace function public.admin_log(p_action text, p_entity text, p_entity_id text, p_details jsonb)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.is_admin() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  insert into public.admin_audit (admin_id, action, entity, entity_id, details)
  values (auth.uid(), p_action, p_entity, p_entity_id, coalesce(p_details, '{}'::jsonb));
end $$;
revoke all on function public.admin_log(text, text, text, jsonb) from public, anon;
grant execute on function public.admin_log(text, text, text, jsonb) to authenticated;

-- The audit trail is append-only, even for the table owner.
create or replace function public.forbid_change() returns trigger
language plpgsql as $$ begin raise exception 'append-only table' using errcode = '42501'; end $$;
create trigger admin_audit_no_update before update or delete on public.admin_audit
  for each row execute function public.forbid_change();

-- ---------------------------------------------------------------- RLS
alter table public.admins      enable row level security;
alter table public.owners      enable row level security;
alter table public.stores      enable row level security;
alter table public.licenses    enable row level security;
alter table public.admin_audit enable row level security;
alter table public.admins      force row level security;
alter table public.owners      force row level security;
alter table public.stores      force row level security;
alter table public.licenses    force row level security;
alter table public.admin_audit force row level security;

revoke all on public.admins, public.owners, public.stores, public.licenses, public.admin_audit from anon, authenticated;
grant select on public.admins to authenticated;
grant select, insert, update on public.owners, public.stores, public.licenses to authenticated;
grant select on public.admin_audit to authenticated;

-- admins: a person can see only their own row (lets the UI ask "am I an admin?"); nobody writes from a client.
create policy admins_self_read on public.admins for select to authenticated using (user_id = auth.uid());

-- owners
create policy owners_admin_all on public.owners for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
create policy owners_self_read on public.owners for select to authenticated
  using (user_id = auth.uid());

-- stores: an owner reads ONLY their own stores; admins manage all.
create policy stores_admin_all on public.stores for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
create policy stores_owner_read on public.stores for select to authenticated
  using (owner_id = public.current_owner_id());

-- licences: same shape.
create policy licenses_admin_all on public.licenses for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
create policy licenses_owner_read on public.licenses for select to authenticated
  using (owner_id = public.current_owner_id());

-- audit: only admins, read-only.
create policy admin_audit_admin_read on public.admin_audit for select to authenticated
  using (public.is_admin());

-- Dashboard counters in one cheap call (admin only).
create or replace function public.admin_dashboard() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.is_admin() then raise exception 'not allowed' using errcode = '42501'; end if;
  return jsonb_build_object(
    'owners',          (select count(*) from public.owners),
    'owners_suspended',(select count(*) from public.owners where status = 'suspended'),
    'stores',          (select count(*) from public.stores where deleted_at is null),
    'licenses',        (select count(*) from public.licenses where revoked_at is null),
    'sync_active',     (select count(*) from public.licenses where revoked_at is null and sync_expires_on >= current_date),
    'sync_expiring_30d',(select count(*) from public.licenses where revoked_at is null and sync_expires_on between current_date and current_date + 30)
  );
end $$;
revoke all on function public.admin_dashboard() from public, anon;
grant execute on function public.admin_dashboard() to authenticated;
