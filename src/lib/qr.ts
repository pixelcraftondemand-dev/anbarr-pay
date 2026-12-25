/**
 * Makes QR codes on the phone itself, so showing one needs no internet and no extra download.
 * Text goes in as bytes with error correction level M (about 15% of the code may be dirty or
 * scratched), in the smallest size that fits, up to 213 characters. Written from ISO/IEC 18004.
 */

/** Per size (1 to 10): error-correction bytes in each block, then the data bytes of every block. */
export const BLOCKS: Array<[number, number[]]> = [
  [10, [16]],
  [16, [28]],
  [26, [44]],
  [18, [32, 32]],
  [24, [43, 43]],
  [16, [27, 27, 27, 27]],
  [18, [31, 31, 31, 31]],
  [22, [38, 38, 39, 39]],
  [22, [36, 36, 36, 37, 37]],
  [26, [43, 43, 43, 43, 44]],
];

/** Where the small alignment squares sit, per size. */
const ALIGNMENT = [[], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];

export const EXP = new Uint8Array(510);
export const LOG = new Uint8Array(256);
for (let i = 0, value = 1; i < 255; i += 1) {
  EXP[i] = EXP[i + 255] = value;
  LOG[value] = i;
  value = value & 128 ? (value << 1) ^ 0x11d : value << 1;
}
export const multiply = (a: number, b: number) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

/** Reed-Solomon: the bytes that let a scanner repair a damaged block. */
export function errorCorrection(data: number[], count: number): number[] {
  let generator = [1];
  for (let i = 0; i < count; i += 1) {
    const next = new Array<number>(generator.length + 1).fill(0);
    generator.forEach((g, j) => {
      next[j] ^= g;
      next[j + 1] ^= multiply(g, EXP[i]);
    });
    generator = next;
  }
  const rest = [...data, ...new Array<number>(count).fill(0)];
  for (let i = 0; i < data.length; i += 1) {
    const factor = rest[i];
    if (factor) generator.forEach((g, j) => (rest[i + j] ^= multiply(g, factor)));
  }
  return rest.slice(data.length);
}

/** The size (1 to 10) and the final bytes, data and error correction interleaved. */
function encode(text: string): { size: number; bytes: number[] } {
  const input = new TextEncoder().encode(text);
  const lengthBits = (size: number) => (size < 10 ? 8 : 16);
  const room = (size: number) => BLOCKS[size - 1][1].reduce((sum, n) => sum + n, 0);
  let size = 1;
  while (size <= BLOCKS.length && 4 + lengthBits(size) + input.length * 8 > room(size) * 8) size += 1;
  if (size > BLOCKS.length) throw new Error('Too long for a QR code.');

  let bits = '0100' + input.length.toString(2).padStart(lengthBits(size), '0');
  for (const byte of input) bits += byte.toString(2).padStart(8, '0');
  bits += '0'.repeat(Math.min(4, room(size) * 8 - bits.length));
  bits += '0'.repeat((8 - (bits.length % 8)) % 8);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8), 2));
  for (let pad = 0xec; data.length < room(size); pad ^= 0xec ^ 0x11) data.push(pad);

  const [repair, lengths] = BLOCKS[size - 1];
  let from = 0;
  const blocks = lengths.map((length) => data.slice(from, (from += length)));
  const repairs = blocks.map((block) => errorCorrection(block, repair));
  const bytes: number[] = [];
  for (let i = 0; i < Math.max(...lengths); i += 1) for (const block of blocks) if (i < block.length) bytes.push(block[i]);
  for (let i = 0; i < repair; i += 1) for (const block of repairs) bytes.push(block[i]);
  return { size, bytes };
}

export const MASKS: Array<(row: number, col: number) => boolean> = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

/** Appends the check bits that protect the mask number and the size. */
export function protect(value: number, polynomial: number, bits: number): number {
  let rest = value << bits;
  while (rest.toString(2).length > bits) rest ^= polynomial << (rest.toString(2).length - bits - 1);
  return (value << bits) | rest;
}

/** Lower is easier to scan: no long runs, no big blocks, nothing that looks like a corner square, as much dark as light. */
function difficulty(grid: boolean[][]): number {
  const width = grid.length;
  let score = 0;
  let dark = 0;
  for (const lines of [grid, grid[0].map((_, c) => grid.map((row) => row[c]))]) {
    for (const line of lines) {
      const text = line.map((on) => (on ? '1' : '0')).join('');
      for (const run of text.match(/1+|0+/g) ?? []) if (run.length >= 5) score += run.length - 2;
      for (let i = 0; i + 11 <= width; i += 1) {
        const piece = text.slice(i, i + 11);
        if (piece === '10111010000' || piece === '00001011101') score += 40;
      }
    }
  }
  for (let r = 0; r < width; r += 1) {
    for (let c = 0; c < width; c += 1) {
      if (grid[r][c]) dark += 1;
      if (r && c && grid[r][c] === grid[r - 1][c] && grid[r][c] === grid[r][c - 1] && grid[r][c] === grid[r - 1][c - 1]) score += 3;
    }
  }
  return score + Math.floor(Math.abs((dark * 100) / (width * width) - 50) / 5) * 10;
}

/** A code while it is being made: undefined where data goes. */
type Grid = Array<Array<boolean | undefined>>;

/** The note says which mask was used. Each of its 15 squares sits in two places. */
export const notePlaces = (width: number): Array<[[number, number], [number, number]]> =>
  Array.from({ length: 15 }, (_, i) => [
    [i < 6 ? i : i < 8 ? i + 1 : width - 15 + i, 8],
    [8, i < 8 ? width - 1 - i : i < 9 ? 7 : 14 - i],
  ]);

/** Level M is 00, so the note is only the mask number. */
export const noteFor = (mask: number): number => protect(mask, 0x537, 10) ^ 0x5412;

function writeNote(grid: Grid, mask: number) {
  notePlaces(grid.length).forEach((places, i) => {
    for (const [r, c] of places) grid[r][c] = ((noteFor(mask) >> i) & 1) === 1;
  });
  grid[grid.length - 8][8] = true;
}

/** Everything in a code of this size (1 to 10) that is the same whatever it says. */
export function fixedSquares(size: number): Grid {
  const width = 17 + size * 4;
  const fixed: Grid = Array.from({ length: width }, () => new Array(width).fill(undefined));
  const put = (r: number, c: number, on: boolean) => {
    if (r >= 0 && c >= 0 && r < width && c < width) fixed[r][c] = on;
  };

  // The three corner squares, each with a light border.
  for (const [top, left] of [[0, 0], [0, width - 7], [width - 7, 0]]) {
    for (let r = -1; r <= 7; r += 1) {
      for (let c = -1; c <= 7; c += 1) {
        const ring = Math.max(Math.abs(r - 3), Math.abs(c - 3));
        put(top + r, left + c, ring !== 2 && ring !== 4);
      }
    }
  }
  // The dotted lines between them.
  for (let i = 8; i < width - 8; i += 1) {
    fixed[6][i] = i % 2 === 0;
    fixed[i][6] = i % 2 === 0;
  }
  const centres = ALIGNMENT[size - 1];
  for (const r of centres) {
    for (const c of centres) {
      if ((r === 6 && (c === 6 || c === width - 7)) || (c === 6 && r === width - 7)) continue;
      for (let dr = -2; dr <= 2; dr += 1) for (let dc = -2; dc <= 2; dc += 1) put(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
    }
  }
  if (size >= 7) {
    const info = protect(size, 0x1f25, 12);
    for (let i = 0; i < 18; i += 1) {
      const on = ((info >> i) & 1) === 1;
      put(Math.floor(i / 3), width - 11 + (i % 3), on);
      put(width - 11 + (i % 3), Math.floor(i / 3), on);
    }
  }
  writeNote(fixed, 0); // keeps the places free while the data goes in
  return fixed;
}

/** Goes through the squares that hold data, in the order their bits come. */
export function eachDataSquare(fixed: Grid, visit: (row: number, col: number, nth: number) => void) {
  const width = fixed.length;
  let nth = 0;
  for (let right = width - 1; right > 0; right -= 2) {
    if (right === 6) right = 5;
    const goingUp = Math.floor((width - 1 - right - (right < 6 ? 1 : 0)) / 2) % 2 === 0;
    for (let step = 0; step < width; step += 1) {
      const r = goingUp ? width - 1 - step : step;
      for (const c of [right, right - 1]) if (fixed[r][c] === undefined) visit(r, c, nth++);
    }
  }
}

/** The squares of the code, row by row; true is dark. `onlyMask` is for the tests. */
export function qrSquares(text: string, onlyMask?: number): boolean[][] {
  const { size, bytes } = encode(text);
  const fixed = fixedSquares(size);
  const isData = fixed.map((row) => row.map((square) => square === undefined));
  eachDataSquare(fixed, (r, c, nth) => {
    fixed[r][c] = (((bytes[nth >> 3] ?? 0) >> (7 - (nth & 7))) & 1) === 1;
  });

  let best: boolean[][] = [];
  let lowest = Infinity;
  MASKS.forEach((flips, mask) => {
    if (onlyMask !== undefined && mask !== onlyMask) return;
    const grid = fixed.map((row, r) => row.map((on, c) => Boolean(on) !== (isData[r][c] && flips(r, c))));
    writeNote(grid, mask);
    const score = difficulty(grid);
    if (score < lowest) {
      lowest = score;
      best = grid;
    }
  });
  return best;
}
