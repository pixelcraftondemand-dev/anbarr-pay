import React, { useRef, useState } from 'react';
import { ID_CARD_RATIO } from '../../lib/kycQuality';
import { CameraButton, CameraPage, CameraWords } from './CameraPage';
import { canvasFromFile, grabGuide, judgeCanvas, toPhoto, useCamera, type Photo } from './camera';

interface IdPhotoCaptureProps {
  title: string;
  /** Sends the photo. It is taken again when this fails. */
  onUse: (photo: Photo) => Promise<void>;
  onCancel: () => void;
}

const MAX_LONG = 1600;

/** The camera with a frame as big as a card. Dark, blurred and shiny photos are taken again at once. */
export const IdPhotoCapture: React.FC<IdPhotoCaptureProps> = ({ title, onUse, onCancel }) => {
  const { videoRef, state } = useCamera('environment');
  const guideRef = useRef<HTMLDivElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [preview, setPreview] = useState<Photo | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  const review = (canvas: HTMLCanvasElement | null) => {
    if (!canvas) return setProblem('The camera is still starting. Try again in a moment.');
    const verdict = judgeCanvas(canvas, 'id');
    if (!verdict.ok) return setProblem(verdict.message ?? 'Please take the photo again.');
    setProblem(null);
    setPreview(toPhoto(canvas));
  };

  const fromFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      review(await canvasFromFile(file, ID_CARD_RATIO, MAX_LONG));
    } catch {
      setProblem('That photo could not be opened. Please take another.');
    }
  };

  const use = async (photo: Photo) => {
    setSending(true);
    setProblem(null);
    try {
      await onUse(photo);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : 'The photo could not be sent. Please try again.');
      setPreview(null);
    } finally {
      setSending(false);
    }
  };

  const noCamera = state === 'denied' || state === 'unavailable';
  return (
    <CameraPage
      title={title}
      onClose={onCancel}
      picture={
        preview ? (
          <img src={preview.dataUrl} alt="Your photo" className="absolute inset-0 h-full w-full object-contain" />
        ) : (
          <>
            <video ref={videoRef} playsInline muted autoPlay className="absolute inset-0 h-full w-full object-cover" />
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <div
                ref={guideRef}
                className="w-[88%] max-w-[560px] rounded-2xl border-[3px] border-white shadow-[0_0_0_9999px_rgba(0,0,0,0.55)]"
                style={{ aspectRatio: `${ID_CARD_RATIO}` }}
              />
            </div>
          </>
        )
      }
    >
      <CameraWords problem={problem}>
        {preview
          ? 'Can you read every word on it?'
          : noCamera
            ? 'The camera cannot open here. Use your phone’s own camera.'
            : 'Lay it on something dark and flat. Fit all four corners in the frame.'}
      </CameraWords>
      {preview ? (
        <div className="flex gap-3">
          <CameraButton quiet disabled={sending} onClick={() => setPreview(null)}>
            Take it again
          </CameraButton>
          <CameraButton disabled={sending} onClick={() => void use(preview)}>
            {sending ? 'Sending…' : 'Yes, use it'}
          </CameraButton>
        </div>
      ) : noCamera ? (
        <CameraButton onClick={() => fileRef.current?.click()}>Open my camera</CameraButton>
      ) : (
        <button
          type="button"
          aria-label="Take the photo"
          disabled={state !== 'ready'}
          onClick={() => videoRef.current && guideRef.current && review(grabGuide(videoRef.current, guideRef.current, MAX_LONG))}
          className="mx-auto flex h-[72px] w-[72px] items-center justify-center rounded-full border-4 border-white cursor-pointer disabled:opacity-40"
        >
          <span className="h-14 w-14 rounded-full bg-white" />
        </button>
      )}
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={(e) => {
          void fromFile(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
    </CameraPage>
  );
};
