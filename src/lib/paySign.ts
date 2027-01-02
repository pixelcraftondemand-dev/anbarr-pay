import { QR_EDGE } from '../components/QrCode';
import type { UserProfile } from '../types';
import { showAccountNumber } from './accountNumber';
import { payMeLink } from './payLink';
import { qrSquares } from './qr';

const WIDTH = 1080;
const HEIGHT = 1528; // The shape of A4 and A5 paper, so a print shop can print it as it is.

/** A picture of somebody's code to print and stand on a stall, or to send on WhatsApp. */
export async function drawPaySign(user: UserProfile): Promise<Blob | null> {
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const pen = canvas.getContext('2d');
  if (!pen) return null;
  const font = (weight: number, size: number) => `${weight} ${size}px "Lexend Variable", system-ui, sans-serif`;
  await document.fonts?.load(font(700, 60)).catch(() => {});

  /** One centred line, made smaller until it fits. */
  const line = (text: string, y: number, weight: number, size: number, colour: string) => {
    let fits = size;
    do pen.font = font(weight, fits);
    while (pen.measureText(text).width > WIDTH - 140 && (fits -= 4) > 20);
    pen.fillStyle = colour;
    pen.fillText(text, WIDTH / 2, y);
  };

  pen.textAlign = 'center';
  pen.fillStyle = '#ffffff';
  pen.fillRect(0, 0, WIDTH, HEIGHT);
  pen.fillStyle = '#0e6e6b';
  pen.fillRect(0, 0, WIDTH, 250);
  line('Pay here with Anbarr Pay', 150, 700, 68, '#ffffff');

  const rows = qrSquares(payMeLink(user));
  const square = Math.floor(740 / (rows.length + QR_EDGE * 2));
  const left = Math.round((WIDTH - rows.length * square) / 2);
  const top = 320 + QR_EDGE * square;
  pen.fillStyle = '#10282a';
  rows.forEach((row, y) => row.forEach((dark, x) => dark && pen.fillRect(left + x * square, top + y * square, square, square)));

  line(user.name, 1165, 700, 72, '#10282a');
  line(user.handle, 1250, 600, 52, '#0e6e6b');
  if (user.accountNumber) line(showAccountNumber(user.accountNumber), 1325, 600, 52, '#10282a');
  line('Point your phone camera at the code', 1435, 500, 38, '#4d6366');
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
}

/** Hands the picture to the phone's share list, or saves it where there is none. */
export async function savePaySign(user: UserProfile): Promise<void> {
  const picture = await drawPaySign(user);
  if (!picture) throw new Error('This phone could not make the picture.');
  const file = new File([picture], `anbarr-pay-${user.handle.slice(1)}.png`, { type: 'image/png' });
  const touch = window.matchMedia('(pointer: coarse)').matches;
  if (touch && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return;
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
    }
  }
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
