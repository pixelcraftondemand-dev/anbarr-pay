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
      className={`w-[72px] h-[72px] rounded-full flex flex-col items-center justify-center select-none touch-manipulation transition-transform duration-[80ms] cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2B3FE0] dark:focus-visible:outline-[#5E7BFF] motion-reduce:transition-none motion-reduce:active:scale-100 ${
        pressed
          ? 'bg-[#E2E6EC] dark:bg-[#212A36] scale-95 motion-reduce:scale-100'
          : 'bg-[#F2F4F7] dark:bg-[#161C24] hover:bg-[#E8ECF2] dark:hover:bg-[#1D2530] active:scale-95 active:bg-[#E2E6EC] dark:active:bg-[#212A36]'
      }`}
    >
      <span className="text-[28px] font-medium leading-none tabular-nums text-[#0B0F14] dark:text-[#F8FAFC]">
        {digit}
      </span>
      {letters ? (
        <span className="mt-1 text-[10px] font-medium leading-none tracking-[0.08em] text-[#525E70] dark:text-[#94A3B8]">
          {letters}
        </span>
      ) : null}
    </button>
  );
};
