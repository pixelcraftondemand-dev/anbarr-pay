// The official Anbarr Pay receipt.
//
// One description of the receipt, used by the Receipt screen, its Print / PDF copy and the
// downloaded picture, so every copy of a receipt shows the same logo, wording and details.
// Change the receipt here, not in the screens.

import type { LedgerTransaction, TransactionStatus } from '../types';
import { channelLabel, formatShortDate, formatSLE, txTypeLabel } from './api';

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
  /** A smaller second line under the value, such as a handle. */
  sub?: string;
  /** Shown with even-width digits, for IDs and amounts. */
  mono?: boolean;
  strong?: boolean;
}

export interface Receipt {
  amount: string;
  credit: boolean;
  summary: string;
  date: string;
  status: ReceiptStatus;
  token?: string;
  rows: ReceiptRow[];
}

export const RECEIPT_TITLE = 'Anbarr Pay Receipt';
export const RECEIPT_FOOTER = 'anbarrpay.com';

export function receiptStatus(status: TransactionStatus): ReceiptStatus {
  switch (status) {
    case 'in_escrow':
      return { label: 'Held in Escrow', icon: 'hourglass_top', tone: 'warning' };
    case 'refunded':
      return { label: 'Refunded', icon: 'undo', tone: 'muted' };
    case 'pending':
      return { label: 'Sending, not arrived yet', icon: 'schedule', tone: 'warning' };
    case 'failed':
      return { label: 'Did not go through', icon: 'error', tone: 'danger' };
    default:
      return { label: 'Completed', icon: 'check_circle', tone: 'success' };
  }
}

export function buildReceipt(
  transaction: LedgerTransaction,
  accountName: string,
  accountHandle: string,
): Receipt {
  const credit = transaction.direction === 'credit';
  const rows: ReceiptRow[] = [
    { label: 'Transaction ID', value: transaction.id, mono: true, strong: true },
    { label: 'Account', value: accountName, sub: accountHandle },
    {
      label: 'Counterparty',
      value: transaction.counterpartyName,
      sub: transaction.counterpartyHandle || undefined,
    },
    { label: 'Payment Channel', value: channelLabel(transaction.channel) },
  ];
  if (transaction.orderId) {
    rows.push({ label: 'Order Reference', value: transaction.orderId, mono: true });
  }
  rows.push(
    { label: 'Fee', value: formatSLE(transaction.fee), mono: true },
    { label: 'Balance After', value: formatSLE(transaction.balanceAfter), mono: true, strong: true },
    { label: 'Reference Note', value: transaction.note || 'None' },
  );

  return {
    amount: `${credit ? '+' : '-'}${formatSLE(transaction.amount)}`,
    credit,
    summary: `${txTypeLabel(transaction.type)} · ${transaction.counterpartyName}`,
    date: formatShortDate(transaction.createdAt),
    status: receiptStatus(transaction.status),
    token: transaction.receiptToken || undefined,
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
  const tokenHeight = receipt.token ? 150 : 0;
  const rowsHeight = receipt.rows.reduce((sum, row) => sum + rowHeight + (row.sub ? subExtra : 0), 0);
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
  ctx.fillText(fit(ctx, receipt.summary, right - left), left, y + 146);
  y += amountHeight;

  if (receipt.token) {
    roundedRect(ctx, left, y, right - left, 118, 20);
    ctx.fillStyle = PRIMARY_SOFT;
    ctx.fill();
    ctx.fillStyle = PRIMARY;
    ctx.font = `700 22px ${TEXT_FONT}`;
    ctx.fillText('Utility / Recharge Token', left + 28, y + 44);
    ctx.fillStyle = INK;
    ctx.font = `700 34px ${DISPLAY_FONT}`;
    ctx.fillText(fit(ctx, receipt.token, right - left - 56), left + 28, y + 92);
    y += tokenHeight;
  }

  // Detail rows, with a line between each, as on the screen.
  receipt.rows.forEach((row, index) => {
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
    ctx.font = `${row.strong ? 700 : 500} 26px ${row.mono ? DISPLAY_FONT : TEXT_FONT}`;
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
    receipt.summary,
    receipt.date,
    receipt.token ? `Utility / Recharge Token: ${receipt.token}` : '',
    ...receipt.rows.map((row) => `${row.label}: ${row.value}${row.sub ? ` (${row.sub})` : ''}`),
    RECEIPT_FOOTER,
  ];
  return lines.filter(Boolean).join('\n');
}
