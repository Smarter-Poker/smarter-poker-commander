/**
 * Player Milestone Rewards & Win-Back Policy Panel (Phase 5)
 *
 * Wired to GET / PUT /api/commander/promotions/milestones.
 * Allows Owners & Managers (`promotion.settings`) to configure visit milestones,
 * monthly hours tiers, birthday comp bonus, and automatic front-desk win-back
 * offer redemption, and displays recent milestone awards & win-back redemptions
 * for authorized staff (`promotions.now`).
 */
import { useState, useEffect, useCallback } from 'react';
import {
  Award,
  Gift,
  Plus,
  Trash2,
  Save,
  RefreshCw,
  Loader2,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Sparkles,
} from 'lucide-react';
import { SatinButton, SatinChip, SatinPanel } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiError, apiFailed, asArray, asNumber, asObject, readJson } from '../../../lib/commander/apiShape';
import { canDo, reasonFor } from '../../../lib/commander/promotionRoles';

const EMPTY_POLICY = {
  enabled: false,
  visit_milestones: [
    { visits: 10, comp: 10 },
    { visits: 25, comp: 25 },
    { visits: 50, comp: 50 },
    { visits: 100, comp: 100 },
  ],
  monthly_hours_tiers: [
    { hours: 40, comp: 25 },
    { hours: 100, comp: 75 },
  ],
  birthday_comp_amount: 25,
  auto_redeem_winback: true,
};

function formatMoney(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '$0.00';
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function formatWhen(iso) {
  if (!iso) return '--';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '--';
  return d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

export default function MilestoneRewardsPanel({ venueId, staff, onNotify }) {
  const canView = staff ? canDo(staff, 'promotions.now') : true;
  const canEdit = staff ? canDo(staff, 'promotion.settings') : true;

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [noticeMsg, setNoticeMsg] = useState('');
  const [policy, setPolicy] = useState(EMPTY_POLICY);
  const [recentAwards, setRecentAwards] = useState([]);
  const [recentWinbacks, setRecentWinbacks] = useState([]);

  const loadPolicy = useCallback(async (signal) => {
    if (!venueId || !canView) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setErrorMsg('');
    try {
      const res = await commanderFetch(
        `/api/commander/promotions/milestones?venue_id=${encodeURIComponent(venueId)}`,
        signal ? { signal } : {}
      );
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (apiFailed(res, json)) {
        setErrorMsg(apiError(res, json, 'Milestone Rewards Policy'));
        return;
      }
      const data = asObject(apiData(json));
      const p = asObject(data.policy);
      setPolicy({
        enabled: Boolean(p.enabled),
        visit_milestones: asArray(p.visit_milestones).map((t) => ({
          visits: asNumber(t.visits, 10),
          comp: asNumber(t.comp, 10),
        })),
        monthly_hours_tiers: asArray(p.monthly_hours_tiers).map((t) => ({
          hours: asNumber(t.hours, 40),
          comp: asNumber(t.comp, 25),
        })),
        birthday_comp_amount: asNumber(p.birthday_comp_amount, 0),
        auto_redeem_winback: p.auto_redeem_winback !== false,
      });
      setRecentAwards(asArray(data.recent_milestone_awards));
      setRecentWinbacks(asArray(data.recent_winback_redemptions));
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setErrorMsg('Unable To Load Milestone Rewards Policy');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [venueId, canView]);

  useEffect(() => {
    const controller = new AbortController();
    loadPolicy(controller.signal);
    return () => controller.abort();
  }, [loadPolicy]);

  const handleSave = async () => {
    if (!venueId || !canEdit || saving) return;
    setSaving(true);
    setErrorMsg('');
    setNoticeMsg('');
    try {
      const payload = {
        venue_id: venueId,
        enabled: Boolean(policy.enabled),
        auto_redeem_winback: Boolean(policy.auto_redeem_winback),
        birthday_comp_amount: Math.max(0, Number(policy.birthday_comp_amount) || 0),
        visit_milestones: (policy.visit_milestones || []).map((t) => ({
          visits: Math.max(1, Math.round(Number(t.visits) || 0)),
          comp: Math.max(0, Number(t.comp) || 0),
        })),
        monthly_hours_tiers: (policy.monthly_hours_tiers || []).map((t) => ({
          hours: Math.max(1, Number(t.hours) || 0),
          comp: Math.max(0, Number(t.comp) || 0),
        })),
      };
      const res = await commanderFetch('/api/commander/promotions/milestones', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        const msg = apiError(res, json, 'Save Milestone Rewards Policy');
        setErrorMsg(msg);
        onNotify?.({ type: 'error', text: msg });
        return;
      }
      const okMsg = json?.message || 'Milestone Rewards Policy Saved';
      setNoticeMsg(okMsg);
      onNotify?.({ type: 'success', text: okMsg });
      await loadPolicy();
    } catch {
      const msg = 'Unable To Save Milestone Rewards Policy';
      setErrorMsg(msg);
      onNotify?.({ type: 'error', text: msg });
    } finally {
      setSaving(false);
    }
  };

  const updateVisitTier = (idx, field, val) => {
    setPolicy((prev) => ({
      ...prev,
      visit_milestones: prev.visit_milestones.map((t, i) => (i === idx ? { ...t, [field]: val } : t)),
    }));
  };

  const addVisitTier = () => {
    setPolicy((prev) => ({
      ...prev,
      visit_milestones: [...prev.visit_milestones, { visits: 20, comp: 20 }],
    }));
  };

  const removeVisitTier = (idx) => {
    setPolicy((prev) => ({
      ...prev,
      visit_milestones: prev.visit_milestones.filter((_, i) => i !== idx),
    }));
  };

  const updateHoursTier = (idx, field, val) => {
    setPolicy((prev) => ({
      ...prev,
      monthly_hours_tiers: prev.monthly_hours_tiers.map((t, i) => (i === idx ? { ...t, [field]: val } : t)),
    }));
  };

  const addHoursTier = () => {
    setPolicy((prev) => ({
      ...prev,
      monthly_hours_tiers: [...prev.monthly_hours_tiers, { hours: 60, comp: 50 }],
    }));
  };

  const removeHoursTier = (idx) => {
    setPolicy((prev) => ({
      ...prev,
      monthly_hours_tiers: prev.monthly_hours_tiers.filter((_, i) => i !== idx),
    }));
  };

  if (!venueId || !canView) return null;

  return (
    <SatinPanel
      as="section"
      depth="raised"
      aria-label="Player Milestone Rewards"
      data-testid="milestone-rewards-panel"
      className="rounded-xl overflow-hidden text-[#F2F7FF]"
    >
      <div className="px-4 py-3.5 bg-[#0D192E] border-b border-[#445E77] flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="w-8 h-8 rounded-lg bg-[#0A1829] border border-[#1054AE] flex items-center justify-center shrink-0">
            <Award className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h3 className="text-sm font-bold text-[#FFFFFF] truncate">Player Milestones &amp; Win-Back Rewards</h3>
            <p className="text-xs text-[#BDD0E2]">
              Automated Visit Milestones, Monthly Hours Tiers, Birthday Bonus, And Front-Desk Win-Back Attribution
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={() => loadPolicy()}
            disabled={loading}
            aria-label="Refresh Milestone Policy"
            className="min-h-[44px] px-3 py-2 text-xs font-semibold inline-flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>Refresh</span>
          </SatinButton>
          {canEdit && (
            <SatinButton
              variant="primary"
              size="sm"
              onClick={handleSave}
              disabled={saving || loading}
              data-testid="milestone-save-btn"
              className="min-h-[44px] px-3.5 py-2 text-xs font-bold inline-flex items-center gap-1.5"
            >
              {saving ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Save className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              <span>Save Policy</span>
            </SatinButton>
          )}
        </div>
      </div>

      <div className="p-4 space-y-4">
        {errorMsg && (
          <div role="alert" className="p-3 rounded-lg bg-[#2A0A0A] border border-[#DC2626] flex items-center gap-2 text-xs text-[#FCA5A5]">
            <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{errorMsg}</span>
          </div>
        )}

        {noticeMsg && (
          <div role="status" className="p-3 rounded-lg bg-[#0D192E] border border-[#1054AE] flex items-center gap-2 text-xs text-[#F2F7FF]">
            <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{noticeMsg}</span>
          </div>
        )}

        {loading ? (
          <div className="py-8 flex flex-col items-center justify-center gap-2 text-[#BDD0E2]">
            <Loader2 className="w-6 h-6 animate-spin" aria-hidden="true" />
            <span className="text-xs font-semibold">Loading Milestone Policy...</span>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <SatinPanel depth="inset" className="rounded-lg p-3.5 flex items-center justify-between gap-2">
                <div>
                  <p className="text-xs font-bold text-[#FFFFFF]">Milestone Rewards Engine</p>
                  <p className="text-[11px] text-[#9FB3C8]">Award Comps Automatically At Check-In</p>
                </div>
                <SatinChip
                  selected={policy.enabled}
                  disabled={!canEdit}
                  title={canEdit ? undefined : reasonFor('promotion.settings')}
                  onClick={() => setPolicy((prev) => ({ ...prev, enabled: !prev.enabled }))}
                  data-testid="milestone-enabled-toggle"
                  className="min-h-[44px] px-3 text-xs font-bold"
                >
                  {policy.enabled ? 'Enabled' : 'Disabled'}
                </SatinChip>
              </SatinPanel>

              <SatinPanel depth="inset" className="rounded-lg p-3.5 flex items-center justify-between gap-2">
                <div>
                  <p className="text-xs font-bold text-[#FFFFFF]">Auto-Redeem Win-Back</p>
                  <p className="text-[11px] text-[#9FB3C8]">Attribute 14-Day Return Campaigns</p>
                </div>
                <SatinChip
                  selected={policy.auto_redeem_winback}
                  disabled={!canEdit}
                  title={canEdit ? undefined : reasonFor('promotion.settings')}
                  onClick={() => setPolicy((prev) => ({ ...prev, auto_redeem_winback: !prev.auto_redeem_winback }))}
                  data-testid="milestone-winback-toggle"
                  className="min-h-[44px] px-3 text-xs font-bold"
                >
                  {policy.auto_redeem_winback ? 'Active' : 'Off'}
                </SatinChip>
              </SatinPanel>

              <SatinPanel depth="inset" className="rounded-lg p-3.5 space-y-1.5">
                <label htmlFor="milestone-birthday-comp" className="block text-xs font-bold text-[#FFFFFF]">
                  Birthday Comp Bonus ($)
                </label>
                <input
                  id="milestone-birthday-comp"
                  type="number"
                  min="0"
                  max="500"
                  step="1"
                  disabled={!canEdit}
                  value={policy.birthday_comp_amount}
                  onChange={(e) => setPolicy((prev) => ({ ...prev, birthday_comp_amount: e.target.value }))}
                  className="w-full min-h-[44px] px-3 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-sm font-semibold text-[#FFFFFF] disabled:opacity-60"
                />
              </SatinPanel>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <SatinPanel depth="inset" className="rounded-lg p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <Gift className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
                    <h4 className="text-xs font-bold uppercase tracking-wider text-[#FFFFFF]">Visit Milestones</h4>
                  </div>
                  {canEdit && policy.visit_milestones.length < 10 && (
                    <SatinButton
                      variant="secondary"
                      size="sm"
                      onClick={addVisitTier}
                      className="min-h-[44px] sm:min-h-[36px] px-2.5 text-xs font-semibold inline-flex items-center gap-1"
                    >
                      <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                      Add Tier
                    </SatinButton>
                  )}
                </div>
                {policy.visit_milestones.length === 0 ? (
                  <p className="text-xs text-[#9FB3C8]">No Visit Tiers Configured.</p>
                ) : (
                  <div className="space-y-2">
                    {policy.visit_milestones.map((tier, idx) => (
                      <div key={`visit-${idx}`} className="flex items-center gap-2">
                        <label className="flex-1 text-[11px] text-[#BDD0E2]">
                          Visits
                          <input
                            type="number"
                            min="1"
                            max="10000"
                            disabled={!canEdit}
                            value={tier.visits}
                            onChange={(e) => updateVisitTier(idx, 'visits', e.target.value)}
                            className="mt-0.5 w-full min-h-[40px] px-2.5 py-1.5 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-semibold text-[#FFFFFF] disabled:opacity-60"
                          />
                        </label>
                        <label className="flex-1 text-[11px] text-[#BDD0E2]">
                          Comp ($)
                          <input
                            type="number"
                            min="0"
                            max="500"
                            step="1"
                            disabled={!canEdit}
                            value={tier.comp}
                            onChange={(e) => updateVisitTier(idx, 'comp', e.target.value)}
                            className="mt-0.5 w-full min-h-[40px] px-2.5 py-1.5 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-semibold text-[#FFFFFF] disabled:opacity-60"
                          />
                        </label>
                        {canEdit && (
                          <SatinButton
                            variant="danger"
                            size="sm"
                            aria-label="Remove Visit Tier"
                            onClick={() => removeVisitTier(idx)}
                            className="mt-4 min-h-[44px] sm:min-h-[40px] min-w-[40px] p-2"
                          >
                            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                          </SatinButton>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </SatinPanel>

              <SatinPanel depth="inset" className="rounded-lg p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <Clock className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
                    <h4 className="text-xs font-bold uppercase tracking-wider text-[#FFFFFF]">Monthly Hours Tiers</h4>
                  </div>
                  {canEdit && policy.monthly_hours_tiers.length < 10 && (
                    <SatinButton
                      variant="secondary"
                      size="sm"
                      onClick={addHoursTier}
                      className="min-h-[44px] sm:min-h-[36px] px-2.5 text-xs font-semibold inline-flex items-center gap-1"
                    >
                      <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                      Add Tier
                    </SatinButton>
                  )}
                </div>
                {policy.monthly_hours_tiers.length === 0 ? (
                  <p className="text-xs text-[#9FB3C8]">No Monthly Hours Tiers Configured.</p>
                ) : (
                  <div className="space-y-2">
                    {policy.monthly_hours_tiers.map((tier, idx) => (
                      <div key={`hours-${idx}`} className="flex items-center gap-2">
                        <label className="flex-1 text-[11px] text-[#BDD0E2]">
                          Hours / Month
                          <input
                            type="number"
                            min="1"
                            max="744"
                            disabled={!canEdit}
                            value={tier.hours}
                            onChange={(e) => updateHoursTier(idx, 'hours', e.target.value)}
                            className="mt-0.5 w-full min-h-[40px] px-2.5 py-1.5 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-semibold text-[#FFFFFF] disabled:opacity-60"
                          />
                        </label>
                        <label className="flex-1 text-[11px] text-[#BDD0E2]">
                          Comp ($)
                          <input
                            type="number"
                            min="0"
                            max="500"
                            step="1"
                            disabled={!canEdit}
                            value={tier.comp}
                            onChange={(e) => updateHoursTier(idx, 'comp', e.target.value)}
                            className="mt-0.5 w-full min-h-[40px] px-2.5 py-1.5 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-semibold text-[#FFFFFF] disabled:opacity-60"
                          />
                        </label>
                        {canEdit && (
                          <SatinButton
                            variant="danger"
                            size="sm"
                            aria-label="Remove Hours Tier"
                            onClick={() => removeHoursTier(idx)}
                            className="mt-4 min-h-[44px] sm:min-h-[40px] min-w-[40px] p-2"
                          >
                            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                          </SatinButton>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </SatinPanel>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <SatinPanel depth="inset" className="rounded-lg p-3.5 space-y-2">
                <div className="flex items-center justify-between">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-[#FFFFFF]">
                    Recent Milestone Awards ({recentAwards.length})
                  </h4>
                  <Sparkles className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
                </div>
                {recentAwards.length === 0 ? (
                  <p className="text-xs text-[#9FB3C8]">No Automatic Milestone Awards Recorded Yet.</p>
                ) : (
                  <div className="space-y-1.5 max-h-52 overflow-y-auto">
                    {recentAwards.slice(0, 15).map((aw) => (
                      <div key={aw.id} className="p-2.5 rounded-lg bg-[#040D18] border border-[#2A4560] flex items-center justify-between gap-2 text-xs">
                        <div className="min-w-0">
                          <p className="font-semibold text-[#FFFFFF] truncate">{aw.reason || 'Milestone Reward'}</p>
                          <p className="text-[11px] text-[#9FB3C8]">{formatWhen(aw.created_at)}</p>
                        </div>
                        <span className="font-bold text-[#F2F7FF] shrink-0">{formatMoney(aw.amount)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </SatinPanel>

              <SatinPanel depth="inset" className="rounded-lg p-3.5 space-y-2">
                <div className="flex items-center justify-between">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-[#FFFFFF]">
                    Recent Win-Back Redemptions ({recentWinbacks.length})
                  </h4>
                  <CheckCircle2 className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
                </div>
                {recentWinbacks.length === 0 ? (
                  <p className="text-xs text-[#9FB3C8]">No Returning Win-Back Redemptions In The Last 30 Days.</p>
                ) : (
                  <div className="space-y-1.5 max-h-52 overflow-y-auto">
                    {recentWinbacks.slice(0, 15).map((wb) => (
                      <div key={wb.notification_id} className="p-2.5 rounded-lg bg-[#040D18] border border-[#2A4560] flex items-center justify-between gap-2 text-xs">
                        <div className="min-w-0">
                          <p className="font-semibold text-[#FFFFFF] truncate">{wb.player_name} - {wb.offer_title}</p>
                          <p className="text-[11px] text-[#9FB3C8]">
                            {wb.offer_code} · Returned {formatWhen(wb.returned_at)}
                          </p>
                        </div>
                        {wb.comp_amount > 0 && (
                          <span className="font-bold text-[#F2F7FF] shrink-0">{formatMoney(wb.comp_amount)}</span>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </SatinPanel>
            </div>
          </>
        )}
      </div>
    </SatinPanel>
  );
}
