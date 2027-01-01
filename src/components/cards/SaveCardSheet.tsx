import React, { useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import type { BankCard } from '../../types';
import { ErrorNote, mainButton, messageOf, quietButton } from '../moneyUi';

/** The parts of dLocal's Smart Fields script we use (https://docs.dlocal.com/docs/set-up-smart-fields). */
interface DlocalCardField {
  mount(el: HTMLElement): void;
  on(event: 'change', fn: (e: { error?: { message: string }; complete?: boolean }) => void): void;
  destroy?(): void;
}
interface DlocalInstance {
  fields(options: { locale: string; country: string }): { create(type: 'card', options: { style: object }): DlocalCardField };
  createToken(card: DlocalCardField, data: { name: string }): Promise<{ token?: string; error?: { message: string } }>;
}
declare global {
  interface Window {
    dlocal?: (key: string) => DlocalInstance;
  }
}

/** Only dLocal's own script addresses, whatever the server sends. */
const SCRIPTS = new Set(['https://js.dlocal.com', 'https://js-sandbox.dlocal.com']);

function loadScript(src: string): Promise<void> {
  if (!SCRIPTS.has(src)) return Promise.reject(new Error('The card field could not load.'));
  if (window.dlocal) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const el = document.createElement('script');
    el.src = src;
    el.async = true;
    el.onload = () => resolve();
    el.onerror = () => reject(new Error('The card field could not load. Check your connection and try again.'));
    document.head.appendChild(el);
  });
}

/**
 * Cards → Add a card. The card number, expiry and security code go into dLocal's own field, which
 * sits inside this page but belongs to dLocal. We only get a one-time token back, and dLocal keeps
 * the card. After this, adding money from the card needs only the amount and the PIN.
 */
export const SaveCardSheet: React.FC<{
  field: { key: string; script: string };
  onClose: () => void;
  onSaved: (card: BankCard, cards: BankCard[]) => void;
}> = ({ field, onClose, onSaved }) => {
  const mountRef = useRef<HTMLDivElement>(null);
  const instance = useRef<{ dlocal: DlocalInstance; card: DlocalCardField } | null>(null);
  const [ready, setReady] = useState(false);
  const [name, setName] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let gone = false;
    loadScript(field.script)
      .then(() => {
        if (gone || !mountRef.current || !window.dlocal) return;
        const dlocal = window.dlocal(field.key);
        const styles = getComputedStyle(document.documentElement);
        const card = dlocal.fields({ locale: 'en', country: 'SL' }).create('card', {
          style: { base: { fontSize: '16px', color: styles.getPropertyValue('--color-ink').trim() || '#1a1a1a' } },
        });
        card.mount(mountRef.current);
        card.on('change', (e) => setFieldError(e.error?.message ?? null));
        instance.current = { dlocal, card };
        setReady(true);
      })
      .catch((err) => !gone && setError(messageOf(err)));
    return () => {
      gone = true;
      instance.current?.card.destroy?.();
      instance.current = null;
    };
  }, [field.key, field.script]);

  const save = async () => {
    if (!instance.current || busy) return;
    if (name.trim().length < 2) {
      setError('Type the name on the card.');
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const result = await instance.current.dlocal.createToken(instance.current.card, { name: name.trim() });
      if (!result.token) throw new Error(result.error?.message || 'Check the card details and try again.');
      const { card, cards } = await api.saveBankCard({ token: result.token, holderName: name.trim() });
      onSaved(card, cards);
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center" role="dialog" aria-modal="true" aria-labelledby="save-card-title">
      <form
        className="w-full max-w-md bg-surface-card rounded-t-3xl sm:rounded-3xl px-5 pt-5 pb-8 shadow-2xl space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <div>
          <h2 id="save-card-title" className="font-display text-xl font-bold text-ink">Add a card</h2>
          <p className="text-sm text-ink-muted mt-1">Save your Visa or Mastercard once. After that, adding money from it takes your PIN and nothing else.</p>
        </div>

        <div>
          <label htmlFor="save-card-name" className="block text-sm font-medium text-ink-muted mb-2">Name on the card</label>
          <input
            id="save-card-name"
            type="text"
            autoComplete="cc-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="w-full h-12 px-4 rounded-2xl bg-surface-muted border border-transparent focus:border-primary focus:outline-none text-base text-ink"
          />
        </div>

        <div>
          <label htmlFor="save-card-field" className="block text-sm font-medium text-ink-muted mb-2">Card number, expiry and security code</label>
          <div id="save-card-field" ref={mountRef} className="min-h-12 px-4 py-3 rounded-2xl bg-surface-muted" aria-busy={!ready} />
          {fieldError && <p className="mt-2 text-sm text-danger">{fieldError}</p>}
          <p className="mt-2 text-xs text-ink-muted">
            Your card goes straight to dLocal, our card company. Anbarr Pay keeps only its last four digits and expiry date.{' '}
            <a href="https://dlocal.com/legal/privacy-notice" target="_blank" rel="noopener noreferrer" className="underline">dLocal privacy notice</a>
          </p>
        </div>

        {error && <ErrorNote>{error}</ErrorNote>}

        <button type="submit" disabled={!ready || busy} className={mainButton}>{busy ? 'Saving…' : 'Save card'}</button>
        <button type="button" onClick={onClose} className={`${quietButton} w-full`}>Cancel</button>
      </form>
    </div>
  );
};
