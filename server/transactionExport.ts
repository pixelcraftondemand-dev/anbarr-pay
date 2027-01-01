import type { Queryable } from './guard.ts';

/**
 * The admin's spreadsheet of every transaction (GET /api/admin/transactions/export). One row per
 * ledger line in `transactions`, so a wallet-to-wallet transfer shows twice: the sender's debit
 * and the receiver's credit. Mobile money details (network, number, provider reference) come
 * from the rail movement that carried the money, when there is one.
 *
 * Rows are read in pages ordered by (created_at, id) and written as they come, so a large ledger
 * never sits in memory and the download starts at once.
 *
 * Left out on purpose: electricity and airtime tokens (receipt_token, which work like cash), card
 * numbers, bank account numbers and ID numbers. None of those live in this table anyway apart from
 * the tokens.
 */

export const EXPORT_TYPES = [
  'deposit',
  'withdrawal',
  'transfer_out',
  'transfer_in',
  'escrow_hold',
  'escrow_release',
  'reserve_release',
  'escrow_refund',
  'card_load',
  'card_unload',
  'bill_payment',
  'airtime',
  'agent_cash_in',
  'agent_cash_out',
  'fundraiser_contribution',
  'fundraiser_payout',
  'osusu_payment',
  'osusu_payout',
  'osusu_return',
  'loan_given',
  'loan_received',
  'loan_payment',
  'loan_repaid',
  'gateway_checkout',
] as const;

export interface ExportFilter {
  /** First day included, YYYY-MM-DD (UTC). */
  from?: string;
  /** Last day included, YYYY-MM-DD (UTC). */
  to?: string;
  type?: (typeof EXPORT_TYPES)[number];
}

export const EXPORT_COLUMNS = [
  'Date and time (UTC)',
  'Transaction ID',
  'Type',
  'Direction',
  'Status',
  'Amount',
  'Fee',
  'Currency',
  'From',
  'To',
  'Account ID',
  'Account name',
  'Account handle (without @)',
  'Account email',
  'Counterparty name',
  'Counterparty handle or account number',
  'Channel',
  'Network',
  'Mobile money number',
  'Provider reference',
  'Mobile money status',
  'Order or checkout ID',
  'Note',
  'Balance after',
] as const;

const PAGE_SIZE = 1000;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Reads the filter from a query string. Anything unexpected is ignored rather than trusted. */
export function readExportFilter(query: Record<string, unknown>): ExportFilter | { error: string } {
  const pick = (key: string) => (typeof query[key] === 'string' ? (query[key] as string).trim() : '');
  const filter: ExportFilter = {};
  for (const key of ['from', 'to'] as const) {
    const value = pick(key);
    if (!value) continue;
    if (!DAY_RE.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) {
      return { error: `Pick a valid ${key === 'from' ? 'start' : 'end'} date.` };
    }
    filter[key] = value;
  }
  if (filter.from && filter.to && filter.from > filter.to) return { error: 'The start date is after the end date.' };
  const type = pick('type');
  if (type && type !== 'all') {
    if (!(EXPORT_TYPES as readonly string[]).includes(type)) return { error: 'Pick a type from the list.' };
    filter.type = type as ExportFilter['type'];
  }
  return filter;
}

/**
 * One CSV cell. Text that a spreadsheet would read as a formula (=, +, -, @, tab, carriage return)
 * gets a leading apostrophe, so a name like "=HYPERLINK(...)" typed by a customer stays text.
 */
export function csvCell(value: unknown, { numeric = false } = {}): string {
  if (value === null || value === undefined) return '';
  let text = String(value);
  if (!numeric && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export const csvLine = (cells: string[]) => `${cells.join(',')}\r\n`;

const amount = (minor: unknown) => (Number(minor ?? 0) / 100).toFixed(2);

const nextDay = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

interface RailInfo {
  network: string;
  phone: string;
  providerRef: string;
  status: string;
}

/**
 * Writes the header and every matching transaction, oldest first. `write` may return a promise
 * (for back-pressure); it is awaited after each page. Returns the number of rows written.
 */
export async function writeTransactionsCsv(
  store: Queryable,
  filter: ExportFilter,
  write: (chunk: string) => unknown | Promise<unknown>,
): Promise<number> {
  await write('\uFEFF' + csvLine(EXPORT_COLUMNS.map((c) => csvCell(c))));

  const where: string[] = [];
  const params: unknown[] = [];
  const add = (sql: string, value: unknown) => {
    params.push(value);
    where.push(sql.replace('?', `$${params.length}`));
  };
  if (filter.from) add('t.created_at >= ?', filter.from);
  if (filter.to) add('t.created_at < ?', nextDay(filter.to));
  if (filter.type) add('t.type = ?', filter.type);

  let after: { createdAt: string; id: string } | null = null;
  let written = 0;
  for (;;) {
    const pageWhere = [...where];
    const pageParams = [...params];
    if (after) {
      pageParams.push(after.createdAt, after.createdAt, after.id);
      const n = pageParams.length;
      pageWhere.push(`(t.created_at > $${n - 2} OR (t.created_at = $${n - 1} AND t.id > $${n}))`);
    }
    const { rows } = await store.query(
      `SELECT t.id, t.user_id, t.type, t.status, t.amount_minor, t.fee_minor, t.direction, t.channel,
              t.counterparty_name, t.counterparty_handle, t.note, t.order_id, t.created_at, t.balance_after_minor,
              u.name AS account_name, u.handle AS account_handle, u.email AS account_email
         FROM transactions t LEFT JOIN users u ON u.id = t.user_id
        ${pageWhere.length ? `WHERE ${pageWhere.join(' AND ')}` : ''}
        ORDER BY t.created_at ASC, t.id ASC
        LIMIT ${PAGE_SIZE}`,
      pageParams,
    );
    if (!rows.length) break;

    const rail = await railInfoFor(store, rows.map((r) => String(r.id)));
    let chunk = '';
    for (const r of rows) {
      const m = rail.get(String(r.id));
      // Handles go in without their "@": a cell starting with @ reads as a formula in Excel.
      const accountHandle = String(r.account_handle ?? '');
      const otherHandle = String(r.counterparty_handle ?? '').replace(/^@+/, '');
      const account = accountHandle || r.account_name || String(r.user_id);
      const other = otherHandle || r.counterparty_name || '';
      const debit = r.direction === 'debit';
      chunk += csvLine([
        csvCell(r.created_at),
        csvCell(r.id),
        csvCell(r.type),
        csvCell(r.direction),
        csvCell(r.status),
        csvCell(amount(r.amount_minor), { numeric: true }),
        csvCell(amount(r.fee_minor), { numeric: true }),
        csvCell('SLE'),
        csvCell(debit ? account : other),
        csvCell(debit ? other : account),
        csvCell(r.user_id),
        csvCell(r.account_name),
        csvCell(accountHandle),
        csvCell(r.account_email),
        csvCell(r.counterparty_name),
        csvCell(otherHandle),
        csvCell(r.channel),
        csvCell(m?.network),
        csvCell(m?.phone),
        csvCell(m?.providerRef),
        csvCell(m?.status),
        csvCell(r.order_id),
        csvCell(r.note),
        csvCell(amount(r.balance_after_minor), { numeric: true }),
      ]);
    }
    await write(chunk);
    written += rows.length;
    if (rows.length < PAGE_SIZE) break;
    const last = rows[rows.length - 1];
    after = { createdAt: String(last.created_at), id: String(last.id) };
  }
  return written;
}

/** The newest rail movement for each transaction in the page (a retry can leave more than one). */
async function railInfoFor(store: Queryable, ids: string[]): Promise<Map<string, RailInfo>> {
  const found = new Map<string, RailInfo>();
  if (!ids.length) return found;
  const marks = ids.map((_, i) => `$${i + 1}`).join(', ');
  const { rows } = await store.query(
    `SELECT transaction_id, network, phone, provider_ref, status, updated_at
       FROM rail_movements WHERE transaction_id IN (${marks})
      ORDER BY updated_at ASC`,
    ids,
  );
  for (const r of rows) {
    found.set(String(r.transaction_id), {
      network: String(r.network ?? ''),
      phone: String(r.phone ?? ''),
      providerRef: String(r.provider_ref ?? ''),
      status: String(r.status ?? ''),
    });
  }
  return found;
}

/** A file name such as anbarr-pay-transactions-2026-12-01-to-2026-12-26.csv. */
export function exportFileName(filter: ExportFilter, today = new Date().toISOString().slice(0, 10)): string {
  const span = filter.from || filter.to ? `${filter.from ?? 'start'}-to-${filter.to ?? today}` : `all-to-${today}`;
  return `anbarr-pay-transactions-${filter.type ? `${filter.type}-` : ''}${span}.csv`;
}
