import React from 'react';
import { LockVisualStatus } from '../../hooks/useAppLock';

interface PinDotsProps {
  length: number;
  filledCount: number;
  status: LockVisualStatus;
  shakeTrigger: number;
  errorMessage: string | null;
  lockoutCountdown: string | null;
  liveAnnouncement: string;
}

export const PinDots: React.FC<PinDotsProps> = ({
  length,
  filledCount,
  status,
  shakeTrigger,
  errorMessage,
  lockoutCountdown,
  liveAnnouncement,
}) => {
  return (
    <div className="flex flex-col items-center">
      <div
        key={shakeTrigger}
        className={`flex items-center justify-center gap-4 ${
          status === 'error' ? 'animate-pin-shake' : ''
        }`}
        role="img"
        aria-label={`${filledCount} of ${length} PIN digits entered`}
      >
        {Array.from({ length }).map((_, index) => {
          const isFilled = index < filledCount || status === 'success' || status === 'error';
          let dotClasses =
            'border-[1.5px] border-[#CBD5E1] dark:border-[#334155] bg-transparent scale-100';

          if (status === 'error') {
            dotClasses =
              'border-[1.5px] border-[#DC2626] dark:border-[#EF4444] bg-[#DC2626] dark:bg-[#EF4444] scale-100';
          } else if (status === 'success') {
            dotClasses =
              'border-[1.5px] border-[#16A34A] dark:border-[#22C55E] bg-[#16A34A] dark:bg-[#22C55E] scale-105';
          } else if (isFilled) {
            dotClasses =
              'border-[1.5px] border-[#2B3FE0] dark:border-[#5E7BFF] bg-[#2B3FE0] dark:bg-[#5E7BFF] animate-dot-fill';
          }

          return (
            <span
              key={index}
              aria-hidden="true"
              className={`w-[14px] h-[14px] rounded-full transition-colors duration-100 ${dotClasses}`}
            />
          );
        })}
      </div>

      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {liveAnnouncement}
      </div>

      <div className="mt-3 min-h-[20px] px-4 text-center">
        {lockoutCountdown ? (
          <p
            role="alert"
            className="text-[13px] font-medium text-[#DC2626] dark:text-[#F87171] tabular-nums"
          >
            Try again in {lockoutCountdown}
          </p>
        ) : errorMessage ? (
          <p
            role="alert"
            className="text-[13px] font-medium text-[#DC2626] dark:text-[#F87171]"
          >
            {errorMessage}
          </p>
        ) : null}
      </div>
    </div>
  );
};
