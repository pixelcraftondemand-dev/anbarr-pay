import React from 'react';
import type { WorkspaceSnapshot } from '../../types';
import { FundraiserPage } from './FundraiserPage';
import { PublicPage } from './PublicPage';

/** anbarrpay.com/f/:id for anyone with the link, signed in or not. */
export const PublicFundraiser: React.FC<{
  fundraiserId: string;
  snapshot: WorkspaceSnapshot | null;
  onSnapshotUpdate?: (snapshot: WorkspaceSnapshot, toast?: string) => void;
}> = ({ fundraiserId, snapshot, onSnapshotUpdate }) => {
  // Signing in happens in the app, which then opens this fundraiser again.
  const signIn = `/?fundraiser=${encodeURIComponent(fundraiserId)}`;
  return (
    <PublicPage signInHref={snapshot ? undefined : signIn}>
      <FundraiserPage
        fundraiserId={fundraiserId}
        snapshot={snapshot}
        onSnapshotUpdate={onSnapshotUpdate}
        onSignIn={() => window.location.assign(signIn)}
      />
    </PublicPage>
  );
};
