-- Web-push subscriptions of the owner's phone + realtime publication for the live dashboard.
create table public.push_subscriptions (
  id         uuid primary key default gen_random_uuid(),
  owner_id   uuid not null references public.owners (id) on delete cascade,
  endpoint   text not null unique check (endpoint like 'https://%' and char_length(endpoint) <= 1000),
  p256dh     text not null check (char_length(p256dh) <= 200),
  auth       text not null check (char_length(auth) <= 100),
  created_at timestamptz not null default now()
);
alter table public.push_subscriptions enable row level security; alter table public.push_subscriptions force row level security;
revoke all on public.push_subscriptions from anon, authenticated, public;
grant select, delete on public.push_subscriptions to authenticated;
grant insert (endpoint, p256dh, auth) on public.push_subscriptions to authenticated;
create policy push_owner_read on public.push_subscriptions for select to authenticated using (owner_id = public.current_owner_id());
create policy push_owner_delete on public.push_subscriptions for delete to authenticated using (owner_id = public.current_owner_id());
create policy push_owner_insert on public.push_subscriptions for insert to authenticated with check (owner_id = public.current_owner_id());
create function public.push_fill_owner() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin new.owner_id := public.current_owner_id(); return new; end $$;
create trigger push_fill_owner before insert on public.push_subscriptions for each row execute function public.push_fill_owner();

-- Realtime: RLS still applies to every subscriber, so an owner only ever receives his own rows.
do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.daily_store_stats;
    alter publication supabase_realtime add table public.store_commands;
  end if;
end $$;
