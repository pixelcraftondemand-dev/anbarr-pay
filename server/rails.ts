import crypto from 'node:crypto';
import { sendPinnedHttpsWebhook, validateHttpsWebhookUrl } from './security.ts';
import { sendWhatsAppCode, whatsAppCodeConfig } from './whatsapp.ts';

export interface OtpDispatchResult {
  ok: true;
  deliveredVia: 'provider' | 'sandbox';
  sandboxCode?: string;
  /** Set when a phone code went out on WhatsApp, or went to the account's email instead. */
  sentVia?: 'whatsapp' | 'email';
}

/**
 * Which one-time codes this deployment can really deliver. phoneVia is 'whatsapp' when phone
 * codes go out as WhatsApp messages, so screens can say "WhatsApp code" instead of "text".
 */
export function otpChannels(isProd: boolean): { email: boolean; phone: boolean; phoneVia?: 'whatsapp' } {
  if (process.env.OTP_DELIVERY_WEBHOOK_URL?.trim()) return { email: true, phone: true };
  const resend = Boolean(process.env.RESEND_API_KEY?.trim() && process.env.OTP_FROM_EMAIL?.trim());
  if (whatsAppCodeConfig()) return { email: resend || !isProd, phone: true, phoneVia: 'whatsapp' };
  return { email: resend || !isProd, phone: !isProd };
}

function resendConfigured() {
  return Boolean(process.env.RESEND_API_KEY?.trim() && process.env.OTP_FROM_EMAIL?.trim());
}

async function emailCode(destination: string, code: string) {
  await sendEmail(
    destination,
    `${code} is your Anbarr Pay code`,
    `Your Anbarr Pay code is ${code}. It works for 10 minutes.\n\nNobody from Anbarr Pay will ever ask you for it. If you did not request it, ignore this email.`,
  );
}

async function sendEmail(to: string, subject: string, text: string) {
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.RESEND_API_KEY!.trim()}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: process.env.OTP_FROM_EMAIL!.trim(),
      to: [to],
      subject,
      text,
    }),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    // Resend says why (e.g. the domain is not verified yet); keep that in the server log.
    const reason = await res
      .json()
      .then((body: { message?: unknown }) => (typeof body?.message === 'string' ? body.message.slice(0, 200) : ''))
      .catch(() => '');
    throw new Error(`Resend returned HTTP ${res.status}${reason ? `: ${reason}` : ''}`);
  }
}

/** Emails the owner at SECURITY_ALERT_EMAIL that something waits for them, when email sending is set up. */
export async function sendOwnerNote(subject: string, text: string): Promise<void> {
  const to = process.env.SECURITY_ALERT_EMAIL?.trim();
  if (!to || !process.env.RESEND_API_KEY?.trim() || !process.env.OTP_FROM_EMAIL?.trim()) return;
  await sendEmail(to, subject, text);
}

/** The same for a high or critical security alert. */
export const sendSecurityAlert = (alert: { title: string; detail: string; advice: string; severity: string }) =>
  sendOwnerNote(
    `${alert.severity === 'critical' ? 'Urgent' : 'Security alert'}: ${alert.title}`,
    `${alert.detail}\n\nWhat to do: ${alert.advice}\n\nOpen your Anbarr Pay admin console for the details.`,
  );

export async function dispatchPinResetOtp(params: {
  channel: 'email' | 'phone';
  destination: string;
  code: string;
  userName: string;
  isProd: boolean;
  /**
   * For a phone code: the account's email, used when WhatsApp refuses or cannot be reached. Leave
   * it out where saying "we emailed you instead" would tell a stranger the number has an account.
   */
  fallbackEmail?: string;
}): Promise<OtpDispatchResult | { ok: false; error: string }> {
  const webhookUrl = process.env.OTP_DELIVERY_WEBHOOK_URL?.trim();
  if (webhookUrl) {
    const check = validateHttpsWebhookUrl(webhookUrl);
    if (check.ok === false || !check.url) {
      return { ok: false, error: 'OTP delivery endpoint configuration is invalid.' };
    }
    try {
      const payload = JSON.stringify({
        channel: params.channel,
        destination: params.destination,
        code: params.code,
        userName: params.userName,
        app: 'Anbarr Pay',
      });
      const authToken = process.env.OTP_DELIVERY_AUTH_TOKEN?.trim();
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (authToken) {
        headers.Authorization = `Bearer ${authToken}`;
      }
      const res = await sendPinnedHttpsWebhook(check.url, headers, payload, 5000);
      if (res.status >= 200 && res.status < 300) {
        return { ok: true, deliveredVia: 'provider' };
      }
      return { ok: false, error: `OTP delivery provider returned HTTP ${res.status}.` };
    } catch {
      return { ok: false, error: 'Unable to reach OTP delivery provider.' };
    }
  }

  const whatsApp = params.channel === 'phone' ? whatsAppCodeConfig() : null;
  if (whatsApp) {
    const sent = await sendWhatsAppCode(params.destination, params.code, whatsApp);
    if (sent.ok) return { ok: true, deliveredVia: 'provider', sentVia: 'whatsapp' };
    if (params.fallbackEmail && resendConfigured()) {
      try {
        await emailCode(params.fallbackEmail, params.code);
        return { ok: true, deliveredVia: 'provider', sentVia: 'email' };
      } catch (err) {
        console.error('[otp] email fallback failed:', err instanceof Error ? err.message : err);
      }
    }
    return {
      ok: false,
      error:
        sent.reason === 'too_many'
          ? 'Too many codes were sent to that number. Wait an hour, or use your email address.'
          : sent.reason === 'bad_number'
            ? 'That phone number cannot get WhatsApp messages. Use your email address.'
            : 'We could not send the WhatsApp message. Try again in a minute, or use your email address.',
    };
  }

  if (params.channel === 'email' && resendConfigured()) {
    try {
      await emailCode(params.destination, params.code);
      return { ok: true, deliveredVia: 'provider' };
    } catch (err) {
      console.error('[otp] email delivery failed:', err instanceof Error ? err.message : err);
      return { ok: false, error: 'We could not send the email. Try again in a minute.' };
    }
  }

  if (params.isProd) {
    return {
      ok: false,
      error:
        params.channel === 'email'
          ? 'Email codes are not switched on yet.'
          : 'Text message codes are not switched on yet.',
    };
  }

  return {
    ok: true,
    deliveredVia: 'sandbox',
    sandboxCode: params.code,
  };
}

export async function dispatchExternalPayoutRail(params: {
  channel: string;
  destination: string;
  amount: number;
  fee: number;
  reference: string;
}): Promise<{ railMode: 'live' | 'sandbox'; providerRef?: string }> {
  const railUrl = process.env.PAYOUT_RAIL_WEBHOOK_URL?.trim();
  if (!railUrl) {
    return { railMode: 'sandbox' };
  }
  const check = validateHttpsWebhookUrl(railUrl);
  if (check.ok === false || !check.url) {
    throw new Error('Payout rail configuration error.');
  }
  const secret = process.env.PAYOUT_RAIL_SECRET?.trim() || '';
  const body = JSON.stringify({
    channel: params.channel,
    destination: params.destination,
    amount: params.amount,
    fee: params.fee,
    currency: 'SLE',
    reference: params.reference,
  });
  const sig = secret
    ? crypto.createHmac('sha256', secret).update(body, 'utf8').digest('hex')
    : '';
  const res = await sendPinnedHttpsWebhook(
    check.url,
    {
      'Content-Type': 'application/json',
      ...(sig ? { 'X-Anbarr-Rail-Signature': sig } : {}),
    },
    body,
    6000,
  );
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`External payout rail rejected transfer (HTTP ${res.status}).`);
  }
  return { railMode: 'live', providerRef: params.reference };
}

export function generateVirtualCardPanDetails(network: 'VISA' | 'MASTERCARD' = 'VISA') {
  const prefix = network === 'MASTERCARD' ? '5399' : '4520';
  const body = Array.from({ length: 11 }, () => crypto.randomInt(0, 10)).join('');
  const partial = prefix + body;
  let sum = 0;
  for (let i = partial.length - 1; i >= 0; i -= 1) {
    let d = Number(partial[i]);
    if ((partial.length - 1 - i) % 2 === 0) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  const checkDigit = (10 - (sum % 10)) % 10;
  const fullRaw = partial + String(checkDigit);
  const fullNumber = fullRaw.replace(/(.{4})/g, '$1 ').trim();
  const last4 = fullRaw.slice(-4);
  const maskedNumber = `•••• •••• •••• ${last4}`;
  const now = new Date();
  const expMonth = String(now.getMonth() + 1).padStart(2, '0');
  const expYear = String((now.getFullYear() + 3) % 100).padStart(2, '0');
  const cvv = String(crypto.randomInt(100, 1000));
  return { fullNumber, last4, maskedNumber, expiry: `${expMonth}/${expYear}`, cvv };
}
