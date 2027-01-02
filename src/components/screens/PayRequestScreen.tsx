import React, { useEffect, useState } from 'react';
import { api, formatSLE } from '../../lib/api';
import { firstName } from '../../lib/safePay';
import type { PaymentRequest, ScreenProps } from '../../types';
import { PayFlow } from '../PayFlow';
import { Field, inputLook, MainButton, Notice, Page, QuietButton } from '../ui';

/** Pay somebody's request, from their link, their QR code or the code they read out. */
export const PayRequestScreen: React.FC<ScreenProps> = ({ snapshot, openWith, onOpen, onBack, onDone, onSnapshotUpdate }) => {
  const [code, setCode] = useState(openWith.payCode ?? '');
  const [request, setRequest] = useState<PaymentRequest | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(Boolean(openWith.payCode));

  const find = async (typed: string) => {
    const clean = typed.trim().toUpperCase().replace(/^PAY\s*-?\s*/, 'PAY-');
    setBusy(true);
    setError(null);
    try {
      const { paymentRequest } = await api.getPaymentRequest(clean.startsWith('PAY-') ? clean : `PAY-${clean}`);
      setRequest(paymentRequest);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'We could not find that code. Check it again.');
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (openWith.payCode) void find(openWith.payCode);
  }, [openWith.payCode]);

  if (!request) {
    return (
      <Page title="Pay with a code" onBack={onBack}>
        <form
          className="space-y-6"
          onSubmit={(e) => {
            e.preventDefault();
            void find(code);
          }}
        >
          <Field id="pay-code" label="The code they gave you" error={error}>
            <input
              id="pay-code"
              type="text"
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              value={code}
              onChange={(e) => {
                setCode(e.target.value);
                setError(null);
              }}
              placeholder="PAY-4F2A9C"
              className={`${inputLook} uppercase`}
            />
          </Field>
          <MainButton type="submit" busy={busy && 'Looking…'} missing={code.trim().length < 4 && 'Type the code first.'}>
            Continue
          </MainButton>
        </form>
      </Page>
    );
  }

  const mine = request.creatorId === snapshot.user.id;
  if (request.status !== 'open' || mine) {
    return (
      <Page title={mine ? 'This is your own request' : 'Already paid'} onBack={onBack}>
        <div className="space-y-6">
          <Notice>
            {mine
              ? 'Send the link or the code to the person who owes you. They pay it from their own account.'
              : `Somebody has already paid ${request.creatorName} for “${request.title}”. Nothing was taken from you.`}
          </Notice>
          <QuietButton onClick={onDone}>Go to my wallet</QuietButton>
        </div>
      </Page>
    );
  }

  return (
    <PayFlow
      snapshot={snapshot}
      onSnapshotUpdate={onSnapshotUpdate}
      onOpen={onOpen}
      onBack={() => (openWith.payCode ? onBack() : setRequest(null))}
      onDone={onDone}
      plan={{
        title: request.title,
        to: { name: request.creatorName, detail: request.creatorHandle },
        confirm: `Pay ${request.creatorName}`,
        action: 'transfer',
        target: `request:${request.code.toLowerCase()}`,
        amount: request.amount,
        fixed: true,
        send: ({ scaToken, key }) => api.payPaymentRequest(request.code, { scaToken, idempotencyKey: key }),
        done: (amount) => ({ title: `${formatSLE(amount)} paid`, detail: `${firstName(request.creatorName)} has it now.` }),
      }}
    />
  );
};
