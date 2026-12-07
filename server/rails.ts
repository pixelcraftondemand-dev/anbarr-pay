import crypto from 'node:crypto';
import { sendPinnedHttpsWebhook, validateHttpsWebhookUrl } from './security.ts';

export interface OtpDispatchResult {
  ok: true;
  deliveredVia: 'provider' | 'sandbox';
  sandboxCode?: string;
}

export async function dispatchPinResetOtp(params: {
  channel: 'email' | 'phone';
  destination: string;
  code: string;
  userName: string;
  isProd: boolean;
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

  if (params.isProd) {
    return {
      ok: false,
      error: 'OTP delivery provider is not configured for production. Contact support.',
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

export function generateUtilityToken(): string {
  const groups = Array.from({ length: 5 }, () => String(crypto.randomInt(1000, 10000)));
  return groups.join('-');
}

export function generateVirtualCardPanDetails() {
  const digits = Array.from({ length: 12 }, () => crypto.randomInt(0, 10)).join('');
  const fullRaw = '4520' + digits;
  const fullNumber = fullRaw.replace(/(.{4})/g, '$1 ').trim();
  const last4 = fullRaw.slice(-4);
  const maskedNumber = `•••• •••• •••• ${last4}`;
  const now = new Date();
  const expMonth = String(now.getMonth() + 1).padStart(2, '0');
  const expYear = String((now.getFullYear() + 3) % 100).padStart(2, '0');
  const cvv = String(crypto.randomInt(100, 1000));
  return { fullNumber, last4, maskedNumber, expiry: `${expMonth}/${expYear}`, cvv };
}
