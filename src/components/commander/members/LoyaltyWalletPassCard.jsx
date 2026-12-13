/**
 * Unified Live/Online Loyalty & Digital Wallet Pass Card
 * Lazy-loaded #SMARTERDESIGN card for Member Profile (/commander/members/[id]).
 *
 * Loads unified Live + Club Arena loyalty tier and standards-structured
 * Apple Wallet / Google Wallet pass payload via /api/commander/members/loyalty-sync,
 * supports 1-click Club Arena loyalty sync, and downloads a non-PII `.json`
 * pass record. That file is NOT a phone wallet pass: Apple Wallet needs a
 * .pkpass signed with a Pass Type ID certificate and Google Wallet needs an
 * issuer account, and neither exists yet (2026-12-08). The screen says so
 * instead of claiming an Apple/Google format.
 */
import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Award,
  RefreshCw,
  Wallet,
  Download,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  QrCode,
  ShieldCheck,
  Clock,
  Trophy,
  Globe,
} from 'lucide-react';
import { commanderFetchJSON } from '../../../lib/commander/commanderFetch';
import { apiData, asObject } from '../../../lib/commander/apiShape';
import { formatHoursMinutes } from '../../../lib/commander/cardTimeSlip';

const TIER_THRESHOLDS = {
  Bronze: { min: 0, max: 200, color: '#BDD0E2', bg: '#132A42' },
  Silver: { min: 200, max: 600, color: '#F2F7FF', bg: '#132A42' },
  Gold: { min: 600, max: 1500, color: '#F2F7FF', bg: '#0D192E' },
  Platinum: { min: 1500, max: 3500, color: '#F2F7FF', bg: '#07377E' },
  Diamond: { min: 3500, max: 3500, color: '#F2F7FF', bg: '#0C55C0' },
};

function computeTierProgressPct(tierInfo) {
  if (!tierInfo) return 0;
  if (!tierInfo.nextTier) return 100;
  const meta = TIER_THRESHOLDS[tierInfo.tier] || TIER_THRESHOLDS.Bronze;
  const span = Math.max(1, meta.max - meta.min);
  const earnedInTier = Math.max(0, Number(tierInfo.combinedScore || 0) - meta.min);
  return Math.max(4, Math.min(100, Math.round((earnedInTier / span) * 100)));
}

function triggerPassDownload(walletPass) {
  if (!walletPass || typeof window === 'undefined') return;
  const safeSlug = String(walletPass.memberNumber || walletPass.serialNumber || 'member')
    .replace(/[^a-zA-Z0-9_-]/g, '');
  const blob = new Blob([JSON.stringify(walletPass, null, 2)], {
    type: 'application/json;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `smarter-wallet-pass-${safeSlug || 'loyalty'}.json`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // Ignore cleanup failure
    }
  }, 1000);
}

export default function LoyaltyWalletPassCard({
  memberId,
  venueId,
  memberName = 'Club Member',
  timeBalanceMinutes,
  rewardsSyncSeq = 0,
  onSynced,
}) {
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [issuingPass, setIssuingPass] = useState(false);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState(null);
  const [loyaltyData, setLoyaltyData] = useState(null);
  const [clubArenaHandle, setClubArenaHandle] = useState('');
  const [onlinePointsInput, setOnlinePointsInput] = useState('0');

  const loadLoyalty = useCallback(async (signal) => {
    if (!memberId) return;
    setLoading(true);
    setError('');
    try {
      const fetchOpts = signal instanceof AbortSignal ? { signal } : {};
      const json = await commanderFetchJSON(
        `/api/commander/members/loyalty-sync?memberId=${encodeURIComponent(memberId)}`,
        fetchOpts
      );
      if (!json?.success) {
        const msg = typeof json?.error === 'string'
          ? json.error
          : (json?.error?.message || 'Failed To Load Unified Loyalty Status');
        setError(msg);
        return;
      }
      const d = asObject(apiData(json));
      setLoyaltyData(d);
      setClubArenaHandle(d.club_arena_handle || '');
      setOnlinePointsInput(String(d.tierInfo?.onlinePoints ?? 0));
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setError(err?.message || 'Failed To Load Unified Loyalty Status');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [memberId]);

  useEffect(() => {
    if (!memberId) return;
    const controller = new AbortController();
    loadLoyalty(controller.signal);
    return () => controller.abort();
  }, [memberId, venueId, rewardsSyncSeq, loadLoyalty]);

  const tierInfo = loyaltyData?.tierInfo || null;
  const walletPass = loyaltyData?.walletPass || loyaltyData?.wallet_pass || null;
  const resolvedTimeBalanceMinutes = useMemo(() => {
    if (typeof timeBalanceMinutes === 'number' && Number.isFinite(timeBalanceMinutes)) {
      return Math.max(0, Math.round(timeBalanceMinutes));
    }
    const fetchedMinutes =
      loyaltyData?.wallet_pass?.time_balance_minutes
      ?? loyaltyData?.walletPass?.time_balance_minutes
      ?? loyaltyData?.member?.time_balance_minutes
      ?? loyaltyData?.time_balance_minutes;
    if (typeof fetchedMinutes === 'number' && Number.isFinite(fetchedMinutes)) {
      return Math.max(0, Math.round(fetchedMinutes));
    }
    return null;
  }, [timeBalanceMinutes, loyaltyData]);
  const effectiveWalletPass = useMemo(() => {
    if (!walletPass) return null;
    if (resolvedTimeBalanceMinutes === null) return walletPass;
    return { ...walletPass, time_balance_minutes: resolvedTimeBalanceMinutes };
  }, [walletPass, resolvedTimeBalanceMinutes]);
  const tierMeta = TIER_THRESHOLDS[tierInfo?.tier] || TIER_THRESHOLDS.Bronze;
  const progressPct = useMemo(() => computeTierProgressPct(tierInfo), [tierInfo]);

  const handleSyncLoyalty = async () => {
    if (!memberId || syncing) return;
    const parsedPoints = Number(onlinePointsInput);
    if (!Number.isFinite(parsedPoints) || parsedPoints < 0) {
      setFeedback({ type: 'error', text: 'Enter A Valid Club Arena Points Balance' });
      return;
    }

    setSyncing(true);
    setFeedback(null);
    setError('');
    try {
      const json = await commanderFetchJSON('/api/commander/members/loyalty-sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          member_id: memberId,
          club_arena_handle: clubArenaHandle.trim(),
          online_points: Math.round(parsedPoints),
          action: 'sync',
        }),
      });
      if (!json?.success) {
        const msg = typeof json?.error === 'string'
          ? json.error
          : (json?.error?.message || 'Failed To Sync Club Arena Loyalty');
        setFeedback({ type: 'error', text: msg });
        return;
      }
      const d = asObject(apiData(json));
      setLoyaltyData(d);
      setClubArenaHandle(d.club_arena_handle || '');
      setOnlinePointsInput(String(d.tierInfo?.onlinePoints ?? 0));
      const successMsg = `Synced Unified Loyalty Tier (${d.tierInfo?.tier || 'Bronze'})`;
      setFeedback({ type: 'success', text: successMsg });
      if (typeof onSynced === 'function') {
        onSynced({ message: successMsg, data: d });
      }
    } catch (err) {
      setFeedback({ type: 'error', text: err?.message || 'Failed To Sync Club Arena Loyalty' });
    } finally {
      setSyncing(false);
    }
  };

  const handleIssueWalletPass = async () => {
    if (!memberId || issuingPass) return;
    setIssuingPass(true);
    setFeedback(null);
    setError('');
    try {
      const parsedPoints = Number(onlinePointsInput);
      const json = await commanderFetchJSON('/api/commander/members/loyalty-sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          member_id: memberId,
          club_arena_handle: clubArenaHandle.trim(),
          online_points: Number.isFinite(parsedPoints) && parsedPoints >= 0 ? Math.round(parsedPoints) : undefined,
          action: 'issue_wallet_pass',
        }),
      });
      if (!json?.success) {
        const msg = typeof json?.error === 'string'
          ? json.error
          : (json?.error?.message || 'Failed To Issue Digital Wallet Pass');
        setFeedback({ type: 'error', text: msg });
        return;
      }
      const d = asObject(apiData(json));
      setLoyaltyData(d);
      if (d.walletPass) {
        triggerPassDownload(d.walletPass);
      }
      const successMsg = `Issued Pass Record For ${memberName}`;
      setFeedback({ type: 'success', text: successMsg });
      if (typeof onSynced === 'function') {
        onSynced({ message: successMsg, data: d });
      }
    } catch (err) {
      setFeedback({ type: 'error', text: err?.message || 'Failed To Issue Digital Wallet Pass' });
    } finally {
      setIssuingPass(false);
    }
  };

  return (
    <section
      aria-label="Unified Loyalty And Digital Wallet Pass"
      className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-4 space-y-4"
    >
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-[#132A42] border border-[#445E77] flex items-center justify-center">
            <Award className="w-4 h-4 text-[#F2F7FF]" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-[#F2F7FF]">Unified Live & Online Loyalty</h3>
            <p className="text-xs text-[#BDD0E2]">Club Arena Tier Sync & Digital Wallet Pass. Venue Rewards Are Shown Separately.</p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {loyaltyData?.earnedRewards?.configured && loyaltyData?.earnedRewards?.enabled && (
            <span
              data-testid="wallet-pass-earned-tier-badge"
              className="inline-flex items-center gap-1.5 text-xs font-bold px-3 py-1 rounded-full border border-[#445E77] bg-[#132A42] text-[#F2F7FF]"
            >
              <span
                className="w-2 h-2 rounded-full"
                style={{ backgroundColor: loyaltyData.earnedRewards.tier_color || '#1054AE' }}
                aria-hidden="true"
              />
              {loyaltyData.earnedRewards.tier_label || loyaltyData.earnedRewards.tier} · {Number(loyaltyData.earnedRewards.points || 0).toLocaleString('en-US')} Pts
            </span>
          )}
          {tierInfo && (
            <span
              className="inline-flex items-center gap-1.5 text-xs font-bold px-3 py-1 rounded-full border border-[#1054AE]/40"
              style={{ backgroundColor: tierMeta.bg, color: tierMeta.color }}
            >
              <Award className="w-3.5 h-3.5" />
              {tierInfo.tier} Tier
            </span>
          )}
          <button
            type="button"
            onClick={() => loadLoyalty()}
            disabled={loading}
            aria-label="Refresh Loyalty Status"
            className="p-2 rounded-lg bg-[#132A42] border border-[#445E77] text-[#BDD0E2] hover:text-[#F2F7FF] disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Error Banner */}
      {error && (
        <div
          role="alert"
          className="rounded-xl px-3.5 py-2.5 bg-[#2A0A0A] border border-[#DC2626]/50 text-[#FCA5A5] text-xs font-semibold flex items-center gap-2"
        >
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Feedback Banner */}
      {feedback && (
        <div
          role="status"
          className={`rounded-xl px-3.5 py-2.5 text-xs font-semibold flex items-center gap-2 border ${
            feedback.type === 'success'
              ? 'bg-[#0C55C0]/15 border-[#1054AE]/40 text-[#F2F7FF]'
              : 'bg-[#2A0A0A] border-[#DC2626]/50 text-[#FCA5A5]'
          }`}
        >
          {feedback.type === 'success'
            ? <CheckCircle2 className="w-4 h-4 shrink-0" />
            : <AlertTriangle className="w-4 h-4 shrink-0" />}
          <span>{feedback.text}</span>
        </div>
      )}

      {loading && !loyaltyData ? (
        <div className="py-8 flex items-center justify-center gap-2 text-xs text-[#BDD0E2]">
          <Loader2 className="w-4 h-4 text-[#F2F7FF] animate-spin" />
          <span>Loading Unified Loyalty Profile...</span>
        </div>
      ) : (
        <>
          {/* Tier Progress Bar */}
          {tierInfo && (
            <div className="rounded-xl bg-[#040D18] border border-[#445E77] p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-[#F2F7FF]">
                  Combined Loyalty Score: <strong className="text-[#F2F7FF]">{tierInfo.combinedScore.toLocaleString('en-US')}</strong>
                </span>
                <span className="text-[#BDD0E2]">
                  {tierInfo.nextTier
                    ? `${tierInfo.pointsToNextTier.toLocaleString('en-US')} Points To ${tierInfo.nextTier}`
                    : 'Highest Club Arena Tier Reached'}
                </span>
              </div>

              <div
                role="progressbar"
                aria-label="Unified Loyalty Tier Progress"
                aria-valuenow={progressPct}
                aria-valuemin={0}
                aria-valuemax={100}
                className="w-full h-2.5 rounded-full bg-[#132A42] overflow-hidden"
              >
                <div
                  className="h-full rounded-full transition-all duration-300"
                  style={{
                    width: `${progressPct}%`,
                    backgroundColor: '#1054AE',
                  }}
                />
              </div>

              <div className="grid grid-cols-3 gap-2 pt-1">
                <div className="rounded-lg bg-[#0A1829] border border-[#132A42] p-2.5 text-center">
                  <Clock className="w-3.5 h-3.5 text-[#F2F7FF] mx-auto mb-1" />
                  <p className="text-sm font-bold text-[#F2F7FF]">{tierInfo.liveHours}h</p>
                  <p className="text-[10px] text-[#BDD0E2]">Live Hours</p>
                </div>
                <div className="rounded-lg bg-[#0A1829] border border-[#132A42] p-2.5 text-center">
                  <Globe className="w-3.5 h-3.5 text-[#F2F7FF] mx-auto mb-1" />
                  <p className="text-sm font-bold text-[#F2F7FF]">{tierInfo.onlinePoints.toLocaleString('en-US')}</p>
                  <p className="text-[10px] text-[#BDD0E2]">Club Arena Points</p>
                </div>
                <div className="rounded-lg bg-[#0A1829] border border-[#132A42] p-2.5 text-center">
                  <Trophy className="w-3.5 h-3.5 text-[#F2F7FF] mx-auto mb-1" />
                  <p className="text-sm font-bold text-[#F2F7FF]">{tierInfo.tournamentsPlayed}</p>
                  <p className="text-[10px] text-[#BDD0E2]">Tournaments</p>
                </div>
              </div>
            </div>
          )}

          {/* Club Arena Sync Controls */}
          <div className="rounded-xl bg-[#040D18] border border-[#445E77] p-3.5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
                Club Arena Online Sync
              </p>
              {loyaltyData?.last_synced_at && (
                <span className="text-[11px] text-[#7F97B0]">
                  Last Synced: {new Date(loyaltyData.last_synced_at).toLocaleDateString('en-US')}
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label htmlFor="loyalty-club-arena-handle" className="block text-xs text-[#BDD0E2] mb-1">
                  Club Arena Handle
                </label>
                <input
                  id="loyalty-club-arena-handle"
                  type="text"
                  maxLength={64}
                  value={clubArenaHandle}
                  onChange={(e) => setClubArenaHandle(e.target.value)}
                  placeholder="Enter Club Arena Username"
                  className="w-full px-3 py-2 rounded-lg bg-[#0A1829] border border-[#445E77] text-sm text-[#F2F7FF] placeholder-[#7F97B0] focus:outline-none focus:border-[#1054AE]"
                />
              </div>
              <div>
                <label htmlFor="loyalty-online-points" className="block text-xs text-[#BDD0E2] mb-1">
                  Club Arena Online Points
                </label>
                <input
                  id="loyalty-online-points"
                  type="number"
                  min={0}
                  max={10000000}
                  value={onlinePointsInput}
                  onChange={(e) => setOnlinePointsInput(e.target.value)}
                  placeholder="0"
                  className="w-full px-3 py-2 rounded-lg bg-[#0A1829] border border-[#445E77] text-sm text-[#F2F7FF] placeholder-[#7F97B0] focus:outline-none focus:border-[#1054AE]"
                />
              </div>
            </div>

            <button
              type="button"
              onClick={handleSyncLoyalty}
              disabled={syncing}
              className="w-full py-2.5 px-4 rounded-xl bg-[#0C55C0] hover:bg-[#1054AE] text-[#FFFFFF] text-sm font-semibold flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
            >
              {syncing ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
              <span>{syncing ? 'Syncing Club Arena Loyalty...' : 'Sync Club Arena Loyalty'}</span>
            </button>
          </div>

          {/* Digital Wallet Pass Preview */}
          {walletPass && (
            <div className="rounded-xl bg-gradient-to-br from-[#07377E] via-[#0D192E] to-[#040D18] border border-[#1054AE]/50 p-4 space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
                    Digital Wallet Pass
                  </p>
                  <p className="text-base font-bold text-[#FFFFFF] mt-0.5">
                    {walletPass.organizationName}
                  </p>
                  {walletPass.venueLocation && (
                    <p className="text-xs text-[#BDD0E2]">{walletPass.venueLocation}</p>
                  )}
                </div>
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#040D18]/70 border border-[#1054AE]/40 text-xs font-bold text-[#F2F7FF]">
                  <Wallet className="w-3.5 h-3.5" />
                  {walletPass.tier}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2.5 text-xs pt-1">
                <div className="rounded-lg bg-[#040D18]/60 border border-[#445E77]/60 p-2.5">
                  <p className="text-[10px] uppercase tracking-wider text-[#BDD0E2]">Member</p>
                  <p className="text-sm font-bold text-[#F2F7FF] truncate mt-0.5">{walletPass.memberName}</p>
                  <p className="text-[11px] font-mono text-[#F2F7FF] truncate">
                    #{walletPass.memberNumber || 'N/A'}
                  </p>
                </div>
                <div className="rounded-lg bg-[#040D18]/60 border border-[#445E77]/60 p-2.5">
                  <p className="text-[10px] uppercase tracking-wider text-[#BDD0E2] flex items-center gap-1">
                    <QrCode className="w-3 h-3 text-[#F2F7FF]" />
                    Pass Barcode
                  </p>
                  <p className="text-xs font-mono font-bold text-[#F2F7FF] truncate mt-1">
                    {walletPass.barcodeValue}
                  </p>
                  <p className="text-[10px] text-[#7F97B0] truncate mt-0.5">
                    {walletPass.serialNumber}
                  </p>
                </div>
              </div>

              {walletPass.venueRewardsTier && (
                <div
                  data-testid="wallet-pass-venue-rewards-row"
                  className="rounded-lg bg-[#040D18]/60 border border-[#445E77]/60 px-3 py-2 flex items-center justify-between gap-2 text-xs"
                >
                  <span className="text-[#BDD0E2] truncate">
                    {walletPass.venueRewardsProgram || 'Earned Venue Rewards'}
                  </span>
                  <span className="font-bold text-[#F2F7FF] whitespace-nowrap">
                    {walletPass.venueRewardsTier}
                    {walletPass.venueRewardsPoints != null
                      ? ` · ${Number(walletPass.venueRewardsPoints).toLocaleString('en-US')} Pts`
                      : ''}
                  </span>
                </div>
              )}

              {resolvedTimeBalanceMinutes !== null && (
                <div className="rounded-lg bg-[#040D18]/60 border border-[#445E77]/60 px-3 py-2 flex items-center justify-between gap-2 text-xs">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#BDD0E2]">
                    <Clock className="w-3.5 h-3.5 text-[#F2F7FF]" />
                    Card Time Balance
                  </span>
                  <span className="text-sm font-mono font-bold text-[#F2F7FF]">
                    {formatHoursMinutes(resolvedTimeBalanceMinutes)}
                  </span>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#BDD0E2]">
                <span className="inline-flex items-center gap-1 text-[#F2F7FF] font-semibold">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  Phone Wallet Signing Not Set Up
                </span>
                {loyaltyData?.last_pass_issued_at && (
                  <span className="text-[#7F97B0]">
                    Issued: {new Date(loyaltyData.last_pass_issued_at).toLocaleDateString('en-US')}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleIssueWalletPass}
                  disabled={issuingPass}
                  className="flex-1 min-w-[180px] py-2.5 px-4 rounded-xl bg-[#0C55C0] hover:bg-[#132A42] text-[#FFFFFF] text-xs font-bold flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
                >
                  {issuingPass ? <Loader2 className="w-4 h-4 animate-spin" /> : <Wallet className="w-4 h-4" />}
                  <span>{issuingPass ? 'Issuing Wallet Pass...' : 'Issue Pass Record'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => triggerPassDownload(effectiveWalletPass)}
                  className="py-2.5 px-3.5 rounded-xl bg-[#132A42] hover:bg-[#0D192E] border border-[#445E77] text-[#F2F7FF] text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download Pass JSON</span>
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
