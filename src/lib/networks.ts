/**
 * Which mobile network a Sierra Leone number is on, read from its first digits. Shared by the
 * screens and the server, so both always agree. Numbers cannot move between networks in Sierra
 * Leone, so the digits settle it. Leave out a prefix nobody has confirmed: the customer is then
 * asked, which is better than sending money to the wrong network.
 */
export type MobileNetwork = 'orange' | 'africell' | 'qmoney';

const PREFIXES: Record<MobileNetwork, string[]> = {
  orange: ['72', '73', '74', '75', '76', '78', '79'],
  africell: ['30', '33', '77', '80', '88', '99'],
  // QCell, by the regulator's notices to the ITU.
  qmoney: ['31', '34'],
};

export const NETWORK_NAMES: Record<MobileNetwork, string> = {
  orange: 'Orange Money',
  africell: 'Afrimoney',
  qmoney: 'QMoney',
};

/** The same networks as phone companies: who the airtime is for, not where money is kept. */
export const PHONE_COMPANIES: Record<MobileNetwork, string> = {
  orange: 'Orange',
  africell: 'Africell',
  qmoney: 'QCell',
};

/** "+232 76 123456", "076123456" and "76123456" → "76123456"; works on a half-typed number too. */
export function localDigits(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (digits.startsWith('232')) return digits.slice(3).replace(/^0/, '');
  return digits.replace(/^0/, '');
}

/** The network as soon as the first digits give it away ("075" is enough), or null. */
export function networkFromStart(raw: string): MobileNetwork | null {
  const prefix = localDigits(raw).slice(0, 2);
  const match = (Object.keys(PREFIXES) as MobileNetwork[]).find((n) => PREFIXES[n].includes(prefix));
  return match ?? null;
}

export function isCompleteNumber(raw: string): boolean {
  return localDigits(raw).length === 8;
}
