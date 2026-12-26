import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import type { KycPhotoKind, KycSelfieStep } from '../../types';
import { grabGuide, judgeCanvas, toPhoto, useCamera } from './camera';

interface SelfieCaptureProps {
  onDone: () => void;
  onCancel: () => void;
}

const KIND: Record<KycSelfieStep, KycPhotoKind> = { center: 'selfie', left: 'selfie_left', right: 'selfie_right' };
const PROMPT: Record<KycSelfieStep, { text: string; icon: string }> = {
  center: { text: 'Look straight at the camera', icon: 'face' },
  left: { text: 'Slowly turn your head to your left', icon: 'arrow_back' },
  right: { text: 'Slowly turn your head to your right', icon: 'arrow_forward' },
};
const COUNTDOWN = 3;

/**
 * The live selfie: the server picks the order of the head turns, and each frame is taken a few
 * seconds after its prompt and sent at once. A reviewer (or the provider) checks the frames follow
 * the prompts, which a printed photo or a replayed video cannot do on cue.
 */
export const SelfieCapture: React.FC<SelfieCaptureProps> = ({ onDone, onCancel }) => {
  const { videoRef, state } = useCamera('user');
  const guideRef = useRef<HTMLDivElement | null>(null);
  const [challenge, setChallenge] = useState<{ token: string; steps: KycSelfieStep[] } | null>(null);
  const [stepIndex, setStepIndex] = useState(0);
  const [count, setCount] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [started, setStarted] = useState(false);
  const busy = useRef(false);

  const begin = useCallback(async () => {
    setProblem(null);
    try {
      setChallenge(await api.startKycSelfie());
      setStepIndex(0);
      setStarted(true);
      setCount(COUNTDOWN);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : 'The selfie could not start. Please try again.');
    }
  }, []);

  const shoot = useCallback(async () => {
    if (!challenge || !videoRef.current || !guideRef.current || busy.current) return;
    busy.current = true;
    const step = challenge.steps[stepIndex];
    try {
      const canvas = grabGuide(videoRef.current, guideRef.current, 960);
      const verdict = canvas ? judgeCanvas(canvas, 'selfie') : null;
      if (!canvas || !verdict?.ok) {
        setProblem(verdict?.message ?? 'Hold still and try again.');
        setCount(COUNTDOWN);
        return;
      }
      await api.uploadKycPhoto({ kind: KIND[step], image: toPhoto(canvas).dataUrl, challengeToken: challenge.token });
      setProblem(null);
      if (stepIndex + 1 >= challenge.steps.length) {
        onDone();
        return;
      }
      setStepIndex(stepIndex + 1);
      setCount(COUNTDOWN);
    } catch (err) {
      // Usually the time window ran out: start the prompts again with a new order.
      setProblem(err instanceof Error ? err.message : 'The selfie could not be sent.');
      setStarted(false);
      setCount(null);
    } finally {
      busy.current = false;
    }
  }, [challenge, stepIndex, onDone, videoRef]);

  useEffect(() => {
    if (count === null) return;
    if (count === 0) {
      setCount(null);
      void shoot();
      return;
    }
    const timer = setTimeout(() => setCount(count - 1), 1000);
    return () => clearTimeout(timer);
  }, [count, shoot]);

  const step = challenge?.steps[stepIndex];

  return (
    <div className="fixed inset-0 z-[60] bg-black text-white flex flex-col" role="dialog" aria-modal="true" aria-label="Live selfie">
      <div className="flex items-center justify-between px-4 py-3">
        <button type="button" onClick={onCancel} aria-label="Close camera" className="w-11 h-11 rounded-full flex items-center justify-center hover:bg-white/10 cursor-pointer">
          <span className="material-symbols-outlined">close</span>
        </button>
        <p className="text-sm font-semibold">Live selfie</p>
        <span className="w-11 text-right text-xs text-white/70">
          {started && challenge ? `${stepIndex + 1}/${challenge.steps.length}` : ''}
        </span>
      </div>

      <div className="relative flex-1 overflow-hidden">
        <video ref={videoRef} playsInline muted autoPlay className="absolute inset-0 w-full h-full object-cover -scale-x-100" />
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
          <div ref={guideRef} className="w-[70%] max-w-[360px] aspect-[3/4] rounded-[50%] border-[3px] border-white shadow-[0_0_0_9999px_rgba(0,0,0,0.55)]" />
        </div>
        {started && step && (
          <div className="absolute inset-x-0 top-6 flex flex-col items-center gap-2" aria-live="assertive">
            <span className="material-symbols-outlined text-[40px]">{PROMPT[step].icon}</span>
            <p className="text-lg font-bold text-center px-6">{PROMPT[step].text}</p>
            {count !== null && <p className="text-4xl font-bold tabular-nums">{count}</p>}
          </div>
        )}
      </div>

      <div className="px-5 pt-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] space-y-3 bg-black">
        {problem && <p role="alert" className="text-sm text-center font-semibold text-amber-300">{problem}</p>}
        {!started && (
          <>
            <p className="text-sm text-center text-white/80">
              {state === 'denied'
                ? 'Camera access is off. Allow the camera for Anbarr Pay in your phone settings, then try again.'
                : state === 'unavailable'
                ? 'This device cannot open its front camera here. Try on your phone in the Anbarr Pay app or Chrome.'
                : 'Remove glasses or a hat if you can, and face a light. We will ask you to look straight, then turn your head.'}
            </p>
            <button
              type="button"
              disabled={state !== 'ready'}
              onClick={() => void begin()}
              className="w-full min-h-[48px] rounded-2xl bg-white text-black text-sm font-semibold cursor-pointer disabled:opacity-50"
            >
              {state === 'starting' ? 'Opening camera…' : 'Start'}
            </button>
          </>
        )}
      </div>
    </div>
  );
};
