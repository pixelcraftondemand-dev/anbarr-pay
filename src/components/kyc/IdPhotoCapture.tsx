import React, { useRef, useState } from 'react';
import { ID_CARD_RATIO } from '../../lib/kycQuality';
import { canvasFromFile, grabGuide, judgeCanvas, toPhoto, useCamera, type Photo } from './camera';

interface IdPhotoCaptureProps {
  side: 'front' | 'back';
  documentLabel: string;
  onUse: (photo: Photo) => Promise<void>;
  onCancel: () => void;
}

const MAX_LONG = 1600;

/** Full-screen camera with a card-shaped frame. Checks light, blur and glare before sending. */
export const IdPhotoCapture: React.FC<IdPhotoCaptureProps> = ({ side, documentLabel, onUse, onCancel }) => {
  const { videoRef, state } = useCamera('environment');
  const guideRef = useRef<HTMLDivElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [preview, setPreview] = useState<Photo | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  const review = (canvas: HTMLCanvasElement | null) => {
    if (!canvas) {
      setProblem('The camera is still starting. Try again in a moment.');
      return;
    }
    const verdict = judgeCanvas(canvas, 'id');
    if (!verdict.ok) {
      setProblem(verdict.message ?? 'Please take the photo again.');
      return;
    }
    setProblem(null);
    setPreview(toPhoto(canvas));
  };

  const capture = () => {
    if (!videoRef.current || !guideRef.current) return;
    review(grabGuide(videoRef.current, guideRef.current, MAX_LONG));
  };

  const fromFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      review(await canvasFromFile(file, ID_CARD_RATIO, MAX_LONG));
    } catch {
      setProblem('That photo could not be opened. Please take another.');
    }
  };

  const use = async () => {
    if (!preview) return;
    setSending(true);
    setProblem(null);
    try {
      await onUse(preview);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : 'The photo could not be sent. Please try again.');
      setPreview(null);
    } finally {
      setSending(false);
    }
  };

  const title = `${side === 'front' ? 'Front' : 'Back'} of your ${documentLabel}`;

  return (
    <div className="fixed inset-0 z-[60] bg-black text-white flex flex-col" role="dialog" aria-modal="true" aria-label={title}>
      <div className="flex items-center justify-between px-4 py-3">
        <button type="button" onClick={onCancel} aria-label="Close camera" className="w-11 h-11 rounded-full flex items-center justify-center hover:bg-white/10 cursor-pointer">
          <span className="material-symbols-outlined">close</span>
        </button>
        <p className="text-sm font-semibold">{title}</p>
        <span className="w-11" />
      </div>

      <div className="relative flex-1 overflow-hidden">
        {preview ? (
          <img src={preview.dataUrl} alt="Your photo" className="absolute inset-0 w-full h-full object-contain" />
        ) : (
          <>
            <video ref={videoRef} playsInline muted autoPlay className="absolute inset-0 w-full h-full object-cover" />
            <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
              <div
                ref={guideRef}
                className="w-[88%] max-w-[560px] rounded-2xl border-[3px] border-white shadow-[0_0_0_9999px_rgba(0,0,0,0.55)]"
                style={{ aspectRatio: `${ID_CARD_RATIO}` }}
              />
            </div>
          </>
        )}
      </div>

      <div className="px-5 pt-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] space-y-3 bg-black">
        {problem && (
          <p role="alert" className="text-sm text-center font-semibold text-amber-300">{problem}</p>
        )}
        {!problem && !preview && (
          <p className="text-sm text-center text-white/80">
            {state === 'denied'
              ? 'Camera access is off. Allow the camera for Anbarr Pay in your phone settings, or take the photo with your camera app.'
              : state === 'unavailable'
              ? 'This device cannot open the camera here. Take the photo with your camera app instead.'
              : 'Put the card on a dark, flat surface. Fit all four corners inside the frame, with no glare.'}
          </p>
        )}
        {preview && !problem && (
          <p className="text-sm text-center text-white/80">Check that every word and the photo on the card are sharp.</p>
        )}

        {preview ? (
          <div className="flex gap-3">
            <button type="button" onClick={() => setPreview(null)} disabled={sending} className="flex-1 min-h-[48px] rounded-2xl border border-white/40 text-sm font-semibold cursor-pointer">
              Retake
            </button>
            <button type="button" onClick={() => void use()} disabled={sending} className="flex-1 min-h-[48px] rounded-2xl bg-white text-black text-sm font-semibold cursor-pointer disabled:opacity-60">
              {sending ? 'Sending…' : 'Use this photo'}
            </button>
          </div>
        ) : state === 'ready' ? (
          <div className="flex justify-center">
            <button type="button" onClick={capture} aria-label="Take photo" className="w-[72px] h-[72px] rounded-full border-4 border-white flex items-center justify-center cursor-pointer">
              <span className="w-[56px] h-[56px] rounded-full bg-white" />
            </button>
          </div>
        ) : state !== 'starting' ? (
          <button type="button" onClick={() => fileRef.current?.click()} className="w-full min-h-[48px] rounded-2xl bg-white text-black text-sm font-semibold cursor-pointer">
            Take photo with camera app
          </button>
        ) : null}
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
      </div>
    </div>
  );
};
