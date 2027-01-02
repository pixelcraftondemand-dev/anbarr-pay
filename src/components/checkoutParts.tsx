import React from 'react';
import { formatSLE } from '../lib/api';
import type { GatewayCheckoutSession } from '../types';
import { Icon } from './ui';

/** What the payment page and the one that a shop shows inside its own page have in common. */

const round = 'flex h-12 w-12 items-center justify-center rounded-full hover:bg-surface-muted cursor-pointer';

export const CheckoutHead: React.FC<{ onBack?: () => void; onClose?: () => void }> = ({ onBack, onClose }) => (
  <header className="flex h-16 short:h-12 items-center justify-between pr-2 pl-5">
    <span className="inline-flex items-center gap-2.5 font-display text-base font-semibold text-ink">
      {onBack ? (
        <button type="button" aria-label="Back" onClick={onBack} className={`-ml-3 ${round}`}>
          <Icon name="arrow_back" className="text-[26px]" />
        </button>
      ) : (
        <img src="/icon.svg" alt="" className="h-8 w-8 rounded-lg" />
      )}
      Anbarr Pay
    </span>
    {onClose && (
      <button type="button" aria-label="Close and go back to the shop" onClick={onClose} className={`${round} text-ink-muted`}>
        <Icon name="close" />
      </button>
    )}
  </header>
);

/** Who gets it, how much, and what for. */
export const OrderAmount: React.FC<{ order: GatewayCheckoutSession }> = ({ order }) => (
  <div className="pt-2 short:pt-0 text-center">
    <p className="text-lg text-ink-muted">Pay {order.merchantName}</p>
    <h1 className="font-display text-[2.5rem] short:text-[2rem] leading-tight font-bold text-ink tabular-nums">{formatSLE(order.amount)}</h1>
    <p className="mt-0.5 text-base text-ink-muted">
      {order.title}
      {order.reference && !order.title.includes(order.reference) && ` · ${order.reference}`}
    </p>
    {order.escrow && <p className="mt-0.5 text-base text-ink-muted">{HELD}</p>}
  </div>
);

const HELD = 'We hold the money until you receive your order.';

/** Where the money is once it is paid. */
export const whoHasIt = (order: GatewayCheckoutSession) => (order.escrow ? HELD : `${order.merchantName} has it.`);

const LOOK = {
  good: 'bg-success-soft text-success',
  waiting: 'bg-warning-soft text-warning',
  bad: 'bg-danger-soft text-danger',
} as const;

interface CheckoutStateProps {
  icon: string;
  tone: keyof typeof LOOK;
  title: string;
  detail: string;
  children?: React.ReactNode;
}

/** The whole page when there is nothing left to pay: what happened, and the way out. */
export const CheckoutState: React.FC<CheckoutStateProps> = ({ icon, tone, title, detail, children }) => (
  <div className="pt-6 text-center">
    <div role={tone === 'bad' ? 'alert' : 'status'}>
      <span className={`mx-auto flex h-20 w-20 items-center justify-center rounded-full ${LOOK[tone]}`}>
        <Icon name={icon} className="text-[44px]" />
      </span>
      <h1 className="mt-5 font-display text-[1.75rem] leading-tight font-bold text-ink">{title}</h1>
      <p className="mt-2 text-base text-ink-muted">{detail}</p>
    </div>
    {children && <div className="mt-8 space-y-3">{children}</div>}
  </div>
);
