import React from 'react';
import type { ScreenProps } from '../../types';
import { FundraisersHome } from '../fundraisers/FundraisersHome';

/** Start a fundraiser, look after your own, and find others to give to. */
export const FundraisersScreen: React.FC<ScreenProps> = ({ snapshot, openWith, onBack, onSnapshotUpdate }) => (
  <div className="mx-auto w-full max-w-3xl px-4 pt-3 pb-10 sm:px-6 md:pt-8 lg:px-8">
    <FundraisersHome
      snapshot={snapshot}
      initialFundraiserId={openWith.fundraiserId ?? null}
      onSnapshotUpdate={onSnapshotUpdate}
      onBack={onBack}
      onSignIn={() => {}}
    />
  </div>
);
