import React, { useEffect } from 'react';

interface PinPadProps {
  value: string;
  onChange: (next: string) => void;
  onComplete?: (pin: string) => void;
  disabled?: boolean;
  error?: boolean;
  label?: string;
  showBiometricKey?: boolean;
  onBiometricPress?: () => void;
  biometricLoading?: boolean;
}

export const PinPad: React.FC<PinPadProps> = ({
  value,
  onChange,
  onComplete,
  disabled = false,
  error = false,
  label = 'Enter 6-digit PIN',
  showBiometricKey = false,
  onBiometricPress,
  biometricLoading = false,
}) => {
  const appendDigit = (digit: string) => {
    if (disabled || value.length >= 6) return;
    const next = value + digit;
    onChange(next);
    if (next.length === 6) {
      onComplete?.(next);
    }
  };

  const handleBackspace = () => {
    if (disabled || value.length === 0) return;
    onChange(value.slice(0, -1));
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (disabled) return;
      const activeTag = document.activeElement?.tagName;
      if (activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT') {
        return;
      }
      if (/^\d$/.test(e.key)) {
        e.preventDefault();
        appendDigit(e.key);
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        handleBackspace();
      } else if (e.key === 'Escape') {
        onChange('');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];

  return (
    <div className="space-y-4">
      <div className="text-center">
        <div className="text-xs font-semibold text-ink-muted mb-3">{label}</div>
        <div
          className="flex items-center justify-center gap-2.5 sm:gap-3"
          role="group"
          aria-label={label}
        >
          {Array.from({ length: 6 }).map((_, idx) => {
            const filled = idx < value.length;
            const active = idx === value.length && !disabled;
            return (
              <div
                key={idx}
                className={`w-10 h-12 sm:w-11 sm:h-12 rounded-xl border flex items-center justify-center transition-colors ${
                  error
                    ? 'border-danger bg-danger-soft/60'
                    : active
                      ? 'border-primary bg-primary-soft/50 ring-2 ring-primary/20'
                      : filled
                        ? 'border-primary/50 bg-surface-muted'
                        : 'border-border bg-surface'
                }`}
              >
                <span
                  className={`w-3 h-3 rounded-full transition-transform duration-150 ${
                    filled
                      ? error
                        ? 'bg-danger scale-100'
                        : 'bg-primary scale-100'
                      : 'bg-transparent scale-0'
                  }`}
                />
              </div>
            );
          })}
        </div>
      </div>

      <div className="grid grid-cols-3 gap-2.5 max-w-[300px] mx-auto pt-1">
        {keys.map((digit) => (
          <button
            key={digit}
            type="button"
            disabled={disabled}
            onClick={() => appendDigit(digit)}
            className="h-13 min-h-[52px] rounded-2xl border border-border bg-surface-card hover:bg-surface-muted active:scale-[0.97] font-display text-lg font-bold text-ink tabular-nums transition-all cursor-pointer disabled:opacity-50"
          >
            {digit}
          </button>
        ))}

        {showBiometricKey && onBiometricPress ? (
          <button
            type="button"
            disabled={disabled || biometricLoading}
            onClick={onBiometricPress}
            aria-label="Unlock with fingerprint"
            className="h-13 min-h-[52px] rounded-2xl border border-primary/30 bg-primary-soft/70 hover:bg-primary-soft active:scale-[0.97] text-primary flex items-center justify-center transition-all cursor-pointer disabled:opacity-50"
          >
            <span className="material-symbols-outlined text-[24px]">
              {biometricLoading ? 'progress_activity' : 'fingerprint'}
            </span>
          </button>
        ) : (
          <button
            type="button"
            disabled={disabled || value.length === 0}
            onClick={() => onChange('')}
            className="h-13 min-h-[52px] rounded-2xl border border-border bg-surface-card hover:bg-surface-muted active:scale-[0.97] text-xs font-semibold text-ink-muted transition-all cursor-pointer disabled:opacity-40"
          >
            Clear
          </button>
        )}

        <button
          type="button"
          disabled={disabled}
          onClick={() => appendDigit('0')}
          className="h-13 min-h-[52px] rounded-2xl border border-border bg-surface-card hover:bg-surface-muted active:scale-[0.97] font-display text-lg font-bold text-ink tabular-nums transition-all cursor-pointer disabled:opacity-50"
        >
          0
        </button>

        <button
          type="button"
          disabled={disabled || value.length === 0}
          onClick={handleBackspace}
          aria-label="Delete last digit"
          className="h-13 min-h-[52px] rounded-2xl border border-border bg-surface-card hover:bg-surface-muted active:scale-[0.97] text-ink flex items-center justify-center transition-all cursor-pointer disabled:opacity-40"
        >
          <span className="material-symbols-outlined text-[22px]">backspace</span>
        </button>
      </div>
    </div>
  );
};
