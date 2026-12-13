-- Hardening found by the Supabase security advisor on the real project.
revoke execute on function public.commands_fill_owner(), public.push_fill_owner() from public, anon, authenticated;
revoke execute on function public.is_admin(), public.current_owner_id() from public, anon;
grant execute on function public.is_admin(), public.current_owner_id() to authenticated;
revoke execute on function public.admin_log(text, text, text, jsonb) from public, anon;
revoke execute on function public.admin_dashboard() from public, anon;
revoke execute on function public.admin_create_enroll_code(uuid, uuid, int), public.admin_revoke_store_token(uuid) from public, anon;
alter function public.forbid_change() set search_path = public, pg_temp;
alter function public.sync_allowed_tables() set search_path = public, pg_temp;
