import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const files = (folder: string): string[] =>
  fs.readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(folder, entry.name);
    return entry.isDirectory() ? files(full) : entry.name.endsWith('.tsx') ? [full] : [];
  });

test('Every page, sheet and bar stays clear of the phone\u2019s clock and its own buttons', () => {
  // Without this the phone never says how much room it needs.
  assert.match(fs.readFileSync('index.html', 'utf8'), /name="viewport"[^>]*viewport-fit=cover/);

  const wrong: string[] = [];
  for (const file of files('src')) {
    for (const [, classes] of fs.readFileSync(file, 'utf8').matchAll(/className=\{?["'`]([^"'`]*)/g)) {
      const has = (name: string) => classes.split(/\s+/).includes(name);
      const say = (what: string) => wrong.push(`${path.basename(file)}: ${what} | ${classes.slice(0, 60)}`);
      // The phone app cannot answer env(), so only index.css asks for it, next to what the app works out.
      if (classes.includes('env(safe-area')) say('use the classes in index.css');
      if ((has('sticky') || has('fixed')) && has('top-0')) say('use top-phone');
      if (has('fixed') && has('bottom-0')) say('use phone-bar');
      if (has('fixed') && has('inset-0') && has('overflow-y-auto') && !has('pt-phone')) say('a full screen needs pt-phone');
      if ((has('min-h-screen') || has('min-h-dvh')) && !has('pt-phone')) say('a whole page needs pt-phone');
    }
  }
  // The wallet's outer frame: the page inside it leaves the room.
  assert.deepEqual(wrong, ['App.tsx: a whole page needs pt-phone | min-h-screen flex flex-col bg-surface text-ink antialiased t']);
});

test('A page never shows through the phone\u2019s own buttons while it is moved', () => {
  const css = fs.readFileSync('src/index.css', 'utf8');
  const strip = /body::after \{([^}]*)\}/.exec(css)![1];
  assert.match(strip, /position: fixed/);
  assert.match(strip, /height: max\(env\(safe-area-max-inset-bottom, 36px\), var\(--app-bottom, 0px\)\)/);
  assert.match(strip, /background: var\(--color-surface-card\)/);
  // The tabs, the bars and the sheets have levels of their own, and stay above the strip.
  const level = Number(/z-index: (\d+)/.exec(strip)![1]);
  for (const file of files('src')) {
    for (const [, above] of fs.readFileSync(file, 'utf8').matchAll(/\bz-\[?(\d+)\]?/g)) assert.ok(Number(above) > level, `${path.basename(file)}: z-${above}`);
  }
  // A sheet that moves by itself stops at its border, which is as high as the phone's buttons.
  for (const name of ['pb-phone', 'pb-safe']) assert.match(css, new RegExp(`@utility ${name} \\{\\s*border-bottom: max\\(env\\(safe-area`));
});
