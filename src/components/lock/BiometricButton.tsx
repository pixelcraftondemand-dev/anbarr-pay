import React, { useEffect, useRef, useState } from 'react';
import { APP_LOCK_CONFIG } from '../../config/appLockConfig';

interface BiometricButtonProps {
  available: boolean;
  active?: boolean;
  disabled?: boolean;
  onPress: () => void;
}

export const BiometricButton: React.FC<BiometricButtonProps> = ({
  available,
  active = false,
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

  if (!available) {
    return <div className="w-[72px] h-[72px]" aria-hidden="true" />;
  }

  const handleClick = () => {
    if (disabled) return;
    setPressed(true);
    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      setPressed(false);
    }, APP_LOCK_CONFIG.keyPressFeedbackMs);
    onPress();
  };

  return (
    <button
      type="button"
      disabled={disabled}
      aria-label="Use fingerprint"
      onClick={handleClick}
      className={`w-[72px] h-[72px] rounded-full bg-transparent flex items-center justify-center select-none touch-manipulation transition-transform duration-[80ms] cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2B3FE0] dark:focus-visible:outline-[#5E7BFF] motion-reduce:transition-none motion-reduce:active:scale-100 ${
        pressed ? 'scale-95 motion-reduce:scale-100' : 'active:scale-95'
      } ${
        active
          ? 'text-[#2B3FE0] dark:text-[#5E7BFF]'
          : 'text-[#0B0F14] dark:text-[#F8FAFC] hover:text-[#2B3FE0] dark:hover:text-[#5E7BFF]'
      }`}
    >
      <svg
        width="28"
        height="28"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M12 10a2 2 0 0 0-2 2c0 1.02-.1 2.51-.26 4" />
        <path d="M14 13.12c0 2.38 0 6.38-1 8.88" />
        <path d="M17.29 21.02c.12-.6.43-2.3.5-3.02" />
        <path d="M2 12a10 10 0 0 1 18-6" />
        <path d="M2 16h.01" />
        <path d="M21.8 16c.2-2 .131-5.354 0-6" />
        <path d="M5 19.5C5.5 18 6 15 6 12a6 6 0 0 1 .34-2" />
        <path d="M8.65 22c.21-.66.45-1.32.57-2" />
        <path d="M9 6.8a6 6 0 0 1 9 5.2v2" />
      </svg>
    </button>
  );
};
