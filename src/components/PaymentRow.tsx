import React from 'react';
import { describePayment, formatWhen, paymentState } from '../lib/activity';
import { formatSLE } from '../lib/api';
import type { LedgerTransaction } from '../types';
import { Row } from './ui';

const TONE = { waiting: 'text-warning', bad: 'text-danger', quiet: 'text-ink-muted' } as const;

/** One payment in a list: who, what and when, and how much. */
export const PaymentRow: React.FC<{ tx: LedgerTransaction; hidden?: boolean; onOpen: (tx: LedgerTransaction) => void }> = ({
  tx,
  hidden,
  onOpen,
}) => {
  const { icon, title, what } = describePayment(tx);
  const state = paymentState(tx);
  const credit = tx.direction === 'credit';
  return (
    <Row
      icon={icon}
      title={<span className="line-clamp-1 break-all">{title}</span>}
      detail={
        <>
          {what} · {formatWhen(tx.createdAt)}
          {state && <span className={`block font-semibold ${TONE[state.tone]}`}>{state.text}</span>}
        </>
      }
      end={
        <span
          className={`shrink-0 font-display text-[17px] font-semibold tabular-nums ${
            tx.status === 'failed' ? 'text-ink-subtle line-through' : credit ? 'text-success' : 'text-ink'
          }`}
        >
          {hidden ? '••••' : `${credit ? '+' : '−'}${formatSLE(tx.amount).replace('SLE ', '')}`}
        </span>
      }
      onClick={() => onOpen(tx)}
    />
  );
};
