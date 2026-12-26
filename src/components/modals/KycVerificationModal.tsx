import React, { useEffect, useState } from 'react';
import { api, formatShortDate, formatSLE } from '../../lib/api';
import { KYC_DOCUMENT_LABELS } from '../../lib/banks';
import { KycDocumentType, KycPhotoKind, KycSetup, KycSubmissionSummary, UserProfile, WorkspaceSnapshot } from '../../types';
import { KycPhotoStep } from '../kyc/KycPhotoStep';

interface KycVerificationModalProps {
  open: boolean;
  user: UserProfile;
  kycSubmission: KycSubmissionSummary | null;
  onClose: () => void;
  onUpdated: (snapshot: WorkspaceSnapshot, message: string) => void;
}

const DOC_OPTIONS: Array<{
  value: KycDocumentType;
  label: string;
  placeholder: string;
  hint: string;
}> = [
  {
    value: 'nin',
    label: 'National ID (NIN)',
    placeholder: 'e.g. SL-NIN-8829104',
    hint: 'NCRA Sierra Leone National Identification Number',
  },
  {
    value: 'passport',
    label: 'International Passport',
    placeholder: 'e.g. SL-PP-402918',
    hint: 'Valid government-issued passport number',
  },
  {
    value: 'drivers_license',
    label: "Driver's License",
    placeholder: 'e.g. SLRSA-551920',
    hint: 'SLRSA national driver license number',
  },
  {
    value: 'business_reg',
    label: 'OARG Business Registration',
    placeholder: 'e.g. OARG-BN-2024-891',
    hint: 'For merchant & registered business accounts',
  },
];

export const KycVerificationModal: React.FC<KycVerificationModalProps> = ({
  open,
  user,
  kycSubmission,
  onClose,
  onUpdated,
}) => {
  const isVerified = user.kycTier === 'verified';
  const isPending = !isVerified && kycSubmission?.status === 'pending';
  const isDeclined = !isVerified && kycSubmission?.status === 'rejected';
  const [editing, setEditing] = useState(!isVerified && !isPending);
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [setup, setSetup] = useState<KycSetup | null>(null);
  const [staged, setStaged] = useState<KycPhotoKind[]>([]);
  const [photoConsent, setPhotoConsent] = useState(false);
  const [opening, setOpening] = useState(false);
  const photoCapture = !!setup?.photoCapture;
  const provider = setup?.provider ?? null;
  const totalSteps = photoCapture ? 3 : 2;

  const [fullLegalName, setFullLegalName] = useState(kycSubmission?.fullLegalName || user.name);
  const [dateOfBirth, setDateOfBirth] = useState(kycSubmission?.dateOfBirth || '');
  const [phone, setPhone] = useState(kycSubmission?.phone || user.phone || '');
  const [addressLine, setAddressLine] = useState(kycSubmission?.addressLine || '');
  const [city, setCity] = useState(kycSubmission?.city || 'Freetown');
  const [nationality, setNationality] = useState(kycSubmission?.nationality || 'Sierra Leone');
  const [documentType, setDocumentType] = useState<KycDocumentType>(
    kycSubmission?.documentType || (user.role === 'merchant' ? 'business_reg' : 'nin'),
  );
  const [idReference, setIdReference] = useState('');
  const [attestationAccepted, setAttestationAccepted] = useState(false);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setEditing(user.kycTier !== 'verified' && kycSubmission?.status !== 'pending');
    setStep(1);
    setFullLegalName(kycSubmission?.fullLegalName || user.name);
    setDateOfBirth(kycSubmission?.dateOfBirth || '');
    setPhone(kycSubmission?.phone || user.phone || '');
    setAddressLine(kycSubmission?.addressLine || '');
    setCity(kycSubmission?.city || 'Freetown');
    setNationality(kycSubmission?.nationality || 'Sierra Leone');
    setDocumentType(
      kycSubmission?.documentType || (user.role === 'merchant' ? 'business_reg' : 'nin'),
    );
    setIdReference('');
    setAttestationAccepted(false);
    setPhotoConsent(false);
    setError(null);
    let live = true;
    api
      .getKycSetup()
      .then((s) => {
        if (!live) return;
        setSetup(s);
        setStaged(s.staged);
      })
      .catch(() => live && setSetup(null));
    return () => {
      live = false;
    };
  }, [open, user, kycSubmission]);

  /** Goes to the provider's page. In the phone app it opens in the phone's browser and comes back here. */
  const goToProvider = (url: string) => {
    window.location.assign(url);
  };

  const continueProviderCheck = async () => {
    setOpening(true);
    setError(null);
    try {
      const res = await api.startKycProviderCheck();
      goToProvider(res.verificationUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The ID check could not start.');
    } finally {
      setOpening(false);
    }
  };

  if (!open) return null;

  const usagePct =
    user.limits.dailyOutflowMax > 0
      ? Math.min(100, Math.round((user.limits.dailyOutflowUsed / user.limits.dailyOutflowMax) * 100))
      : 0;

  const handleNextStep = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (fullLegalName.trim().length < 2) {
      setError('Enter your full legal name.');
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateOfBirth.trim())) {
      setError('Select your date of birth.');
      return;
    }
    const digits = phone.replace(/[^\d]/g, '');
    if (digits.length < 8 || digits.length > 15) {
      setError('Enter an active phone number (8–15 digits).');
      return;
    }
    if (addressLine.trim().length < 4 || city.trim().length < 2) {
      setError('Enter your street address and city or district.');
      return;
    }
    setStep(2);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!attestationAccepted) {
      setError('Confirm that your submitted identity details belong to you.');
      return;
    }
    if (photoCapture && step === 2) {
      if (idReference.trim().length < 6) {
        setError('Enter the number printed on your ID.');
        return;
      }
      setStep(3);
      return;
    }
    if (photoCapture) {
      const needed: KycPhotoKind[] = ['id_front', ...(documentType === 'passport' ? [] : ['id_back' as const]), 'selfie', 'selfie_left', 'selfie_right'];
      if (needed.some((k) => !staged.includes(k))) {
        setError('Take every photo above first.');
        return;
      }
      if (!photoConsent) {
        setError('Agree to the use of your photos for this check.');
        return;
      }
    }
    setSaving(true);
    try {
      const res = await api.submitKyc({
        fullLegalName: fullLegalName.trim(),
        dateOfBirth: dateOfBirth.trim(),
        nationality: nationality.trim() || 'Sierra Leone',
        addressLine: addressLine.trim(),
        city: city.trim(),
        documentType,
        phone: phone.trim(),
        idReference: idReference.trim(),
      });
      if (res.verificationUrl) {
        goToProvider(res.verificationUrl);
        return;
      }
      onUpdated(
        res.snapshot,
        res.snapshot.user.kycTier === 'verified'
          ? 'Identity verified — tier limits upgraded'
          : provider
          ? 'Details saved. Open the ID sheet again to take your photos.'
          : 'ID sent. We’ll raise your limits as soon as it’s checked.',
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to complete verification.');
    } finally {
      setSaving(false);
    }
  };

  const selectedDocMeta = DOC_OPTIONS.find((d) => d.value === documentType) ?? DOC_OPTIONS[0];

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="kyc-modal-title"
    >
      <div className="w-full max-w-lg max-h-[92vh] overflow-y-auto bg-surface-card border border-border rounded-t-3xl sm:rounded-3xl p-6 shadow-2xl space-y-5">
        <div className="flex items-center justify-between pb-3 border-b border-border">
          <div>
            <h2 id="kyc-modal-title" className="font-display text-lg font-bold text-ink">
              {(isVerified || isPending) && !editing ? 'Identity & Tier Limits' : 'Identity Verification (KYC)'}
            </h2>
            <p className="text-xs text-ink-muted mt-0.5">
              {isPending && !editing
                ? 'Your ID is being checked'
                : isVerified && !editing
                ? 'Verified Tier active · Enhanced settlement & bank payout limits'
                : `Step ${step} of ${totalSteps} · ${step === 1 ? 'Personal & Contact Details' : step === 2 ? 'Government ID Verification' : 'ID Photos & Live Selfie'}`}
            </p>
          </div>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="w-10 h-10 rounded-full flex items-center justify-center text-ink-subtle hover:bg-surface-muted hover:text-ink cursor-pointer"
          >
            <span className="material-symbols-outlined text-[18px]">close</span>
          </button>
        </div>

        {/* Tier Limits Overview Strip */}
        <div className="rounded-2xl border border-border bg-surface p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span
                className={`material-symbols-outlined text-[18px] ${
                  isVerified ? 'text-success' : 'text-warning'
                }`}
              >
                {isVerified ? 'verified_user' : 'shield'}
              </span>
              <span className="text-sm font-bold text-ink">
                {isVerified ? 'Verified Tier' : 'Standard Tier'}
              </span>
            </div>
            <span className="font-mono text-xs text-ink-muted tabular-nums">
              {formatSLE(user.limits.dailyOutflowUsed)} / {formatSLE(user.limits.dailyOutflowMax)} today
            </span>
          </div>

          <div className="h-2 w-full rounded-full bg-surface-muted overflow-hidden">
            <div
              className={`h-full rounded-full transition-all ${
                usagePct >= 90 ? 'bg-danger' : 'bg-primary'
              }`}
              style={{ width: `${usagePct}%` }}
            />
          </div>

          <div className="grid grid-cols-3 gap-2 pt-1 text-xs">
            <div>
              <div className="text-ink-subtle">Per Transfer</div>
              <div className="font-mono font-bold text-ink tabular-nums mt-0.5">
                {formatSLE(user.limits.perTransactionMax)}
              </div>
            </div>
            <div>
              <div className="text-ink-subtle">Daily Limit</div>
              <div className="font-mono font-bold text-ink tabular-nums mt-0.5">
                {formatSLE(user.limits.dailyOutflowMax)}
              </div>
            </div>
            <div>
              <div className="text-ink-subtle">Wallet Cap</div>
              <div className="font-mono font-bold text-ink tabular-nums mt-0.5">
                {formatSLE(user.limits.maxWalletBalance)}
              </div>
            </div>
          </div>
        </div>

        {isPending && !editing ? (
          <div className="space-y-4">
            <div className="rounded-2xl border border-warning/25 bg-warning-soft/50 p-4 flex items-start gap-3">
              <span className="material-symbols-outlined text-[20px] text-warning shrink-0 mt-0.5">hourglass_top</span>
              <div className="text-xs text-ink space-y-1">
                <div className="font-bold">We’re checking your ID</div>
                <p className="text-ink-muted">
                  Your current limits stay on until it’s approved. Then single payments go up to SLE 250,000 and
                  daily limits to SLE 1,000,000.
                </p>
              </div>
            </div>
            <dl className="divide-y divide-border text-sm border border-border rounded-2xl px-4">
              <div className="py-3 flex justify-between gap-4">
                <dt className="text-ink-muted">Document</dt>
                <dd className="font-semibold text-ink text-right">
                  {kycSubmission ? KYC_DOCUMENT_LABELS[kycSubmission.documentType] : 'National ID (NIN)'}
                </dd>
              </div>
              <div className="py-3 flex justify-between gap-4">
                <dt className="text-ink-muted">Reference</dt>
                <dd className="font-mono font-semibold text-ink text-right tabular-nums">{kycSubmission?.idNumberMasked}</dd>
              </div>
              {kycSubmission?.submittedAt && (
                <div className="py-3 flex justify-between gap-4">
                  <dt className="text-ink-muted">Sent</dt>
                  <dd className="text-ink text-right">{formatShortDate(kycSubmission.submittedAt)}</dd>
                </div>
              )}
            </dl>
            {setup?.providerCheckOpen && (
              <div className="space-y-2">
                {error && <p role="alert" className="text-xs text-danger font-medium">{error}</p>}
                <button
                  type="button"
                  disabled={opening}
                  onClick={() => void continueProviderCheck()}
                  className="w-full min-h-[44px] rounded-2xl bg-primary hover:bg-primary-hover disabled:opacity-60 text-on-primary text-sm font-semibold cursor-pointer"
                >
                  {opening ? 'Opening…' : 'Take your ID photos and selfie'}
                </button>
                <p className="text-[11px] text-ink-subtle">
                  Your limits go up once your ID card and a live selfie have been checked. This takes about two minutes.
                </p>
              </div>
            )}
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => {
                  setEditing(true);
                  setStep(1);
                }}
                className="flex-1 min-h-[44px] rounded-2xl border border-border hover:bg-surface-muted text-sm font-semibold text-ink cursor-pointer"
              >
                Fix a mistake
              </button>
              <button
                type="button"
                onClick={onClose}
                className="flex-1 min-h-[44px] rounded-2xl bg-primary hover:bg-primary-hover text-on-primary text-sm font-semibold cursor-pointer"
              >
                Done
              </button>
            </div>
          </div>
        ) : isVerified && !editing ? (
          <div className="space-y-4">
            <div className="rounded-2xl border border-success/25 bg-success-soft/50 p-4 flex items-start gap-3">
              <span className="material-symbols-outlined text-[20px] text-success shrink-0 mt-0.5">
                check_circle
              </span>
              <div className="text-xs text-ink space-y-1">
                <div className="font-bold">KYC Verification Complete</div>
                <p className="text-ink-muted">
                  Your account has full Verified Tier limits (up to SLE 250,000 per transaction and
                  SLE 1,000,000 daily outflow) plus eligibility for multi-currency virtual and tiered physical cards.
                </p>
              </div>
            </div>

            <dl className="divide-y divide-border text-sm border border-border rounded-2xl px-4">
              <div className="py-3 flex justify-between gap-4">
                <dt className="text-ink-muted">Legal Name</dt>
                <dd className="font-semibold text-ink text-right">
                  {kycSubmission?.fullLegalName || user.name}
                </dd>
              </div>
              <div className="py-3 flex justify-between gap-4">
                <dt className="text-ink-muted">Document</dt>
                <dd className="font-semibold text-ink text-right">
                  {kycSubmission ? KYC_DOCUMENT_LABELS[kycSubmission.documentType] : 'National ID (NIN)'}
                </dd>
              </div>
              <div className="py-3 flex justify-between gap-4">
                <dt className="text-ink-muted">Reference</dt>
                <dd className="font-mono font-semibold text-ink text-right tabular-nums">
                  {kycSubmission?.idNumberMasked || user.idReference || 'Verified'}
                </dd>
              </div>
              <div className="py-3 flex justify-between gap-4">
                <dt className="text-ink-muted">Verified Phone</dt>
                <dd className="font-mono text-ink text-right">{kycSubmission?.phone || user.phone}</dd>
              </div>
              {kycSubmission && (
                <>
                  <div className="py-3 flex justify-between gap-4">
                    <dt className="text-ink-muted">Location</dt>
                    <dd className="text-ink text-right">
                      {kycSubmission.city}, {kycSubmission.nationality}
                    </dd>
                  </div>
                  {kycSubmission.reviewedAt && (
                    <div className="py-3 flex justify-between gap-4">
                      <dt className="text-ink-muted">Verified On</dt>
                      <dd className="text-ink text-right">
                        {formatShortDate(kycSubmission.reviewedAt)}
                      </dd>
                    </div>
                  )}
                </>
              )}
            </dl>

            <div className="flex items-center gap-3">
              {kycSubmission?.status !== 'verified' && (
                <button
                  type="button"
                  onClick={() => {
                    setEditing(true);
                    setStep(1);
                  }}
                  className="flex-1 min-h-[44px] rounded-2xl border border-border hover:bg-surface-muted text-sm font-semibold text-ink cursor-pointer"
                >
                  Update ID Details
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                className="flex-1 min-h-[44px] rounded-2xl bg-primary hover:bg-primary-hover text-on-primary text-sm font-semibold cursor-pointer"
              >
                Done
              </button>
            </div>
          </div>
        ) : (
          <>
            {isDeclined && (
              <div role="status" className="rounded-2xl bg-danger-soft border border-danger/20 p-3.5 text-xs text-ink space-y-1">
                <div className="font-bold text-danger">We couldn’t approve your last ID</div>
                {kycSubmission?.reviewNotes && <div>{kycSubmission.reviewNotes}</div>}
                <div className="text-ink-muted">Check the details below and send it again.</div>
              </div>
            )}
            {!isVerified && (
              <div className="rounded-2xl bg-primary-soft/60 border border-primary/20 p-3.5 text-xs text-ink-muted space-y-1">
                <div className="font-bold text-primary">Unlock Verified Tier Limits</div>
                <div>
                  Raise single transfers from SLE 2,500 to <strong className="text-ink">SLE 250,000</strong> and daily outflow to <strong className="text-ink">SLE 1,000,000</strong>.
                </div>
              </div>
            )}

            {error && (
              <div
                role="alert"
                className="p-3 rounded-xl bg-danger-soft border border-danger/20 text-danger text-xs font-medium flex items-center gap-2"
              >
                <span className="material-symbols-outlined text-[16px] shrink-0">error</span>
                <span>{error}</span>
              </div>
            )}

            {step === 1 ? (
              <form onSubmit={handleNextStep} className="space-y-3.5">
                <div>
                  <label htmlFor="kyc-full-name" className="block text-xs font-semibold text-ink mb-1.5">
                    Full Legal Name (as printed on ID)
                  </label>
                  <input
                    id="kyc-full-name"
                    type="text"
                    required
                    value={fullLegalName}
                    onChange={(e) => setFullLegalName(e.target.value)}
                    placeholder="e.g. Aminata Kamara"
                    className="w-full h-11 px-3 rounded-xl border border-border bg-surface text-sm text-ink focus:outline-none focus:border-primary"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="kyc-dob" className="block text-xs font-semibold text-ink mb-1.5">
                      Date of Birth (18+)
                    </label>
                    <input
                      id="kyc-dob"
                      type="date"
                      required
                      value={dateOfBirth}
                      onChange={(e) => setDateOfBirth(e.target.value)}
                      className="w-full h-11 px-3 rounded-xl border border-border bg-surface text-sm text-ink focus:outline-none focus:border-primary"
                    />
                  </div>
                  <div>
                    <label htmlFor="kyc-phone" className="block text-xs font-semibold text-ink mb-1.5">
                      Active Phone Number
                    </label>
                    <input
                      id="kyc-phone"
                      type="tel"
                      required
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      placeholder="+232 76 123 456"
                      className="w-full h-11 px-3 rounded-xl border border-border bg-surface text-sm text-ink focus:outline-none focus:border-primary"
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="kyc-address" className="block text-xs font-semibold text-ink mb-1.5">
                    Residential or Business Street Address
                  </label>
                  <input
                    id="kyc-address"
                    type="text"
                    required
                    value={addressLine}
                    onChange={(e) => setAddressLine(e.target.value)}
                    placeholder="e.g. 24 Wilkinson Road"
                    className="w-full h-11 px-3 rounded-xl border border-border bg-surface text-sm text-ink focus:outline-none focus:border-primary"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="kyc-city" className="block text-xs font-semibold text-ink mb-1.5">
                      City / District
                    </label>
                    <input
                      id="kyc-city"
                      type="text"
                      required
                      value={city}
                      onChange={(e) => setCity(e.target.value)}
                      placeholder="e.g. Freetown"
                      className="w-full h-11 px-3 rounded-xl border border-border bg-surface text-sm text-ink focus:outline-none focus:border-primary"
                    />
                  </div>
                  <div>
                    <label htmlFor="kyc-nationality" className="block text-xs font-semibold text-ink mb-1.5">
                      Country / Nationality
                    </label>
                    <input
                      id="kyc-nationality"
                      type="text"
                      required
                      value={nationality}
                      onChange={(e) => setNationality(e.target.value)}
                      className="w-full h-11 px-3 rounded-xl border border-border bg-surface text-sm text-ink focus:outline-none focus:border-primary"
                    />
                  </div>
                </div>

                <div className="flex items-center gap-3 pt-2">
                  <button
                    type="button"
                    onClick={onClose}
                    className="flex-1 min-h-[44px] rounded-2xl border border-border hover:bg-surface-muted text-sm font-semibold text-ink cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="flex-1 min-h-[44px] rounded-2xl bg-primary hover:bg-primary-hover text-on-primary text-sm font-semibold cursor-pointer"
                  >
                    Continue to ID Document
                  </button>
                </div>
              </form>
            ) : step === 3 ? (
              <form onSubmit={handleSubmit} className="space-y-4">
                <KycPhotoStep
                  documentType={documentType}
                  documentLabel={selectedDocMeta.label}
                  staged={staged}
                  onStagedChange={setStaged}
                />
                <label className="flex items-start gap-2.5 p-3 rounded-xl border border-border bg-surface cursor-pointer">
                  <input
                    type="checkbox"
                    checked={photoConsent}
                    onChange={(e) => setPhotoConsent(e.target.checked)}
                    className="mt-0.5 w-4 h-4 accent-primary cursor-pointer"
                  />
                  <span className="text-xs text-ink-muted leading-relaxed">
                    I agree that Anbarr Pay may use these photos only to check that the ID is mine and that I took the selfie
                    myself. The photos are stored encrypted, are seen only by the staff who check IDs, and are deleted if the
                    check is declined or replaced.
                  </span>
                </label>
                <div className="flex items-center gap-3 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setError(null);
                      setStep(2);
                    }}
                    className="min-h-[44px] px-4 rounded-2xl border border-border hover:bg-surface-muted text-sm font-semibold text-ink cursor-pointer"
                  >
                    Back
                  </button>
                  <button
                    type="submit"
                    disabled={saving}
                    className="flex-1 min-h-[44px] rounded-2xl bg-primary hover:bg-primary-hover disabled:opacity-60 text-on-primary text-sm font-semibold cursor-pointer"
                  >
                    {saving ? 'Sending…' : 'Send for checking'}
                  </button>
                </div>
              </form>
            ) : (
              <form onSubmit={handleSubmit} className="space-y-4">
                <div>
                  <span className="block text-xs font-semibold text-ink mb-2">
                    Select Government ID or Registration
                  </span>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {DOC_OPTIONS.map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => setDocumentType(opt.value)}
                        className={`min-h-[44px] px-3 py-2.5 rounded-xl border text-left transition-colors cursor-pointer ${
                          documentType === opt.value
                            ? 'border-primary bg-primary-soft text-primary'
                            : 'border-border bg-surface text-ink hover:bg-surface-muted'
                        }`}
                      >
                        <div className="text-xs font-bold">{opt.label}</div>
                        <div className="text-[11px] text-ink-muted mt-0.5 line-clamp-1">{opt.hint}</div>
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label htmlFor="kyc-doc-number" className="block text-xs font-semibold text-ink mb-1.5">
                    {selectedDocMeta.label} Reference Number
                  </label>
                  <input
                    id="kyc-doc-number"
                    type="text"
                    required
                    value={idReference}
                    onChange={(e) => setIdReference(e.target.value.toUpperCase())}
                    placeholder={selectedDocMeta.placeholder}
                    className="w-full h-11 px-3 rounded-xl border border-border bg-surface font-mono text-sm text-ink focus:outline-none focus:border-primary"
                  />
                  <p className="text-[11px] text-ink-subtle mt-1">
                    Only the last few characters of your ID are shown after this.
                  </p>
                </div>

                <label className="flex items-start gap-2.5 p-3 rounded-xl border border-border bg-surface cursor-pointer">
                  <input
                    type="checkbox"
                    checked={attestationAccepted}
                    onChange={(e) => setAttestationAccepted(e.target.checked)}
                    className="mt-0.5 w-4 h-4 accent-primary cursor-pointer"
                  />
                  <span className="text-xs text-ink-muted leading-relaxed">
                    I confirm these details match my official document and authorize Anbarr Pay to verify my identity for higher SLE wallet limits.
                  </span>
                </label>

                <div className="flex items-center gap-3 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setError(null);
                      setStep(1);
                    }}
                    className="min-h-[44px] px-4 rounded-2xl border border-border hover:bg-surface-muted text-sm font-semibold text-ink cursor-pointer"
                  >
                    Back
                  </button>
                  <button
                    type="submit"
                    disabled={saving}
                    className="flex-1 min-h-[44px] rounded-2xl bg-primary hover:bg-primary-hover disabled:opacity-60 text-on-primary text-sm font-semibold cursor-pointer"
                  >
                    {saving
                      ? 'Verifying Identity...'
                      : photoCapture
                      ? 'Continue to Photos'
                      : provider
                      ? 'Continue to ID Photos'
                      : 'Complete Verification'}
                  </button>
                </div>
              </form>
            )}
          </>
        )}
      </div>
    </div>
  );
};
