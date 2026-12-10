import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServerApp } from '../server.ts';

/**
 * Vercel entry for the Anbarr Pay API. Vercel serves the built web app from dist/ and sends
 * every /api/* request here (see vercel.json). The app is created once per function instance;
 * background timers are off because a serverless instance is frozen between requests (the
 * rail sweep runs from Vercel Cron instead). Production mode is explicit so sandbox deposits and
 * on-screen OTP codes can never appear on the public site.
 */
const ready = createServerApp({ isProd: true, attachVite: false, disableWorker: true });

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  const { app } = await ready;
  return (app as unknown as (req: IncomingMessage, res: ServerResponse) => void)(req, res);
}
