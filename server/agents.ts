import crypto from 'node:crypto';
import { Router } from 'express';
import type { StoredAgent, StoredTransaction, StoredUser, WithOwner } from './db.ts';
import { amountFrom, cleanText, createWallets, Refusal, requireConfirmed, run, type FeatureDeps } from './features.ts';
import { sierraLeonePhone } from './mobileMoney.ts';
import { findPayee } from './payees.ts';

/**
 * Agents: shops where people put cash into their wallet or take cash out.
 *
 *   cash in    the customer hands over cash, and the agent sends the same amount from their wallet
 *   cash out   the customer sends the amount to the agent with their PIN, and is handed the cash
 *
 * Both are payments between two wallets, so an agent can only give out money they really have.
 * The same four-digit code shows on both phones, so the agent knows which person has paid. No fee
 * is taken. Somebody at Anbarr Pay approves each agent, after their ID check, in the admin console.
 */

/** What the agent sees about their own desk. */
export const ownDesk = (a: StoredAgent) => ({
  status: a.status,
  shopName: a.shopName,
  area: a.area,
  address: a.address,
  phone: a.phone,
  hours: a.hours,
  isOpen: a.isOpen,
  reason: a.reason ?? null,
});

/** What everybody else sees, to find the shop. */
const listed = (a: WithOwner<StoredAgent>) => ({
  handle: '@' + a.ownerHandle,
  shopName: a.shopName,
  area: a.area,
  address: a.address,
  phone: a.phone,
  hours: a.hours,
  isOpen: a.isOpen,
});

function deskDetails(body: Record<string, unknown> | undefined) {
  const details = {
    shopName: cleanText(body?.shopName, 60),
    area: cleanText(body?.area, 40),
    address: cleanText(body?.address, 120),
    phone: sierraLeonePhone(body?.phone),
    hours: cleanText(body?.hours, 60),
  };
  if (details.shopName.length < 2) throw new Refusal('Write the name of your shop.');
  if (details.area.length < 2) throw new Refusal('Write your town or area, like Lumley or Bo.');
  if (details.address.length < 4) throw new Refusal('Write where people can find you: the street, or a place near you.');
  return details;
}

export function createAgents(deps: FeatureDeps) {
  const { db } = deps;
  const wallets = createWallets(deps);
  const router = Router();
  const now = () => new Date().toISOString();

  async function approvedAgent(userId: string): Promise<StoredAgent> {
    const agent = await db.getAgent(userId);
    if (agent?.status !== 'approved') throw new Refusal('That account is not an Anbarr Pay agent right now.', 403);
    return agent;
  }

  /** Moves the money between the two wallets and gives both sides the same code. */
  async function serve(agent: StoredAgent, customerId: string, amount: number, way: 'in' | 'out'): Promise<StoredTransaction[]> {
    return db.runInTransaction(async () => {
      const locked = await db.getUsersByIdsForUpdate([agent.userId, customerId]);
      const desk = locked.get(agent.userId);
      const customer = locked.get(customerId);
      if (!desk || !customer) throw new Refusal('One of the two accounts is closed.', 409);
      const [payer, payee] = way === 'in' ? [desk, customer] : [customer, desk];
      if (deps.checkBalanceCap(payee, amount).ok === false) {
        throw new Refusal(
          way === 'in'
            ? 'That is more than this customer’s wallet can hold. They can show their ID on their Account page to hold more.'
            : 'That is more than this agent’s wallet can hold. Try a smaller amount or another agent.',
        );
      }
      const type = way === 'in' ? 'agent_cash_in' : 'agent_cash_out';
      const receiptToken = String(crypto.randomInt(1000, 10_000));
      const seenBy = (who: StoredUser) =>
        who.id === desk.id
          ? { counterpartyName: customer.name, counterpartyHandle: '@' + customer.handle }
          : { counterpartyName: agent.shopName, counterpartyHandle: '@' + desk.handle };
      const note = way === 'in' ? 'Cash put in' : 'Cash taken out';
      return [
        await wallets.take(payer, amount, { type, note, receiptToken, ...seenBy(payer) }),
        await wallets.give(payee, amount, { type, note, receiptToken, ...seenBy(payee) }),
      ];
    });
  }

  router.use(deps.requireAuth);

  router.get('/', run(async (_req, res) => {
    const agents = (await db.listAgents('approved')).map(listed);
    res.json({ agents: agents.sort((a, b) => Number(b.isOpen) - Number(a.isOpen)) });
  }));

  router.post('/apply', run(async (req, res) => {
    const user = res.locals.user as StoredUser;
    if (user.kycTier !== 'verified') throw new Refusal('First show us your ID, on your Account page. Agents handle other people’s money.', 403);
    const before = await db.getAgent(user.id);
    if (before?.status === 'approved') throw new Refusal('You are already an agent.', 409);
    if (before?.status === 'paused') throw new Refusal('Your agent desk is paused. Contact us from the Help page.', 409);
    const at = now();
    await db.saveAgent({ userId: user.id, status: 'waiting', isOpen: true, ...deskDetails(req.body), appliedAt: at, updatedAt: at });
    deps.tellOwner('Somebody wants to be an agent', `${user.name} (@${user.handle}) applied. Open Agents in the admin console.`);
    res.status(201).json({ snapshot: await deps.buildSnapshot(user) });
  }));

  router.patch('/me', run(async (req, res) => {
    const user = res.locals.user as StoredUser;
    const agent = await approvedAgent(user.id);
    if (typeof req.body?.isOpen === 'boolean') agent.isOpen = req.body.isOpen;
    if (req.body?.shopName !== undefined) Object.assign(agent, deskDetails(req.body));
    await db.saveAgent({ ...agent, updatedAt: now() });
    res.json({ snapshot: await deps.buildSnapshot(user) });
  }));

  router.post('/cash-in', deps.walletSensitiveLimiter, deps.idemp('agent:cash-in', true), run(async (req, res) => {
    const user = res.locals.user as StoredUser;
    const to = cleanText(req.body?.to, 100);
    const amount = amountFrom(req.body?.amount);
    if (!to) throw new Refusal('Enter the customer’s Anbarr ID or account number.');
    if (amount === null) throw new Refusal('Enter how much cash you were given.');
    const agent = await approvedAgent(user.id);
    await requireConfirmed(deps, req, user, `agent-in:${to}`, amount);
    const customer = await findPayee(db, to);
    if (!customer) throw new Refusal('No Anbarr Pay account has that ID or account number. Check it and try again.', 404);
    if (customer.id === user.id) throw new Refusal('That is your own account. Enter the customer’s.');
    const [transaction] = await serve(agent, customer.id, amount, 'in');
    res.status(201).json({ transaction, snapshot: await deps.buildSnapshot(user) });
  }));

  router.post('/cash-out', deps.walletSensitiveLimiter, deps.idemp('agent:cash-out', true), run(async (req, res) => {
    const user = res.locals.user as StoredUser;
    const to = cleanText(req.body?.agent, 100);
    const amount = amountFrom(req.body?.amount);
    if (!to) throw new Refusal('Enter the agent’s Anbarr ID or account number.');
    if (amount === null) throw new Refusal('Enter how much cash you want.');
    await requireConfirmed(deps, req, user, `agent-out:${to}`, amount);
    const desk = await findPayee(db, to);
    if (!desk) throw new Refusal('No agent has that ID or account number. Check it and try again.', 404);
    if (desk.id === user.id) throw new Refusal('You cannot take cash from your own desk.');
    const [transaction] = await serve(await approvedAgent(desk.id), user.id, amount, 'out');
    res.status(201).json({ transaction, snapshot: await deps.buildSnapshot(user) });
  }));

  return {
    router,
    /** For the admin console. */
    admin: {
      list: (status: StoredAgent['status']) => db.listAgents(status),
      async decide(userId: string, status: 'approved' | 'declined' | 'paused', by: string, reason: string): Promise<boolean> {
        const agent = await db.getAgent(userId);
        if (!agent || agent.status === status) return false;
        const at = now();
        await db.saveAgent({ ...agent, status, reason: status === 'approved' ? undefined : reason, reviewedAt: at, reviewedBy: by, updatedAt: at });
        return true;
      },
    },
  };
}

export type AgentsAdmin = ReturnType<typeof createAgents>['admin'];
