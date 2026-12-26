/**
 * Quick checks on a photo before it is sent, so people retake a bad shot on the spot instead of
 * waiting for a reviewer to decline it. Pure functions on raw RGBA pixels, so they run the same in
 * the browser and in tests.
 */

export interface Pixels {
  data: Uint8ClampedArray | Uint8Array;
  width: number;
  height: number;
}

export interface FrameMetrics {
  /** Mean brightness, 0 (black) to 255 (white). */
  brightness: number;
  /** Variance of the Laplacian of the grey image. Low means blurry. */
  sharpness: number;
  /** Share of pixels that are blown out to white (reflections on a laminated card). */
  glare: number;
}

export type PhotoProblem = 'dark' | 'bright' | 'blur' | 'glare';

export interface PhotoVerdict {
  ok: boolean;
  problem?: PhotoProblem;
  message?: string;
  metrics: FrameMetrics;
}

/** Thresholds were set on a 480-pixel-wide copy of the photo, which is what the app measures. */
export const MEASURE_WIDTH = 480;

const LIMITS = {
  id: { dark: 60, bright: 220, sharpness: 60, glare: 0.035 },
  selfie: { dark: 50, bright: 225, sharpness: 25, glare: 1 },
} as const;

const MESSAGES: Record<PhotoProblem, Record<'id' | 'selfie', string>> = {
  dark: { id: 'Too dark. Move to better light and try again.', selfie: 'Too dark. Face a window or a light and try again.' },
  bright: { id: 'Too bright. Move out of direct sun and try again.', selfie: 'Too bright. Move out of direct sun and try again.' },
  blur: { id: 'Blurry. Hold the phone still until the text is sharp.', selfie: 'Blurry. Hold the phone still and try again.' },
  glare: { id: 'There is a glare on the card. Tilt it a little away from the light.', selfie: '' },
};

function grey(px: Pixels): Float32Array {
  const out = new Float32Array(px.width * px.height);
  for (let i = 0, j = 0; i < out.length; i += 1, j += 4) {
    out[i] = 0.299 * px.data[j] + 0.587 * px.data[j + 1] + 0.114 * px.data[j + 2];
  }
  return out;
}

export function measureFrame(px: Pixels): FrameMetrics {
  const { width, height } = px;
  const g = grey(px);
  let sum = 0;
  let blown = 0;
  for (let i = 0; i < g.length; i += 1) {
    sum += g[i];
    if (g[i] >= 248) blown += 1;
  }
  let lapSum = 0;
  let lapSq = 0;
  let n = 0;
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const i = y * width + x;
      const lap = g[i - width] + g[i + width] + g[i - 1] + g[i + 1] - 4 * g[i];
      lapSum += lap;
      lapSq += lap * lap;
      n += 1;
    }
  }
  const mean = n ? lapSum / n : 0;
  return {
    brightness: g.length ? sum / g.length : 0,
    sharpness: n ? lapSq / n - mean * mean : 0,
    glare: g.length ? blown / g.length : 0,
  };
}

export function judgePhoto(kind: 'id' | 'selfie', metrics: FrameMetrics): PhotoVerdict {
  const limit = LIMITS[kind];
  let problem: PhotoProblem | undefined;
  if (metrics.brightness < limit.dark) problem = 'dark';
  else if (metrics.brightness > limit.bright) problem = 'bright';
  else if (metrics.glare > limit.glare) problem = 'glare';
  else if (metrics.sharpness < limit.sharpness) problem = 'blur';
  return problem ? { ok: false, problem, message: MESSAGES[problem][kind], metrics } : { ok: true, metrics };
}

/** ID-1 cards (national ID, licence, voter card) are 85.6 x 54 mm. */
export const ID_CARD_RATIO = 85.6 / 54;

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Where an on-screen guide falls in the camera's own pixels, for a video shown with
 * `object-fit: cover` (scaled to fill, centred, edges cut off).
 */
export function guideToVideo(
  guide: Rect,
  shown: { width: number; height: number },
  video: { width: number; height: number },
): Rect {
  const scale = Math.max(shown.width / video.width, shown.height / video.height);
  const offsetX = (video.width * scale - shown.width) / 2;
  const offsetY = (video.height * scale - shown.height) / 2;
  const x = Math.max(0, (guide.x + offsetX) / scale);
  const y = Math.max(0, (guide.y + offsetY) / scale);
  return {
    x,
    y,
    width: Math.min(video.width - x, guide.width / scale),
    height: Math.min(video.height - y, guide.height / scale),
  };
}

/** Size to save at: never larger than the source, long side at most `maxLong`. */
export function fitSize(width: number, height: number, maxLong: number) {
  const long = Math.max(width, height);
  const scale = long > maxLong ? maxLong / long : 1;
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
}
