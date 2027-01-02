import React, { useCallback, useEffect, useState } from 'react';
import { formatWhen } from '../../lib/activity';
import { api, formatSLE } from '../../lib/api';
import type {
  GatewayCheckoutSession,
  IntegrationOverview,
  MerchantGatewayKey,
  ScreenProps,
  WebhookEndpoint,
  WebhookEventType,
  WorkspaceSnapshot,
} from '../../types';
import { SecurityChallengeModal, type SecurityChallengeContext } from '../SecurityChallengeModal';
import { Choices, CopyButton, Empty, Field, inputLook, List, MainButton, Notice, Page, QuietButton, Row, Sheet, Switch, TextButton, Waiting } from '../ui';

type View =
  | { page: 'start' | 'new-key' | 'webhooks' | 'new-webhook' }
  | { page: 'key' | 'webhook' | 'sale' | 'delivery'; id: string };

/** Shown once, when they are made. */
interface Secrets {
  title: string;
  items: Array<{ label: string; text: string }>;
}

const EVENTS: Array<{ id: WebhookEventType; title: string }> = [
  { id: 'payment.succeeded', title: 'Somebody paid' },
  { id: 'payment.refunded', title: 'You paid somebody back' },
  { id: 'checkout.session.created', title: 'Somebody opened a checkout' },
  { id: 'checkout.session.expired', title: 'A checkout ran out of time' },
];

const SALE = { open: 'Not paid yet', paid: 'Paid', refunded: 'Paid back', expired: 'Ran out of time' } as const;

const wrong = (err: unknown) => (err instanceof Error ? err.message : 'That did not work. Please try again.');

/** For shops and websites that take payments with Anbarr Pay: their sales, their keys, their webhooks. */
export const BusinessScreen: React.FC<ScreenProps> = ({ snapshot, onBack, onSnapshotUpdate }) => {
  const { user } = snapshot;
  const [data, setData] = useState<IntegrationOverview | null>(null);
  const [view, setView] = useState<View>({ page: 'start' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [secrets, setSecrets] = useState<Secrets | null>(null);
  const [challenge, setChallenge] = useState<SecurityChallengeContext | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api.getIntegrationOverview());
    } catch (err) {
      setError(wrong(err));
    }
  }, []);
  useEffect(() => void load(), [load]);

  const go = (next: View) => {
    setError(null);
    setView(next);
    window.scrollTo({ top: 0, behavior: 'instant' });
  };

  /** Runs one change, shows what went wrong if it did, and reads everything again. */
  const change = async (work: () => Promise<{ said?: string; next?: WorkspaceSnapshot; to?: View } | void>) => {
    setBusy(true);
    setError(null);
    try {
      const { said, next, to } = (await work()) ?? {};
      await load();
      if (next || said) onSnapshotUpdate(next ?? snapshot, said);
      if (to) go(to);
    } catch (err) {
      setError(wrong(err));
    } finally {
      setBusy(false);
    }
  };

  /** Keys can move other people's money to this account, so changing them needs the PIN. */
  const withPin = (title: string, subtitle: string, target: string, work: (scaToken: string) => Promise<{ said?: string; to?: View } | void>) =>
    setChallenge({
      mode: 'action-sca',
      identifier: user.handle,
      displayName: user.name,
      biometricsEnrolled: user.biometricsEnabled,
      action: 'key_manage',
      target,
      amount: 0,
      title,
      subtitle,
      onAuthorized: (scaToken) => change(() => work(scaToken)),
    });

  const inside = () => {
    if (!data) {
      return (
        <Page title="Take payments on your website" onBack={onBack}>
          {error ? (
            <div className="space-y-4">
              <Notice tone="bad">{error}</Notice>
              <QuietButton
                onClick={() => {
                  setError(null);
                  void load();
                }}
              >
                Try again
              </QuietButton>
            </div>
          ) : (
            <Waiting>One moment…</Waiting>
          )}
        </Page>
      );
    }

    const problem = error && <Notice tone="bad">{error}</Notice>;

    if (view.page === 'key') {
      const key = data.keys.find((one) => one.id === view.id);
      if (key) {
        return (
          <KeyPage
            key={key.id}
            of={key}
            problem={problem}
            busy={busy}
            onBack={() => go({ page: 'start' })}
            onTested={() => void load()}
            onProblem={setError}
            onNewSecret={() =>
              withPin('Make a new secret key', `${key.label}. The old one stops working.`, key.id, async (scaToken) => {
                const made = await api.rotateGatewayKey(key.id, scaToken);
                setSecrets({ title: 'Your new secret key', items: [{ label: 'Secret key', text: made.secretKey }] });
              })
            }
            onSites={(allowedOrigins) =>
              withPin('Change the websites', key.label, key.id, async (scaToken) => {
                await api.updateGatewayKey(key.id, { allowedOrigins, scaToken });
                return { said: 'Websites changed' };
              })
            }
            onDelete={() =>
              withPin('Delete this key', `${key.label}. Your website can no longer take payments with it.`, key.id, async (scaToken) => {
                await api.revokeGatewayKey(key.id, scaToken);
                return { said: 'Key deleted', to: { page: 'start' } };
              })
            }
          />
        );
      }
    }

    if (view.page === 'new-key') {
      return (
        <NewKey
          name={user.name}
          problem={problem}
          busy={busy}
          onBack={() => go({ page: 'start' })}
          onMake={(label, allowedOrigins) =>
            withPin('Make a key for your website', label, 'create', async (scaToken) => {
              const made = await api.createGatewayKey({ label, allowedOrigins, scaToken });
              setSecrets({
                title: 'Your new keys',
                items: [
                  { label: 'Public key', text: made.key.publicKey },
                  { label: 'Secret key', text: made.secretKey },
                  { label: 'Webhook secret', text: made.webhookSecret },
                ],
              });
              return { to: { page: 'key', id: made.key.id } };
            })
          }
        />
      );
    }

    if (view.page === 'sale') {
      const sale = data.sessions.find((one) => one.id === view.id);
      if (sale) {
        return (
          <SalePage
            sale={sale}
            problem={problem}
            busy={busy}
            onBack={() => go({ page: 'start' })}
            onRefund={() =>
              void change(async () => {
                const { snapshot: next, refundAmount } = await api.refundGatewaySession(sale.id, { reason: 'Paid back by the shop' });
                return { next, said: `${formatSLE(refundAmount)} paid back` };
              })
            }
          />
        );
      }
    }

    if (view.page === 'new-webhook') {
      return (
        <NewWebhook
          problem={problem}
          busy={busy}
          onBack={() => go({ page: 'webhooks' })}
          onAdd={(url, events) =>
            void change(async () => {
              const made = await api.createWebhookEndpoint({ label: new URL(url).hostname, url, events });
              setSecrets({ title: 'Signing secret', items: [{ label: 'Signing secret', text: made.signingSecret }] });
              return { to: { page: 'webhook', id: made.webhook.id } };
            })
          }
        />
      );
    }

    if (view.page === 'webhook') {
      const hook = data.webhooks.find((one) => one.id === view.id);
      if (hook) {
        return (
          <WebhookPage
            hook={hook}
            problem={problem}
            busy={busy}
            onBack={() => go({ page: 'webhooks' })}
            onSwitch={() => void change(async () => void (await api.updateWebhookEndpoint(hook.id, { active: !hook.active })))}
            onTest={() =>
              void change(async () => {
                const { delivery } = await api.testWebhookEndpoint(hook.id);
                if (delivery.status !== 'delivered') throw new Error(`Your server did not accept the test: ${delivery.errorMessage || `it answered ${delivery.httpStatus}`}`);
                return { said: 'Your server got the test' };
              })
            }
            onNewSecret={() =>
              void change(async () => {
                const { signingSecret } = await api.updateWebhookEndpoint(hook.id, { rotateSecret: true });
                if (signingSecret) setSecrets({ title: 'New signing secret', items: [{ label: 'Signing secret', text: signingSecret }] });
              })
            }
            onDelete={() =>
              void change(async () => {
                await api.deleteWebhookEndpoint(hook.id);
                return { said: 'Webhook deleted', to: { page: 'webhooks' } };
              })
            }
          />
        );
      }
    }

    if (view.page === 'delivery') {
      const sent = data.deliveries.find((one) => one.id === view.id);
      if (sent) {
        return (
          <Page title={sent.eventType} hint={sent.endpointUrl} onBack={() => go({ page: 'webhooks' })} inner>
            <div className="space-y-5">
              {problem}
              <List>
                <Row
                  icon={sent.status === 'delivered' ? 'check_circle' : 'error'}
                  title={sent.status === 'delivered' ? 'Your server got it' : sent.status === 'retrying' ? 'We are trying again' : 'Your server did not get it'}
                  detail={`${sent.errorMessage || (sent.httpStatus ? `It answered ${sent.httpStatus}` : '')} Try ${sent.attemptCount} of ${sent.maxAttempts}, ${formatWhen(sent.createdAt)}`.trim()}
                />
              </List>
              <QuietButton
                busy={busy && 'Sending…'}
                onClick={() =>
                  void change(async () => {
                    const { delivery } = await api.redeliverWebhook(sent.id);
                    if (delivery.status !== 'delivered') throw new Error(delivery.errorMessage || 'Your server did not accept it.');
                    return { said: 'Your server got it' };
                  })
                }
              >
                Send it again
              </QuietButton>
              <pre className="overflow-x-auto rounded-2xl bg-surface-muted p-4 font-mono text-sm text-ink">{sent.payloadJson}</pre>
            </div>
          </Page>
        );
      }
    }

    if (view.page !== 'start') {
      return (
        <Page title="Webhooks" hint="We tell your server when somebody pays." onBack={() => go({ page: 'start' })} inner>
          <div className="space-y-8">
            {problem}
            <List>
              {data.webhooks.map((hook) => (
                <Row
                  key={hook.id}
                  icon="webhook"
                  title={hook.label}
                  detail={<span className="break-all">{hook.active ? hook.url : `Paused · ${hook.url}`}</span>}
                  onClick={() => go({ page: 'webhook', id: hook.id })}
                />
              ))}
              <Row icon="add" title="Add an address" onClick={() => go({ page: 'new-webhook' })} />
            </List>
            {data.deliveries.length > 0 && (
              <List title="Last messages">
                {data.deliveries.slice(0, 15).map((sent) => (
                  <Row
                    key={sent.id}
                    icon={sent.status === 'delivered' ? 'check_circle' : 'error'}
                    title={sent.eventType}
                    detail={formatWhen(sent.createdAt)}
                    onClick={() => go({ page: 'delivery', id: sent.id })}
                  />
                ))}
              </List>
            )}
          </div>
        </Page>
      );
    }

    return (
      <Page title="Take payments on your website" hint="Your customers pay with Anbarr Pay, and the money comes to this wallet." onBack={onBack}>
        <div className="space-y-8">
          {problem}
          <List title="Your website">
            {data.keys.map((key) => (
              <Row
                key={key.id}
                icon="key"
                title={key.label}
                detail={key.lastUsedAt ? `Last used ${formatWhen(key.lastUsedAt)}` : 'Not used yet'}
                onClick={() => go({ page: 'key', id: key.id })}
              />
            ))}
            <Row icon="add" title={data.keys.length ? 'Make another key' : 'Make a key for your website'} onClick={() => go({ page: 'new-key' })} />
            <Row
              icon="webhook"
              title="Webhooks"
              detail={data.webhooks.length ? `${data.webhooks.length} in use` : 'Tell your server when somebody pays'}
              onClick={() => go({ page: 'webhooks' })}
            />
          </List>
          {data.sessions.length > 0 && (
            <List title="Payments on your website">
              {data.sessions.slice(0, 20).map((sale) => (
                <Row
                  key={sale.id}
                  icon="storefront"
                  title={sale.title}
                  detail={`${SALE[sale.status]} · ${formatWhen(sale.paidAt ?? sale.createdAt)}`}
                  end={<span className="shrink-0 font-display text-[17px] font-semibold text-ink tabular-nums">{formatSLE(sale.amount)}</span>}
                  onClick={() => go({ page: 'sale', id: sale.id })}
                />
              ))}
            </List>
          )}
        </div>
      </Page>
    );
  };

  return (
    <>
      {inside()}
      {secrets && (
        <Sheet title={secrets.title} onClose={() => setSecrets(null)}>
          <Notice tone="careful">Copy this now and keep it safe. We cannot show the secret again.</Notice>
          <ul className="mt-4 divide-y divide-border">
            {secrets.items.map(({ label, text }) => (
              <li key={label} className="flex items-center gap-3 py-3">
                <span className="min-w-0 flex-1">
                  <span className="block text-[15px] text-ink-muted">{label}</span>
                  <span className="block font-mono text-sm break-all text-ink select-all">{text}</span>
                </span>
                <CopyButton text={text} what={label} />
              </li>
            ))}
          </ul>
          <MainButton className="mt-4" onClick={() => setSecrets(null)}>
            I have copied it
          </MainButton>
        </Sheet>
      )}
      <SecurityChallengeModal open={challenge !== null} context={challenge} onClose={() => setChallenge(null)} />
    </>
  );
};

/** Addresses with a space or a comma between them. None at all means any website. */
const sitesIn = (text: string) => {
  const sites = text.split(/[\s,]+/).filter(Boolean);
  return sites.length ? sites : ['*'];
};

const Sites: React.FC<{ value: string; onChange: (text: string) => void }> = ({ value, onChange }) => (
  <Field id="key-site" label="Address of your website" hint="Only this website can use the key. Leave it empty to allow any.">
    <input
      id="key-site"
      type="text"
      inputMode="url"
      autoCapitalize="none"
      spellCheck={false}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder="https://myshop.sl"
      className={inputLook}
    />
  </Field>
);

const NewKey: React.FC<{
  name: string;
  problem: React.ReactNode;
  busy: boolean;
  onBack: () => void;
  onMake: (label: string, allowedOrigins: string[]) => void;
}> = ({ name, problem, busy, onBack, onMake }) => {
  const [label, setLabel] = useState(`${name} website`.slice(0, 60));
  const [site, setSite] = useState('');
  return (
    <Page title="Make a key" onBack={onBack} inner>
      <form
        className="space-y-6"
        onSubmit={(e) => {
          e.preventDefault();
          onMake(label.trim(), sitesIn(site));
        }}
      >
        <Field id="key-label" label="Which website is it for?" hint={`Only you see this. Customers see “Pay ${name}”.`}>
          <input id="key-label" type="text" maxLength={60} value={label} onChange={(e) => setLabel(e.target.value)} className={inputLook} />
        </Field>
        <Sites value={site} onChange={setSite} />
        {problem}
        <MainButton type="submit" missing={label.trim().length < 2 && 'Type which website it is for.'} busy={busy && 'One moment…'}>
          Make the key
        </MainButton>
      </form>
    </Page>
  );
};

/** The code to put on a website, on a server, and to check that a message really came from us. */
function codeFor(kind: string, publicKey: string): string {
  const site = window.location.origin;
  if (kind === 'server') {
    return `curl -X POST "${site}/api/v1/checkout/sessions" \\
  -H "Authorization: Bearer YOUR_SECRET_KEY" \\
  -H "Idempotency-Key: order-1042" \\
  -H "Content-Type: application/json" \\
  -d '{"amount":250,"title":"Order 1042","reference":"1042","successUrl":"https://yourshop.com/paid"}'`;
  }
  if (kind === 'webhook') {
    return `import crypto from 'node:crypto';

// Header: X-Anbarr-Signature: t=...,v1=...
function isFromAnbarr(rawBody, header, secret) {
  const parts = Object.fromEntries(header.split(',').map((p) => p.split('=')));
  const expected = crypto.createHmac('sha256', secret)
    .update(\`\${parts.t}.\${rawBody}\`).digest('hex');
  return crypto.timingSafeEqual(Buffer.from(parts.v1), Buffer.from(expected));
}`;
  }
  return `<script src="${site}/anbarr-pay-sdk.js"></script>
<script>
  AnbarrPay.checkout({
    publicKey: '${publicKey}',
    amount: 250,
    title: 'Order 1042',
    onSuccess: (receipt) => console.log('Paid:', receipt)
  });
</script>`;
}

interface Sdk {
  checkout: (options: Record<string, unknown>) => void;
}

function loadSdk(): Promise<Sdk> {
  const ready = () => (window as Window & { AnbarrPay?: Sdk }).AnbarrPay;
  return new Promise((resolve, reject) => {
    if (ready()) return resolve(ready()!);
    const script = document.createElement('script');
    script.src = '/anbarr-pay-sdk.js';
    script.onload = () => (ready() ? resolve(ready()!) : reject(new Error('The checkout did not open. Please try again.')));
    script.onerror = () => reject(new Error('The checkout did not open. Check your internet connection and try again.'));
    document.body.appendChild(script);
  });
}

const KeyPage: React.FC<{
  of: MerchantGatewayKey;
  problem: React.ReactNode;
  busy: boolean;
  onBack: () => void;
  onTested: () => void;
  onProblem: (message: string) => void;
  onNewSecret: () => void;
  onSites: (allowedOrigins: string[]) => void;
  onDelete: () => void;
}> = ({ of: key, problem, busy, onBack, onTested, onProblem, onNewSecret, onSites, onDelete }) => {
  const [kind, setKind] = useState('page');
  const any = key.allowedOrigins.includes('*');
  /** The addresses while they are being changed. */
  const [sites, setSites] = useState<string | null>(null);
  const code = codeFor(kind, key.publicKey);
  return (
    <Page title={key.label} onBack={onBack} inner>
      <div className="space-y-6">
        {problem}
        <List>
          <Row title={<span className="font-mono text-sm break-all">{key.publicKey}</span>} detail="Public key" end={<CopyButton text={key.publicKey} what="public key" />} />
          <Row title={<span className="font-mono text-sm break-all">{key.secretKeyPrefix}</span>} detail="Secret key, shown only when it was made" />
        </List>
        <QuietButton
          onClick={() =>
            loadSdk().then(
              (sdk) =>
                sdk.checkout({
                  publicKey: key.publicKey,
                  amount: 25,
                  title: 'Test order',
                  reference: `TEST-${Date.now().toString().slice(-6)}`,
                  onSuccess: onTested,
                  onError: (err: Error) => onProblem(err.message),
                }),
              (err: Error) => onProblem(err.message),
            )
          }
        >
          See what customers see
        </QuietButton>
        <Choices
          label="Code for your website"
          value={kind}
          onChange={setKind}
          options={[
            { value: 'page', title: 'A pay button on a page' },
            { value: 'server', title: 'Start a payment from your server' },
            { value: 'webhook', title: 'Check that a webhook is from us' },
          ]}
        />
        <div>
          <pre className="overflow-x-auto rounded-2xl bg-surface-muted p-4 font-mono text-sm text-ink">{code}</pre>
          <CopyButton text={code} what="the code" />
        </div>
        <List>
          <Row
            icon="public"
            title={any ? 'Any website can use it' : 'Where it works'}
            detail={any ? 'Choose the websites that may' : <span className="break-all">{key.allowedOrigins.join(', ')}</span>}
            onClick={() => setSites(any ? '' : key.allowedOrigins.join(' '))}
          />
          <Row icon="autorenew" title={busy ? 'One moment…' : 'Make a new secret key'} detail="The old one stops working at once" onClick={onNewSecret} />
          <Row icon="delete" title="Delete this key" danger onClick={onDelete} />
        </List>
      </div>
      {sites !== null && (
        <Sheet title="Where does it work?" onClose={() => setSites(null)}>
          <form
            className="space-y-6"
            onSubmit={(e) => {
              e.preventDefault();
              onSites(sitesIn(sites));
              setSites(null);
            }}
          >
            <Sites value={sites} onChange={setSites} />
            <MainButton type="submit">Save</MainButton>
          </form>
        </Sheet>
      )}
    </Page>
  );
};

const SalePage: React.FC<{
  sale: GatewayCheckoutSession;
  problem: React.ReactNode;
  busy: boolean;
  onBack: () => void;
  onRefund: () => void;
}> = ({ sale, problem, busy, onBack, onRefund }) => {
  const [asking, setAsking] = useState(false);
  return (
    <Page title={formatSLE(sale.amount)} hint={sale.title} onBack={onBack} inner>
      <div className="space-y-6">
        {problem}
        <List>
          <Row title={SALE[sale.status]} detail={formatWhen(sale.paidAt ?? sale.createdAt)} />
          {sale.payerHandle && <Row title={sale.payerHandle} detail="Paid by" />}
          {sale.reference && <Row title={sale.reference} detail="Your order number" />}
          <Row title={<span className="text-base break-all">{sale.id}</span>} detail="Checkout number" end={<CopyButton text={sale.id} what="checkout number" />} />
        </List>
        {sale.status === 'paid' && <QuietButton onClick={() => setAsking(true)}>Pay the customer back</QuietButton>}
      </div>
      {asking && (
        <Sheet title={`Pay back ${formatSLE(sale.amount)}?`} onClose={() => setAsking(false)}>
          <p className="text-base text-ink-muted">It leaves your wallet and goes to {sale.payerHandle ?? 'the customer'}. You cannot undo this.</p>
          <div className="mt-6 space-y-3">
            <MainButton
              busy={busy && 'One moment…'}
              onClick={() => {
                onRefund();
                setAsking(false);
              }}
            >
              Yes, pay it back
            </MainButton>
            <QuietButton onClick={() => setAsking(false)}>No</QuietButton>
          </div>
        </Sheet>
      )}
    </Page>
  );
};

const NewWebhook: React.FC<{
  problem: React.ReactNode;
  busy: boolean;
  onBack: () => void;
  onAdd: (url: string, events: WebhookEventType[]) => void;
}> = ({ problem, busy, onBack, onAdd }) => {
  const [url, setUrl] = useState('');
  const [events, setEvents] = useState<WebhookEventType[]>(EVENTS.map((one) => one.id));
  const good = /^https:\/\/[^\s/]+\.[^\s/]+/.test(url.trim());
  return (
    <Page title="Add an address" onBack={onBack} inner>
      <form
        className="space-y-6"
        onSubmit={(e) => {
          e.preventDefault();
          onAdd(url.trim(), events);
        }}
      >
        <Field id="hook-url" label="Address on your server" hint="It must start with https://">
          <input
            id="hook-url"
            type="url"
            autoCapitalize="none"
            spellCheck={false}
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://myshop.sl/anbarr"
            className={inputLook}
          />
        </Field>
        <List title="Tell my server when">
          {EVENTS.map(({ id, title }) => (
            <Row
              key={id}
              title={title}
              end={
                <Switch
                  on={events.includes(id)}
                  label={title}
                  onChange={() => setEvents((all) => (all.includes(id) ? all.filter((one) => one !== id) : [...all, id]))}
                />
              }
            />
          ))}
        </List>
        {problem}
        <MainButton type="submit" missing={!good ? 'Type an address that starts with https://' : events.length === 0 && 'Switch on at least one.'} busy={busy && 'One moment…'}>
          Add it
        </MainButton>
      </form>
    </Page>
  );
};

const WebhookPage: React.FC<{
  hook: WebhookEndpoint;
  problem: React.ReactNode;
  busy: boolean;
  onBack: () => void;
  onSwitch: () => void;
  onTest: () => void;
  onNewSecret: () => void;
  onDelete: () => void;
}> = ({ hook, problem, busy, onBack, onSwitch, onTest, onNewSecret, onDelete }) => {
  const [asking, setAsking] = useState(false);
  return (
    <Page title={hook.label} hint={<span className="break-all">{hook.url}</span>} onBack={onBack} inner>
      <div className="space-y-6">
        {problem}
        <List>
          <Row
            title={hook.active ? 'On' : 'Paused'}
            detail={EVENTS.filter((one) => hook.events.includes(one.id)).map((one) => one.title).join(', ')}
            end={<Switch on={hook.active} label="Webhook is on" disabled={busy} onChange={onSwitch} />}
          />
        </List>
        <QuietButton busy={busy && 'One moment…'} onClick={onTest}>
          Send a test
        </QuietButton>
        <List>
          <Row icon="autorenew" title="Make a new signing secret" detail="The old one stops working at once" onClick={onNewSecret} />
          <Row icon="delete" title="Delete this webhook" danger onClick={() => setAsking(true)} />
        </List>
      </div>
      {asking && (
        <Sheet title="Delete this webhook?" onClose={() => setAsking(false)}>
          <p className="text-base text-ink-muted">Your server is no longer told when somebody pays.</p>
          <div className="mt-6 space-y-3">
            <MainButton busy={busy && 'One moment…'} onClick={onDelete}>
              Yes, delete it
            </MainButton>
            <p className="text-center">
              <TextButton onClick={() => setAsking(false)}>No, keep it</TextButton>
            </p>
          </div>
        </Sheet>
      )}
    </Page>
  );
};
