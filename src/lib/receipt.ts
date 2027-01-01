// The official Anbarr Pay receipt.
//
// One description of the receipt, used by the Receipt screen, its printed copy and the picture
// people send, so every copy of a receipt shows the same logo, wording and details.
// Change the receipt here, not in the screens.

import type { LedgerTransaction } from '../types';
import { describePayment, paymentState } from './activity';
import { formatSLE } from './api';

export type ReceiptTone = 'success' | 'warning' | 'danger' | 'muted';

export interface ReceiptStatus {
  label: string;
  /** Material Symbols icon name. */
  icon: string;
  tone: ReceiptTone;
}

export interface ReceiptRow {
  label: string;
  value: string;
  /** A smaller second line under the value, such as an Anbarr ID. */
  sub?: string;
  /** Only on the copies people keep or send: on the screen it says nothing new. */
  copyOnly?: boolean;
}

export interface Receipt {
  /** The payment's own number, to find it again. */
  id: string;
  title: string;
  what: string;
  amount: string;
  credit: boolean;
  date: string;
  status: ReceiptStatus;
  /** A code to type somewhere or to show, and what it is for. */
  code?: { label: string; value: string };
  rows: ReceiptRow[];
}

export const RECEIPT_TITLE = 'Anbarr Pay receipt';
export const RECEIPT_FOOTER = 'anbarrpay.com';

const TONES = {
  waiting: { icon: 'schedule', tone: 'warning' },
  bad: { icon: 'error', tone: 'danger' },
  quiet: { icon: 'undo', tone: 'muted' },
} as const;

/** What a code on a receipt is for. */
const CODE_FOR: Partial<Record<LedgerTransaction['type'], string>> = {
  bill_payment: 'Type this into your meter',
  agent_cash_in: 'The agent and the customer both see this code',
  agent_cash_out: 'The agent and the customer both see this code',
};

/** A receipt is read again months later, so it has the whole date and never "Today". */
const wholeDate = (iso: string) => {
  const date = new Date(iso);
  const day = date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  return `${day}, ${date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
};

/**
 * People send a receipt to whoever they paid, so it says who paid whom, how much and when, and
 * never how much money is left in the wallet.
 */
export function buildReceipt(tx: LedgerTransaction, account: { name: string; handle: string }): Receipt {
  const credit = tx.direction === 'credit';
  const { title, what } = describePayment(tx);
  const state = paymentState(tx);
  // The server writes "Wallet transfer" when the person who paid wrote nothing.
  const note = tx.note && ![what, title, 'Wallet transfer'].includes(tx.note) ? tx.note : null;
  // A meter or phone number is already in `what`.
  const handle = tx.type === 'bill_payment' || tx.type === 'airtime' ? undefined : tx.counterpartyHandle || undefined;

  const me: ReceiptRow = { label: credit ? 'To' : 'From', value: account.name, sub: account.handle, copyOnly: true };
  const them: ReceiptRow = { label: credit ? 'From' : 'To', value: tx.counterpartyName, sub: handle, copyOnly: !handle };
  const rows = credit ? [them, me] : [me, them];
  if (note) rows.push({ label: 'For', value: note });
  if (tx.fee > 0) {
    rows.push(
      { label: 'Fee', value: formatSLE(tx.fee) },
      { label: credit ? 'You got' : 'You paid', value: formatSLE(credit ? tx.amount - tx.fee : tx.amount + tx.fee) },
    );
  }

  return {
    id: tx.id,
    title,
    what,
    amount: `${credit ? '+' : '−'}${formatSLE(tx.amount)}`,
    credit,
    date: wholeDate(tx.createdAt),
    status: state ? { label: state.text, ...TONES[state.tone] } : { label: 'Done', icon: 'check_circle', tone: 'success' },
    code: tx.receiptToken ? { label: CODE_FOR[tx.type] ?? 'Code', value: tx.receiptToken } : undefined,
    rows,
  };
}

// ---------------------------------------------------------------------------
// The downloaded picture: the same receipt, drawn at phone-friendly size so it can be
// saved or sent on WhatsApp. Colours are the light theme's, as on the printed copy.

const INK = '#10282a';
const INK_MUTED = '#4d6366';
const INK_SUBTLE = '#577073';
const BORDER = '#dce8e7';
const PAGE = '#f4f8f7';
const CARD = '#ffffff';
const PRIMARY = '#0e6e6b';
const PRIMARY_SOFT = '#e3f1ef';
const TONE_COLOURS: Record<ReceiptTone, string> = {
  success: '#0b7a55',
  warning: '#a35a00',
  danger: '#c0362c',
  muted: INK_MUTED,
};

const DISPLAY_FONT = '"Lexend Variable", "Lexend", system-ui, sans-serif';
const TEXT_FONT = '"Atkinson Hyperlegible Next Variable", "Atkinson Hyperlegible Next", system-ui, sans-serif';

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function roundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** Shortens text with an ellipsis so it fits in maxWidth. */
function fit(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let cut = text;
  while (cut.length > 1 && ctx.measureText(`${cut}…`).width > maxWidth) cut = cut.slice(0, -1);
  return `${cut}…`;
}

/** Draws the receipt as a PNG and returns it. Resolves null if the browser cannot draw it. */
export async function drawReceiptImage(receipt: Receipt): Promise<Blob | null> {
  if (document.fonts?.ready) {
    try {
      await Promise.all([
        document.fonts.load(`700 40px ${DISPLAY_FONT}`),
        document.fonts.load(`400 26px ${TEXT_FONT}`),
      ]);
      await document.fonts.ready;
    } catch {
      // Fall back to the system font.
    }
  }
  // The PNG copy of the logo: some browsers will not draw an SVG without a set size onto a canvas.
  const logo = await loadImage('/pwa-192x192.png');

  const width = 1080;
  const pad = 56; // page margin
  const inner = 64; // card padding
  const rowHeight = 92;
  const subExtra = 34;
  const tokenHeight = receipt.code ? 150 : 0;
  const rows = [...receipt.rows, { label: 'Payment number', value: receipt.id } as ReceiptRow];
  const rowsHeight = rows.reduce((sum, row) => sum + rowHeight + (row.sub ? subExtra : 0), 0);
  const headerHeight = 132;
  const amountHeight = 190;
  const footerHeight = 110;
  const cardHeight = inner + headerHeight + amountHeight + tokenHeight + rowsHeight + inner;
  const height = pad + cardHeight + footerHeight;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = PAGE;
  ctx.fillRect(0, 0, width, height);

  const cardX = pad;
  const cardW = width - pad * 2;
  roundedRect(ctx, cardX, pad, cardW, cardHeight, 48);
  ctx.fillStyle = CARD;
  ctx.fill();
  ctx.strokeStyle = BORDER;
  ctx.lineWidth = 2;
  ctx.stroke();

  const left = cardX + inner;
  const right = cardX + cardW - inner;
  let y = pad + inner;

  // Header: the arrow logo and name on the left, status and date on the right.
  if (logo) ctx.drawImage(logo, left, y, 88, 88);
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  ctx.fillStyle = INK;
  ctx.font = `700 38px ${DISPLAY_FONT}`;
  ctx.fillText('Anbarr Pay', left + 112, y + 42);
  ctx.fillStyle = INK_SUBTLE;
  ctx.font = `700 22px ${TEXT_FONT}`;
  ctx.fillText('RECEIPT', left + 112, y + 78);

  ctx.textAlign = 'right';
  ctx.fillStyle = TONE_COLOURS[receipt.status.tone];
  ctx.font = `700 26px ${TEXT_FONT}`;
  ctx.fillText(receipt.status.label, right, y + 40);
  ctx.fillStyle = INK_SUBTLE;
  ctx.font = `400 24px ${TEXT_FONT}`;
  ctx.fillText(receipt.date, right, y + 76);

  y += headerHeight - 20;
  ctx.fillStyle = BORDER;
  ctx.fillRect(left, y, right - left, 2);
  y += 20;

  // Amount and what it was for.
  ctx.textAlign = 'left';
  ctx.fillStyle = receipt.credit ? TONE_COLOURS.success : INK;
  ctx.font = `700 76px ${DISPLAY_FONT}`;
  ctx.fillText(fit(ctx, receipt.amount, right - left), left, y + 96);
  ctx.fillStyle = INK_MUTED;
  ctx.font = `400 28px ${TEXT_FONT}`;
  ctx.fillText(fit(ctx, `${receipt.title} · ${receipt.what}`, right - left), left, y + 146);
  y += amountHeight;

  if (receipt.code) {
    roundedRect(ctx, left, y, right - left, 118, 20);
    ctx.fillStyle = PRIMARY_SOFT;
    ctx.fill();
    ctx.fillStyle = PRIMARY;
    ctx.font = `700 22px ${TEXT_FONT}`;
    ctx.fillText(fit(ctx, receipt.code.label, right - left - 56), left + 28, y + 44);
    ctx.fillStyle = INK;
    ctx.font = `700 34px ${DISPLAY_FONT}`;
    ctx.fillText(fit(ctx, receipt.code.value, right - left - 56), left + 28, y + 92);
    y += tokenHeight;
  }

  // Detail rows, with a line between each, as on the screen.
  rows.forEach((row, index) => {
    const h = rowHeight + (row.sub ? subExtra : 0);
    if (index > 0) {
      ctx.fillStyle = BORDER;
      ctx.fillRect(left, y, right - left, 2);
    }
    const mid = y + rowHeight / 2 + 10;
    ctx.textAlign = 'left';
    ctx.fillStyle = INK_MUTED;
    ctx.font = `400 26px ${TEXT_FONT}`;
    ctx.fillText(row.label, left, mid);
    const labelWidth = ctx.measureText(row.label).width + 40;

    ctx.textAlign = 'right';
    ctx.fillStyle = INK;
    ctx.font = `700 26px ${TEXT_FONT}`;
    ctx.fillText(fit(ctx, row.value, right - left - labelWidth), right, mid);
    if (row.sub) {
      ctx.fillStyle = INK_SUBTLE;
      ctx.font = `400 22px ${DISPLAY_FONT}`;
      ctx.fillText(fit(ctx, row.sub, right - left - labelWidth), right, mid + subExtra + 4);
    }
    y += h;
  });

  ctx.textAlign = 'center';
  ctx.fillStyle = INK_SUBTLE;
  ctx.font = `400 24px ${TEXT_FONT}`;
  ctx.fillText(RECEIPT_FOOTER, width / 2, pad + cardHeight + 66);

  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), 'image/png'));
}

/** The same receipt as plain text, for the phone app's share sheet, which takes text only. */
export function receiptText(receipt: Receipt): string {
  const lines = [
    RECEIPT_TITLE.toUpperCase(),
    `${receipt.amount}  ${receipt.status.label}`,
    `${receipt.title}: ${receipt.what}`,
    receipt.date,
    receipt.code ? `${receipt.code.label}: ${receipt.code.value}` : '',
    ...receipt.rows.map((row) => `${row.label}: ${row.value}${row.sub ? ` (${row.sub})` : ''}`),
    `Payment number: ${receipt.id}`,
    RECEIPT_FOOTER,
  ];
  return lines.filter(Boolean).join('\n');
}
