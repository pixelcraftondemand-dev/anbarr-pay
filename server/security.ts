import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import https from 'node:https';
import net from 'node:net';
import type { Request, Response, NextFunction } from 'express';

const EPHEMERAL_FALLBACK_KEY = crypto.randomBytes(32);

function getMasterEncryptionKey(): Buffer {
  const raw = process.env.ANBARR_MASTER_KEY?.trim();
  if (raw && raw.length >= 16) {
    return crypto.createHash('sha256').update(raw, 'utf8').digest();
  }
  return EPHEMERAL_FALLBACK_KEY;
}

export function encryptAtRest(plaintext: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getMasterEncryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:v1:${iv.toString('base64url')}:${tag.toString('base64url')}:${encrypted.toString('base64url')}`;
}

export function decryptAtRest(stored: string): string {
  if (!stored) return '';
  if (!stored.startsWith('enc:v1:')) {
    return stored;
  }
  const parts = stored.split(':');
  if (parts.length !== 5) {
    throw new Error('Corrupted encrypted secret envelope.');
  }
  const iv = Buffer.from(parts[2], 'base64url');
  const tag = Buffer.from(parts[3], 'base64url');
  const ciphertext = Buffer.from(parts[4], 'base64url');
  const decipher = crypto.createDecipheriv('aes-256-gcm', getMasterEncryptionKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

export function sanitizeText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().slice(0, maxLen);
}

export function normalizeHandle(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().toLowerCase().replace(/^@+/, '').replace(/[^a-z0-9_]/g, '');
}

const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 } as const;

export function hashPassword(password: string, salt: string): string {
  return crypto.scryptSync(password, salt, 64, SCRYPT_PARAMS).toString('hex');
}

export function verifyPassword(password: string, salt: string, expectedHash: string): boolean {
  const computed = crypto.scryptSync(password, salt, 64, SCRYPT_PARAMS);
  const expected = Buffer.from(expectedHash, 'hex');
  if (computed.length !== expected.length) return false;
  return crypto.timingSafeEqual(computed, expected);
}

export function hashSha256(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function verifySha256TimingSafe(rawValue: string, expectedHash: string): boolean {
  const computed = Buffer.from(hashSha256(rawValue), 'hex');
  const expected = Buffer.from(expectedHash, 'hex');
  if (computed.length !== expected.length) return false;
  return crypto.timingSafeEqual(computed, expected);
}

export function isValidPin(pin: unknown): pin is string {
  return typeof pin === 'string' && /^(?:\d{4}|\d{6})$/.test(pin);
}

export function validateIsoPinStrength(pin: string): string | null {
  if (!isValidPin(pin)) {
    return 'PIN must be 4 or 6 numeric digits.';
  }
  if (/^(\d)\1+$/.test(pin)) {
    return `Avoid repeated digits like ${pin}.`;
  }
  const digits = pin.split('').map(Number);
  const ascending = digits.every((d, i) => i === 0 || d === (digits[i - 1] + 1) % 10);
  const descending = digits.every((d, i) => i === 0 || (d + 1) % 10 === digits[i - 1]);
  if (ascending || descending) {
    return `Avoid sequential PINs like ${pin}.`;
  }
  if (
    pin.length === 4 &&
    (/^(\d{2})\1$/.test(pin) || /^(\d)\1(\d)\2$/.test(pin) || pin === '2580' || pin === '0852')
  ) {
    return 'Avoid predictable repeating or keypad patterns.';
  }
  if (
    pin.length === 6 &&
    (/^(\d{2})\1\1$/.test(pin) || /^(\d)\1(\d)\2(\d)\3$/.test(pin) || /^(\d{3})\1$/.test(pin))
  ) {
    return 'Avoid predictable repeating PIN patterns.';
  }
  return null;
}

export function isPrivateIpAddress(ip: string): boolean {
  const lower = ip.toLowerCase().replace(/^\[|\]$/g, '');
  if (lower.startsWith('::ffff:')) {
    return isPrivateIpAddress(lower.slice(7));
  }
  if (net.isIPv4(lower)) {
    const parts = lower.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (net.isIPv6(lower)) {
    if (lower === '::' || lower === '::1') return true;
    if (
      lower.startsWith('fc') ||
      lower.startsWith('fd') ||
      lower.startsWith('fe80') ||
      lower.startsWith('ff')
    ) {
      return true;
    }
    return false;
  }
  return true;
}

export function isPrivateOrLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    lower === 'localhost' ||
    lower === '127.0.0.1' ||
    lower === '::1' ||
    lower === '0.0.0.0' ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower.endsWith('.localhost')
  ) {
    return true;
  }
  if (net.isIP(lower)) {
    return isPrivateIpAddress(lower);
  }
  if (/^10\./.test(lower) || /^192\.168\./.test(lower) || /^169\.254\./.test(lower)) {
    return true;
  }
  const m172 = /^172\.(\d+)\./.exec(lower);
  if (m172) {
    const second = Number(m172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

export function validateHttpsWebhookUrl(
  raw: unknown,
): { ok: true; url?: string } | { ok: false; error: string } {
  const clean = sanitizeText(raw, 300);
  if (!clean) return { ok: true, url: undefined };
  try {
    const parsed = new URL(clean);
    if (parsed.protocol !== 'https:') {
      return { ok: false, error: 'Webhook URL must use HTTPS.' };
    }
    if (parsed.port && parsed.port !== '443') {
      return { ok: false, error: 'Webhook URL must use standard HTTPS port 443.' };
    }
    if (parsed.username || parsed.password) {
      return { ok: false, error: 'Webhook URL cannot embed credentials.' };
    }
    if (isPrivateOrLoopbackHost(parsed.hostname)) {
      return { ok: false, error: 'Webhook URL cannot point to loopback or private network addresses.' };
    }
    return { ok: true, url: parsed.toString() };
  } catch {
    return { ok: false, error: 'Enter a valid HTTPS webhook URL.' };
  }
}

export async function resolveAndPinPublicIp(
  urlString: string,
): Promise<{ ok: true; parsed: URL; ip: string; family: 4 | 6 } | { ok: false; error: string }> {
  let parsed: URL;
  try {
    parsed = new URL(urlString);
  } catch {
    return { ok: false, error: 'Invalid webhook URL.' };
  }
  if (parsed.protocol !== 'https:' || (parsed.port && parsed.port !== '443')) {
    return { ok: false, error: 'Blocked unsafe webhook protocol or port.' };
  }
  if (parsed.username || parsed.password || isPrivateOrLoopbackHost(parsed.hostname)) {
    return { ok: false, error: 'Blocked unsafe webhook destination.' };
  }
  if (net.isIP(parsed.hostname)) {
    if (isPrivateIpAddress(parsed.hostname)) {
      return { ok: false, error: 'Blocked private IP webhook destination.' };
    }
    return {
      ok: true,
      parsed,
      ip: parsed.hostname,
      family: net.isIPv6(parsed.hostname) ? 6 : 4,
    };
  }
  try {
    const records = await dns.lookup(parsed.hostname, { all: true });
    if (records.length === 0 || records.some((r) => isPrivateIpAddress(r.address))) {
      return { ok: false, error: 'Webhook hostname resolved to a private or unreachable address.' };
    }
    const primary = records[0];
    return {
      ok: true,
      parsed,
      ip: primary.address,
      family: primary.family === 6 ? 6 : 4,
    };
  } catch {
    return { ok: false, error: 'Unable to resolve webhook hostname.' };
  }
}

export async function sendPinnedHttpsWebhook(
  urlString: string,
  headers: Record<string, string>,
  body: string,
  timeoutMs = 5000,
): Promise<{ status: number; bodyText: string }> {
  const pinned = await resolveAndPinPublicIp(urlString);
  if (pinned.ok === false) {
    throw new Error(pinned.error);
  }

  return await new Promise((resolve, reject) => {
    const req = https.request(
      {
        protocol: 'https:',
        hostname: pinned.parsed.hostname,
        port: 443,
        path: `${pinned.parsed.pathname}${pinned.parsed.search}`,
        method: 'POST',
        headers: {
          ...headers,
          'Content-Length': Buffer.byteLength(body, 'utf8'),
        },
        servername: pinned.parsed.hostname,
        // Pin DNS resolution to the pre-verified public IP so DNS rebinding cannot occur between check & socket connect
        lookup: (_hostname, _opts, cb) => {
          cb(null, pinned.ip, pinned.family);
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (chunk: Buffer) => {
          if (total < 2048) {
            chunks.push(chunk);
            total += chunk.length;
          }
        });
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            bodyText: Buffer.concat(chunks).toString('utf8').slice(0, 200),
          });
        });
      },
    );

    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error('Webhook request timed out after 5s'));
    });
    req.on('error', (err) => reject(err));
    req.write(body, 'utf8');
    req.end();
  });
}

export function signGatewayPayload(payload: Record<string, unknown>, secret: string): string {
  return crypto
    .createHmac('sha256', secret)
    .update(JSON.stringify(payload), 'utf8')
    .digest('hex');
}

export function signWebhookHeader(timestampSec: number, rawBody: string, secret: string): string {
  const sig = crypto
    .createHmac('sha256', secret)
    .update(`${timestampSec}.${rawBody}`, 'utf8')
    .digest('hex');
  return `t=${timestampSec},v1=${sig}`;
}

export function verifyWebhookSignatureHeader(
  rawBody: string,
  sigHeader: string,
  secret: string,
  toleranceSec = 300,
): boolean {
  const parts = Object.fromEntries(sigHeader.split(',').map((p) => p.split('=')));
  const timestamp = Number(parts.t);
  const v1 = parts.v1;
  if (!Number.isFinite(timestamp) || !v1) return false;
  if (Math.abs(Math.floor(Date.now() / 1000) - timestamp) > toleranceSec) return false;
  const expected = crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${rawBody}`, 'utf8')
    .digest('hex');
  const a = Buffer.from(v1, 'hex');
  const b = Buffer.from(expected, 'hex');
  if (a.length === 0 || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function createRateLimiter(options: {
  windowMs: number;
  max: number;
  message?: string;
}) {
  const hits = new Map<string, number[]>();

  return (req: Request, res: Response, next: NextFunction): void => {
    const rawIp =
      (req.headers['x-forwarded-for'] as string | undefined)?.split(',')[0]?.trim() ||
      req.ip ||
      req.socket.remoteAddress ||
      'unknown';
    const key = `${rawIp}:${req.baseUrl}${req.path}`;
    const now = Date.now();
    const cutoff = now - options.windowMs;
    const prev = (hits.get(key) ?? []).filter((ts) => ts > cutoff);

    if (prev.length >= options.max) {
      const oldest = prev[0] ?? now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + options.windowMs - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({
        error: options.message || `Too many requests. Try again in ${retryAfterSec}s.`,
      });
      return;
    }

    prev.push(now);
    hits.set(key, prev);

    if (hits.size > 5000) {
      for (const [k, stamps] of hits.entries()) {
        if (stamps.every((t) => t <= cutoff)) {
          hits.delete(k);
        }
      }
    }

    next();
  };
}
