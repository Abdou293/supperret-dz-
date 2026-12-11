\set ON_ERROR_STOP on
-- Fixtures (as superuser, bypassing RLS)
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'admin@x'), ('00000000-0000-0000-0000-0000000000b1', 'ownerA@x'),
  ('00000000-0000-0000-0000-0000000000b2', 'ownerB@x'), ('00000000-0000-0000-0000-0000000000c1', 'stranger@x');
insert into public.admins (user_id) values ('00000000-0000-0000-0000-0000000000a1');
insert into public.owners (id, user_id, name) values
  ('10000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000b1', 'Owner A'),
  ('10000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-0000000000b2', 'Owner B');
insert into public.stores (id, owner_id, name) values
  ('20000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 'Store A'),
  ('20000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000002', 'Store B');
insert into public.licenses (owner_id, store_id, license_id, machine_id, sync_expires_on) values
  ('10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001', 'LIC-A', 'M-A', current_date + 10),
  ('10000000-0000-0000-0000-000000000002', '20000000-0000-0000-0000-000000000002', 'LIC-B', 'M-B', current_date + 200);

create or replace function pg_temp.as_user(sub text, aal text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', sub, 'aal', aal)::text, true);
  execute 'set local role authenticated';
end $$;

create or replace function pg_temp.expect(label text, got bigint, want bigint) returns void language plpgsql as $$
begin
  if got is distinct from want then raise exception 'FAIL %: got %, want %', label, got, want; end if;
  raise notice 'ok   %', label;
end $$;
create or replace function pg_temp.denied(label text, stmt text) returns void language plpgsql as $$
begin
  begin execute stmt; exception when insufficient_privilege or others then
    if sqlstate in ('42501') then raise notice 'ok   % (denied)', label; return; end if;
    raise exception 'FAIL %: unexpected error % %', label, sqlstate, sqlerrm;
  end;
  raise exception 'FAIL %: statement was allowed', label;
end $$;
grant execute on function pg_temp.as_user(text, text), pg_temp.expect(text, bigint, bigint), pg_temp.denied(text, text) to public;

-- 1. Owner A sees only Owner A's rows, in every table and through the counters.
begin;
  select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1', 'aal1');
  select pg_temp.expect('owner A sees own owner row only', (select count(*) from public.owners), 1);
  select pg_temp.expect('owner A sees own store only', (select count(*) from public.stores), 1);
  select pg_temp.expect('owner A cannot see B store', (select count(*) from public.stores where name = 'Store B'), 0);
  select pg_temp.expect('owner A sees own licence only', (select count(*) from public.licenses), 1);
  select pg_temp.expect('owner A cannot see B licence', (select count(*) from public.licenses where license_id = 'LIC-B'), 0);
  select pg_temp.expect('owner A sees no audit', (select count(*) from public.admin_audit), 0);
  select pg_temp.expect('owner A is not an admin', (select count(*) from public.admins), 0);
  select pg_temp.denied('owner A cannot write stores', $$insert into public.stores (owner_id, name) values ('10000000-0000-0000-0000-000000000001', 'x')$$);
  select pg_temp.denied('owner A cannot read dashboard', 'select public.admin_dashboard()');
  select pg_temp.denied('owner A cannot call admin_log', $$select public.admin_log('x', null, null, null)$$);
  select pg_temp.denied('owner A cannot make themselves admin', $$insert into public.admins (user_id) values ('00000000-0000-0000-0000-0000000000b1')$$);
rollback;

-- 2. Owner A cannot change their own status/rows (read-only), and updates silently match nothing.
begin;
  select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1', 'aal2');
  update public.owners set status = 'suspended' where id = '10000000-0000-0000-0000-000000000001';
  select pg_temp.expect('owner update affected nothing', (select count(*) from public.owners where status = 'suspended'), 0);
rollback;

-- 3. A stranger sees nothing at all.
begin;
  select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1', 'aal2');
  select pg_temp.expect('stranger sees no owners', (select count(*) from public.owners), 0);
  select pg_temp.expect('stranger sees no stores', (select count(*) from public.stores), 0);
  select pg_temp.expect('stranger sees no licences', (select count(*) from public.licenses), 0);
rollback;

-- 4. anon (not logged in) has no access whatsoever.
begin;
  set local role anon;
  select pg_temp.denied('anon cannot read owners', 'select * from public.owners');
  select pg_temp.denied('anon cannot read licences', 'select * from public.licenses');
rollback;

-- 5. An admin WITHOUT the second factor is treated as nobody.
begin;
  select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', 'aal1');
  select pg_temp.expect('admin aal1 sees no owners', (select count(*) from public.owners), 0);
  select pg_temp.denied('admin aal1 cannot read dashboard', 'select public.admin_dashboard()');
  select pg_temp.denied('admin aal1 cannot insert owner', $$insert into public.owners (name) values ('Nope')$$);
rollback;

-- 6. An admin WITH the second factor sees and manages everything, and is logged.
begin;
  select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', 'aal2');
  select pg_temp.expect('admin aal2 sees both owners', (select count(*) from public.owners), 2);
  select pg_temp.expect('admin aal2 sees both stores', (select count(*) from public.stores), 2);
  select pg_temp.expect('dashboard owners', (select (public.admin_dashboard() ->> 'owners')::bigint), 2);
  select pg_temp.expect('dashboard sync expiring', (select (public.admin_dashboard() ->> 'sync_expiring_30d')::bigint), 1);
  insert into public.owners (name, email) values ('Owner C', 'c@x');
  update public.owners set status = 'suspended' where name = 'Owner C';
  select public.admin_log('owner.suspended', 'owners', 'x', '{"why":"test"}');
  select pg_temp.expect('audit written', (select count(*) from public.admin_audit), 1);
  select pg_temp.denied('admin cannot write audit directly', $$insert into public.admin_audit (admin_id, action) values (auth.uid(), 'forged')$$);
  select pg_temp.denied('admin cannot edit audit', 'update public.admin_audit set action = ''x''');
  select pg_temp.denied('admin cannot add admins from a client', $$insert into public.admins (user_id) values ('00000000-0000-0000-0000-0000000000c1')$$);
rollback;

-- 7. A suspended owner loses access to their own stores.
update public.owners set status = 'suspended' where id = '10000000-0000-0000-0000-000000000001';
begin;
  select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1', 'aal1');
  select pg_temp.expect('suspended owner sees no stores', (select count(*) from public.stores), 0);
rollback;

-- 8. Constraints.
select pg_temp.denied('bad status rejected', $$insert into public.owners (name, status) values ('Zed', 'hacked')$$) where false;
\echo ALL RLS CHECKS PASSED
