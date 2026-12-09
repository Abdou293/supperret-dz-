/**
 * Time helpers.
 *
 * Every timestamp in the database is an ISO-8601 string in UTC with
 * millisecond precision (`2026-03-14T09:15:00.123Z`). Reports group by the
 * shop's LOCAL business day, which may start at a configurable hour (a shop
 * that closes at 01:00 wants those sales on the previous day).
 */

/** ISO-8601 UTC timestamp with milliseconds. */
export type Timestamp = string;

/** Current time as a storage timestamp. */
export function nowIso(): Timestamp {
  return new Date().toISOString();
}

/** Converts a `Date` (or epoch ms) to a storage timestamp. */
export function toIso(value: Date | number): Timestamp {
  return (typeof value === 'number' ? new Date(value) : value).toISOString();
}

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

/** True when `value` is a storage timestamp we produced. */
export function isTimestamp(value: unknown): value is Timestamp {
  return typeof value === 'string' && ISO_RE.test(value) && !Number.isNaN(Date.parse(value));
}

/** `YYYY-MM-DD` local calendar date. */
export type LocalDate = string;

/**
 * The business day a timestamp belongs to, in the machine's local timezone.
 * @param dayStartHour hour the business day starts (0 = midnight, 6 = 06:00)
 */
export function businessDate(at: Date | Timestamp = new Date(), dayStartHour = 0): LocalDate {
  const d = typeof at === 'string' ? new Date(at) : new Date(at.getTime());
  if (dayStartHour > 0 && d.getHours() < dayStartHour) {
    d.setDate(d.getDate() - 1);
  }
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * Inclusive-start / exclusive-end UTC range covering local business days.
 * Use this for every report query so no sale is counted twice.
 */
export function businessDayRange(
  fromDate: LocalDate,
  toDate: LocalDate = fromDate,
  dayStartHour = 0,
): { startIso: Timestamp; endIso: Timestamp } {
  const [fy, fm, fd] = fromDate.split('-').map(Number);
  const [ty, tm, td] = toDate.split('-').map(Number);
  const start = new Date(fy ?? 1970, (fm ?? 1) - 1, fd ?? 1, dayStartHour, 0, 0, 0);
  const end = new Date(ty ?? 1970, (tm ?? 1) - 1, (td ?? 1) + 1, dayStartHour, 0, 0, 0);
  return { startIso: start.toISOString(), endIso: end.toISOString() };
}

/** Whole days between two calendar dates (`to - from`). */
export function daysBetween(from: LocalDate, to: LocalDate): number {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  return Math.round((b - a) / 86_400_000);
}

/** Adds days to a calendar date. */
export function addDays(date: LocalDate, days: number): LocalDate {
  const ms = Date.parse(`${date}T00:00:00Z`) + days * 86_400_000;
  return new Date(ms).toISOString().slice(0, 10);
}

/** Today's local calendar date. */
export function todayLocal(dayStartHour = 0): LocalDate {
  return businessDate(new Date(), dayStartHour);
}
