import React from 'react';
import { describePayment, formatWhen, paymentState } from '../../lib/activity';
import { formatSLE } from '../../lib/api';
import { isNativeApp, shareSheet } from '../../lib/nativeApp';
import type { LedgerTransaction, ScreenProps } from '../../types';
import { BigCode, CopyButton, Empty, Icon, Page, QuietButton, TextButton } from '../ui';

const RESULT = {
  waiting: ['schedule', 'text-warning'],
  bad: ['error', 'text-danger'],
  quiet: ['undo', 'text-ink-muted'],
} as const;

const Line: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <div className="flex items-start justify-between gap-6 py-3.5">
    <dt className="shrink-0 text-base text-ink-muted">{label}</dt>
    <dd className="min-w-0 text-right text-base font-semibold break-words text-ink">{children}</dd>
  </div>
);

/** What a code on a receipt is for. */
const CODE_FOR: Partial<Record<LedgerTransaction['type'], string>> = {
  bill_payment: 'Type this into your meter',
  agent_cash_in: 'The agent and the customer both see this code',
  agent_cash_out: 'The agent and the customer both see this code',
};

export const ReceiptScreen: React.FC<ScreenProps> = ({ snapshot, openWith, onOpen, onAskForHelp, onBack }) => {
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

  const { title, what } = describePayment(tx);
  const state = paymentState(tx);
  const credit = tx.direction === 'credit';
  const [icon, colour] = state ? RESULT[state.tone] : (['check_circle', 'text-success'] as const);
  const share = shareSheet();
  const order = tx.orderId && snapshot.orders.find((one) => one.id === tx.orderId);
  // The server writes "Wallet transfer" when the person who paid wrote nothing.
  const note = tx.note && ![what, title, 'Wallet transfer'].includes(tx.note) ? tx.note : null;

  return (
    <Page title={title} hint={what} onBack={onBack}>
      <div className="space-y-6">
        <article className="rounded-3xl border border-border bg-surface-card px-5 py-5">
          <p className={`font-display text-[2.25rem] leading-tight font-bold tabular-nums ${credit ? 'text-success' : 'text-ink'}`}>
            {credit ? '+' : '−'}
            {formatSLE(tx.amount)}
          </p>
          <p className={`mt-1 flex items-center gap-1.5 text-base font-semibold ${colour}`}>
            <Icon name={icon} className="text-[22px]" />
            {state?.text ?? 'Done'}
          </p>
          <dl className="mt-4 divide-y divide-border border-t border-border">
            <Line label="When">{formatWhen(tx.createdAt)}</Line>
            {tx.counterpartyHandle && tx.type !== 'bill_payment' && tx.type !== 'airtime' && (
              <Line label={credit ? 'From' : 'To'}>
                {tx.counterpartyName}
                <span className="block font-normal text-ink-muted">{tx.counterpartyHandle}</span>
              </Line>
            )}
            {note && <Line label="For">{note}</Line>}
            {tx.fee > 0 && (
              <>
                <Line label="Fee">{formatSLE(tx.fee)}</Line>
                <Line label={credit ? 'You got' : 'You paid'}>{formatSLE(credit ? tx.amount - tx.fee : tx.amount + tx.fee)}</Line>
              </>
            )}
            <div className="flex items-center justify-between gap-4 pt-2">
              <dt className="text-base text-ink-muted">
                Payment number
                <span className="block text-[15px] font-semibold break-all text-ink select-all">{tx.id}</span>
              </dt>
              <dd className="no-print">
                <CopyButton text={tx.id} what="payment number" />
              </dd>
            </div>
          </dl>
        </article>

        {tx.receiptToken && <BigCode label={CODE_FOR[tx.type] ?? 'Code'} code={tx.receiptToken} what="the code" />}

        <div className="no-print space-y-3">
          {order && <QuietButton onClick={() => onOpen('pay-safely', { orderId: order.id })}>See how it is going</QuietButton>}
          {share ? (
            <QuietButton
              onClick={() =>
                void share({
                  title: 'Anbarr Pay receipt',
                  text: [
                    `${formatSLE(tx.amount)} ${credit ? 'from' : 'to'} ${title}`,
                    formatWhen(tx.createdAt),
                    state?.text ?? 'Done',
                    `Anbarr Pay payment number ${tx.id}`,
                  ].join('\n'),
                  url: window.location.origin,
                }).catch(() => {})
              }
            >
              <Icon name="share" className="text-[22px]" />
              Send this receipt
            </QuietButton>
          ) : (
            !isNativeApp() && (
              <QuietButton onClick={() => window.print()}>
                <Icon name="print" className="text-[22px]" />
                Print
              </QuietButton>
            )
          )}
          <p className="pt-2 text-center">
            <TextButton onClick={() => onAskForHelp(`Payment number ${tx.id}\n`)}>Something wrong? Write to us</TextButton>
          </p>
        </div>
      </div>
    </Page>
  );
};
