import React, { useEffect, useRef, useState } from 'react';
import { APP_LOCK_CONFIG } from '../../config/appLockConfig';
import { BiometricButton } from './BiometricButton';
import { KeypadKey } from './KeypadKey';

interface KeypadProps {
  disabled?: boolean;
  /** Smaller keys, for the sheets that open over a screen. */
  compact?: boolean;
  canBackspace: boolean;
  biometricAvailable: boolean;
  biometricPrompting?: boolean;
  onDigit: (digit: string) => void;
  onBackspace: () => void;
  onClearAll: () => void;
  onBiometric: () => void;
}

const DIALER_ROWS: Array<Array<{ digit: string; letters?: string }>> = [
  [
    { digit: '1' },
    { digit: '2', letters: 'ABC' },
    { digit: '3', letters: 'DEF' },
  ],
  [
    { digit: '4', letters: 'GHI' },
    { digit: '5', letters: 'JKL' },
    { digit: '6', letters: 'MNO' },
  ],
  [
    { digit: '7', letters: 'PQRS' },
    { digit: '8', letters: 'TUV' },
    { digit: '9', letters: 'WXYZ' },
  ],
];

export const Keypad: React.FC<KeypadProps> = ({
  disabled = false,
  compact = false,
  canBackspace,
  biometricAvailable,
  biometricPrompting = false,
  onDigit,
  onBackspace,
  onClearAll,
  onBiometric,
}) => {
  const longPressTimerRef = useRef<number | null>(null);
  const longPressTriggeredRef = useRef(false);
  const [backspacePressed, setBackspacePressed] = useState(false);

  const clearLongPressTimer = () => {
    if (longPressTimerRef.current) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  useEffect(() => () => clearLongPressTimer(), []);

  const handleBackspacePointerDown = () => {
    if (disabled || !canBackspace) return;
    setBackspacePressed(true);
    longPressTriggeredRef.current = false;
    clearLongPressTimer();
    longPressTimerRef.current = window.setTimeout(() => {
      longPressTriggeredRef.current = true;
      onClearAll();
    }, 450);
  };

  const handleBackspacePointerEnd = () => {
    clearLongPressTimer();
    window.setTimeout(() => {
      setBackspacePressed(false);
    }, APP_LOCK_CONFIG.keyPressFeedbackMs);
  };

  const handleBackspaceClick = () => {
    if (disabled || !canBackspace) return;
    if (longPressTriggeredRef.current) {
      longPressTriggeredRef.current = false;
      return;
    }
    onBackspace();
  };

  return (
    <div
      // The keys shrink with the height of the phone, so the whole keypad always fits.
      className={`phone-room grid grid-cols-3 w-fit justify-items-center mx-auto select-none touch-manipulation ${
        compact
          ? 'gap-x-7 gap-y-[clamp(8px,calc(var(--room)*0.0165),12px)] [--key:clamp(48px,calc(var(--room)*0.086),62px)]'
          : 'gap-x-6 gap-y-[clamp(8px,calc(var(--room)*0.022),18px)] [--key:clamp(54px,calc(var(--room)*0.104),72px)]'
      }`}
      role="group"
      aria-label="PIN keypad"
    >
      {DIALER_ROWS.flat().map((item) => (
        <KeypadKey
          key={item.digit}
          digit={item.digit}
          letters={item.letters}
          disabled={disabled}
          onPress={onDigit}
        />
      ))}

      <BiometricButton
        available={biometricAvailable}
        active={biometricPrompting}
        disabled={disabled}
        onPress={onBiometric}
      />

      <KeypadKey digit="0" disabled={disabled} onPress={onDigit} />

      <button
        type="button"
        disabled={disabled || !canBackspace}
        aria-label="Backspace"
        onPointerDown={handleBackspacePointerDown}
        onPointerUp={handleBackspacePointerEnd}
        onPointerLeave={handleBackspacePointerEnd}
        onPointerCancel={handleBackspacePointerEnd}
        onClick={handleBackspaceClick}
        className={`w-(--key) h-(--key) rounded-full bg-transparent flex items-center justify-center select-none touch-manipulation transition-transform duration-[80ms] cursor-pointer text-ink disabled:opacity-30 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary motion-reduce:transition-none motion-reduce:active:scale-100 ${
          backspacePressed ? 'scale-95 motion-reduce:scale-100' : 'active:scale-95'
        }`}
      >
        <svg
          width="26"
          height="26"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M10 5a2 2 0 0 0-1.344.519l-6.328 5.74a1 1 0 0 0 0 1.481l6.328 5.741A2 2 0 0 0 10 19h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2z" />
          <path d="m12 9 6 6" />
          <path d="m18 9-6 6" />
        </svg>
      </button>
    </div>
  );
};
