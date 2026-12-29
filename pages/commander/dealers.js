/**
 * Staff Dealer Management Page - Table Captain 1:1+ Edition
 * /commander/dealers
 *
 * Manage dealer roster, certifications, live status (On Break / Return / Clock Off),
 * per-shift down counts, 30-min push-due alerts, table rotations, and shift rotation history.
 */
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useRouter } from 'next/router';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import SEOHead from '../../src/components/seo/SEOHead';
import {
  Users, Plus, Clock, Search, Loader2, Edit2, RotateCw, Star, Check, X,
  History, ArrowRight, AlertCircle, Coffee, RotateCcw, Power, ArrowRightLeft,
  ShieldAlert, Archive, Trash2, DollarSign, Scale
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import {
  DEFAULT_DEALER_DOWN_MINUTES, classifyDown, downCountLabel, formatDownClock, normalizeDownMinutes,
} from '../../src/lib/commander/dealerDownAlerts';
import useDealerRotationSignal from '../../src/lib/commander/useDealerRotationSignal';
import { busEmit } from '../../src/engine/EventBus';
import useDebounce from '../../src/hooks/useDebounce';
import { getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { apiData, asArray, apiFailed, apiError, readJson } from '../../src/lib/commander/apiShape';
import PageBar from '../../src/components/commander/shared/PageBar';
import LoadError from '../../src/components/commander/shared/LoadError';
import { useConfirmAction } from '../../src/components/commander/shared/ConfirmModal';
import { SatinButton, SatinChip, SatinDialog } from '../../src/components/commander/shared/Satin';
import useClientNow, { formatClientTime, formatClientDate } from '../../src/hooks/useClientNow';
import useVisibilityPolling from '../../src/hooks/useVisibilityPolling';
import { HARDWARE_SCAN_EVENT, isStaffBadgeScan } from '../../src/lib/commander/hardwareWedge';
import { playScanTone, recordScanTelemetry } from '../../src/lib/commander/scanFeedback';

const TokePoolModal = dynamic(
  () => import('../../src/components/commander/dealers/TokePoolModal'),
  { ssr: false }
);
const DealerFairnessOptimizerPanel = dynamic(
  () => import('../../src/components/commander/dealers/DealerFairnessOptimizerPanel'),
  { ssr: false }
);
const DealerRotationSchedulePanel = dynamic(
  () => import('../../src/components/commander/dealers/DealerRotationSchedulePanel'),
  { ssr: false }
);
const DealerTokeSettlementPanel = dynamic(
  () => import('../../src/components/commander/dealers/DealerTokeSettlementPanel'),
  { ssr: false }
);
const TokeDropSealPanel = dynamic(
  () => import('../../src/components/commander/dealers/TokeDropSealPanel'),
  { ssr: false }
);

const GAME_CERTIFICATIONS = [
  { value: 'nlh', label: "No Limit Hold'em" },
  { value: 'plo', label: 'Pot Limit Omaha' },
  { value: 'mixed', label: 'Mixed Games' },
  { value: 'stud', label: 'Stud' },
  { value: 'limit', label: "Limit Hold'em" },
];

/* ─── Pure Helpers ───────────────────────────────────────────── */

function normalizeGameFamily(gameType) {
  const raw = String(gameType || '').trim().toLowerCase();
  if (!raw) return '';
  if (raw === 'nlh' || raw === 'nlhe' || raw.includes('no limit') || raw.includes('hold')) {
    if (raw.includes('limit') && !raw.includes('no limit')) return 'limit';
    return 'nlh';
  }
  if (raw.startsWith('plo') || raw === 'o8' || raw === 'omaha' || raw === 'bigo' || raw.includes('omaha')) {
    return 'plo';
  }
  if (raw.includes('mix') || raw === 'horse' || raw === '8game' || raw === '8-game') return 'mixed';
  if (raw.includes('stud') || raw === 'razz') return 'stud';
  if (raw === 'limit' || raw === 'lhe' || raw === 'flhe') return 'limit';
  return raw;
}

function normalizeCertList(certs) {
  if (!Array.isArray(certs)) return ['nlh'];
  const mapped = certs.map(c => normalizeGameFamily(c)).filter(Boolean);
  return [...new Set(mapped)];
}

function isDealerCertifiedForGame(dealer, gameType) {
  const family = normalizeGameFamily(gameType);
  if (!family) return true;
  const certs = Array.isArray(dealer?.certified_games) ? dealer.certified_games : [];
  if (certs.length === 0) return true;
  return new Set(certs.map(normalizeGameFamily)).has(family);
}

function getTableActiveGame(table) {
  if (!table) return null;
  if (Array.isArray(table.commander_games)) {
    const active = table.commander_games.find(g => g && g.status !== 'closed');
    if (active) return active;
  }
  if (table.game_type || table.stakes) {
    return { game_type: table.game_type, stakes: table.stakes, status: table.status };
  }
  return null;
}

function isTableActive(table) {
  if (!table) return false;
  if (table.status === 'in_use') return true;
  return Array.isArray(table.commander_games) && table.commander_games.some(g => g && g.status !== 'closed');
}

function minutesSince(dateStr, nowMs) {
  if (!dateStr || !nowMs) return 0;
  const diff = Math.floor((nowMs - new Date(dateStr).getTime()) / 60000);
  return diff > 0 ? diff : 0;
}

function durationMinutes(startedAt, endedAt) {
  if (!startedAt || !endedAt) return 0;
  return Math.max(0, Math.round((new Date(endedAt).getTime() - new Date(startedAt).getTime()) / 60000));
}

function extractErrorMsg(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) return json.error.message.trim();
  return fallback;
}

/* ─── Sub-Components ─────────────────────────────────────────── */

function DealerCard({
  dealer,
  downsCount,
  nowMs,
  busy,
  onEdit,
  onRotate,
  onBreak,
  onReturn,
  onClockOff,
  onToggleArchive,
  onDelete,
}) {
  const minsInDown = dealer.current_table && dealer.rotation_started
    ? minutesSince(dealer.rotation_started, nowMs)
    : 0;
  // The room's saved down length, the same rule as Dealer Rotation.
  const down = classifyDown(minsInDown, dealer.down_minutes);
  const isOverdue = Boolean(dealer.current_table && ['due', 'late', 'double'].includes(down.state));
  const isWarning = Boolean(dealer.current_table && down.state === 'soon');
  const isOnBreak = !dealer.current_table && dealer.current_status === 'on_break';
  const isOffDuty = !dealer.current_table && dealer.current_status === 'off_duty';
  const isArchived = dealer.is_active === false;

  return (
    <div className={`cmd-panel p-4 ${isOverdue ? 'border-[#EF4444]' : isWarning ? 'border-[#1054AE]' : ''}`}>
      <div className="flex items-start justify-between gap-2 mb-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-12 h-12 bg-[#0C55C0]/15 rounded-full flex items-center justify-center flex-shrink-0">
            <Users className="w-6 h-6 text-[#F2F7FF]" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="font-semibold text-white truncate">{dealer.name}</h3>
              {isOverdue && (
                <span className="px-2 py-0.5 rounded text-xs font-bold bg-[#EF4444]/20 text-[#EF4444] border border-[#EF4444]/40">
                  {down.state === 'double' ? downCountLabel(down.downs) : down.state === 'late' ? 'Late Push' : 'Push Due'}
                </span>
              )}
              {isWarning && (
                <span className="px-2 py-0.5 rounded text-xs font-bold bg-[#1054AE]/15 text-[#F2F7FF] border border-[#1054AE]/40">
                  Push Soon
                </span>
              )}
              {isOnBreak && (
                <span className="px-2 py-0.5 rounded text-xs font-bold bg-[#1054AE]/15 text-[#F2F7FF] border border-[#1054AE]/40">
                  On Break
                </span>
              )}
              {isOffDuty && (
                <span className="px-2 py-0.5 rounded text-xs font-bold bg-[#132A42] text-[#9FB3C8] border border-[#2A4560]">
                  Off Duty
                </span>
              )}
              {isArchived && (
                <span className="px-2 py-0.5 rounded text-xs font-bold bg-[#EF4444]/15 text-[#EF4444] border border-[#EF4444]/40">
                  Archived
                </span>
              )}
            </div>
            <p className="text-xs text-[#BDD0E2] mt-0.5">
              ID: {dealer.employee_id || 'N/A'} · {downsCount} {downsCount === 1 ? 'Down' : 'Downs'} Today
            </p>
          </div>
        </div>
        <div role="img" className="flex items-center gap-0.5 flex-shrink-0" aria-label={`Skill Level ${dealer.skill_level || 3} Of 5`}>
          {[1, 2, 3, 4, 5].map(level => (
            <Star
              key={level}
              className={`w-4 h-4 ${level <= (dealer.skill_level || 3)
                ? 'text-[#F2F7FF] fill-[#1054AE]'
                : 'text-[#A9BDD1]'
                }`}
            />
          ))}
        </div>
      </div>

      <div className="flex flex-wrap gap-1.5 mb-3">
        {normalizeCertList(dealer.certified_games).map(game => (
          <span
            key={game}
            className="px-2 py-0.5 bg-[#1054AE]/15 text-[#F2F7FF] border border-[#1054AE]/30 text-xs font-semibold rounded"
          >
            {game.toUpperCase()}
          </span>
        ))}
      </div>

      {dealer.current_table && (
        <div className="bg-[#0C55C0]/10 border border-[#1054AE]/30 rounded-lg p-2.5 mb-3 flex items-center justify-between gap-2">
          <div>
            <p className="text-sm text-[#F2F7FF] font-semibold">
              Table {dealer.current_table}{dealer.current_game_label ? ` · ${dealer.current_game_label}` : ''}
            </p>
            <p className="text-xs text-[#BDD0E2]">
              Since {formatClientTime(dealer.rotation_started, { hour: 'numeric', minute: '2-digit' })}
            </p>
          </div>
          <span className={`text-sm font-bold ${isOverdue ? 'text-[#EF4444]' : isWarning ? 'text-[#F2F7FF]' : 'text-[#F2F7FF]'}`}>
            {formatDownClock(minsInDown)}
          </span>
        </div>
      )}

      {isOnBreak && dealer.break_started_at && (
        <div className="bg-[#1054AE]/10 border border-[#1054AE]/30 rounded-lg p-2.5 mb-3 text-xs text-[#F2F7FF] font-medium">
          On Break For {formatDownClock(minutesSince(dealer.break_started_at, nowMs))}
        </div>
      )}

      {/* Primary Unified Status & Rotation Controls */}
      <div className="flex flex-wrap gap-2">
        {!isArchived && (
          <>
            <button
              type="button"
              disabled={busy}
              onClick={() => onRotate(dealer)}
              className="flex-1 min-h-[40px] py-2 px-3 cmd-btn cmd-btn-primary text-xs font-semibold flex items-center justify-center gap-1.5"
            >
              <RotateCw className="w-4 h-4" />
              {dealer.current_table ? 'Push / Rotate' : 'Assign Table'}
            </button>

            {isOnBreak || isOffDuty ? (
              <SatinButton
                variant="secondary"
                size="sm"
                disabled={busy}
                onClick={() => onReturn(dealer)}
                className="min-h-[44px] sm:min-h-[40px] px-3 py-2 text-xs font-semibold text-[#F2F7FF] flex items-center gap-1"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                {isOffDuty ? 'Clock On' : 'Return'}
              </SatinButton>
            ) : (
              <SatinButton
                variant="secondary"
                size="sm"
                disabled={busy}
                onClick={() => onBreak(dealer)}
                className="min-h-[44px] sm:min-h-[40px] px-3 py-2 text-xs font-semibold text-[#F2F7FF] flex items-center gap-1"
              >
                <Coffee className="w-3.5 h-3.5" />
                Break
              </SatinButton>
            )}

            {!isOffDuty && (
              <button
                type="button"
                disabled={busy}
                onClick={() => onClockOff(dealer)}
                title="Clock Off Shift"
                aria-label={`Clock Off ${dealer.name}`}
                className="min-h-[40px] px-2.5 py-2 cmd-btn cmd-btn-secondary text-xs flex items-center justify-center"
              >
                <Power className="w-4 h-4" />
              </button>
            )}
          </>
        )}

        <button
          type="button"
          disabled={busy}
          onClick={() => onEdit(dealer)}
          aria-label={`Edit ${dealer.name}`}
          className="min-h-[40px] px-3 py-2 cmd-btn cmd-btn-secondary flex items-center justify-center"
        >
          <Edit2 className="w-4 h-4" />
        </button>

        <button
          type="button"
          disabled={busy}
          onClick={() => onToggleArchive(dealer)}
          title={isArchived ? 'Restore Dealer' : 'Deactivate Dealer'}
          aria-label={isArchived ? `Restore ${dealer.name}` : `Archive ${dealer.name}`}
          className="min-h-[40px] px-3 py-2 cmd-btn cmd-btn-secondary flex items-center justify-center"
        >
          <Archive className="w-4 h-4" />
        </button>

        {isArchived && (
          <SatinButton
            variant="danger"
            size="sm"
            disabled={busy}
            onClick={() => onDelete(dealer)}
            title="Delete Dealer"
            aria-label={`Delete ${dealer.name}`}
            className="min-h-[44px] sm:min-h-[40px] px-3 py-2 flex items-center justify-center"
          >
            <Trash2 className="w-4 h-4" />
          </SatinButton>
        )}
      </div>
    </div>
  );
}

function AddDealerModal({ onSubmit, onClose, dealer = null }) {
  const [formData, setFormData] = useState({
    name: dealer?.name || '',
    employee_id: dealer?.employee_id || '',
    skill_level: dealer?.skill_level || 3,
    certified_games: dealer ? normalizeCertList(dealer.certified_games) : ['nlh'],
  });
  const [loading, setLoading] = useState(false);

  function toggleCertification(game) {
    setFormData(prev => ({
      ...prev,
      certified_games: prev.certified_games.includes(game)
        ? prev.certified_games.filter(g => g !== game)
        : [...prev.certified_games, game],
    }));
  }

  async function handleSubmit(e) {
    e.preventDefault();
    if (!formData.name.trim() || loading) return;
    setLoading(true);
    await onSubmit({ ...formData, name: formData.name.trim() });
    setLoading(false);
  }

  return (
    <div className="fixed inset-0 bg-black/75 flex items-center justify-center z-50 p-4" onClick={onClose}>
      <div className="w-full max-w-md cmd-panel cmd-corner-lights p-6" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true">
        <div className="flex items-center justify-between mb-6">
          <h2 className="text-xl font-bold text-white">
            {dealer ? 'Edit Dealer' : 'Add Dealer'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Modal"
            className="p-2 hover:bg-[#132A42] rounded-lg transition-colors"
          >
            <X className="w-5 h-5 text-[#BDD0E2]" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-white mb-2">Name *</label>
            <input
              type="text"
              value={formData.name}
              onChange={(e) => setFormData(prev => ({ ...prev, name: e.target.value }))}
              placeholder="Dealer Name"
              required
              className="w-full h-12 px-4 cmd-input"
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-white mb-2">Employee ID</label>
            <input
              type="text"
              value={formData.employee_id}
              onChange={(e) => setFormData(prev => ({ ...prev, employee_id: e.target.value }))}
              placeholder="Optional"
              className="w-full h-12 px-4 cmd-input"
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-white mb-2">Skill Level</label>
            <div className="flex gap-2">
              {[1, 2, 3, 4, 5].map(level => (
                <SatinChip
                  key={level}
                  selected={formData.skill_level === level}
                  onClick={() => setFormData(prev => ({ ...prev, skill_level: level }))}
                  className="flex-1 py-3 text-sm font-medium justify-center"
                >
                  {level}
                </SatinChip>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-white mb-2">Certified Games</label>
            <div className="flex flex-wrap gap-2">
              {GAME_CERTIFICATIONS.map(cert => (
                <SatinChip
                  key={cert.value}
                  selected={formData.certified_games.includes(cert.value)}
                  onClick={() => toggleCertification(cert.value)}
                  className="px-3 py-2 text-sm font-medium"
                >
                  {cert.label}
                </SatinChip>
              ))}
            </div>
          </div>

          <div className="flex gap-3 pt-2">
            <button type="button" onClick={onClose} className="flex-1 h-12 cmd-btn cmd-btn-secondary">
              Cancel
            </button>
            <button
              type="submit"
              disabled={loading || !formData.name.trim()}
              className="flex-1 h-12 cmd-btn cmd-btn-primary disabled:opacity-50 flex items-center justify-center gap-2"
            >
              {loading ? <Loader2 className="w-5 h-5 animate-spin" /> : dealer ? 'Update Dealer' : 'Add Dealer'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function RotateModal({ dealer, tables, onSubmit, onClose }) {
  const [selectedTableId, setSelectedTableId] = useState('');
  const [showAllTables, setShowAllTables] = useState(false);
  const [loading, setLoading] = useState(false);

  const sortedTables = useMemo(
    () => [...tables].sort((a, b) => Number(a.table_number || 0) - Number(b.table_number || 0)),
    [tables]
  );
  const activeOnly = useMemo(() => sortedTables.filter(isTableActive), [sortedTables]);
  const visibleTables = showAllTables || activeOnly.length === 0 ? sortedTables : activeOnly;

  const selectedTable = visibleTables.find(t => String(t.id) === String(selectedTableId)) || null;
  const selectedGame = getTableActiveGame(selectedTable);
  const selectedCertOk = selectedTable ? isDealerCertifiedForGame(dealer, selectedGame?.game_type) : true;

  async function handleSubmit() {
    if (!selectedTableId || loading) return;
    setLoading(true);
    await onSubmit(dealer.id, selectedTableId);
    setLoading(false);
  }

  return (
    <div className="fixed inset-0 bg-black/75 flex items-center justify-center z-50 p-4" onClick={onClose}>
      <div className="w-full max-w-md cmd-panel cmd-corner-lights p-6" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-xl font-bold text-white">Rotate Dealer</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Modal"
            className="p-2 hover:bg-[#132A42] rounded-lg transition-colors"
          >
            <X className="w-5 h-5 text-[#BDD0E2]" />
          </button>
        </div>

        <div className="mb-4">
          <p className="text-[#BDD0E2]">Moving: <strong className="text-white">{dealer.name}</strong></p>
          {dealer.current_table && (
            <p className="text-sm text-[#F2F7FF]">From Table {dealer.current_table}</p>
          )}
        </div>

        <div className="flex items-center justify-between mb-2">
          <label className="block text-sm font-medium text-white">
            Select New Table ({visibleTables.length})
          </label>
          {activeOnly.length > 0 && activeOnly.length < sortedTables.length && (
            <button
              type="button"
              onClick={() => setShowAllTables(!showAllTables)}
              className="text-xs font-semibold text-[#F2F7FF] hover:underline"
            >
              {showAllTables ? 'Active Tables Only' : 'Show All Tables'}
            </button>
          )}
        </div>

        {visibleTables.length === 0 ? (
          <div className="p-4 rounded-lg border border-[#2A4560] bg-[#040D18] text-center text-sm text-[#9FB3C8] mb-5">
            No Tables Found For This Venue
          </div>
        ) : (
          <div className="space-y-2 mb-4 max-h-72 overflow-y-auto pr-1">
            {visibleTables.map(table => {
              const game = getTableActiveGame(table);
              const gameLabel = game?.game_type ? String(game.game_type).toUpperCase() : '';
              const stakesLabel = game?.stakes || '';
              const certOk = isDealerCertifiedForGame(dealer, game?.game_type);
              const isCurrent = dealer.current_table != null && String(table.table_number) === String(dealer.current_table);
              const isSelected = String(selectedTableId) === String(table.id);

              return (
                <SatinButton
                  variant="card"
                  pressed={isSelected}
                  key={table.id}
                  disabled={isCurrent}
                  onClick={() => setSelectedTableId(table.id)}
                  className={`w-full p-3 text-left ${isCurrent ? 'opacity-40 cursor-not-allowed' : ''}`}
                >
                  <div className="flex items-center justify-between gap-2 w-full">
                    <div>
                      <p className="font-semibold text-white">
                        Table {table.table_number}{isCurrent ? ' (Current)' : ''}
                      </p>
                      <p className="text-xs text-[#BDD0E2]">
                        {gameLabel || stakesLabel ? `${gameLabel} ${stakesLabel}`.trim() : 'Open Table'}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      {!certOk && (
                        <span className="px-2 py-0.5 rounded text-xs font-semibold bg-[#EF4444]/15 text-[#EF4444] border border-[#EF4444]/40 inline-flex items-center gap-1">
                          <ShieldAlert className="w-3.5 h-3.5" /> Uncertified
                        </span>
                      )}
                      {isSelected && <Check className="w-5 h-5 text-[#F2F7FF]" />}
                    </div>
                  </div>
                </SatinButton>
              );
            })}
          </div>
        )}

        {!selectedCertOk && selectedGame && (
          <div className="mb-4 p-3 rounded-lg bg-[#EF4444]/15 border border-[#EF4444]/40 flex items-start gap-2.5 text-xs text-[#F2F7FF]">
            <ShieldAlert className="w-4 h-4 text-[#EF4444] flex-shrink-0 mt-0.5" />
            <span>
              Certification Warning: {dealer.name} Is Not Certified For {String(selectedGame.game_type).toUpperCase()}.
            </span>
          </div>
        )}

        <div className="flex gap-3">
          <button type="button" onClick={onClose} className="flex-1 h-12 cmd-btn cmd-btn-secondary">
            Cancel
          </button>
          <button
            type="button"
            onClick={handleSubmit}
            disabled={loading || !selectedTableId}
            className="flex-1 h-12 cmd-btn cmd-btn-primary disabled:opacity-50 flex items-center justify-center gap-2"
          >
            {loading
              ? <Loader2 className="w-5 h-5 animate-spin" />
              : !selectedCertOk ? 'Assign Anyway' : 'Confirm Rotation'}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ─── Page ───────────────────────────────────────────────────── */

export default function DealersPage() {
  const router = useRouter();
  const { requestConfirm, ConfirmDialog } = useConfirmAction();

  useEffect(() => { busEmit.sessionStart('commander-dealers'); }, []);

  const [staff, setStaff] = useState(null);
  const [venueId, setVenueId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [dealers, setDealers] = useState([]);
  const [tables, setTables] = useState([]);
  const [rotations, setRotations] = useState([]);
  const [downMinutes, setDownMinutes] = useState(DEFAULT_DEALER_DOWN_MINUTES);
  const [searchQuery, setSearchQuery] = useState('');
  const debouncedSearchQuery = useDebounce(searchQuery, 250);
  const [showArchived, setShowArchived] = useState(false);
  const [showAddModal, setShowAddModal] = useState(false);
  const [showTokePoolModal, setShowTokePoolModal] = useState(false);
  const [showFairnessOptimizer, setShowFairnessOptimizer] = useState(false);
  const [showTokeSeals, setShowTokeSeals] = useState(false);
  const [editingDealer, setEditingDealer] = useState(null);
  const [rotatingDealer, setRotatingDealer] = useState(null);
  const [activeTab, setActiveTab] = useState('dealers');
  const [busyDealerId, setBusyDealerId] = useState(null);
  const [missingStaffDealers, setMissingStaffDealers] = useState([]);
  const [noBadgeDealers, setNoBadgeDealers] = useState([]);
  const [syncingRoster, setSyncingRoster] = useState(false);
  const [testScanOpen, setTestScanOpen] = useState(false);
  const [testScanCode, setTestScanCode] = useState('');
  const [testScanResult, setTestScanResult] = useState(null);
  const [now, setNow] = useClientNow({ asNumber: true });
  const [toast, setToast] = useState(null);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  // Auth guard
  useEffect(() => {
    const storedStaff = getStaffSession();
    if (!storedStaff) {
      router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
      return;
    }
    try {
      const staffData = JSON.parse(storedStaff);
      if (!staffData || !staffData.venue_id) {
        router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
        return;
      }
      setStaff(staffData);
      setVenueId(staffData.venue_id);
    } catch {
      router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
    }
  }, [router]);

  const [rosterVersion, setRosterVersion] = useState(0);
  const enrichedDealersRef = useRef([]);

  // Staff Badge QR Scan -> selects matching active dealer (with live current_table) and opens Rotate modal
  useEffect(() => {
    if (!venueId || showAddModal || editingDealer) return undefined;
    const onHardwareScan = async (event) => {
      if (event?.defaultPrevented) return;
      const parsed = event?.detail;
      if (!isStaffBadgeScan(parsed)) return;
      const code = parsed.code || parsed.raw;
      if (!code) return;
      event.preventDefault();
      try {
        const res = await commanderFetch(`/api/commander/staff?venue_id=${encodeURIComponent(venueId)}`);
        const json = await readJson(res);
        if (!res.ok) {
          playScanTone('error');
          setToast({
            type: 'error',
            text: res.status === 403
              ? 'Manager Or Owner Role Required To Look Up Staff Directory Badges'
              : extractErrorMsg(json, 'Could Not Verify Dealer Badge QR'),
          });
          return;
        }
        const staffRows = asArray(apiData(json).staff).length > 0 ? asArray(apiData(json).staff) : asArray(json?.staff);
        const normCode = String(code).trim().toLowerCase();
        const staffMatch = staffRows.find((s) => String(s?.qr_code || '').trim().toLowerCase() === normCode);
        if (!staffMatch) {
          playScanTone('error');
          setToast({ type: 'error', text: 'Dealer Badge QR Not Found At This Club' });
          return;
        }
        const staffName = String(staffMatch.display_name || staffMatch.profiles?.display_name || '').trim().toLowerCase();
        const dealerMatch = enrichedDealersRef.current.find((d) =>
          d.is_active !== false && (
            (d.badge_code && String(d.badge_code).trim().toLowerCase() === normCode) ||
            (staffName && String(d.name || '').trim().toLowerCase() === staffName) ||
            (staffMatch.id && d.employee_id && String(d.employee_id) === String(staffMatch.id))
          )
        );
        if (!dealerMatch) {
          playScanTone('alert');
          setToast({ type: 'error', text: `${staffMatch.display_name || staffMatch.profiles?.display_name || 'Staff'} Is Not In The Active Dealer Roster` });
          return;
        }
        playScanTone('success');
        setRotatingDealer(dealerMatch);
        recordScanTelemetry({
          venueId,
          eventType: 'dealer_qr_action',
          message: `Dealer Badge QR Opened Rotation: ${dealerMatch.name}`,
        });
        setToast({ type: 'success', text: `Loaded Dealer ${dealerMatch.name} For Table Push` });
      } catch {
        playScanTone('error');
        setToast({ type: 'error', text: 'Could Not Verify Dealer Badge QR' });
      }
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
  }, [venueId, showAddModal, editingDealer]);
  const fetchAll = useCallback(async (signal) => {
    if (!venueId) return;
    const sigOpt = signal instanceof AbortSignal ? { signal } : {};
    try {
      const [dealersResp, tablesResp, rotationsResp] = await Promise.all([
        commanderFetch(`/api/commander/dealers?venue_id=${venueId}`, sigOpt),
        commanderFetch(`/api/commander/tables?venue_id=${venueId}`, sigOpt),
        // P0-47 FIX: Include ended rotations so Rotation History & per-shift down counts populate
        commanderFetch(`/api/commander/dealers/rotations?venue_id=${venueId}&include_ended=1&limit=100`, sigOpt),
      ]);

      const [dealersJson, tablesJson, rotationsJson] = await Promise.all([
        readJson(dealersResp),
        readJson(tablesResp),
        readJson(rotationsResp),
      ]);

      if (apiFailed(dealersResp, dealersJson)) {
        setLoadError(apiError(dealersResp, dealersJson, 'Dealers'));
        setDealers([]);
      } else {
        setLoadError(null);
        const dPayload = apiData(dealersJson);
        const dList = asArray(dPayload.dealers).length > 0 ? asArray(dPayload.dealers) : asArray(dealersJson?.data);
        setDealers(dList);
      }

      if (!apiFailed(tablesResp, tablesJson)) {
        const tPayload = apiData(tablesJson);
        const tList = asArray(tPayload.tables).length > 0 ? asArray(tPayload.tables) : asArray(tablesJson?.data);
        setTables(tList);
      }

      if (!apiFailed(rotationsResp, rotationsJson)) {
        const rPayload = apiData(rotationsJson);
        const rList = asArray(rPayload.rotations).length > 0 ? asArray(rPayload.rotations) : asArray(rotationsJson?.data);
        setRotations(rList);
        setDownMinutes(normalizeDownMinutes(rPayload.down_minutes));
      }

      // Check for active dealer/dualrate staff missing from commander_dealers
      try {
        const syncResp = await commanderFetch(`/api/commander/dealers/sync-from-staff?venue_id=${venueId}`, sigOpt);
        const syncJson = await readJson(syncResp);
        if (syncResp.ok && syncJson?.success) {
          setMissingStaffDealers(asArray(apiData(syncJson).missing_staff));
        }
      } catch { /* non-fatal */ }
      // The push schedule panel reloads with the roster, so a deleted or
      // archived dealer leaves the Active Rotation String at once (D-11).
      setRosterVersion((v) => v + 1);
    } catch (err) {
      if (err?.name === 'AbortError') return;
      console.warn('Fetch dealers data failed:', err);
      setLoadError('Could Not Load Dealer Management');
    } finally {
      setLoading(false);
    }
  }, [venueId]);

  useEffect(() => {
    if (!venueId) return;
    const controller = new AbortController();
    fetchAll(controller.signal);
    return () => {
      controller.abort();
    };
  }, [venueId, fetchAll]);

  useVisibilityPolling(() => { fetchAll(); }, 30000, { enabled: Boolean(venueId) });
  useVisibilityPolling(() => setNow(Date.now()), 15000, { enabled: Boolean(venueId) });

  useCommanderSync(venueId, () => fetchAll(), { entities: ['dealers', 'tables'] });
  useDealerRotationSignal(venueId, () => fetchAll());

  /* ─── Write Handlers (All Parse Error JSON Before Checking !res.ok) ─── */

  async function handleAddDealer(data) {
    try {
      const res = await commanderFetch('/api/commander/dealers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId, ...data }),
      });
      const result = await readJson(res);
      if (!res.ok || result?.success === false) {
        setToast({ type: 'error', text: extractErrorMsg(result, `Failed To Add Dealer (${res.status})`) });
        return;
      }
      setShowAddModal(false);
      await fetchAll();
      broadcastChange('dealers');
      setToast({ type: 'success', text: `Added Dealer ${data.name}` });
    } catch (err) {
      console.warn('Add dealer failed:', err);
      setToast({ type: 'error', text: 'Failed To Add Dealer. Please Try Again.' });
    }
  }

  async function handleEditDealer(data) {
    if (!editingDealer) return;
    try {
      const res = await commanderFetch(`/api/commander/dealers/${editingDealer.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      });
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        setToast({ type: 'error', text: extractErrorMsg(json, `Failed To Update Dealer (${res.status})`) });
        return;
      }
      setEditingDealer(null);
      await fetchAll();
      broadcastChange('dealers');
      setToast({ type: 'success', text: `Updated ${data.name}` });
    } catch (err) {
      console.warn('Edit dealer failed:', err);
      setToast({ type: 'error', text: 'Failed To Update Dealer. Please Try Again.' });
    }
  }

  async function handleRotate(dealerId, tableId) {
    try {
      const res = await commanderFetch('/api/commander/dealers/rotations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dealer_id: dealerId, table_id: tableId, venue_id: venueId, action: 'push' }),
      });
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        setToast({ type: 'error', text: extractErrorMsg(json, `Failed To Rotate Dealer (${res.status})`) });
        return;
      }
      setRotatingDealer(null);
      await fetchAll();
      broadcastChange('dealers');
      broadcastChange('tables');
      const payload = apiData(json);
      setToast({ type: 'success', text: payload.message || 'Dealer Rotated' });
    } catch (err) {
      console.warn('Rotate dealer failed:', err);
      setToast({ type: 'error', text: 'Failed To Rotate Dealer. Please Try Again.' });
    }
  }

  async function handleStatusAction(dealer, action) {
    if (busyDealerId) return;
    setBusyDealerId(dealer.id);
    try {
      const res = await commanderFetch('/api/commander/dealers/rotations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId, dealer_id: dealer.id, action }),
      });
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        setToast({ type: 'error', text: extractErrorMsg(json, `Action Failed (${res.status})`) });
        return;
      }
      await fetchAll();
      broadcastChange('dealers');
      broadcastChange('tables');
      const payload = apiData(json);
      setToast({ type: 'success', text: payload.message || 'Dealer Status Updated' });
    } catch (err) {
      console.warn('Dealer status action failed:', err);
      setToast({ type: 'error', text: 'Action Failed. Please Try Again.' });
    } finally {
      setBusyDealerId(null);
    }
  }

  function handleClockOff(dealer) {
    requestConfirm(
      `Clock Off ${dealer.name}? Any Active Table Assignment Will End.`,
      () => handleStatusAction(dealer, 'clock_off'),
      { confirmLabel: 'Clock Off', cancelLabel: 'Cancel', variant: 'danger' }
    );
  }

  function handleToggleArchive(dealer) {
    const nextActive = dealer.is_active === false;
    requestConfirm(
      nextActive
        ? `Restore ${dealer.name} To The Active Dealer Roster?`
        : `Deactivate ${dealer.name}? They Will Be Removed From Active Rotations.`,
      async () => {
        setBusyDealerId(dealer.id);
        try {
          const res = await commanderFetch(`/api/commander/dealers/${dealer.id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ is_active: nextActive }),
          });
          const json = await readJson(res);
          if (!res.ok || json?.success === false) {
            setToast({ type: 'error', text: extractErrorMsg(json, `Update Failed (${res.status})`) });
            return;
          }
          await fetchAll();
          broadcastChange('dealers');
          setToast({ type: 'success', text: nextActive ? `${dealer.name} Restored` : `${dealer.name} Archived` });
        } catch (err) {
          console.warn('Archive dealer failed:', err);
          setToast({ type: 'error', text: 'Failed To Update Dealer. Please Try Again.' });
        } finally {
          setBusyDealerId(null);
        }
      },
      {
        confirmLabel: nextActive ? 'Restore' : 'Deactivate',
        cancelLabel: 'Cancel',
        variant: nextActive ? 'info' : 'warning',
      }
    );
  }

  function handleDeleteDealer(dealer) {
    requestConfirm(
      `Delete ${dealer.name} From The Roster? This Cannot Be Undone.`,
      async () => {
        setBusyDealerId(dealer.id);
        try {
          const res = await commanderFetch(`/api/commander/dealers/${dealer.id}`, { method: 'DELETE' });
          const json = await readJson(res);
          if (!res.ok || json?.success === false) {
            setToast({ type: 'error', text: extractErrorMsg(json, `Delete Failed (${res.status})`) });
            return;
          }
          await fetchAll();
          broadcastChange('dealers');
          setToast({ type: 'success', text: `${dealer.name} Deleted` });
        } catch (err) {
          console.warn('Delete dealer failed:', err);
          setToast({ type: 'error', text: 'Failed To Delete Dealer. Please Try Again.' });
        } finally {
          setBusyDealerId(null);
        }
      },
      { confirmLabel: 'Delete Dealer', cancelLabel: 'Cancel', variant: 'danger' }
    );
  }

  /* ─── Derived Data ─────────────────────────────────────────── */

  const activeRotationByDealer = useMemo(() => {
    const map = {};
    for (const r of rotations) {
      if (!r || r.ended_at) continue;
      const did = r.commander_dealers?.id || r.dealer_id;
      if (did && map[did] === undefined) {
        map[did] = r;
      }
    }
    return map;
  }, [rotations]);

  const downsTodayByDealer = useMemo(() => {
    const counts = {};
    for (const r of rotations) {
      const did = r?.commander_dealers?.id || r?.dealer_id;
      if (did) counts[did] = (counts[did] || 0) + 1;
    }
    return counts;
  }, [rotations]);

  // Compute previous table per rotation for accurate Rotation History (Table X -> Table Y)
  const historyWithPrev = useMemo(() => {
    const chronological = [...rotations].sort(
      (a, b) => new Date(a.started_at || 0).getTime() - new Date(b.started_at || 0).getTime()
    );
    const prevByDealer = {};
    const prevTableMap = {};
    for (const r of chronological) {
      const did = r.commander_dealers?.id || r.dealer_id;
      const tblNum = r.commander_tables?.table_number ?? r.table_number ?? null;
      prevTableMap[r.id] = prevByDealer[did] ?? null;
      if (did && tblNum != null) {
        prevByDealer[did] = tblNum;
      }
    }
    return [...rotations]
      .sort((a, b) => new Date(b.started_at || 0).getTime() - new Date(a.started_at || 0).getTime())
      .map(r => ({ ...r, _prevTableNumber: prevTableMap[r.id] ?? null }));
  }, [rotations]);

  const enrichedDealers = useMemo(() => {
    return dealers
      .filter(d => (showArchived ? d.is_active === false : d.is_active !== false))
      .map(d => {
        const rot = activeRotationByDealer[d.id];
        const tableNum = rot ? (rot.commander_tables?.table_number ?? rot.table_number) : null;
        const matchedTable = tableNum != null
          ? tables.find(t => String(t.table_number) === String(tableNum))
          : null;
        const activeGame = getTableActiveGame(matchedTable || rot?.commander_tables);
        const gameLabel = activeGame?.game_type
          ? `${String(activeGame.game_type).toUpperCase()}${activeGame.stakes ? ` ${activeGame.stakes}` : ''}`
          : '';
        return rot
          ? { ...d, current_table: tableNum, rotation_started: rot.started_at, current_game_label: gameLabel, down_minutes: downMinutes }
          : d;
      })
      .filter(d =>
        (d.name || '').toLowerCase().includes(debouncedSearchQuery.toLowerCase()) ||
        (d.employee_id || '').toLowerCase().includes(debouncedSearchQuery.toLowerCase())
      );
  }, [dealers, showArchived, activeRotationByDealer, tables, debouncedSearchQuery, downMinutes]);

  // Keep full active dealer roster with live current_table available to badge QR scans regardless of search filter
  enrichedDealersRef.current = useMemo(() => {
    return dealers
      .filter((d) => d.is_active !== false)
      .map((d) => {
        const rot = activeRotationByDealer[d.id];
        const tableNum = rot ? (rot.commander_tables?.table_number ?? rot.table_number) : null;
        return rot ? { ...d, current_table: tableNum, rotation_started: rot.started_at } : d;
      });
  }, [dealers, activeRotationByDealer]);

  const activeDealers = enrichedDealers.filter(d => d.current_table != null);
  // Every staff account is on the roster so its badge works. Only people in the
  // rotation pool are counted as available.
  const otherStaff = showArchived ? [] : enrichedDealers.filter(d => d.current_table == null && d.in_rotation_pool === false);
  const inPool = showArchived ? enrichedDealers : enrichedDealers.filter(d => d.in_rotation_pool !== false);
  const breakDealers = inPool.filter(d => d.current_table == null && d.current_status === 'on_break');
  const availableDealers = inPool.filter(
    d => d.current_table == null && d.current_status !== 'on_break' && d.current_status !== 'off_duty'
  );
  const offDutyDealers = inPool.filter(d => d.current_table == null && d.current_status === 'off_duty');
  const archivedCount = dealers.filter(d => d.is_active === false).length;

  if (!staff) {
    return (
      <CommanderLayout title="Dealer Management" backHref="/commander/dashboard?card=floor">
        <div className="cmd-page flex items-center justify-center">
          <Loader2 className="w-8 h-8 animate-spin text-[#F2F7FF]" />
        </div>
      </CommanderLayout>
    );
  }

  return (
    <CommanderLayout title="Dealer Management" backHref="/commander/dashboard?card=floor">
      <SEOHead title="Commander - Dealer Management" description="Club Commander Dealer Roster And Rotation Management." noindex={true} />
      <div className="cmd-page">
        <PageBar
          title="Dealer Management"
          summary="Manage Your Dealer Roster, Certifications, Break Status, And Table Rotations. Jump To The Live Rotation Board For One-Tap String Pushing."
          status={`${activeDealers.length} Dealing · ${breakDealers.length} Break · ${availableDealers.length} Available`}
          className="max-w-4xl mx-auto px-4 py-1.5"
        >
          <div className="flex items-center gap-2 ml-auto flex-wrap">
            <SatinButton
              variant="secondary"
              size="sm"
              pressed={showFairnessOptimizer}
              onClick={() => setShowFairnessOptimizer((prev) => !prev)}
              className="flex items-center gap-1.5 px-3 py-2 min-h-[44px] text-sm font-semibold text-[#F2F7FF]"
            >
              <Scale className="w-4 h-4" />
              Fairness Optimizer
            </SatinButton>
            <SatinButton
              variant="secondary"
              size="sm"
              pressed={showTokeSeals}
              data-testid="dealers-toggle-toke-seals"
              onClick={() => setShowTokeSeals((prev) => !prev)}
              className="flex items-center gap-1.5 px-3 py-2 min-h-[44px] text-sm font-semibold text-[#F2F7FF]"
            >
              <DollarSign className="w-4 h-4" />
              Toke Seals &amp; Fairness
            </SatinButton>
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={() => setShowTokePoolModal(true)}
              className="flex items-center gap-1.5 px-3 py-2 min-h-[44px] text-[#F2F7FF] text-sm font-semibold"
            >
              <DollarSign className="w-4 h-4" />
              Toke Pool
            </SatinButton>
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={() => router.push('/commander/dealer-portal')}
              data-testid="dealers-open-portal-btn"
              className="flex items-center gap-1.5 px-3 py-2 min-h-[44px] text-[#F2F7FF] text-sm font-semibold"
            >
              <Clock className="w-4 h-4" />
              Dealer Portal
            </SatinButton>
            <Link
              href="/commander/dealer-rotation"
              className="flex items-center gap-1.5 px-3 py-2 min-h-[44px] rounded-lg bg-[#0A1829] border border-[#2A4560] text-[#F2F7FF] hover:border-[#1054AE] text-sm font-semibold"
            >
              <ArrowRightLeft className="w-4 h-4" />
              Live Rotation Board
            </Link>
            {activeTab === 'dealers' && (
              <button
                type="button"
                onClick={() => setShowAddModal(true)}
                className="flex items-center gap-2 px-4 py-2 min-h-[44px] cmd-btn cmd-btn-primary"
              >
                <Plus className="w-4 h-4" />
                Add Dealer
              </button>
            )}
          </div>
        </PageBar>

        {/* Tabs */}
        <div className="max-w-4xl mx-auto px-4 flex flex-wrap items-center gap-1 border-b border-[#445E77]">
          <button
            type="button"
            onClick={() => setActiveTab('dealers')}
            className={`px-4 py-3 text-sm font-medium border-b-2 transition-colors ${activeTab === 'dealers'
              ? 'border-[#1054AE] text-[#F2F7FF]'
              : 'border-transparent text-[#BDD0E2] hover:text-white'
              }`}
          >
            <Users className="w-4 h-4 inline-block mr-2" />
            Dealers
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('rotations')}
            className={`px-4 py-3 text-sm font-medium border-b-2 transition-colors ${activeTab === 'rotations'
              ? 'border-[#1054AE] text-[#F2F7FF]'
              : 'border-transparent text-[#BDD0E2] hover:text-white'
              }`}
          >
            <History className="w-4 h-4 inline-block mr-2" />
            Rotation History ({rotations.length})
          </button>
          {dealers.length > 0 && (
            <button
              type="button"
              onClick={async () => {
                try {
                  const { printBatchMemberCards } = await import('../../src/lib/commander/memberCardPrint');
                  // Only the code on the staff account scans at a table. This
                  // page used to make one up from the employee number.
                  const activeRoster = dealers.filter((d) => d && d.is_active !== false);
                  const printable = activeRoster
                    .filter((d) => d.badge_code)
                    .map((d) => ({
                      id: d.id,
                      display_name: d.name,
                      role: 'dealer',
                      member_number: d.badge_code,
                      qr_code: d.badge_code,
                    }));
                  setNoBadgeDealers(activeRoster.filter((d) => !d.badge_code).map((d) => d.name || 'Dealer'));
                  if (printable.length === 0) {
                    setToast({
                      type: 'error',
                      text: activeRoster.some((d) => d.has_staff_account)
                        ? 'Only An Owner Or Manager Can Print Badges'
                        : 'No Dealer Here Has A Staff Account To Print A Badge For',
                    });
                    return;
                  }
                  printBatchMemberCards(printable, { venueName: staff?.venue_name || 'Poker Club', badgeLabel: 'DEALER' });
                } catch {
                  setToast({ type: 'error', text: 'Unable To Open Dealer Badge Print Sheet' });
                }
              }}
              className="ml-auto my-1.5 px-3 py-1.5 min-h-[36px] cmd-btn cmd-btn-secondary text-xs font-semibold whitespace-nowrap"
            >
              Print Dealer Badges
            </button>
          )}
          {dealers.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setTestScanCode('');
                setTestScanResult(null);
                setTestScanOpen(true);
              }}
              className="my-1.5 px-3 py-1.5 min-h-[36px] cmd-btn cmd-btn-secondary text-xs font-semibold whitespace-nowrap"
            >
              Test-Scan Badge
            </button>
          )}
        </div>

        <SatinDialog
          id="dealer-test-scan-modal"
          open={testScanOpen}
          onDismiss={() => setTestScanOpen(false)}
          label="Test-Scan Dealer Badge"
          sheetClassName="max-w-md w-full p-5"
        >
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-[#F2F7FF]">Test-Scan Dealer Badge</h2>
              <button type="button" onClick={() => setTestScanOpen(false)} className="text-xs text-[#BDD0E2] hover:text-white px-2 py-1">Close</button>
            </div>
            <p className="text-xs text-[#BDD0E2]">
              Scan Or Paste A Staff Badge Or Club Card To See If It Will Scan In At A Table.
            </p>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const norm = String(testScanCode || '').trim();
                if (!norm) return;
                try {
                  const res = await commanderFetch('/api/commander/dealer/scan-in', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ qr_code: norm, dry_run: true }),
                  });
                  const json = await res.json().catch(() => ({}));
                  const dryPayload = apiData(json);
                  if (res.ok && json?.success && dryPayload?.verified) {
                    const d = dryPayload.dealer || {};
                    const games = Array.isArray(d.certified_games) && d.certified_games.length > 0
                      ? d.certified_games.join(', ').toUpperCase()
                      : 'All Games';
                    setTestScanResult({
                      ok: true,
                      name: d.name || norm,
                      status: 'Ready For Table Tablets',
                      games,
                    });
                    return;
                  }
                  setTestScanResult({
                    ok: false,
                    name: norm.toUpperCase(),
                    status: apiError(json, 'This Badge Could Not Be Checked. Please Try Again.'),
                    games: null,
                  });
                } catch {
                  // Only the server knows whether a badge scans. Never guess here.
                  setTestScanResult({
                    ok: false,
                    name: norm.toUpperCase(),
                    status: 'Network Error. This Badge Was Not Checked.',
                    games: null,
                  });
                }
              }}
              className="flex gap-2"
            >
              <input
                type="text"
                value={testScanCode}
                onChange={(e) => setTestScanCode(e.target.value)}
                placeholder="STAFF-VENUE-CODE"
                aria-label="Dealer Badge Code"
                className="flex-1 px-3 py-2 rounded-lg bg-[#040D18] border border-[#445E77] text-sm text-[#F2F7FF]"
              />
              <SatinButton type="submit" variant="primary" size="sm" className="px-4 py-2 text-xs font-semibold">
                Verify
              </SatinButton>
            </form>
            {testScanResult && (
              <div role="status" className={`p-3 rounded-lg border text-xs ${testScanResult.ok ? 'bg-[#1054AE]/20 border-[#1054AE] text-[#F2F7FF]' : 'bg-[#EF4444]/15 border-[#EF4444]/60 text-[#FCA5A5]'}`}>
                <p className="font-bold">{testScanResult.name}</p>
                <p className="mt-0.5">{testScanResult.status}</p>
                {testScanResult.games && <p className="mt-0.5 opacity-80">Certified: {testScanResult.games}</p>}
              </div>
            )}
          </div>
        </SatinDialog>

        <main className="max-w-4xl mx-auto px-4 py-6 space-y-6">
          {noBadgeDealers.length > 0 && (
            <div role="status" data-testid="dealers-without-badges" className="cmd-panel p-4 border-[#1054AE] flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm font-bold text-[#F2F7FF]">
                  {`${noBadgeDealers.length} Not Printed: A Staff Account Is Needed To Scan In`}
                </p>
                <p className="text-xs text-[#BDD0E2]">{noBadgeDealers.join(', ')}</p>
                <Link href="/commander/staff" className="inline-flex items-center min-h-[44px] text-xs font-bold text-[#F2F7FF] underline">
                  Add Them Under Staff
                </Link>
              </div>
              <button type="button" onClick={() => setNoBadgeDealers([])} className="min-h-[44px] px-2 text-xs text-[#BDD0E2] hover:text-white">Close</button>
            </div>
          )}
          {missingStaffDealers.length > 0 && (
            <div className="cmd-panel p-4 border-[#1054AE] flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
              <div>
                <p className="text-sm font-bold text-[#F2F7FF]">
                  {missingStaffDealers.length} Staff Dealer{missingStaffDealers.length === 1 ? '' : 's'} Not In The Push String Yet
                </p>
                <p className="text-xs text-[#BDD0E2]">
                  Their Badges Already Work. Sync To Put Them In The Rotation Before They Scan In.
                </p>
              </div>
              <button
                type="button"
                disabled={syncingRoster}
                onClick={async () => {
                  setSyncingRoster(true);
                  try {
                    const res = await commanderFetch('/api/commander/dealers/sync-from-staff', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ venue_id: venueId }),
                    });
                    const json = await readJson(res);
                    if (res.ok && json?.success) {
                      const payload = apiData(json);
                      const cnt = payload.synced_count || 0;
                      const failedCnt = payload.failed_count || 0;
                      if (failedCnt > 0) {
                        setToast({
                          type: 'error',
                          text: cnt > 0
                            ? `Synced ${cnt}, ${failedCnt} Failed To Sync`
                            : 'Failed To Sync Dealer Roster',
                        });
                      } else {
                        setMissingStaffDealers([]);
                        setToast({
                          type: 'success',
                          text: cnt === 1
                            ? 'Synced 1 Dealer To Active Roster'
                            : `Synced ${cnt} Dealers To Active Roster`,
                        });
                      }
                      if (cnt > 0) broadcastChange('dealers');
                      fetchAll();
                    } else {
                      setToast({ type: 'error', text: apiError(json, 'Failed To Sync Dealer Roster') });
                    }
                  } catch {
                    setToast({ type: 'error', text: 'Failed To Sync Dealer Roster' });
                  } finally {
                    setSyncingRoster(false);
                  }
                }}
                className="px-4 py-2 min-h-[44px] cmd-btn cmd-btn-primary text-xs font-bold whitespace-nowrap"
              >
                {syncingRoster ? 'Syncing...' : 'Sync To Dealer Roster'}
              </button>
            </div>
          )}
          {showFairnessOptimizer && venueId && (
            <DealerFairnessOptimizerPanel
              venueId={venueId}
              requestConfirm={requestConfirm}
              onClose={() => setShowFairnessOptimizer(false)}
              onApplied={(msg) => {
                fetchAll();
                setToast({ type: 'success', text: msg || 'Fair Rotation Applied' });
              }}
            />
          )}
          {showTokeSeals && venueId && (
            <TokeDropSealPanel venueId={venueId} currentStaffId={staff?.id || ''} />
          )}
          {venueId && <DealerRotationSchedulePanel venueId={venueId} refreshKey={rosterVersion} />}
          {venueId && <DealerTokeSettlementPanel venueId={venueId} onNotify={setToast} />}
          {loadError ? (
            <LoadError message={loadError} onRetry={() => fetchAll()} />
          ) : activeTab === 'dealers' ? (
            <>
              {/* Search + Active/Archived Filter */}
              <div className="flex flex-col sm:flex-row gap-3">
                <div className="relative flex-1">
                  <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-[#7F97B0]" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search Dealers..."
                    className="w-full h-12 pl-12 pr-4 cmd-input"
                  />
                </div>
                {archivedCount > 0 && (
                  <SatinChip
                    selected={showArchived}
                    onClick={() => setShowArchived(!showArchived)}
                    className="h-12 px-4 text-sm font-semibold flex items-center justify-center gap-2"
                  >
                    <Archive className="w-4 h-4" />
                    {showArchived ? 'Showing Archived' : `Archived (${archivedCount})`}
                  </SatinChip>
                )}
              </div>

              {loading ? (
                <div className="flex justify-center py-12">
                  <Loader2 className="w-8 h-8 animate-spin text-[#F2F7FF]" />
                </div>
              ) : showArchived ? (
                enrichedDealers.length === 0 ? (
                  <div className="cmd-panel p-8 text-center text-[#BDD0E2]">No Archived Dealers</div>
                ) : (
                  <section>
                    <h2 className="font-semibold text-white mb-3">Archived Dealers ({enrichedDealers.length})</h2>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      {enrichedDealers.map(dealer => (
                        <DealerCard
                          key={dealer.id}
                          dealer={dealer}
                          downsCount={downsTodayByDealer[dealer.id] || 0}
                          nowMs={now}
                          busy={busyDealerId === dealer.id}
                          onEdit={setEditingDealer}
                          onRotate={setRotatingDealer}
                          onBreak={(d) => handleStatusAction(d, 'break')}
                          onReturn={(d) => handleStatusAction(d, 'return')}
                          onClockOff={handleClockOff}
                          onToggleArchive={handleToggleArchive}
                          onDelete={handleDeleteDealer}
                        />
                      ))}
                    </div>
                  </section>
                )
              ) : (
                <>
                  {/* On Tables */}
                  {activeDealers.length > 0 && (
                    <section>
                      <h2 className="font-semibold text-white mb-3 flex items-center gap-2">
                        <Clock className="w-5 h-5 text-[#F2F7FF]" />
                        On Tables ({activeDealers.length})
                      </h2>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        {activeDealers.map(dealer => (
                          <DealerCard
                            key={dealer.id}
                            dealer={dealer}
                            downsCount={downsTodayByDealer[dealer.id] || 0}
                            nowMs={now}
                            busy={busyDealerId === dealer.id}
                            onEdit={setEditingDealer}
                            onRotate={setRotatingDealer}
                            onBreak={(d) => handleStatusAction(d, 'break')}
                            onReturn={(d) => handleStatusAction(d, 'return')}
                            onClockOff={handleClockOff}
                            onToggleArchive={handleToggleArchive}
                            onDelete={handleDeleteDealer}
                          />
                        ))}
                      </div>
                    </section>
                  )}

                  {/* On Break */}
                  {breakDealers.length > 0 && (
                    <section>
                      <h2 className="font-semibold text-white mb-3 flex items-center gap-2">
                        <Coffee className="w-5 h-5 text-[#F2F7FF]" />
                        On Break ({breakDealers.length})
                      </h2>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        {breakDealers.map(dealer => (
                          <DealerCard
                            key={dealer.id}
                            dealer={dealer}
                            downsCount={downsTodayByDealer[dealer.id] || 0}
                            nowMs={now}
                            busy={busyDealerId === dealer.id}
                            onEdit={setEditingDealer}
                            onRotate={setRotatingDealer}
                            onBreak={(d) => handleStatusAction(d, 'break')}
                            onReturn={(d) => handleStatusAction(d, 'return')}
                            onClockOff={handleClockOff}
                            onToggleArchive={handleToggleArchive}
                            onDelete={handleDeleteDealer}
                          />
                        ))}
                      </div>
                    </section>
                  )}

                  {/* Available */}
                  {availableDealers.length > 0 && (
                    <section>
                      <h2 className="font-semibold text-white mb-3">
                        Available ({availableDealers.length})
                      </h2>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        {availableDealers.map(dealer => (
                          <DealerCard
                            key={dealer.id}
                            dealer={dealer}
                            downsCount={downsTodayByDealer[dealer.id] || 0}
                            nowMs={now}
                            busy={busyDealerId === dealer.id}
                            onEdit={setEditingDealer}
                            onRotate={setRotatingDealer}
                            onBreak={(d) => handleStatusAction(d, 'break')}
                            onReturn={(d) => handleStatusAction(d, 'return')}
                            onClockOff={handleClockOff}
                            onToggleArchive={handleToggleArchive}
                            onDelete={handleDeleteDealer}
                          />
                        ))}
                      </div>
                    </section>
                  )}

                  {/* Staff who can deal but have not scanned in today */}
                  {otherStaff.length > 0 && (
                    <section>
                      <h2 className="font-semibold text-[#BDD0E2]">
                        {`${otherStaff.length} Other Staff Who Can Deal`}
                      </h2>
                      <p className="text-xs text-[#9FB3C8] mb-3">
                        They Join The Rotation For The Day When They Scan In Or Are Put On A Table.
                      </p>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        {otherStaff.map(dealer => (
                          <DealerCard
                            key={dealer.id}
                            dealer={dealer}
                            downsCount={downsTodayByDealer[dealer.id] || 0}
                            nowMs={now}
                            busy={busyDealerId === dealer.id}
                            onEdit={setEditingDealer}
                            onRotate={setRotatingDealer}
                            onBreak={(d) => handleStatusAction(d, 'break')}
                            onReturn={(d) => handleStatusAction(d, 'return')}
                            onClockOff={handleClockOff}
                            onToggleArchive={handleToggleArchive}
                            onDelete={handleDeleteDealer}
                          />
                        ))}
                      </div>
                    </section>
                  )}

                  {/* Off Duty */}
                  {offDutyDealers.length > 0 && (
                    <section>
                      <h2 className="font-semibold text-[#BDD0E2] mb-3 flex items-center gap-2">
                        <Power className="w-5 h-5 text-[#9FB3C8]" />
                        Off Duty ({offDutyDealers.length})
                      </h2>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        {offDutyDealers.map(dealer => (
                          <DealerCard
                            key={dealer.id}
                            dealer={dealer}
                            downsCount={downsTodayByDealer[dealer.id] || 0}
                            nowMs={now}
                            busy={busyDealerId === dealer.id}
                            onEdit={setEditingDealer}
                            onRotate={setRotatingDealer}
                            onBreak={(d) => handleStatusAction(d, 'break')}
                            onReturn={(d) => handleStatusAction(d, 'return')}
                            onClockOff={handleClockOff}
                            onToggleArchive={handleToggleArchive}
                            onDelete={handleDeleteDealer}
                          />
                        ))}
                      </div>
                    </section>
                  )}

                  {enrichedDealers.length === 0 && (
                    <div className="cmd-panel p-8 text-center">
                      <Users className="w-12 h-12 text-[#7F97B0] mx-auto mb-3" />
                      <p className="text-[#BDD0E2]">No Dealers Found</p>
                      <button
                        type="button"
                        onClick={() => setShowAddModal(true)}
                        className="mt-4 px-6 py-2 cmd-btn cmd-btn-primary"
                      >
                        Add First Dealer
                      </button>
                    </div>
                  )}
                </>
              )}
            </>
          ) : (
            <>
              {/* Rotation History */}
              <div className="cmd-panel">
                <div className="p-4 border-b border-[#445E77] flex items-center justify-between">
                  <h2 className="font-semibold text-white">Today&apos;s Rotation History</h2>
                  <span className="text-sm text-[#BDD0E2]">{historyWithPrev.length} Total</span>
                </div>

                {historyWithPrev.length === 0 ? (
                  <div className="p-8 text-center">
                    <RotateCw className="w-12 h-12 text-[#7F97B0] mx-auto mb-3" />
                    <p className="text-[#BDD0E2]">No Rotation History Yet</p>
                    <p className="text-sm text-[#7F97B0] mt-1">
                      Rotations Will Appear Here When Dealers Are Moved Between Tables
                    </p>
                  </div>
                ) : (
                  <div className="divide-y divide-[#445E77]">
                    {historyWithPrev.map((rotation) => {
                      const dealer = dealers.find(d => d.id === rotation.dealer_id);
                      const toTableNum = rotation.commander_tables?.table_number ?? rotation.table_number
                        ?? tables.find(t => t.id === rotation.table_id)?.table_number ?? null;
                      const fromLabel = rotation._prevTableNumber != null
                        ? `Table ${rotation._prevTableNumber}`
                        : 'Start';
                      const toLabel = toTableNum != null ? `Table ${toTableNum}` : 'Off';
                      const isActive = !rotation.ended_at;
                      const mins = isActive
                        ? minutesSince(rotation.started_at, now)
                        : durationMinutes(rotation.started_at, rotation.ended_at);

                      return (
                        <div key={rotation.id} className="p-4 flex items-center gap-4">
                          <div className={`w-10 h-10 rounded-full flex items-center justify-center flex-shrink-0 ${isActive ? 'bg-[#1054AE]/15' : 'bg-[#1054AE]/15'}`}>
                            <RotateCw className={`w-5 h-5 ${isActive ? 'text-[#F2F7FF]' : 'text-[#F2F7FF]'}`} />
                          </div>

                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2">
                              <p className="font-semibold text-white truncate">
                                {dealer?.name || rotation.commander_dealers?.name || rotation.dealer_name || 'Unknown Dealer'}
                              </p>
                              {isActive && (
                                <span className="px-2 py-0.5 rounded text-xs font-semibold bg-[#1054AE]/15 text-[#F2F7FF]">
                                  Active
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-2 text-sm text-[#BDD0E2]">
                              <span>{fromLabel}</span>
                              <ArrowRight className="w-4 h-4" />
                              <span>{toLabel}</span>
                              <span className="text-[#F2F7FF] font-semibold">· {mins}m</span>
                            </div>
                          </div>

                          <div className="text-right flex-shrink-0">
                            <p className="text-sm text-white">
                              {formatClientTime(rotation.started_at, { hour: 'numeric', minute: '2-digit' })}
                              {rotation.ended_at ? ` – ${formatClientTime(rotation.ended_at, { hour: 'numeric', minute: '2-digit' })}` : ''}
                            </p>
                            <p className="text-xs text-[#BDD0E2]">
                              {formatClientDate(rotation.started_at)}
                            </p>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Rotation Best Practices */}
              <div className="bg-[#0C55C0]/10 border border-[#2A4560] rounded-xl p-4 flex items-start gap-3">
                <AlertCircle className="w-5 h-5 text-[#F2F7FF] flex-shrink-0 mt-0.5" />
                <div>
                  <p className="font-medium text-[#F2F7FF]">Rotation Best Practices</p>
                  <ul className="text-sm text-[#BDD0E2] mt-1 space-y-1">
                    <li>{`Rotate Dealers Every ${downMinutes} Minutes To Keep Games Fresh`}</li>
                    <li>Match Dealer Certifications To Game Types</li>
                    <li>Track Down-Time To Ensure Fair Distribution</li>
                  </ul>
                </div>
              </div>
            </>
          )}
        </main>

        {/* Modals */}
        {showAddModal && (
          <AddDealerModal
            onSubmit={handleAddDealer}
            onClose={() => setShowAddModal(false)}
          />
        )}

        {editingDealer && (
          <AddDealerModal
            dealer={editingDealer}
            onSubmit={handleEditDealer}
            onClose={() => setEditingDealer(null)}
          />
        )}

        {rotatingDealer && (
          <RotateModal
            dealer={rotatingDealer}
            tables={tables}
            onSubmit={handleRotate}
            onClose={() => setRotatingDealer(null)}
          />
        )}

        {showTokePoolModal && (
          <TokePoolModal
            venueId={venueId}
            onClose={() => setShowTokePoolModal(false)}
            onFinalized={(msg) => setToast({ type: 'success', text: msg })}
          />
        )}
      </div>

      <ConfirmDialog />

      {/* TOAST */}
      {toast && (
        <div style={{
          position: 'fixed', bottom: 24, right: 24, zIndex: 9999,
          padding: '12px 20px', borderRadius: 12,
          background: toast.type === 'success' ? '#1054AE' : '#DC2626',
          color: '#fff', fontSize: 13, fontWeight: 600,
          boxShadow: '0 8px 32px rgba(0,0,0,0.4)',
          display: 'flex', alignItems: 'center', gap: 8,
          maxWidth: 360,
        }}>
          <span>{toast.text}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="Dismiss Notification"
            style={{
              background: 'none', border: 'none', color: '#fff',
              cursor: 'pointer', padding: 0, marginLeft: 8, display: 'flex', alignItems: 'center',
            }}
          >
            <X size={16} />
          </button>
        </div>
      )}
    </CommanderLayout>
  );
}
