import type { LedgerTransaction } from '../types';

/** "Today, 14:05", "Yesterday, 09:30", then "3 Dec, 14:05", and the year once it is not this one. */
export function formatWhen(iso: string, now = new Date()): string {
  const date = new Date(iso);
  const time = date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const daysAgo = Math.round((day(now) - day(date)) / 86_400_000);
  if (daysAgo === 0) return `Today, ${time}`;
  if (daysAgo === 1) return `Yesterday, ${time}`;
  const sameYear = date.getFullYear() === now.getFullYear();
  return `${date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) })}, ${time}`;
}

interface Described {
  icon: string;
  /** Who or what, for the first line. */
  title: string;
  /** What happened, for the second line. */
  what: string;
}

const NETWORK: Partial<Record<LedgerTransaction['channel'], string>> = {
  orange: 'Orange Money',
  africell: 'Afrimoney',
  qmoney: 'QMoney',
  mobile_money: 'mobile money',
  bank: 'a bank account',
  card: 'a bank card',
};

/** One payment in plain words, the same on the home screen, in the list and on the receipt. */
export function describePayment(tx: LedgerTransaction): Described {
  const network = NETWORK[tx.channel];
  switch (tx.type) {
    case 'deposit':
      return { icon: 'add', title: 'Money added', what: network ? `From ${network}` : 'Added' };
    case 'withdrawal':
      return tx.direction === 'credit'
        ? { icon: 'undo', title: 'Money back', what: 'Cash out did not go through' }
        : { icon: 'north_east', title: tx.counterpartyName, what: network ? `Sent to ${network}` : 'Cash out' };
    case 'transfer_out':
      return { icon: 'north_east', title: tx.counterpartyName, what: network ? `Sent to ${network}` : 'Sent' };
    case 'transfer_in':
      return { icon: 'south_west', title: tx.counterpartyName, what: 'Received' };
    case 'escrow_hold':
      return tx.status === 'in_escrow'
        ? { icon: 'hourglass_top', title: tx.counterpartyName, what: 'Held until you get it' }
        : { icon: 'handshake', title: tx.counterpartyName, what: 'Paid safely' };
    case 'escrow_release':
      return { icon: 'handshake', title: tx.counterpartyName, what: tx.direction === 'credit' ? 'Order paid' : 'Paid safely' };
    case 'escrow_refund':
      return { icon: 'undo', title: tx.counterpartyName, what: 'Money back' };
    case 'reserve_release':
      return { icon: 'storefront', title: 'Shop sales', what: 'Held money paid' };
    case 'card_load':
      return { icon: 'credit_card', title: 'To your card', what: 'Card loaded' };
    case 'card_unload':
      return { icon: 'credit_card', title: 'From your card', what: 'Back in your wallet' };
    case 'bill_payment':
      return {
        icon: 'bolt',
        title: tx.counterpartyName,
        what: tx.direction === 'credit' ? 'Money back' : tx.counterpartyHandle ? `Meter ${tx.counterpartyHandle}` : 'Paid',
      };
    case 'airtime':
      return { icon: 'phone_iphone', title: tx.counterpartyName, what: tx.direction === 'credit' ? 'Money back' : 'Airtime' };
    case 'agent_cash_in':
      return { icon: 'payments', title: tx.counterpartyName, what: tx.direction === 'credit' ? 'Cash put in' : 'Cash put in for a customer' };
    case 'agent_cash_out':
      return { icon: 'payments', title: tx.counterpartyName, what: tx.direction === 'debit' ? 'Cash taken out' : 'Cash given to a customer' };
    case 'fundraiser_contribution':
      return { icon: 'volunteer_activism', title: tx.counterpartyName, what: tx.direction === 'credit' ? 'Donation received' : 'Donation' };
    case 'fundraiser_payout':
      return { icon: 'volunteer_activism', title: tx.counterpartyName, what: 'From your fundraiser' };
    case 'osusu_payment':
      return { icon: 'group', title: tx.counterpartyName, what: 'Paid into the Osusu' };
    case 'osusu_payout':
      return { icon: 'group', title: tx.counterpartyName, what: 'From your Osusu' };
    case 'osusu_return':
      return { icon: 'undo', title: tx.counterpartyName, what: 'Osusu money back' };
    case 'loan_given':
      return { icon: 'handshake', title: tx.counterpartyName, what: 'Loan you gave' };
    case 'loan_received':
      return { icon: 'handshake', title: tx.counterpartyName, what: 'Your loan' };
    case 'loan_payment':
      return { icon: 'handshake', title: tx.counterpartyName, what: 'Loan payment' };
    case 'loan_repaid':
      return { icon: 'handshake', title: tx.counterpartyName, what: 'Loan paid back' };
    case 'gateway_checkout':
      // A shop paying its customer back is a payment of its own, on both sides.
      if (tx.status === 'refunded') {
        return { icon: 'undo', title: tx.counterpartyName, what: tx.direction === 'credit' ? 'Money back' : 'Paid back' };
      }
      return { icon: 'storefront', title: tx.counterpartyName, what: tx.direction === 'credit' ? 'Sale' : 'Paid online' };
  }
}

/** Only for payments that are not simply done; null when there is nothing to add. */
export function paymentState(tx: LedgerTransaction): { text: string; tone: 'waiting' | 'bad' | 'quiet' } | null {
  switch (tx.status) {
    case 'pending':
      return { text: 'On its way', tone: 'waiting' };
    case 'in_escrow':
      return { text: 'Held', tone: 'waiting' };
    case 'failed':
      return { text: 'Did not go through', tone: 'bad' };
    case 'refunded':
      return tx.type === 'gateway_checkout' ? null : { text: 'Paid back', tone: 'quiet' };
    default:
      return null;
  }
}
