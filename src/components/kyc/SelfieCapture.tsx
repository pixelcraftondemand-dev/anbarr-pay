import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { isNativeApp } from '../../lib/nativeApp';
import type { KycPhotoKind, KycSelfieStep } from '../../types';
import { Icon } from '../ui';
import { CameraButton, CameraPage, CameraWords } from './CameraPage';
import { grabGuide, judgeCanvas, toPhoto, useCamera } from './camera';

interface SelfieCaptureProps {
  onDone: () => void;
  onCancel: () => void;
}

const KIND: Record<KycSelfieStep, KycPhotoKind> = { center: 'selfie', left: 'selfie_left', right: 'selfie_right' };
const PROMPT: Record<KycSelfieStep, { text: string; icon: string }> = {
  center: { text: 'Look straight at the phone', icon: 'face' },
  left: { text: 'Turn your head to the left, slowly', icon: 'arrow_back' },
  right: { text: 'Turn your head to the right, slowly', icon: 'arrow_forward' },
};
const COUNTDOWN = 3;

/**
 * Photos of a living face: the server picks the order of the head turns, and each photo is taken a
 * few seconds after its prompt and sent at once, so somebody can check that they follow the prompts.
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
    <CameraPage
      title="Your face"
      count={started && challenge ? `${stepIndex + 1}/${challenge.steps.length}` : undefined}
      onClose={onCancel}
      picture={
        <>
          <video ref={videoRef} playsInline muted autoPlay className="absolute inset-0 h-full w-full -scale-x-100 object-cover" />
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <div ref={guideRef} className="aspect-[3/4] h-[94%] max-h-[480px] max-w-[78%] rounded-[50%] border-[3px] border-white shadow-[0_0_0_9999px_rgba(0,0,0,0.55)]" />
          </div>
        </>
      }
    >
      {started && step ? (
        <div className="flex min-h-24 items-center justify-center gap-4" aria-live="assertive">
          <Icon name={PROMPT[step].icon} className="text-[40px]" />
          <p className="text-xl font-bold">{PROMPT[step].text}</p>
          {count !== null && <p className="w-8 text-center text-4xl font-bold tabular-nums">{count}</p>}
        </div>
      ) : (
        <CameraWords problem={problem}>
          {state === 'denied' || state === 'unavailable'
            ? isNativeApp()
              ? 'The camera cannot open here. Open anbarrpay.com in your phone’s browser and do this part there.'
              : 'The camera cannot open here. Allow the camera for this page, or try on another phone.'
            : 'Face a light. Take off your glasses or hat. We ask you to look straight, then turn your head.'}
        </CameraWords>
      )}
      {started && problem && <CameraWords problem={problem}>{null}</CameraWords>}
      {!started && (state === 'starting' || state === 'ready') && (
        <CameraButton disabled={state !== 'ready'} onClick={() => void begin()}>
          {state === 'starting' ? 'Opening the camera…' : 'Start'}
        </CameraButton>
      )}
    </CameraPage>
  );
};
