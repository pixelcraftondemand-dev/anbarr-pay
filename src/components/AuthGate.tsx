import React from 'react';
import { WorkspaceSnapshot } from '../types';
import { FintechAuthFlow } from './FintechAuthFlow';

interface AuthGateProps {
  onSuccess: (snapshot: WorkspaceSnapshot) => void;
  title?: string;
  subtitle?: string;
}

export const AuthGate: React.FC<AuthGateProps> = ({
  onSuccess,
  title = 'Access your Anbarr Pay wallet',
  subtitle = 'Open a personal or business wallet to hold SLE, send instant transfers, issue virtual cards, and pay bills.',
}) => {
  return (
    <div className="max-w-lg mx-auto bg-surface-card border border-border rounded-3xl p-6 sm:p-8 shadow-xs space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold text-ink tracking-tight">{title}</h1>
        <p className="text-sm text-ink-muted mt-1.5 leading-relaxed">{subtitle}</p>
      </div>

      <FintechAuthFlow compact showGoogleButton={false} onSuccess={onSuccess} />
    </div>
  );
};
