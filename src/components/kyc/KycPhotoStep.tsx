import React, { useState } from 'react';
import { api } from '../../lib/api';
import type { KycDocumentType, KycPhotoKind } from '../../types';
import { IdPhotoCapture } from './IdPhotoCapture';
import { SelfieCapture } from './SelfieCapture';

interface KycPhotoStepProps {
  documentType: KycDocumentType;
  documentLabel: string;
  staged: KycPhotoKind[];
  onStagedChange: (staged: KycPhotoKind[]) => void;
}

type Open = 'id_front' | 'id_back' | 'selfie' | null;

/** The three photo tiles of the ID check. Each opens its own full-screen camera. */
export const KycPhotoStep: React.FC<KycPhotoStepProps> = ({ documentType, documentLabel, staged, onStagedChange }) => {
  const [open, setOpen] = useState<Open>(null);
  const needsBack = documentType !== 'passport';
  const has = (kind: KycPhotoKind) => staged.includes(kind);
  const selfieDone = has('selfie') && has('selfie_left') && has('selfie_right');

  const tiles: Array<{ key: Exclude<Open, null>; label: string; hint: string; done: boolean }> = [
    { key: 'id_front', label: documentType === 'passport' ? 'Passport photo page' : 'Front of your ID', hint: 'All four corners, no glare', done: has('id_front') },
    ...(needsBack ? [{ key: 'id_back' as const, label: 'Back of your ID', hint: 'Turn the card over', done: has('id_back') }] : []),
    { key: 'selfie', label: 'Live selfie', hint: 'Look straight, then turn your head', done: selfieDone },
  ];

  return (
    <div className="space-y-2">
      <span className="block text-xs font-semibold text-ink">Photos</span>
      {tiles.map((t) => (
        <button
          key={t.key}
          type="button"
          onClick={() => setOpen(t.key)}
          className={`w-full min-h-[56px] px-3 py-2.5 rounded-xl border flex items-center gap-3 text-left cursor-pointer ${
            t.done ? 'border-success/40 bg-success-soft/40' : 'border-border bg-surface hover:bg-surface-muted'
          }`}
        >
          <span className={`material-symbols-outlined text-[22px] ${t.done ? 'text-success' : 'text-primary'}`}>
            {t.done ? 'check_circle' : t.key === 'selfie' ? 'face' : 'badge'}
          </span>
          <span className="flex-1 min-w-0">
            <span className="block text-sm font-semibold text-ink">{t.label}</span>
            <span className="block text-[11px] text-ink-muted">{t.done ? 'Done. Tap to take it again.' : t.hint}</span>
          </span>
          <span className="material-symbols-outlined text-[18px] text-ink-subtle">photo_camera</span>
        </button>
      ))}

      {(open === 'id_front' || open === 'id_back') && (
        <IdPhotoCapture
          side={open === 'id_front' ? 'front' : 'back'}
          documentLabel={documentLabel}
          onCancel={() => setOpen(null)}
          onUse={async (photo) => {
            const res = await api.uploadKycPhoto({ kind: open, image: photo.dataUrl });
            onStagedChange(res.staged);
            setOpen(null);
          }}
        />
      )}
      {open === 'selfie' && (
        <SelfieCapture
          onCancel={() => setOpen(null)}
          onDone={() => {
            onStagedChange(Array.from(new Set<KycPhotoKind>([...staged, 'selfie', 'selfie_left', 'selfie_right'])));
            setOpen(null);
          }}
        />
      )}
    </div>
  );
};
