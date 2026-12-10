import { describe, expect, it } from 'vitest';
import { ScanDetector } from '../src/scanner.js';
import { makeEmbeddedBarcode, parseEmbeddedBarcode } from '../src/barcode.js';

/** Types a string with a fixed gap between keys, then Enter. */
function type(d: ScanDetector, text: string, gapMs: number, startMs = 1_000, enterGapMs = gapMs): { scan: string | null; endMs: number } {
  let t = startMs;
  let scan: string | null = null;
  for (const ch of text) {
    const r = d.feed(ch, t);
    if (r !== null) scan = r.code;
    t += gapMs;
  }
  const r = d.feed('Enter', t - gapMs + enterGapMs);
  if (r !== null) scan = r.code;
  return { scan, endMs: t };
}

describe('ScanDetector', () => {
  it('recognises a scanner: fast keys then Enter', () => {
    expect(type(new ScanDetector(), '6130000000012', 8).scan).toBe('6130000000012');
  });

  it('recognises a slowish scanner (30 ms per key)', () => {
    expect(type(new ScanDetector(), '6130000000012', 30).scan).toBe('6130000000012');
  });

  it('does not mistake a person typing for a scan', () => {
    expect(type(new ScanDetector(), '6130000000012', 180).scan).toBeNull();
    expect(type(new ScanDetector(), 'حليب', 150).scan).toBeNull();
  });

  it('ignores a too-short burst (a double key press)', () => {
    expect(type(new ScanDetector(), '12', 5).scan).toBeNull();
  });

  it('a person pausing mid-way restarts the buffer, so only the fast tail counts', () => {
    const d = new ScanDetector();
    d.feed('1', 1_000);
    d.feed('2', 1_400); // slow: starts over
    expect(d.pending).toBe('2');
  });

  it('Enter long after the last character is not a scan', () => {
    expect(type(new ScanDetector(), '6130000000012', 8, 1_000, 400).scan).toBeNull();
  });

  it('modifier and function keys are ignored and do not break a scan', () => {
    const d = new ScanDetector();
    let t = 1_000;
    for (const ch of '613000') {
      d.feed(ch, t);
      t += 5;
      d.feed('Shift', t);
    }
    expect(d.feed('Enter', t)?.code).toBe('613000');
  });

  it('handles back-to-back scans', () => {
    const d = new ScanDetector();
    const a = type(d, '6130000000012', 6);
    const b = type(d, '6130000000029', 6, a.endMs + 300);
    expect([a.scan, b.scan]).toEqual(['6130000000012', '6130000000029']);
  });

  it('supports scanners that send no Enter (flush after silence)', () => {
    const d = new ScanDetector();
    let t = 1_000;
    for (const ch of '6130000000012') {
      d.feed(ch, t);
      t += 6;
    }
    expect(d.poll(t + 20)).toBeNull();
    expect(d.poll(t + 200)?.code).toBe('6130000000012');
    expect(d.pending).toBe('');
  });

  it('Tab as a suffix also ends a scan', () => {
    const d = new ScanDetector();
    let t = 1_000;
    for (const ch of '6130000000012') {
      d.feed(ch, t);
      t += 6;
    }
    expect(d.feed('Tab', t)?.code).toBe('6130000000012');
  });
});

describe('scale labels (embedded EAN-13)', () => {
  it('builds and parses a weight label', () => {
    const code = makeEmbeddedBarcode('2', '12345', 1_500); // 1 500 g
    expect(code).toHaveLength(13);
    expect(parseEmbeddedBarcode(code, '2')).toEqual({ plu: '12345', pluTrimmed: '12345', value: 1_500 });
  });

  it('keeps leading zeros in the PLU and offers the trimmed form', () => {
    const parsed = parseEmbeddedBarcode(makeEmbeddedBarcode('2', '00123', 250), '2');
    expect(parsed).toMatchObject({ plu: '00123', pluTrimmed: '123', value: 250 });
  });

  it('supports a longer prefix, leaving a shorter PLU', () => {
    const code = makeEmbeddedBarcode('20', '1234', 999);
    expect(parseEmbeddedBarcode(code, '20')).toMatchObject({ plu: '1234', value: 999 });
    expect(() => makeEmbeddedBarcode('20', '12345', 1)).toThrow();
  });

  it('rejects a wrong check digit, wrong length and wrong prefix', () => {
    const code = makeEmbeddedBarcode('2', '12345', 1_500);
    const broken = code.slice(0, 12) + String((Number(code[12]) + 1) % 10);
    expect(parseEmbeddedBarcode(broken, '2')).toBeNull();
    expect(parseEmbeddedBarcode(code.slice(1), '2')).toBeNull();
    expect(parseEmbeddedBarcode('6130000000012', '2')).toBeNull();
    expect(parseEmbeddedBarcode('abcdefghijklm', '2')).toBeNull();
  });

  it('refuses silly values', () => {
    expect(() => makeEmbeddedBarcode('2', '1', 100_000)).toThrow();
    expect(() => makeEmbeddedBarcode('2', '1', -1)).toThrow();
  });
});
