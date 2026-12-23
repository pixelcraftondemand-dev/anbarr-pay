import React from 'react';
import { localDigits, networkFromStart, NETWORK_NAMES, type MobileNetwork } from '../lib/networks';

interface NetworkFromNumberProps {
  id?: string;
  phone: string;
  /** Networks this screen can pay. */
  networks: MobileNetwork[];
  /** The customer's own choice, used only when the number does not give the network away. */
  picked: MobileNetwork | null;
  onPick: (network: MobileNetwork) => void;
  /** Their mobile-money names, unless the screen is about the phone company itself. */
  names?: Record<MobileNetwork, string>;
}

/** Names the network under a phone field, and asks only when the first digits are not known. */
export const NetworkFromNumber: React.FC<NetworkFromNumberProps> = ({ id, phone, networks, picked, onPick, names = NETWORK_NAMES }) => {
  const found = networkFromStart(phone);
  if (found) {
    const payable = networks.includes(found);
    return (
      <p
        id={id}
        aria-live="polite"
        className={`mt-2 flex items-center gap-1.5 text-sm font-semibold ${payable ? 'text-primary' : 'text-danger'}`}
      >
        <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
          {payable ? 'check_circle' : 'error'}
        </span>
        {payable ? names[found] : `${names[found]} numbers are not supported here yet.`}
      </p>
    );
  }
  if (localDigits(phone).length < 2) {
    return (
      <p id={id} aria-live="polite" className="mt-2 text-sm text-ink-muted">
        {networks.map((n) => names[n]).join(', ').replace(/, ([^,]*)$/, ' or $1')}
      </p>
    );
  }
  return (
    <div id={id} className="mt-2" role="group" aria-label="Choose the network">
      <p aria-live="polite" className="text-sm text-ink-muted">Which network is this number on?</p>
      <div className="mt-1.5 flex flex-wrap gap-2">
        {networks.map((n) => (
          <button
            key={n}
            type="button"
            aria-pressed={picked === n}
            onClick={() => onPick(n)}
            className={`min-h-11 px-4 rounded-full border text-sm font-semibold cursor-pointer ${
              picked === n ? 'border-primary bg-primary-soft text-primary' : 'border-border-strong bg-surface-card text-ink'
            }`}
          >
            {names[n]}
          </button>
        ))}
      </div>
    </div>
  );
};
