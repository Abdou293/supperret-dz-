import { describe, expect, it } from 'vitest';
import {
  addDays,
  businessDate,
  businessDayRange,
  daysBetween,
  isTimestamp,
  nowIso,
  toIso,
} from '../src/time.js';

describe('timestamps', () => {
  it('produces a valid UTC ISO string', () => {
    expect(isTimestamp(nowIso())).toBe(true);
    expect(isTimestamp(toIso(0))).toBe(true);
    expect(isTimestamp('2026-03-14T09:15:00.123Z')).toBe(true);
  });

  it('rejects non-UTC or malformed strings', () => {
    expect(isTimestamp('2026-03-14 09:15:00')).toBe(false);
    expect(isTimestamp('2026-03-14T09:15:00+01:00')).toBe(false);
    expect(isTimestamp(123)).toBe(false);
  });
});

describe('businessDate', () => {
  it('uses the local calendar day by default', () => {
    const d = new Date(2026, 2, 14, 23, 30); // local 14 March 23:30
    expect(businessDate(d)).toBe('2026-03-14');
  });

  it('pushes early-morning sales onto the previous business day', () => {
    const d = new Date(2026, 2, 15, 1, 15); // local 15 March 01:15
    expect(businessDate(d, 6)).toBe('2026-03-14');
    expect(businessDate(d, 0)).toBe('2026-03-15');
  });
});

describe('businessDayRange', () => {
  it('covers exactly one day and is half-open', () => {
    const { startIso, endIso } = businessDayRange('2026-03-14');
    expect(Date.parse(endIso) - Date.parse(startIso)).toBe(86_400_000);
  });

  it('covers a multi-day range', () => {
    const { startIso, endIso } = businessDayRange('2026-03-01', '2026-03-31');
    expect(Date.parse(endIso) - Date.parse(startIso)).toBe(31 * 86_400_000);
  });

  it('shifts with the business day start hour', () => {
    const plain = businessDayRange('2026-03-14', '2026-03-14', 0);
    const shifted = businessDayRange('2026-03-14', '2026-03-14', 6);
    expect(Date.parse(shifted.startIso) - Date.parse(plain.startIso)).toBe(6 * 3_600_000);
  });
});

describe('date maths', () => {
  it('counts days between dates', () => {
    expect(daysBetween('2026-03-01', '2026-03-31')).toBe(30);
    expect(daysBetween('2026-03-31', '2026-03-01')).toBe(-30);
    expect(daysBetween('2026-02-28', '2026-03-01')).toBe(1); // 2026 is not a leap year
  });

  it('adds days across month ends', () => {
    expect(addDays('2026-02-28', 1)).toBe('2026-03-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });
});
