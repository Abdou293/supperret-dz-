/**
 * Error codes crossing the IPC boundary.
 *
 * An `Error` thrown in the main process cannot keep its class across IPC, so
 * every failure is serialised to `{ code, messageKey, details }`. The renderer
 * maps `messageKey` through i18n, which is why the Arabic UI never shows a raw
 * English stack trace to a shopkeeper.
 */

export const ERROR_CODES = [
  'UNKNOWN',
  'VALIDATION',
  'NOT_FOUND',
  'CONFLICT',
  'PERMISSION_DENIED',
  'NOT_AUTHENTICATED',
  'PIN_INVALID',
  'ACCOUNT_LOCKED',
  'LICENSE_INVALID',
  'LICENSE_EXPIRED',
  'READ_ONLY_MODE',
  'DB_BUSY',
  'DB_CORRUPT',
  'MIGRATION_FAILED',
  'PRINTER_UNAVAILABLE',
  'INSUFFICIENT_STOCK',
  'CREDIT_LIMIT_EXCEEDED',
  'SHIFT_NOT_OPEN',
  'SHIFT_ALREADY_OPEN',
  'SALE_FINALIZED',
  'IMPORT_FAILED',
  'BACKUP_FAILED',
  'SYNC_DISABLED',
  'SYNC_FAILED',
  'RATE_LIMITED',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

/** The wire shape of a failure. */
export interface SerializedError {
  code: ErrorCode;
  /** i18n key, e.g. `errors.pin_invalid`. */
  messageKey: string;
  /** Developer-facing English message; shown only in the diagnostics log. */
  message: string;
  /** Interpolation values for the i18n message and extra context for logs. */
  details?: Record<string, unknown>;
}

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly messageKey: string;
  readonly details: Record<string, unknown> | undefined;

  constructor(
    code: ErrorCode,
    message: string,
    options: { messageKey?: string; details?: Record<string, unknown>; cause?: unknown } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'AppError';
    this.code = code;
    this.messageKey = options.messageKey ?? `errors.${code.toLowerCase()}`;
    this.details = options.details;
  }

  toJSON(): SerializedError {
    const out: SerializedError = { code: this.code, messageKey: this.messageKey, message: this.message };
    if (this.details !== undefined) out.details = this.details;
    return out;
  }

  static validation(message: string, details?: Record<string, unknown>): AppError {
    return new AppError('VALIDATION', message, details === undefined ? {} : { details });
  }

  static notFound(what: string, id?: string): AppError {
    return new AppError('NOT_FOUND', `${what} not found${id === undefined ? '' : `: ${id}`}`, {
      details: { what, ...(id === undefined ? {} : { id }) },
    });
  }
}

/** Turns anything thrown into the wire shape. */
export function serializeError(error: unknown): SerializedError {
  if (error instanceof AppError) return error.toJSON();
  if (error instanceof Error) {
    return { code: 'UNKNOWN', messageKey: 'errors.unknown', message: error.message };
  }
  return { code: 'UNKNOWN', messageKey: 'errors.unknown', message: String(error) };
}

/** Discriminated result used by every IPC call. */
export type IpcResult<T> = { ok: true; data: T } | { ok: false; error: SerializedError };

/** True when `value` is the wire shape of a failure. */
export function isSerializedError(value: unknown): value is SerializedError {
  return (
    typeof value === 'object' &&
    value !== null &&
    'code' in value &&
    'messageKey' in value &&
    typeof (value as SerializedError).code === 'string'
  );
}
