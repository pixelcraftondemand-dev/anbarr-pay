import React, { useEffect } from 'react';
import { COMPANY, hasSupportContact } from '../../config/company';
import { REFUND_HOLD_DAYS } from '../../lib/refundHold';
import { DELETION_KEEPS, DELETION_REMOVES, KEPT_FOR } from '../../lib/accountDeletion';
import {
  INFO_PAGE_META,
  INFO_PAGE_TITLES as TITLES,
  INFO_PAGES,
  infoPageFor,
  infoPagePath,
  pageUrl,
  type InfoPageId,
  type PageMeta,
} from '../../lib/infoPages';

// ---------------- small building blocks ----------------

const Section: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <section className="space-y-2.5">
    <h2 className="font-display text-lg font-bold text-ink">{title}</h2>
    <div className="space-y-2.5 text-[15px] leading-relaxed text-ink-muted">{children}</div>
  </section>
);

const List: React.FC<{ items: React.ReactNode[] }> = ({ items }) => (
  <ul className="list-disc space-y-1.5 pl-5 marker:text-ink-subtle">
    {items.map((item, i) => (
      <li key={i}>{item}</li>
    ))}
  </ul>
);

const Strong: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <strong className="font-semibold text-ink">{children}</strong>
);

/** The ways to reach a person, built only from the details that are filled in. */
const contactMethods = () =>
  [
    COMPANY.whatsapp && {
      icon: 'chat',
      label: 'WhatsApp',
      value: `+${COMPANY.whatsapp}`,
      href: `https://wa.me/${COMPANY.whatsapp}`,
    },
    COMPANY.supportPhone && {
      icon: 'call',
      label: 'Call us',
      value: COMPANY.supportPhone,
      href: `tel:${COMPANY.supportPhone}`,
    },
    COMPANY.supportEmail && {
      icon: 'mail',
      label: 'Email',
      value: COMPANY.supportEmail,
      href: `mailto:${COMPANY.supportEmail}`,
    },
  ].filter(Boolean) as Array<{ icon: string; label: string; value: string; href: string }>;

const ContactLine: React.FC = () => {
  const ways = contactMethods();
  if (ways.length === 0) return <>through the Help page in the app</>;
  return (
    <>
      {ways.map((w, i) => (
        <React.Fragment key={w.label}>
          {i > 0 && (i === ways.length - 1 ? ' or ' : ', ')}
          {w.label === 'Email' ? 'email ' : w.label === 'WhatsApp' ? 'WhatsApp ' : 'call '}
          <a className="font-semibold text-primary hover:underline" href={w.href}>
            {w.value}
          </a>
        </React.Fragment>
      ))}
    </>
  );
};

// ---------------- Help ----------------

const QUESTIONS: Array<{ q: string; a: React.ReactNode }> = [
  {
    q: 'How do I add money?',
    a: (
      <>
        On your wallet, tap <Strong>Add money</Strong>, pick Orange Money or Afrimoney and enter the amount. Approve the
        request on your phone and the money shows in your wallet as soon as the network confirms it.
      </>
    ),
  },
  {
    q: 'Can I use the bank card I already have?',
    a: (
      <>
        Yes, a Visa or Mastercard. Open <Strong>Cards</Strong> and tap <Strong>Add a card</Strong>, enter an amount, and type your card on
        the payment page. The money goes into your wallet, ready to spend, and the card is listed in Cards for next time.
      </>
    ),
  },
  {
    q: 'How do I get a loan for my business?',
    a: (
      <>
        Open <Strong>Services</Strong>, then <Strong>Microfinance</Strong>, and send a request. A lender reads it and decides. You pay back the
        same amount you got, in weekly or monthly parts taken from your wallet. There is no interest. Your ID must be approved first.
      </>
    ),
  },
  {
    q: 'How do I cash out to my phone?',
    a: (
      <>
        Tap <Strong>Send Money</Strong>, choose your mobile money network and enter your number. The fee is shown before
        you confirm. Sending to another Anbarr Pay wallet is free.
      </>
    ),
  },
  {
    q: 'How do I withdraw money from my fundraiser?',
    a: (
      <>
        Open <Strong>Services</Strong>, then <Strong>Fundraisers</Strong>, and tap <Strong>Withdraw</Strong> under your fundraiser.
        Send the money to an Orange Money or Afrimoney number for a 1% fee, or to your wallet for free. Only the person who
        started the fundraiser can do this, and you do not have to close it first.
      </>
    ),
  },
  {
    q: 'How do I raise my limits?',
    a: (
      <>
        Send your ID from <Strong>Identity &amp; Limits</Strong>. We check it by hand, and once it is approved you can
        send up to SLE 250,000 in one payment and SLE 1,000,000 a day. Until then the limits are SLE 2,500 per payment
        and SLE 5,000 a day.
      </>
    ),
  },
  {
    q: 'I forgot my PIN.',
    a: (
      <>
        On the PIN screen, tap <Strong>Forgot PIN</Strong> and follow the steps to prove it is you. If you are stuck,
        contact us below.
      </>
    ),
  },
  {
    q: 'I sent money to the wrong person.',
    a: (
      <>
        Contact us straight away with the receipt. We will ask the person who received it to send it back, but a
        payment that has been spent cannot always be recovered, so check the name before you confirm.
      </>
    ),
  },
  {
    q: 'My phone was lost or stolen.',
    a: (
      <>
        Contact us at once so we can pause your account. Nobody can open your wallet without your PIN, and you can
        sign in again on a new phone.
      </>
    ),
  },
  {
    q: 'How do I delete my account?',
    a: (
      <>
        Open your account from your initials at the top of your wallet, then tap <Strong>Delete account</Strong>. You
        can read <a className="font-semibold text-primary hover:underline" href={infoPagePath('delete-account')}>what is removed and what we keep</a>{' '}
        first.
      </>
    ),
  },
];

const HelpPage: React.FC = () => {
  const ways = contactMethods();
  return (
    <div className="space-y-8">
      <section className="rounded-3xl border border-border bg-surface-card p-5 sm:p-6 space-y-4">
        <div>
          <h2 className="font-display text-xl font-bold text-ink">Talk to a person</h2>
          <p className="mt-1 text-[15px] text-ink-muted">
            {COMPANY.supportHours ? `We answer ${COMPANY.supportHours}.` : 'We reply as quickly as we can.'} Have your
            @name ready, and never share your PIN with anyone, including us.
          </p>
        </div>
        {hasSupportContact ? (
          <div className="grid gap-2.5 sm:grid-cols-3">
            {ways.map((w) => (
              <a
                key={w.label}
                href={w.href}
                target={w.href.startsWith('http') ? '_blank' : undefined}
                rel="noreferrer"
                className="flex min-h-[56px] items-center gap-3 rounded-2xl border border-border px-4 py-3 hover:bg-surface-muted"
              >
                <span className="material-symbols-outlined text-[22px] text-primary">{w.icon}</span>
                <span className="min-w-0">
                  <span className="block text-sm font-semibold text-ink">{w.label}</span>
                  <span className="block truncate text-sm text-ink-muted">{w.value}</span>
                </span>
              </a>
            ))}
          </div>
        ) : (
          <p className="rounded-2xl bg-surface-muted px-4 py-3 text-sm text-ink-muted">
            Our support line is being set up. It will appear here soon.
          </p>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="font-display text-xl font-bold text-ink">Quick answers</h2>
        <div className="divide-y divide-border rounded-3xl border border-border bg-surface-card">
          {QUESTIONS.map(({ q, a }) => (
            <details key={q} className="group px-5 py-4">
              <summary className="flex min-h-[28px] cursor-pointer list-none items-center justify-between gap-4 text-[15px] font-semibold text-ink">
                {q}
                <span className="material-symbols-outlined text-[20px] text-ink-subtle transition-transform group-open:rotate-180">
                  expand_more
                </span>
              </summary>
              <p className="mt-2 text-[15px] leading-relaxed text-ink-muted">{a}</p>
            </details>
          ))}
        </div>
      </section>
    </div>
  );
};

// ---------------- Terms ----------------

const TermsPage: React.FC = () => (
  <div className="space-y-7">
    <p className="text-[15px] leading-relaxed text-ink-muted">
      These terms are the agreement between you and {COMPANY.legalName} ({COMPANY.address}) for using Anbarr Pay. By
      creating an account you agree to them. Please read them; they are written to be short and clear.
    </p>

    <Section title="1. Your account">
      <List
        items={[
          'You must be 18 or older and open only one personal account.',
          'Give your real name and details, and keep them up to date.',
          'Keep your password and PIN to yourself. Anyone with your PIN can move your money, so never share it — we will never ask for it.',
          'Tell us at once if your phone is lost or you think someone else used your account.',
        ]}
      />
    </Section>

    <Section title="2. Limits and ID checks">
      <p>
        New accounts can send up to <Strong>SLE 2,500</Strong> in one payment and <Strong>SLE 5,000</Strong> a day, and
        hold up to <Strong>SLE 25,000</Strong>. To raise this to SLE 250,000 per payment, SLE 1,000,000 a day and a
        SLE 5,000,000 balance, send your ID in the app. A person checks it; until it is approved your limits stay the
        same. We may decline an ID or ask for more proof, and we will tell you why.
      </p>
    </Section>

    <Section title="3. Adding and cashing out money">
      <List
        items={[
          'You can add money and cash out with Orange Money and Afrimoney. We reach these networks through a payment partner.',
          'You can also add money with a Visa or Mastercard that is yours. Your bank may refuse a payment or add its own charge.',
          'Money arrives once the network or your bank confirms it. Sometimes this takes a few minutes.',
          'Sending to another Anbarr Pay wallet is free. Cashing out to mobile money costs 1% of the amount. Every fee is shown before you confirm.',
          'Your balance does not earn interest.',
        ]}
      />
    </Section>

    <Section title="4. Paying shops and protected orders">
      <p>
        When you pay a shop with a protected order, we hold your payment until you confirm you received what you
        bought, or until the order is refunded. If something goes wrong, contact the shop first, then us.
      </p>
      <p>
        If you run a shop: for other sales through our checkout, most of the money is yours straight away and 15% is
        held for refunds. It goes into your wallet on the first morning after{' '}
        <Strong>{REFUND_HOLD_DAYS} days</Strong>, less anything you refunded. You can still refund a buyer after that,
        from your own balance.
      </p>
    </Section>

    <Section title="5. Osusu and loans">
      <List
        items={[
          'In an Osusu you agree to pay the same amount each round until everyone has had a turn. We take it from your wallet on the due day. What you miss, you owe to the people in the group.',
          'A loan is between you and the lender, who decides whether to give it. You pay back the same amount you got, in the parts you agreed to, taken from your wallet on each due day.',
          'No interest, fee or penalty is added to a loan, even when a part is late. What is late stays owed until it is paid.',
          'Anbarr Pay does not lend its own money and does not promise that other people will pay you.',
        ]}
      />
    </Section>

    <Section title="6. What you must not do">
      <List
        items={[
          'Use Anbarr Pay for fraud, scams, money laundering or anything illegal.',
          "Use someone else's ID, account, bank card or phone number.",
          'Try to break, overload or get around how the app works.',
        ]}
      />
    </Section>

    <Section title="7. When we may pause an account">
      <p>
        We may pause an account, or hold a payment, if we suspect fraud, if an ID cannot be confirmed, or if the law
        requires it. We will tell you how to reach us, and we release the account as soon as the matter is settled.
      </p>
    </Section>

    <Section title="8. Mistakes and complaints">
      <p>
        Check the name and amount before you confirm. A payment sent to the wrong person cannot always be reversed,
        but we will help you ask for it back. For any problem or complaint, contact us <ContactLine />.
      </p>
    </Section>

    <Section title="9. Changes and closing your account">
      <p>
        We may update these terms. We will let you know before an important change applies to you.
      </p>
      <p>
        You can delete your account at any time: open your account in the app and tap{' '}
        <Strong>Delete account</Strong>. First move out your balance, let payments in progress finish, settle any
        protected order, close your fundraisers, and finish any Osusu or loan. Deleting cannot be undone. We keep payment records for{' '}
        <Strong>{KEPT_FOR}</Strong> afterwards, and{' '}
        <a className="font-semibold text-primary hover:underline" href={infoPagePath('delete-account')}>this page</a>{' '}
        lists what is removed and what is kept.
      </p>
    </Section>

    <Section title="10. Law">
      <p>These terms are governed by the laws of Sierra Leone.</p>
    </Section>
  </div>
);

// ---------------- Privacy ----------------

const PrivacyPage: React.FC = () => (
  <div className="space-y-7">
    <p className="text-[15px] leading-relaxed text-ink-muted">
      This explains what {COMPANY.legalName} collects when you use Anbarr Pay, why, and the choices you have. We do not
      sell your information, and the app has no advertising trackers.
    </p>

    <Section title="What we collect">
      <List
        items={[
          <><Strong>Your account:</Strong> name, @name, email and phone number.</>,
          <><Strong>Your ID, if you send it:</Strong> document type and number, full name, date of birth, nationality and address.</>,
          <><Strong>Your payments:</Strong> amounts, dates, who you paid or were paid by, and the phone numbers used to add or cash out money.</>,
          <><Strong>Your bank card, if you add one:</Strong> whether it is a Visa or Mastercard, and its last four digits.</>,
          <><Strong>Your loan requests:</Strong> your business, what the money is for, and the lender’s answer.</>,
          <><Strong>Your device:</Strong> the address it connects from and basic device details, so we can keep accounts safe.</>,
          <>If you turn on fingerprint or face sign-in, your fingerprint or face never leaves your phone.</>,
        ]}
      />
    </Section>

    <Section title="Why we use it">
      <List
        items={[
          'To run your wallet and move your money.',
          'To check IDs and set your limits.',
          'To stop fraud and protect your account.',
          'To meet our legal duties and answer your questions.',
        ]}
      />
    </Section>

    <Section title="Who we share it with">
      <List
        items={[
          'Our payment partner, the mobile money networks (Orange Money, Afrimoney) and your bank, only as needed to move your money.',
          'The shop or person you pay, who sees your name and the payment.',
          'The people in your Osusu, who see your name, @name and whether you have paid.',
          'Lenders, when you ask for a loan: they see your name, @name, phone number, your request and how many loans you have paid back.',
          'Companies that host our app and database and send our emails for us.',
          'Authorities, when the law requires it.',
        ]}
      />
    </Section>

    <Section title="Where it is kept and for how long">
      <p>
        Your information is stored on servers in Europe. We keep it while your account is open.
      </p>
      <p>
        When you delete your account we remove the details we no longer need. For <Strong>{KEPT_FOR}</Strong> after that
        we keep your payment records, the name, @name and phone number they belong to, and your ID details if you sent
        them, because payment companies must keep these records. Copies in our backups clear within 30 days.
      </p>
    </Section>

    <Section title="Your choices">
      <p>
        You can see and correct your details in the app, and{' '}
        <a className="font-semibold text-primary hover:underline" href={infoPagePath('delete-account')}>delete your account</a>{' '}
        there at any time. To ask for a copy of what we hold, contact us <ContactLine />.
      </p>
    </Section>

    <Section title="On your device">
      <p>
        The app remembers your sign-in and settings, such as dark mode, on your device. You can clear them by signing
        out.
      </p>
    </Section>
  </div>
);

// ---------------- Delete your account ----------------

const DeleteAccountPage: React.FC<{ onOpenApp: () => void }> = ({ onOpenApp }) => (
  <div className="space-y-7">
    <p className="text-[15px] leading-relaxed text-ink-muted">
      You can delete your Anbarr Pay account yourself, in the Anbarr Pay app or here on the website. It takes a minute
      and cannot be undone.
    </p>

    <Section title="How to delete it">
      <ol className="list-decimal space-y-1.5 pl-5 marker:font-semibold marker:text-ink">
        <li>Open the app, or sign in at anbarrpay.com.</li>
        <li>Tap your initials at the top of your wallet to open your account.</li>
        <li>
          Scroll to the bottom and tap <Strong>Delete account</Strong>.
        </li>
        <li>Read what is removed and kept, then enter your PIN.</li>
      </ol>
      <button
        type="button"
        onClick={onOpenApp}
        className="mt-2 min-h-12 rounded-2xl bg-primary px-5 text-sm font-semibold text-on-primary hover:bg-primary-hover cursor-pointer"
      >
        Open Anbarr Pay
      </button>
    </Section>

    <Section title="Before you start">
      <p>Your account can be deleted once all of these are settled. The app tells you if one is left.</p>
      <List
        items={[
          'Your wallet and cards are empty. Cash the money out or send it to someone.',
          'No payment is still in progress.',
          'Every protected order is confirmed or refunded.',
          'Your fundraisers are closed and the money is withdrawn.',
          'You have left or finished every Osusu, and no loan is still being paid back.',
          `If you sell through Anbarr Pay, money held for refunds has reached your wallet. This takes about ${REFUND_HOLD_DAYS} days after a sale.`,
        ]}
      />
    </Section>

    <Section title="What is removed straight away">
      <List items={DELETION_REMOVES} />
      <p>Copies in our backups clear within 30 days.</p>
    </Section>

    <Section title={`What we keep for ${KEPT_FOR}`}>
      <List items={DELETION_KEEPS} />
      <p>
        Payment companies must keep these records. People you paid also still see those payments in their own history.
      </p>
    </Section>

    <Section title="If you cannot sign in">
      <p>
        Use <Strong>Forgot password</Strong> on the sign-in screen first. If that does not work, contact us{' '}
        <ContactLine /> with your @name and we will help you.
      </p>
    </Section>
  </div>
);

// ---------------- the page ----------------

/**
 * Puts a page's title, description and address in the document head, so a page opened from
 * inside the app reads the same as one loaded directly (the build writes those tags into
 * help.html, terms.html, privacy.html and delete-account.html). Returns a function that puts the previous ones back.
 */
function applyPageMeta(meta: PageMeta): () => void {
  const url = pageUrl(meta.path);
  const targets: Array<[string, 'content' | 'href', string]> = [
    ['meta[name="description"]', 'content', meta.description],
    ['meta[property="og:title"]', 'content', meta.title],
    ['meta[property="og:description"]', 'content', meta.description],
    ['meta[property="og:url"]', 'content', url],
    ['meta[name="twitter:title"]', 'content', meta.title],
    ['meta[name="twitter:description"]', 'content', meta.description],
    ['link[rel="canonical"]', 'href', url],
  ];
  const previousTitle = document.title;
  const previous = targets.map(([selector, attribute]) => document.head.querySelector(selector)?.getAttribute(attribute));
  document.title = meta.title;
  targets.forEach(([selector, attribute, value]) => document.head.querySelector(selector)?.setAttribute(attribute, value));
  return () => {
    document.title = previousTitle;
    targets.forEach(([selector, attribute], i) => {
      const value = previous[i];
      if (value != null) document.head.querySelector(selector)?.setAttribute(attribute, value);
    });
  };
}

export const InfoPage: React.FC<{ page: InfoPageId; onClose: () => void; onOpen: (page: InfoPageId) => void }> = ({
  page,
  onClose,
  onOpen,
}) => {
  useEffect(() => {
    const restore = applyPageMeta(INFO_PAGE_META[page]);
    window.scrollTo({ top: 0, behavior: 'instant' });
    return restore;
  }, [page]);

  /** Links between these pages open in place: a full load would sign a customer out. */
  const openLinkedPage = (event: React.MouseEvent) => {
    const href = (event.target as HTMLElement).closest('a')?.getAttribute('href');
    const linked = href?.startsWith('/') ? infoPageFor(href) : null;
    if (!linked) return;
    event.preventDefault();
    onOpen(linked);
  };

  return (
    <div className="min-h-screen bg-surface text-ink antialiased">
      <header className="sticky top-0 z-30 border-b border-border bg-surface-card/90 backdrop-blur-md">
        <div className="mx-auto flex h-15 max-w-3xl items-center justify-between gap-3 px-4 sm:px-6">
          <button
            type="button"
            onClick={onClose}
            className="inline-flex min-h-[44px] items-center gap-1.5 text-sm font-semibold text-primary hover:underline cursor-pointer"
          >
            <span className="material-symbols-outlined text-[20px]">arrow_back</span>
            Back to Anbarr Pay
          </button>
          <img src="/icon.svg" alt="Anbarr Pay" className="h-8 w-8" />
        </div>
      </header>

      <main className="mx-auto max-w-3xl px-4 py-8 sm:px-6 sm:py-10 space-y-8" onClick={openLinkedPage}>
        <div className="space-y-1.5">
          <h1 className="font-display text-3xl font-bold text-ink">{TITLES[page]}</h1>
          {page !== 'help' && <p className="text-sm text-ink-subtle">Last updated {COMPANY.policiesUpdated}</p>}
          {page === 'help' && <p className="text-[15px] text-ink-muted">Answers to common questions, and how to reach us.</p>}
        </div>

        {page === 'help' && <HelpPage />}
        {page === 'terms' && <TermsPage />}
        {page === 'privacy' && <PrivacyPage />}
        {page === 'delete-account' && <DeleteAccountPage onOpenApp={onClose} />}

        <nav aria-label="More information" className="flex flex-wrap gap-x-5 gap-y-2 border-t border-border pt-6 text-sm">
          {INFO_PAGES
            .filter((id) => id !== page)
            .map((id) => (
              <a
                key={id}
                href={infoPagePath(id)}
                className="font-semibold text-primary hover:underline"
              >
                {TITLES[id]}
              </a>
            ))}
        </nav>
      </main>
    </div>
  );
};
