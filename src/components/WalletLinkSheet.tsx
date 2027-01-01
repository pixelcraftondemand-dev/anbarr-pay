import React, { useState } from 'react';
import { api } from '../lib/api';
import type { WalletLinkRequest } from '../types';
import { PinPad } from './PinPad';
import { QuietButton, Sheet } from './ui';

interface WalletLinkSheetProps {
  /** A shop waiting for an answer, kept fresh by useLiveWallet. */
  link: WalletLinkRequest;
  /** Answered, or closed without an answer. */
  onClose: () => void;
  onDone: (message: string) => void;
}

/**
 * A shop (ABU Marketplace, for a seller) wants to pay what somebody earns there into this wallet.
 * They agree with their PIN or say no. Agreeing pays nothing, and the shop can never take money.
 */
export const WalletLinkSheet: React.FC<WalletLinkSheetProps> = ({ link, onClose, onDone }) => {
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState<'yes' | 'no' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const answer = async (what: 'yes' | 'no', work: () => Promise<unknown>, said?: string) => {
    setBusy(what);
    setError(null);
    try {
      await work();
      if (said) onDone(said);
      onClose();
    } catch (err) {
      setPin('');
      setError(err instanceof Error ? err.message : 'That did not work. Please try again.');
      setBusy(null);
    }
  };

  return (
    <Sheet title={`${link.merchantName} wants to pay you here`} onClose={onClose}>
      <p className="text-base text-ink-muted">
        What you earn there comes into this wallet. It can never take money out. Did you not ask for this? Press No.
      </p>
      <div className="mt-5">
        <PinPad
          value={pin}
          onChange={(next) => {
            setPin(next);
            setError(null);
          }}
          onComplete={(typed) => void answer('yes', () => api.approveWalletLink(link.id, typed), `${link.merchantName} can now pay you here`)}
          disabled={busy !== null}
          error={error}
          label={busy === 'yes' ? 'One moment…' : 'Enter your PIN to say yes'}
        />
      </div>
      <QuietButton className="mt-4" disabled={busy !== null} busy={busy === 'no' && 'One moment…'} onClick={() => void answer('no', () => api.declineWalletLink(link.id))}>
        No
      </QuietButton>
    </Sheet>
  );
};
