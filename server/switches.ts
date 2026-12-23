import type { AnbarrDatabase } from './db.ts';

/** What customers can use, switched on and off by the owner in the admin console. Everything starts off. */
const KEYS = {
  airtime: 'desk.airtime',
  electricity: 'desk.electricity',
  /** Adding money to a wallet from a bank card, or from a bank account, on Monime's own page. */
  fromCard: 'add.card',
  fromBank: 'add.bank',
} as const;

export type Switch = keyof typeof KEYS;
export const SWITCHES = Object.keys(KEYS) as Switch[];

export const isOn = (settings: Record<string, string>, name: Switch): boolean => settings[KEYS[name]] === 'open';

export const setSwitch = (db: AnbarrDatabase, name: Switch, on: boolean): Promise<void> =>
  db.setSetting(KEYS[name], on ? 'open' : 'closed');
