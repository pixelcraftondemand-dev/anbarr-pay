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

/** Says what the QR code in front of the camera says; null while there is none. */
type Reader = (video: HTMLVideoElement) => Promise<string | null>;

/** Our own reader, fetched only when it is needed. */
async function ourReader(): Promise<Reader> {
  const { readQr } = await import('../lib/qrRead');
  const paper = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  if (!paper) throw new Error('This browser cannot look at pictures.');
  return async (video) => {
    // The same square people see on the screen.
    const side = Math.min(video.videoWidth, video.videoHeight);
    const size = Math.min(side, 480);
    if (!size) return null;
    paper.canvas.width = size;
    paper.canvas.height = size;
    paper.drawImage(video, (video.videoWidth - side) / 2, (video.videoHeight - side) / 2, side, side, 0, 0, size, size);
    return readQr(paper.getImageData(0, 0, size, size));
  };
}

/** The phone's own reader is quicker, but iPhones have none, and on some phones it is there and never works. */
async function bestReader(): Promise<Reader> {
  const Detect = (window as Window & { BarcodeDetector?: DetectorClass }).BarcodeDetector;
  const formats = Detect ? await Detect.getSupportedFormats().catch(() => []) : [];
  if (!Detect || !formats.includes('qr_code')) return ourReader();
  const detector = new Detect({ formats: ['qr_code'] });
  let ours: Reader | undefined;
  return async (video) => {
    if (!ours) {
      try {
        return (await detector.detect(video))[0]?.rawValue ?? null;
      } catch {
        ours = await ourReader();
      }
    }
    return ours(video);
  };
}

/**
 * Reads somebody's QR code with the camera. When the camera cannot be used here, the phone's own
 * camera app opens the same link, so the screen says how.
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
        const read = await bestReader();
        if (stopped) return;
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } } });
        if (stopped || !video.current) return stream.getTracks().forEach((track) => track.stop());
        video.current.srcObject = stream;
        await video.current.play();
        setState('looking');
        const look = async () => {
          if (stopped || !video.current) return;
          const text = await read(video.current).catch(() => null);
          if (stopped) return;
          const link = text && readPayLink(text);
          if (link) return 'checkout' in link ? window.location.assign(link.checkout) : found.current(link);
          if (text !== null) setNotOurs(true);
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
