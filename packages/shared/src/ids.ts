/**
 * UUID v7 generation (RFC 9562).
 *
 * Layout: 48-bit Unix millisecond timestamp | version 7 | 12-bit monotonic
 * counter | variant 10 | 62 random bits.
 *
 * Why v7: rows sort by creation time, so SQLite B-tree inserts stay at the
 * right edge of the index and the cloud can page by id. The 12-bit counter
 * guarantees ids created inside the same millisecond still sort in order,
 * which the append-only sale/stock ledgers rely on.
 */

const HEX = '0123456789abcdef';

let lastTimestamp = -1;
let counter = 0;

function randomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length);
  const c = (globalThis as { crypto?: { getRandomValues?: (array: Uint8Array) => Uint8Array } }).crypto;
  if (c?.getRandomValues !== undefined) {
    c.getRandomValues(out);
    return out;
  }
  throw new Error('No cryptographic random source available (crypto.getRandomValues missing)');
}

function hex(byte: number): string {
  return (HEX[(byte >>> 4) & 0x0f] ?? '0') + (HEX[byte & 0x0f] ?? '0');
}

/**
 * Generates a monotonic UUID v7.
 * @param now millisecond timestamp to embed; defaults to `Date.now()`
 */
export function uuidv7(now: number = Date.now()): string {
  let ts = Math.floor(now);
  if (ts <= lastTimestamp) {
    // Same millisecond (or a clock that went backwards): keep going forward.
    counter += 1;
    if (counter > 0x0fff) {
      counter = 0;
      lastTimestamp += 1;
    }
    ts = lastTimestamp;
  } else {
    lastTimestamp = ts;
    counter = 0;
  }

  const rnd = randomBytes(8);
  const b = new Uint8Array(16);

  // 48-bit big-endian timestamp
  b[0] = Math.floor(ts / 2 ** 40) & 0xff;
  b[1] = Math.floor(ts / 2 ** 32) & 0xff;
  b[2] = Math.floor(ts / 2 ** 24) & 0xff;
  b[3] = Math.floor(ts / 2 ** 16) & 0xff;
  b[4] = Math.floor(ts / 2 ** 8) & 0xff;
  b[5] = ts & 0xff;

  // version 7 + top 4 bits of the counter
  b[6] = 0x70 | ((counter >>> 8) & 0x0f);
  b[7] = counter & 0xff;

  // variant 10 + random
  b[8] = 0x80 | ((rnd[0] ?? 0) & 0x3f);
  for (let i = 9; i < 16; i += 1) b[i] = rnd[i - 8] ?? 0;

  let s = '';
  for (let i = 0; i < 16; i += 1) {
    s += hex(b[i] ?? 0);
    if (i === 3 || i === 5 || i === 7 || i === 9) s += '-';
  }
  return s;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** True when `value` is a syntactically valid lowercase-or-uppercase UUID. */
export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value);
}

/** True when `value` is a UUID whose version nibble is 7. */
export function isUuidV7(value: unknown): value is string {
  return isUuid(value) && value[14] === '7';
}

/** Reads the embedded millisecond timestamp out of a UUID v7. */
export function uuidv7Timestamp(uuid: string): number {
  if (!isUuidV7(uuid)) throw new Error(`not a UUID v7: ${uuid}`);
  const h = uuid.replace(/-/g, '').slice(0, 12);
  return parseInt(h, 16);
}

/**
 * Resets the monotonic counter. Tests only — never call this in the app,
 * it can make two ids collide inside one millisecond.
 */
export function __resetUuidv7StateForTests(): void {
  lastTimestamp = -1;
  counter = 0;
}

/** A short, human-friendly code (no ambiguous characters) for pairing/receipts. */
const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

/** Generates a random human-readable code, e.g. `K7M2P9`. */
export function shortCode(length = 6): string {
  const bytes = randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += CODE_ALPHABET[(bytes[i] ?? 0) % CODE_ALPHABET.length];
  }
  return out;
}
