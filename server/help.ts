import { Router, type Request } from 'express';
import type { AnbarrDatabase, StoredHelpMessage, StoredUser } from './db.ts';
import { cleanText, Refusal, run, type FeatureDeps } from './features.ts';
import { sierraLeonePhone } from './mobileMoney.ts';

/**
 * People write to Anbarr Pay on the Help page, and somebody answers in the admin console. Whoever
 * is signed in reads the answer in the app. Whoever cannot sign in (a lost phone, a forgotten
 * password) leaves a number and is called.
 */

/** What the person who wrote sees. */
const ownMessage = (m: StoredHelpMessage) => ({
  id: m.id,
  text: m.text,
  answer: m.answer ?? null,
  createdAt: m.createdAt,
  answeredAt: m.answeredAt ?? null,
});

interface HelpDeps extends Pick<FeatureDeps, 'requireAuth' | 'newId' | 'tellOwner'> {
  db: AnbarrDatabase;
  limiters: Array<FeatureDeps['requireAuth']>;
  getSessionUser: (req: Request) => Promise<StoredUser | null>;
}

export function createHelp(deps: HelpDeps) {
  const { db } = deps;
  const router = Router();
  const now = () => new Date().toISOString();
  /** When the owner was last emailed. One email covers ten minutes: the console shows every message. */
  let told = 0;

  router.post('/', ...deps.limiters, run(async (req, res) => {
    const user = await deps.getSessionUser(req);
    const text = cleanText(req.body?.text, 1000, true);
    if (text.length < 5) throw new Refusal('Write what happened, so that we can help.');
    const message: StoredHelpMessage = {
      id: deps.newId('MSG'),
      userId: user?.id,
      phone: user ? user.phone : sierraLeonePhone(req.body?.phone),
      text,
      status: 'waiting',
      createdAt: now(),
    };
    await db.insertHelpMessage(message);
    if (Date.now() - told > 10 * 60_000) {
      told = Date.now();
      deps.tellOwner('Somebody needs help', 'They wrote to you on the Help page. Open Messages in the admin console to read it and answer.');
    }
    res.status(201).json({ message: ownMessage(message) });
  }));

  /** Reading the answers is what takes the reminder off the home screen. */
  router.get('/', deps.requireAuth, run(async (_req, res) => {
    const user = res.locals.user as StoredUser;
    const messages = await db.listHelpMessages({ userId: user.id, limit: 10 });
    await db.markHelpAnswersRead(user.id, now());
    res.json({ messages: messages.map(ownMessage) });
  }));

  return {
    router,
    /** For the admin console. */
    admin: {
      list: (status: StoredHelpMessage['status']) => db.listHelpMessages({ status, limit: 100 }),
      /** Somebody who is not signed in has no place to read an answer: they were called instead. */
      answer: (id: string, by: string, rawAnswer: unknown) =>
        db.runInTransaction(async () => {
          const message = await db.getHelpMessage(id, { forUpdate: true });
          if (!message) throw new Refusal('We could not find that message.', 404);
          if (message.status !== 'waiting') throw new Refusal('This message is already answered.', 409);
          const answer = cleanText(rawAnswer, 1000, true);
          if (message.userId && answer.length < 2) throw new Refusal('Write an answer. The customer reads it in the app.');
          message.status = 'answered';
          message.answer = answer || undefined;
          message.answeredBy = by;
          message.answeredAt = now();
          await db.updateHelpMessage(message);
          return message;
        }),
    },
  };
}

export type HelpAdmin = ReturnType<typeof createHelp>['admin'];
