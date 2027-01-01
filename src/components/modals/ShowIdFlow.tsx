import React, { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import type { KycDocumentType, KycSetup, KycSubmissionSummary, UserProfile, WorkspaceSnapshot } from '../../types';
import { IdPhotos } from '../kyc/IdPhotos';
import { Choices, Cover, Field, inputLook, MainButton, Notice, Page, QuietButton, Result, type Option } from '../ui';

interface ShowIdFlowProps {
  user: UserProfile;
  sent: KycSubmissionSummary | null;
  onClose: () => void;
  onUpdated: (snapshot: WorkspaceSnapshot) => void;
}

const IDS: Array<Option & { value: KycDocumentType; number: string }> = [
  { value: 'nin', title: 'National ID card', number: 'The number on your ID card' },
  { value: 'passport', title: 'Passport', number: 'Your passport number' },
  { value: 'drivers_license', title: 'Driver’s licence', number: 'Your licence number' },
  { value: 'business_reg', title: 'Business registration', number: 'Your registration number' },
];

const wrong = (err: unknown) => (err instanceof Error ? err.message : 'Your ID was not sent. Please try again.');

/**
 * Two short pages: which ID, then the person on it. Where the owner asks for photos they come after
 * that, here or on the page of an ID checking company. Nothing changes until the ID is approved.
 */
export const ShowIdFlow: React.FC<ShowIdFlowProps> = ({ user, sent, onClose, onUpdated }) => {
  const [step, setStep] = useState<'waiting' | 'id' | 'person' | 'photos'>(sent?.status === 'pending' ? 'waiting' : 'id');
  /** How IDs are checked here; null until the server has said so. */
  const [setup, setSetup] = useState<KycSetup | null>(null);
  const [kind, setKind] = useState<KycDocumentType>(sent?.documentType ?? (user.role === 'merchant' ? 'business_reg' : 'nin'));
  const [number, setNumber] = useState('');
  const [name, setName] = useState(sent?.fullLegalName || user.name);
  const [born, setBorn] = useState(sent?.dateOfBirth ?? '');
  const [phone, setPhone] = useState(sent?.phone || user.phone || '');
  const [street, setStreet] = useState(sent?.addressLine ?? '');
  const [town, setTown] = useState(sent?.city ?? '');
  const [country, setCountry] = useState(sent?.nationality || 'Sierra Leone');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const chosen = IDS.find((one) => one.value === kind) ?? IDS[0];

  useEffect(() => {
    let gone = false;
    api.getKycSetup().then(
      (now) => !gone && setSetup(now),
      // Asked again when they send it.
      () => {},
    );
    return () => {
      gone = true;
    };
  }, []);

  /** Runs one thing that can go wrong, and says so if it did. */
  const attempt = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (err) {
      setError(wrong(err));
    } finally {
      setBusy(false);
    }
  };

  const send = async (now: KycSetup) => {
    const { snapshot, verificationUrl } = await api.submitKyc({
      fullLegalName: name.trim(),
      dateOfBirth: born,
      nationality: country.trim() || 'Sierra Leone',
      addressLine: street.trim(),
      city: town.trim(),
      documentType: kind,
      phone: phone.trim(),
      idReference: number.trim(),
    });
    onUpdated(snapshot);
    if (snapshot.user.kycTier === 'verified') return onClose();
    setSetup({ ...now, staged: [], providerCheckOpen: now.provider !== null });
    setStep('waiting');
    if (verificationUrl) window.location.assign(verificationUrl);
  };

  if (step === 'waiting' && setup?.providerCheckOpen) {
    return (
      <Cover key="finish" title="Show your ID">
        <Result tone="waiting" title="One more thing" detail="Take photos of your ID and your face on the next page. Then we can check it.">
          {error && <Notice tone="bad">{error}</Notice>}
          <MainButton
            busy={busy && 'One moment…'}
            onClick={() => void attempt(async () => window.location.assign((await api.startKycProviderCheck()).verificationUrl))}
          >
            Take the photos
          </MainButton>
          <QuietButton onClick={onClose} aria-label="Close">
            Later
          </QuietButton>
        </Result>
      </Cover>
    );
  }

  if (step === 'waiting') {
    return (
      <Cover key={step} title="Show your ID">
        <Result
          tone="waiting"
          title="We are checking your ID"
          detail="A person looks at it. When it is approved you can send up to SLE 250,000 at one time."
        >
          <MainButton onClick={onClose} aria-label="Close">
            OK
          </MainButton>
          <QuietButton onClick={() => setStep('id')}>I made a mistake</QuietButton>
        </Result>
      </Cover>
    );
  }

  if (step === 'id') {
    return (
      <Cover key={step} title="Show your ID">
        <Page title="Which ID do you have?" hint="With an ID you can send up to SLE 250,000 at one time." onBack={onClose}>
          <form
            className="space-y-6"
            onSubmit={(e) => {
              e.preventDefault();
              if (!/^[A-Z0-9-]{6,32}$/.test(number.trim())) {
                setError('Type the whole number. It has at least 6 letters and digits.');
                return;
              }
              setError(null);
              setStep('person');
            }}
          >
            {sent?.status === 'rejected' && (
              <Notice tone="careful">{sent.reviewNotes || 'We could not accept the last one.'} Please check it and send it again.</Notice>
            )}
            <Choices
              label="Choose one"
              options={IDS.filter((one) => one.value !== 'business_reg' || user.role === 'merchant')}
              value={kind}
              onChange={(value) => setKind(value as KycDocumentType)}
            />
            <Field id="id-number" label={chosen.number} error={error}>
              <input
                id="id-number"
                autoCapitalize="characters"
                autoComplete="off"
                spellCheck={false}
                value={number}
                onChange={(e) => {
                  setNumber(e.target.value.toUpperCase());
                  setError(null);
                }}
                className={`${inputLook} tabular-nums`}
              />
            </Field>
            <MainButton type="submit" missing={!number.trim() && 'Type the number on your ID.'}>
              Continue
            </MainButton>
          </form>
        </Page>
      </Cover>
    );
  }

  const missing =
    name.trim().length < 2
      ? 'Type your full name.'
      : !born
        ? 'Choose your date of birth.'
        : street.trim().length < 4
          ? 'Type your street.'
          : town.trim().length < 2
            ? 'Type your town.'
            : phone.trim().length < 8 && 'Type your phone number.';

  if (step === 'photos' && setup) {
    return (
      <Cover key={step} title="Show your ID">
        <IdPhotos
          passport={kind === 'passport'}
          have={setup.staged}
          onHave={(staged) => setSetup({ ...setup, staged })}
          busy={busy}
          error={error}
          onSend={() => void attempt(() => send(setup))}
          onBack={() => {
            setError(null);
            setStep('person');
          }}
        />
      </Cover>
    );
  }

  return (
    <Cover key={step} title="Show your ID">
      <Page title="Who is on it?" onBack={() => setStep('id')} inner>
        <form
          className="space-y-6"
          onSubmit={(e) => {
            e.preventDefault();
            void attempt(async () => {
              const now = setup ?? (await api.getKycSetup());
              setSetup(now);
              if (now.photoCapture) setStep('photos');
              else await send(now);
            });
          }}
        >
          <Field id="id-name" label="Full name" hint="The same as on the ID.">
            <input id="id-name" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} className={inputLook} />
          </Field>
          <Field id="id-born" label="Date of birth">
            <input id="id-born" type="date" autoComplete="bday" value={born} onChange={(e) => setBorn(e.target.value)} className={inputLook} />
          </Field>
          {kind === 'passport' && (
            <Field id="id-country" label="Country of the passport">
              <input id="id-country" autoComplete="country-name" value={country} onChange={(e) => setCountry(e.target.value)} className={inputLook} />
            </Field>
          )}
          <Field id="id-street" label={kind === 'business_reg' ? 'Street of the business' : 'Your street'}>
            <input
              id="id-street"
              autoComplete="address-line1"
              value={street}
              onChange={(e) => setStreet(e.target.value)}
              placeholder="24 Wilkinson Road"
              className={inputLook}
            />
          </Field>
          <Field id="id-town" label="Town">
            <input
              id="id-town"
              autoComplete="address-level2"
              value={town}
              onChange={(e) => setTown(e.target.value)}
              placeholder="Freetown"
              className={inputLook}
            />
          </Field>
          {!user.phone && (
            <Field id="id-phone" label="Your phone number">
              <input id="id-phone" type="tel" autoComplete="tel" value={phone} onChange={(e) => setPhone(e.target.value)} className={inputLook} />
            </Field>
          )}
          {error && <Notice tone="bad">{error}</Notice>}
          <MainButton type="submit" missing={missing} busy={busy && 'Sending…'}>
            {setup?.photoCapture || setup?.provider ? 'Continue' : 'Send my ID'}
          </MainButton>
          <p className="text-[15px] text-ink-muted">By sending it you say these details are yours, and that we may check them.</p>
        </form>
      </Page>
    </Cover>
  );
};
