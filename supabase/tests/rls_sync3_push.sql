\set ON_ERROR_STOP on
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
  begin execute stmt; exception when others then
    if sqlstate = '42501' then raise notice 'ok   % (denied)', label; return; end if;
    raise exception 'FAIL %: unexpected error % %', label, sqlstate, sqlerrm;
  end;
  raise exception 'FAIL %: statement was allowed', label;
end $$;
grant execute on function pg_temp.as_user(text, text), pg_temp.expect(text, bigint, bigint), pg_temp.denied(text, text) to public;

begin;
  select pg_temp.as_user('00000000-0000-0000-0000-0000000000d1', 'aal1');
  insert into public.push_subscriptions (endpoint, p256dh, auth) values ('https://push.example/abc', 'p', 'a');
  select pg_temp.expect('owner C stored own subscription', (select count(*) from public.push_subscriptions), 1);
  select pg_temp.denied('owner cannot forge owner_id', $$insert into public.push_subscriptions (owner_id, endpoint, p256dh, auth) values ('11000000-0000-0000-0000-000000000002', 'https://push.example/x', 'p', 'a')$$);
commit;
begin;
  select pg_temp.as_user('00000000-0000-0000-0000-0000000000d2', 'aal1');
  select pg_temp.expect('owner D sees no foreign subscription', (select count(*) from public.push_subscriptions), 0);
  delete from public.push_subscriptions;
commit;
begin;
  select pg_temp.as_user('00000000-0000-0000-0000-0000000000d1', 'aal1');
  select pg_temp.expect('owner D delete removed nothing of C', (select count(*) from public.push_subscriptions), 1);
rollback;
begin;
  select pg_temp.as_user('00000000-0000-0000-0000-0000000000d1', 'aal1');
  delete from public.push_subscriptions;
  select pg_temp.expect('owner C can delete own', (select count(*) from public.push_subscriptions), 0);
rollback;
begin;
  set local role anon;
  select pg_temp.denied('anon cannot read subscriptions', $$select count(*) from public.push_subscriptions$$);
rollback;
\echo ALL RLS CHECKS PASSED
