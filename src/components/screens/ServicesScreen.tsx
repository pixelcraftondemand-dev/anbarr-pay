import React, { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { AuthGate } from '../AuthGate';
import { ComingSoon } from '../ComingSoon';
import { FEATURES } from '../../lib/features';
import { SecurityChallengeContext, SecurityChallengeModal } from '../SecurityChallengeModal';
import type { WalletModalType } from '../modals/WalletActionModal';
import { api, formatShortDate, formatSLE } from '../../lib/api';
import {
  FundraiserCampaign,
  FundraiserCategory,
  FundraiserContribution,
  FundraiserStatus,
  GatewayCheckoutSession,
  LedgerTransaction,
  LinkedBankAccount,
  MerchantGatewayKey,
  MobileTopUpCarrier,
  PaymentChannel,
  PaymentRequest,
  SavedMeter,
  ScreenId,
  WebhookDelivery,
  WebhookEndpoint,
  WebhookEventType,
  WorkspaceSnapshot,
} from '../../types';

const WalletActionModal = lazy(() =>
  import('../modals/WalletActionModal').then((m) => ({ default: m.WalletActionModal })),
);
const KycVerificationModal = lazy(() =>
  import('../modals/KycVerificationModal').then((m) => ({ default: m.KycVerificationModal })),
);
const LinkBankModal = lazy(() =>
  import('../modals/LinkBankModal').then((m) => ({ default: m.LinkBankModal })),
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

type ServiceTab = 'bills' | 'fundraisers' | 'banking' | 'links' | 'escrow' | 'gateway';

const FUNDRAISER_CATEGORIES: FundraiserCategory[] = [
  'Medical',
  'Education',
  'Emergency',
  'Community',
  'Business',
];

const TOPUP_CARRIERS: Array<{ id: MobileTopUpCarrier; label: string; hint: string }> = [
  { id: 'Orange', label: 'Orange', hint: 'Airtime & Data' },
  { id: 'Airtel', label: 'Airtel', hint: 'Prepaid & Data' },
  { id: 'Tigo', label: 'Tigo', hint: 'Mobile Recharge' },
  { id: 'Africell', label: 'Africell', hint: 'Airtime & Bundles' },
  { id: 'QCell', label: 'QCell', hint: 'Mobile Credit' },
];

export const ServicesScreen: React.FC<ServicesScreenProps> = ({
  snapshot,
  pendingPayCode,
  onClearPayCode,
  onAuthSuccess,
  onSnapshotUpdate,
  onNavigate,
  onSelectTransaction,
}) => {
  const [tab, setTab] = useState<ServiceTab>(pendingPayCode ? 'links' : 'bills');
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [walletModal, setWalletModal] = useState<WalletModalType>(null);
  const [walletInitialChannel, setWalletInitialChannel] = useState<PaymentChannel | undefined>(undefined);

  // Mobile Airtime & Data Top-Up (Orange, Airtel, Tigo, Africell, QCell)
  const [topupCarrier, setTopupCarrier] = useState<MobileTopUpCarrier>('Orange');
  const [topupType, setTopupType] = useState<'airtime' | 'data'>('airtime');
  const [topupPhone, setTopupPhone] = useState(snapshot?.user.phone || '');
  const [topupAmount, setTopupAmount] = useState('50');
  const [topupError, setTopupError] = useState<string | null>(null);
  const [buyingTopup, setBuyingTopup] = useState(false);

  // Banking & KYC Management
  const [showKycModal, setShowKycModal] = useState(false);
  const [showLinkBankModal, setShowLinkBankModal] = useState(false);
  const [pendingVerifyBank, setPendingVerifyBank] = useState<LinkedBankAccount | null>(null);
  const [confirmUnlinkId, setConfirmUnlinkId] = useState<string | null>(null);
  const [bankActionId, setBankActionId] = useState<string | null>(null);

  // Community Fundraisers (GoFundMe-style)
  const [fundraisers, setFundraisers] = useState<FundraiserCampaign[]>([]);
  const [myFundraisers, setMyFundraisers] = useState<FundraiserCampaign[]>([]);
  const [loadingFundraisers, setLoadingFundraisers] = useState(false);
  const [fundraiserCategoryFilter, setFundraiserCategoryFilter] = useState<'All' | FundraiserCategory>('All');
  const [fundraiserError, setFundraiserError] = useState<string | null>(null);
  const [showCreateFundraiser, setShowCreateFundraiser] = useState(false);
  const [fndTitle, setFndTitle] = useState('');
  const [fndBeneficiary, setFndBeneficiary] = useState(snapshot?.user.name || '');
  const [fndLocation, setFndLocation] = useState('Freetown, Sierra Leone');
  const [fndCategory, setFndCategory] = useState<FundraiserCategory>('Medical');
  const [fndGoal, setFndGoal] = useState('5000');
  const [fndDeadline, setFndDeadline] = useState('');
  const [fndStory, setFndStory] = useState('');
  const [creatingFundraiser, setCreatingFundraiser] = useState(false);
  const [busyFundraiserId, setBusyFundraiserId] = useState<string | null>(null);

  const [activeFundraiser, setActiveFundraiser] = useState<FundraiserCampaign | null>(null);
  const [activeContributions, setActiveContributions] = useState<FundraiserContribution[]>([]);
  const [loadingContributions, setLoadingContributions] = useState(false);
  const [contributeAmount, setContributeAmount] = useState('50');
  const [contributeMessage, setContributeMessage] = useState('');
  const [contributeAnonymous, setContributeAnonymous] = useState(false);
  const [contributeError, setContributeError] = useState<string | null>(null);
  const [contributing, setContributing] = useState(false);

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

  // Platform API Keys, Webhooks, Sessions & Delivery Logs
  const [gatewaySubTab, setGatewaySubTab] = useState<'keys' | 'webhooks' | 'sessions' | 'deliveries'>('keys');
  const [gatewayKeys, setGatewayKeys] = useState<MerchantGatewayKey[]>([]);
  const [webhooks, setWebhooks] = useState<WebhookEndpoint[]>([]);
  const [deliveries, setDeliveries] = useState<WebhookDelivery[]>([]);
  const [gatewaySessions, setGatewaySessions] = useState<GatewayCheckoutSession[]>([]);
  const [loadingKeys, setLoadingKeys] = useState(false);

  const [keyLabel, setKeyLabel] = useState('');
  const [keyOrigins, setKeyOrigins] = useState('*');
  const [keyWebhook, setKeyWebhook] = useState('');
  const [creatingKey, setCreatingKey] = useState(false);

  const [whLabel, setWhLabel] = useState('');
  const [whUrl, setWhUrl] = useState('');
  const [whEvents, setWhEvents] = useState<WebhookEventType[]>([
    'checkout.session.created',
    'payment.succeeded',
    'payment.refunded',
    'checkout.session.expired',
  ]);
  const [creatingWebhook, setCreatingWebhook] = useState(false);
  const [busyWebhookId, setBusyWebhookId] = useState<string | null>(null);
  const [busyDeliveryId, setBusyDeliveryId] = useState<string | null>(null);
  const [busySessionId, setBusySessionId] = useState<string | null>(null);
  const [expandedDeliveryId, setExpandedDeliveryId] = useState<string | null>(null);
  const [snippetMode, setSnippetMode] = useState<'embed' | 'rest' | 'verify'>('embed');

  const [gatewayError, setGatewayError] = useState<string | null>(null);
  const [freshSecrets, setFreshSecrets] = useState<{
    title: string;
    publicKey?: string;
    secretKey?: string;
    webhookSecret?: string;
  } | null>(null);
  const [embedDemoAmount, setEmbedDemoAmount] = useState('25');
  const [embedDemoTitle, setEmbedDemoTitle] = useState('Website Storefront Order');
  const [scaContext, setScaContext] = useState<SecurityChallengeContext | null>(null);

  const loadGatewayOverview = useCallback(async () => {
    if (!snapshot) return;
    setLoadingKeys(true);
    try {
      const res = await api.getIntegrationOverview();
      setGatewayKeys(res.keys);
      setWebhooks(res.webhooks);
      setDeliveries(res.deliveries);
      setGatewaySessions(res.sessions);
    } catch {
      // keep existing state
    } finally {
      setLoadingKeys(false);
    }
  }, [snapshot]);

  const loadFundraisers = useCallback(async () => {
    setLoadingFundraisers(true);
    try {
      const res = await api.listFundraisers();
      setFundraisers(res.campaigns);
      setMyFundraisers(res.myCampaigns);
    } catch {
      // keep existing state
    } finally {
      setLoadingFundraisers(false);
    }
  }, []);

  useEffect(() => {
    if (snapshot && tab === 'gateway') {
      void loadGatewayOverview();
    }
  }, [snapshot, tab, loadGatewayOverview]);

  useEffect(() => {
    if (tab === 'fundraisers' && FEATURES.fundraisers) {
      void loadFundraisers();
    }
  }, [tab, loadFundraisers]);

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
      setTab('links');
      lookupPayCode(pendingPayCode);
    }
  }, [pendingPayCode, lookupPayCode]);

  const handleBuyTopUp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!snapshot) {
      setShowAuthModal(true);
      return;
    }
    setTopupError(null);
    const num = Number(topupAmount);
    if (!Number.isFinite(num) || num <= 0) {
      setTopupError('Enter a valid top-up amount.');
      return;
    }
    if (topupPhone.replace(/\D/g, '').length < 7) {
      setTopupError('Enter a valid mobile phone number.');
      return;
    }
    setBuyingTopup(true);
    try {
      const res = await api.buyTopUp({
        carrier: topupCarrier,
        phoneNumber: topupPhone.trim(),
        amount: num,
        topupType,
      });
      onSnapshotUpdate(
        res.snapshot,
        res.transaction.receiptToken
          ? `${topupCarrier} top-up sent · Ref ${res.transaction.receiptToken}`
          : `${topupCarrier} top-up sent`,
      );
      onSelectTransaction(res.transaction);
      onNavigate('receipt');
    } catch (err) {
      setTopupError(err instanceof Error ? err.message : 'Top-up failed.');
    } finally {
      setBuyingTopup(false);
    }
  };

  const openFundraiserDetail = async (campaign: FundraiserCampaign) => {
    setActiveFundraiser(campaign);
    setContributeError(null);
    setContributeAmount('50');
    setContributeMessage('');
    setContributeAnonymous(false);
    setActiveContributions([]);
    setLoadingContributions(true);
    try {
      const res = await api.getFundraiser(campaign.id);
      setActiveFundraiser(res.campaign);
      setActiveContributions(res.contributions);
    } catch {
      // show campaign summary even if detail refresh fails
    } finally {
      setLoadingContributions(false);
    }
  };

  const handleCreateFundraiser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!snapshot) {
      setShowAuthModal(true);
      return;
    }
    setFundraiserError(null);
    const goalNum = Number(fndGoal);
    if (!Number.isFinite(goalNum) || goalNum < 10) {
      setFundraiserError('Set a fundraising goal of at least SLE 10.00.');
      return;
    }
    setCreatingFundraiser(true);
    try {
      const res = await api.createFundraiser({
        title: fndTitle.trim(),
        beneficiaryName: fndBeneficiary.trim(),
        location: fndLocation.trim(),
        category: fndCategory,
        goalAmount: goalNum,
        story: fndStory.trim(),
        deadlineAt: fndDeadline.trim() || undefined,
      });
      setShowCreateFundraiser(false);
      setFndTitle('');
      setFndStory('');
      setFndDeadline('');
      await loadFundraisers();
      onSnapshotUpdate(res.snapshot, `Launched "${res.campaign.title}"`);
    } catch (err) {
      setFundraiserError(err instanceof Error ? err.message : 'Unable to launch fundraiser.');
    } finally {
      setCreatingFundraiser(false);
    }
  };

  const handleUpdateFundraiserStatus = async (
    campaign: FundraiserCampaign,
    nextStatus: FundraiserStatus,
  ) => {
    if (!snapshot) return;
    setFundraiserError(null);
    setBusyFundraiserId(campaign.id);
    try {
      const res = await api.updateFundraiser(campaign.id, { status: nextStatus });
      if (activeFundraiser?.id === campaign.id) {
        setActiveFundraiser(res.campaign);
      }
      await loadFundraisers();
      const statusVerb =
        nextStatus === 'paused'
          ? 'Paused'
          : nextStatus === 'completed'
            ? 'Completed'
            : 'Reopened';
      onSnapshotUpdate(res.snapshot, `${statusVerb} "${res.campaign.title}"`);
    } catch (err) {
      setFundraiserError(err instanceof Error ? err.message : 'Unable to update fundraiser.');
    } finally {
      setBusyFundraiserId(null);
    }
  };

  const handleConfirmContribute = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeFundraiser) return;
    if (!snapshot) {
      setActiveFundraiser(null);
      setShowAuthModal(true);
      return;
    }
    setContributeError(null);
    const num = Number(contributeAmount);
    if (!Number.isFinite(num) || num <= 0) {
      setContributeError('Enter a valid contribution amount greater than zero.');
      return;
    }
    if (num > snapshot.user.balance) {
      setContributeError(
        `Amount exceeds available wallet balance (${formatSLE(snapshot.user.balance)}).`,
      );
      return;
    }

    const targetCampaign = activeFundraiser;
    const messageToSend = contributeMessage.trim();
    const anonFlag = contributeAnonymous;

    setScaContext({
      mode: 'action-sca',
      identifier: snapshot.user.handle,
      displayName: snapshot.user.name,
      biometricsEnrolled: snapshot.user.biometricsEnabled,
      action: 'transfer',
      target: targetCampaign.id.toLowerCase(),
      amount: num,
      title: `Contribute ${formatSLE(num)}`,
      subtitle: `Support "${targetCampaign.title}"`,
      onAuthorized: async (scaToken) => {
        setContributing(true);
        try {
          const res = await api.contributeToFundraiser(targetCampaign.id, {
            amount: num,
            message: messageToSend || undefined,
            isAnonymous: anonFlag,
            scaToken,
          });
          setActiveFundraiser(null);
          setContributeMessage('');
          await loadFundraisers();
          onSnapshotUpdate(
            res.snapshot,
            `Contributed ${formatSLE(num)} to ${targetCampaign.title}`,
          );
          onSelectTransaction(res.transaction);
          onNavigate('receipt');
        } catch (err) {
          setContributeError(err instanceof Error ? err.message : 'Contribution failed.');
        } finally {
          setContributing(false);
        }
      },
    });
  };

  const handleSetPrimaryBank = async (bank: LinkedBankAccount) => {
    if (!snapshot) return;
    setBankActionId(bank.id);
    try {
      const res = await api.setPrimaryBankAccount(bank.id);
      onSnapshotUpdate(
        res.snapshot,
        `${bank.bankName} (${bank.maskedAccountNumber}) set as primary`,
      );
    } catch (err) {
      onSnapshotUpdate(
        snapshot,
        err instanceof Error ? err.message : 'Unable to update primary bank account.',
      );
    } finally {
      setBankActionId(null);
    }
  };

  const handleUnlinkBank = async (bank: LinkedBankAccount) => {
    if (!snapshot) return;
    setBankActionId(bank.id);
    try {
      const res = await api.unlinkBankAccount(bank.id);
      setConfirmUnlinkId(null);
      onSnapshotUpdate(
        res.snapshot,
        `Unlinked ${bank.bankName} (${bank.maskedAccountNumber})`,
      );
    } catch (err) {
      onSnapshotUpdate(
        snapshot,
        err instanceof Error ? err.message : 'Unable to unlink bank account.',
      );
    } finally {
      setBankActionId(null);
    }
  };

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

  const handleCreateGatewayKey = (e: React.FormEvent) => {
    e.preventDefault();
    if (!snapshot) return;
    setGatewayError(null);
    const allowedOrigins = keyOrigins
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const nextLabel = keyLabel.trim() || `${snapshot.user.name} Website`;
    const nextWebhook = keyWebhook.trim() || undefined;

    setScaContext({
      mode: 'action-sca',
      identifier: snapshot.user.handle,
      displayName: snapshot.user.name,
      biometricsEnrolled: snapshot.user.biometricsEnabled,
      action: 'key_manage',
      target: 'create',
      amount: 0,
      title: 'Create Gateway API Key',
      subtitle: `Authorize new credentials for ${nextLabel}`,
      onAuthorized: async (scaToken) => {
        setCreatingKey(true);
        try {
          const res = await api.createGatewayKey({
            label: nextLabel,
            allowedOrigins: allowedOrigins.length > 0 ? allowedOrigins : ['*'],
            webhookUrl: nextWebhook,
            scaToken,
          });
          setFreshSecrets({
            title: `New credentials for ${res.key.label}`,
            publicKey: res.key.publicKey,
            secretKey: res.secretKey,
            webhookSecret: res.webhookSecret,
          });
          setKeyLabel('');
          setKeyWebhook('');
          await loadGatewayOverview();
          onSnapshotUpdate(snapshot, `Created gateway key ${res.key.publicKey}`);
        } catch (err) {
          setGatewayError(err instanceof Error ? err.message : 'Unable to create gateway API key.');
        } finally {
          setCreatingKey(false);
        }
      },
    });
  };

  const handleRotateGatewayKey = (id: string) => {
    if (!snapshot) return;
    setGatewayError(null);
    const targetKey = gatewayKeys.find((k) => k.id === id);
    setScaContext({
      mode: 'action-sca',
      identifier: snapshot.user.handle,
      displayName: snapshot.user.name,
      biometricsEnrolled: snapshot.user.biometricsEnabled,
      action: 'key_manage',
      target: id.toLowerCase(),
      amount: 0,
      title: 'Rotate Secret API Key',
      subtitle: targetKey ? `${targetKey.label} (${targetKey.publicKey})` : id,
      onAuthorized: async (scaToken) => {
        try {
          const res = await api.rotateGatewayKey(id, scaToken);
          setGatewayKeys((prev) => prev.map((k) => (k.id === id ? res.key : k)));
          setFreshSecrets({
            title: `Rotated secret key for ${res.key.label}`,
            publicKey: res.key.publicKey,
            secretKey: res.secretKey,
          });
          onSnapshotUpdate(snapshot, 'API secret key rotated');
        } catch (err) {
          setGatewayError(err instanceof Error ? err.message : 'Unable to rotate API key.');
        }
      },
    });
  };

  const handleRevokeGatewayKey = (id: string) => {
    if (!snapshot) return;
    setGatewayError(null);
    const targetKey = gatewayKeys.find((k) => k.id === id);
    setScaContext({
      mode: 'action-sca',
      identifier: snapshot.user.handle,
      displayName: snapshot.user.name,
      biometricsEnrolled: snapshot.user.biometricsEnabled,
      action: 'key_manage',
      target: id.toLowerCase(),
      amount: 0,
      title: 'Revoke Gateway API Key',
      subtitle: targetKey ? `${targetKey.label} (${targetKey.publicKey})` : id,
      onAuthorized: async (scaToken) => {
        try {
          await api.revokeGatewayKey(id, scaToken);
          setGatewayKeys((prev) => prev.filter((k) => k.id !== id));
          onSnapshotUpdate(snapshot, 'Gateway API key revoked');
        } catch (err) {
          setGatewayError(err instanceof Error ? err.message : 'Unable to revoke API key.');
        }
      },
    });
  };

  const handleCreateWebhook = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!snapshot) return;
    setGatewayError(null);
    setCreatingWebhook(true);
    try {
      const res = await api.createWebhookEndpoint({
        label: whLabel.trim() || 'Platform Webhook',
        url: whUrl.trim(),
        events: whEvents,
      });
      setWebhooks((prev) => [res.webhook, ...prev]);
      setFreshSecrets({
        title: `Signing secret for ${res.webhook.label}`,
        webhookSecret: res.signingSecret,
      });
      setWhLabel('');
      setWhUrl('');
      onSnapshotUpdate(snapshot, 'Webhook endpoint added');
    } catch (err) {
      setGatewayError(err instanceof Error ? err.message : 'Unable to add webhook endpoint.');
    } finally {
      setCreatingWebhook(false);
    }
  };

  const handleToggleWebhook = async (endpoint: WebhookEndpoint) => {
    if (!snapshot) return;
    setBusyWebhookId(endpoint.id);
    setGatewayError(null);
    try {
      const res = await api.updateWebhookEndpoint(endpoint.id, { active: !endpoint.active });
      setWebhooks((prev) => prev.map((w) => (w.id === endpoint.id ? res.webhook : w)));
      onSnapshotUpdate(snapshot, res.webhook.active ? 'Webhook enabled' : 'Webhook paused');
    } catch (err) {
      setGatewayError(err instanceof Error ? err.message : 'Unable to update webhook.');
    } finally {
      setBusyWebhookId(null);
    }
  };

  const handleRotateWebhookSecret = async (endpoint: WebhookEndpoint) => {
    if (!snapshot) return;
    setBusyWebhookId(endpoint.id);
    setGatewayError(null);
    try {
      const res = await api.updateWebhookEndpoint(endpoint.id, { rotateSecret: true });
      setWebhooks((prev) => prev.map((w) => (w.id === endpoint.id ? res.webhook : w)));
      if (res.signingSecret) {
        setFreshSecrets({
          title: `Rotated webhook signing secret for ${res.webhook.label}`,
          webhookSecret: res.signingSecret,
        });
      }
      onSnapshotUpdate(snapshot, 'Webhook signing secret rotated');
    } catch (err) {
      setGatewayError(err instanceof Error ? err.message : 'Unable to rotate webhook secret.');
    } finally {
      setBusyWebhookId(null);
    }
  };

  const handleTestWebhook = async (endpoint: WebhookEndpoint) => {
    if (!snapshot) return;
    setBusyWebhookId(endpoint.id);
    setGatewayError(null);
    try {
      const res = await api.testWebhookEndpoint(endpoint.id);
      await loadGatewayOverview();
      onSnapshotUpdate(
        snapshot,
        res.delivery.status === 'delivered'
          ? `Test webhook delivered (${res.delivery.httpStatus})`
          : `Test webhook failed: ${res.delivery.errorMessage || 'Check endpoint'}`,
      );
    } catch (err) {
      setGatewayError(err instanceof Error ? err.message : 'Unable to send test webhook.');
    } finally {
      setBusyWebhookId(null);
    }
  };

  const handleDeleteWebhook = async (id: string) => {
    if (!snapshot) return;
    setBusyWebhookId(id);
    setGatewayError(null);
    try {
      await api.deleteWebhookEndpoint(id);
      setWebhooks((prev) => prev.filter((w) => w.id !== id));
      onSnapshotUpdate(snapshot, 'Webhook endpoint deleted');
    } catch (err) {
      setGatewayError(err instanceof Error ? err.message : 'Unable to delete webhook.');
    } finally {
      setBusyWebhookId(null);
    }
  };

  const handleRedeliverWebhook = async (deliveryId: string) => {
    if (!snapshot) return;
    setBusyDeliveryId(deliveryId);
    setGatewayError(null);
    try {
      const res = await api.redeliverWebhook(deliveryId);
      setDeliveries((prev) => prev.map((d) => (d.id === deliveryId ? res.delivery : d)));
      onSnapshotUpdate(
        snapshot,
        res.delivery.status === 'delivered'
          ? `Redelivered (${res.delivery.httpStatus})`
          : `Delivery attempt recorded (${res.delivery.errorMessage || res.delivery.status})`,
      );
    } catch (err) {
      setGatewayError(err instanceof Error ? err.message : 'Redelivery failed.');
    } finally {
      setBusyDeliveryId(null);
    }
  };

  const handleRefundSession = async (sessionId: string) => {
    if (!snapshot) return;
    setBusySessionId(sessionId);
    setGatewayError(null);
    try {
      const res = await api.refundGatewaySession(sessionId, { reason: 'Merchant dashboard refund' });
      await loadGatewayOverview();
      onSnapshotUpdate(res.snapshot, `Refunded ${formatSLE(res.refundAmount)} and dispatched webhook`);
    } catch (err) {
      setGatewayError(err instanceof Error ? err.message : 'Refund failed.');
    } finally {
      setBusySessionId(null);
    }
  };

  const toggleWebhookEvent = (ev: WebhookEventType) => {
    setWhEvents((prev) => {
      if (prev.includes(ev)) {
        return prev.length > 1 ? prev.filter((item) => item !== ev) : prev;
      }
      return [...prev, ev];
    });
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
          void loadGatewayOverview();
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
            Services
          </h1>
          <p className="text-sm text-ink-muted mt-1">
            Bills, payment links, protected payments and your account limits.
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
              onClick={() => {
                setWalletInitialChannel(undefined);
                setWalletModal('payment-link');
              }}
              className="h-10 px-4 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs sm:text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Request Money
            </button>
          )}
        </div>
      </div>

      {/* Services: one icon tile each, with a short label under it. */}
      <nav aria-label="Services" className="grid grid-cols-3 sm:grid-cols-6 gap-2.5 sm:gap-3">
        {(
          [
            { id: 'bills', icon: 'receipt_long', label: 'Bills', soon: false, count: 0 },
            { id: 'fundraisers', icon: 'volunteer_activism', label: 'Fundraisers', soon: !FEATURES.fundraisers, count: 0 },
            { id: 'banking', icon: 'account_balance', label: 'Bank & ID', soon: false, count: 0 },
            { id: 'links', icon: 'link', label: 'Pay links', soon: false, count: snapshot?.paymentRequests.length ?? 0 },
            { id: 'escrow', icon: 'handshake', label: 'Escrow', soon: false, count: snapshot?.orders.length ?? 0 },
            { id: 'gateway', icon: 'code', label: 'API', soon: false, count: gatewayKeys.length + webhooks.length },
          ] as { id: ServiceTab; icon: string; label: string; soon: boolean; count: number }[]
        ).map((item) => {
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              aria-current={active ? 'page' : undefined}
              className={`relative flex flex-col items-center justify-center gap-1.5 min-h-[88px] px-1 py-3 rounded-2xl transition-colors cursor-pointer ${
                active
                  ? 'bg-primary-soft ring-2 ring-primary'
                  : 'bg-surface-muted hover:bg-primary-soft'
              }`}
            >
              <span
                className={`w-11 h-11 rounded-full flex items-center justify-center ${
                  item.soon
                    ? 'bg-surface-card text-ink-subtle'
                    : active
                      ? 'bg-primary text-on-primary'
                      : 'bg-surface-card text-primary'
                }`}
              >
                <span className="material-symbols-outlined text-[22px]" aria-hidden="true">
                  {item.icon}
                </span>
              </span>
              <span className={`text-sm font-semibold leading-tight text-center ${item.soon ? 'text-ink-subtle' : 'text-ink'}`}>
                {item.label}
              </span>
              {item.soon && <span className="text-[11px] font-semibold text-ink-subtle leading-none">Soon</span>}
              {item.count > 0 && (
                <span className="absolute top-2 right-2 min-w-[20px] h-5 px-1.5 rounded-full bg-coral text-on-coral text-[11px] font-bold flex items-center justify-center tabular-nums">
                  {item.count}
                </span>
              )}
            </button>
          );
        })}
      </nav>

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

      {/* TAB 2: Bills, Mobile Top-Up & Saved Meters */}
      {tab === 'bills' && (
        <div className="space-y-5">
          {!snapshot ? (
            <div className="bg-surface-card border border-border rounded-3xl p-8 text-center space-y-3">
              <h2 className="font-display text-lg font-bold text-ink">
                Sign in to pay bills
              </h2>
              <p className="text-sm text-ink-muted max-w-md mx-auto">
                Pay EDSA, NRA and GUMA from your wallet.
              </p>
              <button
                type="button"
                onClick={() => setShowAuthModal(true)}
                className="h-11 px-5 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold cursor-pointer"
              >
                Sign In / Create Account
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
              {/* Mobile Airtime & Data Top-Up Card */}
              {!FEATURES.airtimeTopUp ? (
                <ComingSoon title="Airtime and data" icon="smartphone" className="lg:col-span-6 order-last">
                  Top up Orange, Africell and QCell numbers straight from your wallet.
                </ComingSoon>
              ) : (
              <section className="lg:col-span-6 bg-surface-card border border-border rounded-3xl p-5 sm:p-6 space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h2 className="font-display text-base font-bold text-ink">
                      Mobile Airtime &amp; Data Top-Up
                    </h2>
                    <p className="text-xs text-ink-muted mt-0.5">
                      Instant recharge for Orange, Airtel, Tigo, Africell &amp; QCell
                    </p>
                  </div>
                  <div className="inline-flex p-1 bg-surface-muted rounded-xl shrink-0">
                    <button
                      type="button"
                      onClick={() => setTopupType('airtime')}
                      className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer ${
                        topupType === 'airtime' ? 'bg-surface-card text-ink shadow-xs' : 'text-ink-muted'
                      }`}
                    >
                      Airtime
                    </button>
                    <button
                      type="button"
                      onClick={() => setTopupType('data')}
                      className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer ${
                        topupType === 'data' ? 'bg-surface-card text-ink shadow-xs' : 'text-ink-muted'
                      }`}
                    >
                      Data
                    </button>
                  </div>
                </div>

                {topupError && (
                  <div className="p-3 rounded-xl bg-danger-soft text-danger text-xs font-medium">
                    {topupError}
                  </div>
                )}

                <form onSubmit={handleBuyTopUp} className="space-y-4">
                  <div>
                    <span className="block text-xs font-semibold text-ink mb-2">
                      Select Carrier
                    </span>
                    <div className="grid grid-cols-3 sm:grid-cols-5 gap-2">
                      {TOPUP_CARRIERS.map((c) => {
                        const selected = topupCarrier === c.id;
                        return (
                          <button
                            key={c.id}
                            type="button"
                            onClick={() => setTopupCarrier(c.id)}
                            className={`min-h-[44px] px-2.5 py-2 rounded-xl border text-center transition-colors cursor-pointer ${
                              selected
                                ? 'border-primary bg-primary-soft text-primary font-semibold'
                                : 'border-border bg-surface text-ink hover:bg-surface-muted font-medium'
                            }`}
                          >
                            <div className="text-xs whitespace-nowrap">{c.label}</div>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div>
                    <label htmlFor="topup-phone" className="block text-xs font-semibold text-ink mb-1.5">
                      Mobile Number
                    </label>
                    <input
                      id="topup-phone"
                      type="tel"
                      required
                      value={topupPhone}
                      onChange={(e) => setTopupPhone(e.target.value)}
                      placeholder="+232 76 000 000"
                      className="w-full h-11 px-3 rounded-xl border border-border bg-surface font-mono text-sm text-ink focus:outline-none focus:border-primary"
                    />
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label htmlFor="topup-amt" className="text-xs font-semibold text-ink">
                        Amount (SLE)
                      </label>
                      <span className="text-xs font-mono text-ink-subtle tabular-nums">
                        Balance: {formatSLE(snapshot.user.balance)}
                      </span>
                    </div>
                    <div className="grid grid-cols-4 gap-2 mb-2">
                      {[20, 50, 100, 250].map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          onClick={() => setTopupAmount(String(preset))}
                          className={`min-h-[38px] rounded-xl border font-mono text-xs font-semibold tabular-nums cursor-pointer transition-colors ${
                            Number(topupAmount) === preset
                              ? 'border-primary bg-primary-soft text-primary'
                              : 'border-border bg-surface text-ink hover:bg-surface-muted'
                          }`}
                        >
                          {preset}
                        </button>
                      ))}
                    </div>
                    <input
                      id="topup-amt"
                      type="number"
                      step="0.01"
                      min="1"
                      required
                      value={topupAmount}
                      onChange={(e) => setTopupAmount(e.target.value)}
                      className="w-full h-11 px-3 rounded-xl border border-border bg-surface font-mono text-base font-semibold text-ink tabular-nums focus:outline-none focus:border-primary"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={buyingTopup}
                    className="w-full h-11 rounded-2xl bg-primary hover:bg-primary-hover disabled:opacity-60 text-on-primary text-sm font-semibold cursor-pointer"
                  >
                    {buyingTopup
                      ? 'Recharging...'
                      : `Buy ${topupCarrier} ${topupType === 'data' ? 'Data' : 'Airtime'}`}
                  </button>
                </form>
              </section>
              )}

              {/* Utilities & Saved Meters Card */}
              <section className="lg:col-span-6 bg-surface-card border border-border rounded-3xl p-5 sm:p-6 space-y-4">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <h2 className="font-display text-base font-bold text-ink">
                      Utilities &amp; Saved Bills
                    </h2>
                    <p className="text-xs text-ink-muted mt-0.5">
                      EDSA power meters, NRA tax IDs, and GUMA water accounts
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowAddMeter(!showAddMeter)}
                    className="min-h-[36px] px-2.5 rounded-lg text-xs font-semibold text-primary hover:bg-primary-soft/60 cursor-pointer whitespace-nowrap"
                  >
                    {showAddMeter ? 'Cancel' : '+ Add Biller'}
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
                    No saved meters or tax IDs yet. Click &ldquo;+ Add Biller&rdquo; to save one for quick repeat payments.
                  </div>
                ) : (
                  <div className="divide-y divide-border">
                    {snapshot.meters.map((m) => (
                      <div key={m.id} className="py-3 flex items-center justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0">
                          <span className="w-9 h-9 rounded-full bg-primary-soft text-primary flex items-center justify-center shrink-0">
                            <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                              {m.provider === 'GUMA' ? 'water_drop' : m.provider === 'NRA' ? 'account_balance' : m.provider === 'Airtime' ? 'smartphone' : 'bolt'}
                            </span>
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
                          className="h-10 px-4 rounded-xl bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold cursor-pointer whitespace-nowrap"
                        >
                          Pay
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          )}
        </div>
      )}

      {/* TAB: GoFundMe-Style Community Fundraisers */}
      {tab === 'fundraisers' && !FEATURES.fundraisers && (
        <ComingSoon title="Fundraisers" icon="volunteer_activism">
          Raise money for medical care, school fees or a community project, and receive it in your wallet.
        </ComingSoon>
      )}

      {tab === 'fundraisers' && FEATURES.fundraisers && (
        <div className="space-y-5">
          {fundraiserError && (
            <div className="p-3.5 rounded-2xl bg-danger-soft border border-danger/25 text-danger text-xs font-medium">
              {fundraiserError}
            </div>
          )}

          {/* Hero Banner */}
          <section className="rounded-3xl bg-hero text-on-hero p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1.5 max-w-xl">
              <div className="text-sm font-semibold text-white/85">
                Crowdfunding · Direct to Organizer Wallets
              </div>
              <h2 className="font-display text-xl sm:text-2xl font-bold tracking-tight">
                Community Fundraisers
              </h2>
              <p className="text-xs sm:text-sm text-white/80">
                Start a campaign for medical care, tuition, emergencies, or community projects and receive contributions straight into your Anbarr Pay wallet.
              </p>
            </div>

            <button
              type="button"
              onClick={() => {
                if (!snapshot) {
                  setShowAuthModal(true);
                } else {
                  setShowCreateFundraiser((prev) => !prev);
                }
              }}
              className="min-h-[44px] px-5 rounded-full bg-coral text-on-coral hover:brightness-105 text-sm font-bold cursor-pointer whitespace-nowrap shrink-0"
            >
              {showCreateFundraiser ? 'Hide Campaign Form' : 'Start a Fundraiser'}
            </button>
          </section>

          {/* Create Fundraiser Form */}
          {showCreateFundraiser && snapshot && (
            <section className="bg-surface-card border border-border rounded-3xl p-5 sm:p-6 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="font-display text-base font-bold text-ink">
                    Launch a Fundraiser
                  </h3>
                  <p className="text-xs text-ink-muted mt-0.5">
                    Every contribution updates your progress bar in real time and settles directly into your wallet.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowCreateFundraiser(false)}
                  className="text-xs font-semibold text-ink-muted hover:text-ink cursor-pointer"
                >
                  Cancel
                </button>
              </div>

              <form onSubmit={handleCreateFundraiser} className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div className="sm:col-span-2">
                  <label htmlFor="fnd-title" className="block text-xs font-semibold text-ink mb-1">
                    Campaign Title
                  </label>
                  <input
                    id="fnd-title"
                    type="text"
                    required
                    value={fndTitle}
                    onChange={(e) => setFndTitle(e.target.value)}
                    placeholder="e.g. Support Musu's Medical Recovery & Clinic Bills"
                    className="w-full h-11 px-3 rounded-xl border border-border bg-surface text-sm text-ink focus:outline-none focus:border-primary"
                  />
                </div>

                <div>
                  <label htmlFor="fnd-beneficiary" className="block text-xs font-semibold text-ink mb-1">
                    Beneficiary Name
                  </label>
                  <input
                    id="fnd-beneficiary"
                    type="text"
                    required
                    value={fndBeneficiary}
                    onChange={(e) => setFndBeneficiary(e.target.value)}
                    placeholder="Who will benefit from these funds?"
                    className="w-full h-11 px-3 rounded-xl border border-border bg-surface text-sm text-ink focus:outline-none focus:border-primary"
                  />
                </div>

                <div>
                  <label htmlFor="fnd-location" className="block text-xs font-semibold text-ink mb-1">
                    City or Community
                  </label>
                  <input
                    id="fnd-location"
                    type="text"
                    required
                    value={fndLocation}
                    onChange={(e) => setFndLocation(e.target.value)}
                    placeholder="e.g. Bo, Kenema, or Freetown"
                    className="w-full h-11 px-3 rounded-xl border border-border bg-surface text-sm text-ink focus:outline-none focus:border-primary"
                  />
                </div>

                <div>
                  <label htmlFor="fnd-category" className="block text-xs font-semibold text-ink mb-1">
                    Category
                  </label>
                  <select
                    id="fnd-category"
                    value={fndCategory}
                    onChange={(e) => setFndCategory(e.target.value as FundraiserCategory)}
                    className="w-full h-11 px-3 rounded-xl border border-border bg-surface text-sm text-ink focus:outline-none focus:border-primary"
                  >
                    {FUNDRAISER_CATEGORIES.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="fnd-goal" className="block text-xs font-semibold text-ink mb-1">
                    Fundraising Goal (SLE)
                  </label>
                  <input
                    id="fnd-goal"
                    type="number"
                    step="0.01"
                    min="10"
                    required
                    value={fndGoal}
                    onChange={(e) => setFndGoal(e.target.value)}
                    className="w-full h-11 px-3 rounded-xl border border-border bg-surface font-mono text-sm font-semibold text-ink tabular-nums focus:outline-none focus:border-primary"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label htmlFor="fnd-deadline" className="block text-xs font-semibold text-ink mb-1">
                    Target End Date (Optional)
                  </label>
                  <input
                    id="fnd-deadline"
                    type="date"
                    value={fndDeadline}
                    onChange={(e) => setFndDeadline(e.target.value)}
                    className="w-full sm:w-64 h-11 px-3 rounded-xl border border-border bg-surface text-sm text-ink focus:outline-none focus:border-primary"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label htmlFor="fnd-story" className="block text-xs font-semibold text-ink mb-1">
                    Campaign Story
                  </label>
                  <textarea
                    id="fnd-story"
                    rows={3}
                    required
                    value={fndStory}
                    onChange={(e) => setFndStory(e.target.value)}
                    placeholder="Explain what happened, who you are raising money for, and how contributions will be spent."
                    className="w-full p-3 rounded-xl border border-border bg-surface text-sm text-ink focus:outline-none focus:border-primary"
                  />
                </div>

                <div className="sm:col-span-2 flex justify-end">
                  <button
                    type="submit"
                    disabled={creatingFundraiser}
                    className="min-h-[44px] px-6 rounded-2xl bg-primary hover:bg-primary-hover disabled:opacity-60 text-on-primary text-sm font-semibold cursor-pointer"
                  >
                    {creatingFundraiser ? 'Launching...' : 'Launch Fundraiser'}
                  </button>
                </div>
              </form>
            </section>
          )}

          {/* Organizer's Own Campaigns */}
          {snapshot && myFundraisers.length > 0 && (
            <section className="bg-surface-card border border-border rounded-3xl p-5 sm:p-6 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <h3 className="font-display text-base font-bold text-ink">
                    Your Fundraisers
                  </h3>
                  <p className="text-xs text-ink-muted">
                    Contributions land directly in your Anbarr Pay balance so you can spend or withdraw anytime.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setWalletInitialChannel('orange');
                    setWalletModal('withdraw');
                  }}
                  className="min-h-[40px] px-4 rounded-xl border border-border hover:bg-surface-muted text-xs font-semibold text-ink cursor-pointer self-start sm:self-auto whitespace-nowrap"
                >
                  Withdraw Funds
                </button>
              </div>

              <div className="divide-y divide-border">
                {myFundraisers.map((camp) => {
                  const pct = camp.goalAmount > 0
                    ? Math.min(100, Math.round((camp.raisedAmount / camp.goalAmount) * 100))
                    : 0;
                  const busy = busyFundraiserId === camp.id;
                  return (
                    <div
                      key={camp.id}
                      className="py-4 first:pt-1 last:pb-1 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
                    >
                      <div className="space-y-1.5 min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          <span className="text-sm font-bold text-ink">{camp.title}</span>
                          <span
                            className={`text-xs font-semibold ${
                              camp.status === 'active'
                                ? 'text-success'
                                : camp.status === 'completed'
                                  ? 'text-primary'
                                  : 'text-warning'
                            }`}
                          >
                            ·{' '}
                            {camp.status === 'active'
                              ? 'Active'
                              : camp.status === 'completed'
                                ? 'Completed'
                                : 'Paused'}
                          </span>
                        </div>
                        <div className="text-xs text-ink-muted font-mono tabular-nums">
                          {formatSLE(camp.raisedAmount)} raised of {formatSLE(camp.goalAmount)} ({pct}%)
                          {' · '}
                          {camp.contributorCount} {camp.contributorCount === 1 ? 'supporter' : 'supporters'}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => void openFundraiserDetail(camp)}
                          className="min-h-[40px] px-3.5 rounded-xl border border-border hover:bg-surface-muted text-xs font-semibold text-ink cursor-pointer whitespace-nowrap"
                        >
                          View Story
                        </button>
                        {camp.status !== 'paused' && camp.status !== 'completed' && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleUpdateFundraiserStatus(camp, 'paused')}
                            className="min-h-[40px] px-3.5 rounded-xl border border-border hover:bg-surface-muted disabled:opacity-50 text-xs font-semibold text-ink cursor-pointer whitespace-nowrap"
                          >
                            {busy ? 'Saving...' : 'Pause'}
                          </button>
                        )}
                        {camp.status === 'paused' && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleUpdateFundraiserStatus(camp, 'active')}
                            className="min-h-[40px] px-3.5 rounded-xl bg-primary hover:bg-primary-hover disabled:opacity-50 text-on-primary text-xs font-semibold cursor-pointer whitespace-nowrap"
                          >
                            {busy ? 'Saving...' : 'Resume'}
                          </button>
                        )}
                        {camp.status !== 'completed' && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleUpdateFundraiserStatus(camp, 'completed')}
                            className="min-h-[40px] px-3.5 rounded-xl border border-border hover:bg-surface-muted disabled:opacity-50 text-xs font-semibold text-ink cursor-pointer whitespace-nowrap"
                          >
                            Mark Complete
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* Discover Community Fundraisers */}
          <section className="space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="font-display text-base font-bold text-ink">
                  Discover Fundraisers
                </h3>
                <p className="text-xs text-ink-muted">
                  Back medical, education, emergency, and local community goals across Sierra Leone
                </p>
              </div>

              <div className="flex items-center gap-1 p-1 bg-surface-muted rounded-xl overflow-x-auto max-w-full">
                {(['All', ...FUNDRAISER_CATEGORIES] as const).map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setFundraiserCategoryFilter(cat)}
                    className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                      fundraiserCategoryFilter === cat
                        ? 'bg-surface-card text-ink shadow-xs'
                        : 'text-ink-muted hover:text-ink'
                    }`}
                  >
                    {cat}
                  </button>
                ))}
              </div>
            </div>

            {(() => {
              const visible = fundraisers.filter(
                (c) =>
                  c.status !== 'paused' &&
                  (fundraiserCategoryFilter === 'All' || c.category === fundraiserCategoryFilter),
              );
              if (loadingFundraisers && fundraisers.length === 0) {
                return (
                  <div className="bg-surface-card border border-border rounded-3xl p-8 text-center text-xs text-ink-muted">
                    Loading community fundraisers...
                  </div>
                );
              }
              if (visible.length === 0) {
                return (
                  <div className="bg-surface-card border border-border rounded-3xl p-8 text-center text-xs text-ink-muted">
                    No active fundraisers match this category yet.
                  </div>
                );
              }
              return (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                  {visible.map((camp) => {
                    const isOwn = snapshot?.user.id === camp.creatorId;
                    const pct = camp.goalAmount > 0
                      ? Math.min(100, Math.round((camp.raisedAmount / camp.goalAmount) * 100))
                      : 0;
                    return (
                      <article
                        key={camp.id}
                        className="bg-surface-card border border-border rounded-3xl p-5 flex flex-col justify-between gap-4"
                      >
                        <div className="space-y-3">
                          <div className="flex items-center justify-between gap-2 text-xs text-ink-muted">
                            <span className="font-semibold text-primary">
                              {camp.category} · {camp.location}
                            </span>
                            {camp.status === 'completed' && (
                              <span className="font-semibold text-success">Completed</span>
                            )}
                          </div>

                          <div>
                            <h4 className="font-display text-base font-bold text-ink leading-snug">
                              {camp.title}
                            </h4>
                            <div className="text-xs text-ink-muted mt-1">
                              By {camp.creatorName} · For {camp.beneficiaryName}
                            </div>
                          </div>

                          <p className="text-xs text-ink-muted leading-relaxed line-clamp-3">
                            {camp.story}
                          </p>
                        </div>

                        <div className="space-y-3 pt-3 border-t border-border">
                          <div className="space-y-1.5">
                            <div className="w-full h-2 rounded-full bg-surface-muted overflow-hidden">
                              <div
                                className="h-full rounded-full bg-primary transition-all"
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                            <div className="flex items-baseline justify-between gap-2 text-xs">
                              <div className="font-mono tabular-nums">
                                <strong className="text-ink font-bold">
                                  {formatSLE(camp.raisedAmount)}
                                </strong>{' '}
                                <span className="text-ink-muted">
                                  of {formatSLE(camp.goalAmount)}
                                </span>
                              </div>
                              <span className="text-ink-subtle font-mono tabular-nums">
                                {camp.contributorCount}{' '}
                                {camp.contributorCount === 1 ? 'supporter' : 'supporters'}
                              </span>
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={() => void openFundraiserDetail(camp)}
                            className={`w-full min-h-[44px] rounded-2xl text-xs sm:text-sm font-semibold cursor-pointer ${
                              isOwn || camp.status !== 'active'
                                ? 'border border-border hover:bg-surface-muted text-ink'
                                : 'bg-primary hover:bg-primary-hover text-on-primary'
                            }`}
                          >
                            {isOwn
                              ? 'View Campaign Details'
                              : camp.status === 'completed'
                                ? 'View Completed Campaign'
                                : 'Contribute Now'}
                          </button>
                        </div>
                      </article>
                    );
                  })}
                </div>
              );
            })()}
          </section>
        </div>
      )}

      {/* TAB: Banking & Identity Verification (Moved from Home Page) */}
      {tab === 'banking' && (
        <div>
          {!snapshot ? (
            <div className="bg-surface-card border border-border rounded-3xl p-8 text-center space-y-3">
              <h2 className="font-display text-lg font-bold text-ink">
                Sign in to manage banking &amp; identity
              </h2>
              <p className="text-sm text-ink-muted max-w-md mx-auto">
                Verify your ID to raise your limits.
              </p>
              <button
                type="button"
                onClick={() => setShowAuthModal(true)}
                className="h-11 px-5 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold cursor-pointer"
              >
                Sign In / Create Account
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
              {/* Linked Bank Accounts Card */}
              {!FEATURES.linkedBanks ? (
                <ComingSoon title="Linked bank accounts" icon="account_balance" className="lg:col-span-7 order-last">
                  Connect your bank to add money to your wallet and cash out.
                </ComingSoon>
              ) : (
              <section className="lg:col-span-7 bg-surface-card border border-border rounded-3xl p-5 sm:p-6 space-y-4">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <h2 className="font-display text-base font-bold text-ink">
                      Linked Bank Accounts ({snapshot.linkedBankAccounts.length})
                    </h2>
                    <p className="text-xs text-ink-muted mt-0.5">
                      Connect SLE bank accounts for deposits &amp; payouts
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setPendingVerifyBank(null);
                      setShowLinkBankModal(true);
                    }}
                    className="min-h-[40px] px-3.5 rounded-xl border border-border hover:bg-surface-muted text-xs font-semibold text-primary inline-flex items-center gap-1 cursor-pointer shrink-0 whitespace-nowrap"
                  >
                    <span className="material-symbols-outlined text-[16px]">add</span>
                    <span>Link Bank</span>
                  </button>
                </div>

                {snapshot.linkedBankAccounts.length === 0 ? (
                  <div className="rounded-2xl border border-dashed border-border p-6 text-center space-y-3">
                    <p className="text-xs text-ink-muted max-w-sm mx-auto">
                      Link Rokel Commercial Bank, SLCB, Ecobank, UBA, GTBank, or any local bank account.
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        setPendingVerifyBank(null);
                        setShowLinkBankModal(true);
                      }}
                      className="min-h-[44px] px-5 rounded-xl bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold cursor-pointer"
                    >
                      Link Your First Bank Account
                    </button>
                  </div>
                ) : (
                  <div className="divide-y divide-border">
                    {snapshot.linkedBankAccounts.map((bank) => {
                      const busy = bankActionId === bank.id;
                      const confirming = confirmUnlinkId === bank.id;
                      return (
                        <div key={bank.id} className="py-3.5 first:pt-1 last:pb-1 space-y-2.5">
                          <div className="flex items-start justify-between gap-3">
                            <div className="flex items-start gap-3 min-w-0">
                              <span className="w-10 h-10 rounded-xl bg-surface-muted text-primary flex items-center justify-center shrink-0 mt-0.5">
                                <span className="material-symbols-outlined text-[19px]">
                                  account_balance
                                </span>
                              </span>
                              <div className="min-w-0">
                                <div className="text-sm font-semibold text-ink truncate">
                                  {bank.bankName}
                                </div>
                                <div className="text-xs font-mono text-ink-muted tabular-nums">
                                  {bank.maskedAccountNumber} · {bank.accountType}
                                  {bank.isPrimary ? ' · Primary' : ''}
                                </div>
                                <div className="text-[11px] mt-0.5">
                                  <span
                                    className={
                                      bank.status === 'verified'
                                        ? 'text-success font-semibold'
                                        : 'text-warning font-semibold'
                                    }
                                  >
                                    {bank.status === 'verified' ? 'Verified' : 'Pending Verification'}
                                  </span>
                                  <span className="text-ink-subtle"> · {bank.accountHolderName}</span>
                                </div>
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center flex-wrap gap-2 pl-13">
                            {bank.status !== 'verified' && (
                              <button
                                type="button"
                                onClick={() => {
                                  setPendingVerifyBank(bank);
                                  setShowLinkBankModal(true);
                                }}
                                className="h-9 px-3 rounded-lg bg-warning-soft text-warning text-xs font-semibold cursor-pointer"
                              >
                                Enter Code
                              </button>
                            )}
                            {!bank.isPrimary && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleSetPrimaryBank(bank)}
                                className="h-9 px-3 rounded-lg border border-border hover:bg-surface-muted text-xs font-medium text-ink cursor-pointer disabled:opacity-50"
                              >
                                Make Primary
                              </button>
                            )}
                            {confirming ? (
                              <>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => handleUnlinkBank(bank)}
                                  className="h-9 px-3 rounded-lg bg-danger text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                                >
                                  {busy ? 'Removing...' : 'Confirm Unlink'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmUnlinkId(null)}
                                  className="h-9 px-3 rounded-lg border border-border text-xs font-medium text-ink-muted cursor-pointer"
                                >
                                  Cancel
                                </button>
                              </>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmUnlinkId(bank.id)}
                                className="h-9 px-3 rounded-lg text-xs font-medium text-danger hover:bg-danger-soft cursor-pointer"
                              >
                                Unlink
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {snapshot.linkedBankAccounts.some((b) => b.status === 'verified') && (
                  <div className="grid grid-cols-2 gap-2.5 pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        setWalletInitialChannel('bank');
                        setWalletModal('deposit');
                      }}
                      className="min-h-[44px] rounded-xl border border-border hover:bg-surface-muted text-xs font-semibold text-ink cursor-pointer"
                    >
                      Deposit from Bank
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setWalletInitialChannel('bank');
                        setWalletModal('withdraw');
                      }}
                      className="min-h-[44px] rounded-xl bg-primary-soft hover:bg-primary/15 text-xs font-semibold text-primary cursor-pointer"
                    >
                      Withdraw to Bank
                    </button>
                  </div>
                )}
              </section>
              )}

              {/* Identity & Tier Limits Card */}
              <section className="lg:col-span-5 bg-surface-card border border-border rounded-3xl p-5 sm:p-6 space-y-4">
                {(() => {
                  const isVerified = snapshot.user.kycTier === 'verified';
                  const dailyPct =
                    snapshot.user.limits.dailyOutflowMax > 0
                      ? Math.min(
                          100,
                          Math.round(
                            (snapshot.user.limits.dailyOutflowUsed /
                              snapshot.user.limits.dailyOutflowMax) *
                              100,
                          ),
                        )
                      : 0;
                  return (
                    <>
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span
                            className={`w-10 h-10 rounded-2xl flex items-center justify-center shrink-0 ${
                              isVerified ? 'bg-success-soft text-success' : 'bg-warning-soft text-warning'
                            }`}
                          >
                            <span className="material-symbols-outlined text-[20px]">
                              {isVerified ? 'verified_user' : 'badge'}
                            </span>
                          </span>
                          <div className="min-w-0">
                            <h2 className="font-display text-base font-bold text-ink">
                              Identity &amp; Limits
                            </h2>
                            <p className="text-xs text-ink-muted mt-0.5 truncate">
                              {isVerified
                                ? `Verified Tier · ${
                                    snapshot.kycSubmission?.idNumberMasked ||
                                    snapshot.user.idReference ||
                                    'ID on file'
                                  }`
                                : snapshot.kycSubmission?.status === 'pending'
                                ? 'Standard Tier · ID being checked'
                                : 'Standard Tier · Verify ID to raise caps'}
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => setShowKycModal(true)}
                          className={`min-h-[40px] px-3.5 rounded-xl text-xs font-semibold cursor-pointer shrink-0 whitespace-nowrap ${
                            isVerified
                              ? 'border border-border hover:bg-surface-muted text-ink'
                              : 'bg-primary hover:bg-primary-hover text-on-primary'
                          }`}
                        >
                          {isVerified || snapshot.kycSubmission?.status === 'pending' ? 'View ID' : 'Verify Now'}
                        </button>
                      </div>

                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-xs">
                          <span className="text-ink-muted">Daily Outflow Used</span>
                          <span className="font-mono font-semibold text-ink tabular-nums">
                            {formatSLE(snapshot.user.limits.dailyOutflowUsed)} /{' '}
                            {formatSLE(snapshot.user.limits.dailyOutflowMax)}
                          </span>
                        </div>
                        <div className="h-2 w-full rounded-full bg-surface-muted overflow-hidden">
                          <div
                            className={`h-full rounded-full transition-all ${
                              dailyPct >= 90 ? 'bg-danger' : 'bg-primary'
                            }`}
                            style={{ width: `${dailyPct}%` }}
                          />
                        </div>
                        <dl className="divide-y divide-border text-xs pt-2">
                          <div className="py-2 flex items-center justify-between">
                            <dt className="text-ink-muted">Per-Transfer Limit</dt>
                            <dd className="font-mono font-semibold text-ink tabular-nums">
                              {formatSLE(snapshot.user.limits.perTransactionMax)}
                            </dd>
                          </div>
                          <div className="py-2 flex items-center justify-between">
                            <dt className="text-ink-muted">Wallet Balance Cap</dt>
                            <dd className="font-mono font-semibold text-ink tabular-nums">
                              {formatSLE(snapshot.user.limits.maxWalletBalance)}
                            </dd>
                          </div>
                          <div className="py-2 flex items-center justify-between">
                            <dt className="text-ink-muted">Max Prepaid Cards</dt>
                            <dd className="font-mono font-semibold text-ink tabular-nums">
                              {snapshot.user.limits.maxVirtualCards} cards
                            </dd>
                          </div>
                        </dl>
                      </div>
                    </>
                  );
                })()}
              </section>
            </div>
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

      {/* TAB 4: Platform API & Webhooks Integration Workbench */}
      {tab === 'gateway' && (
        <div className="space-y-5">
          {!snapshot ? (
            <div className="bg-surface-card border border-border rounded-3xl p-8 text-center space-y-3">
              <h2 className="font-display text-lg font-bold text-ink">
                Sign in to integrate Anbarr Pay with your website or app
              </h2>
              <p className="text-sm text-ink-muted max-w-md mx-auto">
                Generate publishable and secret REST API keys, subscribe HTTPS webhook endpoints, and manage checkout sessions and refunds.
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
              {gatewayError && (
                <div className="p-3.5 rounded-2xl bg-danger-soft border border-danger/25 text-danger text-xs font-medium">
                  {gatewayError}
                </div>
              )}

              {freshSecrets && (
                <div className="p-4 rounded-2xl bg-warning-soft border border-warning/30 space-y-2.5 text-xs">
                  <div className="flex items-center justify-between gap-3">
                    <div className="font-bold text-ink">
                      {freshSecrets.title} — copy now, hidden after leaving
                    </div>
                    <button
                      type="button"
                      onClick={() => setFreshSecrets(null)}
                      className="text-xs font-semibold text-ink-muted hover:text-ink cursor-pointer"
                    >
                      Dismiss
                    </button>
                  </div>
                  <div className="space-y-1.5 font-mono break-all">
                    {freshSecrets.publicKey && (
                      <div>
                        <span className="text-ink-muted">Publishable: </span>
                        <span className="text-ink select-all">{freshSecrets.publicKey}</span>
                      </div>
                    )}
                    {freshSecrets.secretKey && (
                      <div>
                        <span className="text-ink-muted">Secret Key: </span>
                        <span className="text-ink select-all">{freshSecrets.secretKey}</span>
                      </div>
                    )}
                    {freshSecrets.webhookSecret && (
                      <div>
                        <span className="text-ink-muted">Webhook Signing Secret: </span>
                        <span className="text-ink select-all">{freshSecrets.webhookSecret}</span>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Sub-navigation for Integration Workbench */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="inline-flex flex-wrap gap-1 p-1 bg-surface-muted rounded-xl">
                  {(
                    [
                      ['keys', `API Keys & SDK (${gatewayKeys.length})`],
                      ['webhooks', `Webhooks (${webhooks.length})`],
                      ['sessions', `Sessions (${gatewaySessions.length})`],
                      ['deliveries', `Deliveries (${deliveries.length})`],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setGatewaySubTab(id)}
                      className={`px-3.5 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                        gatewaySubTab === id
                          ? 'bg-surface-card text-ink shadow-xs'
                          : 'text-ink-muted hover:text-ink'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  disabled={loadingKeys}
                  onClick={() => void loadGatewayOverview()}
                  className="h-9 px-3.5 rounded-xl border border-border hover:bg-surface-muted text-xs font-semibold text-ink cursor-pointer disabled:opacity-50"
                >
                  {loadingKeys ? 'Refreshing...' : 'Refresh'}
                </button>
              </div>

              {/* SUB-TAB 1: API KEYS & SDK / REST EXAMPLES */}
              {gatewaySubTab === 'keys' && (
                <div className="space-y-5">
                  <div className="bg-surface-card border border-border rounded-3xl p-5 sm:p-6 space-y-4">
                    <div>
                      <h2 className="font-display text-base font-bold text-ink">
                        Create API Key Pair
                      </h2>
                      <p className="text-xs text-ink-muted mt-0.5">
                        Use publishable keys for the embedded checkout modal and secret Bearer keys for server-to-server REST calls.
                      </p>
                    </div>

                    <form onSubmit={handleCreateGatewayKey} className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <input
                        type="text"
                        value={keyLabel}
                        onChange={(e) => setKeyLabel(e.target.value)}
                        placeholder="Platform / App name"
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
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <h2 className="font-display text-base font-bold text-ink">
                        Active Keys &amp; Code Snippets ({gatewayKeys.length})
                      </h2>
                      <div className="inline-flex gap-1 p-1 bg-surface-muted rounded-lg text-[11px] font-semibold">
                        <button
                          type="button"
                          onClick={() => setSnippetMode('embed')}
                          className={`px-2.5 py-1 rounded-md cursor-pointer ${
                            snippetMode === 'embed' ? 'bg-surface-card text-ink' : 'text-ink-muted'
                          }`}
                        >
                          Embed JS
                        </button>
                        <button
                          type="button"
                          onClick={() => setSnippetMode('rest')}
                          className={`px-2.5 py-1 rounded-md cursor-pointer ${
                            snippetMode === 'rest' ? 'bg-surface-card text-ink' : 'text-ink-muted'
                          }`}
                        >
                          REST API v1
                        </button>
                        <button
                          type="button"
                          onClick={() => setSnippetMode('verify')}
                          className={`px-2.5 py-1 rounded-md cursor-pointer ${
                            snippetMode === 'verify' ? 'bg-surface-card text-ink' : 'text-ink-muted'
                          }`}
                        >
                          Verify Webhook
                        </button>
                      </div>
                    </div>

                    {gatewayKeys.length === 0 ? (
                      <p className="text-xs text-ink-muted py-4">
                        Generate your first API key pair above to unlock the embed SDK, server REST API, and live modal preview.
                      </p>
                    ) : (
                      <div className="space-y-4">
                        {gatewayKeys.map((k) => {
                          const origin = window.location.origin;
                          const embedCode = `<script src="${origin}/anbarr-pay-sdk.js"></script>\n<script>\n  AnbarrPay.checkout({\n    publicKey: '${k.publicKey}',\n    amount: ${Number(embedDemoAmount) || 25},\n    title: '${embedDemoTitle.replace(/'/g, '')}',\n    onSuccess: (receipt) => console.log('Paid:', receipt)\n  });\n</script>`;
                          const restCode = `curl -X POST "${origin}/api/v1/checkout/sessions" \\\n  -H "Authorization: Bearer YOUR_SECRET_KEY" \\\n  -H "Idempotency-Key: order-1042" \\\n  -H "Content-Type: application/json" \\\n  -d '{"amount":${Number(embedDemoAmount) || 25},"title":"${embedDemoTitle.replace(/"/g, '')}","reference":"ORD-1042","successUrl":"https://yourapp.com/paid"}'`;
                          const verifyCode = `import crypto from 'node:crypto';\n// Verify header: X-Anbarr-Signature: t=...,v1=...\nfunction verifyAnbarrWebhook(rawBody, sigHeader, secret) {\n  const parts = Object.fromEntries(sigHeader.split(',').map(p => p.split('=')));\n  const expected = crypto.createHmac('sha256', secret)\n    .update(\`\${parts.t}.\${rawBody}\`).digest('hex');\n  return crypto.timingSafeEqual(Buffer.from(parts.v1), Buffer.from(expected));\n}`;
                          const activeCode =
                            snippetMode === 'embed' ? embedCode : snippetMode === 'rest' ? restCode : verifyCode;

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
                                    {k.lastUsedAt ? ` · Last API call ${formatShortDate(k.lastUsedAt)}` : ''}
                                  </div>
                                </div>

                                <div className="flex flex-wrap items-center gap-2 shrink-0">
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
                                      if (navigator.clipboard) navigator.clipboard.writeText(activeCode);
                                      onSnapshotUpdate(snapshot, 'Copied code snippet');
                                    }}
                                    className="h-9 px-3 rounded-xl border border-border hover:bg-surface-muted text-xs font-semibold text-ink cursor-pointer whitespace-nowrap"
                                  >
                                    Copy Code
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void handleRotateGatewayKey(k.id)}
                                    className="h-9 px-3 rounded-xl border border-border hover:bg-surface-muted text-xs font-semibold text-ink cursor-pointer whitespace-nowrap"
                                  >
                                    Rotate Secret
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void handleRevokeGatewayKey(k.id)}
                                    className="h-9 px-3 rounded-xl text-xs font-semibold text-danger hover:bg-danger-soft cursor-pointer whitespace-nowrap"
                                  >
                                    Revoke
                                  </button>
                                </div>
                              </div>

                              <pre className="p-3 rounded-xl bg-surface-muted text-[11px] font-mono text-ink-muted overflow-x-auto">
                                {activeCode}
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
                </div>
              )}

              {/* SUB-TAB 2: WEBHOOK ENDPOINTS */}
              {gatewaySubTab === 'webhooks' && (
                <div className="space-y-5">
                  <div className="bg-surface-card border border-border rounded-3xl p-5 sm:p-6 space-y-4">
                    <div>
                      <h2 className="font-display text-base font-bold text-ink">
                        Add HTTPS Webhook Endpoint
                      </h2>
                      <p className="text-xs text-ink-muted mt-0.5">
                        Receive signed POST notifications (`X-Anbarr-Signature: t=...,v1=...`) with automatic exponential backoff retries.
                      </p>
                    </div>

                    <form onSubmit={handleCreateWebhook} className="space-y-3">
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <input
                          type="text"
                          value={whLabel}
                          onChange={(e) => setWhLabel(e.target.value)}
                          placeholder="Endpoint label (e.g. Store Backend)"
                          className="h-10 px-3 rounded-xl border border-border bg-surface text-xs text-ink"
                        />
                        <input
                          type="url"
                          required
                          value={whUrl}
                          onChange={(e) => setWhUrl(e.target.value)}
                          placeholder="https://api.yourdomain.com/webhooks/anbarr"
                          className="sm:col-span-2 h-10 px-3 rounded-xl border border-border bg-surface font-mono text-xs text-ink"
                        />
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                        <div className="flex flex-wrap gap-2">
                          {(
                            [
                              'checkout.session.created',
                              'payment.succeeded',
                              'payment.refunded',
                              'checkout.session.expired',
                            ] as WebhookEventType[]
                          ).map((ev) => {
                            const selected = whEvents.includes(ev);
                            return (
                              <button
                                key={ev}
                                type="button"
                                onClick={() => toggleWebhookEvent(ev)}
                                className={`px-3 py-1.5 rounded-lg border text-[11px] font-mono cursor-pointer transition-colors ${
                                  selected
                                    ? 'border-primary bg-primary-soft text-primary font-semibold'
                                    : 'border-border bg-surface text-ink-muted'
                                }`}
                              >
                                {ev}
                              </button>
                            );
                          })}
                        </div>

                        <button
                          type="submit"
                          disabled={creatingWebhook}
                          className="h-10 px-4 rounded-xl bg-primary hover:bg-primary-hover disabled:opacity-60 text-on-primary text-xs font-semibold cursor-pointer whitespace-nowrap"
                        >
                          {creatingWebhook ? 'Saving...' : 'Add Endpoint'}
                        </button>
                      </div>
                    </form>
                  </div>

                  <div className="bg-surface-card border border-border rounded-3xl p-5 sm:p-6 space-y-4">
                    <h2 className="font-display text-base font-bold text-ink">
                      Configured Webhook Endpoints ({webhooks.length})
                    </h2>

                    {webhooks.length === 0 ? (
                      <p className="text-xs text-ink-muted py-4">
                        No webhook endpoints configured yet. Add an HTTPS URL above to start receiving signed payment events.
                      </p>
                    ) : (
                      <div className="space-y-3">
                        {webhooks.map((w) => (
                          <div
                            key={w.id}
                            className="p-4 rounded-2xl border border-border bg-surface flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                          >
                            <div className="space-y-1 min-w-0">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="text-sm font-bold text-ink">{w.label}</span>
                                <span
                                  className={`text-[11px] font-semibold px-2 py-0.5 rounded-md ${
                                    w.active
                                      ? 'bg-success-soft text-success'
                                      : 'bg-surface-muted text-ink-muted'
                                  }`}
                                >
                                  {w.active ? 'Active' : 'Paused'}
                                </span>
                                {w.lastStatus !== undefined && (
                                  <span className="text-[11px] font-mono text-ink-subtle">
                                    Last HTTP {w.lastStatus}
                                  </span>
                                )}
                              </div>
                              <div className="text-xs font-mono text-ink-muted break-all">{w.url}</div>
                              <div className="text-[11px] text-ink-subtle">
                                Secret {w.secretPrefix} · Events: {w.events.join(', ')}
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center gap-2 shrink-0">
                              <button
                                type="button"
                                disabled={busyWebhookId === w.id}
                                onClick={() => void handleTestWebhook(w)}
                                className="h-9 px-3 rounded-xl bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold cursor-pointer disabled:opacity-50"
                              >
                                Send Test
                              </button>
                              <button
                                type="button"
                                disabled={busyWebhookId === w.id}
                                onClick={() => void handleToggleWebhook(w)}
                                className="h-9 px-3 rounded-xl border border-border hover:bg-surface-muted text-xs font-semibold text-ink cursor-pointer disabled:opacity-50"
                              >
                                {w.active ? 'Pause' : 'Enable'}
                              </button>
                              <button
                                type="button"
                                disabled={busyWebhookId === w.id}
                                onClick={() => void handleRotateWebhookSecret(w)}
                                className="h-9 px-3 rounded-xl border border-border hover:bg-surface-muted text-xs font-semibold text-ink cursor-pointer disabled:opacity-50"
                              >
                                Rotate Secret
                              </button>
                              <button
                                type="button"
                                disabled={busyWebhookId === w.id}
                                onClick={() => void handleDeleteWebhook(w.id)}
                                className="h-9 px-3 rounded-xl text-xs font-semibold text-danger hover:bg-danger-soft cursor-pointer disabled:opacity-50"
                              >
                                Remove
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* SUB-TAB 3: CHECKOUT SESSIONS & REFUNDS */}
              {gatewaySubTab === 'sessions' && (
                <div className="bg-surface-card border border-border rounded-3xl p-5 sm:p-6 space-y-4">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <h2 className="font-display text-base font-bold text-ink">
                        Gateway Checkout Sessions ({gatewaySessions.length})
                      </h2>
                      <p className="text-xs text-ink-muted mt-0.5">
                        Track embedded and REST-created checkouts and issue instant refunds back to buyer wallets.
                      </p>
                    </div>
                  </div>

                  {gatewaySessions.length === 0 ? (
                    <p className="text-xs text-ink-muted py-4">
                      No gateway checkout sessions created yet. Launch a test modal or call POST /api/v1/checkout/sessions.
                    </p>
                  ) : (
                    <div className="divide-y divide-border">
                      {gatewaySessions.map((s) => (
                        <div
                          key={s.id}
                          className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                        >
                          <div className="space-y-0.5 min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-sm font-semibold text-ink">{s.title}</span>
                              <span className="text-[11px] font-mono text-ink-subtle">{s.id}</span>
                              <span
                                className={`text-[11px] font-semibold px-2 py-0.5 rounded-md uppercase ${
                                  s.status === 'paid'
                                    ? 'bg-success-soft text-success'
                                    : s.status === 'refunded'
                                      ? 'bg-warning-soft text-warning'
                                      : s.status === 'expired'
                                        ? 'bg-surface-muted text-ink-muted'
                                        : 'bg-primary-soft text-primary'
                                }`}
                              >
                                {s.status}
                              </span>
                            </div>
                            <div className="text-xs text-ink-muted">
                              {formatSLE(s.amount)}
                              {s.payerHandle ? ` · Paid by ${s.payerHandle}` : ''}
                              {s.reference ? ` · Ref ${s.reference}` : ''}
                              {` · ${formatShortDate(s.createdAt)}`}
                            </div>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            {s.status === 'paid' && (
                              <button
                                type="button"
                                disabled={busySessionId === s.id}
                                onClick={() => void handleRefundSession(s.id)}
                                className="h-9 px-3.5 rounded-xl border border-border hover:bg-danger-soft hover:text-danger text-xs font-semibold text-ink cursor-pointer disabled:opacity-50"
                              >
                                {busySessionId === s.id ? 'Refunding...' : 'Issue Refund'}
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* SUB-TAB 4: WEBHOOK DELIVERY LOGS */}
              {gatewaySubTab === 'deliveries' && (
                <div className="bg-surface-card border border-border rounded-3xl p-5 sm:p-6 space-y-4">
                  <div>
                    <h2 className="font-display text-base font-bold text-ink">
                      Webhook Delivery Logs ({deliveries.length})
                    </h2>
                    <p className="text-xs text-ink-muted mt-0.5">
                      Inspect HTTP response codes, signed JSON payloads, retry attempts, and redeliver on demand.
                    </p>
                  </div>

                  {deliveries.length === 0 ? (
                    <p className="text-xs text-ink-muted py-4">
                      No webhook deliveries recorded yet. Send a test event from the Webhooks tab or complete a checkout session.
                    </p>
                  ) : (
                    <div className="space-y-3">
                      {deliveries.map((d) => {
                        const isExpanded = expandedDeliveryId === d.id;
                        return (
                          <div key={d.id} className="p-4 rounded-2xl border border-border bg-surface space-y-2.5">
                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                              <div className="space-y-0.5 min-w-0">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="font-mono text-xs font-bold text-ink">{d.eventType}</span>
                                  <span
                                    className={`text-[11px] font-semibold px-2 py-0.5 rounded-md uppercase ${
                                      d.status === 'delivered'
                                        ? 'bg-success-soft text-success'
                                        : d.status === 'retrying'
                                          ? 'bg-warning-soft text-warning'
                                          : 'bg-danger-soft text-danger'
                                    }`}
                                  >
                                    {d.status}
                                    {d.httpStatus ? ` (${d.httpStatus})` : ''}
                                  </span>
                                  <span className="text-[11px] font-mono text-ink-subtle">
                                    Attempt {d.attemptCount}/{d.maxAttempts}
                                    {d.latencyMs !== undefined ? ` · ${d.latencyMs}ms` : ''}
                                  </span>
                                </div>
                                <div className="text-xs font-mono text-ink-muted break-all">
                                  {d.endpointUrl}
                                </div>
                                {d.errorMessage && (
                                  <div className="text-[11px] text-danger">{d.errorMessage}</div>
                                )}
                              </div>

                              <div className="flex items-center gap-2 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => setExpandedDeliveryId(isExpanded ? null : d.id)}
                                  className="h-8 px-3 rounded-lg border border-border hover:bg-surface-muted text-xs font-semibold text-ink cursor-pointer"
                                >
                                  {isExpanded ? 'Hide Payload' : 'View Payload'}
                                </button>
                                <button
                                  type="button"
                                  disabled={busyDeliveryId === d.id}
                                  onClick={() => void handleRedeliverWebhook(d.id)}
                                  className="h-8 px-3 rounded-lg bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold cursor-pointer disabled:opacity-50"
                                >
                                  {busyDeliveryId === d.id ? 'Sending...' : 'Redeliver'}
                                </button>
                              </div>
                            </div>

                            {isExpanded && (
                              <pre className="p-3 rounded-xl bg-surface-muted text-[11px] font-mono text-ink-muted overflow-x-auto">
                                {d.payloadJson}
                              </pre>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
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

      {/* Modal: Campaign Story, Supporter Feed & Contribute */}
      {activeFundraiser && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-lg max-h-[90vh] overflow-y-auto bg-surface-card border border-border rounded-t-3xl sm:rounded-3xl p-6 shadow-2xl space-y-5">
            <div className="flex items-start justify-between gap-3 pb-3 border-b border-border">
              <div className="min-w-0 space-y-1">
                <div className="text-xs font-semibold text-primary">
                  {activeFundraiser.category} · {activeFundraiser.location}
                </div>
                <h2 className="font-display text-lg font-bold text-ink leading-snug">
                  {activeFundraiser.title}
                </h2>
                <p className="text-xs text-ink-muted">
                  Organized by {activeFundraiser.creatorName} ({activeFundraiser.creatorHandle})
                  {' · '}For {activeFundraiser.beneficiaryName}
                </p>
              </div>
              <button
                type="button"
                aria-label="Close"
                onClick={() => setActiveFundraiser(null)}
                className="w-9 h-9 rounded-full flex items-center justify-center text-ink-subtle hover:bg-surface-muted cursor-pointer shrink-0"
              >
                <span className="material-symbols-outlined text-[18px]">close</span>
              </button>
            </div>

            {/* Progress Summary */}
            {(() => {
              const pct = activeFundraiser.goalAmount > 0
                ? Math.min(100, Math.round((activeFundraiser.raisedAmount / activeFundraiser.goalAmount) * 100))
                : 0;
              return (
                <div className="p-4 rounded-2xl bg-surface-muted space-y-2.5">
                  <div className="flex items-baseline justify-between gap-2">
                    <div className="font-mono tabular-nums">
                      <span className="text-lg font-bold text-ink">
                        {formatSLE(activeFundraiser.raisedAmount)}
                      </span>{' '}
                      <span className="text-xs text-ink-muted">
                        raised of {formatSLE(activeFundraiser.goalAmount)} goal
                      </span>
                    </div>
                    <span className="text-xs font-mono font-semibold text-primary tabular-nums">
                      {pct}%
                    </span>
                  </div>
                  <div className="w-full h-2.5 rounded-full bg-surface overflow-hidden">
                    <div
                      className="h-full rounded-full bg-primary transition-all"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-xs text-ink-muted">
                    <span className="font-mono tabular-nums">
                      {activeFundraiser.contributorCount}{' '}
                      {activeFundraiser.contributorCount === 1 ? 'supporter' : 'supporters'}
                    </span>
                    {activeFundraiser.deadlineAt && (
                      <span>Ends {formatShortDate(activeFundraiser.deadlineAt)}</span>
                    )}
                  </div>
                </div>
              );
            })()}

            {/* Campaign Story */}
            <div className="space-y-1.5">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-ink-subtle">
                Story
              </h3>
              <p className="text-sm text-ink leading-relaxed whitespace-pre-line">
                {activeFundraiser.story}
              </p>
            </div>

            {/* Contribute Form */}
            {snapshot?.user.id !== activeFundraiser.creatorId &&
              activeFundraiser.status === 'active' && (
                <form onSubmit={handleConfirmContribute} className="space-y-3.5 pt-3 border-t border-border">
                  {contributeError && (
                    <div className="p-3 rounded-xl bg-danger-soft text-danger text-xs font-medium">
                      {contributeError}
                    </div>
                  )}

                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label htmlFor="fnd-donate-amt" className="text-xs font-semibold text-ink">
                        Contribution Amount (SLE)
                      </label>
                      {snapshot && (
                        <span className="text-xs font-mono text-ink-subtle tabular-nums">
                          Balance: {formatSLE(snapshot.user.balance)}
                        </span>
                      )}
                    </div>

                    <div className="grid grid-cols-4 gap-2 mb-2">
                      {[25, 50, 100, 250].map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          onClick={() => setContributeAmount(String(preset))}
                          className={`min-h-[38px] rounded-xl border font-mono text-xs font-semibold tabular-nums cursor-pointer transition-colors ${
                            Number(contributeAmount) === preset
                              ? 'border-primary bg-primary-soft text-primary'
                              : 'border-border bg-surface text-ink hover:bg-surface-muted'
                          }`}
                        >
                          {preset}
                        </button>
                      ))}
                    </div>

                    <input
                      id="fnd-donate-amt"
                      type="number"
                      step="0.01"
                      min="1"
                      required
                      value={contributeAmount}
                      onChange={(e) => setContributeAmount(e.target.value)}
                      className="w-full h-11 px-3 rounded-xl border border-border bg-surface font-mono text-base font-semibold text-ink tabular-nums focus:outline-none focus:border-primary"
                    />
                  </div>

                  <div>
                    <label htmlFor="fnd-donate-msg" className="block text-xs font-semibold text-ink mb-1.5">
                      Words of Support (Optional)
                    </label>
                    <input
                      id="fnd-donate-msg"
                      type="text"
                      value={contributeMessage}
                      onChange={(e) => setContributeMessage(e.target.value)}
                      placeholder="Leave an encouraging note for the organizer"
                      className="w-full h-11 px-3 rounded-xl border border-border bg-surface text-sm text-ink focus:outline-none focus:border-primary"
                    />
                  </div>

                  <label className="flex items-center gap-2.5 text-xs text-ink cursor-pointer">
                    <input
                      type="checkbox"
                      checked={contributeAnonymous}
                      onChange={(e) => setContributeAnonymous(e.target.checked)}
                      className="accent-primary w-4 h-4"
                    />
                    <span>Contribute anonymously on the public supporter feed</span>
                  </label>

                  <button
                    type="submit"
                    disabled={contributing}
                    className="w-full min-h-[44px] rounded-2xl bg-primary hover:bg-primary-hover disabled:opacity-60 text-on-primary text-sm font-semibold cursor-pointer"
                  >
                    {contributing ? 'Processing...' : 'Continue to Contribute'}
                  </button>
                </form>
              )}

            {/* Recent Supporters Feed */}
            <div className="space-y-2.5 pt-3 border-t border-border">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-ink-subtle">
                Recent Supporters
              </h3>
              {loadingContributions ? (
                <p className="text-xs text-ink-muted">Loading supporter activity...</p>
              ) : activeContributions.length === 0 ? (
                <p className="text-xs text-ink-muted">
                  Be the first to back this fundraiser and leave a message.
                </p>
              ) : (
                <div className="divide-y divide-border">
                  {activeContributions.slice(0, 8).map((c) => (
                    <div key={c.id} className="py-2.5 first:pt-0 last:pb-0 space-y-0.5">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-semibold text-ink">
                          {c.isAnonymous ? 'Anonymous' : c.donorName}
                          {!c.isAnonymous && c.donorHandle ? (
                            <span className="text-ink-subtle font-normal"> · {c.donorHandle}</span>
                          ) : null}
                        </span>
                        <span className="font-mono font-semibold text-ink tabular-nums">
                          {formatSLE(c.amount)}
                        </span>
                      </div>
                      {c.message && (
                        <p className="text-xs text-ink-muted">&ldquo;{c.message}&rdquo;</p>
                      )}
                      <div className="text-[11px] text-ink-subtle">
                        {formatShortDate(c.createdAt)}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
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

      {snapshot && showKycModal && (
        <Suspense fallback={null}>
          <KycVerificationModal
            open={showKycModal}
            user={snapshot.user}
            kycSubmission={snapshot.kycSubmission}
            onClose={() => setShowKycModal(false)}
            onUpdated={(next, msg) => onSnapshotUpdate(next, msg)}
          />
        </Suspense>
      )}

      {snapshot && showLinkBankModal && (
        <Suspense fallback={null}>
          <LinkBankModal
            open={showLinkBankModal}
            user={snapshot.user}
            pendingAccount={pendingVerifyBank}
            onClose={() => {
              setShowLinkBankModal(false);
              setPendingVerifyBank(null);
            }}
            onLinked={(next, msg) => onSnapshotUpdate(next, msg)}
          />
        </Suspense>
      )}

      {snapshot && walletModal && (
        <Suspense fallback={null}>
          <WalletActionModal
            type={walletModal}
            availableBalance={snapshot.user.balance}
            user={snapshot.user}
            linkedBankAccounts={snapshot.linkedBankAccounts}
            initialChannel={walletInitialChannel}
            onClose={() => {
              setWalletModal(null);
              setWalletInitialChannel(undefined);
            }}
            onUpdated={(next, msg) => onSnapshotUpdate(next, msg)}
          />
        </Suspense>
      )}

      <SecurityChallengeModal
        open={Boolean(scaContext)}
        context={scaContext}
        onClose={() => setScaContext(null)}
      />
    </div>
  );
};
