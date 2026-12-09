import { describe, expect, it } from 'vitest';
import { AppError, ERROR_CODES, isSerializedError, serializeError } from '../src/errors.js';

describe('AppError', () => {
  it('derives an i18n key from the code', () => {
    const e = new AppError('PIN_INVALID', 'bad pin');
    expect(e.messageKey).toBe('errors.pin_invalid');
    expect(e.toJSON()).toEqual({ code: 'PIN_INVALID', messageKey: 'errors.pin_invalid', message: 'bad pin' });
  });

  it('carries details', () => {
    const e = AppError.validation('too big', { max: 10 });
    expect(e.code).toBe('VALIDATION');
    expect(e.toJSON().details).toEqual({ max: 10 });
  });

  it('builds a not-found error', () => {
    const e = AppError.notFound('Product', 'abc');
    expect(e.code).toBe('NOT_FOUND');
    expect(e.message).toContain('abc');
  });
});

describe('serializeError', () => {
  it('passes AppError through', () => {
    expect(serializeError(new AppError('DB_BUSY', 'locked')).code).toBe('DB_BUSY');
  });

  it('wraps a plain Error and a thrown string', () => {
    expect(serializeError(new Error('boom'))).toEqual({
      code: 'UNKNOWN',
      messageKey: 'errors.unknown',
      message: 'boom',
    });
    expect(serializeError('boom').code).toBe('UNKNOWN');
  });

  it('round-trips through isSerializedError', () => {
    expect(isSerializedError(serializeError(new Error('x')))).toBe(true);
    expect(isSerializedError({})).toBe(false);
  });
});

describe('error codes', () => {
  it('are unique', () => {
    expect(new Set(ERROR_CODES).size).toBe(ERROR_CODES.length);
  });
});
