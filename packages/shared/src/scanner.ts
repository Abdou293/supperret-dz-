/**
 * Tells a barcode scanner from a person typing.
 *
 * A USB "keyboard wedge" scanner sends the digits as key presses, each a few
 * milliseconds after the last, then Enter. A person types a key every 100–300
 * ms. So: characters that arrive close together, ending in Enter, are a scan.
 *
 * The detector works on `(key, time)` pairs and has no DOM in it, so it is
 * tested with simulated timings. The till feeds it from `keydown` events.
 */

export interface ScanDetectorOptions {
  /** Largest gap between two characters of one scan (ms). Scanners are < 30 ms; humans > 80 ms. */
  maxGapMs?: number;
  /** A burst shorter than this is never a scan (a stray double key press). */
  minLength?: number;
  /** For scanners with no Enter suffix: flush after this much silence (ms). */
  idleFlushMs?: number;
}

export interface Scan {
  code: string;
}

export class ScanDetector {
  private readonly maxGapMs: number;
  private readonly minLength: number;
  private readonly idleFlushMs: number;
  private buffer = '';
  private last = 0;

  constructor(options: ScanDetectorOptions = {}) {
    this.maxGapMs = options.maxGapMs ?? 50;
    this.minLength = options.minLength ?? 4;
    this.idleFlushMs = options.idleFlushMs ?? 120;
  }

  /** What has been collected so far (for the UI to swallow or show). */
  get pending(): string {
    return this.buffer;
  }

  /**
   * Feeds one key press. Returns a `Scan` when Enter completes a burst.
   * `key` is `KeyboardEvent.key`: a single character, or a name like 'Enter'.
   */
  feed(key: string, timeMs: number): Scan | null {
    if (key === 'Enter' || key === 'Tab') {
      const done = this.buffer.length >= this.minLength && timeMs - this.last <= this.maxGapMs ? { code: this.buffer } : null;
      this.buffer = '';
      return done;
    }
    if (key.length !== 1) return null; // Shift, arrows, F-keys… never part of a scan
    if (this.buffer !== '' && timeMs - this.last > this.maxGapMs) this.buffer = ''; // too slow: a person, start over
    this.buffer += key;
    this.last = timeMs;
    return null;
  }

  /** Call from a timer: returns a scan for scanners that send no Enter. */
  poll(timeMs: number): Scan | null {
    if (this.buffer.length >= this.minLength && timeMs - this.last >= this.idleFlushMs) {
      const code = this.buffer;
      this.buffer = '';
      return { code };
    }
    if (this.buffer !== '' && this.buffer.length < this.minLength && timeMs - this.last >= this.idleFlushMs) this.buffer = '';
    return null;
  }

  reset(): void {
    this.buffer = '';
  }
}
