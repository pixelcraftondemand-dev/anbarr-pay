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
            'border-[1.5px] border-border-strong bg-transparent scale-100';

          if (status === 'error') {
            dotClasses =
              'border-[1.5px] border-danger bg-danger scale-100';
          } else if (status === 'success') {
            dotClasses =
              'border-[1.5px] border-success bg-success scale-105';
          } else if (isFilled) {
            dotClasses =
              'border-[1.5px] border-primary bg-primary animate-dot-fill';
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
            className="text-[15px] font-semibold text-danger tabular-nums"
          >
            Try again in {lockoutCountdown}
          </p>
        ) : errorMessage ? (
          <p
            role="alert"
            className="text-[15px] font-semibold text-danger"
          >
            {errorMessage}
          </p>
        ) : null}
      </div>
    </div>
  );
};
