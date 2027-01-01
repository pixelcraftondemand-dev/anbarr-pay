import React, { lazy, Suspense, useEffect, useState } from 'react';
import { BACKGROUND_LOCK_LABELS, type BackgroundLockOption } from '../../config/appLockConfig';
import { usePWAInstall } from '../../hooks/usePWAInstall';
import { showAccountNumber } from '../../lib/accountNumber';
import { formatWhen } from '../../lib/activity';
import { api, roundSLE } from '../../lib/api';
import { forgetFingerprint, savedFingerprint } from '../../lib/deviceFingerprint';
import type { InfoPageId } from '../../lib/infoPages';
import { isNativeApp } from '../../lib/nativeApp';
import { phoneHasFingerprint } from '../../lib/webauthn';
import type { ScreenProps, SecurityAuditEvent } from '../../types';
import { showPhone } from '../FindPerson';
import { LockScreen } from '../lock/LockScreen';
import { Choices, CopyButton, Empty, Face, List, MainButton, Notice, Page, QuietButton, Row, Sheet, Switch, TextButton, Waiting } from '../ui';

const FingerprintSetup = lazy(() => import('../FingerprintSetup').then((m) => ({ default: m.FingerprintSetup })));
const ShowIdFlow = lazy(() => import('../modals/ShowIdFlow').then((m) => ({ default: m.ShowIdFlow })));
const DeleteAccountFlow = lazy(() => import('../modals/DeleteAccountFlow').then((m) => ({ default: m.DeleteAccountFlow })));

interface AccountScreenProps extends ScreenProps {
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  lockAfter: BackgroundLockOption;
  onChangeLockAfter: (option: BackgroundLockOption) => void;
  onLock: () => void;
  onSignOut: () => void;
  onOpenPage: (page: InfoPageId) => void;
  onOpenAdmin: () => void;
}

/** Who this is, how much they can move, how the app opens, and help. */
export const AccountScreen: React.FC<AccountScreenProps> = ({
  snapshot,
  openWith,
  onOpen,
  onSnapshotUpdate,
  theme,
  onToggleTheme,
  lockAfter,
  onChangeLockAfter,
  onLock,
  onSignOut,
  onOpenPage,
  onOpenAdmin,
}) => {
  const { user, kycSubmission } = snapshot;
  const { limits } = user;
  const [open, setOpen] = useState<'pin' | 'finger' | 'id' | 'lock' | 'history' | 'install' | 'signout' | 'delete' | null>(openWith.showId ? 'id' : null);
  const [phoneCan, setPhoneCan] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pwa = usePWAInstall();
  const close = () => setOpen(null);

  useEffect(() => {
    let gone = false;
    void phoneHasFingerprint().then((can) => !gone && setPhoneCan(can));
    return () => {
      gone = true;
    };
  }, []);

  const saved = savedFingerprint(user.handle);
  const here = user.biometricDevices.find((device) => device.id === saved);
  const elsewhere = user.biometricDevices.filter((device) => device !== here);
  const checkingId = user.kycTier === 'standard' && kycSubmission?.status === 'pending';

  const turnOff = async (id: string) => {
    setBusy(id);
    setError(null);
    try {
      const { snapshot: next } = await api.removeBiometric(id);
      if (id === saved) forgetFingerprint(user.handle);
      onSnapshotUpdate(next, 'Fingerprint is off');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Fingerprint was not turned off. Please try again.');
    } finally {
      setBusy(null);
    }
  };

  return (
    <Page title="My account">
      <div className="space-y-8">
        <div className="flex items-center gap-4">
          <Face name={user.name} big />
          <div className="min-w-0">
            <p className="text-lg leading-snug font-semibold break-words text-ink">{user.name}</p>
            {user.phone && <p className="text-base text-ink-muted tabular-nums">{showPhone(user.phone)}</p>}
          </div>
        </div>

        <List>
          <Row title={user.handle} detail="Anbarr ID" end={<CopyButton text={user.handle} what="Anbarr ID" />} />
          {user.accountNumber && (
            <Row
              title={<span className="tabular-nums">{showAccountNumber(user.accountNumber)}</span>}
              detail="Account number"
              end={<CopyButton text={user.accountNumber} what="account number" />}
            />
          )}
          <Row icon="qr_code_2" title="My QR code" onClick={() => onOpen('receive')} />
        </List>

        <List title="How much you can send">
          <Row
            title={`${roundSLE(limits.perTransactionMax)} at one time`}
            detail={`${roundSLE(limits.dailyOutflowMax)} in one day. You have sent ${roundSLE(limits.dailyOutflowUsed)} today.`}
          />
          {user.kycTier === 'verified' ? (
            <Row icon="verified" title="Your ID is approved" />
          ) : (
            <Row
              icon="badge"
              title={checkingId ? 'We are checking your ID' : kycSubmission?.status === 'rejected' ? 'Send your ID again' : 'Show your ID to send more'}
              detail={
                checkingId
                  ? 'You can send more when it is approved.'
                  : kycSubmission?.status === 'rejected'
                    ? kycSubmission.reviewNotes || 'We could not accept the last one.'
                    : 'Up to SLE 250,000 at one time'
              }
              onClick={() => setOpen('id')}
            />
          )}
        </List>

        <List title="Opening the app">
          <Row icon="pin" title={user.hasPin ? 'Change your PIN' : 'Make a PIN'} onClick={() => setOpen('pin')} />
          {(phoneCan || here) && (
            <Row
              icon="fingerprint"
              title="Fingerprint"
              detail={here ? 'On for this phone' : 'Open and pay without typing your PIN'}
              end={
                <Switch
                  on={Boolean(here)}
                  label="Fingerprint on this phone"
                  disabled={busy !== null}
                  onChange={() => (here ? void turnOff(here.id) : setOpen('finger'))}
                />
              }
            />
          )}
          {elsewhere.map((device) => (
            <Row
              key={device.id}
              icon="fingerprint"
              title={device.deviceLabel}
              detail="Fingerprint on another phone"
              end={
                <TextButton busy={busy === device.id && 'One moment…'} onClick={() => void turnOff(device.id)}>
                  Turn off
                </TextButton>
              }
            />
          ))}
          <Row icon="lock_clock" title="Lock when I leave the app" detail={LOCK_WORDS[lockAfter]} onClick={() => setOpen('lock')} />
        </List>
        {error && <Notice tone="bad">{error}</Notice>}

        <List title="More">
          <Row
            icon="help"
            title="Help"
            detail={snapshot.helpAnswered ? 'We answered your message' : undefined}
            onClick={() => onOpenPage('help')}
          />
          <Row icon="history" title="Sign-ins and changes" onClick={() => setOpen('history')} />
          <Row icon="dark_mode" title="Dark look" end={<Switch on={theme === 'dark'} label="Dark look" onChange={onToggleTheme} />} />
          {!isNativeApp() && !pwa.isInstalled && (pwa.isInstallable || pwa.isIOS) && (
            <Row
              icon="install_mobile"
              title="Put Anbarr Pay on this phone"
              onClick={() => (pwa.isInstallable ? void pwa.install() : setOpen('install'))}
            />
          )}
          {user.admin && <Row icon="admin_panel_settings" title="Admin console" onClick={onOpenAdmin} />}
        </List>

        <div className="space-y-3">
          <QuietButton onClick={onLock}>Lock now</QuietButton>
          <QuietButton onClick={() => setOpen('signout')}>Sign out</QuietButton>
          <p className="pt-2 text-center">
            <TextButton className="!text-danger" onClick={() => setOpen('delete')}>
              Delete my account
            </TextButton>
          </p>
        </div>
      </div>

      {open === 'lock' && (
        <Sheet title="Lock when I leave the app" onClose={close}>
          <Choices
            label="How soon?"
            value={lockAfter}
            onChange={(value) => {
              onChangeLockAfter(value as BackgroundLockOption);
              close();
            }}
            options={(Object.keys(BACKGROUND_LOCK_LABELS) as BackgroundLockOption[]).map((value) => ({ value, title: LOCK_WORDS[value] }))}
          />
        </Sheet>
      )}
      {open === 'history' && <History onClose={close} />}
      {open === 'install' && (
        <Sheet title="Put Anbarr Pay on this phone" onClose={close}>
          <ol className="list-decimal space-y-3 pl-6 text-lg text-ink">
            <li>Press the Share button at the bottom of Safari.</li>
            <li>Choose “Add to Home Screen”.</li>
            <li>Press “Add”.</li>
          </ol>
        </Sheet>
      )}
      {open === 'signout' && (
        <Sheet title="Sign out?" onClose={close}>
          <p className="text-base text-ink-muted">Your money stays safe. To come back you need your phone number or email and your password.</p>
          <div className="mt-6 space-y-3">
            <MainButton onClick={onSignOut}>Sign out</MainButton>
            <QuietButton onClick={close}>Stay</QuietButton>
          </div>
        </Sheet>
      )}
      {open === 'pin' && (
        <LockScreen
          user={user}
          initialMode={user.hasPin ? 'change-current' : 'setup-create'}
          onUnlockSuccess={close}
          onSetupSuccess={(next) => {
            close();
            onSnapshotUpdate(next, 'Your new PIN is saved');
          }}
          onRequireFullLogin={onSignOut}
          onCancelChange={close}
        />
      )}
      <Suspense fallback={null}>
        {open === 'finger' && <FingerprintSetup user={user} onDone={onSnapshotUpdate} onClose={close} />}
        {open === 'id' && <ShowIdFlow user={user} sent={kycSubmission} onClose={close} onUpdated={onSnapshotUpdate} />}
        {open === 'delete' && <DeleteAccountFlow userId={user.id} handle={user.handle} onClose={close} onDeleted={onSignOut} />}
      </Suspense>
    </Page>
  );
};

const LOCK_WORDS: Record<BackgroundLockOption, string> = {
  immediate: 'At once',
  '30s': 'After 30 seconds',
  '1m': 'After 1 minute',
  '5m': 'After 5 minutes',
};

/** What happened on the account, for somebody who wonders whether it was them. */
const HAPPENED: Partial<Record<SecurityAuditEvent['eventType'], string>> = {
  login_success: 'You signed in',
  login_failed: 'Someone tried to sign in',
  pin_changed: 'PIN changed',
  pin_locked: 'Too many wrong PINs',
  biometric_enrolled: 'Fingerprint turned on',
  biometric_removed: 'Fingerprint turned off',
  biometric_verified: 'Opened with fingerprint',
  sca_authorized: 'You confirmed with your PIN',
  card_revealed: 'Card number shown',
  kyc_submitted: 'You sent your ID',
  kyc_verified: 'Your ID was approved',
  gateway_payment: 'You paid a shop',
  gateway_refund: 'You paid a customer back',
  fundraiser_created: 'You started a fundraiser',
  fundraiser_updated: 'You changed a fundraiser',
};

const History: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const [events, setEvents] = useState<SecurityAuditEvent[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let gone = false;
    api
      .getSecurityEvents()
      .then((found) => !gone && setEvents(found.events))
      .catch((err: Error) => !gone && setProblem(err.message));
    return () => {
      gone = true;
    };
  }, []);
  return (
    <Sheet title="Sign-ins and changes" onClose={onClose}>
      {problem ? (
        <Notice tone="bad">{problem}</Notice>
      ) : !events ? (
        <Waiting>One moment…</Waiting>
      ) : events.length === 0 ? (
        <Empty>Nothing yet.</Empty>
      ) : (
        <>
          <p className="mb-4 text-base text-ink-muted">Something here was not you? Change your PIN and contact us from the Help page.</p>
          <List>
            {events.slice(0, 20).map((event) => (
              <Row
                key={event.id}
                title={HAPPENED[event.eventType] ?? 'Website payments changed'}
                detail={`${formatWhen(event.createdAt)}${event.outcome === 'success' ? '' : ' · did not work'}`}
              />
            ))}
          </List>
        </>
      )}
    </Sheet>
  );
};
