import React, { useState } from 'react';
import { api, formatSLE } from '../../lib/api';
import { firstName } from '../../lib/safePay';
import type { DirectoryUser, ScreenProps } from '../../types';
import { FindPerson } from '../FindPerson';
import { PayFlow } from '../PayFlow';
import { Page } from '../ui';

/** Send money to another Anbarr Pay account: who, how much, PIN. */
export const SendScreen: React.FC<ScreenProps> = ({ snapshot, openWith, onOpen, onBack, onDone, onSnapshotUpdate }) => {
  const [person, setPerson] = useState<DirectoryUser | null>(null);

  if (!person) {
    return (
      <Page title="Send money" onBack={onBack}>
        <FindPerson
          snapshot={snapshot}
          label="Who are you paying?"
          start={openWith.to}
          onFound={setPerson}
          onPhone={snapshot.open.sendOut === false ? undefined : (phone) => onOpen('cash-out', { way: 'mobile', phone })}
          onRequest={(payCode) => onOpen('pay-request', { payCode })}
        />
      </Page>
    );
  }

  return (
    <PayFlow
      snapshot={snapshot}
      onSnapshotUpdate={onSnapshotUpdate}
      onOpen={onOpen}
      onBack={() => setPerson(null)}
      onDone={onDone}
      plan={{
        title: 'Send money',
        to: { name: person.name, detail: person.handle },
        confirm: `Send to ${person.name}`,
        action: 'transfer',
        target: person.handle,
        amount: openWith.amount,
        note: { label: 'What is it for? (optional)', placeholder: 'Rice, rent, lunch…', initial: openWith.note },
        send: ({ amount, note, scaToken, key }) =>
          api.sendTransfer({
            amount,
            recipient: person.handle,
            recipientName: person.name,
            note,
            scaToken,
            idempotencyKey: key,
          }),
        done: (amount) => ({ title: `${formatSLE(amount)} sent`, detail: `${firstName(person.name)} has it now.` }),
      }}
    />
  );
};
