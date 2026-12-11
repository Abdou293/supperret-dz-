import { describe, expect, it } from 'vitest';
import { cleanCode, gateStep, isIdleExpired } from '../src/lib/gate.js';

const base = { signedIn: true, currentLevel: 'aal1' as const, nextLevel: 'aal1' as const, isAdmin: null };

describe('admin access gate', () => {
  it('requires a password login first', () => {
    expect(gateStep({ signedIn: false, currentLevel: null, nextLevel: null, isAdmin: null })).toBe('login');
  });
  it('forces enrolment of a second factor when none exists', () => {
    expect(gateStep(base)).toBe('mfa-enroll');
  });
  it('asks for the code when a factor exists but this session has not verified it', () => {
    expect(gateStep({ ...base, nextLevel: 'aal2' })).toBe('mfa-verify');
  });
  it('never shows the dashboard at aal1, even if the account is an admin', () => {
    expect(gateStep({ ...base, isAdmin: true })).toBe('mfa-enroll');
    expect(gateStep({ ...base, nextLevel: 'aal2', isAdmin: true })).toBe('mfa-verify');
  });
  it('waits for the admin check, then allows or denies', () => {
    const aal2 = { signedIn: true, currentLevel: 'aal2' as const, nextLevel: 'aal2' as const };
    expect(gateStep({ ...aal2, isAdmin: null })).toBe('checking');
    expect(gateStep({ ...aal2, isAdmin: true })).toBe('ready');
    expect(gateStep({ ...aal2, isAdmin: false })).toBe('denied');
  });
  it('accepts only six-digit codes', () => {
    expect(cleanCode('123 456')).toBe('123456');
    for (const bad of ['', '12345', '1234567', 'abcdef', '12-456']) expect(cleanCode(bad)).toBeNull();
  });
  it('signs out after the idle limit', () => {
    expect(isIdleExpired(0, 19 * 60_000)).toBe(false);
    expect(isIdleExpired(0, 20 * 60_000)).toBe(true);
  });
});
