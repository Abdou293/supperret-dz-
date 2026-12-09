import { beforeEach, describe, expect, it } from 'vitest';
import {
  __resetUuidv7StateForTests,
  isUuid,
  isUuidV7,
  shortCode,
  uuidv7,
  uuidv7Timestamp,
} from '../src/ids.js';

describe('uuidv7', () => {
  beforeEach(() => {
    __resetUuidv7StateForTests();
  });

  it('produces a valid v7 UUID', () => {
    const id = uuidv7();
    expect(isUuid(id)).toBe(true);
    expect(isUuidV7(id)).toBe(true);
    expect(id[19]).toMatch(/[89ab]/); // variant 10xx
  });

  it('embeds the timestamp', () => {
    const now = 1_767_225_600_000; // 2026-01-01T00:00:00Z
    expect(uuidv7Timestamp(uuidv7(now))).toBe(now);
  });

  it('sorts lexicographically in creation order', () => {
    const ids = [uuidv7(1_000), uuidv7(2_000), uuidv7(3_000)];
    expect([...ids].sort()).toEqual(ids);
  });

  it('stays monotonic inside one millisecond', () => {
    const ids = Array.from({ length: 5_000 }, () => uuidv7(1_700_000_000_000));
    expect(new Set(ids).size).toBe(5_000);
    expect([...ids].sort()).toEqual(ids);
  });

  it('never goes backwards when the clock does', () => {
    const a = uuidv7(2_000);
    const b = uuidv7(1_000); // clock jumped back
    expect(b > a).toBe(true);
  });

  it('rejects non-v7 input', () => {
    expect(isUuidV7('00000000-0000-4000-8000-000000000000')).toBe(false);
    expect(() => uuidv7Timestamp('nope')).toThrow();
  });
});

describe('shortCode', () => {
  it('has the requested length and no ambiguous characters', () => {
    const code = shortCode(6);
    expect(code).toHaveLength(6);
    expect(code).toMatch(/^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]+$/);
  });
});
