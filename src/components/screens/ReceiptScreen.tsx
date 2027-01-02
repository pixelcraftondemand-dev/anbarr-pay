import React, { useState } from 'react';
import { isNativeApp, shareSheet } from '../../lib/nativeApp';
import { buildReceipt, drawReceiptImage, RECEIPT_TITLE, receiptText, type Receipt, type ReceiptRow } from '../../lib/receipt';
import type { ScreenProps } from '../../types';
import { BigCode, CopyButton, Empty, Icon, Page, QuietButton, TextButton } from '../ui';

const COLOUR = { success: 'text-success', warning: 'text-warning', danger: 'text-danger', muted: 'text-ink-muted' } as const;

const Line: React.FC<{ row: ReceiptRow }> = ({ row }) => (
  <div className={`items-start justify-between gap-6 py-3.5 ${row.copyOnly ? 'hidden print:flex' : 'flex'}`}>
    <dt className="shrink-0 text-base text-ink-muted">{row.label}</dt>
    <dd className="min-w-0 text-right text-base font-semibold break-words text-ink">
      {row.value}
      {row.sub && <span className="block font-normal text-ink-muted">{row.sub}</span>}
    </dd>
  </div>
);

/** Whether this phone can pass a picture on, to WhatsApp for example. */
function canSendPictures(): boolean {
  if (typeof navigator === 'undefined' || typeof navigator.canShare !== 'function') return false;
  return navigator.canShare({ files: [new File([], 'receipt.png', { type: 'image/png' })] });
}

/** Passes the receipt on as a picture, or saves that picture where it cannot be passed on. */
async function sendOrSave(receipt: Receipt): Promise<void> {
  // The phone app's own share sheet takes words only.
  const share = shareSheet();
  if (isNativeApp() && share) return share({ title: RECEIPT_TITLE, text: receiptText(receipt), url: '' });
  const picture = await drawReceiptImage(receipt);
  if (!picture) return window.print();
  const file = new File([picture], `anbarr-pay-receipt-${receipt.id}.png`, { type: 'image/png' });
  if (canSendPictures()) {
    try {
      return await navigator.share({ files: [file], title: RECEIPT_TITLE });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      // Not allowed here: save it instead.
    }
  }
  const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(file), download: file.name });
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export const ReceiptScreen: React.FC<ScreenProps> = ({ snapshot, openWith, onOpen, onAskForHelp, onBack }) => {
  const [busy, setBusy] = useState(false);
  const picked = openWith.transaction;
  // The wallet refreshes by itself, so a payment on its way changes here too.
  const tx = picked && (snapshot.transactions.find((one) => one.id === picked.id) ?? picked);

  if (!tx) {
    return (
      <Page title="Receipt" onBack={onBack}>
        <Empty>We could not find that payment. Look in your payments list.</Empty>
      </Page>
    );
  }

  const receipt = buildReceipt(tx, snapshot.user);
  const order = tx.orderId && snapshot.orders.find((one) => one.id === tx.orderId);
  const inApp = isNativeApp();

  const send = async () => {
    setBusy(true);
    try {
      await sendOrSave(receipt);
    } catch {
      // The share sheet was closed: nothing to undo.
    } finally {
      setBusy(false);
    }
  };

  return (
    <Page title={receipt.title} hint={receipt.what} onBack={onBack}>
      <div className="space-y-6">
        <article className="receipt-print rounded-3xl border border-border bg-surface-card px-5 py-5">
          <div className="flex items-center gap-3">
            <img src="/icon.svg" alt="" width="36" height="36" className="h-9 w-9 shrink-0" />
            <p className="font-display text-base leading-tight font-semibold text-ink">{RECEIPT_TITLE}</p>
          </div>
          <p className={`mt-4 font-display text-[2.25rem] leading-tight font-bold tabular-nums ${receipt.credit ? 'text-success' : 'text-ink'}`}>
            {receipt.amount}
          </p>
          <p className={`mt-1 flex items-center gap-1.5 text-base font-semibold ${COLOUR[receipt.status.tone]}`}>
            <Icon name={receipt.status.icon} className="text-[22px]" />
            {receipt.status.label}
          </p>
          <dl className="mt-4 divide-y divide-border border-t border-border">
            <Line row={{ label: 'When', value: receipt.date }} />
            {receipt.rows.map((row) => (
              <Line key={row.label} row={row} />
            ))}
            <div className="flex items-center justify-between gap-4 pt-2">
              <dt className="text-base text-ink-muted">
                Payment number
                <span className="block text-[15px] font-semibold break-all text-ink select-all">{receipt.id}</span>
              </dt>
              <dd className="no-print">
                <CopyButton text={receipt.id} what="payment number" />
              </dd>
            </div>
          </dl>
        </article>

        {receipt.code && <BigCode label={receipt.code.label} code={receipt.code.value} what="the code" />}

        <div className="no-print space-y-3">
          {order && <QuietButton onClick={() => onOpen('pay-safely', { orderId: order.id })}>See how it is going</QuietButton>}
          {(!inApp || shareSheet()) && (
            <QuietButton busy={busy && 'One moment…'} onClick={() => void send()}>
              <Icon name={inApp || canSendPictures() ? 'share' : 'download'} className="text-[22px]" />
              {inApp || canSendPictures() ? 'Send this receipt' : 'Save this receipt'}
            </QuietButton>
          )}
          {!inApp && (
            <QuietButton className="max-md:hidden" onClick={() => window.print()}>
              <Icon name="print" className="text-[22px]" />
              Print
            </QuietButton>
          )}
          <p className="pt-2 text-center">
            <TextButton onClick={() => onAskForHelp(`Payment number ${receipt.id}\n`)}>Something wrong? Write to us</TextButton>
          </p>
        </div>
      </div>
    </Page>
  );
};
