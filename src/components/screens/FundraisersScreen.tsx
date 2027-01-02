import React from 'react';
import type { ScreenProps } from '../../types';
import { FundraisersHome } from '../fundraisers/FundraisersHome';

/** Start a fundraiser, look after your own, and find others to give to. */
export const FundraisersScreen: React.FC<ScreenProps> = ({ snapshot, openWith, onOpen, onBack, onSnapshotUpdate }) => (
  <FundraisersHome
    snapshot={snapshot}
    first={openWith.fundraiserId ?? null}
    takeOut={openWith.takeOut}
    onSnapshotUpdate={onSnapshotUpdate}
    onOpen={onOpen}
    onBack={onBack}
  />
);
