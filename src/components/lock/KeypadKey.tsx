import React, { useEffect, useRef, useState } from 'react';
import { APP_LOCK_CONFIG } from '../../config/appLockConfig';

interface KeypadKeyProps {
  digit: string;
  letters?: string;
  disabled?: boolean;
  onPress: (digit: string) => void;
}

export const KeypadKey: React.FC<KeypadKeyProps> = ({
  digit,
  letters,
  disabled = false,
  onPress,
}) => {
  const [pressed, setPressed] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
    };
  }, []);

  const handleClick = () => {
    if (disabled) return;
    setPressed(true);
    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      setPressed(false);
    }, APP_LOCK_CONFIG.keyPressFeedbackMs);
    onPress(digit);
  };

  return (
    <button
      type="button"
      disabled={disabled}
      aria-label={digit}
      onClick={handleClick}
      className={`w-(--key) h-(--key) rounded-full flex flex-col items-center justify-center select-none touch-manipulation transition-transform duration-[80ms] cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary motion-reduce:transition-none motion-reduce:active:scale-100 ${
        pressed
          ? 'bg-primary-soft scale-95 motion-reduce:scale-100'
          : 'bg-surface-muted hover:bg-primary-soft active:scale-95 active:bg-primary-soft'
      }`}
    >
      <span className="text-[26px] font-display font-medium leading-none tabular-nums text-ink">
        {digit}
      </span>
      {letters ? (
        <span className="mt-1 text-[10px] font-medium leading-none tracking-[0.08em] text-ink-muted">
          {letters}
        </span>
      ) : null}
    </button>
  );
};
