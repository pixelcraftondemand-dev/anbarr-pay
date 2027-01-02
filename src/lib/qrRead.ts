/**
 * Reads QR codes in a camera picture, for phones whose browser cannot do it: every iPhone, and
 * Android phones without Google's own reader. It is fetched only when somebody presses Scan.
 * It reads what qr.ts makes, sizes 1 to 10 at level M. Written from ISO/IEC 18004.
 */
import { BLOCKS, EXP, LOG, MASKS, eachDataSquare, fixedSquares, multiply, noteFor, notePlaces } from './qr';

/** A colour picture the way a canvas gives it: red, green, blue and alpha for every dot. */
export interface Picture {
  width: number;
  height: number;
  data: ArrayLike<number>;
}

interface Point {
  x: number;
  y: number;
}
interface Corner extends Point {
  square: number;
  seen: number;
}

/** 1 for every dot darker than what is around it, so shadows, dim rooms and grain do not matter. */
function darkDots({ width, height, data }: Picture): Uint8Array {
  const wide = width + 1;
  const sums = new Uint32Array(wide * (height + 1));
  for (let y = 0, i = 0; y < height; y += 1) {
    let row = 0;
    for (let x = 0; x < width; x += 1, i += 4) {
      row += (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8;
      sums[(y + 1) * wide + x + 1] = sums[y * wide + x + 1] + row;
    }
  }
  /** The light of a whole piece of the picture, added up. */
  const sum = (left: number, top: number, right: number, bottom: number) =>
    sums[bottom * wide + right] - sums[bottom * wide + left] - sums[top * wide + right] + sums[top * wide + left];

  // What is around a dot changes slowly, so it is worked out once for every patch of 4 by 4 dots.
  const reach = Math.max(6, Math.round(Math.min(width, height) / 14));
  const dark = new Uint8Array(width * height);
  for (let y = 1; y < height - 1; y += 4) {
    const top = Math.max(0, y - reach);
    const bottom = Math.min(height, y + 4 + reach);
    for (let x = 1; x < width - 1; x += 4) {
      const left = Math.max(0, x - reach);
      const right = Math.min(width, x + 4 + reach);
      const limit = 9 * ((sum(left, top, right, bottom) / ((bottom - top) * (right - left))) * 0.92 - 2);
      for (let row = y; row < Math.min(y + 4, height - 1); row += 1) {
        for (let col = x; col < Math.min(x + 4, width - 1); col += 1) {
          if (sum(col - 1, row - 1, col + 2, row + 2) < limit) dark[row * width + col] = 1;
        }
      }
    }
  }
  return dark;
}

/** A line through the middle of a corner square is dark, light, dark, light, dark: 1, 1, 3, 1 and 1 squares wide. */
function squareWidth(runs: number[]): number {
  const one = (runs[0] + runs[1] + runs[2] + runs[3] + runs[4]) / 7;
  if (one < 1 || Math.abs(runs[2] - 3 * one) >= 1.5 * one) return 0;
  for (const i of [0, 1, 3, 4]) if (Math.abs(runs[i] - one) >= 0.7 * one) return 0;
  return one;
}

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

/** Repairs one block in place. False when more is wrong than its spare bytes can mend. */
export function repairBlock(block: number[], spare: number): boolean {
  const checks = Array.from({ length: spare }, (_, i) => block.reduce((sum, byte) => multiply(sum, EXP[i]) ^ byte, 0));
  if (checks.every((check) => check === 0)) return true;
  const divide = (a: number, b: number) => (a ? EXP[LOG[a] + 255 - LOG[b]] : 0);

  // Berlekamp-Massey: the shortest rule that explains the checks says how many bytes are wrong.
  let rule = new Array<number>(spare + 1).fill(0);
  let last = [...rule];
  rule[0] = last[0] = 1;
  let wrong = 0;
  let since = 1;
  let lastGap = 1;
  for (let i = 0; i < spare; i += 1) {
    let gap = checks[i];
    for (let j = 1; j <= wrong; j += 1) gap ^= multiply(rule[j], checks[i - j]);
    if (gap) {
      const before = [...rule];
      const factor = divide(gap, lastGap);
      for (let j = 0; j + since <= spare; j += 1) rule[j + since] ^= multiply(factor, last[j]);
      if (2 * wrong <= i) {
        wrong = i + 1 - wrong;
        last = before;
        lastGap = gap;
        since = 0;
      }
    }
    since += 1;
  }
  if (wrong > spare / 2) return false;

  // Chien and Forney: which bytes, and what they should have been.
  const at = (numbers: number[], x: number) => numbers.reduceRight((sum, number) => multiply(sum, x) ^ number, 0);
  const size = Array.from({ length: spare }, (_, i) => {
    let sum = 0;
    for (let j = 0; j <= i; j += 1) sum ^= multiply(rule[j], checks[i - j]);
    return sum;
  });
  const slope = rule.slice(1).map((number, i) => (i % 2 === 0 ? number : 0));
  let mended = 0;
  for (let place = 0; place < block.length; place += 1) {
    const back = EXP[(255 - place) % 255];
    if (at(rule, back) !== 0) continue;
    const bottom = at(slope, back);
    if (!bottom) return false;
    block[block.length - 1 - place] ^= multiply(EXP[place], divide(at(size, back), bottom));
    mended += 1;
  }
  return mended === wrong;
}

/** What the bytes say. Null for kinds of text this app never writes. */
function words(bytes: number[], size: number): string | null {
  let at = 0;
  const take = (count: number) => {
    let value = 0;
    for (let i = 0; i < count; i += 1, at += 1) value = value * 2 + (((bytes[at >> 3] ?? 0) >> (7 - (at & 7))) & 1);
    return value;
  };
  if (take(4) !== 4) return null;
  const length = take(size < 10 ? 8 : 16);
  if (at + length * 8 > bytes.length * 8) return null;
  return new TextDecoder().decode(Uint8Array.from({ length }, () => take(8)));
}

/** Puts the squares of a code onto the picture, from four places known in both. */
function mapping(squares: Point[], dots: Point[]): (col: number, row: number) => Point {
  const lines: number[][] = [];
  squares.forEach(({ x: u, y: v }, i) => {
    const { x, y } = dots[i];
    lines.push([u, v, 1, 0, 0, 0, -u * x, -v * x, x], [0, 0, 0, u, v, 1, -u * y, -v * y, y]);
  });
  for (let i = 0; i < 8; i += 1) {
    let best = i;
    for (let j = i + 1; j < 8; j += 1) if (Math.abs(lines[j][i]) > Math.abs(lines[best][i])) best = j;
    [lines[i], lines[best]] = [lines[best], lines[i]];
    for (let j = 0; j < 8; j += 1) {
      if (j === i) continue;
      const factor = lines[j][i] / lines[i][i];
      for (let k = i; k < 9; k += 1) lines[j][k] -= factor * lines[i][k];
    }
  }
  const [a, b, c, d, e, f, g, h] = lines.map((line, i) => line[8] / line[i]);
  return (u, v) => {
    const depth = g * u + h * v + 1;
    return { x: (a * u + b * v + c) / depth, y: (d * u + e * v + f) / depth };
  };
}

/**
 * What the QR code in this picture says. Null when there is none to read yet; an empty text for a
 * code that is clearly there but is not one of ours.
 */
export function readQr(picture: Picture): string | null {
  const { width, height } = picture;
  const dark = darkDots(picture);
  const isDark = (x: number, y: number) => {
    const col = Math.round(x);
    const row = Math.round(y);
    return col >= 0 && row >= 0 && col < width && row < height && dark[row * width + col] === 1;
  };

  /** Measures a corner square along a line through a point: the width of one square, and how far off the middle the point is. */
  const across = (point: Point, dx: number, dy: number): { square: number; off: number } | null => {
    if (!isDark(point.x, point.y)) return null;
    const runs = [0, 0, 0, 0, 0];
    let ahead = 0;
    for (const way of [1, -1]) {
      const end = way === 1 ? 4 : 0;
      let run = 2;
      let on = true;
      for (let i = way === 1 ? 0 : 1; ; i += 1) {
        const x = point.x + dx * i * way;
        const y = point.y + dy * i * way;
        const outside = x < -0.5 || y < -0.5 || x >= width - 0.5 || y >= height - 0.5;
        if (outside && run !== end) return null;
        if (outside || isDark(x, y) !== on) {
          if (run === end) break;
          run += way;
          on = !on;
        }
        runs[run] += 1;
      }
      if (way === 1) ahead = runs[2];
    }
    const square = squareWidth(runs);
    return square ? { square, off: (2 * ahead - runs[2] - 1) / 2 } : null;
  };

  // The three corner squares.
  const corners: Corner[] = [];
  const look = (x: number, y: number) => {
    const down = across({ x: Math.round(x), y }, 0, 1);
    if (!down) return;
    const level = across({ x: Math.round(x), y: Math.round(y + down.off) }, 1, 0);
    if (!level || Math.max(down.square, level.square) > 1.8 * Math.min(down.square, level.square)) return;
    const middle = { x: Math.round(x) + level.off, y: y + down.off };
    if (!across({ x: Math.round(middle.x), y: Math.round(middle.y) }, 1, 1)) return;
    const square = (down.square + level.square) / 2;
    const known = corners.find((corner) => distance(corner, middle) < 2 * corner.square);
    if (!known) corners.push({ ...middle, square, seen: 1 });
    else {
      known.seen += 1;
      known.x += (middle.x - known.x) / known.seen;
      known.y += (middle.y - known.y) / known.seen;
      known.square += (square - known.square) / known.seen;
    }
  };
  for (let y = 0; y < height; y += 2) {
    const runs = [0, 0, 0, 0, 0];
    let on = 0;
    for (let x = 0; x <= width; x += 1) {
      const now = x < width ? dark[y * width + x] : 1 - on;
      if (now !== on) {
        if (on && squareWidth(runs)) look(x - runs[4] - runs[3] - (runs[2] + 1) / 2, y);
        for (let i = 0; i < 4; i += 1) runs[i] = runs[i + 1];
        runs[4] = 0;
        on = now;
      }
      runs[4] += 1;
    }
  }

  // Three of them that could be one code: about the same size, two even sides and a square corner.
  const likely = corners.filter((corner) => corner.seen > 1).sort((a, b) => b.seen - a.seen).slice(0, 10);
  const threes: Array<{ topLeft: Corner; topRight: Corner; bottomLeft: Corner; oddness: number }> = [];
  for (const topLeft of likely) {
    for (const [i, one] of likely.entries()) {
      for (const other of likely.slice(i + 1)) {
        if (one === topLeft || other === topLeft) continue;
        const sides = [distance(topLeft, one), distance(topLeft, other)];
        const sizes = [topLeft.square, one.square, other.square];
        const lean = ((one.x - topLeft.x) * (other.x - topLeft.x) + (one.y - topLeft.y) * (other.y - topLeft.y)) / (sides[0] * sides[1]);
        const uneven = 1 - Math.min(...sides) / Math.max(...sides);
        const mixed = Math.max(...sizes) / Math.min(...sizes) - 1;
        if (Math.abs(lean) > 0.5 || uneven > 0.45 || mixed > 0.9 || Math.min(...sides) < 8 * topLeft.square) continue;
        const turned = (one.x - topLeft.x) * (other.y - topLeft.y) < (one.y - topLeft.y) * (other.x - topLeft.x);
        threes.push({ topLeft, topRight: turned ? other : one, bottomLeft: turned ? one : other, oddness: Math.abs(lean) + uneven + mixed });
      }
    }
  }

  let notOurs = false;
  for (const { topLeft, topRight, bottomLeft } of threes.sort((a, b) => a.oddness - b.oddness).slice(0, 8)) {
    /** How many squares wide the code is, going by one of its sides. */
    const along = (from: Corner, to: Corner) => {
      const long = distance(from, to);
      const [dx, dy] = [(to.x - from.x) / long, (to.y - from.y) / long];
      const one = [across(from, dx, dy)?.square ?? from.square, across(to, dx, dy)?.square ?? to.square];
      return (2 * long) / (one[0] + one[1]) + 7;
    };
    const guess = Math.round(((along(topLeft, topRight) + along(topLeft, bottomLeft)) / 2 - 17) / 4);
    for (const size of [guess, guess - 1, guess + 1]) {
      if (size < 1 || size > BLOCKS.length) continue;
      const result = readAt(isDark, size, topLeft, topRight, bottomLeft);
      if (result) return result;
      if (result === '') notOurs = true;
    }
  }
  return notOurs ? '' : null;
}

function readAt(isDark: (x: number, y: number) => boolean, size: number, topLeft: Point, topRight: Point, bottomLeft: Point): string | null {
  const width = 17 + size * 4;
  const right = { x: (topRight.x - topLeft.x) / (width - 7), y: (topRight.y - topLeft.y) / (width - 7) };
  const down = { x: (bottomLeft.x - topLeft.x) / (width - 7), y: (bottomLeft.y - topLeft.y) / (width - 7) };
  const flat = (col: number, row: number): Point => ({
    x: topLeft.x + right.x * (col - 3.5) + down.x * (row - 3.5),
    y: topLeft.y + right.y * (col - 3.5) + down.y * (row - 3.5),
  });

  // The fourth place is the small square near the last corner. A tilted phone moves it a little.
  const known = [{ x: 3.5, y: 3.5 }, { x: width - 3.5, y: 3.5 }, { x: 3.5, y: width - 3.5 }];
  const maps = [mapping([...known, { x: width - 3.5, y: width - 3.5 }], [topLeft, topRight, bottomLeft, flat(width - 3.5, width - 3.5)])];
  if (size > 1) {
    const middle = width - 6.5;
    let most = 0;
    let places: Point[] = [];
    for (let row = middle - 6; row <= middle + 6; row += 0.4) {
      for (let col = middle - 6; col <= middle + 6; col += 0.4) {
        const centre = flat(col, row);
        if (!isDark(centre.x, centre.y)) continue;
        let same = 0;
        for (let r = -2; r <= 2; r += 1) {
          for (let c = -2; c <= 2; c += 1) {
            const { x, y } = flat(col + c, row + r);
            if (isDark(x, y) === (Math.max(Math.abs(r), Math.abs(c)) !== 1)) same += 1;
          }
        }
        if (same > most) [most, places] = [same, []];
        if (same === most) places.push({ x: col, y: row });
      }
    }
    if (most >= 21) {
      const near = places.reduce((a, b) => (distance(b, { x: middle, y: middle }) < distance(a, { x: middle, y: middle }) ? b : a));
      const together = places.filter((place) => distance(place, near) < 1.2);
      const spot = flat(together.reduce((sum, p) => sum + p.x, 0) / together.length, together.reduce((sum, p) => sum + p.y, 0) / together.length);
      maps.unshift(mapping([...known, { x: middle, y: middle }], [topLeft, topRight, bottomLeft, spot]));
    }
  }

  let notOurs = false;
  for (const map of maps) {
    const square = (row: number, col: number): boolean => {
      let on = 0;
      for (const [dr, dc] of [[0, 0], [0.2, 0.2], [0.2, -0.2], [-0.2, 0.2], [-0.2, -0.2]]) {
        const { x, y } = map(col + 0.5 + dc, row + 0.5 + dr);
        if (isDark(x, y)) on += 1;
      }
      return on > 2;
    };
    // The dotted lines between the corners must be there, or this is not a code of this size.
    let dots = 0;
    for (let i = 8; i < width - 8; i += 1) dots += Number(square(6, i) === (i % 2 === 0)) + Number(square(i, 6) === (i % 2 === 0));
    if (dots < 0.8 * 2 * (width - 16)) continue;

    const notes = [0, 1].map((copy) => notePlaces(width).reduce((sum, places, i) => sum | (Number(square(...places[copy])) << i), 0));
    const wrongIn = (mask: number) => notes.map((note) => (note ^ noteFor(mask)).toString(2).replace(/0/g, '').length);
    const mask = MASKS.map((_, i) => i).reduce((a, b) => (Math.min(...wrongIn(b)) < Math.min(...wrongIn(a)) ? b : a));
    if (Math.min(...wrongIn(mask)) > 3) {
      notOurs ||= notes[0] === notes[1];
      continue;
    }

    const [spare, lengths] = BLOCKS[size - 1];
    const bytes = new Array<number>(lengths.reduce((sum, length) => sum + length + spare, 0)).fill(0);
    eachDataSquare(fixedSquares(size), (r, c, nth) => {
      if (nth >> 3 < bytes.length && square(r, c) !== MASKS[mask](r, c)) bytes[nth >> 3] |= 128 >> (nth & 7);
    });
    const blocks: number[][] = lengths.map(() => []);
    let next = 0;
    for (let i = 0; i < Math.max(...lengths); i += 1) blocks.forEach((block, b) => i < lengths[b] && block.push(bytes[next++]));
    for (let i = 0; i < spare; i += 1) for (const block of blocks) block.push(bytes[next++]);
    if (!blocks.every((block) => repairBlock(block, spare))) continue;
    return words(blocks.flatMap((block, b) => block.slice(0, lengths[b])), size) ?? '';
  }
  return notOurs ? '' : null;
}
