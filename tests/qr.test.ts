import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { errorCorrection, qrSquares } from '../src/lib/qr';

const print = (text: string, mask?: number) =>
  crypto.createHash('sha256').update(qrSquares(text, mask).map((row) => row.map((on) => (on ? 1 : 0)).join('')).join('\n')).digest('hex').slice(0, 16);

test('QR codes are square for square what another QR maker draws', () => {
  // The two worked examples every QR guide uses.
  assert.deepEqual(errorCorrection([16, 32, 12, 86, 97, 128, 236, 17, 236, 17, 236, 17, 236, 17, 236, 17], 10), [165, 36, 212, 193, 237, 54, 199, 135, 44, 85]);
  assert.deepEqual(errorCorrection([32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17], 10), [196, 35, 39, 119, 235, 215, 231, 226, 93, 23]);

  // Compared on 2026-12-22 with the encoder inside npm (qrcode-terminal 0.12.0): the same squares
  // for all 8 masks and all 10 sizes. These are the prints of three of them.
  const checked: Array<[string, number, string[]]> = [
    ['https://anbarrpay.com/?to=aminata_sesay', 29, ['8c57ab1cd3a881ba', '7118e75b5deac925', '2d4ba8356fc7b5c0', 'd8084b271c64ed87', '6f5ba1f6961bb1b7', '3c1b95ac4c0749ee', 'a34e7ee1ac6bd9c2', 'c5bf950dea162eb9']],
    ['https://anbarrpay.com/?to=mo_kamara&amount=1250.50&for=Rice', 33, ['925bd0a55f5b26a2', '9afb114c0d302530', '118c391f8cb1b6a6', '13366ec942ea0d1c', '425e0932c68b3b20', '80aedaeb3850dc81', '90e1f98c459d9e1b', '69d634d23f30007f']],
    ['x'.repeat(213), 57, ['f8a692e420006d88', '84cf7020eecab23c', 'c3d58fa09f509305', 'e4c0d72530aee815', 'd566745b691a4810', '919daa13cee1a6ec', 'f6bd86bea4cbe32e', 'a67e7f68b8b6bc32']],
  ];
  for (const [text, width, prints] of checked) {
    assert.equal(qrSquares(text).length, width);
    assert.deepEqual(prints.map((_, mask) => print(text, mask)), prints);
    assert.ok(prints.includes(print(text)), 'the code people see is one of them');
  }
  assert.throws(() => qrSquares('x'.repeat(214)), /Too long/);
});
