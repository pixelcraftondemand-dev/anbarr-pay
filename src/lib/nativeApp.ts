/**
 * The few things the website does differently inside the Anbarr Pay phone app (see mobile/).
 * The app is this same site in a native shell, which adds "AnbarrPayApp/<version>" to the
 * user agent and, on Android, a `window.anbarrApp` message channel.
 */
interface AppChannel {
  postMessage: (message: string) => void;
}

declare global {
  interface Window {
    anbarrApp?: AppChannel;
    /** Called by the Android app when Back is pressed. False means "nothing left to close". */
    anbarrBack?: () => boolean;
  }
}

export function isNativeAppAgent(userAgent: string): boolean {
  return /\bAnbarrPayApp\//.test(userAgent);
}

export function isNativeApp(): boolean {
  return typeof navigator !== 'undefined' && isNativeAppAgent(navigator.userAgent);
}

/** The usual size of an Android phone's clock bar, and of its Back, Home and Recent apps buttons. */
export const USUAL_BARS = { top: 44, bottom: 48 } as const;

/**
 * How much room pages leave at the top and bottom inside the app, in CSS pixels. When the phone
 * says how big its bars are, those numbers are used already (see index.css). Otherwise a page as
 * tall as the screen lies under both bars, and a shorter one already stops at them.
 */
export function roomForBars(reported: number, screenHeight: number, pageHeight: number): { top: number; bottom: number } {
  return reported > 0 || screenHeight - pageHeight > 16 ? { top: 0, bottom: 0 } : { ...USUAL_BARS };
}

/** What the phone itself says about its bars: 0 when it says nothing. */
function reportedBars(): number {
  const probe = document.createElement('div');
  probe.style.cssText =
    'position:fixed;visibility:hidden;padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)';
  document.body.append(probe);
  const size = probe.offsetHeight;
  probe.remove();
  return size;
}

function leaveRoomForBars() {
  const room = roomForBars(reportedBars(), window.screen.height, window.innerHeight);
  const root = document.documentElement;
  root.style.setProperty('--app-top', `${room.top}px`);
  root.style.setProperty('--app-bottom', `${room.bottom}px`);
}

/** The boxes that bring up the phone's keyboard. */
const TYPED_IN = 'textarea, input:not([type=checkbox], [type=radio], [type=range], [type=file], [type=button], [type=submit])';

/**
 * In the app the keyboard can lie over the page without the page getting shorter, which hides the
 * box somebody is typing in. The page then gets longer, and the box moves to the middle.
 */
function seeWhatYouType() {
  let tapped = 0;
  const typing = () => document.activeElement?.matches(TYPED_IN);
  // Going from one box to the next is still typing, so this looks a moment later.
  const done = () => window.setTimeout(() => typing() || delete document.documentElement.dataset.typing, 100);
  document.addEventListener('pointerdown', () => (tapped = Date.now()), true);
  document.addEventListener('focusout', done);
  document.addEventListener('focusin', ({ target: box }) => {
    // Only a tap brings up the keyboard; a page that puts the cursor in a box by itself does not.
    if (!(box instanceof HTMLElement) || !box.matches(TYPED_IN) || Date.now() - tapped > 1000) return;
    window.setTimeout(() => {
      const seen = window.visualViewport?.height ?? window.innerHeight;
      if (document.activeElement !== box || window.screen.height - seen > 120) return;
      document.documentElement.dataset.typing = '';
      box.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }, 350);
  });
}

/** Called once, before the first page is drawn. Does nothing in a browser. */
export function fitPhoneApp(): void {
  if (!isNativeApp()) return;
  leaveRoomForBars();
  window.addEventListener('resize', leaveRoomForBars);
  seeWhatYouType();
}

/** iPhones do not open the dialler for codes with * or #, so those need copying instead. */
export function cannotDialCodes(): boolean {
  return typeof navigator !== 'undefined' && /iphone|ipad|ipod/i.test(navigator.userAgent);
}

export function dialHref(code: string): string {
  return `tel:${code.replace(/#/g, '%23')}`;
}

function send(message: Record<string, string>) {
  try {
    window.anbarrApp?.postMessage(JSON.stringify(message));
  } catch {
    // An older app version: the page works the same without it.
  }
}

/** Matches the phone's bottom bar to the light or dark look chosen in the wallet. */
export function tellAppTheme(theme: 'light' | 'dark') {
  send({ type: 'theme', value: theme });
}

/** The phone's own share sheet, which Android's in-app browser does not provide by itself. */
export function shareSheet(): ((data: { title: string; text: string; url: string }) => Promise<void>) | null {
  if (typeof navigator === 'undefined') return null;
  if (typeof navigator.share === 'function') return (data) => navigator.share(data);
  if (isNativeApp() && window.anbarrApp) {
    return async ({ title, text, url }) => send({ type: 'share', title, text: `${text} ${url}` });
  }
  return null;
}


/** Presses the Close or Back button of whatever is open on top. False when nothing is. */
export function closeTopmost(doc: Document = document): boolean {
  const dialogs = [...doc.querySelectorAll<HTMLElement>('[role="dialog"]')];
  const scope = dialogs.at(-1) ?? doc.querySelector<HTMLElement>('main');
  if (!scope) return false;
  const buttons = [...scope.querySelectorAll<HTMLButtonElement>('button[aria-label]')];
  const called = (words: RegExp) => buttons.find((el) => words.test(el.getAttribute('aria-label') ?? ''));
  // One step back when there is one, and only then out of the whole thing.
  const button = called(/^back\b/i) ?? called(/^(close|cancel)\b/i);
  // A dialog whose button is switched off is busy with a payment: stay put rather than leave it.
  if (button) {
    if (!button.disabled) button.click();
    return true;
  }
  // Sheets without a button close when the dimmed area around them is tapped.
  dialogs.at(-1)?.click();
  return dialogs.length > 0;
}
