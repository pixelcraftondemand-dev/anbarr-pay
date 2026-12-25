import React, { useEffect, useState } from 'react';
import { showAccountNumber } from '../../lib/accountNumber';
import { api, formatSLE } from '../../lib/api';
import { copyText } from '../../lib/copyText';
import { isNativeApp, shareSheet } from '../../lib/nativeApp';
import { payMeLink, requestLink } from '../../lib/payLink';
import { savePaySign } from '../../lib/paySign';
import type { OpenScreen, PaymentRequest, WorkspaceSnapshot } from '../../types';
import { QrCode } from '../QrCode';
import { amountFrom, AmountInput, CopyButton, Field, Icon, inputLook, List, MainButton, Notice, Page, QuietButton, Result, Row } from '../ui';

interface ReceiveScreenProps {
  snapshot: WorkspaceSnapshot;
  onOpen: OpenScreen;
  onBack: () => void;
  onDone: () => void;
  onSnapshotUpdate: (snapshot: WorkspaceSnapshot, message?: string) => void;
}

const Detail: React.FC<{ label: string; shown: string; text: string }> = ({ label, shown, text }) => (
  <li className="flex min-h-18 items-center gap-3 py-2 pr-2 pl-4">
    <span className="min-w-0 flex-1">
      <span className="block text-[15px] text-ink-muted">{label}</span>
      <span className="block text-lg leading-tight font-semibold break-all text-ink tabular-nums">{shown}</span>
    </span>
    <CopyButton text={text} what={label} />
  </li>
);

/** Shares a link the phone's own way, or copies it where the phone cannot share. */
const ShareButton: React.FC<{ title: string; text: string; url: string }> = ({ title, text, url }) => {
  const [copied, setCopied] = useState(false);
  return (
    <QuietButton
      onClick={async () => {
        const share = shareSheet();
        if (share) return share({ title, text, url }).catch(() => {});
        if (await copyText(`${text} ${url}`)) {
          setCopied(true);
          window.setTimeout(() => setCopied(false), 2500);
        }
      }}
    >
      <Icon name={copied ? 'check' : 'share'} className="text-[22px]" />
      {copied ? 'Copied. Paste it in a message' : 'Send to someone'}
    </QuietButton>
  );
};

/** Everything somebody needs to pay this person: the QR code, the Anbarr ID and the account number. */
export const ReceiveScreen: React.FC<ReceiveScreenProps> = ({ snapshot, onOpen, onBack, onDone, onSnapshotUpdate }) => {
  const { user } = snapshot;
  const [step, setStep] = useState<'mine' | 'ask'>('mine');
  const [request, setRequest] = useState<PaymentRequest | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const open = snapshot.paymentRequests.filter((one) => one.status === 'open');
  // The open wallet refreshes itself, so a request that gets paid shows here without a tap.
  const latest = request && (snapshot.paymentRequests.find((one) => one.code === request.code) ?? request);

  if (latest?.status === 'paid') {
    return (
      <Result tone="good" title={`${formatSLE(latest.amount)} received`} detail={`${latest.paidByHandle ?? 'Somebody'} paid for “${latest.title}”.`}>
        <MainButton onClick={onDone}>Done</MainButton>
      </Result>
    );
  }

  if (latest) {
    return (
      <Page title={formatSLE(latest.amount)} hint={latest.title} onBack={() => setRequest(null)}>
        <div className="space-y-5">
          <div className="rounded-3xl border border-border bg-white p-4 text-center">
            <QrCode text={requestLink(latest.code)} label={`QR code to pay ${formatSLE(latest.amount)}`} className="mx-auto w-full max-w-[280px]" />
            <p className="pb-1 text-base text-[#4d6366]">Let them scan this with their phone camera</p>
          </div>
          <List>
            <Detail label="Or give them this code" shown={latest.code} text={latest.code} />
          </List>
          <ShareButton
            title="Pay me with Anbarr Pay"
            text={`${user.name} is asking for ${formatSLE(latest.amount)} for ${latest.title}. Pay here:`}
            url={requestLink(latest.code)}
          />
          <p className="text-center text-base text-ink-muted" role="status">
            This page changes by itself when they pay.
          </p>
        </div>
      </Page>
    );
  }

  if (step === 'ask') {
    return (
      <AskForAmount
        onBack={() => setStep('mine')}
        onMade={(made, next) => {
          onSnapshotUpdate(next);
          setRequest(made);
          setStep('mine');
        }}
      />
    );
  }

  return (
    <Page title="Receive money" onBack={onBack}>
      <div className="space-y-5">
        <div className="rounded-3xl border border-border bg-white p-4 text-center">
          <QrCode text={payMeLink(user)} label={`QR code to pay ${user.name}`} className="mx-auto w-full max-w-[280px]" />
          <p className="font-display text-xl font-bold text-[#10282a]">{user.name}</p>
          <p className="pt-1 pb-1 text-base text-[#4d6366]">Anyone can scan this to pay you</p>
        </div>

        <List>
          <Detail label="Anbarr ID" shown={user.handle} text={user.handle} />
          {user.accountNumber && <Detail label="Account number" shown={showAccountNumber(user.accountNumber)} text={user.accountNumber} />}
        </List>

        <ShareButton
          title="Pay me with Anbarr Pay"
          text={`Pay ${user.name} with Anbarr Pay. Anbarr ID ${user.handle}${user.accountNumber ? `, account number ${showAccountNumber(user.accountNumber)}` : ''}.`}
          url={payMeLink(user)}
        />

        <List>
          <Row icon="request_quote" title="Ask for an exact amount" detail="They only have to press pay" onClick={() => setStep('ask')} />
          {!isNativeApp() && (
            <Row
              icon="print"
              title="Make a sign for your shop or stall"
              detail="A picture with your code, ready to print"
              onClick={() => {
                setProblem(null);
                savePaySign(user).catch((err: Error) => setProblem(err.message));
              }}
            />
          )}
        </List>
        {problem && <Notice tone="bad">{problem}</Notice>}

        {open.length > 0 && (
          <List title="Not paid yet">
            {open.map((one) => (
              <Row
                key={one.code}
                icon="schedule"
                title={one.title}
                detail={one.code}
                end={<span className="shrink-0 font-display text-[17px] font-semibold text-ink tabular-nums">{formatSLE(one.amount)}</span>}
                onClick={() => setRequest(one)}
              />
            ))}
          </List>
        )}
      </div>
    </Page>
  );
};

const AskForAmount: React.FC<{ onBack: () => void; onMade: (request: PaymentRequest, snapshot: WorkspaceSnapshot) => void }> = ({
  onBack,
  onMade,
}) => {
  const [text, setText] = useState('');
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [asked, setAsked] = useState(false);
  const amount = amountFrom(text);

  useEffect(() => setAsked(false), [title]);

  return (
    <Page title="Ask for money" onBack={onBack}>
      <form
        className="space-y-6"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!amount) return;
          if (title.trim().length < 2) return setAsked(true);
          setBusy(true);
          setError(null);
          try {
            const made = await api.createPaymentRequest({ title: title.trim(), amount });
            onMade(made.paymentRequest, made.snapshot);
          } catch (err) {
            setError(err instanceof Error ? err.message : 'That did not work. Please try again.');
            setBusy(false);
          }
        }}
      >
        <Field id="ask-amount" label="How much?">
          <AmountInput id="ask-amount" value={text} onChange={setText} autoFocus />
        </Field>
        <Field id="ask-title" label="What is it for?" error={asked ? 'Say what it is for, so they know.' : null}>
          <input
            id="ask-title"
            type="text"
            maxLength={80}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="2 bags of rice"
            className={inputLook}
          />
        </Field>
        {error && <Notice tone="bad">{error}</Notice>}
        <MainButton type="submit" missing={!amount && 'Type how much.'} busy={busy && 'One moment…'}>
          Make the QR code
        </MainButton>
      </form>
    </Page>
  );
};
