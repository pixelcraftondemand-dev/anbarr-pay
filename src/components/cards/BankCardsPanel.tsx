import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { cardTitle } from '../../lib/bankCards';
import type { BankCard, BankCardsInfo, WorkspaceSnapshot } from '../../types';
import { AddMoneyFlow } from '../modals/AddMoneyFlow';
import { ErrorNote, mainButton, messageOf, quietButton } from '../moneyUi';
import { SaveCardSheet } from './SaveCardSheet';

/** Cards → the Visa or Mastercard someone already has, used to add money to spend. */
export const BankCardsPanel: React.FC<{ snapshot: WorkspaceSnapshot; onSnapshotUpdate: (snapshot: WorkspaceSnapshot, toast?: string) => void }> = ({ snapshot, onSnapshotUpdate }) => {
  const [info, setInfo] = useState<BankCardsInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [using, setUsing] = useState<'new-card' | BankCard | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const load = useCallback(() => api.bankCards().then((i) => { setInfo(i); setError(null); }).catch((err) => setError(messageOf(err))), []);
  useEffect(() => {
    void load();
  }, [load]);

  const remove = async (card: BankCard) => {
    try {
      const { cards } = await api.removeBankCard(card.id);
      setInfo((i) => i && { ...i, cards });
      setRemoving(null);
    } catch (err) {
      setError(messageOf(err));
    }
  };

  return (
    <section aria-labelledby="bank-cards" className="bg-surface-card border border-border rounded-3xl p-5 space-y-4">
      <div>
        <h2 id="bank-cards" className="font-display text-lg font-bold text-ink">Your bank cards</h2>
        <p className="text-sm text-ink-muted">
          {info?.canSave
            ? 'Save a Visa or Mastercard you already have, then add money from it with your PIN.'
            : 'Add money from a Visa or Mastercard you already have, then spend it anywhere Anbarr Pay is taken.'}
        </p>
      </div>
      {error && <ErrorNote>{error}</ErrorNote>}
      {note && <p role="status" className="text-sm font-semibold text-success">{note}</p>}
      {info && info.cards.length > 0 && (
        <ul className="divide-y divide-border border-y border-border">
          {info.cards.map((c) => (
            <li key={c.id} className="py-3.5 space-y-3">
              <div className="flex items-center gap-3">
                <span className="w-11 h-8 shrink-0 rounded-md bg-primary text-on-primary flex items-center justify-center">
                  <span className="material-symbols-outlined text-[20px]" aria-hidden="true">credit_card</span>
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block font-semibold text-ink tabular-nums">{cardTitle(c)}</span>
                  {c.saved && <span className="block text-xs text-ink-muted tabular-nums">Saved{c.expires ? `, expires ${c.expires}` : ''}</span>}
                </span>
                <button type="button" aria-label={`Remove ${cardTitle(c)}`} onClick={() => setRemoving(c.id)} className="w-11 h-11 shrink-0 rounded-full flex items-center justify-center text-ink-muted hover:bg-surface-muted cursor-pointer">
                  <span className="material-symbols-outlined text-[20px]" aria-hidden="true">delete</span>
                </button>
              </div>
              {removing === c.id ? (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm text-ink mr-auto">Remove this card?</span>
                  <button type="button" onClick={() => void remove(c)} className="min-h-[44px] px-4 rounded-full bg-danger text-white text-sm font-semibold cursor-pointer">Remove</button>
                  <button type="button" onClick={() => setRemoving(null)} className={quietButton}>Keep it</button>
                </div>
              ) : (
                info.available && <button type="button" onClick={() => setUsing(c)} className={`${quietButton} w-full`}>Add money from this card</button>
              )}
            </li>
          ))}
        </ul>
      )}
      {info && (info.available ? (
        <button type="button" onClick={() => (info.canSave && info.cardField ? setAdding(true) : setUsing('new-card'))} className={mainButton}>{info.cards.length ? 'Add another card' : 'Add a card'}</button>
      ) : (
        <p className="text-sm font-semibold text-ink-muted">Card payments are not switched on for your account yet. Use mobile money for now.</p>
      ))}
      {!info && !error && <div className="h-[52px] rounded-full bg-surface-muted animate-pulse" />}
      {adding && info?.cardField && (
        <SaveCardSheet
          field={info.cardField}
          onClose={() => setAdding(false)}
          onSaved={(card, cards) => {
            setInfo((i) => i && { ...i, cards });
            setAdding(false);
            setNote(`${cardTitle(card)} is saved. Add money from it whenever you like.`);
          }}
        />
      )}
      {using && (
        <AddMoneyFlow
          user={snapshot.user}
          availableBalance={snapshot.user.balance}
          initialCard={using}
          onClose={() => {
            setUsing(null);
            void load();
          }}
          onUpdated={onSnapshotUpdate}
        />
      )}
    </section>
  );
};
