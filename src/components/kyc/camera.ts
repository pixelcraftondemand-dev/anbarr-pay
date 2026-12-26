import { useEffect, useRef, useState } from 'react';
import { fitSize, guideToVideo, judgePhoto, measureFrame, MEASURE_WIDTH, type PhotoVerdict } from '../../lib/kycQuality';

export interface Photo {
  dataUrl: string;
  width: number;
  height: number;
}

export type CameraState = 'starting' | 'ready' | 'denied' | 'unavailable';

/** Opens the front ('user') or back ('environment') camera while the component is on screen. */
export function useCamera(facing: 'user' | 'environment') {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [state, setState] = useState<CameraState>('starting');

  useEffect(() => {
    let stream: MediaStream | null = null;
    let stopped = false;
    if (!navigator.mediaDevices?.getUserMedia) {
      setState('unavailable');
      return;
    }
    setState('starting');
    navigator.mediaDevices
      .getUserMedia({
        audio: false,
        video: { facingMode: { ideal: facing }, width: { ideal: 1920 }, height: { ideal: 1080 } },
      })
      .then(async (s) => {
        if (stopped) {
          s.getTracks().forEach((t) => t.stop());
          return;
        }
        stream = s;
        const video = videoRef.current;
        if (video) {
          video.srcObject = s;
          await video.play().catch(() => undefined);
        }
        setState('ready');
      })
      .catch((err: { name?: string }) => {
        if (!stopped) setState(err?.name === 'NotAllowedError' || err?.name === 'SecurityError' ? 'denied' : 'unavailable');
      });
    return () => {
      stopped = true;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [facing]);

  return { videoRef, state };
}

/** Checks a canvas with the same thresholds the app uses everywhere. */
export function judgeCanvas(canvas: HTMLCanvasElement, kind: 'id' | 'selfie'): PhotoVerdict {
  const small = document.createElement('canvas');
  const size = fitSize(canvas.width, canvas.height, MEASURE_WIDTH);
  small.width = size.width;
  small.height = size.height;
  const ctx = small.getContext('2d', { willReadFrequently: true });
  if (!ctx) return judgePhoto(kind, { brightness: 128, sharpness: 1000, glare: 0 });
  ctx.drawImage(canvas, 0, 0, size.width, size.height);
  return judgePhoto(kind, measureFrame(ctx.getImageData(0, 0, size.width, size.height)));
}

/** Copies the part of the video under the on-screen guide into a canvas, at most `maxLong` pixels. */
export function grabGuide(video: HTMLVideoElement, guide: HTMLElement, maxLong: number): HTMLCanvasElement | null {
  if (!video.videoWidth || !video.videoHeight) return null;
  const v = video.getBoundingClientRect();
  const g = guide.getBoundingClientRect();
  const region = guideToVideo(
    { x: g.left - v.left, y: g.top - v.top, width: g.width, height: g.height },
    { width: v.width, height: v.height },
    { width: video.videoWidth, height: video.videoHeight },
  );
  const out = fitSize(region.width, region.height, maxLong);
  const canvas = document.createElement('canvas');
  canvas.width = out.width;
  canvas.height = out.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(video, region.x, region.y, region.width, region.height, 0, 0, out.width, out.height);
  return canvas;
}

/**
 * A photo chosen with the phone's own camera app (when the live camera cannot open): the middle of
 * the picture is kept at the card's shape, so the server sees the same kind of image either way.
 */
export async function canvasFromFile(file: File, ratio: number, maxLong: number): Promise<HTMLCanvasElement> {
  const bitmap = await createImageBitmap(file);
  let sw = bitmap.width;
  let sh = Math.round(sw / ratio);
  if (sh > bitmap.height) {
    sh = bitmap.height;
    sw = Math.round(sh * ratio);
  }
  const sx = Math.round((bitmap.width - sw) / 2);
  const sy = Math.round((bitmap.height - sh) / 2);
  const out = fitSize(sw, sh, maxLong);
  const canvas = document.createElement('canvas');
  canvas.width = out.width;
  canvas.height = out.height;
  canvas.getContext('2d')?.drawImage(bitmap, sx, sy, sw, sh, 0, 0, out.width, out.height);
  bitmap.close();
  return canvas;
}

export function toPhoto(canvas: HTMLCanvasElement): Photo {
  // Re-encoding through a canvas also drops the camera's EXIF data (location, phone model).
  return { dataUrl: canvas.toDataURL('image/jpeg', 0.88), width: canvas.width, height: canvas.height };
}
