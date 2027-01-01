import React, { useEffect, useState } from 'react';
import { type GetFile, quietButton } from './kit';

/** The photos somebody sent with their ID, and what an ID checking company found, if one is connected. */

export interface Evidence {
  photos?: Array<{ id: string; kind: string; takenAt: number }>;
  selfieSteps?: string[];
  provider?: {
    name: string;
    status: string;
    verdict: string | null;
    summary: {
      idDocument: string | null;
      liveness: string | null;
      faceMatch: string | null;
      faceMatchScore: number | null;
      idNumberMatches: boolean | null;
      nameMatches: boolean | null;
      birthDateMatches: boolean | null;
      notes: string[];
    } | null;
  } | null;
}

/** In the order they are looked at. */
const PHOTOS: Record<string, string> = {
  id_front: 'Front of the ID',
  id_back: 'Back of the ID',
  selfie: 'Face, looking straight',
  selfie_left: 'Face, asked to turn left',
  selfie_right: 'Face, asked to turn right',
};
const ORDER = Object.keys(PHOTOS);

const STEPS: Record<string, string> = { center: 'look straight', left: 'turn left', right: 'turn right' };

const matches = (v: boolean | null) => (v === null ? 'Not checked' : v ? 'Matches' : 'Does not match');

/** Fetched only when somebody opens the photos, and let go of when they close them. */
const Photo: React.FC<{ getFile: GetFile; path: string; label: string }> = ({ getFile, path, label }) => {
  const [url, setUrl] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let gone = false;
    let made = '';
    getFile(path).then(
      ({ file }) => {
        if (gone) return;
        made = URL.createObjectURL(file);
        setUrl(made);
      },
      () => !gone && setFailed(true),
    );
    return () => {
      gone = true;
      if (made) URL.revokeObjectURL(made);
    };
  }, [getFile, path]);
  return (
    <figure className="space-y-1">
      <div className="flex aspect-[4/3] items-center justify-center overflow-hidden rounded-xl border border-border bg-surface-muted">
        {url ? (
          <a href={url} target="_blank" rel="noreferrer" className="block h-full w-full">
            <img src={url} alt={label} className="h-full w-full object-contain" />
          </a>
        ) : (
          <span className="text-sm text-ink-muted">{failed ? 'Could not load' : 'One moment…'}</span>
        )}
      </div>
      <figcaption className="text-sm text-ink-muted">{label}</figcaption>
    </figure>
  );
};

export const IdEvidence: React.FC<{ userId: string; evidence: Evidence; getFile: GetFile }> = ({ userId, evidence, getFile }) => {
  const [open, setOpen] = useState(false);
  const { provider, selfieSteps = [] } = evidence;
  const photos = [...(evidence.photos ?? [])].sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
  const found = provider?.summary;

  if (!photos.length && !provider) return <p className="text-sm text-ink-muted">They sent no photos. Judge it from the details above.</p>;
  return (
    <div className="space-y-3">
      {provider && (
        <div className="rounded-xl border border-border px-4 py-3 text-sm">
          <p className="font-semibold text-ink">
            {provider.name}: {provider.status}
            {provider.verdict === 'review' && ', needs your decision'}
          </p>
          {found && (
            <dl className="mt-2 grid grid-cols-1 gap-x-6 gap-y-1 sm:grid-cols-2">
              {(
                [
                  ['ID document', found.idDocument ?? 'Not checked'],
                  ['A living person', found.liveness ?? 'Not checked'],
                  ['Same face', found.faceMatch ? `${found.faceMatch}${found.faceMatchScore === null ? '' : ` (${found.faceMatchScore})`}` : 'Not checked'],
                  ['ID number', matches(found.idNumberMatches)],
                  ['Name', matches(found.nameMatches)],
                  ['Date of birth', matches(found.birthDateMatches)],
                ] as Array<[string, string]>
              ).map(([label, value]) => (
                <div key={label} className="flex justify-between gap-3 sm:block">
                  <dt className="text-ink-muted">{label}</dt>
                  <dd className="font-medium text-ink sm:mt-0.5">{value}</dd>
                </div>
              ))}
            </dl>
          )}
          {found && found.notes.length > 0 && (
            <ul className="mt-2 list-disc space-y-0.5 pl-5 text-ink-muted">
              {found.notes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          )}
        </div>
      )}
      {photos.length > 0 && !open && (
        <button type="button" className={quietButton} onClick={() => setOpen(true)}>
          Show {photos.length} {photos.length === 1 ? 'photo' : 'photos'}
        </button>
      )}
      {photos.length > 0 && open && (
        <>
          {selfieSteps.length > 0 && (
            <p className="text-sm text-ink-muted">
              They were asked to {selfieSteps.map((step) => STEPS[step] ?? step).join(', then ')}. Check that the photos follow that order, show one
              living person, and match the face on the ID.
            </p>
          )}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {photos.map((photo) => (
              <Photo
                key={photo.id}
                getFile={getFile}
                path={`/id-checks/${encodeURIComponent(userId)}/photos/${encodeURIComponent(photo.id)}`}
                label={PHOTOS[photo.kind] ?? photo.kind}
              />
            ))}
          </div>
          <button type="button" className={quietButton} onClick={() => setOpen(false)}>
            Hide the photos
          </button>
        </>
      )}
    </div>
  );
};
