import React, { useEffect, useRef, useState } from 'react';
import { api, formatCardMoney, formatSLE } from '../../lib/api';
import type { CardCurrency, ScreenProps, VirtualCard, WorkspaceSnapshot } from '../../types';
import { BankCardsPanel } from '../cards/BankCardsPanel';
import { PayFlow } from '../PayFlow';
import { SecurityChallengeModal, type SecurityChallengeContext } from '../SecurityChallengeModal';
import { amountFrom, AmountInput, CopyButton, Field, List, MainButton, Notice, Page, QuietButton, Row, Sheet, Switch, TextButton } from '../ui';

const KINDS: Array<{ currency: CardCurrency; title: string; detail: string }> = [
  { currency: 'SLE', title: 'Make a Leone card', detail: 'To pay in Leones' },
  { currency: 'USD', title: 'Make a dollar card', detail: 'To pay in dollars on foreign websites' },
];

/** The bank cards somebody adds money from, and up to two prepaid cards: one in Leones and one in dollars. */
export const CardsScreen: React.FC<ScreenProps & { onTab: boolean }> = ({ onTab, ...props }) => {
  const { snapshot, onBack, onSnapshotUpdate } = props;
  const [openId, setOpenId] = useState<string | null>(null);
  const [making, setMaking] = useState<CardCurrency | null>(null);
  const [error, setError] = useState<string | null>(null);
  const key = useRef(crypto.randomUUID());
  const { cards } = snapshot;
  const card = cards.find((one) => one.id === openId);

  if (card) return <CardPage {...props} key={card.id} card={card} onBack={() => setOpenId(null)} />;

  const canMake = snapshot.open.cards ? KINDS.filter(({ currency }) => !cards.some((one) => one.currency === currency)) : [];

  const make = async (currency: CardCurrency) => {
    setMaking(currency);
    setError(null);
    try {
      const made = await api.createCard(currency, key.current);
      key.current = crypto.randomUUID();
      onSnapshotUpdate(made.snapshot, 'Your card is ready');
      setOpenId(made.card.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That did not work. Please try again.');
    } finally {
      setMaking(null);
    }
  };

  return (
    <Page
      title="Cards"
      onBack={onTab ? undefined : onBack}
    >
      <div className="space-y-5">
        <BankCardsPanel {...props} />
        <div className="pt-3">
          <h2 className="font-display text-base font-semibold text-ink">Anbarr Pay cards</h2>
          {cards.length === 0 && (
            <p className="mt-1 text-[15px] text-ink-muted">Pay online with a card you fill from your wallet. Take the money back whenever you want.</p>
          )}
        </div>
        {cards.map((one) => (
          <button key={one.id} type="button" onClick={() => setOpenId(one.id)} className="block w-full cursor-pointer text-left">
            <CardFace card={one} />
          </button>
        ))}
        {error && <Notice tone="bad">{error}</Notice>}
        {canMake.length > 0 && (
          <List>
            {canMake.map(({ currency, title, detail }) => (
              <Row
                key={currency}
                icon="add_card"
                title={making === currency ? 'Making your card…' : title}
                detail={detail}
                onClick={() => !making && void make(currency)}
              />
            ))}
          </List>
        )}
        {!snapshot.open.cards && (
          <Notice>
            {cards.length > 0
              ? 'You cannot put money on cards right now. You can take off what is on them.'
              : 'These are not open yet. You will be able to have two: one in Leones and one in dollars.'}
          </Notice>
        )}
      </div>
    </Page>
  );
};

const CardFace: React.FC<{ card: VirtualCard }> = ({ card }) => (
  <div
    className={`rounded-3xl border px-5 py-5 ${
      card.frozen
        ? 'border-border-strong bg-surface-muted text-ink'
        : `border-transparent text-white ${card.currency === 'SLE' ? 'bg-hero' : 'bg-[#10282a]'}`
    }`}
  >
    <div className="flex items-center justify-between gap-3">
      <span className="font-display text-lg font-semibold">{card.label}</span>
      {card.frozen && <span className="rounded-full bg-ink px-3 py-1 text-sm font-semibold text-surface">Paused</span>}
    </div>
    <p className="mt-6 font-display text-[2.1rem] leading-tight font-bold tabular-nums">{formatCardMoney(card.balance, card.currency)}</p>
    <div className="mt-6 flex items-center justify-between gap-3 text-base tabular-nums">
      <span>•••• {card.last4}</span>
      <span>{card.expiry}</span>
    </div>
  </div>
);

interface Details {
  fullNumber: string;
  cvv: string;
  expiry: string;
}

const CardPage: React.FC<ScreenProps & { card: VirtualCard }> = ({ card, snapshot, onOpen, onBack, onDone, onSnapshotUpdate }) => {
  const { user, open, dollarRate } = snapshot;
  const [step, setStep] = useState<'card' | 'load' | 'unload'>('card');
  const [details, setDetails] = useState<Details | null>(null);
  const [challenge, setChallenge] = useState<SecurityChallengeContext | null>(null);
  const [pausing, setPausing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inDollars = card.currency === 'USD';

  // The number is not left on the screen for the next person to see.
  useEffect(() => {
    if (!details) return;
    const timer = window.setTimeout(() => setDetails(null), 60_000);
    return () => window.clearTimeout(timer);
  }, [details]);

  if (step === 'load') {
    return (
      <PayFlow
        snapshot={snapshot}
        onSnapshotUpdate={onSnapshotUpdate}
        onOpen={onOpen}
        onBack={() => setStep('card')}
        onDone={() => setStep('card')}
        plan={{
          title: 'Put money on your card',
          to: { name: card.label, detail: `•••• ${card.last4}`, icon: 'credit_card' },
          confirm: `Put money on your ${card.label.toLowerCase()}`,
          action: 'transfer',
          target: `card:${card.id}:load`,
          gives: inDollars
            ? (amount) => `Your card gets ${formatCardMoney(Math.floor((amount * 100) / dollarRate) / 100, 'USD')} (${formatSLE(dollarRate)} for $1)`
            : undefined,
          send: ({ amount, scaToken, key }) => api.loadCard(card.id, { amount, scaToken, idempotencyKey: key }),
          done: (_amount, { card: loaded }) => ({
            title: 'Your card is ready to use',
            detail: `It has ${formatCardMoney(loaded.balance, loaded.currency)} on it.`,
          }),
        }}
      />
    );
  }

  if (step === 'unload') {
    return <TakeOff card={card} dollarRate={dollarRate} onBack={() => setStep('card')} onDone={(next, said) => {
      onSnapshotUpdate(next, said);
      setStep('card');
    }} />;
  }

  return (
    <Page title={card.label} onBack={onBack} inner>
      <div className="space-y-6">
        <CardFace card={card} />
        {inDollars && card.balance > 0 && <p className="text-base text-ink-muted">Worth {formatSLE(card.worth)} in your wallet</p>}
        {error && <Notice tone="bad">{error}</Notice>}
        <div className="space-y-3">
          {open.cards && (
            <MainButton missing={card.frozen && 'This card is paused. Switch it on first.'} onClick={() => setStep('load')}>
              Put money in
            </MainButton>
          )}
          {card.balance > 0 && <QuietButton onClick={() => setStep('unload')}>Take money out</QuietButton>}
        </div>
        <List>
          <Row
            icon="visibility"
            title="Show the card number"
            detail="To type it on a website"
            onClick={() => {
              setError(null);
              setChallenge({
                mode: 'action-sca',
                identifier: user.handle,
                displayName: user.name,
                biometricsEnrolled: user.biometricsEnabled,
                action: 'card_reveal',
                target: card.id,
                amount: 0,
                title: 'Show your card number',
                subtitle: `${card.label} •••• ${card.last4}`,
                onAuthorized: async (scaToken) => {
                  try {
                    setDetails(await api.revealCardDetails(card.id, scaToken));
                  } catch (err) {
                    setError(err instanceof Error ? err.message : 'That did not work. Please try again.');
                  }
                },
              });
            }}
          />
          <Row
            icon={card.frozen ? 'pause_circle' : 'check_circle'}
            title={card.frozen ? 'Paused' : 'Card is on'}
            detail={card.frozen ? 'Nobody can pay with it' : 'Pause it if you lose the number'}
            end={
              <Switch
                on={!card.frozen}
                label="Card is on"
                disabled={pausing}
                onChange={() => {
                  setPausing(true);
                  setError(null);
                  api
                    .pauseCard(card.id, !card.frozen)
                    .then(({ snapshot: next }) => onSnapshotUpdate(next))
                    .catch((err: Error) => setError(err.message))
                    .finally(() => setPausing(false));
                }}
              />
            }
          />
        </List>
      </div>

      {details && (
        <Sheet title={card.label} onClose={() => setDetails(null)}>
          <dl className="divide-y divide-border">
            {[
              { label: 'Card number', shown: details.fullNumber.replace(/\D/g, '').replace(/(\d{4})(?=\d)/g, '$1 '), text: details.fullNumber.replace(/\D/g, '') },
              { label: 'Good until', shown: details.expiry, text: details.expiry },
              { label: '3-digit code', shown: details.cvv, text: details.cvv },
            ].map(({ label, shown, text }) => (
              <div key={label} className="flex min-h-18 items-center justify-between gap-3 py-2">
                <dt className="min-w-0 text-[15px] text-ink-muted">
                  {label}
                  <span className="block font-display text-xl font-semibold text-ink tabular-nums">{shown}</span>
                </dt>
                <dd>
                  <CopyButton text={text} what={label.toLowerCase()} />
                </dd>
              </div>
            ))}
          </dl>
          <p className="mt-3 text-base text-ink-muted">This closes by itself after one minute.</p>
        </Sheet>
      )}
      <SecurityChallengeModal open={challenge !== null} context={challenge} onClose={() => setChallenge(null)} />
    </Page>
  );
};

/** Back to the owner's own wallet, so no PIN is asked. */
const TakeOff: React.FC<{
  card: VirtualCard;
  dollarRate: number;
  onBack: () => void;
  onDone: (snapshot: WorkspaceSnapshot, message: string) => void;
}> = ({ card, dollarRate, onBack, onDone }) => {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = useRef(crypto.randomUUID());
  const amount = amountFrom(text);
  const tooMuch = amount !== null && amount > card.balance;
  const inDollars = card.currency === 'USD';

  return (
    <Page title="Take money out" hint="It goes back to your wallet." onBack={onBack} inner>
      <form
        className="space-y-6"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!amount || tooMuch) return;
          setBusy(true);
          setError(null);
          try {
            const { transaction, snapshot } = await api.unloadCard(card.id, amount, key.current);
            onDone(snapshot, `${formatSLE(transaction.amount)} is back in your wallet`);
          } catch (err) {
            setError(err instanceof Error ? err.message : 'That did not work. Please try again.');
            setBusy(false);
          }
        }}
      >
        <Field
          id="off-amount"
          label="How much?"
          error={tooMuch ? `There is ${formatCardMoney(card.balance, card.currency)} on this card.` : null}
          hint={
            <span className="flex flex-wrap items-center justify-between gap-x-4">
              <span>{amount && inDollars ? `Your wallet gets ${formatSLE(Math.floor(amount * dollarRate * 100) / 100)}` : `On the card: ${formatCardMoney(card.balance, card.currency)}`}</span>
              <TextButton
                className="-mr-2"
                onClick={() => {
                  setText(card.balance.toFixed(2));
                  key.current = crypto.randomUUID();
                }}
              >
                All of it
              </TextButton>
            </span>
          }
        >
          <AmountInput
            id="off-amount"
            currency={inDollars ? '$' : 'SLE'}
            value={text}
            onChange={(value) => {
              setText(value);
              setError(null);
              key.current = crypto.randomUUID();
            }}
            autoFocus
          />
        </Field>
        {error && <Notice tone="bad">{error}</Notice>}
        <MainButton type="submit" missing={!amount ? 'Type how much.' : tooMuch && 'Type a smaller amount.'} busy={busy && 'One moment…'}>
          Take it out
        </MainButton>
      </form>
    </Page>
  );
};
