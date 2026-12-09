import { appendFileSync, existsSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

/**
 * A tiny synchronous file logger.
 *
 * Synchronous on purpose: when the app is dying (power cut, crash) an async
 * write never reaches the disk, and the crash line is exactly the one the shop
 * will send us on a USB drive for support.
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export interface LoggerOptions {
  dir: string;
  /** Base file name without extension. Default `app`. */
  name?: string;
  /** Lowest level written. Default `info` (`debug` when NODE_ENV=development). */
  level?: LogLevel;
  /** Rotate once the file passes this many bytes. Default 2 MB. */
  maxBytes?: number;
  /** Keep this many rotated files. Default 5. */
  keep?: number;
  /** Also mirror to the console. Default true in development. */
  console?: boolean;
}

export interface Logger {
  debug: (message: string, meta?: Record<string, unknown>) => void;
  info: (message: string, meta?: Record<string, unknown>) => void;
  warn: (message: string, meta?: Record<string, unknown>) => void;
  error: (message: string, meta?: Record<string, unknown>) => void;
  /** Child logger that prefixes every line with `[scope]`. */
  child: (scope: string) => Logger;
  /** Absolute path of the current log file. */
  file: string;
}

function redact(meta: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(meta)) {
    out[/pin|password|secret|token|key|hash|salt/i.test(key) ? `${key}` : key] =
      /pin|password|secret|token|hash|salt/i.test(key) ? '[redacted]' : value;
  }
  return out;
}

export function createLogger(options: LoggerOptions): Logger {
  const {
    dir,
    name = 'app',
    level = process.env.NODE_ENV === 'development' ? 'debug' : 'info',
    maxBytes = 2 * 1024 * 1024,
    keep = 5,
    console: toConsole = process.env.NODE_ENV === 'development',
  } = options;

  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${name}.log`);
  const threshold = LEVEL_ORDER[level];

  function rotate(): void {
    try {
      if (!existsSync(file) || statSync(file).size < maxBytes) return;
      renameSync(file, join(dir, `${name}.${Date.now()}.log`));
      const old = readdirSync(dir)
        .filter((f) => f.startsWith(`${name}.`) && f.endsWith('.log') && f !== `${name}.log`)
        .sort()
        .reverse();
      for (const stale of old.slice(keep)) {
        try {
          unlinkSync(join(dir, stale));
        } catch {
          /* best effort */
        }
      }
    } catch {
      /* logging must never throw */
    }
  }

  function write(lvl: LogLevel, scope: string | null, message: string, meta?: Record<string, unknown>): void {
    if (LEVEL_ORDER[lvl] < threshold) return;
    const parts = [new Date().toISOString(), lvl.toUpperCase().padEnd(5)];
    if (scope !== null) parts.push(`[${scope}]`);
    parts.push(message);
    if (meta !== undefined && Object.keys(meta).length > 0) {
      parts.push(JSON.stringify(redact(meta)));
    }
    const line = `${parts.join(' ')}\n`;
    if (toConsole) process.stdout.write(line);
    try {
      rotate();
      appendFileSync(file, line, 'utf8');
    } catch {
      /* a full disk must not crash the till */
    }
  }

  function make(scope: string | null): Logger {
    return {
      debug: (m, meta) => write('debug', scope, m, meta),
      info: (m, meta) => write('info', scope, m, meta),
      warn: (m, meta) => write('warn', scope, m, meta),
      error: (m, meta) => write('error', scope, m, meta),
      child: (s) => make(scope === null ? s : `${scope}:${s}`),
      file,
    };
  }

  return make(null);
}

/** A logger that writes nowhere — for tests. */
export function nullLogger(): Logger {
  const noop = (): void => {};
  const self: Logger = {
    debug: noop,
    info: noop,
    warn: noop,
    error: noop,
    child: () => self,
    file: '',
  };
  return self;
}
