import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { closeTopmost, dialHref, isNativeAppAgent } from '../src/lib/nativeApp.ts';

describe('phone app', () => {
  it('knows the app from an ordinary phone browser', () => {
    const chrome = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/143.0 Mobile Safari/537.36';
    assert.equal(isNativeAppAgent(chrome), false);
    assert.equal(isNativeAppAgent(`${chrome} AnbarrPayApp/1.0`), true);
  });

  it('writes a dial code the dialler reads whole', () => {
    assert.equal(dialHref('*715*1*4455#'), 'tel:*715*1*4455%23');
  });

  const button = (label: string, disabled = false) => ({
    clicks: 0,
    disabled,
    getAttribute: () => label,
    click() {
      this.clicks++;
    },
  });
  type Button = ReturnType<typeof button>;
  const area = (...buttons: Button[]) => ({
    clicks: 0,
    querySelectorAll: () => buttons,
    click() {
      this.clicks++;
    },
  });
  type Area = ReturnType<typeof area>;
  const page = (dialogs: Area[], main: Area | null = null) =>
    ({ querySelectorAll: () => dialogs, querySelector: () => main }) as unknown as Document;

  it('Back closes only the window on top', () => {
    const under = button('Close');
    const top = button('Close');
    assert.equal(closeTopmost(page([area(under), area(button('Copy code'), top)])), true);
    assert.deepEqual([under.clicks, top.clicks], [0, 1]);
  });

  it('Back leaves a window alone while its button is off', () => {
    const busy = button('Close', true);
    assert.equal(closeTopmost(page([area(busy)])), true);
    assert.equal(busy.clicks, 0);
  });

  it('Back taps outside a sheet that has no button', () => {
    const sheet = area();
    assert.equal(closeTopmost(page([sheet])), true);
    assert.equal(sheet.clicks, 1);
  });

  it('Back does nothing on a plain screen, and never presses the PIN pad delete key', () => {
    const del = button('Backspace');
    assert.equal(closeTopmost(page([], area(del))), false);
    assert.equal(del.clicks, 0);
  });
});
