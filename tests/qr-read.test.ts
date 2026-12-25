import assert from 'node:assert/strict';
import test from 'node:test';
import { errorCorrection, noteFor, notePlaces, qrSquares } from '../src/lib/qr';
import { readQr, repairBlock, type Picture } from '../src/lib/qrRead';

/** The same made-up numbers every time. */
const numbers = (seed: number) => () => (seed = (seed * 48271) % 2147483647) / 2147483647;

interface Shot {
  turn?: number;
  tilt?: [number, number];
  /** How much of the picture the code fills. */
  fill?: number;
  grain?: number;
  shade?: number;
  white?: number;
}

/** A made-up camera picture of a code lying on a striped table. */
function photo(squares: boolean[][], { turn = 0, tilt = [0, 0], fill = 0.75, grain = 0, shade = 0, white = 220 }: Shot = {}): Picture {
  const side = 320;
  const random = numbers(7);
  const across = squares.length + 8;
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  const data = new Uint8ClampedArray(side * side * 4);
  for (let y = 0; y < side; y += 1) {
    for (let x = 0; x < side; x += 1) {
      const [dx, dy] = [x / side - 0.5, y / side - 0.5];
      const near = fill * (1 + tilt[0] * dx + tilt[1] * dy);
      const col = Math.floor(((dx * cos + dy * sin) / near + 0.5) * across);
      const row = Math.floor(((dy * cos - dx * sin) / near + 0.5) * across);
      const onPaper = col >= 0 && row >= 0 && col < across && row < across;
      const light = onPaper ? (squares[row - 4]?.[col - 4] ? 30 : white) : (x + y) % 40 < 18 ? 70 : 150;
      const seen = light * (1 - (shade * x) / side) + (grain && grain * (random() + random() + random() - 1.5) * 2);
      const at = (y * side + x) * 4;
      data[at] = data[at + 1] = data[at + 2] = seen;
    }
  }
  return { width: side, height: side, data };
}

const LINK = 'https://anbarrpay.com/?to=1234567890';

test('Scan reads every code the app can make', () => {
  for (const length of [14, 26, 42, 62, 84, 106, 122, 152, 180, 213]) {
    const text = LINK.repeat(6).slice(0, length);
    assert.equal(readQr(photo(qrSquares(text), { fill: 0.9 })), text, `${length} letters`);
  }
  for (let mask = 0; mask < 8; mask += 1) assert.equal(readQr(photo(qrSquares(LINK, mask))), LINK, `mask ${mask}`);
  assert.equal(readQr(photo(qrSquares('Kɔnima, 50 Leones'))), 'Kɔnima, 50 Leones');
});

test('Scan reads a code that is turned, tilted, far, in the shade or in a dim room', () => {
  const shots: Shot[] = [
    ...[0.4, 0.8, 1.6, 2.4, 3.1, -1.2].map((turn) => ({ turn })),
    { tilt: [0.5, 0] },
    { tilt: [-0.3, 0.4], turn: 0.3 },
    { fill: 0.4 },
    { shade: 0.7 },
    { white: 110, grain: 12, shade: 0.3 },
  ];
  for (const shot of shots) assert.equal(readQr(photo(qrSquares(LINK), shot)), LINK, JSON.stringify(shot));
});

test('Scan mends a dirty code, says when a code is not ours, and sees nothing where there is none', () => {
  const dirty = qrSquares(LINK).map((row, r) => row.map((on, c) => (r >= 14 && r < 18 && c >= 12 && c < 17 ? true : on)));
  assert.equal(readQr(photo(dirty)), LINK);

  // Level L, as other makers often use: a real code, but never one of ours.
  const other = qrSquares(LINK);
  notePlaces(other.length).forEach((places, i) => {
    for (const [r, c] of places) other[r][c] = (((noteFor(0) ^ 0b010001111010110) >> i) & 1) === 1;
  });
  assert.equal(readQr(photo(other)), '');

  assert.equal(readQr(photo([[false]], { grain: 10 })), null);
  const half = photo(qrSquares(LINK), { fill: 1.6 });
  assert.equal(readQr(half), null, 'only a part of the code is in the picture');
});

test('A block is mended up to half its spare bytes, and refused beyond that', () => {
  const random = numbers(11);
  const [data, spare] = [Array.from({ length: 44 }, () => Math.floor(random() * 256)), 26];
  const whole = [...data, ...errorCorrection(data, spare)];
  for (const wrong of [0, 1, 5, 13]) {
    const block = [...whole];
    const places = new Set<number>();
    while (places.size < wrong) places.add(Math.floor(random() * block.length));
    for (const place of places) block[place] ^= 1 + Math.floor(random() * 255);
    assert.equal(repairBlock(block, spare), true, `${wrong} wrong`);
    assert.deepEqual(block, whole);
  }
  const ruined = whole.map((byte, i) => (i % 3 === 0 ? byte ^ 0x5a : byte));
  assert.equal(repairBlock(ruined, spare), false);
});
