/**
 * Anbarr Pay account numbers: 10 digits. The first is never 0, so a number is not mistaken for a
 * phone number written the local way. The last is a check digit, so a wrong digit is caught while
 * it is being typed, before any money moves.
 */
export function withCheckDigit(nine: string): string {
  let sum = 0;
  for (let i = 0; i < nine.length; i += 1) {
    let digit = Number(nine[nine.length - 1 - i]);
    if (i % 2 === 0) digit = digit * 2 > 9 ? digit * 2 - 9 : digit * 2;
    sum += digit;
  }
  return nine + String((10 - (sum % 10)) % 10);
}

const tenDigits = (raw: unknown): string | null => {
  const text = String(raw ?? '').trim();
  if (!/^[\d\s-]+$/.test(text)) return null;
  const digits = text.replace(/\D/g, '');
  return /^[1-9]\d{9}$/.test(digits) ? digits : null;
};

/** "482 190 3776" → "4821903776"; null for anything that is not a real account number. */
export function accountNumberFrom(raw: unknown): string | null {
  const digits = tenDigits(raw);
  return digits && withCheckDigit(digits.slice(0, 9)) === digits ? digits : null;
}

/** Right length, wrong check digit: somebody mistyped an account number. */
export const isMistypedAccountNumber = (raw: unknown): boolean => tenDigits(raw) !== null && accountNumberFrom(raw) === null;

/** "4821903776" → "482 190 3776", the way people read a number out loud. */
export const showAccountNumber = (number: string): string => number.replace(/^(\d{3})(\d{3})(\d{4})$/, '$1 $2 $3');
