/**
 * The PIN policy, mirrored in the renderer.
 *
 * The main process is the authority (`src/main/security/pin.ts`); this copy
 * exists only so the wizard can say "don't use 1234" as the shopkeeper types,
 * instead of after a round trip. The two must agree, which the test
 * `tests/pin-policy-parity.test.ts` enforces.
 */

export const PIN_MIN_LENGTH = 4;
export const PIN_MAX_LENGTH = 8;

export type PinRejectionKey =
  | 'pin.error.length'
  | 'pin.error.digits_only'
  | 'pin.error.all_same'
  | 'pin.error.sequential';

/** @returns `null` when the PIN is acceptable, otherwise the i18n key to show */
export function validatePinClientSide(pin: string): PinRejectionKey | null {
  if (typeof pin !== 'string' || pin.length < PIN_MIN_LENGTH || pin.length > PIN_MAX_LENGTH) {
    return 'pin.error.length';
  }
  if (!/^[0-9]+$/.test(pin)) return 'pin.error.digits_only';
  if (/^(\d)\1+$/.test(pin)) return 'pin.error.all_same';

  let ascending = true;
  let descending = true;
  for (let i = 1; i < pin.length; i += 1) {
    const prev = pin.charCodeAt(i - 1);
    const cur = pin.charCodeAt(i);
    if (cur !== prev + 1) ascending = false;
    if (cur !== prev - 1) descending = false;
  }
  if (ascending || descending) return 'pin.error.sequential';

  return null;
}
