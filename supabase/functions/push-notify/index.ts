// Daily summary push to every owner who enabled notifications. Called by pg_cron / a scheduler with the CRON_SECRET header.
// NOT covered by automated tests: it needs a real push service. Verify once with a real phone after deployment.
import { createClient } from 'jsr:@supabase/supabase-js@2';
import webpush from 'npm:web-push@3';

const admin = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '', { auth: { persistSession: false } });
webpush.setVapidDetails(Deno.env.get('VAPID_SUBJECT') ?? 'mailto:admin@example.invalid', Deno.env.get('VAPID_PUBLIC_KEY') ?? '', Deno.env.get('VAPID_PRIVATE_KEY') ?? '');

Deno.serve(async (req) => {
  if (req.headers.get('x-cron-secret') !== Deno.env.get('CRON_SECRET') || (Deno.env.get('CRON_SECRET') ?? '').length < 24) return new Response('forbidden', { status: 403 });
  const day = new Date(Date.now() + 3_600_000 - 86_400_000).toISOString().slice(0, 10);   // yesterday, Algiers
  await admin.rpc('rollup_daily', { p_day: day });
  const { data: stats } = await admin.from('daily_store_stats').select('owner_id,store_id,net_centimes,sales_count').eq('day', day);
  const { data: subs } = await admin.from('push_subscriptions').select('id,owner_id,endpoint,p256dh,auth');
  let sent = 0;
  for (const s of subs ?? []) {
    const mine = (stats ?? []).filter((x) => x.owner_id === s.owner_id);
    if (mine.length === 0) continue;
    const net = mine.reduce((a, x) => a + Number(x.net_centimes), 0) / 100;
    const body = `${Math.round(net).toLocaleString('en')} DA · ${mine.reduce((a, x) => a + x.sales_count, 0)}`;
    try { await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify({ title: 'ملخص أمس / Hier', body })); sent += 1; }
    catch (e) { if ((e as { statusCode?: number }).statusCode === 404 || (e as { statusCode?: number }).statusCode === 410) await admin.from('push_subscriptions').delete().eq('id', s.id); }
  }
  return new Response(JSON.stringify({ sent }), { headers: { 'content-type': 'application/json' } });
});
