/**
 * Staff Member-Profile Club Arena <-> Club Commander Loyalty Flywheel Card (P9-07)
 *
 * Fetches GET /api/commander/loyalty/arena-flywheel?member_id=<uuid>&venue_id=<id>
 * and renders unified VIP Tier badge, Total Tier Points, Live Table Hours (25 Pts/Hr),
 * Online Arena Hands & Points, Partnered Venues Count, accessible progressbar to next tier,
 * Unlocked Cross-Platform Benefits list, and the statutory venue real-money ring-fence notice.
 */
import { useState, useEffect, useCallback } from 'react';
import { Award, RefreshCw, ShieldCheck, CheckCircle2, Loader2 } from 'lucide-react';
import { SatinPanel, SatinButton } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, readJson } from '../../../lib/commander/apiShape';

const DEFAULT_RING_FENCE_NOTICE =
  'VIP Tier Progression Only: Real-Money Cage Funds Remain Strictly Ring-Fenced Per Venue';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default function MemberArenaFlywheelPanel({ memberId, venueId } = {}) {
  const [flywheel, setFlywheel] = useState(null);
  const [loading, setLoading] = useState(true);
  const [errorText, setErrorText] = useState('');

  const loadFlywheel = useCallback(async (signal) => {
    const cleanMemberId = memberId ? String(memberId).trim() : '';
    if (!cleanMemberId || !UUID_RE.test(cleanMemberId)) {
      setFlywheel(null);
      setErrorText('');
      setLoading(false);
      return;
    }

    setLoading(true);
    setErrorText('');
    try {
      const qs = `?member_id=${encodeURIComponent(cleanMemberId)}${venueId ? `&venue_id=${encodeURIComponent(String(venueId))}` : ''}`;
      const fetchOpts = signal instanceof AbortSignal ? { signal } : {};
      const res = await commanderFetch(`/api/commander/loyalty/arena-flywheel${qs}`, fetchOpts);
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (res.ok && json?.success) {
        setFlywheel(apiData(json));
      } else {
        setErrorText(json?.error?.message || 'Could Not Load Club Arena Loyalty Flywheel');
      }
    } catch (err) {
      if (err?.name !== 'AbortError') {
        setErrorText('Connection Error Loading Club Arena Loyalty Flywheel');
      }
    } finally {
      if (!signal?.aborted) {
        setLoading(false);
      }
    }
  }, [memberId, venueId]);

  useEffect(() => {
    const controller = new AbortController();
    loadFlywheel(controller.signal);
    return () => controller.abort();
  }, [loadFlywheel]);

  const vipTier = flywheel?.vip_tier || 'Bronze';
  const totalTierPoints = Number(flywheel?.total_tier_points) || 0;
  const liveHours = Number(flywheel?.live_hours) || 0;
  const liveTierPoints = Number(flywheel?.live_tier_points) || 0;
  const onlineHands = Number(flywheel?.online_hands_played) || 0;
  const onlineTierPoints = Number(flywheel?.online_tier_points) || 0;
  const partneredVenues = Number(flywheel?.partnered_venue_count) || 0;
  const nextTier = flywheel?.next_tier || null;
  const pointsToNext = Number(flywheel?.points_to_next_tier) || 0;
  const progressPct = Math.min(100, Math.max(0, Number(flywheel?.tier_progress_pct) || 0));
  const benefits = asArray(flywheel?.unlocked_benefits);
  const ringFenceNotice = flywheel?.ring_fence_notice || DEFAULT_RING_FENCE_NOTICE;

  return (
    <SatinPanel
      as="section"
      depth="raised"
      data-testid="member-arena-flywheel-panel"
      aria-label="Club Arena Loyalty Flywheel"
      className="p-4 rounded-xl space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-[#1054AE]/20 border border-[#2A4560] flex items-center justify-center shrink-0">
            <Award className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-bold text-[#F2F7FF]">Club Arena Loyalty Flywheel</h3>
              <span
                data-testid="flywheel-vip-tier-badge"
                className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-[#1054AE] border border-[#2A4560] text-[#F2F7FF]"
              >
                {vipTier}
              </span>
            </div>
            <p className="text-xs text-[#9FB3C8]">
              Unified Live Table Hours (25 Pts/Hr) &amp; Online Club Arena Tier Progression
            </p>
          </div>
        </div>
        <SatinButton
          type="button"
          variant="secondary"
          size="sm"
          data-testid="member-arena-flywheel-refresh"
          disabled={loading}
          onClick={() => loadFlywheel()}
          className="min-h-[44px] px-3 text-xs font-semibold inline-flex items-center gap-1.5"
        >
          {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
          Refresh
        </SatinButton>
      </div>

      {errorText && (
        <div role="alert" className="px-3 py-2 rounded-lg bg-[#2A0A0A] border border-[#EF4444]/50 text-xs font-semibold text-[#EF4444]">
          {errorText}
        </div>
      )}

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        <div className="p-2.5 rounded-lg bg-[#040D18] border border-[#2A4560]">
          <div className="text-[11px] text-[#9FB3C8] font-semibold">Total Tier Points</div>
          <div data-testid="flywheel-total-points" className="text-base font-bold text-[#F2F7FF] mt-0.5">
            {totalTierPoints.toLocaleString()}
          </div>
        </div>
        <div className="p-2.5 rounded-lg bg-[#040D18] border border-[#2A4560]">
          <div className="text-[11px] text-[#9FB3C8] font-semibold">Live Table Hours (25 Pts/Hr)</div>
          <div data-testid="flywheel-live-hours" className="text-base font-bold text-[#F2F7FF] mt-0.5">
            {liveHours.toFixed(1)}h · {liveTierPoints.toLocaleString()} Pts
          </div>
        </div>
        <div className="p-2.5 rounded-lg bg-[#040D18] border border-[#2A4560]">
          <div className="text-[11px] text-[#9FB3C8] font-semibold">Online Arena Hands &amp; Points</div>
          <div data-testid="flywheel-online-points" className="text-base font-bold text-[#F2F7FF] mt-0.5">
            {onlineHands.toLocaleString()} · {onlineTierPoints.toLocaleString()} Pts
          </div>
        </div>
        <div className="p-2.5 rounded-lg bg-[#040D18] border border-[#2A4560]">
          <div className="text-[11px] text-[#9FB3C8] font-semibold">Partnered Venues</div>
          <div data-testid="flywheel-partnered-venues" className="text-base font-bold text-[#F2F7FF] mt-0.5">
            {partneredVenues}
          </div>
        </div>
      </div>

      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-semibold text-[#BDD0E2]">
            {nextTier ? `Next Tier: ${nextTier}` : 'Top Diamond Tier Unlocked'}
          </span>
          <span className="font-bold text-[#F2F7FF]">
            {nextTier ? `${pointsToNext.toLocaleString()} Pts Remaining (${progressPct}%)` : '100%'}
          </span>
        </div>
        <div
          role="progressbar"
          aria-label="VIP Tier Progress"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={progressPct}
          className="w-full h-2.5 rounded-full bg-[#040D18] border border-[#2A4560] overflow-hidden"
        >
          <div
            style={{ width: `${progressPct}%`, background: '#1054AE' }}
            className="h-full rounded-full transition-all"
          />
        </div>
      </div>

      {benefits.length > 0 && (
        <div className="space-y-1.5">
          <div className="text-xs font-bold text-[#F2F7FF]">Unlocked Cross-Platform Benefits</div>
          <ul className="space-y-1">
            {benefits.map((benefit) => (
              <li key={benefit} className="flex items-start gap-1.5 text-xs text-[#BDD0E2]">
                <CheckCircle2 className="w-3.5 h-3.5 text-[#F2F7FF] shrink-0 mt-0.5" aria-hidden="true" />
                <span>{benefit}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div
        data-testid="flywheel-ring-fence-notice"
        className="px-3 py-2 rounded-lg bg-[#0A1829] border border-[#2A4560] flex items-start gap-2 text-xs text-[#BDD0E2]"
      >
        <ShieldCheck className="w-4 h-4 text-[#F2F7FF] shrink-0 mt-0.5" aria-hidden="true" />
        <span className="font-semibold text-[#F2F7FF]">{ringFenceNotice}</span>
      </div>
    </SatinPanel>
  );
}
