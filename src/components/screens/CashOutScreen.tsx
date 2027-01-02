import React, { useEffect, useRef, useState } from 'react';
import { api, formatSLE, type Bank } from '../../lib/api';
import { cashOutFee } from '../../lib/fees';
import { isCompleteNumber, networkFromStart, NETWORK_NAMES, type MobileNetwork } from '../../lib/networks';
import type { FundraiserCampaign, ScreenProps } from '../../types';
import { showPhone } from '../FindPerson';
import { NetworkFromNumber } from '../NetworkFromNumber';
import { PayFlow } from '../PayFlow';
import { Choices, Empty, Field, inputLook, List, MainButton, Notice, Page, QuietButton, Row, Waiting } from '../ui';

const PAYABLE: MobileNetwork[] = ['orange', 'africell'];

/** Where the money goes, once it has been checked. */
interface Payee {
  channel: 'orange' | 'africell' | 'bank';
  destination: string;
  bankId?: string;
  /** Whose number or account it is, when their network says. */
  name: string | null;
  shown: string;
  where: string;
}

/** Take money out of the wallet: to mobile money, to a bank account, or in cash at an agent. */
export const CashOutScreen: React.FC<ScreenProps> = ({ snapshot, openWith, onOpen, onBack, onDone, onSnapshotUpdate }) => {
  /** Monime does not let us send money out yet: only cash at an agent and Anbarr Pay itself are left. */
  const closed = snapshot.open.sendOut === false;
  const [step, setStep] = useState<'start' | 'phone' | 'bank'>(
    closed ? 'start' : openWith.way === 'bank' ? 'bank' : openWith.way === 'mobile' ? 'phone' : 'start',
  );
  const [payee, setPayee] = useState<Payee | null>(null);
  const [checking, setChecking] = useState(!closed && Boolean(openWith.phone));
  const [error, setError] = useState<string | null>(null);
  const mine = snapshot.user.phone;
  const myNetwork = isCompleteNumber(mine) ? networkFromStart(mine) : null;

  const check = async (found: Omit<Payee, 'name'>) => {
    setChecking(true);
    setError(null);
    try {
      const { name } = await api.getPayeeName({ channel: found.channel, account: found.destination, bankId: found.bankId });
      setPayee({ ...found, name });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That did not work. Please try again.');
    } finally {
      setChecking(false);
    }
  };
  const toPhone = (phone: string, picked?: MobileNetwork | null) => {
    const network = (networkFromStart(phone) ?? picked) as 'orange' | 'africell';
    return check({ channel: network, destination: phone.trim(), shown: showPhone(phone), where: NETWORK_NAMES[network] });
  };

  /** What people gave to their own fundraisers waits there until they take it out. */
  const [raised, setRaised] = useState<FundraiserCampaign[]>([]);
  useEffect(() => {
    if (step !== 'start') return;
    api.listFundraisers().then(
      ({ myCampaigns }) => setRaised(myCampaigns.filter((one) => one.status !== 'taken_down' && (one.availableBalance ?? 0) > 0)),
      () => {},
    );
    // Only when it opens.
  }, []);

  const begun = useRef(false);
  useEffect(() => {
    if (begun.current || !openWith.phone || closed) return;
    begun.current = true;
    void toPhone(openWith.phone);
    // Only when it opens.
  }, []);

  if (payee) {
    const who = payee.name ?? payee.shown;
    return (
      <PayFlow
        snapshot={snapshot}
        onSnapshotUpdate={onSnapshotUpdate}
        onOpen={onOpen}
        onBack={() => (openWith.phone ? onBack() : setPayee(null))}
        onDone={onDone}
        plan={{
          title: 'Cash out',
          to: {
            name: who,
            detail: payee.name ? `${payee.where} · ${payee.shown}` : payee.where,
            icon: payee.channel === 'bank' ? 'account_balance' : 'smartphone',
          },
          top: payee.name ? undefined : (
            <Notice tone="careful">We could not see whose {payee.channel === 'bank' ? 'account' : 'number'} this is. Make sure it is right.</Notice>
          ),
          confirm: `Send to ${who}`,
          detail: `${payee.where} ${payee.shown}`,
          action: 'withdraw',
          target: payee.channel === 'bank' ? `bank:${payee.bankId}:${payee.destination}`.toLowerCase() : payee.destination.toLowerCase(),
          feeFor: cashOutFee,
          amount: openWith.amount,
          send: ({ amount, scaToken, key }) =>
            api.withdraw({
              amount,
              channel: payee.channel,
              destination: payee.destination,
              bankId: payee.bankId,
              payeeName: payee.name ?? undefined,
              scaToken,
              idempotencyKey: key,
            }),
          onItsWay: (amount) => ({
            title: 'On its way',
            detail: `${formatSLE(amount)} is going to ${who}. This page changes when it is there. You can also close it.`,
          }),
          done: (amount) => ({ title: `${formatSLE(amount)} sent`, detail: `It is in ${payee.where} now, ${payee.shown}.` }),
        }}
      />
    );
  }

  if (checking) {
    return (
      <Page title="Cash out" onBack={() => setChecking(false)}>
        <div className="pt-10">
          <Waiting>Checking the {step === 'bank' ? 'account' : 'number'}…</Waiting>
        </div>
      </Page>
    );
  }

  if (step === 'phone') {
    return (
      <PhonePage
        first={openWith.phone}
        error={error}
        onBack={() => (openWith.way ? onBack() : setStep('start'))}
        onFound={(phone, picked) => void toPhone(phone, picked)}
        mine={myNetwork && PAYABLE.includes(myNetwork) ? mine : null}
      />
    );
  }

  if (step === 'bank') {
    return (
      <BankPage
        error={error}
        onBack={() => (openWith.way ? onBack() : setStep('start'))}
        onFound={(bank, account) =>
          void check({ channel: 'bank', destination: account, bankId: bank.id, shown: account.replace(/(\d{4})(?=\d)/g, '$1 '), where: bank.name })
        }
      />
    );
  }

  return (
    <Page title="Cash out" hint="Where should the money go?" onBack={onBack}>
      <div className="space-y-5">
        {error && <Notice tone="bad">{error}</Notice>}
        {closed ? (
          <>
            <Notice>We cannot send to phones and banks yet. Your money is safe in your wallet.</Notice>
            <List>
              <Row icon="storefront" title="Cash at an agent" detail="No fee" onClick={() => onOpen('agents')} />
              <Row icon="north_east" title="Somebody on Anbarr Pay" detail="No fee" onClick={() => onOpen('send')} />
              <Row icon="smartphone" title="Orange Money or Afrimoney" later="Soon" />
              <Row icon="account_balance" title="A bank account" later="Soon" />
            </List>
          </>
        ) : (
          <>
            <List>
              {myNetwork && PAYABLE.includes(myNetwork) && (
                <Row icon="smartphone" title="My phone" detail={`${NETWORK_NAMES[myNetwork]}, ${showPhone(mine)}`} onClick={() => void toPhone(mine)} />
              )}
              <Row
                icon="contact_phone"
                title={myNetwork ? 'Another phone' : 'A phone'}
                detail="Orange Money or Afrimoney"
                onClick={() => setStep('phone')}
              />
              <Row icon="account_balance" title="A bank account" onClick={() => setStep('bank')} />
              <Row icon="storefront" title="Cash at an agent" detail="No fee" onClick={() => onOpen('agents')} />
            </List>
            <p className="text-base text-ink-muted">Phones and banks cost 1%. You see the fee before you agree.</p>
          </>
        )}
        {raised.length > 0 && (
          <List title="From your fundraisers">
            {raised.map((one) => (
              <Row
                key={one.id}
                icon="volunteer_activism"
                title={one.title}
                detail={`${formatSLE(one.availableBalance ?? 0)} to take out`}
                onClick={() => onOpen('fundraisers', { fundraiserId: one.id, takeOut: true })}
              />
            ))}
          </List>
        )}
      </div>
    </Page>
  );
};

const PhonePage: React.FC<{
  first?: string;
  mine: string | null;
  error: string | null;
  onBack: () => void;
  onFound: (phone: string, picked: MobileNetwork | null) => void;
}> = ({ first, mine, error, onBack, onFound }) => {
  const [phone, setPhone] = useState(first ?? '');
  const [picked, setPicked] = useState<MobileNetwork | null>(null);
  const network = networkFromStart(phone) ?? picked;
  const missing = !isCompleteNumber(phone)
    ? 'Type the whole phone number.'
    : !network
      ? 'Choose the network.'
      : !PAYABLE.includes(network) && 'Use an Orange Money or Afrimoney number.';
  return (
    <Page title="Send to mobile money" onBack={onBack} inner>
      <form
        className="space-y-6"
        onSubmit={(e) => {
          e.preventDefault();
          onFound(phone, picked);
        }}
      >
        <Field id="cash-phone" label="Phone number">
          <input
            id="cash-phone"
            type="tel"
            inputMode="tel"
            autoComplete="off"
            autoFocus
            value={phone}
            onChange={(e) => {
              setPhone(e.target.value);
              setPicked(null);
            }}
            placeholder="076 123456"
            className={`${inputLook} tabular-nums`}
          />
          <NetworkFromNumber phone={phone} networks={PAYABLE} picked={picked} onPick={setPicked} />
        </Field>
        {error && <Notice tone="bad">{error}</Notice>}
        <MainButton type="submit" missing={missing}>
          Continue
        </MainButton>
        {mine && !phone && (
          <QuietButton onClick={() => onFound(mine, null)}>Use my number, {showPhone(mine)}</QuietButton>
        )}
      </form>
    </Page>
  );
};

const BankPage: React.FC<{ error: string | null; onBack: () => void; onFound: (bank: Bank, account: string) => void }> = ({
  error,
  onBack,
  onFound,
}) => {
  const [banks, setBanks] = useState<Bank[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [bankId, setBankId] = useState<string | null>(null);
  const [account, setAccount] = useState('');
  const [tries, setTries] = useState(0);
  const digits = account.replace(/[\s-]/g, '');
  const bank = banks?.find((b) => b.id === bankId);

  useEffect(() => {
    let gone = false;
    setProblem(null);
    api
      .getBanks()
      .then((found) => !gone && setBanks(found.banks))
      .catch((err: Error) => !gone && setProblem(err.message));
    return () => {
      gone = true;
    };
  }, [tries]);

  return (
    <Page title="Send to a bank" onBack={onBack} inner>
      {problem ? (
        <div className="space-y-4">
          <Notice tone="bad">{problem}</Notice>
          <QuietButton onClick={() => setTries((n) => n + 1)}>Try again</QuietButton>
        </div>
      ) : !banks ? (
        <div className="pt-10">
          <Waiting>One moment…</Waiting>
        </div>
      ) : banks.length === 0 ? (
        <Empty>We cannot send to banks right now. Your money is safe in your wallet.</Empty>
      ) : (
        <form
          className="space-y-6"
          onSubmit={(e) => {
            e.preventDefault();
            if (bank) onFound(bank, digits);
          }}
        >
          <Choices label="Which bank?" options={banks.map((b) => ({ value: b.id, title: b.name }))} value={bankId} onChange={setBankId} />
          {bank && (
            <Field id="bank-account" label={`Account number at ${bank.name}`} error={/\D/.test(digits) ? 'An account number has digits only.' : null}>
              <input
                id="bank-account"
                type="text"
                inputMode="numeric"
                autoComplete="off"
                autoFocus
                maxLength={34}
                value={account}
                onChange={(e) => setAccount(e.target.value)}
                className={`${inputLook} tabular-nums`}
              />
            </Field>
          )}
          {error && <Notice tone="bad">{error}</Notice>}
          <MainButton type="submit" missing={!bank ? 'Choose the bank.' : !/^\d{6,24}$/.test(digits) && 'Type the whole account number.'}>
            Continue
          </MainButton>
        </form>
      )}
    </Page>
  );
};
