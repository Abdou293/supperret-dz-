/**
 * The access gate, as a pure function so it can be tested without a browser or a server.
 *
 * Nobody reaches the dashboard unless ALL of these hold: signed in with a password,
 * a second factor (authenticator app) verified in THIS session (aal2), and the account is
 * on the vendor allow-list (`admins`). The database enforces the same rules again in RLS,
 * so even a modified browser gets no data.
 */
export interface GateInput {
  signedIn: boolean;
  /** Assurance level of the current session. */
  currentLevel: 'aal1' | 'aal2' | null;
  /** Level the account could reach (aal2 means a verified factor exists). */
  nextLevel: 'aal1' | 'aal2' | null;
  /** Result of asking the database "am I on the admin list?" (only meaningful at aal2). */
  isAdmin: boolean | null;
}

export type GateStep = 'login' | 'mfa-enroll' | 'mfa-verify' | 'checking' | 'denied' | 'ready';

export function gateStep(i: GateInput): GateStep {
  if (!i.signedIn) return 'login';
  if (i.currentLevel !== 'aal2') return i.nextLevel === 'aal2' ? 'mfa-verify' : 'mfa-enroll';
  if (i.isAdmin === null) return 'checking';
  return i.isAdmin ? 'ready' : 'denied';
}

/** Inactivity limit for an admin session. */
export const IDLE_LIMIT_MS = 20 * 60_000;

export function isIdleExpired(lastActivityMs: number, nowMs: number, limit = IDLE_LIMIT_MS): boolean {
  return nowMs - lastActivityMs >= limit;
}

/** A TOTP code is exactly six digits; anything else is not even sent to the server. */
export function cleanCode(text: string): string | null {
  const digits = text.replace(/\s+/g, '');
  return /^\d{6}$/.test(digits) ? digits : null;
}
