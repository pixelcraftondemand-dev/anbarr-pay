/**
 * One-time codes over WhatsApp, through Meta's WhatsApp Cloud API and an approved
 * AUTHENTICATION template (the copy-code kind). Off unless WHATSAPP_CODES is "on" and the token,
 * the sending number's id and the template name are all set. See docs/WHATSAPP_CODES.md.
 *
 * Meta fixes the wording of authentication templates ("<code> is your verification code.") and
 * allows no links, so the only things we send are the code and the template's name.
 */

type FetchLike = (url: string, init: RequestInit) => Promise<Response>;
type Env = Record<string, string | undefined>;

export interface WhatsAppCodeConfig {
  token: string;
  phoneNumberId: string;
  template: string;
  language: string;
  version: string;
  /** Code messages one number may get per hour before we stop sending to it. */
  perNumberPerHour: number;
}

export type WhatsAppSendResult = { ok: true; messageId?: string } | { ok: false; reason: 'bad_number' | 'too_many' | 'refused' | 'unreachable' };

const REQUEST_TIMEOUT_MS = 8_000;
const HOUR_MS = 60 * 60 * 1000;

/** The settings when WhatsApp codes are switched on and complete, otherwise null. */
export function whatsAppCodeConfig(env: Env = process.env): WhatsAppCodeConfig | null {
  if (String(env.WHATSAPP_CODES || 'off').trim().toLowerCase() !== 'on') return null;
  const token = env.WHATSAPP_TOKEN?.trim();
  const phoneNumberId = env.WHATSAPP_PHONE_NUMBER_ID?.trim();
  const template = env.WHATSAPP_CODE_TEMPLATE?.trim();
  if (!token || !phoneNumberId || !template) {
    console.error('[whatsapp] WHATSAPP_CODES is "on" but WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID or WHATSAPP_CODE_TEMPLATE is missing; codes go by email');
    return null;
  }
  const limit = Number.parseInt(env.WHATSAPP_CODES_PER_NUMBER_HOUR || '', 10);
  return {
    token,
    phoneNumberId,
    template,
    language: env.WHATSAPP_TEMPLATE_LANGUAGE?.trim() || 'en',
    version: env.WHATSAPP_API_VERSION?.trim() || 'v26.0',
    perNumberPerHour: Number.isFinite(limit) && limit > 0 ? limit : 5,
  };
}

/**
 * The number as WhatsApp wants it: country code and digits, no "+". Local Sierra Leone numbers
 * (076 123 456, 76123456) get 232 in front. Anything that cannot be a phone number gives null.
 */
export function whatsAppNumber(raw: string): string | null {
  const text = String(raw || '').trim();
  const digits = text.replace(/\D/g, '');
  let full: string;
  if (text.startsWith('+') || text.startsWith('00')) full = text.startsWith('00') ? digits.slice(2) : digits;
  else if (digits.startsWith('232')) full = digits;
  else if (digits.length === 9 && digits.startsWith('0')) full = `232${digits.slice(1)}`;
  else if (digits.length === 8) full = `232${digits}`;
  else return null;
  if (full.startsWith('232') && full.length !== 11) return null;
  return full.length >= 8 && full.length <= 15 ? full : null;
}

/**
 * Counts code messages per number in this server process. On Vercel each instance keeps its own
 * count, so this is a brake on one runaway caller, not an exact quota; the per-IP limit on the
 * code routes and the per-number limits in embedded checkout still apply on top.
 */
export function createNumberLimiter(now: () => number = Date.now) {
  const sent = new Map<string, number[]>();
  return {
    allow(number: string, max: number): boolean {
      const cutoff = now() - HOUR_MS;
      const recent = (sent.get(number) ?? []).filter((ts) => ts > cutoff);
      if (recent.length >= max) {
        sent.set(number, recent);
        return false;
      }
      recent.push(now());
      sent.set(number, recent);
      if (sent.size > 20_000) {
        for (const [key, stamps] of sent) {
          if (!stamps.some((ts) => ts > cutoff)) sent.delete(key);
        }
      }
      return true;
    },
  };
}

const defaultLimiter = createNumberLimiter();

/** The Cloud API request body for a copy-code authentication template. */
export function codeMessageBody(to: string, code: string, config: Pick<WhatsAppCodeConfig, 'template' | 'language'>) {
  return {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'template',
    template: {
      name: config.template,
      language: { code: config.language },
      // Meta wants the code twice: once for the message text and once for the copy-code button.
      components: [
        { type: 'body', parameters: [{ type: 'text', text: code }] },
        { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: code }] },
      ],
    },
  };
}

/** Sends one code. Never throws, and never puts the token or the code in the log. */
export async function sendWhatsAppCode(
  rawNumber: string,
  code: string,
  config: WhatsAppCodeConfig,
  deps: { fetcher?: FetchLike; limiter?: ReturnType<typeof createNumberLimiter> } = {},
): Promise<WhatsAppSendResult> {
  const to = whatsAppNumber(rawNumber);
  if (!to) return { ok: false, reason: 'bad_number' };
  if (!(deps.limiter ?? defaultLimiter).allow(to, config.perNumberPerHour)) {
    console.warn(`[whatsapp] code limit reached for a number ending ${to.slice(-3)}`);
    return { ok: false, reason: 'too_many' };
  }
  const fetcher = deps.fetcher ?? (fetch as FetchLike);
  try {
    const res = await fetcher(
      `https://graph.facebook.com/${encodeURIComponent(config.version)}/${encodeURIComponent(config.phoneNumberId)}/messages`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(codeMessageBody(to, code, config)),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
    );
    if (!res.ok) {
      // Meta says why (an unapproved template, a bad token, a number it will not message).
      const reason = await res
        .json()
        .then((body: { error?: { message?: unknown; code?: unknown } }) =>
          `${body?.error?.code ?? ''} ${typeof body?.error?.message === 'string' ? body.error.message.slice(0, 200) : ''}`.trim(),
        )
        .catch(() => '');
      console.error(`[whatsapp] Cloud API refused a code message (HTTP ${res.status}${reason ? `: ${reason}` : ''})`);
      return { ok: false, reason: 'refused' };
    }
    const body = (await res.json().catch(() => null)) as { messages?: Array<{ id?: unknown }> } | null;
    const messageId = typeof body?.messages?.[0]?.id === 'string' ? body.messages[0].id : undefined;
    return { ok: true, messageId };
  } catch (err) {
    console.error('[whatsapp] could not reach the Cloud API:', err instanceof Error ? err.name : 'error');
    return { ok: false, reason: 'unreachable' };
  }
}
