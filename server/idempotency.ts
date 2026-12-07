import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { AnbarrDatabase } from './db.ts';

export interface IdempotencyMiddlewareOptions {
  /** Logical endpoint scope (e.g. 'wallet:transfer') */
  scope: string;
  /** Require Idempotency-Key header on every request to this route (returns 400 if omitted) */
  required?: boolean;
  /** How long completed responses stay cached in PostgreSQL (defaults to 24 hours) */
  ttlMs?: number;
  /** Max duration an in-flight lock blocks concurrent duplicates before crash recovery (defaults to 60s) */
  lockTtlMs?: number;
  /** Custom actor identifier resolver; returning null bypasses idempotency caching */
  resolveActor?: (req: Request, res: Response) => string | null | Promise<string | null>;
}

type ParsedHeaderResult =
  | { present: false }
  | { present: true; valid: true; key: string }
  | { present: true; valid: false; error: string };

const IDEMPOTENCY_KEY_PATTERN = /^[\x21-\x7E]{1,128}$/;

export function validateIdempotencyKeyHeader(
  rawHeader: string | string[] | undefined,
): ParsedHeaderResult {
  if (rawHeader === undefined) {
    return { present: false };
  }
  if (Array.isArray(rawHeader)) {
    return {
      present: true,
      valid: false,
      error: 'Multiple Idempotency-Key headers are not allowed.',
    };
  }
  if (rawHeader === '') {
    return { present: false };
  }
  if (rawHeader.includes(',') || !IDEMPOTENCY_KEY_PATTERN.test(rawHeader)) {
    return {
      present: true,
      valid: false,
      error: 'Idempotency-Key must be 1–128 printable ASCII characters without spaces or commas.',
    };
  }
  return { present: true, valid: true, key: rawHeader };
}

export function canonicalizeJson(value: unknown): unknown {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => (item === undefined ? null : canonicalizeJson(item)));
  }
  const obj = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(obj).sort()) {
    const val = obj[key];
    if (val !== undefined) {
      sorted[key] = canonicalizeJson(val);
    }
  }
  return sorted;
}

export function hashIdempotencyRequest(req: Request): string {
  const fullPath = `${req.baseUrl || ''}${req.path || ''}`.replace(/\/+$/, '') || '/';
  const payload = JSON.stringify({
    method: req.method.toUpperCase(),
    path: fullPath,
    body: canonicalizeJson(req.body ?? {}),
  });
  return crypto.createHash('sha256').update(payload, 'utf8').digest('hex');
}

function defaultResolveActor(res: Response): string | null {
  const merchantUser = res.locals.merchantUser as { id?: string } | undefined;
  if (merchantUser?.id) {
    return `merchant:${merchantUser.id}`;
  }
  const user = res.locals.user as { id?: string } | undefined;
  if (user?.id) {
    return `user:${user.id}`;
  }
  return null;
}

export function createIdempotencyMiddleware(
  db: AnbarrDatabase,
  options: IdempotencyMiddlewareOptions,
) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const parsed = validateIdempotencyKeyHeader(req.headers['idempotency-key']);
    if (!parsed.present) {
      if (options.required) {
        res.status(400).json({ error: 'Idempotency-Key header is required.' });
        return;
      }
      next();
      return;
    }

    if (parsed.valid === false) {
      res.status(400).json({ error: parsed.error });
      return;
    }

    let actor: string | null = null;
    try {
      actor = options.resolveActor
        ? await options.resolveActor(req, res)
        : defaultResolveActor(res);
    } catch {
      res.status(503).json({ error: 'Unable to process request right now. Please retry shortly.' });
      return;
    }
    if (!actor) {
      next();
      return;
    }

    const cacheKey = `${options.scope}:${actor}:${req.method.toUpperCase()}:${parsed.key}`;
    const requestHash = hashIdempotencyRequest(req);

    let lock: Awaited<ReturnType<AnbarrDatabase['acquireIdempotencyLock']>>;
    try {
      lock = await db.acquireIdempotencyLock({
        cacheKey,
        requestHash,
        lockTtlMs: options.lockTtlMs,
        ttlMs: options.ttlMs,
      });
    } catch {
      res.status(503).json({ error: 'Database service temporarily unavailable. Please try again.' });
      return;
    }

    if (lock.outcome === 'replay') {
      res.setHeader('Idempotency-Key', parsed.key);
      res.setHeader('Idempotency-Replayed', 'true');
      res.status(lock.status).json(lock.body);
      return;
    }

    if (lock.outcome === 'in_progress') {
      res.setHeader('Idempotency-Key', parsed.key);
      res.setHeader('Retry-After', String(lock.retryAfterSec));
      res.status(409).json({
        error: 'A request with this Idempotency-Key is currently in progress. Please retry shortly.',
      });
      return;
    }

    if (lock.outcome === 'mismatch') {
      res.setHeader('Idempotency-Key', parsed.key);
      res.status(422).json({
        error: 'Idempotency-Key was already used with a different request payload or endpoint.',
      });
      return;
    }

    let finalized = false;
    res.setHeader('Idempotency-Key', parsed.key);
    res.setHeader('Idempotency-Replayed', 'false');

    const originalJson = res.json.bind(res);
    res.json = ((body?: unknown) => {
      if (finalized) {
        return originalJson(body);
      }
      finalized = true;
      const status = res.statusCode || 200;
      const persistPromise =
        status >= 200 && status < 300
          ? db
              .completeIdempotencyLock(cacheKey, status, body, options.ttlMs)
              .catch(() => db.releaseIdempotencyLock(cacheKey).catch(() => {}))
          : db.releaseIdempotencyLock(cacheKey).catch(() => {});

      void persistPromise.finally(() => {
        if (!res.headersSent && !res.destroyed) {
          originalJson(body);
        }
      });
      return res;
    }) as Response['json'];

    const cleanupOnEnd = () => {
      if (finalized) return;
      finalized = true;
      const status = res.statusCode || 500;
      if (res.writableEnded && status >= 200 && status < 300) {
        void db
          .completeIdempotencyLock(cacheKey, status, null, options.ttlMs)
          .catch(() => db.releaseIdempotencyLock(cacheKey).catch(() => {}));
      } else {
        void db.releaseIdempotencyLock(cacheKey).catch(() => {});
      }
    };

    res.on('finish', cleanupOnEnd);
    res.on('close', cleanupOnEnd);

    next();
  };
}
