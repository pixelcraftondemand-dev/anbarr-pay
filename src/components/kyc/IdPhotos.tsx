import React, { useState } from 'react';
import { useBackSteps } from '../../lib/backButton';
import { api } from '../../lib/api';
import type { KycPhotoKind } from '../../types';
import { List, MainButton, Notice, Page, Row, Switch } from '../ui';
import { IdPhotoCapture } from './IdPhotoCapture';
import { SelfieCapture } from './SelfieCapture';

interface IdPhotosProps {
  /** A passport has only one page to photograph. */
  passport: boolean;
  /** The photos we have already. */
  have: KycPhotoKind[];
  onHave: (photos: KycPhotoKind[]) => void;
  busy: boolean;
  error: string | null;
  onSend: () => void;
  onBack: () => void;
}

const FACE: KycPhotoKind[] = ['selfie', 'selfie_left', 'selfie_right'];

/** The last page of showing an ID: photos of it, and of the face it belongs to. */
export const IdPhotos: React.FC<IdPhotosProps> = ({ passport, have, onHave, busy, error, onSend, onBack }) => {
  useBackSteps(1);
  const [open, setOpen] = useState<'id_front' | 'id_back' | 'face' | null>(null);
  const [agreed, setAgreed] = useState(false);

  const photos = [
    { id: 'id_front', title: passport ? 'The page with your photo' : 'Front of your ID', hint: 'All four corners, nothing shiny', done: have.includes('id_front') },
    ...(passport ? [] : [{ id: 'id_back', title: 'Back of your ID', hint: 'Turn it over', done: have.includes('id_back') } as const]),
    { id: 'face', title: 'Your face', hint: 'Look straight, then turn your head', done: FACE.every((one) => have.includes(one)) },
  ] as const;
  const left = photos.find((one) => !one.done);

  return (
    <>
      <Page title="Take the photos" hint="So we can see that it is your ID." onBack={onBack} inner>
        <div className="space-y-6">
          <List>
            {photos.map(({ id, title, hint, done }) => (
              <Row
                key={id}
                icon={done ? 'check_circle' : id === 'face' ? 'face' : 'badge'}
                title={title}
                detail={done ? 'Done. Press to take it again.' : hint}
                onClick={() => setOpen(id)}
              />
            ))}
          </List>
          <List>
            <Row
              title="You may look at my photos"
              detail="Only to check my ID. Only the people who check IDs see them. If my ID is not accepted, they are deleted 30 days later."
              end={<Switch on={agreed} label="You may look at my photos" onChange={() => setAgreed(!agreed)} />}
            />
          </List>
          {error && <Notice tone="bad">{error}</Notice>}
          <MainButton
            busy={busy && 'Sending…'}
            missing={left ? `Take this photo first: ${left.title.toLowerCase()}.` : !agreed && 'Switch on that we may look at your photos.'}
            onClick={onSend}
          >
            Send my ID
          </MainButton>
        </div>
      </Page>
      {(open === 'id_front' || open === 'id_back') && (
        <IdPhotoCapture
          title={photos.find((one) => one.id === open)?.title ?? 'Your ID'}
          onCancel={() => setOpen(null)}
          onUse={async (photo) => {
            onHave((await api.uploadKycPhoto({ kind: open, image: photo.dataUrl })).staged);
            setOpen(null);
          }}
        />
      )}
      {open === 'face' && (
        <SelfieCapture
          onCancel={() => setOpen(null)}
          onDone={() => {
            onHave([...have.filter((one) => !FACE.includes(one)), ...FACE]);
            setOpen(null);
          }}
        />
      )}
    </>
  );
};
