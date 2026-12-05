import React, { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { AuthGate } from '../AuthGate';
import type { WalletModalType } from '../modals/WalletActionModal';
import { api, formatShortDate, formatSLE } from '../../lib/api';
import {
  LedgerTransaction,
  MerchantGatewayKey,
  PaymentRequest,
  SavedMeter,
  ScreenId,
  WorkspaceSnapshot,
} from '../../types';

const WalletActionModal = lazy(() =>
  import('../modals/WalletActionModal').then((m) => ({ default: m.WalletActionModal })),
);

interface ServicesScreenProps {
  snapshot: WorkspaceSnapshot | null;
  pendingPayCode: string | null;
  onClearPayCode: () => void;
  onAuthSuccess: (snapshot: WorkspaceSnapshot) => void;
  onSnapshotUpdate: (snapshot: WorkspaceSnapshot, toast?: string) => void;
  onNavigate: (screen: ScreenId) => void;
  onSelectTransaction: (tx: LedgerTransaction) => void;
}

type ServiceTab = 'links' | 'bills' | 'escrow' | 'gateway';

export const ServicesScreen: React.FC<ServicesScreenProps> = ({
  snapshot,
  pendingPayCode,
  onClearPayCode,
  onAuthSuccess,
  onSnapshotUpdate,
  onNavigate,
  onSelectTransaction,
}) => {
  const [tab, setTab] = useState<ServiceTab>('links');
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [walletModal, setWalletModal] = useState<WalletModalType>(null);

  // Pay by Code
  const [codeInput, setCodeInput] = useState('');
  const [activePayRequest, setActivePayRequest] = useState<PaymentRequest | null>(null);
  const [payReqError, setPayReqError] = useState<string | null>(null);
  const [payingRequest, setPayingRequest] = useState(false);

  // Escrow releases/refunds
  const [busyOrderId, setBusyOrderId] = useState<string | null>(null);

  // Saved Utility Meters / Bills (EDSA, NRA, GUMA, Airtime)
  const [showAddMeter, setShowAddMeter] = useState(false);
  const [meterProvider, setMeterProvider] = useState<SavedMeter['provider']>('EDSA');
  const [meterNumber, setMeterNumber] = useState('');
  const [meterLabel, setMeterLabel] = useState('');
  const [payMeterTarget, setPayMeterTarget] = useState<SavedMeter | null>(null);
  const [billAmount, setBillAmount] = useState('');
  const [billError, setBillError] = useState<string | null>(null);
  const [payingBill, setPayingBill] = useState(false);

  // Embeddable Payment Gateway Keys & Live Test
  const [gatewayKeys, setGatewayKeys] = useState<MerchantGatewayKey[]>([]);
  const [loadingKeys, setLoadingKeys] = useState(false);
  const [keyLabel, setKeyLabel] = useState('');
  const [keyOrigins, setKeyOrigins] = useState('*');
  const [keyWebhook, setKeyWebhook] = useState('');
  const [creatingKey, setCreatingKey] = useState(false);
  const [gatewayError, setGatewayError] = useState<string | null>(null);
  const [freshSecrets, setFreshSecrets] = useState<{
    publicKey: string;
    secretKey: string;
    webhookSecret: string;
  } | null>(null);
  const [embedDemoAmount, setEmbedDemoAmount] = useState('25');
  const [embedDemoTitle, setEmbedDemoTitle] = useState('Website Storefront Order');

  const loadGatewayKeys = useCallback(async () => {
    if (!snapshot) return;
    setLoadingKeys(true);
    try {
      const res = await api.getGatewayKeys();
      setGatewayKeys(res.keys);
    } catch {
      // keep existing state
    } finally {
      setLoadingKeys(false);
    }
  }, [snapshot]);

  useEffect(() => {
    if (snapshot && tab === 'gateway') {
      void loadGatewayKeys();
    }
  }, [snapshot, tab, loadGatewayKeys]);

  const lookupPayCode = useCallback(async (code: string) => {
    const clean = code.trim().toUpperCase();
    if (!clean) return;
    try {
      const res = await api.getPaymentRequest(clean);
      setActivePayRequest(res.paymentRequest);
      setPayReqError(null);
    } catch (err) {
      setActivePayRequest(null);
      setPayReqError(err instanceof Error ? err.message : 'Payment code not found.');
    }
  }, []);

  useEffect(() => {
    if (pendingPayCode) {
      lookupPayCode(pendingPayCode);
    }
  }, [pendingPayCode, lookupPayCode]);

  const handlePayRequest = async () => {
    if (!activePayRequest) return;
    if (!snapshot) {
      setShowAuthModal(true);
      return;
    }
    setPayingRequest(true);
    setPayReqError(null);
    try {
      const res = await api.payPaymentRequest(activePayRequest.code);
      setActivePayRequest(null);
      setCodeInput('');
      onClearPayCode();
      onSnapshotUpdate(res.snapshot, `Paid ${formatSLE(res.paymentRequest.amount)}`);
      onSelectTransaction(res.transaction);
      onNavigate('receipt');
    } catch (err) {
      setPayReqError(err instanceof Error ? err.message : 'Payment failed.');
    } finally {
      setPayingRequest(false);
    }
  };

  const handleEscrowAction = async (orderId: string, action: 'release' | 'refund') => {
    if (!snapshot) return;
    setBusyOrderId(orderId);
    try {
      const res =
        action === 'release'
          ? await api.releaseOrder(orderId)
          : await api.refundOrder(orderId);
      onSnapshotUpdate(
        res.snapshot,
        action === 'release'
          ? `Released funds for ${res.order.title}`
          : `Refunded ${res.order.title}`,
      );
    } catch (err) {
      onSnapshotUpdate(
        snapshot,
        err instanceof Error ? err.message : 'Action failed.',
      );
    } finally {
      setBusyOrderId(null);
    }
  };

  const handleAddMeter = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!snapshot) return;
    try {
      const res = await api.addMeter({
        provider: meterProvider,
        accountNumber: meterNumber.trim(),
        label: meterLabel.trim(),
      });
      setMeterNumber('');
      setMeterLabel('');
      setShowAddMeter(false);
      onSnapshotUpdate(res.snapshot, `Saved ${res.meter.provider} account`);
    } catch (err) {
      onSnapshotUpdate(snapshot, err instanceof Error ? err.message : 'Unable to save biller.');
    }
  };

  const handlePayMeter = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payMeterTarget || !snapshot) return;
    setBillError(null);
    const num = Number(billAmount);
    if (!Number.isFinite(num) || num <= 0) {
      setBillError('Enter a valid amount.');
      return;
    }
    setPayingBill(true);
    try {
      const res = await api.payMeter(payMeterTarget.id, num);
      setPayMeterTarget(null);
      setBillAmount('');
      onSnapshotUpdate(
        res.snapshot,
        res.transaction.receiptToken
          ? `Paid ${formatSLE(num)} · Token ${res.transaction.receiptToken}`
          : `Paid ${formatSLE(num)}`,
      );
      onSelectTransaction(res.transaction);
      onNavigate('receipt');
    } catch (err) {
      setBillError(err instanceof Error ? err.message : 'Payment failed.');
    } finally {
      setPayingBill(false);
    }
  };

  const handleCreateGatewayKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!snapshot) return;
    setGatewayError(null);
    setCreatingKey(true);
    try {
      const allowedOrigins = keyOrigins
        .split(/[\s,]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await api.createGatewayKey({
        label: keyLabel.trim() || `${snapshot.user.name} Website`,
        allowedOrigins: allowedOrigins.length > 0 ? allowedOrigins : ['*'],
        webhookUrl: keyWebhook.trim() || undefined,
      });
      setFreshSecrets({
        publicKey: res.key.publicKey,
        secretKey: res.secretKey,
        webhookSecret: res.webhookSecret,
      });
      setGatewayKeys((prev) => [res.key, ...prev]);
      setKeyLabel('');
      setKeyWebhook('');
      onSnapshotUpdate(snapshot, `Created gateway key ${res.key.publicKey}`);
    } catch (err) {
      setGatewayError(err instanceof Error ? err.message : 'Unable to create gateway API key.');
    } finally {
      setCreatingKey(false);
    }
  };

  const handleRevokeGatewayKey = async (id: string) => {
    if (!snapshot) return;
    try {
      await api.revokeGatewayKey(id);
      setGatewayKeys((prev) => prev.filter((k) => k.id !== id));
      onSnapshotUpdate(snapshot, 'Gateway API key revoked');
    } catch (err) {
      setGatewayError(err instanceof Error ? err.message : 'Unable to revoke API key.');
    }
  };

  const launchEmbedDemo = (publicKey: string) => {
    if (!snapshot) return;
    const amt = Number(embedDemoAmount);
    if (!Number.isFinite(amt) || amt <= 0) {
      setGatewayError('Enter a valid SLE amount for the live embed preview.');
      return;
    }
    const startCheckout = () => {
      const sdk = (window as Window & {
        AnbarrPay?: {
          checkout: (opts: Record<string, unknown>) => void;
        };
      }).AnbarrPay;
      if (!sdk) {
        setGatewayError('Anbarr Pay embed SDK failed to initialize.');
        return;
      }
      sdk.checkout({
        publicKey,
        amount: amt,
        title: embedDemoTitle.trim() || 'Embedded Storefront Order',
        reference: `ORD-${Date.now().toString().slice(-6)}`,
        onSuccess: (receipt: { transactionId?: string }) => {
          onSnapshotUpdate(
            snapshot,
            receipt?.transactionId
              ? `Embedded checkout completed (${receipt.transactionId})`
              : 'Embedded checkout completed',
          );
        },
        onError: (err: Error) => setGatewayError(err.message),
      });
    };

    if ((window as Window & { AnbarrPay?: unknown }).AnbarrPay) {
      startCheckout();
      return;
    }

    const script = document.createElement('script');
    script.src = '/anbarr-pay-sdk.js';
    script.async = true;
    script.onload = startCheckout;
    script.onerror = () => setGatewayError('Unable to load /anbarr-pay-sdk.js');
    document.body.appendChild(script);
  };

  return (
    <div className="mx-auto max-w-5xl px-4 sm:px-6 lg:px-8 py-6 sm:py-8 space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-5 border-b border-border">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold text-ink tracking-tight">
            Services &amp; Pay
          </h1>
          <p className="text-sm text-ink-muted mt-1">
            Pay by code, collect with payment links, pay EDSA/NRA bills, and manage protected transfers.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              lookupPayCode(codeInput);
            }}
            className="flex items-center gap-1.5"
          >
            <input
              type="text"
              value={codeInput}
              onChange={(e) => setCodeInput(e.target.value.toUpperCase())}
              placeholder="Pay code (PAY-...)"
              className="h-10 w-36 px-3 rounded-xl border border-border bg-surface-card font-mono text-xs text-ink placeholder:text-ink-subtle focus:outline-none focus:border-primary"
            />
            <button
              type="submit"
              className="h-10 px-3.5 rounded-xl border border-border bg-surface-card hover:bg-surface-muted text-xs font-semibold text-ink cursor-pointer whitespace-nowrap"
            >
              Pay Code
            </button>
          </form>

          {snapshot && (
            <button
              type="button"
              onClick={() => setWalletModal('payment-link')}
              className="h-10 px-4 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs sm:text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Request Money
            </button>
          )}
        </div>
      </div>

      {/* Sub-navigation Tabs */}
      <div className="inline-flex items-center gap-1 p-1 bg-surface-muted rounded-xl overflow-x-auto max-w-full">
        <button
          type="button"
          onClick={() => setTab('links')}
          className={`px-4 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
            tab === 'links'
              ? 'bg-surface-card text-ink shadow-xs'
              : 'text-ink-muted hover:text-ink'
          }`}
        >
          Payment Links {snapshot ? `(${snapshot.paymentRequests.length})` : ''}
        </button>
        <button
          type="button"
          onClick={() => setTab('bills')}
          className={`px-4 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
            tab === 'bills'
              ? 'bg-surface-card text-ink shadow-xs'
              : 'text-ink-muted hover:text-ink'
          }`}
        >
          Bills &amp; EDSA {snapshot ? `(${snapshot.meters.length})` : ''}
        </button>
        <button
          type="button"
          onClick={() => setTab('escrow')}
          className={`px-4 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
            tab === 'escrow'
              ? 'bg-surface-card text-ink shadow-xs'
              : 'text-ink-muted hover:text-ink'
          }`}
        >
          Protected Transfers {snapshot ? `(${snapshot.orders.length})` : ''}
        </button>
        <button
          type="button"
          onClick={() => setTab('gateway')}
          className={`px-4 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
            tab === 'gateway'
              ? 'bg-surface-card text-ink shadow-xs'
              : 'text-ink-muted hover:text-ink'
          }`}
        >
          Gateway &amp; Embed {gatewayKeys.length > 0 ? `(${gatewayKeys.length})` : ''}
        </button>
      </div>

      {/* TAB 1: Payment Links & Requests */}
      {tab === 'links' && (
        <div className="bg-surface-card border border-border rounded-3xl p-5 sm:p-6">
          {!snapshot ? (
            <div className="py-10 text-center space-y-3">
              <h2 className="font-display text-lg font-bold text-ink">
                Sign in to request money
              </h2>
              <p className="text-sm text-ink-muted">
                Create shareable payment links and checkout codes to receive funds directly into your Anbarr Pay wallet.
              </p>
              <button
                type="button"
                onClick={() => setShowAuthModal(true)}
                className="h-10 px-5 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold cursor-pointer"
              >
                Sign In / Create Account
              </button>
            </div>
          ) : snapshot.paymentRequests.length === 0 ? (
            <div className="py-10 text-center space-y-3">
              <h2 className="font-display text-lg font-bold text-ink">No payment links yet</h2>
              <p className="text-sm text-ink-muted">
                Generate a payment link or counter code for any amount and share it with anyone.
              </p>
              <button
                type="button"
                onClick={() => setWalletModal('payment-link')}
                className="h-10 px-5 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold cursor-pointer"
              >
                Create Payment Link
              </button>
            </div>
          ) : (
            <div className="divide-y divide-border">
              {snapshot.paymentRequests.map((pr) => {
                const url = `${window.location.origin}/?pay=${encodeURIComponent(pr.code)}`;
                return (
                  <div
                    key={pr.code}
                    className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-semibold text-ink">{pr.title}</span>
                        <span
                          className={`text-xs font-semibold ${
                            pr.status === 'paid' ? 'text-success' : 'text-primary'
                          }`}
                        >
                          · {pr.status === 'paid' ? `Paid by ${pr.paidByHandle}` : 'Open'}
                        </span>
                      </div>
                      <div className="text-xs text-ink-muted font-mono">
                        Code: <strong className="text-ink select-all">{pr.code}</strong> ·{' '}
                        {formatShortDate(pr.createdAt)}
                      </div>
                    </div>

                    <div className="flex items-center gap-3 shrink-0">
                      <span className="font-mono text-sm font-bold text-ink tabular-nums">
                        {formatSLE(pr.amount)}
                      </span>
                      {pr.status === 'open' && (
                        <button
                          type="button"
                          onClick={() => {
                            if (navigator.clipboard) navigator.clipboard.writeText(url);
                            onSnapshotUpdate(snapshot, `Copied link for ${pr.code}`);
                          }}
                          className="h-9 px-3.5 rounded-xl border border-border hover:bg-surface-muted text-xs font-semibold text-ink cursor-pointer whitespace-nowrap"
                        >
                          Copy Link
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: Bills & Saved Meters */}
      {tab === 'bills' && (
        <div className="bg-surface-card border border-border rounded-3xl p-5 sm:p-6 space-y-4">
          {!snapshot ? (
            <div className="py-10 text-center space-y-3">
              <h2 className="font-display text-lg font-bold text-ink">
                Sign in to pay EDSA, NRA &amp; utilities
              </h2>
              <p className="text-sm text-ink-muted">
                Save your electricity meters and tax IDs for one-tap payments and permanent token receipts.
              </p>
              <button
                type="button"
                onClick={() => setShowAuthModal(true)}
                className="h-10 px-5 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold cursor-pointer"
              >
                Sign In / Create Account
              </button>
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h2 className="font-display text-base font-bold text-ink">
                    Saved Meters &amp; Tax IDs
                  </h2>
                  <p className="text-xs text-ink-muted mt-0.5">
                    EDSA, NRA, GUMA, and Airtime accounts with archived tokens
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowAddMeter(!showAddMeter)}
                  className="text-xs font-semibold text-primary hover:underline cursor-pointer whitespace-nowrap"
                >
                  {showAddMeter ? 'Cancel' : '+ Add Meter'}
                </button>
              </div>

              {showAddMeter && (
                <form
                  onSubmit={handleAddMeter}
                  className="space-y-2.5 p-4 rounded-2xl bg-surface-muted"
                >
                  <div className="grid grid-cols-3 gap-2">
                    <select
                      value={meterProvider}
                      onChange={(e) => setMeterProvider(e.target.value as SavedMeter['provider'])}
                      className="h-10 px-2 rounded-xl border border-border bg-surface-card text-xs text-ink"
                    >
                      <option value="EDSA">EDSA</option>
                      <option value="NRA">NRA Tax</option>
                      <option value="GUMA">GUMA</option>
                      <option value="Airtime">Airtime</option>
                    </select>
                    <input
                      type="text"
                      required
                      value={meterNumber}
                      onChange={(e) => setMeterNumber(e.target.value)}
                      placeholder="Meter / TIN #"
                      className="col-span-2 h-10 px-3 rounded-xl border border-border bg-surface-card text-xs text-ink font-mono"
                    />
                  </div>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      required
                      value={meterLabel}
                      onChange={(e) => setMeterLabel(e.target.value)}
                      placeholder="Label (e.g. Home Meter)"
                      className="flex-1 h-10 px-3 rounded-xl border border-border bg-surface-card text-xs text-ink"
                    />
                    <button
                      type="submit"
                      className="h-10 px-4 rounded-xl bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold cursor-pointer"
                    >
                      Save
                    </button>
                  </div>
                </form>
              )}

              {snapshot.meters.length === 0 ? (
                <div className="py-8 text-center text-xs text-ink-muted">
                  No saved meters or tax IDs yet. Click &ldquo;+ Add Meter&rdquo; to save one.
                </div>
              ) : (
                <div className="divide-y divide-border">
                  {snapshot.meters.map((m) => (
                    <div key={m.id} className="py-3 flex items-center justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <span className="w-9 h-9 rounded-full bg-primary-soft text-primary flex items-center justify-center shrink-0">
                          <span className="material-symbols-outlined text-[18px]">bolt</span>
                        </span>
                        <div className="min-w-0">
                          <div className="text-sm font-semibold text-ink truncate">
                            {m.provider} · {m.label}
                          </div>
                          <div className="font-mono text-xs text-ink-subtle truncate">
                            {m.accountNumber}
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setBillError(null);
                          setBillAmount('');
                          setPayMeterTarget(m);
                        }}
                        className="h-9 px-4 rounded-xl bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold cursor-pointer whitespace-nowrap"
                      >
                        Pay
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* TAB 3: Protected Transfers (Escrow) */}
      {tab === 'escrow' && (
        <div className="bg-surface-card border border-border rounded-3xl p-5 sm:p-6">
          {!snapshot ? (
            <div className="py-10 text-center space-y-3">
              <h2 className="font-display text-lg font-bold text-ink">
                Sign in to view protected transfers
              </h2>
              <p className="text-sm text-ink-muted">
                Track active escrow holds, release funds when confirmed, or issue refunds.
              </p>
              <button
                type="button"
                onClick={() => setShowAuthModal(true)}
                className="h-10 px-5 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold cursor-pointer"
              >
                Sign In / Create Account
              </button>
            </div>
          ) : snapshot.orders.length === 0 ? (
            <div className="py-10 text-center space-y-2">
              <h2 className="font-display text-lg font-bold text-ink">No protected transfers yet</h2>
              <p className="text-sm text-ink-muted">
                Enable &ldquo;Hold in Escrow&rdquo; when sending a transfer to protect funds until delivery.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-border">
              {snapshot.orders.map((order) => {
                const isSender = order.buyerId === snapshot.user.id;
                return (
                  <div
                    key={order.id}
                    className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-semibold text-ink">{order.title}</span>
                        <span
                          className={`text-xs font-semibold ${
                            order.status === 'in_escrow'
                              ? 'text-warning'
                              : order.status === 'refunded'
                                ? 'text-ink-muted'
                                : 'text-success'
                          }`}
                        >
                          ·{' '}
                          {order.status === 'in_escrow'
                            ? 'In Escrow'
                            : order.status === 'refunded'
                              ? 'Refunded'
                              : 'Released'}
                        </span>
                      </div>
                      <div className="text-xs text-ink-muted flex items-center gap-2 flex-wrap">
                        <span className="font-mono">{order.id}</span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {isSender
                            ? `To: ${order.sellerName} (${order.sellerHandle})`
                            : `From: ${order.buyerName} (${order.buyerHandle})`}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{formatShortDate(order.createdAt)}</span>
                      </div>
                    </div>

                    <div className="flex items-center gap-3 shrink-0">
                      <span className="font-mono text-sm font-bold text-ink tabular-nums">
                        {formatSLE(order.totalAmount)}
                      </span>
                      {order.status === 'in_escrow' && isSender && (
                        <button
                          type="button"
                          disabled={busyOrderId === order.id}
                          onClick={() => handleEscrowAction(order.id, 'release')}
                          className="h-9 px-3.5 rounded-xl bg-primary hover:bg-primary-hover disabled:opacity-60 text-on-primary text-xs font-semibold cursor-pointer whitespace-nowrap"
                        >
                          {busyOrderId === order.id ? 'Releasing...' : 'Confirm & Release'}
                        </button>
                      )}
                      {order.status === 'in_escrow' && !isSender && (
                        <button
                          type="button"
                          disabled={busyOrderId === order.id}
                          onClick={() => handleEscrowAction(order.id, 'refund')}
                          className="h-9 px-3.5 rounded-xl border border-border hover:bg-surface-muted disabled:opacity-60 text-xs font-semibold text-ink cursor-pointer whitespace-nowrap"
                        >
                          {busyOrderId === order.id ? 'Refunding...' : 'Refund'}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 4: Embeddable Payment Gateway Workbench */}
      {tab === 'gateway' && (
        <div className="space-y-5">
          {!snapshot ? (
            <div className="bg-surface-card border border-border rounded-3xl p-8 text-center space-y-3">
              <h2 className="font-display text-lg font-bold text-ink">
                Sign in to embed Anbarr Pay on your website or app
              </h2>
              <p className="text-sm text-ink-muted max-w-md mx-auto">
                Generate publishable and secret API keys, restrict allowed domains, and drop a 3-line checkout script into any storefront.
              </p>
              <button
                type="button"
                onClick={() => setShowAuthModal(true)}
                className="h-10 px-5 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold cursor-pointer"
              >
                Sign In / Create Account
              </button>
            </div>
          ) : (
            <>
              <div className="bg-surface-card border border-border rounded-3xl p-5 sm:p-6 space-y-4">
                <div>
                  <h2 className="font-display text-base font-bold text-ink">
                    Create Merchant Gateway API Key
                  </h2>
                  <p className="text-xs text-ink-muted mt-0.5">
                    Accept Anbarr Pay inside external websites or apps via iframe SDK with dynamic-linked PIN &amp; fingerprint verification.
                  </p>
                </div>

                {gatewayError && (
                  <div className="p-3 rounded-xl bg-danger-soft text-danger text-xs font-medium">
                    {gatewayError}
                  </div>
                )}

                {freshSecrets && (
                  <div className="p-4 rounded-2xl bg-warning-soft border border-warning/30 space-y-2.5 text-xs">
                    <div className="font-bold text-ink">
                      Save your secret keys now — they will not be shown again
                    </div>
                    <div className="space-y-1.5 font-mono break-all">
                      <div>
                        <span className="text-ink-muted">Publishable: </span>
                        <span className="text-ink select-all">{freshSecrets.publicKey}</span>
                      </div>
                      <div>
                        <span className="text-ink-muted">Secret Key: </span>
                        <span className="text-ink select-all">{freshSecrets.secretKey}</span>
                      </div>
                      <div>
                        <span className="text-ink-muted">Webhook HMAC: </span>
                        <span className="text-ink select-all">{freshSecrets.webhookSecret}</span>
                      </div>
                    </div>
                  </div>
                )}

                <form onSubmit={handleCreateGatewayKey} className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <input
                    type="text"
                    value={keyLabel}
                    onChange={(e) => setKeyLabel(e.target.value)}
                    placeholder="App / Storefront name"
                    className="h-10 px-3 rounded-xl border border-border bg-surface text-xs text-ink"
                  />
                  <input
                    type="text"
                    value={keyOrigins}
                    onChange={(e) => setKeyOrigins(e.target.value)}
                    placeholder="Allowed origins (e.g. * or https://shop.sl)"
                    className="h-10 px-3 rounded-xl border border-border bg-surface font-mono text-xs text-ink"
                  />
                  <div className="flex gap-2">
                    <input
                      type="url"
                      value={keyWebhook}
                      onChange={(e) => setKeyWebhook(e.target.value)}
                      placeholder="https:// webhook (optional)"
                      className="flex-1 min-w-0 h-10 px-3 rounded-xl border border-border bg-surface text-xs text-ink"
                    />
                    <button
                      type="submit"
                      disabled={creatingKey}
                      className="h-10 px-4 rounded-xl bg-primary hover:bg-primary-hover disabled:opacity-60 text-on-primary text-xs font-semibold cursor-pointer whitespace-nowrap"
                    >
                      {creatingKey ? 'Generating...' : 'Generate Key'}
                    </button>
                  </div>
                </form>
              </div>

              <div className="bg-surface-card border border-border rounded-3xl p-5 sm:p-6 space-y-4">
                <div className="flex items-center justify-between gap-3">
                  <h2 className="font-display text-base font-bold text-ink">
                    Active Embed Keys ({gatewayKeys.length})
                  </h2>
                  {loadingKeys && <span className="text-xs text-ink-muted">Refreshing...</span>}
                </div>

                {gatewayKeys.length === 0 ? (
                  <p className="text-xs text-ink-muted py-4">
                    Generate your first API key above to get the embed snippet and launch a live iframe checkout preview.
                  </p>
                ) : (
                  <div className="space-y-4">
                    {gatewayKeys.map((k) => {
                      const snippet = `<script src="${window.location.origin}/anbarr-pay-sdk.js"></script>\n<script>\n  AnbarrPay.checkout({\n    publicKey: '${k.publicKey}',\n    amount: ${Number(embedDemoAmount) || 25},\n    title: '${embedDemoTitle.replace(/'/g, '')}',\n    onSuccess: (receipt) => console.log('Paid:', receipt)\n  });\n</script>`;
                      return (
                        <div
                          key={k.id}
                          className="p-4 rounded-2xl border border-border bg-surface space-y-3"
                        >
                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                            <div className="space-y-0.5 min-w-0">
                              <div className="text-sm font-bold text-ink">{k.label}</div>
                              <div className="text-xs font-mono text-ink-muted break-all">
                                {k.publicKey} · {k.secretKeyPrefix}
                              </div>
                              <div className="text-[11px] text-ink-subtle">
                                Origins: {k.allowedOrigins.join(', ')}
                                {k.webhookUrl ? ` · Webhook: ${k.webhookUrl}` : ''}
                              </div>
                            </div>

                            <div className="flex items-center gap-2 shrink-0">
                              <button
                                type="button"
                                onClick={() => launchEmbedDemo(k.publicKey)}
                                className="h-9 px-3.5 rounded-xl bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold cursor-pointer whitespace-nowrap"
                              >
                                Test Embed Modal
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  if (navigator.clipboard) navigator.clipboard.writeText(snippet);
                                  onSnapshotUpdate(snapshot, 'Copied embed snippet');
                                }}
                                className="h-9 px-3 rounded-xl border border-border hover:bg-surface-muted text-xs font-semibold text-ink cursor-pointer whitespace-nowrap"
                              >
                                Copy Snippet
                              </button>
                              <button
                                type="button"
                                onClick={() => handleRevokeGatewayKey(k.id)}
                                className="h-9 px-3 rounded-xl text-xs font-semibold text-danger hover:bg-danger-soft cursor-pointer whitespace-nowrap"
                              >
                                Revoke
                              </button>
                            </div>
                          </div>

                          <pre className="p-3 rounded-xl bg-surface-muted text-[11px] font-mono text-ink-muted overflow-x-auto">
                            {snippet}
                          </pre>
                        </div>
                      );
                    })}

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                      <div>
                        <label htmlFor="demo-amt" className="block text-[11px] font-semibold text-ink-muted mb-1">
                          Test Preview Amount (SLE)
                        </label>
                        <input
                          id="demo-amt"
                          type="number"
                          min="1"
                          step="0.01"
                          value={embedDemoAmount}
                          onChange={(e) => setEmbedDemoAmount(e.target.value)}
                          className="w-full h-9 px-3 rounded-xl border border-border bg-surface font-mono text-xs text-ink"
                        />
                      </div>
                      <div>
                        <label htmlFor="demo-title" className="block text-[11px] font-semibold text-ink-muted mb-1">
                          Test Preview Item Title
                        </label>
                        <input
                          id="demo-title"
                          type="text"
                          value={embedDemoTitle}
                          onChange={(e) => setEmbedDemoTitle(e.target.value)}
                          className="w-full h-9 px-3 rounded-xl border border-border bg-surface text-xs text-ink"
                        />
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {/* Modal: Pay Saved Meter / Utility */}
      {payMeterTarget && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-sm bg-surface-card border border-border rounded-t-3xl sm:rounded-3xl p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-border">
              <h2 className="font-display text-base font-bold text-ink">
                Pay {payMeterTarget.provider} · {payMeterTarget.label}
              </h2>
              <button
                type="button"
                aria-label="Close"
                onClick={() => setPayMeterTarget(null)}
                className="w-9 h-9 rounded-full flex items-center justify-center text-ink-subtle hover:bg-surface-muted cursor-pointer"
              >
                <span className="material-symbols-outlined text-[18px]">close</span>
              </button>
            </div>
            <div className="text-xs font-mono text-ink-muted">
              Account / Meter: {payMeterTarget.accountNumber}
            </div>
            {billError && (
              <div className="p-3 rounded-xl bg-danger-soft text-danger text-xs font-medium">
                {billError}
              </div>
            )}
            <form onSubmit={handlePayMeter} className="space-y-4">
              <div>
                <label htmlFor="bill-amt-srv" className="block text-xs font-semibold text-ink mb-1.5">
                  Amount (SLE)
                </label>
                <input
                  id="bill-amt-srv"
                  type="number"
                  step="0.01"
                  min="1"
                  required
                  value={billAmount}
                  onChange={(e) => setBillAmount(e.target.value)}
                  placeholder="0.00"
                  className="w-full h-11 px-3 rounded-xl border border-border bg-surface font-mono text-base font-semibold text-ink tabular-nums"
                />
              </div>
              <button
                type="submit"
                disabled={payingBill}
                className="w-full h-11 rounded-2xl bg-primary hover:bg-primary-hover disabled:opacity-60 text-on-primary text-sm font-semibold cursor-pointer"
              >
                {payingBill ? 'Processing...' : 'Pay & Save Receipt'}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Deep-link or Code-entered Payment Request Checkout */}
      {(activePayRequest || payReqError) && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md bg-surface-card border border-border rounded-t-3xl sm:rounded-3xl p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-border">
              <h2 className="font-display text-lg font-bold text-ink">Payment Request</h2>
              <button
                type="button"
                aria-label="Close"
                onClick={() => {
                  setActivePayRequest(null);
                  setPayReqError(null);
                  onClearPayCode();
                }}
                className="w-9 h-9 rounded-full flex items-center justify-center text-ink-subtle hover:bg-surface-muted cursor-pointer"
              >
                <span className="material-symbols-outlined text-[18px]">close</span>
              </button>
            </div>

            {payReqError && !activePayRequest ? (
              <p className="text-sm text-danger">{payReqError}</p>
            ) : activePayRequest ? (
              <>
                <div className="space-y-1">
                  <div className="text-xs font-mono text-ink-subtle">{activePayRequest.code}</div>
                  <div className="font-display text-2xl font-bold text-ink tabular-nums">
                    {formatSLE(activePayRequest.amount)}
                  </div>
                  <div className="text-sm font-semibold text-ink">{activePayRequest.title}</div>
                  <div className="text-xs text-ink-muted">
                    Requested by {activePayRequest.creatorName} ({activePayRequest.creatorHandle})
                  </div>
                </div>

                {payReqError && (
                  <div className="p-3 rounded-xl bg-danger-soft text-danger text-xs font-medium">
                    {payReqError}
                  </div>
                )}

                {activePayRequest.status !== 'open' ? (
                  <div className="p-3 rounded-xl bg-surface-muted text-xs font-medium text-ink">
                    This payment link has already been {activePayRequest.status}.
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={payingRequest}
                    onClick={handlePayRequest}
                    className="w-full h-11 rounded-2xl bg-primary hover:bg-primary-hover disabled:opacity-60 text-on-primary text-sm font-semibold cursor-pointer"
                  >
                    {!snapshot
                      ? 'Sign In to Pay'
                      : payingRequest
                        ? 'Processing...'
                        : `Pay ${formatSLE(activePayRequest.amount)}`}
                  </button>
                )}
              </>
            ) : null}
          </div>
        </div>
      )}

      {/* Modal: Inline Auth Gate */}
      {showAuthModal && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-lg relative">
            <button
              type="button"
              aria-label="Close sign in"
              onClick={() => setShowAuthModal(false)}
              className="absolute right-4 top-4 w-9 h-9 rounded-full flex items-center justify-center text-ink-subtle hover:bg-surface-muted cursor-pointer z-10"
            >
              <span className="material-symbols-outlined text-[18px]">close</span>
            </button>
            <AuthGate
              onSuccess={(snap) => {
                setShowAuthModal(false);
                onAuthSuccess(snap);
              }}
            />
          </div>
        </div>
      )}

      {snapshot && walletModal && (
        <Suspense fallback={null}>
          <WalletActionModal
            type={walletModal}
            availableBalance={snapshot.user.balance}
            onClose={() => setWalletModal(null)}
            onUpdated={(next, msg) => onSnapshotUpdate(next, msg)}
          />
        </Suspense>
      )}
    </div>
  );
};
