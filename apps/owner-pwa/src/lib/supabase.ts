import { createClient } from '@supabase/supabase-js';

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const anon = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
export const configured = typeof url === 'string' && url.startsWith('https://') && typeof anon === 'string' && anon.length > 20;
/** Only the public anon key lives here. What an owner can read is decided by Row Level Security in the database. */
export const supabase = createClient(configured ? (url as string) : 'https://invalid.example', configured ? (anon as string) : 'invalid-invalid-invalid-invalid', { auth: { persistSession: true, autoRefreshToken: true, storageKey: 'gpos-owner-auth' } });
