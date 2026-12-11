import { createClient } from '@supabase/supabase-js';

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

export const configured = typeof url === 'string' && url.startsWith('https://') && typeof key === 'string' && key.length > 20;

/** Anon/publishable key only. The service-role key must never appear in this app. */
export const supabase = createClient(configured ? (url as string) : 'https://placeholder.invalid', configured ? (key as string) : 'placeholder-placeholder-placeholder', {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: 'gpos-admin-auth' },
});
