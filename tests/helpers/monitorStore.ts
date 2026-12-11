import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { GUARD_SCHEMA, type Queryable } from '../../server/guard';

const MIGRATION = new URL('../../supabase/migrations/20261210000000_initial_schema.sql', import.meta.url);

/** The app's real table definitions in an in-memory SQLite database, for running the monitoring SQL. */
export function createMonitorStore(): Queryable & { insert(table: string, row: Record<string, unknown>): void } {
  const sqlite = new DatabaseSync(':memory:');
  const tables = fs.readFileSync(MIGRATION, 'utf8').match(/CREATE TABLE[\s\S]*?\n\);/g) ?? [];
  for (const sql of [...tables, ...GUARD_SCHEMA]) sqlite.exec(sql);
  return {
    async query(text, params = []) {
      return { rows: sqlite.prepare(text.replace(/\$(\d+)/g, '?$1')).all(...(params as string[])) };
    },
    insert(table, row) {
      const keys = Object.keys(row);
      sqlite
        .prepare(`INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`)
        .run(...(Object.values(row) as string[]));
    },
  };
}

export const userRow = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  name: `Person ${id}`,
  handle: id.toLowerCase().replace(/\W/g, '_'),
  email: `${id.toLowerCase()}@example.com`,
  phone: '+23276000000',
  role: 'buyer',
  kyc_tier: 'standard',
  password_hash: 'x',
  password_salt: 'x',
  biometric_credentials_json: '[]',
  created_at: new Date(Date.now() - 90 * 86_400_000).toISOString(),
  ...over,
});

let txCount = 0;
export const paymentRow = (userId: string, over: Record<string, unknown> = {}) => ({
  id: `TXN-${(txCount += 1)}`,
  user_id: userId,
  type: 'transfer_out',
  status: 'completed',
  amount_minor: 10_000,
  direction: 'debit',
  channel: 'anbarr',
  counterparty_name: 'Someone',
  note: '',
  created_at: new Date().toISOString(),
  balance_after_minor: 0,
  ...over,
});
