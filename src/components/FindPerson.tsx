import React, { useEffect, useState } from 'react';
import { accountNumberFrom, isMistypedAccountNumber } from '../lib/accountNumber';
import { api, NoConnectionError } from '../lib/api';
import { isCompleteNumber, localDigits, networkFromStart, NETWORK_NAMES } from '../lib/networks';
import type { DirectoryUser, WorkspaceSnapshot } from '../types';
import { QrScanner } from './QrScanner';
import { Face, Field, Icon, inputLook, List, MainButton, Row } from './ui';

/** What somebody typed: an Anbarr ID, a whole account number, a phone number, or not enough yet. */
function whatIsTyped(text: string): 'id' | 'number' | 'mistyped' | 'phone' | 'unfinished' {
  const typed = text.trim();
  if (/^[\d\s+()-]*$/.test(typed)) {
    if (accountNumberFrom(typed)) return 'number';
    if (isMistypedAccountNumber(typed)) return 'mistyped';
    return isCompleteNumber(typed) && networkFromStart(typed) ? 'phone' : 'unfinished';
  }
  return typed.replace(/^@/, '').length >= 3 ? 'id' : 'unfinished';
}

/** "76111222" → "076 111222", the way numbers are written here. */
export const showPhone = (phone: string): string => `0${localDigits(phone).slice(0, 2)} ${localDigits(phone).slice(2)}`;

interface FindPersonProps {
  snapshot: WorkspaceSnapshot;
  label: string;
  /** Filled in and looked up at once: from a QR code or a link. */
  start?: string;
  onFound: (person: DirectoryUser) => void;
  /** Given when a phone number can be used too. */
  onPhone?: (phone: string) => void;
  onRequest?: (payCode: string) => void;
}

type Looked = { for: string; person: DirectoryUser | null; problem?: string };

/** Finds one person by their exact Anbarr ID, account number or QR code. */
export const FindPerson: React.FC<FindPersonProps> = ({ snapshot, label, start, onFound, onPhone, onRequest }) => {
  const [text, setText] = useState(start ?? '');
  const [looked, setLooked] = useState<Looked | null>(null);
  const [scanning, setScanning] = useState(false);
  const [known, setKnown] = useState<DirectoryUser[]>(() => peopleIn(snapshot.transactions));
  const typed = text.trim();
  const kind = whatIsTyped(typed);
  const me = snapshot.user;

  const isMe = typed.toLowerCase().replace(/^@/, '') === me.handle.slice(1).toLowerCase() || accountNumberFrom(typed) === me.accountNumber;

  useEffect(() => {
    if ((kind !== 'id' && kind !== 'number') || isMe) return;
    let gone = false;
    const timer = window.setTimeout(async () => {
      try {
        const { users } = await api.searchDirectory(typed);
        if (!gone) setLooked({ for: typed, person: users[0] ?? null });
      } catch (err) {
        if (!gone) setLooked({ for: typed, person: null, problem: err instanceof Error ? err.message : 'Please try again.' });
        if (!gone && err instanceof NoConnectionError) window.setTimeout(() => !gone && setLooked(null), 4000);
      }
    }, typed === start ? 0 : 350);
    return () => {
      gone = true;
      window.clearTimeout(timer);
    };
  }, [typed, kind, isMe, start]);

  // Everyone they paid or were paid by, further back than the last few payments on the home screen.
  useEffect(() => {
    let gone = false;
    api
      .getTransactions({ limit: 50 })
      .then((page) => !gone && setKnown(peopleIn(page.transactions)))
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, []);

  const answer = looked?.for === typed ? looked : null;
  const person = answer?.person ?? null;

  return (
    <div className="space-y-6">
      <form
        className="space-y-5"
        onSubmit={(e) => {
          e.preventDefault();
          if (person) onFound(person);
          else if (kind === 'phone' && onPhone) onPhone(typed);
        }}
      >
        <Field
          id="find-person"
          label={label}
          hint={
            onPhone
              ? 'Type their Anbarr ID, account number or phone number'
              : kind === 'phone'
                ? 'A phone number does not work here. Ask for their Anbarr ID or account number.'
                : 'Type their Anbarr ID or account number'
          }
          error={
            isMe
              ? 'That is your own account.'
              : kind === 'mistyped'
                ? 'One digit is wrong in that account number. Check it again.'
                : answer?.problem
                  ? answer.problem
                  : answer && !person
                    ? kind === 'number'
                      ? 'No account has that number. Check it again.'
                      : 'Nobody has that Anbarr ID. Check the spelling.'
                    : null
          }
        >
          <div className="relative">
            <input
              id="find-person"
              type="text"
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="@name or 482 190 3776"
              className={`${inputLook} pr-16`}
            />
            <button
              type="button"
              aria-label="Scan a QR code"
              onClick={() => setScanning(true)}
              className="absolute top-1 right-1 flex h-12 w-12 items-center justify-center rounded-xl text-primary hover:bg-primary-soft cursor-pointer"
            >
              <Icon name="qr_code_scanner" className="text-[28px]" />
            </button>
          </div>
        </Field>

        {person && (
          <>
            <div role="status" className="flex items-center gap-4 rounded-3xl border border-primary bg-primary-soft px-4 py-3.5">
              <Face name={person.name} />
              <div className="min-w-0">
                <div className="truncate text-lg font-semibold text-ink">{person.name}</div>
                <div className="truncate text-[15px] text-ink-muted">{person.handle}</div>
              </div>
            </div>
            <MainButton type="submit">Continue</MainButton>
          </>
        )}
        {kind === 'phone' && onPhone && (
          <>
            <div role="status" className="rounded-3xl border border-primary bg-primary-soft px-4 py-3.5">
              <div className="text-lg font-semibold text-ink">{showPhone(typed)}</div>
              <div className="text-[15px] text-ink-muted">The money goes to their {NETWORK_NAMES[networkFromStart(typed)!]}. Fee 1%.</div>
            </div>
            <MainButton type="submit">Continue</MainButton>
          </>
        )}
      </form>

      {!person && kind !== 'phone' && known.length > 0 && (
        <List title="Recent">
          {known.map((one) => (
            <Row key={one.handle} lead={<Face name={one.name} />} title={one.name} detail={one.handle} onClick={() => onFound(one)} />
          ))}
        </List>
      )}

      {scanning && (
        <QrScanner
          onClose={() => setScanning(false)}
          onFound={(link) => {
            setScanning(false);
            if ('to' in link) setText(link.to);
            else onRequest?.(link.payCode);
          }}
        />
      )}
    </div>
  );
};

/** The last six people in these payments, newest first, each once. */
function peopleIn(transactions: WorkspaceSnapshot['transactions']): DirectoryUser[] {
  const people = new Map<string, DirectoryUser>();
  for (const tx of transactions) {
    const handle = tx.counterpartyHandle;
    if (!handle?.startsWith('@') || people.has(handle)) continue;
    if (tx.type !== 'transfer_out' && tx.type !== 'transfer_in' && tx.type !== 'escrow_hold') continue;
    people.set(handle, { id: handle, name: tx.counterpartyName, handle, role: 'buyer' });
    if (people.size === 6) break;
  }
  return [...people.values()];
}
