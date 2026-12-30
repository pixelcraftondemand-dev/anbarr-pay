import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import type { Queryable } from '../server/guard.ts';
import {
  EXPORT_COLUMNS,
  csvCell,
  exportFileName,
  readExportFilter,
  writeTransactionsCsv,
} from '../server/transactionExport.ts';

// The app's real tables in SQLite (no packages needed), the same way tests/helpers/monitorStore.ts does it.
const MIGRATION = new URL('../supabase/migrations/20261210000000_initial_schema.sql', import.meta.url);
function store(): Queryable & { insert(table: string, row: Record<string, unknown>): void } {
  const sqlite = new DatabaseSync(':memory:');
  for (const sql of fs.readFileSync(MIGRATION, 'utf8').match(/CREATE TABLE[\s\S]*?\n\);/g) ?? []) sqlite.exec(sql);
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

const user = (id: string, over: Record<string, unknown> = {}) => ({
  id, name: `Person ${id}`, handle: id.toLowerCase(), email: `${id.toLowerCase()}@example.com`, phone: '+23276000000',
  role: 'buyer', kyc_tier: 'standard', password_hash: 'x', password_salt: 'x', biometric_credentials_json: '[]',
  created_at: '2026-01-01T00:00:00.000Z', ...over,
});
const tx = (id: string, userId: string, over: Record<string, unknown> = {}) => ({
  id, user_id: userId, type: 'transfer_out', status: 'completed', amount_minor: 10_000, fee_minor: 0, direction: 'debit',
  channel: 'anbarr', counterparty_name: 'Someone', note: '', created_at: '2026-12-01T10:00:00.000Z',
  balance_after_minor: 0, ...over,
});

/** Splits our CSV into rows of cells (handles quoted cells with commas, quotes and line breaks). */
function parseCsv(text: string): string[][] {
  const out: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\r' && text[i + 1] === '\n') { row.push(cell); out.push(row); row = []; cell = ''; i++; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); out.push(row); }
  return out;
}

async function exportAll(s: Queryable, filter = {}) {
  let text = '';
  const count = await writeTransactionsCsv(s, filter, (chunk) => { text += chunk; });
  assert.ok(text.startsWith('\uFEFF'), 'starts with a BOM so Excel reads names in UTF-8');
  const rows = parseCsv(text.slice(1));
  const [head, ...body] = rows;
  assert.deepEqual(head, [...EXPORT_COLUMNS]);
  return { count, body: body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]]))) };
}

test('text a spreadsheet would run as a formula stays text, and commas, quotes and line breaks are quoted', () => {
  assert.equal(csvCell('=HYPERLINK("http://x","click")'), `"'=HYPERLINK(""http://x"",""click"")"`);
  for (const bad of ['+1+1', '-2+3', '@SUM(A1)', '\tcmd', '\rcmd']) assert.ok(csvCell(bad).replace(/^"/, '').startsWith("'"), bad);
  assert.equal(csvCell('Aminata, Freetown'), '"Aminata, Freetown"');
  assert.equal(csvCell('two\nlines'), '"two\nlines"');
  assert.equal(csvCell('plain'), 'plain');
  assert.equal(csvCell(null), '');
  assert.equal(csvCell('-12.50', { numeric: true }), '-12.50', 'our own numbers are not touched');
});

test('the filter takes dates and a known type, and refuses anything else', () => {
  assert.deepEqual(readExportFilter({}), {});
  assert.deepEqual(readExportFilter({ from: '2026-12-01', to: '2026-12-26', type: 'deposit' }), {
    from: '2026-12-01', to: '2026-12-26', type: 'deposit',
  });
  assert.deepEqual(readExportFilter({ type: 'all' }), {});
  assert.ok('error' in readExportFilter({ from: '01/12/2026' }));
  assert.ok('error' in readExportFilter({ from: '2026-12-26', to: '2026-12-01' }));
  assert.ok('error' in readExportFilter({ type: "deposit' OR 1=1 --" }));
  assert.ok('error' in readExportFilter({ to: '2026-13-45' }));
});

test('every transaction comes out, in order, with mobile money details and without bill tokens', async () => {
  const s = store();
  s.insert('users', user('USR-A', { name: 'Aminata Kamara', handle: 'aminata' }));
  s.insert('users', user('USR-B', { name: '=cmd|calc', handle: 'bobby' }));
  // A transfer is two ledger lines: the sender's debit and the receiver's credit.
  s.insert('transactions', tx('TXN-2', 'USR-A', {
    type: 'transfer_out', amount_minor: 250_050, counterparty_name: '=cmd|calc', counterparty_handle: '@bobby',
    created_at: '2026-12-02T09:00:00.000Z', balance_after_minor: 10_000,
  }));
  s.insert('transactions', tx('TXN-3', 'USR-B', {
    type: 'transfer_in', direction: 'credit', amount_minor: 250_050, counterparty_name: 'Aminata Kamara',
    counterparty_handle: '@aminata', created_at: '2026-12-02T09:00:00.000Z', balance_after_minor: 250_050,
  }));
  s.insert('transactions', tx('TXN-1', 'USR-A', {
    type: 'deposit', direction: 'credit', channel: 'orange_money', amount_minor: 260_050, counterparty_name: 'Orange Money',
    created_at: '2026-12-01T08:00:00.000Z', balance_after_minor: 260_050,
  }));
  s.insert('transactions', tx('TXN-4', 'USR-A', {
    type: 'withdrawal', channel: 'afrimoney', amount_minor: 5_000, fee_minor: 50, counterparty_name: 'Afrimoney',
    created_at: '2026-12-03T12:00:00.000Z', balance_after_minor: 4_950,
  }));
  s.insert('transactions', tx('TXN-5', 'USR-A', {
    type: 'bill_payment', amount_minor: 1_000, counterparty_name: 'EDSA · Home', counterparty_handle: '0123456789',
    receipt_token: '1111-2222-3333-4444-5555', note: 'EDSA payment', created_at: '2026-12-04T12:00:00.000Z',
  }));
  const rail = {
    kind: 'withdrawal', user_id: 'USR-A', network: 'afrimoney', phone: '+23230123456', amount_minor: 5_000,
    fee_minor: 50, idempotency_key: 'k1', transaction_id: 'TXN-4', created_at: '2026-12-03T12:00:00.000Z',
  };
  s.insert('rail_movements', { ...rail, id: 'RM-1', status: 'failed', provider_ref: 'MON-old', updated_at: '2026-12-03T12:01:00.000Z' });
  s.insert('rail_movements', {
    ...rail, id: 'RM-2', kind: 'withdrawal_retry', status: 'completed', provider_ref: 'MON-new', updated_at: '2026-12-03T12:05:00.000Z',
  });

  const { count, body } = await exportAll(s);
  assert.equal(count, 5);
  assert.deepEqual(body.map((r) => r['Transaction ID']), ['TXN-1', 'TXN-2', 'TXN-3', 'TXN-4', 'TXN-5']);

  const [deposit, sent, received, cashOut, bill] = body;
  assert.equal(deposit['Amount'], '2600.50');
  assert.equal(deposit['From'], 'Orange Money');
  assert.equal(deposit['To'], 'aminata');
  assert.equal(sent['From'], 'aminata');
  assert.equal(sent['To'], 'bobby');
  assert.equal(sent['Counterparty name'], "'=cmd|calc", 'a formula in a name stays text');
  assert.equal(received['Account name'], "'=cmd|calc");
  assert.equal(received['From'], 'aminata');
  assert.equal(received['To'], 'bobby');
  assert.equal(cashOut['Fee'], '0.50');
  assert.equal(cashOut['Network'], 'afrimoney');
  assert.equal(cashOut['Mobile money number'], "'+23230123456");
  assert.equal(cashOut['Provider reference'], 'MON-new', 'the newest attempt is shown');
  assert.equal(cashOut['Mobile money status'], 'completed');
  assert.equal(cashOut['Currency'], 'SLE');
  assert.equal(bill['Counterparty handle or account number'], '0123456789');
  assert.ok(!Object.values(bill).some((v) => v.includes('1111-2222')), 'electricity tokens are never in the file');
});

test('large ledgers come out in pages without losing or repeating rows that share a time', async () => {
  const s = store();
  s.insert('users', user('USR-A'));
  for (let i = 0; i < 2_345; i++) {
    // Many rows share the same created_at, which is where simple paging goes wrong.
    s.insert('transactions', tx(`TXN-${String(i).padStart(5, '0')}`, 'USR-A', {
      created_at: `2026-12-${String(1 + (i % 3)).padStart(2, '0')}T00:00:00.000Z`,
    }));
  }
  const chunks: string[] = [];
  const count = await writeTransactionsCsv(s, {}, (c) => { chunks.push(c); });
  assert.equal(count, 2_345);
  assert.ok(chunks.length >= 4, 'written page by page, not all at once');
  const ids = parseCsv(chunks.join('').slice(1)).slice(1).map((r) => r[1]);
  assert.equal(ids.length, 2_345);
  assert.equal(new Set(ids).size, 2_345);
});

test('date and type filters pick the right rows, with the end date included', async () => {
  const s = store();
  s.insert('users', user('USR-A'));
  s.insert('transactions', tx('TXN-1', 'USR-A', { type: 'deposit', created_at: '2026-11-30T23:59:59.000Z' }));
  s.insert('transactions', tx('TXN-2', 'USR-A', { type: 'deposit', created_at: '2026-12-01T00:00:00.000Z' }));
  s.insert('transactions', tx('TXN-3', 'USR-A', { type: 'withdrawal', created_at: '2026-12-10T12:00:00.000Z' }));
  s.insert('transactions', tx('TXN-4', 'USR-A', { type: 'deposit', created_at: '2026-12-10T23:59:59.999Z' }));
  s.insert('transactions', tx('TXN-5', 'USR-A', { type: 'deposit', created_at: '2026-12-11T00:00:00.000Z' }));
  const ids = async (filter: object) => (await exportAll(s, filter)).body.map((r) => r['Transaction ID']);
  assert.deepEqual(await ids({ from: '2026-12-01', to: '2026-12-10' }), ['TXN-2', 'TXN-3', 'TXN-4']);
  assert.deepEqual(await ids({ from: '2026-12-01', to: '2026-12-10', type: 'deposit' }), ['TXN-2', 'TXN-4']);
  assert.deepEqual(await ids({ to: '2026-11-30' }), ['TXN-1']);
  assert.deepEqual(await ids({ type: 'card_load' }), []);
});

test('file names say what is inside', () => {
  assert.equal(exportFileName({}, '2026-12-26'), 'anbarr-pay-transactions-all-to-2026-12-26.csv');
  assert.equal(
    exportFileName({ from: '2026-12-01', type: 'deposit' }, '2026-12-26'),
    'anbarr-pay-transactions-deposit-2026-12-01-to-2026-12-26.csv',
  );
});
