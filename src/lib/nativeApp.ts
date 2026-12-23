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
