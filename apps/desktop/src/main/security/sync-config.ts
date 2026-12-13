/**
 * Where the shop PC talks to when cloud sync is on: the vendor's Supabase Edge Functions base URL,
 * e.g. `https://<project>.supabase.co/functions/v1`. It is NOT a secret (the anon/service keys are
 * never in the desktop app). Empty = cloud sync not configured in this build; the shop works offline.
 * Tests and installers can override with the GPOS_CLOUD_URL environment variable.
 */
export const CLOUD_FUNCTIONS_URL = '';
