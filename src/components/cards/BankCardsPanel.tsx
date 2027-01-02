import React, { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { cardTitle } from '../../lib/bankCards';
import type { BankCard, BankCardsInfo, ScreenProps } from '../../types';
import { messageOf } from '../moneyUi';
import { List, MainButton, Notice, QuietButton, Row, Sheet } from '../ui';

const AddMoneyFlow = lazy(() => import('../modals/AddMoneyFlow').then((m) => ({ default: m.AddMoneyFlow })));

/** Cards → the Visa or Mastercard somebody already has, to add money from. */
export const BankCardsPanel: React.FC<ScreenProps> = ({ snapshot, onSnapshotUpdate }) => {
  const canPay = snapshot.open.fromCard;
  const [info, setInfo] = useState<BankCardsInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<BankCard | null>(null);
  const [adding, setAdding] = useState<'new' | BankCard | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api.bankCards().then(setInfo, (err) => setError(messageOf(err)));
  }, []);
  useEffect(load, [load]);

  const remove = async (card: BankCard) => {
    setBusy(true);
    setError(null);
    try {
      const { cards } = await api.removeBankCard(card.id);
      setInfo((now) => now && { ...now, cards });
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setChosen(null);
      setBusy(false);
    }
  };

  const cards = info?.cards ?? [];
  if (!canPay && cards.length === 0) return null;
  return (
    <>
      <List title="Your bank cards">
        {cards.map((card) => (
          <Row key={card.id} icon="credit_card" title={cardTitle(card)} onClick={() => setChosen(card)} />
        ))}
        {canPay && (
          <Row
            icon="add_card"
            title={cards.length ? 'Use another card' : 'Add money from a bank card'}
            detail="Visa or Mastercard"
            onClick={() => setAdding('new')}
          />
        )}
      </List>
      {error && <Notice tone="bad">{error}</Notice>}

      {chosen && (
        <Sheet title={cardTitle(chosen)} onClose={() => setChosen(null)}>
          <div className="space-y-3">
            {canPay && (
              <MainButton
                onClick={() => {
                  setAdding(chosen);
                  setChosen(null);
                }}
              >
                Add money from it
              </MainButton>
            )}
            <QuietButton busy={busy && 'One moment…'} onClick={() => void remove(chosen)}>
              Remove it from here
            </QuietButton>
          </div>
        </Sheet>
      )}
      {adding && (
        <Suspense fallback={null}>
          <AddMoneyFlow
            snapshot={snapshot}
            card={adding}
            onClose={() => {
              setAdding(null);
              load();
            }}
            onUpdated={onSnapshotUpdate}
          />
        </Suspense>
      )}
    </>
  );
};
