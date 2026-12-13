\set ON_ERROR_STOP on
insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000000e1', 'ownerF@x');
insert into public.owners (id, user_id, name) values ('12000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000e1', 'Owner F');
insert into public.stores (id, owner_id, name) values ('22000000-0000-0000-0000-000000000001', '12000000-0000-0000-0000-000000000001', 'Store F');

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
create or replace function pg_temp.denied(label text, stmt text, code text default '42501') returns void language plpgsql as $$
begin
  begin execute stmt; exception when others then
    if sqlstate = code then raise notice 'ok   % (denied)', label; return; end if;
    raise exception 'FAIL %: unexpected error % %', label, sqlstate, sqlerrm;
  end;
  raise exception 'FAIL %: statement was allowed', label;
end $$;
grant execute on function pg_temp.as_user(text, text), pg_temp.expect(text, bigint, bigint), pg_temp.denied(text, text, text) to public;

-- Admin (aal2) creates codes; the plain code is returned once and only its hash is stored.
create temp table codes (kind text, code text);
grant all on codes to public;
begin;
  select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', 'aal2');
  insert into codes select 'new', public.admin_create_enroll_code('12000000-0000-0000-0000-000000000001');
  insert into codes select 'join', public.admin_create_enroll_code('12000000-0000-0000-0000-000000000001', '22000000-0000-0000-0000-000000000001');
  select pg_temp.denied('admin cannot make a code for a store of another owner',
    $$select public.admin_create_enroll_code('10000000-0000-0000-0000-000000000001', '22000000-0000-0000-0000-000000000001')$$, '22023');
commit;
select pg_temp.expect('code is not stored in clear text', (select count(*) from public.enroll_codes where code_hash in (select code from codes)), 0);
select pg_temp.expect('two hashed codes stored', (select count(*) from public.enroll_codes where owner_id = '12000000-0000-0000-0000-000000000001'), 2);
begin;
  select pg_temp.as_user('00000000-0000-0000-0000-0000000000d1', 'aal2');
  select pg_temp.denied('an owner cannot create codes', $$select public.admin_create_enroll_code('11000000-0000-0000-0000-000000000001')$$);
rollback;
begin;
  select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', 'aal1');
  select pg_temp.denied('admin at aal1 cannot create codes', $$select public.admin_create_enroll_code('12000000-0000-0000-0000-000000000001')$$);
rollback;

-- Using codes (service role).
select pg_temp.expect('new-store code creates a store', case when (public.consume_enroll_code((select code from codes where kind='new'), 'ip1', 'Brand New', 'till-A', 'M1') ->> 'joined')::boolean then 1 else 0 end, 0);
select pg_temp.expect('store was created for the owner', (select count(*) from public.stores where name = 'Brand New' and owner_id = '12000000-0000-0000-0000-000000000001'), 1);
select pg_temp.expect('a code works once', case when public.consume_enroll_code((select code from codes where kind='new'), 'ip1', 'x', 'till-B', 'M2') ->> 'error' = 'invalid_code' then 1 else 0 end, 1);
select pg_temp.expect('join code joins the existing store', case when (public.consume_enroll_code((select code from codes where kind='join'), 'ip1', 'ignored', 'till-B', 'M2') ->> 'store_id') = '22000000-0000-0000-0000-000000000001' then 1 else 0 end, 1);
select pg_temp.expect('two tokens issued', (select count(*) from public.store_tokens where owner_id = '12000000-0000-0000-0000-000000000001'), 2);

-- Token revocation.
select pg_temp.expect('token valid before revoke', case when public.store_token_valid((select jti from public.store_tokens where device_id='till-B'), '22000000-0000-0000-0000-000000000001', '12000000-0000-0000-0000-000000000001') then 1 else 0 end, 1);
select pg_temp.expect('token invalid for another owner', case when public.store_token_valid((select jti from public.store_tokens where device_id='till-B'), '22000000-0000-0000-0000-000000000001', '11000000-0000-0000-0000-000000000001') then 1 else 0 end, 0);
begin;
  select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', 'aal2');
  select public.admin_revoke_store_token((select jti from public.store_tokens where device_id='till-B'));
commit;
select pg_temp.expect('token invalid after revoke', case when public.store_token_valid((select jti from public.store_tokens where device_id='till-B'), '22000000-0000-0000-0000-000000000001', '12000000-0000-0000-0000-000000000001') then 1 else 0 end, 0);
begin;
  select pg_temp.as_user('00000000-0000-0000-0000-0000000000d1', 'aal2');
  select pg_temp.denied('an owner cannot revoke tokens', $$select public.admin_revoke_store_token(gen_random_uuid())$$);
  select pg_temp.expect('another owner sees no foreign tokens', (select count(*) from public.store_tokens), 0);
rollback;

-- Rate limiting: 10 failures from one IP lock it out, even for a valid code.
do $$ begin
  for i in 1..10 loop
    perform public.consume_enroll_code('BAD-' || i, 'ip-bad', 'x', 'd', 'm');
  end loop;
end $$;
select pg_temp.denied('11th try from the same IP is rate limited', $$select public.consume_enroll_code('BAD-X', 'ip-bad', 'x', 'd', 'm')$$, '54000');
-- Suspended owner cannot enrol.
insert into public.enroll_codes (code_hash, owner_id, expires_at) values (encode(digest('SUSP-CODE', 'sha256'), 'hex'), '11000000-0000-0000-0000-000000000003', now() + interval '1 day');
select pg_temp.expect('suspended owner cannot enrol', case when public.consume_enroll_code('SUSP-CODE', 'ip-s', 'x', 'd', 'm') ->> 'error' = 'invalid_code' then 1 else 0 end, 1);
-- Expired code.
insert into public.enroll_codes (code_hash, owner_id, expires_at) values (encode(digest('OLD-CODE', 'sha256'), 'hex'), '12000000-0000-0000-0000-000000000001', now() - interval '1 minute');
select pg_temp.expect('expired code refused', case when public.consume_enroll_code('OLD-CODE', 'ip-e', 'x', 'd', 'm') ->> 'error' = 'invalid_code' then 1 else 0 end, 1);
-- Clients can touch none of these tables.
begin;
  select pg_temp.as_user('00000000-0000-0000-0000-0000000000d1', 'aal2');
  select pg_temp.denied('clients cannot read enroll codes', $$select count(*) from public.enroll_codes$$);
  select pg_temp.denied('clients cannot read attempts', $$select count(*) from public.enroll_attempts$$);
  select pg_temp.denied('clients cannot consume codes', $$select public.consume_enroll_code('X','i','x','d','m')$$);
rollback;
\echo ALL RLS CHECKS PASSED
