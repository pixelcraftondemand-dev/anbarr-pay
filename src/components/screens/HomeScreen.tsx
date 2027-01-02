import React, { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { showAccountNumber } from '../../lib/accountNumber';
import { formatSLE } from '../../lib/api';
import { copyText } from '../../lib/copyText';
import { savedFingerprint } from '../../lib/deviceFingerprint';
import { payMeLink } from '../../lib/payLink';
import { firstName, orderStanding } from '../../lib/safePay';
import { phoneHasFingerprint } from '../../lib/webauthn';
import type { OpenScreen, ShopApproval, WorkspaceSnapshot } from '../../types';
import { longDay } from '../moneyUi';
import { PaymentRow } from '../PaymentRow';
import { QrCode } from '../QrCode';
import { Empty, Face, Icon, List, Row, TextButton } from '../ui';

const AddMoneyFlow = lazy(() => import('../modals/AddMoneyFlow').then((m) => ({ default: m.AddMoneyFlow })));
const FingerprintSetup = lazy(() => import('../FingerprintSetup').then((m) => ({ default: m.FingerprintSetup })));

interface HomeScreenProps {
  snapshot: WorkspaceSnapshot;
  /** The phone is showing its list of open apps: keep the money out of the picture. */
  covered: boolean;
  topUpsOnTheWay: number;
  /** Shops waiting for a payment, whose question was closed without an answer. */
  shopsAsking: ShopApproval[];
  onOpenShop: (shop: ShopApproval) => void;
  onOpen: OpenScreen;
  onOpenHelp: () => void;
  onSnapshotUpdate: (snapshot: WorkspaceSnapshot, message?: string) => void;
}

function remembered(key: string): boolean {
  try {
    return localStorage.getItem(key) === 'yes';
  } catch {
    return false;
  }
}

function remember(key: string, yes: boolean) {
  try {
    if (yes) localStorage.setItem(key, 'yes');
    else localStorage.removeItem(key);
  } catch {
    // Private browsing: it is simply asked again next time.
  }
}

const greeting = () => {
  const hour = new Date().getHours();
  return hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
};

/** The whole line copies, and says so where the label was. */
const PlateLine: React.FC<{ label: string; shown: string; text: string }> = ({ label, shown, text }) => {
  const [copied, setCopied] = useState(false);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return (
    <button
      type="button"
      aria-label={`Copy ${label}, ${shown}`}
      onClick={async () => {
        if (!(await copyText(text))) return;
        setCopied(true);
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setCopied(false), 2000);
      }}
      className="flex min-h-13 w-full flex-col justify-center rounded-xl text-left cursor-pointer"
    >
      <span className="text-sm text-white/80" aria-live="polite">
        {copied ? 'Copied' : label}
      </span>
      <span className="flex items-center gap-2 text-[17px] leading-tight font-semibold tabular-nums">
        <span className="break-all">{shown}</span>
        <Icon name={copied ? 'check' : 'content_copy'} className="text-[22px] shrink-0 text-white/80" />
      </span>
    </button>
  );
};

const Action: React.FC<{ icon: string; label: string; main?: boolean; onClick: () => void }> = ({ icon, label, main, onClick }) => (
  <button type="button" onClick={onClick} className="flex min-h-24 flex-col items-center gap-2 rounded-2xl py-1 hover:bg-surface-muted cursor-pointer">
    <span
      className={`flex h-14 w-14 items-center justify-center rounded-full ${main ? 'bg-coral text-on-coral' : 'bg-primary-soft text-primary'}`}
    >
      <Icon name={icon} className="text-[28px]" />
    </span>
    <span className="text-center text-[15px] leading-tight font-semibold text-ink">{label}</span>
  </button>
);

export const HomeScreen: React.FC<HomeScreenProps> = ({
  snapshot,
  covered,
  topUpsOnTheWay,
  shopsAsking,
  onOpenShop,
  onOpen,
  onOpenHelp,
  onSnapshotUpdate,
}) => {
  const { user } = snapshot;
  const [hideMoney, setHideMoney] = useState(() => remembered('anbarr.hideBalance'));
  const [adding, setAdding] = useState(false);
  const offerKey = `anbarr.noFingerprintOffer.${user.id}`;
  const [offerFingerprint, setOfferFingerprint] = useState(false);
  const [settingUp, setSettingUp] = useState(false);
  const hidden = hideMoney || covered;

  useEffect(() => {
    if (!user.hasPin || savedFingerprint(user.handle) || remembered(offerKey)) return setOfferFingerprint(false);
    let gone = false;
    void phoneHasFingerprint().then((can) => !gone && setOfferFingerprint(can));
    return () => {
      gone = true;
    };
  }, [user.hasPin, user.handle, user.biometricDevices, offerKey]);

  const waitingOrders = snapshot.orders
    .filter((order) => order.status === 'in_escrow')
    .map((order) => ({ order, standing: orderStanding(order, user.id) }))
    .filter(({ standing }) => standing.mine);
  const idRefused = user.kycTier === 'standard' && snapshot.kycSubmission?.status === 'rejected';
  const somethingWaits =
    shopsAsking.length > 0 || snapshot.helpAnswered || topUpsOnTheWay > 0 || waitingOrders.length > 0 || idRefused || offerFingerprint;
  const last = snapshot.transactions.slice(0, 4);
  const { refundHold, cardHold } = snapshot;

  return (
    <div className="mx-auto w-full max-w-lg px-5 pt-4 pb-10 md:pt-8">
      <button type="button" onClick={() => onOpen('account')} className="flex min-h-14 w-full items-center gap-3 text-left cursor-pointer">
        <Face name={user.name} />
        <span className="min-w-0">
          <span className="block truncate font-display text-lg font-semibold text-ink">
            {greeting()}, {firstName(user.name)}
          </span>
          <span className="flex items-center text-[15px] text-ink-muted">
            My account <Icon name="chevron_right" className="text-[18px]" />
          </span>
        </span>
      </button>

      <section aria-label="Your wallet" className="mt-4 rounded-3xl bg-hero text-on-hero">
        <div className="px-5 pt-3 pb-4">
          <div className="flex items-center justify-between">
            <h1 className="font-sans text-base tracking-normal text-white/90">Your balance</h1>
            <button
              type="button"
              aria-pressed={hideMoney}
              onClick={() => {
                remember('anbarr.hideBalance', !hideMoney);
                setHideMoney(!hideMoney);
              }}
              className="-mr-2 inline-flex min-h-11 items-center gap-1.5 rounded-full px-2 text-[15px] text-white/90 cursor-pointer"
            >
              <Icon name={hideMoney ? 'visibility' : 'visibility_off'} className="text-[20px]" />
              {hideMoney ? 'Show' : 'Hide'}
            </button>
          </div>
          <p className="font-display text-[2.4rem] leading-tight font-bold tabular-nums">{hidden ? 'SLE ••••••' : formatSLE(user.balance)}</p>
          {!hidden && user.escrowHeldBalance > 0 && (
            <p className="mt-1 text-[15px] text-white/90">{formatSLE(user.escrowHeldBalance)} more is held for what you are buying</p>
          )}
          {!hidden && refundHold && (
            <p className="mt-1 text-[15px] text-white/90">
              {formatSLE(refundHold.amount)} from your sales is kept back for refunds. {refundHold.nextAmount < refundHold.amount ? `${formatSLE(refundHold.nextAmount)} comes` : 'It comes'} on{' '}
              {longDay(refundHold.nextPayoutAt)}.
            </p>
          )}
          {!hidden && cardHold && (
            <p className="mt-1 text-[15px] text-white/90">
              {formatSLE(cardHold.amount)} from your bank card can be used from {longDay(cardHold.until)}.
            </p>
          )}
        </div>
        <div className="flex items-center gap-4 border-t border-white/20 px-5 py-3">
          <div className="min-w-0 flex-1">
            <PlateLine label="Anbarr ID" shown={user.handle} text={user.handle} />
            {user.accountNumber && (
              <PlateLine label="Account number" shown={showAccountNumber(user.accountNumber)} text={user.accountNumber} />
            )}
          </div>
          <button type="button" onClick={() => onOpen('receive')} className="shrink-0 rounded-2xl bg-white p-1 cursor-pointer">
            <QrCode text={payMeLink(user)} label="Show my QR code" className="h-[92px] w-[92px] rounded-xl" />
          </button>
        </div>
      </section>

      <div className="-mx-1 mt-4 grid grid-cols-4">
        <Action icon="add" label="Add money" main onClick={() => setAdding(true)} />
        <Action icon="north_east" label="Send" onClick={() => onOpen('send')} />
        <Action icon="south_west" label="Receive" onClick={() => onOpen('receive')} />
        <Action icon="payments" label="Cash out" onClick={() => onOpen('cash-out')} />
      </div>

      {somethingWaits && (
        <List title="Waiting for you" className="mt-6">
          {shopsAsking.map((shop) => (
            <Row
              key={shop.sessionId}
              icon="storefront"
              title={`Pay ${shop.merchantName}?`}
              detail={`${shop.title} · ${formatSLE(shop.amount)}`}
              onClick={() => onOpenShop(shop)}
            />
          ))}
          {snapshot.helpAnswered && <Row icon="chat" title="We answered your message" onClick={onOpenHelp} />}
          {topUpsOnTheWay > 0 && (
            <Row icon="schedule" title="Finish adding money" detail="Dial the code and approve it on your phone. Your balance changes by itself." />
          )}
          {waitingOrders.map(({ order, standing }) => (
            <Row
              key={order.id}
              icon="handshake"
              title={standing.title}
              detail={`${order.title} · ${formatSLE(order.totalAmount)}`}
              onClick={() => onOpen('pay-safely', { orderId: order.id })}
            />
          ))}
          {idRefused && (
            <Row icon="badge" title="Send your ID again" detail="We could not accept the last one." onClick={() => onOpen('account', { showId: true })} />
          )}
          {offerFingerprint && (
            <li className="flex items-center">
              <button type="button" onClick={() => setSettingUp(true)} className="flex min-h-16 flex-1 items-center gap-4 px-4 py-3 text-left hover:bg-surface-muted cursor-pointer">
                <Icon name="fingerprint" className="text-[26px] shrink-0 text-primary" />
                <span>
                  <span className="block text-[17px] leading-snug font-semibold text-ink">Open with your fingerprint</span>
                  <span className="mt-0.5 block text-[15px] text-ink-muted">No PIN to type on this phone</span>
                </span>
              </button>
              <button
                type="button"
                aria-label="Not now"
                onClick={() => {
                  remember(offerKey, true);
                  setOfferFingerprint(false);
                }}
                className="mr-1 flex h-12 w-12 shrink-0 items-center justify-center rounded-full text-ink-muted hover:bg-surface-muted cursor-pointer"
              >
                <Icon name="close" className="text-[22px]" />
              </button>
            </li>
          )}
        </List>
      )}

      <div className="mt-6">
        {last.length === 0 ? (
          <Empty>Your payments will show here. Add money to start, or let someone scan your QR code to pay you.</Empty>
        ) : (
          <List
            title="Last payments"
            action={
              <TextButton className="-mr-2" onClick={() => onOpen('activity')}>
                See all
              </TextButton>
            }
          >
            {last.map((tx) => (
              <PaymentRow key={tx.id} tx={tx} hidden={hidden} onOpen={(transaction) => onOpen('receipt', { transaction })} />
            ))}
          </List>
        )}
      </div>

      <List className="mt-6">
        <Row icon="volunteer_activism" title="Looking for a fundraiser?" detail="Give to one, or start your own" onClick={() => onOpen('fundraisers')} />
      </List>

      <Suspense fallback={null}>
        {adding && (
          <AddMoneyFlow snapshot={snapshot} onClose={() => setAdding(false)} onUpdated={onSnapshotUpdate} />
        )}
        {settingUp && (
          <FingerprintSetup
            user={user}
            onClose={() => setSettingUp(false)}
            onDone={(next, message) => {
              setOfferFingerprint(false);
              onSnapshotUpdate(next, message);
            }}
          />
        )}
      </Suspense>
    </div>
  );
};
