import React, { useState } from 'react';
import { isNativeApp, shareSheet } from '../../lib/nativeApp';
import {
  RECEIPT_FOOTER,
  RECEIPT_TITLE,
  buildReceipt,
  drawReceiptImage,
  receiptText,
} from '../../lib/receipt';
import { LedgerTransaction, ScreenId } from '../../types';

interface ReceiptScreenProps {
  transaction: LedgerTransaction | null;
  accountName: string;
  accountHandle: string;
  onNavigate: (screen: ScreenId) => void;
}

export const ReceiptScreen: React.FC<ReceiptScreenProps> = ({
  transaction,
  accountName,
  accountHandle,
  onNavigate,
}) => {
  const [saving, setSaving] = useState(false);

  if (!transaction) {
    return (
      <div className="mx-auto max-w-2xl px-4 sm:px-6 py-12">
        <div className="bg-surface-card border border-border rounded-3xl p-8 text-center space-y-4">
          <h1 className="font-display text-xl font-bold text-ink">No receipt selected</h1>
          <p className="text-sm text-ink-muted">
            Select a completed or escrowed transaction from your wallet ledger to view or print its receipt.
          </p>
          <button
            type="button"
            onClick={() => onNavigate('overview')}
            className="h-11 px-5 rounded-2xl bg-primary hover:bg-primary-hover text-on-primary text-sm font-semibold cursor-pointer"
          >
            Back to Wallet
          </button>
        </div>
      </div>
    );
  }

  const receipt = buildReceipt(transaction, accountName, accountHandle);
  // Android's in-app browser cannot print or save files, so the app shares the receipt instead.
  const inApp = isNativeApp();

  const handleDownload = async () => {
    setSaving(true);
    try {
      if (inApp) {
        const share = shareSheet();
        if (share) await share({ title: RECEIPT_TITLE, text: receiptText(receipt), url: '' });
        return;
      }
      const image = await drawReceiptImage(receipt);
      if (!image) {
        window.print();
        return;
      }
      const file = new File([image], `anbarr-pay-receipt-${transaction.id}.png`, { type: 'image/png' });
      if (typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] })) {
        try {
          await navigator.share({ files: [file], title: RECEIPT_TITLE });
          return;
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') return;
          // Sharing refused: save the picture instead.
        }
      }
      const url = URL.createObjectURL(file);
      const a = document.createElement('a');
      a.href = url;
      a.download = file.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      // A share sheet closed early or a browser without canvas: nothing to undo.
    } finally {
      setSaving(false);
    }
  };

  const toneClass = {
    success: 'text-success',
    warning: 'text-warning',
    danger: 'text-danger',
    muted: 'text-ink-muted',
  }[receipt.status.tone];

  return (
    <div className="mx-auto max-w-2xl px-4 sm:px-6 py-6 sm:py-8 space-y-6">
      <div className="no-print flex items-center justify-between gap-4">
        <button
          type="button"
          onClick={() => onNavigate('overview')}
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-primary hover:underline cursor-pointer"
        >
          <span className="material-symbols-outlined text-[18px]">arrow_back</span>
          <span>Back to Wallet</span>
        </button>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void handleDownload()}
            disabled={saving}
            className="h-10 px-4 rounded-full border border-border bg-surface-card hover:bg-surface-muted text-xs font-semibold text-ink cursor-pointer whitespace-nowrap disabled:opacity-60"
          >
            {inApp ? 'Share' : saving ? 'Saving…' : 'Download'}
          </button>
          {!inApp && (
            <button
              type="button"
              onClick={() => window.print()}
              className="h-10 px-4 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold cursor-pointer whitespace-nowrap"
            >
              Print / PDF
            </button>
          )}
        </div>
      </div>

      <article className="receipt-print bg-surface-card border border-border rounded-3xl p-6 sm:p-8 space-y-6">
        <div className="flex items-center gap-3">
          <img src="/icon.svg" alt="" width="44" height="44" className="w-11 h-11 shrink-0" />
          <div>
            <div className="font-display text-lg font-bold text-ink leading-tight">Anbarr Pay</div>
            <div className="text-xs font-semibold uppercase tracking-wider text-ink-subtle">Receipt</div>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 pb-6 border-b border-border">
          <div>
            <h1
              className={`font-display text-3xl sm:text-4xl font-bold tabular-nums ${
                receipt.credit ? 'text-success' : 'text-ink'
              }`}
            >
              <span className="sr-only">{RECEIPT_TITLE}: </span>
              {receipt.amount}
            </h1>
            <p className="text-sm text-ink-muted mt-1">{receipt.summary}</p>
          </div>

          <div className="text-left sm:text-right">
            <div className="inline-flex items-center gap-1.5 text-xs font-semibold">
              <span className={`material-symbols-outlined text-[16px] ${toneClass}`}>{receipt.status.icon}</span>
              <span className={toneClass}>{receipt.status.label}</span>
            </div>
            <div className="text-xs text-ink-subtle mt-1">{receipt.date}</div>
          </div>
        </div>

        {receipt.token && (
          <div className="p-4 rounded-lg bg-primary-soft border border-primary/20 flex items-center justify-between gap-4">
            <div>
              <div className="text-xs font-semibold text-primary">Utility / Recharge Token</div>
              <div className="font-mono text-base font-bold text-ink mt-0.5 select-all">{receipt.token}</div>
            </div>
            <button
              type="button"
              onClick={() => {
                if (navigator.clipboard && receipt.token) {
                  navigator.clipboard.writeText(receipt.token);
                }
              }}
              className="no-print px-3 py-1.5 rounded-lg bg-surface-card border border-border text-xs font-semibold text-ink cursor-pointer whitespace-nowrap"
            >
              Copy Token
            </button>
          </div>
        )}

        <dl className="divide-y divide-border text-sm">
          {receipt.rows.map((row) => (
            <div key={row.label} className="py-3 flex items-start justify-between gap-4">
              <dt className="text-ink-muted shrink-0">{row.label}</dt>
              <dd
                className={`text-right text-ink break-all ${row.mono ? 'font-mono tabular-nums' : ''} ${
                  row.strong ? 'font-semibold' : 'font-medium'
                } ${row.label === 'Transaction ID' ? 'select-all' : ''}`}
              >
                {row.value}
                {row.sub && <span className="block font-mono text-xs font-normal text-ink-subtle">{row.sub}</span>}
              </dd>
            </div>
          ))}
        </dl>

        <p className="text-center text-xs text-ink-subtle">{RECEIPT_FOOTER}</p>
      </article>
    </div>
  );
};
