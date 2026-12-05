import React, { useEffect, useState } from 'react';
import { APP_LOCK_CONFIG } from '../config/appLockConfig';

interface PinPadProps {
  value: string;
  onChange: (next: string) => void;
  onComplete?: (pin: string) => void;
  length?: number;
  disabled?: boolean;
  error?: boolean;
  label?: string;
  showBiometricKey?: boolean;
  onBiometricPress?: () => void;
  biometricLoading?: boolean;
}

function triggerHapticTap(): void {
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    try {
      navigator.vibrate(APP_LOCK_CONFIG.hapticTapMs);
    } catch {
      // ignore on unsupported browsers
    }
  }
}

export const PinPad: React.FC<PinPadProps> = ({
  value,
  onChange,
  onComplete,
  length = APP_LOCK_CONFIG.pinLength,
  disabled = false,
  error = false,
  label = `Enter ${APP_LOCK_CONFIG.pinLength}-digit PIN`,
  showBiometricKey = false,
  onBiometricPress,
  biometricLoading = false,
}) => {
  const [shakeCount, setShakeCount] = useState(0);

  useEffect(() => {
    if (error) {
      setShakeCount((c) => c + 1);
    }
  }, [error]);

  const appendDigit = (digit: string) => {
    if (disabled || value.length >= length) return;
    triggerHapticTap();
    const next = value + digit;
    onChange(next);
    if (next.length === length) {
      onComplete?.(next);
    }
  };

  const handleBackspace = () => {
    if (disabled || value.length === 0) return;
    triggerHapticTap();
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
    <div className="space-y-5">
      <div className="text-center space-y-3">
        <div className="text-xs font-medium text-ink-muted">{label}</div>
        <div
          key={shakeCount}
          className={`flex items-center justify-center gap-3 ${
            error ? 'animate-pin-shake' : ''
          }`}
          role="group"
          aria-label={label}
        >
          {Array.from({ length }).map((_, idx) => {
            const filled = idx < value.length;
            const active = idx === value.length && !disabled;
            return (
              <div
                key={idx}
                className={`w-10 h-12 sm:w-11 sm:h-12 rounded-xl border flex items-center justify-center transition-colors duration-150 ${
                  error
                    ? 'border-danger bg-danger-soft/70'
                    : active
                      ? 'border-primary bg-primary-soft/50 ring-2 ring-primary/20'
                      : filled
                        ? 'border-primary/60 bg-surface-muted'
                        : 'border-border bg-surface'
                }`}
              >
                <span
                  className={`w-2.5 h-2.5 rounded-full transition-transform duration-150 ${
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

      <div className="grid grid-cols-3 gap-2.5 max-w-[308px] mx-auto">
        {keys.map((digit) => (
          <button
            key={digit}
            type="button"
            disabled={disabled}
            onClick={() => appendDigit(digit)}
            className="h-14 min-h-[54px] rounded-2xl border border-border bg-surface hover:bg-surface-muted active:scale-[0.96] font-display text-xl font-bold text-ink tabular-nums transition-all duration-150 cursor-pointer disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          >
            {digit}
          </button>
        ))}

        {showBiometricKey && onBiometricPress ? (
          <button
            type="button"
            disabled={disabled || biometricLoading}
            onClick={onBiometricPress}
            aria-label="Verify with fingerprint"
            className={`h-14 min-h-[54px] rounded-2xl border flex items-center justify-center transition-all duration-150 cursor-pointer disabled:opacity-50 active:scale-[0.96] ${
              biometricLoading
                ? 'border-primary bg-primary text-on-primary shadow-sm'
                : 'border-primary/30 bg-primary-soft/70 hover:bg-primary-soft text-primary'
            }`}
          >
            <span className="material-symbols-outlined text-[24px]">fingerprint</span>
          </button>
        ) : (
          <button
            type="button"
            disabled={disabled || value.length === 0}
            onClick={() => {
              triggerHapticTap();
              onChange('');
            }}
            className="h-14 min-h-[54px] rounded-2xl border border-border bg-surface hover:bg-surface-muted active:scale-[0.96] text-xs font-semibold text-ink-muted transition-all duration-150 cursor-pointer disabled:opacity-40"
          >
            Clear
          </button>
        )}

        <button
          type="button"
          disabled={disabled}
          onClick={() => appendDigit('0')}
          className="h-14 min-h-[54px] rounded-2xl border border-border bg-surface hover:bg-surface-muted active:scale-[0.96] font-display text-xl font-bold text-ink tabular-nums transition-all duration-150 cursor-pointer disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
        >
          0
        </button>

        <button
          type="button"
          disabled={disabled || value.length === 0}
          onClick={handleBackspace}
          aria-label="Delete last digit"
          className="h-14 min-h-[54px] rounded-2xl border border-border bg-surface hover:bg-surface-muted active:scale-[0.96] text-ink flex items-center justify-center transition-all duration-150 cursor-pointer disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
        >
          <span className="material-symbols-outlined text-[22px]">backspace</span>
        </button>
      </div>
    </div>
  );
};
