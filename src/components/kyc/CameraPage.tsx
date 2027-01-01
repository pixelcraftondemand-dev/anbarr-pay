import React from 'react';
import { useBackSteps } from '../../lib/backButton';
import { Icon } from '../ui';

interface CameraPageProps {
  title: string;
  /** "1/3", when there are several pictures to take. */
  count?: string;
  onClose: () => void;
  picture: React.ReactNode;
  children: React.ReactNode;
}

/** A whole page over everything else, with the camera on it and what to do below. */
export const CameraPage: React.FC<CameraPageProps> = ({ title, count, onClose, picture, children }) => {
  useBackSteps(1);
  return (
    <div role="dialog" aria-modal="true" aria-label={title} className="fixed inset-0 z-[60] pt-phone flex flex-col bg-black text-white">
      <div className="flex items-center gap-2 px-2 py-1.5">
        <button type="button" aria-label="Close camera" onClick={onClose} className="flex h-12 w-12 items-center justify-center rounded-full hover:bg-white/10 cursor-pointer">
          <Icon name="close" className="text-[26px]" />
        </button>
        <p className="flex-1 text-center text-[17px] font-semibold">{title}</p>
        <span className="w-12 text-center text-base tabular-nums text-white/80">{count}</span>
      </div>
      <div className="relative min-h-0 flex-1 overflow-hidden">{picture}</div>
      <div className="space-y-4 px-5 pt-4 pb-safe">{children}</div>
    </div>
  );
};

/** What to do, or what was wrong with the last picture. */
export const CameraWords: React.FC<{ problem?: string | null; children: React.ReactNode }> = ({ problem, children }) =>
  problem ? (
    <p role="alert" className="text-center text-[17px] font-semibold text-amber-300">
      {problem}
    </p>
  ) : (
    <p className="text-center text-[17px] text-white/90">{children}</p>
  );

const look = 'min-h-14 w-full rounded-full px-5 text-base font-semibold cursor-pointer disabled:opacity-50';

export const CameraButton: React.FC<React.ButtonHTMLAttributes<HTMLButtonElement> & { quiet?: boolean }> = ({ quiet, ...rest }) => (
  <button type="button" {...rest} className={`${look} ${quiet ? 'border border-white/50' : 'bg-white text-black'}`} />
);
