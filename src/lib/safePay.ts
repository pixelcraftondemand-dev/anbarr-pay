import type { SafeOrder } from '../types';

/**
 * "Pay safely": the buyer's money is held until they say they got what they paid for. This says,
 * in plain words, where an order stands and whose turn it is. `mine` means this person must act.
 */
export interface OrderStanding {
  stage: 'asked' | 'agreed' | 'delivered' | 'problem' | 'paid' | 'returned';
  mine: boolean;
  title: string;
  detail: string;
}

export const firstName = (name: string): string => name.trim().split(/\s+/)[0] || name;

export function orderStanding(order: SafeOrder, myId: string): OrderStanding {
  const buying = order.buyerId === myId;
  const other = firstName(buying ? order.sellerName : order.buyerName);

  if (order.status === 'completed') {
    return { stage: 'paid', mine: false, title: 'Finished', detail: buying ? `${other} has been paid.` : `${other} paid you.` };
  }
  if (order.status === 'refunded') {
    return { stage: 'returned', mine: false, title: 'Money given back', detail: buying ? 'It is back in your wallet.' : `${other} has the money back.` };
  }
  if (order.problemAt) {
    return {
      stage: 'problem',
      mine: false,
      title: 'We are looking into it',
      detail: 'The money stays held until this is settled. We may call you.',
    };
  }
  if (order.deliveredAt) {
    return buying
      ? { stage: 'delivered', mine: true, title: 'Did you get it?', detail: `${other} says it is delivered.` }
      : { stage: 'delivered', mine: false, title: `Waiting for ${other}`, detail: `You are paid when ${other} says it arrived.` };
  }
  if (order.acceptedAt) {
    return buying
      ? { stage: 'agreed', mine: false, title: `Waiting for ${other} to deliver`, detail: 'Your money is held until you say you got it.' }
      : { stage: 'agreed', mine: true, title: 'Deliver it', detail: 'The money is held for you. Tell us when it is delivered.' };
  }
  return buying
    ? { stage: 'asked', mine: false, title: `Waiting for ${other} to agree`, detail: 'You can still take your money back.' }
    : { stage: 'asked', mine: true, title: 'Do you agree?', detail: `${other} has put the money aside for you.` };
}
