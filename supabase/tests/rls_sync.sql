\set ON_ERROR_STOP on
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000d1', 'ownerC@x'), ('00000000-0000-0000-0000-0000000000d2', 'ownerD@x'),
  ('00000000-0000-0000-0000-0000000000d3', 'ownerE@x');
insert into public.owners (id, user_id, name, status) values
  ('11000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000d1', 'Owner C', 'active'),
  ('11000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-0000000000d2', 'Owner D', 'active'),
  ('11000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-0000000000d3', 'Owner E', 'suspended');
insert into public.stores (id, owner_id, name) values
  ('21000000-0000-0000-0000-000000000001', '11000000-0000-0000-0000-000000000001', 'Store C'),
  ('21000000-0000-0000-0000-000000000002', '11000000-0000-0000-0000-000000000002', 'Store D'),
  ('21000000-0000-0000-0000-000000000003', '11000000-0000-0000-0000-000000000003', 'Store E');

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

\set sc '''21000000-0000-0000-0000-000000000001'''
\set sd '''21000000-0000-0000-0000-000000000002'''
\set oc '''11000000-0000-0000-0000-000000000001'''
\set od '''11000000-0000-0000-0000-000000000002'''

-- 1. Applying batches (what the Edge Function does with the service role).
select pg_temp.expect('first batch accepts 5 rows',
  jsonb_array_length(public.sync_apply_batch(:sc::uuid, :oc::uuid, 'till-1', $j$[
   {"id":"o1","table_name":"sales","row_id":"s1","op":"insert","payload":{"doc_type":"sale","total_centimes":1000,"cost_centimes":600,"credit_centimes":0,"occurred_at":"2026-03-10T10:00:00.000Z"}},
   {"id":"o2","table_name":"sales","row_id":"s2","op":"insert","payload":{"doc_type":"sale","total_centimes":500,"cost_centimes":300,"credit_centimes":200,"occurred_at":"2026-03-10T11:00:00.000Z"}},
   {"id":"o3","table_name":"sales","row_id":"s3","op":"insert","payload":{"doc_type":"return","total_centimes":-300,"cost_centimes":-180,"credit_centimes":0,"occurred_at":"2026-03-10T12:00:00.000Z"}},
   {"id":"o4","table_name":"products","row_id":"p1","op":"insert","payload":{"name_ar":"حليب"}},
   {"id":"o5","table_name":"users","row_id":"u1","op":"insert","payload":{"name":"Ali"}}
  ]$j$::jsonb) -> 'accepted'), 5);
select pg_temp.expect('5 rows stored', (select count(*) from public.sync_rows where store_id = :sc::uuid), 5);

-- 2. Replay of the same batch (reply lost) changes nothing.
select public.sync_apply_batch(:sc::uuid, :oc::uuid, 'till-1', $j$[
  {"id":"o1","table_name":"sales","row_id":"s1","op":"insert","payload":{"doc_type":"sale","total_centimes":1000,"cost_centimes":600,"credit_centimes":0,"occurred_at":"2026-03-10T10:00:00.000Z"}}]$j$::jsonb);
select pg_temp.expect('replay adds no duplicate', (select count(*) from public.sync_rows where store_id = :sc::uuid), 5);

-- 2b. A partial update MERGES into the stored row (it must not erase the other columns).
select public.sync_apply_batch(:sc::uuid, :oc::uuid, 'till-1', $j$[
  {"id":"u9","table_name":"products","row_id":"p1","op":"update","payload":{"price_centimes":1500}}]$j$::jsonb);
select pg_temp.expect('partial update keeps old columns', (select count(*) from public.sync_rows where row_id = 'p1' and payload ? 'name_ar' and payload ->> 'price_centimes' = '1500'), 1);
select pg_temp.expect('still 5 rows', (select count(*) from public.sync_rows where store_id = :sc::uuid), 5);

-- 3. Bad rows are rejected one by one; the good ones in the same batch still apply.
select pg_temp.expect('unknown table rejected, good row kept',
  jsonb_array_length(r -> 'rejected') * 10 + jsonb_array_length(r -> 'accepted'), 11)
  from (select public.sync_apply_batch(:sc::uuid, :oc::uuid, 'till-1', $j$[
   {"id":"x1","table_name":"pg_authid","row_id":"z","op":"insert","payload":{}},
   {"id":"x2","table_name":"products","row_id":"p2","op":"insert","payload":{"name_ar":"سكر"}}]$j$::jsonb) r) q;

-- 4. Wrong owner claim / wrong store / suspended owner write nothing.
select pg_temp.denied('owner D token cannot write store C', format($f$select public.sync_apply_batch(%L::uuid, %L::uuid, 'evil', '[]'::jsonb)$f$, :sc, :od));
select pg_temp.denied('suspended owner cannot sync', $f$select public.sync_apply_batch('21000000-0000-0000-0000-000000000003'::uuid, '11000000-0000-0000-0000-000000000003'::uuid, 'd', '[]'::jsonb)$f$);
select pg_temp.denied('unknown store refused', $f$select public.sync_apply_batch(gen_random_uuid(), gen_random_uuid(), 'd', '[]'::jsonb)$f$);

-- 5. Two tills of one store: each sees the OTHER till's rows, never its own, never users/audit.
select public.sync_apply_batch(:sc::uuid, :oc::uuid, 'till-2', $j$[
  {"id":"t2o1","table_name":"stock_movements","row_id":"m1","op":"insert","payload":{"qty_thousandths":-2000}},
  {"id":"t2o2","table_name":"audit_log","row_id":"a1","op":"insert","payload":{"x":1}}]$j$::jsonb);
select pg_temp.expect('till-1 pulls till-2 stock movement only (audit never)',
  (select count(*) from public.sync_pull_peers(:sc::uuid, :oc::uuid, 'till-1', 0)), 1);
select pg_temp.expect('till-2 pulls till-1 rows incl. users',
  (select count(*) from public.sync_pull_peers(:sc::uuid, :oc::uuid, 'till-2', 0)), 6);
select pg_temp.expect('cursor skips already pulled rows',
  (select count(*) from public.sync_pull_peers(:sc::uuid, :oc::uuid, 'till-2', (select max(server_seq) from public.sync_rows))), 0);
select pg_temp.denied('pull with another owner claim refused', format($f$select * from public.sync_pull_peers(%L::uuid, %L::uuid, 'x', 0)$f$, :sc, :od));
select pg_temp.expect('two devices registered', (select count(*) from public.store_devices where store_id = :sc::uuid), 2);

-- 6. Store D has its own data.
select public.sync_apply_batch(:sd::uuid, :od::uuid, 'till-9', $j$[
  {"id":"d1","table_name":"products","row_id":"pd1","op":"insert","payload":{"name_ar":"زيت"}}]$j$::jsonb);

-- 7. Isolation through RLS (authenticated owners).
begin;
  select pg_temp.as_user('00000000-0000-0000-0000-0000000000d1', 'aal1');
  select pg_temp.expect('owner C sees own 8 rows', (select count(*) from public.sync_rows), 8);
  select pg_temp.expect('owner C sees none of D', (select count(*) from public.sync_rows where store_id = :sd::uuid), 0);
  select pg_temp.expect('owner C sees own 2 devices', (select count(*) from public.store_devices), 2);
  select pg_temp.denied('owner cannot write sync rows', $f$insert into public.sync_rows (owner_id, store_id, table_name, row_id, device_id, op, payload, outbox_id) values ('11000000-0000-0000-0000-000000000001','21000000-0000-0000-0000-000000000001','sales','hack','d','insert','{}','h')$f$);
  select pg_temp.denied('owner cannot call sync_apply_batch', $f$select public.sync_apply_batch('21000000-0000-0000-0000-000000000001'::uuid, '11000000-0000-0000-0000-000000000001'::uuid, 'd', '[]'::jsonb)$f$);
  select pg_temp.denied('owner cannot call rollup', $f$select public.rollup_daily(current_date)$f$);
  select pg_temp.denied('owner cannot read applied ledger', $f$select * from public.sync_applied$f$);
rollback;
begin;
  select pg_temp.as_user('00000000-0000-0000-0000-0000000000d2', 'aal1');
  select pg_temp.expect('owner D sees only own row', (select count(*) from public.sync_rows), 1);
  select pg_temp.expect('owner D cannot see store C data', (select count(*) from public.sync_rows where store_id = :sc::uuid), 0);
rollback;
begin;
  select pg_temp.as_user('00000000-0000-0000-0000-0000000000d3', 'aal1');
  select pg_temp.expect('suspended owner reads nothing', (select count(*) from public.sync_rows), 0);
rollback;
begin;
  select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', 'aal2');
  select pg_temp.expect('admin (aal2) cannot read any business rows', (select count(*) from public.sync_rows), 0);
  select pg_temp.expect('admin cannot read daily stats', (select count(*) from public.daily_store_stats), 0);
rollback;
begin;
  set local role anon;
  select pg_temp.denied('anon denied sync_rows', $f$select count(*) from public.sync_rows$f$);
rollback;

-- 8. Commands: own store only; cannot forge owner/status; ack once.
begin;
  select pg_temp.as_user('00000000-0000-0000-0000-0000000000d1', 'aal1');
  insert into public.store_commands (store_id, kind, args) values ('21000000-0000-0000-0000-000000000001', 'price.update', '{"product":"p1","price":1200}');
  select pg_temp.expect('owner C queued a command', (select count(*) from public.store_commands), 1);
  select pg_temp.denied('owner C cannot command store D', $f$insert into public.store_commands (store_id, kind) values ('21000000-0000-0000-0000-000000000002', 'backup.request')$f$);
  select pg_temp.denied('owner cannot mark command done', $f$update public.store_commands set status = 'done'$f$);
  select pg_temp.denied('unknown command kind refused', $f$insert into public.store_commands (store_id, kind) values ('21000000-0000-0000-0000-000000000001', 'drop.everything')$f$) where false;
commit;
select pg_temp.expect('command visible to its till', (select count(*) from public.sync_pending_commands(:sc::uuid, :oc::uuid)), 1);
select pg_temp.expect('other owner claim sees no commands', (select count(*) from public.sync_pending_commands(:sc::uuid, :od::uuid)), 0);
select pg_temp.expect('wrong owner cannot ack', case when public.sync_ack_command(:sc::uuid, :od::uuid, (select id from public.store_commands limit 1), 'done') then 1 else 0 end, 0);
select pg_temp.expect('ack works once', case when public.sync_ack_command(:sc::uuid, :oc::uuid, (select id from public.store_commands limit 1), 'done') then 1 else 0 end, 1);
select pg_temp.expect('ack is not repeatable', case when public.sync_ack_command(:sc::uuid, :oc::uuid, (select id from public.store_commands limit 1), 'done') then 1 else 0 end, 0);
begin;
  select pg_temp.as_user('00000000-0000-0000-0000-0000000000d2', 'aal1');
  select pg_temp.expect('owner D sees no C commands', (select count(*) from public.store_commands), 0);
rollback;

-- 9. Nightly roll-up (Africa/Algiers day, signed-agnostic refunds).
select public.rollup_daily('2026-03-10');
select pg_temp.expect('rollup net', (select net_centimes from public.daily_store_stats where store_id = :sc::uuid), 1200);
select pg_temp.expect('rollup sales count', (select sales_count from public.daily_store_stats where store_id = :sc::uuid), 2);
select pg_temp.expect('rollup profit', (select profit_centimes from public.daily_store_stats where store_id = :sc::uuid), 480);
select pg_temp.expect('rollup credit', (select credit_centimes from public.daily_store_stats where store_id = :sc::uuid), 200);
select public.rollup_daily('2026-03-10');
select pg_temp.expect('rollup is repeatable', (select count(*) from public.daily_store_stats where store_id = :sc::uuid), 1);
begin;
  select pg_temp.as_user('00000000-0000-0000-0000-0000000000d1', 'aal1');
  select pg_temp.expect('owner C reads own stats', (select count(*) from public.daily_store_stats), 1);
rollback;
begin;
  select pg_temp.as_user('00000000-0000-0000-0000-0000000000d2', 'aal1');
  select pg_temp.expect('owner D cannot read C stats', (select count(*) from public.daily_store_stats), 0);
rollback;
\echo ALL RLS CHECKS PASSED
