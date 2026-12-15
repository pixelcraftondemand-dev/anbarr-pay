import React from 'react';
import {
  channelLabel,
  formatShortDate,
  formatSLE,
  txTypeLabel,
} from '../../lib/api';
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

  const handleDownloadTxt = () => {
    const lines = [
      'ANBARR PAY — TRANSACTION RECEIPT',
      '========================================',
      `Transaction ID:   ${transaction.id}`,
      `Date:             ${new Date(transaction.createdAt).toUTCString()}`,
      `Account:          ${accountName} (${accountHandle})`,
      `Type:             ${txTypeLabel(transaction.type)}`,
      `Status:           ${transaction.status.toUpperCase()}`,
      `Channel:          ${channelLabel(transaction.channel)}`,
      `Counterparty:     ${transaction.counterpartyName}${transaction.counterpartyHandle ? ` (${transaction.counterpartyHandle})` : ''}`,
      `Amount:           ${transaction.direction === 'credit' ? '+' : '-'}${formatSLE(transaction.amount)}`,
      `Fee:              ${formatSLE(transaction.fee)}`,
      `Balance After:    ${formatSLE(transaction.balanceAfter)}`,
      `Note:             ${transaction.note || '—'}`,
      transaction.receiptToken ? `Token / Ref:      ${transaction.receiptToken}` : '',
      transaction.orderId ? `Order Reference:  ${transaction.orderId}` : '',
      '========================================',
    ].filter(Boolean);

    const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${transaction.id}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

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
            onClick={handleDownloadTxt}
            className="h-10 px-4 rounded-full border border-border bg-surface-card hover:bg-surface-muted text-xs font-semibold text-ink cursor-pointer whitespace-nowrap"
          >
            Download
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="h-10 px-4 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold cursor-pointer whitespace-nowrap"
          >
            Print / PDF
          </button>
        </div>
      </div>

      <article className="bg-surface-card border border-border rounded-3xl p-6 sm:p-8 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 pb-6 border-b border-border">
          <div>
            <div className="text-xs font-semibold uppercase tracking-wider text-ink-subtle">
              Anbarr Pay Receipt
            </div>
            <h1
              className={`font-display text-3xl sm:text-4xl font-bold mt-2 tabular-nums ${
                transaction.direction === 'credit' ? 'text-success' : 'text-ink'
              }`}
            >
              {transaction.direction === 'credit' ? '+' : '-'}
              {formatSLE(transaction.amount)}
            </h1>
            <p className="text-sm text-ink-muted mt-1">
              {txTypeLabel(transaction.type)} · {transaction.counterpartyName}
            </p>
          </div>

          <div className="text-left sm:text-right">
            <div className="inline-flex items-center gap-1.5 text-xs font-semibold">
              <span className="material-symbols-outlined text-[16px]">
                {transaction.status === 'in_escrow'
                  ? 'hourglass_top'
                  : transaction.status === 'refunded'
                    ? 'undo'
                    : transaction.status === 'pending'
                      ? 'schedule'
                      : transaction.status === 'failed'
                        ? 'error'
                        : 'check_circle'}
              </span>
              <span
                className={
                  transaction.status === 'in_escrow'
                    ? 'text-warning'
                    : transaction.status === 'refunded'
                      ? 'text-ink-muted'
                      : transaction.status === 'pending'
                        ? 'text-warning'
                        : transaction.status === 'failed'
                          ? 'text-danger'
                          : 'text-success'
                }
              >
                {transaction.status === 'in_escrow'
                  ? 'Held in Escrow'
                  : transaction.status === 'refunded'
                    ? 'Refunded'
                    : transaction.status === 'pending'
                      ? 'Sending, not arrived yet'
                      : transaction.status === 'failed'
                        ? 'Did not go through'
                        : 'Completed'}
              </span>
            </div>
            <div className="text-xs text-ink-subtle mt-1">
              {formatShortDate(transaction.createdAt)}
            </div>
          </div>
        </div>

        {transaction.receiptToken && (
          <div className="p-4 rounded-lg bg-primary-soft border border-primary/20 flex items-center justify-between gap-4">
            <div>
              <div className="text-xs font-semibold text-primary">
                Utility / Recharge Token
              </div>
              <div className="font-mono text-base font-bold text-ink mt-0.5 select-all">
                {transaction.receiptToken}
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                if (navigator.clipboard && transaction.receiptToken) {
                  navigator.clipboard.writeText(transaction.receiptToken);
                }
              }}
              className="px-3 py-1.5 rounded-lg bg-surface-card border border-border text-xs font-semibold text-ink cursor-pointer whitespace-nowrap"
            >
              Copy Token
            </button>
          </div>
        )}

        <dl className="divide-y divide-border text-sm">
          <div className="py-3 flex items-center justify-between gap-4">
            <dt className="text-ink-muted">Transaction ID</dt>
            <dd className="font-mono font-semibold text-ink select-all">{transaction.id}</dd>
          </div>
          <div className="py-3 flex items-center justify-between gap-4">
            <dt className="text-ink-muted">Account</dt>
            <dd className="text-ink font-medium">
              {accountName}{' '}
              <span className="font-mono text-xs text-ink-subtle">({accountHandle})</span>
            </dd>
          </div>
          <div className="py-3 flex items-center justify-between gap-4">
            <dt className="text-ink-muted">Counterparty</dt>
            <dd className="text-ink font-medium text-right">
              {transaction.counterpartyName}
              {transaction.counterpartyHandle && (
                <span className="block font-mono text-xs text-ink-subtle">
                  {transaction.counterpartyHandle}
                </span>
              )}
            </dd>
          </div>
          <div className="py-3 flex items-center justify-between gap-4">
            <dt className="text-ink-muted">Payment Channel</dt>
            <dd className="text-ink font-medium">{channelLabel(transaction.channel)}</dd>
          </div>
          {transaction.orderId && (
            <div className="py-3 flex items-center justify-between gap-4">
              <dt className="text-ink-muted">Order Reference</dt>
              <dd className="font-mono text-ink">{transaction.orderId}</dd>
            </div>
          )}
          <div className="py-3 flex items-center justify-between gap-4">
            <dt className="text-ink-muted">Fee</dt>
            <dd className="font-mono text-ink tabular-nums">{formatSLE(transaction.fee)}</dd>
          </div>
          <div className="py-3 flex items-center justify-between gap-4">
            <dt className="text-ink-muted">Balance After</dt>
            <dd className="font-mono font-semibold text-ink tabular-nums">
              {formatSLE(transaction.balanceAfter)}
            </dd>
          </div>
          <div className="py-3 flex items-start justify-between gap-4">
            <dt className="text-ink-muted shrink-0">Reference Note</dt>
            <dd className="text-ink text-right">{transaction.note || '—'}</dd>
          </div>
        </dl>
      </article>
    </div>
  );
};
