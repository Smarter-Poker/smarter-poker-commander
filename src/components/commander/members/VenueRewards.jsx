import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { AlertTriangle, Award, Copy, History, Printer, Sparkles, TrendingUp, Users } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiError, readJson } from '../../../lib/commander/apiShape';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import {
  buildRewardRulesFromTemplate,
  getActiveRewardTierFields,
  parseRewardRules,
} from '../../../lib/commander/venueRewards';
import { SatinButton } from '../shared/Satin';
import RewardProgramCustomizer, {
  TierPlate,
  buildRewardRulesPayload,
} from './RewardProgramCustomizer';

const RewardsPosterDialog = dynamic(
  () => import('./VenueRewardsModals').then((m) => m.RewardsPosterDialog),
  { ssr: false }
);
const RewardsImpactPreviewDialog = dynamic(
  () => import('./VenueRewardsModals').then((m) => m.RewardsImpactPreviewDialog),
  { ssr: false }
);
const RewardRuleHistoryDrawer = dynamic(
  () => import('./RewardRuleHistoryDrawer'),
  { ssr: false }
);
const MemberRewardAdjustmentDialog = dynamic(
  () => import('./VenueRewardsModals').then((m) => m.MemberRewardAdjustmentDialog),
  { ssr: false }
);

// The shared satin key, the same control Membership Plans uses beside this panel.
const buttonStyle = 'sd-button';

async function loadRewards(path, options) {
  const res = await commanderFetch(path, options);
  const json = await readJson(res);
  const payload = apiData(json);
  if (!res.ok || !json?.success || !payload) {
    throw new Error(apiError(json, 'Could Not Verify Venue Rewards'));
  }
  return payload;
}

function useRewardResource(path) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const generation = useRef(0);
  const read = useCallback(async () => {
    const id = ++generation.current;
    setError(null);
    try {
      const next = await loadRewards(path);
      if (generation.current === id) setData(next);
    } catch (err) {
      if (generation.current === id) setError(err.message || 'Could Not Load Venue Rewards');
    }
  }, [path]);
  useEffect(() => {
    read();
    return () => { generation.current += 1; };
  }, [read]);
  return { data, setData, error, read };
}

function isRewardsConfigured(data) {
  if (!data) return false;
  if (typeof data.configured === 'boolean') return data.configured;
  return Boolean(data.rules?.revision || data.rules?.enabled);
}

export function VenueRewardRules({
  venueId,
  venueName = '',
  hideUntilConfigured = false,
  onStatusChange = null,
}) {
  const path = `/api/commander/memberships/rewards?venue_id=${encodeURIComponent(venueId)}`;
  const { data, setData, error, read } = useRewardResource(path);
  const [draft, setDraft] = useState(null);
  const [settingUp, setSettingUp] = useState(false);
  const [feedback, setFeedback] = useState(null);
  const [saving, setSaving] = useState(false);
  const [analytics, setAnalytics] = useState(null);
  const [showPoster, setShowPoster] = useState(false);
  const [showPreview, setShowPreview] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [copiedLookup, setCopiedLookup] = useState(false);
  const copyTimerRef = useRef(null);

  useEffect(() => () => {
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
  }, []);

  const configured = isRewardsConfigured(data);
  const activeOnPlans = Boolean(configured && data?.rules?.enabled);
  const active = draft || data?.rules;
  const candidateValidated = useMemo(
    () => (draft ? parseRewardRules(buildRewardRulesPayload(draft)) : null),
    [draft]
  );

  useEffect(() => {
    if (typeof onStatusChange === 'function') {
      onStatusChange(activeOnPlans);
    }
  }, [onStatusChange, activeOnPlans]);

  // Load live tier distribution & "Almost Next Tier" retention alerts when configured.
  useEffect(() => {
    if (!venueId || !configured) {
      setAnalytics(null);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const res = await commanderFetch(`/api/commander/memberships/rewards-analytics?venue_id=${encodeURIComponent(venueId)}`);
        const json = await readJson(res);
        if (!cancelled && res.ok && json?.success && json.data) {
          setAnalytics(json.data);
        }
      } catch { /* non-fatal */ }
    })();
    return () => { cancelled = true; };
  }, [venueId, configured, data?.rules?.revision]);

  // On Membership Plans, hide the entire Earned Venue Rewards section until
  // the owner has explicitly set up and enabled a rewards program.
  if (hideUntilConfigured) {
    if (!data) return null;
    if (!activeOnPlans && !draft) return null;
  }

  function startSetup() {
    setFeedback(null);
    setSettingUp(true);
    setDraft({
      ...buildRewardRulesFromTemplate('classic_club'),
      revision: data?.rules?.revision ?? null,
    });
  }

  function cancelEdits() {
    setDraft(null);
    setSettingUp(false);
    setFeedback(null);
    read();
  }

  async function commitSave() {
    if (!draft || saving) return;
    const payload = buildRewardRulesPayload(draft);
    const validated = parseRewardRules(payload);
    if (!validated) {
      setFeedback({
        message: 'Enter A Valid Program Name, Tier Names, Hourly Rate, And Increasing Tier Thresholds',
        error: true,
      });
      return;
    }

    setSaving(true);
    setFeedback(null);
    try {
      const result = await loadRewards(path, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...validated,
          expected_revision: draft.revision ?? data?.rules?.revision ?? null,
        }),
      });
      setData(result);
      setDraft(null);
      setSettingUp(false);
      setShowPreview(false);
      setFeedback({ message: 'Rewards Rules Saved' });
      broadcastChange('settings');
    } catch (err) {
      setFeedback({ message: err.message || 'Could Not Save Rewards Rules', error: true });
    } finally {
      setSaving(false);
    }
  }

  async function save(event) {
    event.preventDefault();
    await commitSave();
  }

  function handleCopyLookupLink() {
    const origin = typeof window !== 'undefined' ? window.location.origin : '';
    const url = `${origin}/commander/rewards/${encodeURIComponent(String(venueId))}`;
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
      setFeedback({ message: 'Clipboard Access Is Unavailable In This Browser', error: true });
      return;
    }
    navigator.clipboard.writeText(url)
      .then(() => {
        setCopiedLookup(true);
        if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
        copyTimerRef.current = setTimeout(() => setCopiedLookup(false), 2500);
      })
      .catch(() => {
        setFeedback({ message: 'Could Not Copy Member Lookup Link', error: true });
      });
  }

  const headingTitle = active?.program_name && configured
    ? active.program_name
    : 'Earned Venue Rewards';
  const disablingWithTieredMembers = Boolean(
    configured
    && data?.rules?.enabled === true
    && draft
    && draft.enabled === false
    && Number(analytics?.tiered_member_count || 0) > 0
  );
  const activeTierFields = getActiveRewardTierFields(active?.tier_count || 4);

  return (
    <section className="sd-panel mb-4 space-y-3 p-4" aria-label="Earned Venue Rewards">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="text-lg font-bold text-white">{headingTitle}</h2>
          {configured && (
            <span className="rounded-full border border-[#445E77] bg-[#132A42] px-2.5 py-0.5 text-xs font-semibold text-[#F2F7FF]">
              {active?.enabled ? 'Active Program' : 'Disabled'}
            </span>
          )}
        </div>
        {configured && (
          <SatinButton
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => setShowHistory(true)}
            className="inline-flex items-center gap-1.5 text-xs font-semibold"
            data-testid="rewards-history-open"
          >
            <History className="h-3.5 w-3.5" aria-hidden="true" />
            History
          </SatinButton>
        )}
        {configured && active?.enabled && (
          <div className="flex flex-wrap items-center gap-2">
            <SatinButton
              type="button"
              variant="secondary"
              size="sm"
              onClick={handleCopyLookupLink}
              className="inline-flex items-center gap-1.5 text-xs font-semibold"
            >
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              {copiedLookup ? 'Check-Rewards Link Copied' : 'Copy Member Lookup Link'}
            </SatinButton>
            <SatinButton
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setShowPoster(true)}
              className="inline-flex items-center gap-1.5 text-xs font-semibold"
            >
              <Printer className="h-3.5 w-3.5" aria-hidden="true" />
              Print Lobby Poster
            </SatinButton>
          </div>
        )}
      </div>

      {error && (
        <div role="alert" className="space-x-2">
          <span>{error}</span>
          <button type="button" className={buttonStyle} onClick={read}>Retry</button>
        </div>
      )}

      {!data && !error && <p role="status">Loading Rewards Rules</p>}

      {data && !configured && !settingUp && (
        <div className="space-y-3">
          <p className="text-sm text-[#BDD0E2]">
            Earned Venue Rewards Is Not Set Up Yet And Is Hidden From Your Membership Plans Page. Choose From 5 Pre-Made Templates And Customize Every Tier, Rate, And Perk Whenever You Are Ready.
          </p>
          {data.can_edit && (
            <SatinButton variant="primary" type="button" onClick={startSetup}>
              Set Up Earned Rewards Program
            </SatinButton>
          )}
        </div>
      )}

      {data && (configured || settingUp) && active && (
        <>
          <p className="text-sm text-[#BDD0E2]">
            Players Earn Points For Completed, Member-Linked Play At This Venue. Changes To Rates Or Thresholds Recalculate Active Period Points And Member Tier Status. A Single Sitting Never Counts For Longer Than The Limit Set Here.
          </p>

          {/* Live Tier Distribution & Almost-Next-Tier Retention Alerts */}
          {configured && analytics && (
            <div className="rounded-xl border border-[#35506B] bg-[#071420] p-3.5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
                  <Users className="h-4 w-4" aria-hidden="true" />
                  Live Tier Distribution ({Number(analytics.total_members || 0).toLocaleString()} Members)
                </span>
                <span className="text-xs text-[#9FB3C8]">
                  {Number(analytics.tiered_member_count || 0).toLocaleString()} Earned Tier Members
                </span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                {activeTierFields.map((f) => (
                  <div key={f.tier} className="rounded-lg bg-[#0A1829] border border-[#2A4560] px-2.5 py-2 text-center">
                    <p className="text-base font-bold text-white">
                      {Number(analytics.current_distribution?.[f.tier] || 0).toLocaleString()}
                    </p>
                    <p className="text-[11px] text-[#BDD0E2] truncate">{active[f.labelKey] || f.defaultLabel}</p>
                  </div>
                ))}
              </div>
              {Array.isArray(analytics.almost_next_tier) && analytics.almost_next_tier.length > 0 && (
                <div className="pt-2 border-t border-[#1E3A5F] space-y-1.5">
                  <p className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF] inline-flex items-center gap-1.5">
                    <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                    Almost Next Tier (Within 2 Hours Of Play)
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                    {analytics.almost_next_tier.slice(0, 6).map((m) => (
                      <Link
                        key={m.member_id}
                        href={`/commander/members/${encodeURIComponent(m.member_id)}`}
                        className="flex items-center justify-between gap-2 rounded-lg bg-[#0A1829] border border-[#2A4560] px-2.5 py-1.5 text-xs hover:border-[#1054AE]"
                      >
                        <span className="font-semibold text-white truncate">
                          {`${m.first_name || ''} ${m.last_name || ''}`.trim() || m.member_number || 'Member'}
                        </span>
                        <span className="text-[#BDD0E2] whitespace-nowrap">
                          {Number(m.points_to_next || 0)} Pts (~{Number(m.hours_to_next || 0)}h) → {m.next_tier_label}
                        </span>
                      </Link>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {disablingWithTieredMembers && (
            <div
              role="alert"
              className="rounded-lg border border-[#EF4444]/50 bg-[#2A0A0A] px-3.5 py-2.5 text-xs text-[#FCA5A5] flex items-start gap-2"
            >
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>
                Disabling Earned Rewards Will Pause Automated Tier Perks And Hide The Program For {Number(analytics.tiered_member_count).toLocaleString()} Active Tiered Members. Their Tracked Play History Remains Preserved.
              </span>
            </div>
          )}

          <form onSubmit={save} className="space-y-4">
            <fieldset disabled={saving || !data.can_edit} className="space-y-3">
              <RewardProgramCustomizer
                rules={active}
                disabled={saving || !data.can_edit}
                showEnableToggle={true}
                onChange={(next) => setDraft({ ...next, revision: active.revision ?? data?.rules?.revision ?? null })}
              />
            </fieldset>
            {data.can_edit && (
              <div className="flex flex-wrap gap-2">
                <button type="submit" disabled={!draft || saving} className="sd-button sd-primary">
                  {saving ? 'Saving Rewards' : 'Save Rewards Rules'}
                </button>
                {draft && configured && candidateValidated && (
                  <button
                    type="button"
                    disabled={saving}
                    className={buttonStyle}
                    onClick={() => setShowPreview(true)}
                  >
                    <TrendingUp className="inline h-3.5 w-3.5 mr-1" aria-hidden="true" />
                    Preview Member Impact
                  </button>
                )}
                {(draft || settingUp) && (
                  <button type="button" disabled={saving} className={buttonStyle} onClick={cancelEdits}>
                    Discard And Reload
                  </button>
                )}
              </div>
            )}
          </form>
        </>
      )}

      {feedback && <p role={feedback.error ? 'alert' : 'status'}>{feedback.message}</p>}

      {showPoster && (
        <RewardsPosterDialog
          open={showPoster}
          onClose={() => setShowPoster(false)}
          venueId={venueId}
          venueName={venueName}
          rules={active}
        />
      )}

      {showHistory && (
        <RewardRuleHistoryDrawer
          venueId={venueId}
          expectedRevision={data?.rules?.revision || null}
          onClose={() => setShowHistory(false)}
          onRestored={(rules) => {
            if (rules) setData((prev) => ({ ...(prev || {}), configured: true, rules }));
            setDraft(null);
            setSettingUp(false);
            setFeedback({ message: 'Rewards Rules Restored' });
            broadcastChange('settings');
          }}
        />
      )}

      {showPreview && candidateValidated && (
        <RewardsImpactPreviewDialog
          open={showPreview}
          onClose={() => setShowPreview(false)}
          venueId={venueId}
          candidateRules={candidateValidated}
          onConfirmSave={commitSave}
          saving={saving}
        />
      )}
    </section>
  );
}

function TierProgress({ points, remaining, nextTier, accentColor }) {
  const goal = points + remaining;
  const percent = goal > 0 ? Math.max(0, Math.min(100, Math.round((points / goal) * 100))) : 0;
  return (
    <div
      role="progressbar"
      aria-label={`Progress To ${nextTier}`}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      className="h-3 overflow-hidden rounded-full bg-[#040D18]"
      style={{ boxShadow: 'var(--sd-field-depth)' }}
    >
      <div
        className="h-full rounded-full"
        style={{ width: `${percent}%`, background: accentColor || 'var(--sd-cobalt)' }}
      />
    </div>
  );
}

export function MemberPlayRewards({ venueId, memberId, onChanged = null }) {
  const path = `/api/commander/memberships/rewards?venue_id=${encodeURIComponent(venueId)}&member_id=${encodeURIComponent(memberId)}`;
  const { data, error, read } = useRewardResource(path);
  const [showAdjustModal, setShowAdjustModal] = useState(false);
  const [dismissingEvent, setDismissingEvent] = useState(false);
  const [actionError, setActionError] = useState('');

  // Stay hidden on member profiles when the venue has never set up Earned Rewards.
  if (data && data.configured === false) return null;

  const displayTier = data?.tier_label || data?.tier || 'Standard';
  const displayNextTier = data?.next_tier_label || data?.next_tier || null;
  const title = data?.program_name || 'Earned Venue Rewards';
  const tierLabelFor = (tierKey) => (
    (data?.tier_labels && data.tier_labels[tierKey])
    || (tierKey === 'Tier5' ? 'Tier 5 (Elite)' : tierKey)
  );

  async function handleDismissMilestone(eventId) {
    if (!eventId || dismissingEvent) return;
    setDismissingEvent(true);
    setActionError('');
    try {
      const res = await commanderFetch(`/api/commander/memberships/rewards?venue_id=${encodeURIComponent(venueId)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'acknowledge_tier_event', event_id: eventId }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        setActionError(apiError(json, 'Could Not Dismiss Tier Milestone'));
        return;
      }
      await read();
      broadcastChange('members');
      if (typeof onChanged === 'function') onChanged();
    } catch {
      setActionError('Network Error Dismissing Tier Milestone');
    } finally {
      setDismissingEvent(false);
    }
  }

  return (
    <section className="sd-panel space-y-3 p-4" aria-label="Earned Venue Rewards">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-bold text-white">{title}</h3>
        {data?.enabled && data?.can_adjust && (
          <SatinButton
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => setShowAdjustModal(true)}
            className="inline-flex items-center gap-1.5 text-xs font-semibold"
          >
            <Award className="h-3.5 w-3.5" aria-hidden="true" />
            Bonus Points / Status Match
          </SatinButton>
        )}
      </div>

      {data?.enabled && data?.recent_tier_up && (
        <div
          role="status"
          data-testid="member-tier-up-banner"
          className="rounded-lg border border-[#1054AE] bg-[#1054AE]/20 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
        >
          <span className="inline-flex items-center gap-1.5 font-semibold text-white">
            <Sparkles className="h-4 w-4 text-[#F2F7FF]" aria-hidden="true" />
            New Tier Milestone Reached: {data.recent_tier_up.new_tier_label || displayTier}
          </span>
          <SatinButton
            type="button"
            variant="secondary"
            size="sm"
            disabled={dismissingEvent}
            onClick={() => handleDismissMilestone(data.recent_tier_up.id)}
            className="text-xs px-2.5 py-1"
          >
            Dismiss
          </SatinButton>
        </div>
      )}

      {actionError && (
        <p role="alert" className="text-xs font-semibold text-[#FCA5A5]">{actionError}</p>
      )}

      {error ? (
        <div role="alert" className="space-x-2">
          <span>{error}</span>
          <button type="button" className={buttonStyle} onClick={read}>Retry</button>
        </div>
      ) : !data ? (
        <p role="status">Loading Play Rewards</p>
      ) : !data.enabled ? (
        <p>Earned Rewards Are Disabled At This Venue.</p>
      ) : (
        <div className="space-y-3 text-sm">
          <div className="flex flex-wrap items-center gap-4">
            <ol aria-label="Earned Tier" className="w-48">
              <TierPlate
                tier={data.tier}
                label={displayTier}
                detail={`${Number(data.points).toLocaleString()} Points`}
                perk={data.tier_perk || ''}
                accentColor={data.tier_color}
              />
            </ol>
            <div className="space-y-1">
              <p>{Number(data.hours).toLocaleString()} Tracked Play Hours</p>
              {(Number(data.tournament_points || 0) > 0 || Number(data.bonus_points || 0) !== 0) && (
                <p className="text-xs text-[#9FB3C8]">
                  Play: {Number(data.play_points || 0).toLocaleString()} Pts
                  {Number(data.tournament_points || 0) > 0 ? ` · Tournaments: +${Number(data.tournament_points).toLocaleString()} Pts` : ''}
                  {Number(data.bonus_points || 0) !== 0 ? ` · Bonus/Import: ${Number(data.bonus_points) >= 0 ? '+' : ''}${Number(data.bonus_points).toLocaleString()} Pts` : ''}
                </p>
              )}
              {data.status_match_tier && (
                <p className="text-xs font-semibold text-[#F2F7FF]">
                  Active VIP Status Match Floor: {tierLabelFor(data.status_match_tier)}
                </p>
              )}
              <div className="flex flex-wrap gap-1.5 pt-0.5">
                {Number(data.comp_multiplier || 1) > 1 && (
                  <span className="rounded-full bg-[#132A42] border border-[#445E77] px-2 py-0.5 text-[11px] font-semibold text-[#F2F7FF]">
                    {Number(data.comp_multiplier)}x Comp Rate
                  </span>
                )}
                {Number(data.seat_fee_discount_pct || 0) > 0 && (
                  <span className="rounded-full bg-[#132A42] border border-[#445E77] px-2 py-0.5 text-[11px] font-semibold text-[#F2F7FF]">
                    {Number(data.seat_fee_discount_pct)}% Off Seat Fee
                  </span>
                )}
                {data.priority_waitlist && (
                  <span className="rounded-full bg-[#132A42] border border-[#445E77] px-2 py-0.5 text-[11px] font-semibold text-[#F2F7FF]">
                    Priority Waitlist
                  </span>
                )}
              </div>
              {displayNextTier && (
                <p className="font-semibold text-[#F2F7FF]">
                  {Number(data.points_to_next).toLocaleString()} Points
                  {Number(data.hours_to_next || 0) > 0 ? ` (~${Number(data.hours_to_next)} Hrs)` : ''} To {displayNextTier}
                </p>
              )}
            </div>
          </div>
          {displayNextTier && (
            <TierProgress
              points={Number(data.points)}
              remaining={Number(data.points_to_next)}
              nextTier={displayNextTier}
              accentColor={data.tier_color}
            />
          )}
          {Array.isArray(data.recent_adjustments) && data.recent_adjustments.length > 0 && (
            <div className="pt-2 border-t border-[#1E3A5F] space-y-1">
              <p className="text-xs font-bold uppercase tracking-wider text-[#9FB3C8]">
                Recent Adjustments &amp; Status Matches
              </p>
              <ul className="space-y-1 text-xs text-[#BDD0E2]">
                {data.recent_adjustments.slice(0, 4).map((adj) => (
                  <li key={adj.id} className="flex flex-wrap justify-between gap-2">
                    <span>
                      {adj.floor_tier ? `Status Match: ${tierLabelFor(adj.floor_tier)}` : `${adj.points_delta >= 0 ? '+' : ''}${Number(adj.points_delta).toLocaleString()} Pts`}
                      {adj.reason ? ` · ${adj.reason}` : ''}
                    </span>
                    <span className="text-[#9FB3C8]">{adj.created_by_name || 'Staff'}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {showAdjustModal && (
        <MemberRewardAdjustmentDialog
          open={showAdjustModal}
          onClose={() => setShowAdjustModal(false)}
          venueId={venueId}
          memberId={memberId}
          tierCount={data?.tier_count || 4}
          requiresManagerPin={Boolean(data?.requires_manager_pin)}
          tierLabels={data?.tier_labels || null}
          onSaved={() => {
            read();
            broadcastChange('members');
            if (typeof onChanged === 'function') onChanged();
          }}
        />
      )}
    </section>
  );
}
