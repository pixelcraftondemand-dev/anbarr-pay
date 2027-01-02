import React, { useRef, useState } from 'react';
import { api, formatSLE } from '../../lib/api';
import { firstName, orderStanding, type OrderStanding } from '../../lib/safePay';
import type { DirectoryUser, SafeOrder, ScreenProps, WorkspaceSnapshot } from '../../types';
import { FindPerson } from '../FindPerson';
import { PayFlow } from '../PayFlow';
import { SecurityChallengeModal, type SecurityChallengeContext } from '../SecurityChallengeModal';
import { Empty, Field, Icon, inputLook, List, MainButton, Notice, Page, QuietButton, Row, Sheet, TextButton } from '../ui';

/** Buying from somebody you do not know: the money is held until you say you got what you paid for. */
export const PaySafelyScreen: React.FC<ScreenProps> = ({ snapshot, openWith, onOpen, onBack, onDone, onSnapshotUpdate }) => {
  const [view, setView] = useState<'list' | 'new' | 'order'>(openWith.orderId ? 'order' : 'list');
  const [orderId, setOrderId] = useState(openWith.orderId ?? '');
  const [seller, setSeller] = useState<DirectoryUser | null>(null);
  const open = snapshot.orders.filter((order) => order.status === 'in_escrow');
  const finished = snapshot.orders.filter((order) => order.status !== 'in_escrow').slice(0, 10);

  const show = (order: SafeOrder) => {
    setOrderId(order.id);
    setView('order');
  };

  if (view === 'order') {
    const order = snapshot.orders.find((one) => one.id === orderId);
    const back = () => (openWith.orderId ? onBack() : setView('list'));
    return order ? (
      <OrderPage key={order.id} order={order} inner={!openWith.orderId} snapshot={snapshot} onBack={back} onSnapshotUpdate={onSnapshotUpdate} />
    ) : (
      <Page title="Pay safely" onBack={back}>
        <Empty>We could not find that payment. Look in your payments list.</Empty>
      </Page>
    );
  }

  if (view === 'new' && seller) {
    return (
      <PayFlow
        snapshot={snapshot}
        onSnapshotUpdate={onSnapshotUpdate}
        onOpen={onOpen}
        onBack={() => setSeller(null)}
        onDone={onDone}
        plan={{
          title: 'Pay safely',
          hint: `We hold the money. ${firstName(seller.name)} is paid only when you say you got it.`,
          to: { name: seller.name, detail: seller.handle },
          confirm: `Hold money for ${seller.name}`,
          action: 'transfer',
          target: `safe:${seller.handle}`,
          amount: openWith.amount,
          note: { label: 'What are you buying?', placeholder: 'Used Samsung phone', needed: 'Write what you are buying, so you both remember.' },
          send: ({ amount, note, scaToken, key }) =>
            api.holdMoney({ to: seller.handle, what: note, amount, scaToken, idempotencyKey: key }),
          done: () => ({ title: 'Your money is held' }),
          onPaid: ({ order }) => {
            setSeller(null);
            show(order);
          },
        }}
      />
    );
  }

  if (view === 'new') {
    return (
      <Page title="Pay safely" onBack={() => setView('list')} inner>
        <FindPerson snapshot={snapshot} label="Who are you buying from?" onFound={setSeller} />
      </Page>
    );
  }

  const row = (order: SafeOrder) => {
    const standing = orderStanding(order, snapshot.user.id);
    return (
      <Row
        key={order.id}
        icon={standing.mine ? 'notification_important' : 'handshake'}
        title={order.title}
        detail={`${standing.title} · ${formatSLE(order.totalAmount)}`}
        onClick={() => show(order)}
      />
    );
  };

  return (
    <Page title="Pay safely" hint="Buying from someone you do not know? We hold your money until you say you got what you paid for." onBack={onBack}>
      <div className="space-y-8">
        <MainButton onClick={() => setView('new')}>Pay someone safely</MainButton>
        {open.length > 0 && <List title="Not finished">{open.map(row)}</List>}
        {finished.length > 0 && <List title="Finished">{finished.map(row)}</List>}
      </div>
    </Page>
  );
};

const STEPS = ['Money held', 'Seller agrees', 'Delivered', 'Seller paid'];

/** How many of the four steps are done. */
function stepsDone(order: SafeOrder, standing: OrderStanding): number {
  if (standing.stage === 'paid') return 4;
  return order.deliveredAt ? 3 : order.acceptedAt ? 2 : 1;
}

interface OrderPageProps {
  order: SafeOrder;
  inner: boolean;
  snapshot: WorkspaceSnapshot;
  onBack: () => void;
  onSnapshotUpdate: (snapshot: WorkspaceSnapshot, message?: string) => void;
}

const OrderPage: React.FC<OrderPageProps> = ({ order, inner, snapshot, onBack, onSnapshotUpdate }) => {
  const { user } = snapshot;
  const [asking, setAsking] = useState<'back' | 'problem' | null>(null);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [challenge, setChallenge] = useState<SecurityChallengeContext | null>(null);
  const key = useRef(crypto.randomUUID());

  const buying = order.buyerId === user.id;
  const standing = orderStanding(order, user.id);
  const { stage } = standing;
  const other = buying ? order.sellerName : order.buyerName;
  const first = firstName(other);
  const amount = formatSLE(order.totalAmount);
  const running = order.status === 'in_escrow';

  const act = async (call: () => Promise<{ snapshot: WorkspaceSnapshot }>, said?: string) => {
    setBusy(true);
    setError(null);
    try {
      onSnapshotUpdate((await call()).snapshot, said);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That did not work. Please try again.');
      // The other person may have done something first: show how it stands now.
      api.me().then((next) => onSnapshotUpdate(next), () => {});
    } finally {
      setAsking(null);
      setBusy(false);
    }
  };

  const pay = () => {
    setError(null);
    setChallenge({
      mode: 'action-sca',
      identifier: user.handle,
      displayName: user.name,
      biometricsEnrolled: user.biometricsEnabled,
      action: 'transfer',
      target: `release:${order.id.toLowerCase()}`,
      amount: order.totalAmount,
      title: `Pay ${order.sellerName}`,
      subtitle: `${order.title}. You cannot take it back after this.`,
      onAuthorized: (scaToken) =>
        act(() => api.releaseOrder(order.id, { scaToken, idempotencyKey: key.current }), `${firstName(order.sellerName)} has been paid`),
    });
  };

  const backWords = buying
    ? { title: 'Take your money back?', detail: `${amount} goes back to your wallet, and ${first} is not paid.`, yes: 'Yes, take it back' }
    : { title: 'Give the money back?', detail: `${first} gets ${amount} back, and you are not paid for this.`, yes: 'Yes, give it back' };

  return (
    <Page title={order.title} hint={`${amount} ${buying ? 'to' : 'from'} ${other}`} onBack={onBack} inner={inner}>
      <div className="space-y-6">
        <section className="rounded-3xl border border-border bg-surface-card px-5 py-5">
          <h2 className="font-display text-xl font-bold text-ink">{standing.title}</h2>
          <p className="mt-1 text-base text-ink-muted">{standing.detail}</p>
          {order.problem && running && (
            <p className="mt-3 border-l-4 border-warning pl-3 text-base text-ink">
              {order.problemBy === user.id ? 'You wrote' : `${first} wrote`}: “{order.problem}”
            </p>
          )}
          {stage !== 'returned' && (
            <ol className="mt-5 space-y-3">
              {STEPS.map((step, i) => {
                const done = i < stepsDone(order, standing);
                return (
                  <li key={step} className="flex items-center gap-3">
                    <Icon
                      name={done ? 'check_circle' : 'radio_button_unchecked'}
                      className={`text-[24px] ${done ? 'text-success' : 'text-border-strong'}`}
                    />
                    <span className={`text-base ${done ? 'font-semibold text-ink' : 'text-ink-muted'}`}>
                      {step}
                      <span className="sr-only">{done ? ', done' : ', not yet'}</span>
                    </span>
                  </li>
                );
              })}
            </ol>
          )}
        </section>

        {error && <Notice tone="bad">{error}</Notice>}

        {running && buying && (
          <div className="space-y-3">
            {stage === 'asked' ? (
              <QuietButton disabled={busy} onClick={() => setAsking('back')}>
                Take my money back
              </QuietButton>
            ) : (
              <MainButton busy={busy && 'One moment…'} onClick={pay}>
                {stage === 'problem' ? `It is sorted. Pay ${first}` : `I got it. Pay ${first}`}
              </MainButton>
            )}
            {(stage === 'agreed' || stage === 'delivered') && (
              <QuietButton disabled={busy} onClick={() => setAsking('problem')}>
                Something is wrong
              </QuietButton>
            )}
          </div>
        )}

        {running && !buying && (
          <div className="space-y-3">
            {stage === 'asked' && (
              <MainButton busy={busy && 'One moment…'} onClick={() => void act(() => api.moveOrder(order.id, 'accept'), `${first} can see this now`)}>
                Yes, I agree
              </MainButton>
            )}
            {stage === 'agreed' && (
              <MainButton busy={busy && 'One moment…'} onClick={() => void act(() => api.moveOrder(order.id, 'delivered'), `${first} can see this now`)}>
                I have delivered it
              </MainButton>
            )}
            {(stage === 'agreed' || stage === 'delivered') && (
              <QuietButton disabled={busy} onClick={() => setAsking('problem')}>
                Something is wrong
              </QuietButton>
            )}
            <p className="text-center">
              <TextButton disabled={busy} onClick={() => setAsking('back')}>
                {stage === 'asked' ? `No, give ${first} the money back` : 'Give the money back'}
              </TextButton>
            </p>
          </div>
        )}
      </div>

      {asking === 'back' && (
        <Sheet title={backWords.title} onClose={() => setAsking(null)}>
          <p className="text-base text-ink-muted">{backWords.detail}</p>
          <div className="mt-6 space-y-3">
            <MainButton
              busy={busy && 'One moment…'}
              onClick={() => void act(() => api.moveOrder(order.id, buying ? 'cancel' : 'refund'), buying ? `${amount} is back in your wallet` : `${first} has the money back`)}
            >
              {backWords.yes}
            </MainButton>
            <QuietButton disabled={busy} onClick={() => setAsking(null)}>
              No, leave it
            </QuietButton>
          </div>
        </Sheet>
      )}

      {asking === 'problem' && (
        <Sheet title="What is wrong?" onClose={() => setAsking(null)}>
          <form
            className="space-y-5"
            onSubmit={(e) => {
              e.preventDefault();
              void act(() => api.reportOrder(order.id, problem.trim()), 'We have your message');
            }}
          >
            <Field id="problem" label="Tell us in a few words" hint={`We read this and speak with you and ${first}. The money stays held until then.`}>
              <textarea
                id="problem"
                rows={4}
                maxLength={400}
                value={problem}
                onChange={(e) => setProblem(e.target.value)}
                className={`${inputLook} h-auto py-3`}
              />
            </Field>
            <MainButton type="submit" missing={problem.trim().length < 5 && 'Write a few words first.'} busy={busy && 'Sending…'}>
              Send
            </MainButton>
          </form>
        </Sheet>
      )}

      <SecurityChallengeModal open={challenge !== null} context={challenge} onClose={() => setChallenge(null)} />
    </Page>
  );
};
