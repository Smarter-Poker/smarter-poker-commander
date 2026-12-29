/**
 * Pilot Venue Management Page
 * /commander/admin/pilots
 *
 * Wave 5E fixes & upgrades:
 *  - Wrapped in CommanderLayout (keeping PageHelp + sr-only h1, without removed subtitle)
 *  - Fixed TX/NV state-code bug via explicit STATE_NAME_TO_CODE map + explicit region.code
 *  - Error state + LoadError retry, fixed onClick={() => fetchPilots()} + AbortController
 *  - Preserves null metrics (no false green checkmark when 0 active pilots or unmeasured metrics)
 *  - Full Edit (PATCH) + Delete (DELETE) controls in PilotDetailModal
 *  - Live telemetry badges (live_active_games, live_tables_count), persistent Readiness Checklist,
 *    Lock Admin button, hydration-safe week count via useClientNow, and grid-cols-2 sm:grid-cols-4.
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import SEOHead from '../../../src/components/seo/SEOHead';
import { useRouter } from 'next/router';
import {
  Building2, CheckCircle, XCircle, AlertTriangle, RefreshCw, Plus, MapPin,
  Calendar, Target, Award, Save, Trash2, Lock, Loader2, Activity,
} from 'lucide-react';
import CommanderLayout from '../../../src/components/commander/shared/CommanderLayout';
import CommanderMetricCard from '../../../src/components/commander/shared/CommanderMetricCard';
import LoadError from '../../../src/components/commander/shared/LoadError';
import { SatinButton, SatinDialog } from '../../../src/components/commander/shared/Satin';
import { useConfirmAction } from '../../../src/components/commander/shared/ConfirmModal';
import { getToken, getStaffSession } from '../../../src/lib/commander/clientAuth';
import { busEmit } from '../../../src/engine/EventBus';
import { commanderFetch, commanderFetchJSON } from '../../../src/lib/commander/commanderFetch';
import PageHelp from '../../../src/components/commander/shared/PageHelp';
import { formatDateKey, parseDateKey } from '../../../src/lib/commander/businessDate';
import useClientNow from '../../../src/hooks/useClientNow';
import { apiData, asArray } from '../../../src/lib/commander/apiShape';

const SUCCESS_CRITERIA = {
  uptime: { target: 95, label: 'Uptime', unit: '%' },
  tickets: { target: 5, label: 'Support Tickets/Week', unit: '', comparison: 'less' },
  staffSatisfaction: { target: 4.0, label: 'Staff Satisfaction', unit: '/5' },
  playerAdoption: { target: 50, label: 'Player Adoption', unit: '%' },
};

// Explicit 2-letter US state normalization map (fixes TX -> TE and NV -> NE bug!)
export const STATE_NAME_TO_CODE = {
  texas: 'TX',
  tx: 'TX',
  california: 'CA',
  ca: 'CA',
  nevada: 'NV',
  nv: 'NV',
  florida: 'FL',
  fl: 'FL',
};

export function normalizePilotStateCode(raw) {
  if (!raw || typeof raw !== 'string') return '';
  const cleaned = raw.trim();
  const mapped = STATE_NAME_TO_CODE[cleaned.toLowerCase()];
  if (mapped) return mapped;
  return cleaned.length === 2 ? cleaned.toUpperCase() : cleaned.slice(0, 2).toUpperCase();
}

const TARGET_REGIONS = [
  { id: 'tx-1', code: 'TX', region: 'Texas', target: 2, description: 'Texas Card Rooms' },
  { id: 'ca-1', code: 'CA', region: 'California', target: 1, description: 'California Card Room' },
  { id: 'nv-1', code: 'NV', region: 'Nevada', target: 1, description: 'Las Vegas Room' },
  { id: 'fl-1', code: 'FL', region: 'Florida', target: 1, description: 'Florida Room' },
];

const MANUAL_CHECKLIST_ITEMS = [
  { key: 'load_tests', label: 'Load Tests Pass', description: 'K6 Tests Complete With Passing Thresholds' },
  { key: 'security_audit', label: 'Security Audit Complete', description: 'All Security Checks Passing (90%+ Score)' },
  { key: 'error_monitoring', label: 'Error Monitoring Active', description: 'Server Logs And Health Metrics Reviewed' },
  { key: 'docs_complete', label: 'Documentation Complete', description: 'Staff Guide, Manager Guide, FAQ, Troubleshooting' },
  { key: 'onboarding_tested', label: 'Onboarding Flow Tested', description: 'Lead Capture And Pipeline Management Working' },
];

const CHECKLIST_STORAGE_KEY = 'commander_pilot_readiness_checklist_v1';

function averageNonNull(items, selector) {
  const vals = items
    .map(selector)
    .filter((v) => v !== null && v !== undefined && Number.isFinite(Number(v)))
    .map(Number);
  if (vals.length === 0) return null;
  return vals.reduce((sum, v) => sum + v, 0) / vals.length;
}

function AddPilotModal({ isOpen, onClose, onAdded }) {
  const [venues, setVenues] = useState([]);
  const [venueId, setVenueId] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!isOpen) return undefined;
    let cancelled = false;
    (async () => {
      try {
        const data = await commanderFetchJSON('/api/commander/admin/venues');
        if (!cancelled && data?.success) setVenues(asArray(apiData(data).venues));
      } catch (err) {
        console.warn('Load venues failed:', err);
      }
    })();
    return () => { cancelled = true; };
  }, [isOpen]);

  async function handleSubmit(e) {
    e.preventDefault();
    if (saving) return;
    if (!venueId) { setError('Select A Venue'); return; }
    setSaving(true);
    setError(null);
    try {
      const res = await commanderFetch('/api/commander/admin/pilots', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId, notes: notes.trim() || undefined }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.success) {
        setVenueId('');
        setNotes('');
        onAdded?.();
        onClose();
      } else {
        setError(typeof data?.error === 'string' ? data.error : (data?.error?.message || `Failed To Add Pilot (${res.status})`));
      }
    } catch {
      setError('Failed To Add Pilot. Please Try Again.');
    } finally {
      setSaving(false);
    }
  }

  if (!isOpen) return null;

  return (
    <SatinDialog
      id="admin-add-pilot"
      open
      onDismiss={() => { if (!saving) onClose(); }}
      disableEscape={saving}
      labelledBy="admin-add-pilot-title"
      sheetClassName="w-full max-w-md p-0"
    >
      <div className="flex items-center justify-between p-4 border-b border-[#445E77]">
        <h3 id="admin-add-pilot-title" className="text-lg font-semibold text-white">Add Pilot Venue</h3>
        <SatinButton variant="ghost" size="sm" disabled={saving} onClick={onClose} aria-label="Close Add Pilot Modal" className="min-h-[44px] sm:min-h-[36px] min-w-[36px] p-1">
          <XCircle className="w-5 h-5" />
        </SatinButton>
      </div>
      <form onSubmit={handleSubmit} className="p-4 space-y-4">
        {error && (
          <div className="p-3 bg-[#EF4444]/10 border border-[#EF4444]/20 rounded-lg text-[#FCA5A5] text-sm">
            {error}
          </div>
        )}
        <div>
          <label htmlFor="admin-add-pilot-venue" className="block text-sm text-[#BDD0E2] mb-2">Venue</label>
          {venues.length > 0 ? (
            <select id="admin-add-pilot-venue" value={venueId} onChange={(e) => setVenueId(e.target.value)} className="cmd-input w-full">
              <option value="">Select A Venue...</option>
              {venues.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}{v.city ? ` (${v.city}, ${v.state})` : ''}
                </option>
              ))}
            </select>
          ) : (
            <input
              id="admin-add-pilot-venue"
              type="text"
              value={venueId}
              onChange={(e) => setVenueId(e.target.value)}
              placeholder="Venue ID"
              className="cmd-input w-full"
            />
          )}
        </div>
        <div>
          <label htmlFor="admin-add-pilot-notes" className="block text-sm text-[#BDD0E2] mb-2">Notes (Optional)</label>
          <textarea
            id="admin-add-pilot-notes"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            rows={3}
            placeholder="Deployment Notes..."
            className="cmd-input w-full"
          />
        </div>
        <div className="flex gap-3">
          <SatinButton variant="secondary" disabled={saving} onClick={onClose} className="flex-1">Cancel</SatinButton>
          <SatinButton
            type="submit"
            variant="primary"
            disabled={saving || !venueId}
            className="flex-1 flex items-center justify-center gap-2"
          >
            {saving ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
            Add Pilot
          </SatinButton>
        </div>
      </form>
    </SatinDialog>
  );
}

export default function PilotVenuesPage() {
  useEffect(() => { busEmit.sessionStart('commander-admin-pilots'); }, []);
  const router = useRouter();
  const [now] = useClientNow({ intervalMs: 60000 });
  const { requestConfirm, ConfirmDialog } = useConfirmAction();

  const readVersion = useRef(0);
  const [pilots, setPilots] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showAddModal, setShowAddModal] = useState(false);
  const [selectedPilot, setSelectedPilot] = useState(null);
  const [checklist, setChecklist] = useState({});

  useEffect(() => {
    const token = getToken();
    const stored = getStaffSession();
    if (!token && !stored) {
      router.push('/commander/login').catch((e) => console.warn('[App] Handled promise rejection:', e?.message || e));
    }
    try {
      const saved = JSON.parse(localStorage.getItem(CHECKLIST_STORAGE_KEY) || '{}');
      if (saved && typeof saved === 'object') setChecklist(saved);
    } catch { /* ignore */ }
  }, [router]);

  const fetchPilots = useCallback(async ({ signal } = {}) => {
    const version = ++readVersion.current;
    setLoading(true);
    setError('');
    try {
      const data = await commanderFetchJSON(
        '/api/commander/admin/pilots',
        signal ? { signal } : {}
      );
      if (signal?.aborted || version !== readVersion.current) return;
      const rows = data?.pilots ?? apiData(data).pilots;
      if (data?.success && Array.isArray(rows)) {
        setPilots(rows);
      } else {
        const msg = typeof data?.error === 'string'
          ? data.error
          : (data?.error?.message || 'Failed To Load Pilot Venues');
        setError(msg);
      }
    } catch (err) {
      if (err?.name === 'AbortError' || signal?.aborted || version !== readVersion.current) return;
      console.warn('Failed to fetch pilots:', err);
      setError(err?.message || 'Failed To Load Pilot Venues');
    } finally {
      if (!signal?.aborted && version === readVersion.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetchPilots({ signal: controller.signal });
    return () => controller.abort();
  }, [fetchPilots]);

  function toggleChecklistItem(key) {
    setChecklist((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      try { localStorage.setItem(CHECKLIST_STORAGE_KEY, JSON.stringify(next)); } catch { /* ignore */ }
      return next;
    });
  }

  async function handleLockAdmin() {
    try {
      await commanderFetch('/api/commander/admin/pin-logout', { method: 'POST', credentials: 'include' });
    } catch { /* ignore */ }
    router.replace('/commander/dashboard');
  }

  const unavailable = loading ? 'Loading…' : error ? 'Unavailable' : '';
  const activePilots = pilots.filter((p) => p.status === 'active');
  const pilotsByRegion = { TX: 0, CA: 0, NV: 0, FL: 0 };
  for (const p of pilots) {
    const code = normalizePilotStateCode(p.state);
    if (code && pilotsByRegion[code] !== undefined) {
      pilotsByRegion[code] += 1;
    }
  }

  // Average ONLY non-null metrics across active pilots (P0 #3 & #4)
  const avgUptime = averageNonNull(activePilots, (p) => p.uptime_percentage);
  const avgTickets = averageNonNull(activePilots, (p) => p.support_tickets_count);
  const avgSatisfaction = averageNonNull(activePilots, (p) => p.staff_satisfaction_score);
  const avgAdoption = averageNonNull(activePilots, (p) => p.player_adoption_percentage);

  function getMetricStatus(metric, value) {
    if (unavailable || activePilots.length === 0 || value === null || value === undefined) return 'unknown';
    const criteria = SUCCESS_CRITERIA[metric];
    if (!criteria) return 'unknown';
    if (criteria.comparison === 'less') {
      return value <= criteria.target ? 'pass' : 'fail';
    }
    return value >= criteria.target ? 'pass' : 'fail';
  }

  const allMetricsPass =
    activePilots.length > 0 &&
    avgUptime !== null && avgUptime >= 95 &&
    avgTickets !== null && avgTickets <= 5 &&
    avgSatisfaction !== null && avgSatisfaction >= 4 &&
    avgAdoption !== null && avgAdoption >= 50;

  return (
    <CommanderLayout title="Pilot Venues" backHref="/commander/admin">
      <SEOHead
        title="Commander - Pilots"
        description="Club Commander Poker Room Management Tool."
        noindex={true}
      />

      <div className="cmd-page min-h-screen font-sans">
        {/* Controls Bar */}
        <div className="max-w-7xl mx-auto px-4 pt-5 pb-2 flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => fetchPilots()}
            className="cmd-btn min-h-[44px] px-3 flex items-center gap-2 text-sm"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => setShowAddModal(true)}
            className="cmd-btn cmd-btn-primary flex items-center gap-2 text-sm"
          >
            <Plus className="w-4 h-4" />
            Add Pilot
          </button>
          <SatinButton
            variant="danger"
            size="sm"
            onClick={handleLockAdmin}
            className="px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
          >
            <Lock className="w-3.5 h-3.5" />
            Lock Admin
          </SatinButton>
          <PageHelp
            title="Pilot Venues"
            summary="Track Each Pilot Venue Against The Success Criteria: Uptime, Tickets Per Week, Staff Satisfaction And Player Adoption. Add A Pilot To Start Tracking It."
          />
        </div>

        <div className="max-w-7xl mx-auto px-4 py-4 space-y-6">
          {error && <LoadError message={error} onRetry={() => fetchPilots()} />}

          {/* Success Criteria Overview */}
          <div className="cmd-panel p-6">
            <h2 className="font-semibold text-white mb-4 flex items-center gap-2">
              <Target className="w-5 h-5 text-[#F2F7FF]" />
              Success Criteria (Active Pilots Average)
            </h2>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              <MetricCard
                label="Uptime"
                value={unavailable || (avgUptime !== null ? avgUptime.toFixed(1) : 'Pending')}
                unit={!unavailable && avgUptime !== null ? '%' : ''}
                target={SUCCESS_CRITERIA.uptime.target}
                targetUnit="%"
                status={getMetricStatus('uptime', avgUptime)}
              />
              <MetricCard
                label="Tickets/Week"
                value={unavailable || (avgTickets !== null ? avgTickets.toFixed(1) : 'Pending')}
                unit=""
                target={`<= ${SUCCESS_CRITERIA.tickets.target}`}
                targetUnit=""
                status={getMetricStatus('tickets', avgTickets)}
              />
              <MetricCard
                label="Staff Satisfaction"
                value={unavailable || (avgSatisfaction !== null ? avgSatisfaction.toFixed(1) : 'Pending')}
                unit={!unavailable && avgSatisfaction !== null ? '/5' : ''}
                target={SUCCESS_CRITERIA.staffSatisfaction.target}
                targetUnit="/5"
                status={getMetricStatus('staffSatisfaction', avgSatisfaction)}
              />
              <MetricCard
                label="Player Adoption"
                value={unavailable || (avgAdoption !== null ? avgAdoption.toFixed(0) : 'Pending')}
                unit={!unavailable && avgAdoption !== null ? '%' : ''}
                target={SUCCESS_CRITERIA.playerAdoption.target}
                targetUnit="%"
                status={getMetricStatus('playerAdoption', avgAdoption)}
              />
            </div>
          </div>

          {/* Regional Progress (P0 #1: uses explicit region.code TX/CA/NV/FL) */}
          <div className="cmd-panel p-6">
            <h2 className="font-semibold text-white mb-4 flex items-center gap-2">
              <MapPin className="w-5 h-5 text-[#F2F7FF]" />
              Regional Deployment Progress
            </h2>
            {unavailable ? <p className="text-[#BDD0E2]">{unavailable}</p> : (
              <>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                  {TARGET_REGIONS.map((region) => {
                    const current = pilotsByRegion[region.code] || 0;
                    const progress = (current / region.target) * 100;
                    return (
                      <div key={region.id} className="bg-[#132A42] rounded-lg p-4 border border-[#445E77]/60">
                        <div className="flex items-center justify-between mb-2">
                          <span className="text-white font-medium">{region.region} ({region.code})</span>
                          <span className="text-sm text-[#BDD0E2]">
                            {current}/{region.target}
                          </span>
                        </div>
                        <div className="h-2 bg-[#0A1829] rounded-full overflow-hidden">
                          <div
                            className={`h-full rounded-full transition-all ${progress >= 100 ? 'bg-[#0C55C0]' : 'bg-[#0C55C0]'}`}
                            style={{ width: `${Math.min(progress, 100)}%` }}
                          />
                        </div>
                        <p className="text-xs text-[#BDD0E2] mt-2">{region.description}</p>
                      </div>
                    );
                  })}
                </div>
                <div className="mt-4 pt-4 border-t border-[#445E77]">
                  <div className="flex items-center justify-between">
                    <span className="text-[#BDD0E2]">Total Progress</span>
                    <span className="text-white font-medium">{activePilots.length}/5 Venues</span>
                  </div>
                  <div className="h-3 bg-[#132A42] rounded-full overflow-hidden mt-2">
                    <div
                      className={`h-full rounded-full transition-all ${activePilots.length >= 5 ? 'bg-[#0C55C0]' : 'bg-[#0C55C0]'}`}
                      style={{ width: `${Math.min(100, (activePilots.length / 5) * 100)}%` }}
                    />
                  </div>
                </div>
              </>
            )}
          </div>

          {/* Pilot Venues List */}
          <div className="cmd-panel overflow-hidden">
            <div className="px-6 py-4 border-b border-[#445E77]">
              <h2 className="font-semibold text-white flex items-center gap-2">
                <Building2 className="w-5 h-5 text-[#F2F7FF]" />
                Pilot Venues{!unavailable && ` (${pilots.length})`}
              </h2>
            </div>
            {loading ? (
              <div className="p-8 text-center text-[#BDD0E2]">Loading Pilots...</div>
            ) : error ? (
              <p className="p-8 text-center text-[#BDD0E2]">Unavailable</p>
            ) : pilots.length === 0 ? (
              <div className="p-8 text-center">
                <Building2 className="w-12 h-12 text-[#7F97B0] mx-auto mb-4" />
                <p className="text-[#BDD0E2]">No Pilot Venues Yet</p>
                <button type="button" onClick={() => setShowAddModal(true)} className="cmd-btn cmd-btn-primary mt-4">
                  Add First Pilot
                </button>
              </div>
            ) : (
              <div className="divide-y divide-[#445E77]">
                {pilots.map((pilot) => {
                  const startMs = parseDateKey(pilot.pilot_start_date)?.getTime();
                  const nowMs = now ? now.getTime() : null;
                  const weekNum = startMs && nowMs
                    ? Math.max(1, Math.ceil((nowMs - startMs) / (7 * 24 * 60 * 60 * 1000)))
                    : null;

                  return (
                    <div
                      key={pilot.id}
                      className="p-4 hover:bg-[#132A42]/50 transition-colors cursor-pointer"
                      onClick={() => setSelectedPilot(pilot)}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-center gap-4">
                          <div className="w-12 h-12 bg-[#132A42] border border-[#445E77] rounded-lg flex items-center justify-center shrink-0">
                            <Building2 className="w-6 h-6 text-[#F2F7FF]" />
                          </div>
                          <div>
                            <h3 className="font-medium text-white">{pilot.venue_name}</h3>
                            <p className="text-sm text-[#BDD0E2] flex items-center gap-1">
                              <MapPin className="w-3.5 h-3.5" />
                              {[pilot.city, normalizePilotStateCode(pilot.state) || pilot.state].filter(Boolean).join(', ') || 'Location Pending'}
                            </p>
                          </div>
                        </div>
                        <div className="flex items-center gap-2 flex-wrap justify-end">
                          <span className="px-2 py-1 rounded text-xs bg-[#0C55C0]/15 text-[#F2F7FF] flex items-center gap-1">
                            <Activity className="w-3 h-3" />
                            {pilot.live_active_games ?? 'Unavailable'} Live Games / {pilot.live_tables_count ?? 'Unavailable'} Tables
                          </span>
                          <span
                            className={`px-2 py-1 rounded text-xs font-medium capitalize ${
                              pilot.status === 'active'
                                ? 'bg-[#1054AE]/20 text-[#F2F7FF]'
                                : pilot.status === 'completed'
                                  ? 'bg-[#0C55C0]/20 text-[#F2F7FF]'
                                  : 'bg-[#132A42] text-[#BDD0E2]'
                            }`}
                          >
                            {pilot.status}
                          </span>
                        </div>
                      </div>

                      {/* Responsive Metrics Row (grid-cols-2 sm:grid-cols-4) */}
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 mt-4 pt-4 border-t border-[#445E77]">
                        <PilotRowMetric
                          label="Uptime"
                          value={pilot.uptime_percentage !== null && pilot.uptime_percentage !== undefined ? `${pilot.uptime_percentage.toFixed(1)}%` : 'Pending'}
                          pass={pilot.uptime_percentage !== null && pilot.uptime_percentage !== undefined ? pilot.uptime_percentage >= 95 : null}
                        />
                        <PilotRowMetric
                          label="Tickets"
                          value={pilot.support_tickets_count !== null && pilot.support_tickets_count !== undefined ? String(pilot.support_tickets_count) : 'Pending'}
                          pass={pilot.support_tickets_count !== null && pilot.support_tickets_count !== undefined ? pilot.support_tickets_count <= 5 : null}
                        />
                        <PilotRowMetric
                          label="Satisfaction"
                          value={pilot.staff_satisfaction_score !== null && pilot.staff_satisfaction_score !== undefined ? `${pilot.staff_satisfaction_score.toFixed(1)}/5` : 'Pending'}
                          pass={pilot.staff_satisfaction_score !== null && pilot.staff_satisfaction_score !== undefined ? pilot.staff_satisfaction_score >= 4 : null}
                        />
                        <PilotRowMetric
                          label="Adoption"
                          value={pilot.player_adoption_percentage !== null && pilot.player_adoption_percentage !== undefined ? `${pilot.player_adoption_percentage.toFixed(0)}%` : 'Pending'}
                          pass={pilot.player_adoption_percentage !== null && pilot.player_adoption_percentage !== undefined ? pilot.player_adoption_percentage >= 50 : null}
                        />
                      </div>

                      {/* Start Date */}
                      <div className="flex items-center gap-2 mt-3 text-sm text-[#BDD0E2]">
                        <Calendar className="w-4 h-4" />
                        Started {formatDateKey(pilot.pilot_start_date, { month: 'numeric', day: 'numeric', year: 'numeric' })}
                        {weekNum !== null && (
                          <>
                            <span className="text-[#7F97B0]">|</span>
                            <span>Week {weekNum}</span>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Launch Readiness Checklist (Persisted + Auto-Evaluated) */}
          <div className="cmd-panel p-6">
            <h2 className="font-semibold text-white mb-4 flex items-center gap-2">
              <Award className="w-5 h-5 text-[#F2F7FF]" />
              Launch Readiness Checklist
            </h2>
            <div className="space-y-3">
              {MANUAL_CHECKLIST_ITEMS.map((item) => (
                <ChecklistItem
                  key={item.key}
                  checked={Boolean(checklist[item.key])}
                  pending={!checklist[item.key]}
                  interactive
                  onToggle={() => toggleChecklistItem(item.key)}
                  label={item.label}
                  description={item.description}
                />
              ))}
              <ChecklistItem
                pending={Boolean(unavailable)}
                checked={!unavailable && activePilots.length >= 5}
                label="5 Pilot Venues Live"
                description={unavailable || `${activePilots.length}/5 Venues Currently Active`}
              />
              <ChecklistItem
                pending={Boolean(unavailable)}
                checked={!unavailable && allMetricsPass}
                label="Success Metrics Met"
                description="95% Uptime, <=5 Tickets/Week, 4+/5 Satisfaction, 50%+ Adoption"
              />
            </div>
          </div>
        </div>

        <AddPilotModal
          isOpen={showAddModal}
          onClose={() => setShowAddModal(false)}
          onAdded={() => fetchPilots()}
        />

        <PilotDetailModal
          pilot={selectedPilot}
          onClose={() => setSelectedPilot(null)}
          onUpdated={() => {
            setSelectedPilot(null);
            fetchPilots();
          }}
          requestConfirm={requestConfirm}
        />

        <ConfirmDialog />
      </div>
    </CommanderLayout>
  );
}

function PilotRowMetric({ label, value, pass }) {
  return (
    <div>
      <div className="text-xs text-[#BDD0E2] mb-1">{label}</div>
      <div className="flex items-center gap-2">
        <span className="text-white font-medium text-sm">{value}</span>
        {pass === true && <CheckCircle className="w-4 h-4 text-[#F2F7FF]" />}
        {pass === false && <AlertTriangle className="w-4 h-4 text-[#F2F7FF]" />}
      </div>
    </div>
  );
}

function PilotDetailModal({ pilot, onClose, onUpdated, requestConfirm }) {
  const [status, setStatus] = useState('active');
  const [uptime, setUptime] = useState('');
  const [tickets, setTickets] = useState('');
  const [satisfaction, setSatisfaction] = useState('');
  const [adoption, setAdoption] = useState('');
  const [converted, setConverted] = useState(false);
  const [assessment, setAssessment] = useState('');
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!pilot) return;
    setStatus(pilot.status || 'active');
    setUptime(pilot.uptime_percentage !== null && pilot.uptime_percentage !== undefined ? String(pilot.uptime_percentage) : '');
    setTickets(pilot.support_tickets_count !== null && pilot.support_tickets_count !== undefined ? String(pilot.support_tickets_count) : '');
    setSatisfaction(pilot.staff_satisfaction_score !== null && pilot.staff_satisfaction_score !== undefined ? String(pilot.staff_satisfaction_score) : '');
    setAdoption(pilot.player_adoption_percentage !== null && pilot.player_adoption_percentage !== undefined ? String(pilot.player_adoption_percentage) : '');
    setConverted(Boolean(pilot.converted_to_paid));
    setAssessment(pilot.final_assessment || '');
    setError('');
  }, [pilot]);

  if (!pilot) return null;

  const fmtDate = (d) => (d ? formatDateKey(d, { month: 'numeric', day: 'numeric', year: 'numeric' }) : '-');

  async function handleSave(e) {
    e.preventDefault();
    if (saving || deleting) return;
    setSaving(true);
    setError('');
    try {
      const res = await commanderFetch('/api/commander/admin/pilots', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: pilot.id,
          status,
          uptime_percentage: uptime === '' ? null : Number(uptime),
          support_tickets_count: tickets === '' ? null : Number(tickets),
          staff_satisfaction_score: satisfaction === '' ? null : Number(satisfaction),
          player_adoption_percentage: adoption === '' ? null : Number(adoption),
          converted_to_paid: converted,
          final_assessment: assessment.trim() || null,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success) {
        onUpdated?.();
      } else {
        setError(typeof data?.error === 'string' ? data.error : (data?.error?.message || 'Failed To Save Pilot'));
      }
    } catch {
      setError('Failed To Save Pilot');
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (saving || deleting) return;
    const confirmed = await requestConfirm({
      title: 'Remove Pilot Venue',
      message: `Remove "${pilot.venue_name}" From Pilot Tracking?`,
      confirmLabel: 'Remove Pilot',
      variant: 'danger',
    });
    if (!confirmed) return;

    setDeleting(true);
    setError('');
    try {
      const res = await commanderFetch(`/api/commander/admin/pilots?id=${encodeURIComponent(pilot.id)}`, {
        method: 'DELETE',
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success) {
        onUpdated?.();
      } else {
        setError(typeof data?.error === 'string' ? data.error : (data?.error?.message || 'Failed To Delete Pilot'));
      }
    } catch {
      setError('Failed To Delete Pilot');
    } finally {
      setDeleting(false);
    }
  }

  return (
    <SatinDialog
      id="admin-pilot-detail"
      open
      onDismiss={() => { if (!saving && !deleting) onClose(); }}
      disableEscape={saving || deleting}
      labelledBy="admin-pilot-detail-title"
      sheetClassName="w-full max-w-lg max-h-[90vh] overflow-y-auto p-0"
    >
      <div className="flex items-center justify-between p-4 border-b border-[#445E77]">
        <div>
          <h3 id="admin-pilot-detail-title" className="text-lg font-semibold text-white">{pilot.venue_name}</h3>
          <p className="text-sm text-[#BDD0E2] flex items-center gap-1">
            <MapPin className="w-3.5 h-3.5" />
            {[pilot.city, normalizePilotStateCode(pilot.state) || pilot.state].filter(Boolean).join(', ')}
          </p>
        </div>
        <SatinButton variant="ghost" size="sm" disabled={saving || deleting} onClick={onClose} aria-label="Close Pilot Modal" className="min-h-[44px] sm:min-h-[36px] min-w-[36px] p-1">
          <XCircle className="w-5 h-5" />
        </SatinButton>
      </div>

      <form onSubmit={handleSave} className="p-4 space-y-4">
        {error && (
          <div className="p-3 bg-[#EF4444]/10 border border-[#EF4444]/30 rounded-lg text-[#FCA5A5] text-sm">
            {error}
          </div>
        )}

        <div className="grid grid-cols-2 gap-3 text-xs">
          <div className="p-3 rounded-lg bg-[#132A42]">
            <span className="text-[#BDD0E2] block">Pilot Start</span>
            <span className="text-white font-medium text-sm">{fmtDate(pilot.pilot_start_date)}</span>
          </div>
          <div className="p-3 rounded-lg bg-[#132A42]">
            <span className="text-[#BDD0E2] block">Live Telemetry</span>
            <span className="text-[#F2F7FF] font-medium text-sm">
              {pilot.live_active_games ?? 'Unavailable'} Games / {pilot.live_tables_count ?? 'Unavailable'} Tables
            </span>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="admin-pilot-status" className="block text-xs text-[#BDD0E2] mb-1">Status</label>
            <select id="admin-pilot-status" value={status} onChange={(e) => setStatus(e.target.value)} className="cmd-input w-full text-sm">
              <option value="active">Active</option>
              <option value="completed">Completed</option>
              <option value="paused">Paused</option>
              <option value="cancelled">Cancelled</option>
            </select>
          </div>
          <div className="flex items-end pb-2">
            <label className="flex items-center gap-2 text-sm text-white cursor-pointer">
              <input
                type="checkbox"
                checked={converted}
                onChange={(e) => setConverted(e.target.checked)}
                className="w-4 h-4 rounded accent-[#0C55C0]"
              />
              Converted To Paid
            </label>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="admin-pilot-uptime" className="block text-xs text-[#BDD0E2] mb-1">Uptime (%)</label>
            <input
              id="admin-pilot-uptime"
              type="number"
              step="0.1"
              min={0}
              max={100}
              value={uptime}
              onChange={(e) => setUptime(e.target.value)}
              placeholder="Pending"
              className="cmd-input w-full text-sm"
            />
          </div>
          <div>
            <label htmlFor="admin-pilot-tickets" className="block text-xs text-[#BDD0E2] mb-1">Support Tickets / Week</label>
            <input
              id="admin-pilot-tickets"
              type="number"
              min={0}
              max={1000}
              value={tickets}
              onChange={(e) => setTickets(e.target.value)}
              placeholder="Pending"
              className="cmd-input w-full text-sm"
            />
          </div>
          <div>
            <label htmlFor="admin-pilot-satisfaction" className="block text-xs text-[#BDD0E2] mb-1">Staff Satisfaction (0-5)</label>
            <input
              id="admin-pilot-satisfaction"
              type="number"
              step="0.1"
              min={0}
              max={5}
              value={satisfaction}
              onChange={(e) => setSatisfaction(e.target.value)}
              placeholder="Pending"
              className="cmd-input w-full text-sm"
            />
          </div>
          <div>
            <label htmlFor="admin-pilot-adoption" className="block text-xs text-[#BDD0E2] mb-1">Player Adoption (%)</label>
            <input
              id="admin-pilot-adoption"
              type="number"
              step="1"
              min={0}
              max={100}
              value={adoption}
              onChange={(e) => setAdoption(e.target.value)}
              placeholder="Pending"
              className="cmd-input w-full text-sm"
            />
          </div>
        </div>

        <div>
          <label htmlFor="admin-pilot-assessment" className="block text-xs text-[#BDD0E2] mb-1">Final Assessment</label>
          <textarea
            id="admin-pilot-assessment"
            rows={3}
            value={assessment}
            onChange={(e) => setAssessment(e.target.value)}
            placeholder="Summary Notes, Blockers, And Go-Live Sign-Off..."
            className="cmd-input w-full text-sm"
          />
        </div>

        <div className="flex items-center justify-between gap-3 pt-2 border-t border-[#445E77]">
          <SatinButton
            variant="danger"
            size="sm"
            onClick={handleDelete}
            disabled={deleting || saving}
            className="px-3.5 py-2 text-xs font-semibold flex items-center gap-1.5"
          >
            {deleting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
            Delete Pilot
          </SatinButton>
          <div className="flex gap-2">
            <SatinButton variant="secondary" size="sm" disabled={saving || deleting} onClick={onClose} className="text-sm">Cancel</SatinButton>
            <SatinButton
              type="submit"
              variant="primary"
              size="sm"
              disabled={saving || deleting}
              className="text-sm flex items-center gap-1.5"
            >
              {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
              Save Pilot
            </SatinButton>
          </div>
        </div>
      </form>
    </SatinDialog>
  );
}

function MetricCard({ label, value, unit, target, targetUnit, status }) {
  return (
    <CommanderMetricCard
      data-metric-status={value === 'Unavailable' || value === 'Loading…' || undefined}
      className="p-4 text-2xl"
      label={label}
      value={<>{value}<span className="text-sm font-normal text-[#BDD0E2]">{unit}</span></>}
      labelFirst
      header={status === 'pass' ? (
        <CheckCircle aria-label="Target Met" className="w-5 h-5 mx-auto text-[#F2F7FF]" />
      ) : status === 'fail' ? (
        <XCircle aria-label="Below Target" className="w-5 h-5 mx-auto text-[#EF4444]" />
      ) : (
        <AlertTriangle aria-label="Unknown" className="w-5 h-5 mx-auto text-[#F2F7FF]" />
      )}
      footer={<div className="text-xs text-[#BDD0E2] mt-1">Target: {target}{targetUnit}</div>}
    />
  );
}

function ChecklistItem({ checked, pending, interactive, onToggle, label, description }) {
  const Inner = (
    <div className="flex items-start gap-3">
      <div
        className={`w-6 h-6 rounded-full flex items-center justify-center flex-shrink-0 ${
          checked ? 'bg-[#1054AE]/20' : 'bg-[#132A42] border border-[#445E77]'
        }`}
      >
        {checked ? (
          <CheckCircle className="w-4 h-4 text-[#F2F7FF]" />
        ) : pending ? (
          <AlertTriangle className="w-3.5 h-3.5 text-[#F2F7FF]" />
        ) : (
          <div className="w-2 h-2 rounded-full bg-[#BDD0E2]" />
        )}
      </div>
      <div className="text-left">
        <div className="text-white font-medium text-sm">{label}</div>
        <div className="text-xs text-[#BDD0E2]">{description}</div>
      </div>
    </div>
  );

  if (interactive) {
    return (
      <button
        type="button"
        onClick={onToggle}
        className="w-full text-left p-2 -mx-2 rounded-lg hover:bg-[#132A42]/50 transition-colors"
      >
        {Inner}
      </button>
    );
  }
  return <div className="p-2 -mx-2">{Inner}</div>;
}
