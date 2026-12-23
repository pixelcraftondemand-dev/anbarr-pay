import { useEffect } from 'react';
import { isNativeApp } from './nativeApp';

/**
 * The phone's Back button on the website. Everything a tap opens (a screen, a window) adds one step
 * to the browser's history, so Back closes the last one instead of leaving Anbarr Pay.
 *
 * What is open is counted here, and the history is kept at the same number of steps. Steps are
 * added right after the tap: browsers skip steps that a page adds by itself.
 *
 * The phone app does not need this: Android asks `window.anbarrBack` instead.
 */
let open = 0;
let moving = false;
let planned = 0;

const stepsNow = (): number => Number((window.history.state as { steps?: number } | null)?.steps ?? 0);

function match() {
  // Inside a shop's page the history is the shop's.
  if (moving || isNativeApp() || window.parent !== window) return;
  const now = stepsNow();
  if (now > open) {
    moving = true;
    window.history.go(open - now);
  }
  for (let step = now + 1; step <= open; step += 1) window.history.pushState({ steps: step }, '');
}

/** One window closing while another opens counts as no change, so this waits for both. */
function matchSoon() {
  window.clearTimeout(planned);
  planned = window.setTimeout(match, 0);
}

/** While this is on the screen, there are this many more things Back can close. */
export function useBackSteps(count: number): void {
  useEffect(() => {
    if (count <= 0) return;
    open += count;
    matchSoon();
    return () => {
      open -= count;
      matchSoon();
    };
  }, [count]);
}

/** `goBack` closes one thing. It is called once for each press of the browser's Back button. */
export function onBackButton(goBack: () => void): () => void {
  // After a reload everything is closed again, but the browser still has the old steps.
  matchSoon();
  const pressed = () => {
    if (moving) moving = false;
    else if (stepsNow() < open) goBack();
    matchSoon();
  };
  window.addEventListener('popstate', pressed);
  return () => window.removeEventListener('popstate', pressed);
}
