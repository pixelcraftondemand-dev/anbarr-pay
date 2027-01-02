import React, { useEffect, useRef, useState } from 'react';
import { APP_LOCK_CONFIG } from '../config/appLockConfig';
import { Keypad } from './lock/Keypad';
import { PinDots } from './lock/PinDots';

interface PinPadProps {
  value: string;
  onChange: (next: string) => void;
  onComplete?: (pin: string) => void;
  length?: number;
  disabled?: boolean;
  /** Shown in red under the dots. The dots shake when it appears. */
  error?: string | null;
  label?: React.ReactNode;
  onFingerprint?: () => void;
  fingerprintOpen?: boolean;
}

function buzz(): void {
  try {
    navigator.vibrate?.(APP_LOCK_CONFIG.hapticTapMs);
  } catch {
    // Not every phone can.
  }
}

/** The PIN dots and number keys used wherever the wallet asks for the PIN. */
export const PinPad: React.FC<PinPadProps> = ({
  value,
  onChange,
  onComplete,
  length = APP_LOCK_CONFIG.pinLength,
  disabled = false,
  error = null,
  label = 'Enter your PIN',
  onFingerprint,
  fingerprintOpen = false,
}) => {
  const [shakes, setShakes] = useState(0);
  const [shaking, setShaking] = useState(false);
  // A quick second tap can come before the screen redraws, so the latest digits are kept here.
  const typed = useRef(value);
  typed.current = value;

  useEffect(() => {
    if (!error) return;
    setShakes((n) => n + 1);
    setShaking(true);
    const timer = window.setTimeout(() => setShaking(false), APP_LOCK_CONFIG.wrongPinShakeMs);
    return () => window.clearTimeout(timer);
  }, [error]);

  const change = (next: string) => {
    buzz();
    typed.current = next;
    onChange(next);
  };

  const addDigit = (digit: string) => {
    if (disabled || typed.current.length >= length) return;
    change(typed.current + digit);
    if (typed.current.length === length) onComplete?.(typed.current);
  };

  const removeDigit = () => {
    if (!disabled && typed.current) change(typed.current.slice(0, -1));
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const field = document.activeElement?.tagName;
      if (disabled || field === 'INPUT' || field === 'TEXTAREA' || field === 'SELECT') return;
      if (/^\d$/.test(e.key)) {
        e.preventDefault();
        addDigit(e.key);
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        removeDigit();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  return (
    <div className="space-y-4 short:space-y-2">
      <p className="text-center text-base text-balance text-ink-muted">{label}</p>
      <PinDots
        length={length}
        filledCount={value.length}
        status={shaking ? 'error' : 'idle'}
        shakeTrigger={shakes}
        errorMessage={error}
        lockoutCountdown={null}
        liveAnnouncement={value ? `${value.length} of ${length} digits entered` : ''}
      />
      <Keypad
        compact
        disabled={disabled}
        canBackspace={value.length > 0}
        biometricAvailable={Boolean(onFingerprint)}
        biometricPrompting={fingerprintOpen}
        onDigit={addDigit}
        onBackspace={removeDigit}
        onClearAll={() => change('')}
        onBiometric={() => onFingerprint?.()}
      />
    </div>
  );
};
