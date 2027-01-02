/** Puts text on the phone's clipboard. Older phones refuse the modern way, so the old way is tried next. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const box = document.createElement('textarea');
    box.value = text;
    box.setAttribute('readonly', '');
    box.style.position = 'fixed';
    box.style.opacity = '0';
    document.body.appendChild(box);
    box.select();
    let copied = false;
    try {
      copied = document.execCommand('copy');
    } catch {
      // Nothing else to try: the text stays on the screen to be selected by hand.
    }
    box.remove();
    return copied;
  }
}
