// Deno entry point. The service-role key is injected by Supabase into THIS runtime only.
import { createClient } from 'jsr:@supabase/supabase-js@2';
import { syncCommands } from '../_shared/handlers.ts';

const admin = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '', { auth: { persistSession: false } });
const secret = Deno.env.get('STORE_TOKEN_SECRET') ?? '';
const salt = Deno.env.get('IP_HASH_SALT') ?? '';

Deno.serve((req) => syncCommands(req, {
  rpc: async (fn, args) => { const { data, error } = await admin.rpc(fn, args); return { data, error: error === null ? null : { code: error.code, message: error.message } }; },
  secret,
  nowSec: () => Math.floor(Date.now() / 1000),
  ipHash: async (r) => {
    const ip = r.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown';
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(salt + ip));
    return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
  },
}));
