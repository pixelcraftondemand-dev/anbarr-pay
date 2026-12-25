import React, { useEffect, useRef, useState } from 'react';
import { formatWhen } from '../../lib/activity';
import { api, formatSLE } from '../../lib/api';
import { isCompleteNumber, localDigits, networkFromStart, PHONE_COMPANIES, type MobileNetwork } from '../../lib/networks';
import type { Bill, BillKind, BillOptions, ScreenProps, WorkspaceSnapshot } from '../../types';
import { showPhone } from '../FindPerson';
import { NetworkFromNumber } from '../NetworkFromNumber';
import { PayFlow } from '../PayFlow';
import { BigCode, Choices, Field, inputLook, List, MainButton, Notice, Page, QuietButton, Result, Row, Sheet, TextButton } from '../ui';

const WORDS: Record<BillKind, { title: string; icon: string; quick: number[] }> = {
  airtime: { title: 'Buy airtime', icon: 'phone_iphone', quick: [10, 20, 50, 100] },
  electricity: { title: 'Buy electricity', icon: 'bolt', quick: [50, 100, 200, 500] },
};
const NETWORKS: MobileNetwork[] = ['orange', 'africell', 'qmoney'];
const OTHER = 'other';

const accountOf = (bill: Pick<Bill, 'kind' | 'account'>) => (bill.kind === 'airtime' ? showPhone(bill.account) : `meter ${bill.account}`);

/** Airtime for a phone, or units for an EDSA prepaid meter: which one, how much, PIN. */
export const BillScreen: React.FC<ScreenProps & { kind: BillKind }> = ({ kind, snapshot, onOpen, onBack, onDone, onSnapshotUpdate }) => {
  const { user, meters } = snapshot;
  const words = WORDS[kind];
  const [options, setOptions] = useState<BillOptions | null>(null);
  const [bills, setBills] = useState<Bill[]>([]);
  const [shown, setShown] = useState<Bill | null>(null);

  const myNetwork = isCompleteNumber(user.phone) ? networkFromStart(user.phone) : null;
  const saved =
    kind === 'airtime'
      ? myNetwork
        ? [{ value: user.phone, title: 'My phone', detail: `${showPhone(user.phone)}, ${PHONE_COMPANIES[myNetwork]}` }]
        : []
      : meters.filter((meter) => meter.provider === 'EDSA').map((meter) => ({ value: meter.accountNumber, title: meter.label, detail: `Meter ${meter.accountNumber}` }));
  const [choice, setChoice] = useState<string | null>(saved[0]?.value ?? OTHER);
  const [typed, setTyped] = useState('');
  const [picked, setPicked] = useState<MobileNetwork | null>(null);

  useEffect(() => {
    let gone = false;
    api.getBillOptions().then((found) => !gone && setOptions(found), () => {});
    api.getBills().then((found) => !gone && setBills(found.bills.filter((bill) => bill.kind === kind)), () => {});
    return () => {
      gone = true;
    };
  }, [kind]);

  if (shown) {
    return (
      <BillPage
        bill={shown}
        snapshot={snapshot}
        onChange={(bill, next) => {
          setShown(bill);
          setBills((before) => before.map((one) => (one.id === bill.id ? bill : one)));
          if (next) onSnapshotUpdate(next);
        }}
        onDone={onDone}
        onSnapshotUpdate={onSnapshotUpdate}
      />
    );
  }

  const before = bills.length > 0 && (
    <List title="Bought before">
      {bills.slice(0, 5).map((bill) => (
        <Row
          key={bill.id}
          icon={words.icon}
          title={bill.kind === 'airtime' ? showPhone(bill.account) : `Meter ${bill.account}`}
          detail={
            <>
              {bill.status === 'waiting' ? 'We are buying it' : bill.status === 'failed' ? 'Money back' : (bill.token ?? 'Done')} · {formatWhen(bill.createdAt)}
            </>
          }
          end={<span className="shrink-0 font-display text-[17px] font-semibold text-ink tabular-nums">{formatSLE(bill.amount)}</span>}
          onClick={() => setShown(bill)}
        />
      ))}
    </List>
  );

  const desk = options?.[kind];
  if (!(desk?.open ?? snapshot.open[kind])) {
    return (
      <Page title={words.title} onBack={onBack}>
        <div className="space-y-8">
          <Notice>
            {options?.hours
              ? `This is closed now. We are open ${options.hours}.`
              : `You cannot ${kind === 'airtime' ? 'buy airtime' : 'buy electricity'} here yet. We are getting it ready.`}
          </Notice>
          {before}
        </div>
      </Page>
    );
  }

  const account = choice === OTHER || !choice ? typed : choice;
  const digits = kind === 'airtime' ? localDigits(account) : account.replace(/\D/g, '');
  const network = kind === 'airtime' ? (networkFromStart(account) ?? picked) : null;
  const missing =
    kind === 'airtime'
      ? !isCompleteNumber(account)
        ? 'Type the whole phone number.'
        : !network && 'Choose the network.'
      : (digits.length < 6 || digits.length > 20) && 'Type the meter number.';
  const whose = kind === 'airtime' ? showPhone(account) : `meter ${digits}`;

  return (
    <PayFlow
      snapshot={snapshot}
      onSnapshotUpdate={onSnapshotUpdate}
      onOpen={onOpen}
      onBack={onBack}
      onDone={onDone}
      plan={{
        title: words.title,
        hint: kind === 'electricity' ? 'For EDSA prepaid meters. The code for your meter comes to this page.' : undefined,
        top: (
          <div className="space-y-4">
            {saved.length > 0 && (
              <Choices
                label={kind === 'airtime' ? 'Which phone?' : 'Which meter?'}
                value={choice}
                onChange={setChoice}
                options={[...saved, { value: OTHER, title: kind === 'airtime' ? 'Another phone' : 'Another meter' }]}
              />
            )}
            {choice === OTHER && (
              <Field id="bill-account" label={kind === 'airtime' ? 'Phone number' : 'Meter number'} hint={kind === 'electricity' ? 'It is on the front of the meter.' : undefined}>
                <input
                  id="bill-account"
                  type="text"
                  inputMode={kind === 'airtime' ? 'tel' : 'numeric'}
                  autoComplete="off"
                  value={typed}
                  onChange={(e) => {
                    setTyped(e.target.value);
                    setPicked(null);
                  }}
                  placeholder={kind === 'airtime' ? '076 123456' : '0123 4567 890'}
                  className={`${inputLook} tabular-nums`}
                />
                {kind === 'airtime' && <NetworkFromNumber phone={typed} networks={NETWORKS} picked={picked} onPick={setPicked} names={PHONE_COMPANIES} />}
              </Field>
            )}
          </div>
        ),
        missing,
        confirm: kind === 'airtime' ? `Airtime for ${whose}` : `Electricity for ${whose}`,
        detail: network ? PHONE_COMPANIES[network] : 'EDSA',
        action: 'transfer',
        target: kind === 'airtime' ? `airtime:+232${digits}` : `electricity:${digits}`,
        min: desk?.min,
        max: desk?.max,
        quickAmounts: words.quick,
        chooseWallet: true,
        send: ({ amount, scaToken, key }) =>
          api.buyBill({
            kind,
            account: kind === 'airtime' ? account : digits,
            network: network ?? undefined,
            amount,
            scaToken,
            idempotencyKey: key,
          }),
        done: (amount) => ({ title: `${formatSLE(amount)} paid` }),
        onPaid: ({ bill }) => {
          setBills((all) => [bill, ...all.filter((one) => one.id !== bill.id)]);
          setShown(bill);
        },
        bottom: before || undefined,
      }}
    />
  );
};

interface BillPageProps {
  bill: Bill;
  snapshot: WorkspaceSnapshot;
  onChange: (bill: Bill, snapshot?: WorkspaceSnapshot) => void;
  onDone: () => void;
  onSnapshotUpdate: (snapshot: WorkspaceSnapshot, message?: string) => void;
}

/** What happened to one purchase. While somebody is buying it, the page keeps itself up to date. */
const BillPage: React.FC<BillPageProps> = ({ bill, snapshot, onChange, onDone, onSnapshotUpdate }) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [naming, setNaming] = useState(false);
  const amount = formatSLE(bill.amount);
  const waiting = bill.status === 'waiting';
  // The wallet around this page changes every few seconds; that must not start the wait again.
  const change = useRef(onChange);
  change.current = onChange;

  useEffect(() => {
    if (!waiting) return;
    let gone = false;
    const timer = window.setInterval(async () => {
      try {
        const { bill: latest } = await api.getBill(bill.id);
        if (gone || (latest.status === bill.status && latest.canCancel === bill.canCancel)) return;
        const next = latest.status === 'waiting' ? undefined : await api.me();
        if (!gone) change.current(latest, next);
      } catch {
        // Mobile data drops often: ask again in a moment.
      }
    }, 5000);
    return () => {
      gone = true;
      window.clearInterval(timer);
    };
  }, [waiting, bill.id, bill.status, bill.canCancel]);

  if (waiting) {
    return (
      <Result
        tone="waiting"
        title={bill.kind === 'airtime' ? 'We are buying your airtime' : 'We are buying your units'}
        detail={`${amount} for ${accountOf(bill)}. ${bill.kind === 'airtime' ? 'This page changes when it is sent.' : 'The code for your meter comes here.'} You can close it and look again later.`}
        extra={error && <Notice tone="bad">{error}</Notice>}
      >
        <MainButton onClick={onDone}>Done</MainButton>
        {bill.canCancel && (
          <TextButton
            busy={busy && 'One moment…'}
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                const { bill: cancelled, snapshot: next } = await api.cancelBill(bill.id);
                onChange(cancelled, next);
              } catch (err) {
                setError(err instanceof Error ? err.message : 'That did not work. Please try again.');
              } finally {
                setBusy(false);
              }
            }}
          >
            Cancel and take my money back
          </TextButton>
        )}
      </Result>
    );
  }

  if (bill.status === 'failed') {
    return (
      <Result tone="bad" title="We did not buy it" detail={`${bill.failureReason ?? ''} ${amount} is back in your wallet.`.trim()}>
        <MainButton onClick={onDone}>Done</MainButton>
      </Result>
    );
  }

  const known = snapshot.meters.some((meter) => meter.accountNumber === bill.account);
  return (
    <Result
      tone="good"
      title={bill.kind === 'airtime' ? `${amount} airtime sent` : 'Your code is ready'}
      detail={bill.kind === 'airtime' ? `It is on ${accountOf(bill)} now.` : `${amount} for ${accountOf(bill)}`}
      extra={bill.token && <BigCode label="Type this into your meter" code={bill.token} what="the code" />}
    >
      <MainButton onClick={onDone}>Done</MainButton>
      {bill.kind === 'electricity' && !known && <QuietButton onClick={() => setNaming(true)}>Remember this meter</QuietButton>}
      {naming && (
        <NameMeter
          onClose={() => setNaming(false)}
          onName={async (label) => {
            const { snapshot: next } = await api.addMeter({ provider: 'EDSA', accountNumber: bill.account, label });
            setNaming(false);
            onSnapshotUpdate(next, 'We will remember this meter');
          }}
        />
      )}
    </Result>
  );
};

const NameMeter: React.FC<{ onClose: () => void; onName: (label: string) => Promise<void> }> = ({ onClose, onName }) => {
  const [label, setLabel] = useState('Home');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Sheet title="Remember this meter" onClose={onClose}>
      <form
        className="space-y-5 text-left"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          try {
            await onName(label.trim());
          } catch (err) {
            setError(err instanceof Error ? err.message : 'That did not work. Please try again.');
            setBusy(false);
          }
        }}
      >
        <Field id="meter-name" label="What do you call it?" error={error}>
          <input id="meter-name" type="text" maxLength={40} value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Home, shop, Mama’s house" className={inputLook} />
        </Field>
        <MainButton type="submit" missing={label.trim().length < 2 && 'Give it a name first.'} busy={busy && 'Saving…'}>
          Save
        </MainButton>
      </form>
    </Sheet>
  );
};
