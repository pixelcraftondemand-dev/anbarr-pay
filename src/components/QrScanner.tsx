import React, { useEffect, useRef, useState } from 'react';
import { readPayLink, type PayLink } from '../lib/payLink';
import { Icon, Notice, QuietButton, Sheet } from './ui';

interface Detector {
  detect: (source: HTMLVideoElement) => Promise<Array<{ rawValue: string }>>;
}
type DetectorClass = {
  new (options: { formats: string[] }): Detector;
  getSupportedFormats: () => Promise<string[]>;
};

interface QrScannerProps {
  /** A shop's checkout opens by itself, so that one never comes back here. */
  onFound: (link: Exclude<PayLink, { checkout: string }>) => void;
  onClose: () => void;
}

/**
 * Reads somebody's QR code with the camera. Not every phone lets a web page do this, so there is
 * always the other way: the phone's own camera opens the same link.
 */
export const QrScanner: React.FC<QrScannerProps> = ({ onFound, onClose }) => {
  const video = useRef<HTMLVideoElement>(null);
  const found = useRef(onFound);
  found.current = onFound;
  const [state, setState] = useState<'starting' | 'looking' | 'no-camera'>('starting');
  const [notOurs, setNotOurs] = useState(false);

  useEffect(() => {
    let stopped = false;
    let timer = 0;
    let stream: MediaStream | null = null;
    const start = async () => {
      try {
        const Detect = (window as Window & { BarcodeDetector?: DetectorClass }).BarcodeDetector;
        if (!Detect || !(await Detect.getSupportedFormats()).includes('qr_code')) throw new Error('This browser cannot read QR codes.');
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        if (stopped || !video.current) return stream.getTracks().forEach((track) => track.stop());
        video.current.srcObject = stream;
        await video.current.play();
        setState('looking');
        const detector = new Detect({ formats: ['qr_code'] });
        const look = async () => {
          if (stopped || !video.current) return;
          const [code] = await detector.detect(video.current).catch(() => []);
          if (stopped) return;
          const link = code && readPayLink(code.rawValue);
          if (link) return 'checkout' in link ? window.location.assign(link.checkout) : found.current(link);
          if (code) setNotOurs(true);
          timer = window.setTimeout(() => void look(), 250);
        };
        void look();
      } catch {
        if (!stopped) setState('no-camera');
      }
    };
    void start();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, []);

  return (
    <Sheet title="Scan a QR code" onClose={onClose}>
      {state === 'no-camera' ? (
        <div className="space-y-5">
          <ol className="space-y-4 text-[17px] text-ink">
            {['Open your phone’s own camera.', 'Point it at the QR code.', 'Tap the link that shows up. Anbarr Pay opens with the name filled in.'].map((step, i) => (
              <li key={step} className="flex items-start gap-3">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary-soft font-display font-semibold text-primary">
                  {i + 1}
                </span>
                <span className="pt-0.5">{step}</span>
              </li>
            ))}
          </ol>
          <QuietButton onClick={onClose}>Type it instead</QuietButton>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="relative aspect-square overflow-hidden rounded-3xl bg-black">
            <video ref={video} muted playsInline className="h-full w-full object-cover" />
            <div className="absolute inset-[14%] rounded-3xl border-4 border-white/90" aria-hidden="true" />
            {state === 'starting' && (
              <p role="status" className="absolute inset-0 flex items-center justify-center gap-2 text-white">
                <Icon name="photo_camera" /> Opening the camera…
              </p>
            )}
          </div>
          {notOurs ? (
            <Notice tone="careful">That is not an Anbarr Pay code. Try another one.</Notice>
          ) : (
            <p className="text-center text-base text-ink-muted">Hold the code inside the square</p>
          )}
        </div>
      )}
    </Sheet>
  );
};
