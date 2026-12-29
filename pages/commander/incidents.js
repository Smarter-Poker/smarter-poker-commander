import CobaltWorkspace, { CobaltMetrics, CobaltSection } from '../../src/components/commander/shared/CobaltWorkspace';
/**
 * Staff Incident Management Page
 * /commander/incidents
 * Log, track, rule on, edit, reopen, print, and export disputes, rule violations, and safety issues.
 */
import { useState, useEffect, useCallback } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import {
  AlertTriangle, AlertCircle, Plus, Clock, User, Check, X, Search, Loader2,
  MapPin, Shield, Flame, Zap, Edit2, RotateCcw, Printer, Download, Flag,
  Gavel, Users, ShieldAlert, BookOpen, Video
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import PageBar from '../../src/components/commander/shared/PageBar';
import LoadError from '../../src/components/commander/shared/LoadError';
import { SatinButton, SatinChip, SatinDialog } from '../../src/components/commander/shared/Satin';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import useDebounce from '../../src/hooks/useDebounce';
import useClientNow from '../../src/hooks/useClientNow';
import useVisibilityPolling from '../../src/hooks/useVisibilityPolling';
import { busEmit } from '../../src/engine/EventBus';
import { getStaffSession } from '../../src/lib/commander/clientAuth';
import { hasRole, INCIDENT_ROLES } from '../../src/lib/commander/roleGuard';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { apiData, asArray, apiFailed, apiError, readJson } from '../../src/lib/commander/apiShape';
import {
  HARDWARE_SCAN_EVENT,
  isDriverLicenseScan,
  isMemberCardScan,
} from '../../src/lib/commander/hardwareWedge';
import { playScanTone, recordScanTelemetry } from '../../src/lib/commander/scanFeedback';
import { resolveIncidentNvrBookmarkUrl } from '../../src/lib/commander/surveillanceBookmark';

export { resolveIncidentNvrBookmarkUrl };

const RulebookLookupModal = dynamic(
  () => import('../../src/components/commander/ops/RulebookLookupModal'),
  { ssr: false }
);
const SurveillanceBookmarksPanel = dynamic(
  () => import('../../src/components/commander/incidents/SurveillanceBookmarksPanel'),
  { ssr: false }
);

const INCIDENT_TYPES = [
  { value: 'dispute', label: 'Player Dispute' },
  { value: 'rules_violation', label: 'Rules Violation' },
  { value: 'violation', label: 'House Rule Violation' },
  { value: 'behavior', label: 'Behavior Issue' },
  { value: 'safety', label: 'Safety Concern' },
  { value: 'security', label: 'Security Alert' },
  { value: 'theft', label: 'Theft / Missing Chips' },
  { value: 'medical', label: 'Medical Emergency' },
  { value: 'collusion', label: 'Collusion Warning' },
  { value: 'cheating', label: 'Cheating / Marking Cards' },
  { value: 'equipment', label: 'Equipment Issue' },
  { value: 'other', label: 'Other' },
];

const SEVERITY_LEVELS = [
  { value: 'low', label: 'Low', color: '#F2F7FF', icon: Shield },
  { value: 'medium', label: 'Medium', color: '#F2F7FF', icon: AlertTriangle },
  { value: 'high', label: 'High', color: '#F2F7FF', icon: Flame },
  { value: 'critical', label: 'Critical', color: '#EF4444', icon: Zap },
];

const FLOOR_RULINGS = [
  '',
  'Verbal Warning',
  'Pot Ruling',
  '1-Orbit Penalty',
  '24-Hour Suspension',
  'Indefinite Ban',
  'Security Escort',
  'Equipment Replaced',
  'No Action Needed',
];

function extractErrorMessage(json, fallback) {
  if (!json || typeof json !== 'object') return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (json.error && typeof json.error === 'object' && typeof json.error.message === 'string' && json.error.message.trim()) {
    return json.error.message.trim();
  }
  return fallback;
}

function escapeHtml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatElapsed(createdAt, nowDate) {
  if (!createdAt || !nowDate) return '--';
  const createdMs = new Date(createdAt).getTime();
  if (Number.isNaN(createdMs)) return '--';
  const mins = Math.max(0, Math.floor((nowDate.getTime() - createdMs) / 60000));
  if (mins < 1) return 'Just Now';
  if (mins < 60) return `${mins}m Ago`;
  if (mins < 1440) return `${Math.floor(mins / 60)}h Ago`;
  return `${Math.floor(mins / 1440)}d Ago`;
}

function IncidentCard({ incident, now, onClick, nvrCameraMap }) {
  const sev = SEVERITY_LEVELS.find((s) => s.value === incident.severity) || SEVERITY_LEVELS[1];
  const typeInfo = INCIDENT_TYPES.find((t) => t.value === incident.incident_type) || INCIDENT_TYPES[INCIDENT_TYPES.length - 1];
  const elapsed = formatElapsed(incident.created_at, now);
  const cameraClipUrl = incident.nvr_bookmark_url || resolveIncidentNvrBookmarkUrl(nvrCameraMap, incident);

  return (
    <div className="space-y-1.5">
    <SatinButton
      variant="card"
      onClick={onClick}
      className="w-full text-left block p-3.5 transition-all active:scale-[0.99]"
      style={{ borderLeft: `4px solid ${incident.resolved ? '#1054AE' : sev.color}` }}
    >
      <div className="flex items-start justify-between mb-2 gap-2">
        <div className="flex items-center gap-2 flex-wrap">
          <span style={{
            background: `${sev.color}18`,
            color: sev.color,
            border: `1px solid ${sev.color}40`,
            padding: '2px 8px',
            borderRadius: 6,
            fontSize: 12,
            fontWeight: 700,
            letterSpacing: 0.5,
          }}>
            {sev.label}
          </span>
          <span style={{
            background: '#132A42',
            color: '#BDD0E2',
            padding: '2px 8px',
            borderRadius: 6,
            fontSize: 12,
            fontWeight: 600,
          }}>
            {typeInfo.label}
          </span>
          {incident.action_taken && (
            <span style={{
              background: '#0C55C025',
              color: '#F2F7FF',
              padding: '2px 8px',
              borderRadius: 6,
              fontSize: 12,
              fontWeight: 600,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
            }}>
              <Gavel size={12} /> {incident.action_taken}
            </span>
          )}
          {incident.follow_up_required && (
            <span style={{
              background: '#2D53D318',
              color: '#F2F7FF',
              border: '1px solid #2D53D340',
              padding: '2px 8px',
              borderRadius: 6,
              fontSize: 12,
              fontWeight: 700,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
            }}>
              <Flag size={12} /> Follow-Up
            </span>
          )}
          {incident.is_group_bolo && (
            <span
              data-testid="incident-group-bolo-badge"
              style={{
                background: '#EF444422',
                color: '#FCA5A5',
                border: '1px solid #EF444466',
                padding: '2px 8px',
                borderRadius: 6,
                fontSize: 12,
                fontWeight: 700,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
              }}
            >
              <ShieldAlert size={12} /> Corporate Group BOLO
            </span>
          )}
          {incident.nvr_bookmark_url && (
            <span
              data-testid="incident-nvr-bookmark-badge"
              style={{
                background: '#0C55C025',
                color: '#F2F7FF',
                border: '1px solid #1054AE66',
                padding: '2px 8px',
                borderRadius: 6,
                fontSize: 12,
                fontWeight: 700,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
              }}
            >
              <Video size={12} /> NVR Bookmark
            </span>
          )}
        </div>
        {incident.resolved ? (
          <span style={{
            background: '#2D53D318',
            color: '#F2F7FF',
            padding: '2px 8px',
            borderRadius: 6,
            fontSize: 12,
            fontWeight: 700,
            display: 'flex',
            alignItems: 'center',
            gap: 4,
            flexShrink: 0,
          }}>
            <Check size={12} /> Resolved
          </span>
        ) : (
          <span style={{
            background: '#EF444418',
            color: '#EF4444',
            padding: '2px 8px',
            borderRadius: 6,
            fontSize: 12,
            fontWeight: 700,
            display: 'flex',
            alignItems: 'center',
            gap: 4,
            flexShrink: 0,
          }}>
            <AlertCircle size={12} /> Open
          </span>
        )}
      </div>

      <p style={{
        color: '#FFFFFF',
        fontWeight: 600,
        fontSize: 14,
        marginBottom: 8,
        lineHeight: 1.4,
        display: '-webkit-box',
        WebkitLineClamp: 2,
        WebkitBoxOrient: 'vertical',
        overflow: 'hidden',
      }}>
        {incident.description}
      </p>

      <div style={{ display: 'flex', alignItems: 'center', gap: 12, fontSize: 12, color: '#BDD0E2', flexWrap: 'wrap' }}>
        {incident.table_number && (
          <span style={{ display: 'flex', alignItems: 'center', gap: 4, color: '#F2F7FF', fontWeight: 600 }}>
            <MapPin size={13} /> T{incident.table_number}
          </span>
        )}
        {asArray(incident.players_involved).length > 0 && (
          <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <Users size={13} /> {asArray(incident.players_involved).slice(0, 2).join(', ')}
            {asArray(incident.players_involved).length > 2 ? ` +${asArray(incident.players_involved).length - 2}` : ''}
          </span>
        )}
        <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <Clock size={13} /> {elapsed}
        </span>
        <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <User size={13} /> {incident.reported_by_name || 'Floor Staff'}
        </span>
      </div>
    </SatinButton>
    {cameraClipUrl && (
      <div className="flex justify-end px-1">
        <a
          href={cameraClipUrl}
          target="_blank"
          rel="noopener noreferrer"
          data-testid="incident-nvr-camera-link"
          className="min-h-[44px] px-3 py-2 rounded-lg bg-[#102238] border border-[#0C55C0] hover:bg-[#1054AE]/25 text-xs font-bold text-[#F2F7FF] inline-flex items-center gap-1.5"
        >
          <Video size={14} aria-hidden="true" />
          Open Camera (T-30s)
        </a>
      </div>
    )}
    </div>
  );
}

function IncidentFormModal({ venueId, venueTables, initialIncident, scannedPlayer, onSubmit, onClose }) {
  const isEdit = Boolean(initialIncident?.id);
  const [formData, setFormData] = useState({
    incident_type: initialIncident?.incident_type || 'dispute',
    severity: initialIncident?.severity || 'medium',
    table_id: initialIncident?.table_id || '',
    table_number: initialIncident?.table_number || '',
    player_id: initialIncident?.player_id || '',
    players_involved: asArray(initialIncident?.players_involved).join(', '),
    action_taken: initialIncident?.action_taken || '',
    witnesses: initialIncident?.witnesses || '',
    follow_up_required: Boolean(initialIncident?.follow_up_required),
    description: initialIncident?.description || '',
  });
  // Attach scanned player without remounting the modal so unsaved form fields are preserved
  useEffect(() => {
    if (!scannedPlayer) return;
    const scannedNames = asArray(scannedPlayer.players_involved).filter(Boolean);
    setFormData((prev) => {
      const existing = prev.players_involved.split(',').map((p) => p.trim()).filter(Boolean);
      const merged = [...existing];
      for (const n of scannedNames) {
        if (!merged.some((x) => x.toLowerCase() === n.toLowerCase())) merged.push(n);
      }
      return {
        ...prev,
        player_id: scannedPlayer.player_id || prev.player_id,
        players_involved: merged.join(', '),
      };
    });
  }, [scannedPlayer]);
  const [memberSearch, setMemberSearch] = useState('');
  const debouncedMemberSearch = useDebounce(memberSearch, 250);
  const [memberResults, setMemberResults] = useState([]);
  const [searchingMembers, setSearchingMembers] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [showRulebook, setShowRulebook] = useState(false);

  useEffect(() => {
    const q = debouncedMemberSearch.trim();
    if (!venueId || q.length < 2) {
      setMemberResults([]);
      return undefined;
    }
    const ctrl = new AbortController();
    setSearchingMembers(true);
    commanderFetch(`/api/commander/members?venue_id=${venueId}&search=${encodeURIComponent(q)}&limit=8`, { signal: ctrl.signal })
      .then((r) => readJson(r))
      .then((json) => {
        const d = apiData(json);
        const list = Array.isArray(json?.data) ? asArray(json.data) : asArray(d.members);
        setMemberResults(list);
      })
      .catch(() => {})
      .finally(() => setSearchingMembers(false));
    return () => ctrl.abort();
  }, [venueId, debouncedMemberSearch]);

  function selectLinkedMember(member) {
    const fullName = `${member.first_name || ''} ${member.last_name || ''}`.trim() || member.display_name || member.member_number || 'Member';
    setFormData((prev) => {
      const existing = prev.players_involved
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean);
      if (!existing.includes(fullName)) existing.push(fullName);
      return {
        ...prev,
        player_id: prev.player_id || member.id,
        players_involved: existing.join(', '),
      };
    });
    setMemberSearch('');
    setMemberResults([]);
  }

  async function handleSubmit(e) {
    e.preventDefault();
    if (!formData.description.trim() || submitting) return;
    setSubmitting(true);
    try {
      const cleanedPlayers = formData.players_involved
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean);

      await onSubmit({
        incident_type: formData.incident_type,
        severity: formData.severity,
        table_id: formData.table_id || null,
        table_number: formData.table_number.trim() || null,
        player_id: formData.player_id || null,
        players_involved: cleanedPlayers,
        action_taken: formData.action_taken || null,
        witnesses: formData.witnesses.trim() || null,
        follow_up_required: formData.follow_up_required,
        suspend_member_card: Boolean(formData.suspend_member_card),
        description: formData.description.trim(),
      });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <SatinDialog
        id="incident-form"
        open
        onDismiss={() => { if (!submitting && !showRulebook) onClose(); }}
        disableEscape={submitting || showRulebook}
        labelledBy="incident-form-title"
        sheetClassName="w-full max-w-[520px] max-h-[90vh] overflow-y-auto p-6"
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 18 }}>
          <h2 id="incident-form-title" style={{ color: '#FFFFFF', fontSize: 18, fontWeight: 800 }}>
            {isEdit ? 'Edit Incident Report' : 'Report Incident'}
          </h2>
          <SatinButton
            variant="secondary"
            size="sm"
            disabled={submitting}
            onClick={onClose}
            aria-label="Close Modal"
            className="p-2"
          >
            <X size={18} />
          </SatinButton>
        </div>

        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {/* Incident Type */}
          <div>
            <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#BDD0E2', marginBottom: 6 }}>Type Of Incident</label>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
              {INCIDENT_TYPES.map((type) => (
                <SatinChip
                  key={type.value}
                  selected={formData.incident_type === type.value}
                  onClick={() => setFormData((prev) => ({ ...prev, incident_type: type.value }))}
                  className="px-3 py-2.5 text-[13px] font-semibold justify-start text-left"
                >
                  {type.label}
                </SatinChip>
              ))}
            </div>
          </div>

          {/* Severity */}
          <div>
            <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#BDD0E2', marginBottom: 6 }}>Severity Level</label>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 6 }}>
              {SEVERITY_LEVELS.map((level) => (
                <SatinChip
                  key={level.value}
                  selected={formData.severity === level.value}
                  tone={level.value === 'critical' ? 'danger' : 'default'}
                  onClick={() => setFormData((prev) => ({ ...prev, severity: level.value }))}
                  className="py-2 px-1 text-xs font-bold justify-center"
                >
                  {level.label}
                </SatinChip>
              ))}
            </div>
          </div>

          {/* Live Venue Table Picker + Floor Ruling */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <div>
              <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#BDD0E2', marginBottom: 6 }}>Table</label>
              {venueTables.length > 0 ? (
                <select
                  value={formData.table_id || (formData.table_number ? `num:${formData.table_number}` : '')}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (!val) {
                      setFormData((prev) => ({ ...prev, table_id: '', table_number: '' }));
                    } else if (val.startsWith('num:')) {
                      setFormData((prev) => ({ ...prev, table_id: '', table_number: val.slice(4) }));
                    } else {
                      const found = venueTables.find((t) => String(t.id) === String(val));
                      setFormData((prev) => ({
                        ...prev,
                        table_id: found?.id || val,
                        table_number: found?.table_number != null ? String(found.table_number) : '',
                      }));
                    }
                  }}
                  style={{ width: '100%', height: 42, padding: '0 10px', background: '#040D18', border: '2px solid #2A4560', borderRadius: 8, color: '#FFFFFF', fontSize: 13, boxSizing: 'border-box' }}
                >
                  <option value="">No Specific Table</option>
                  {venueTables.map((t) => (
                    <option key={t.id} value={t.id}>
                      Table {t.table_number}{t.game_type ? ` (${String(t.game_type).toUpperCase()} ${t.stakes || ''})`.trim() : ''}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type="text"
                  value={formData.table_number}
                  onChange={(e) => setFormData((prev) => ({ ...prev, table_number: e.target.value }))}
                  placeholder="E.g. 5"
                  style={{ width: '100%', height: 42, padding: '0 12px', background: '#040D18', border: '2px solid #2A4560', borderRadius: 8, color: '#FFFFFF', fontSize: 14, boxSizing: 'border-box' }}
                />
              )}
            </div>

            <div>
              <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#BDD0E2', marginBottom: 6 }}>Floor Ruling / Action Taken</label>
              <select
                value={formData.action_taken}
                onChange={(e) => setFormData((prev) => ({ ...prev, action_taken: e.target.value }))}
                style={{ width: '100%', height: 42, padding: '0 10px', background: '#040D18', border: '2px solid #2A4560', borderRadius: 8, color: '#FFFFFF', fontSize: 13, boxSizing: 'border-box' }}
              >
                <option value="">Select Ruling (Optional)...</option>
                {FLOOR_RULINGS.filter(Boolean).map((r) => (
                  <option key={r} value={r}>{r}</option>
                ))}
              </select>
            </div>
          </div>

          {/* Linked Member Autocomplete (IN-P1-1) */}
          <div style={{ position: 'relative' }}>
            <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#BDD0E2', marginBottom: 6 }}>
              Link Member Profile (Search Club Roster)
            </label>
            <input
              type="text"
              value={memberSearch}
              onChange={(e) => setMemberSearch(e.target.value)}
              placeholder="Search Member By Name Or Card #..."
              style={{ width: '100%', height: 42, padding: '0 12px', background: '#040D18', border: '2px solid #2A4560', borderRadius: 8, color: '#FFFFFF', fontSize: 13, boxSizing: 'border-box' }}
            />
            {searchingMembers && (
              <div style={{ fontSize: 12, color: '#9FB3C8', marginTop: 4 }}>Searching Members...</div>
            )}
            {memberResults.length > 0 && (
              <div style={{ marginTop: 4, background: '#040D18', border: '1px solid #445E77', borderRadius: 8, overflow: 'hidden' }}>
                {memberResults.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => selectLinkedMember(m)}
                    style={{
                      width: '100%',
                      padding: '8px 12px',
                      background: 'transparent',
                      border: 'none',
                      borderBottom: '1px solid #2A4560',
                      color: '#F2F7FF',
                      fontSize: 13,
                      textAlign: 'left',
                      cursor: 'pointer',
                      display: 'flex',
                      justifyContent: 'space-between',
                    }}
                  >
                    <span>{`${m.first_name || ''} ${m.last_name || ''}`.trim() || m.display_name || 'Member'}</span>
                    <span style={{ fontSize: 12, color: '#F2F7FF' }}>{m.member_number || m.membership_status || 'Link'}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Players Involved + Witnesses */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <div>
              <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#BDD0E2', marginBottom: 6 }}>Players Involved</label>
              <input
                type="text"
                value={formData.players_involved}
                onChange={(e) => setFormData((prev) => ({ ...prev, players_involved: e.target.value }))}
                placeholder="John D., Mike S."
                style={{ width: '100%', height: 42, padding: '0 12px', background: '#040D18', border: '2px solid #2A4560', borderRadius: 8, color: '#FFFFFF', fontSize: 13, boxSizing: 'border-box' }}
              />
            </div>
            <div>
              <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#BDD0E2', marginBottom: 6 }}>Witnesses (Optional)</label>
              <input
                type="text"
                value={formData.witnesses}
                onChange={(e) => setFormData((prev) => ({ ...prev, witnesses: e.target.value }))}
                placeholder="Dealer Sam, Seat 4"
                style={{ width: '100%', height: 42, padding: '0 12px', background: '#040D18', border: '2px solid #2A4560', borderRadius: 8, color: '#FFFFFF', fontSize: 13, boxSizing: 'border-box' }}
              />
            </div>
          </div>

          {/* Description */}
          <div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 6 }}>
              <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#BDD0E2' }}>Description *</label>
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={() => setShowRulebook(true)}
                className="px-2.5 py-1 text-xs font-bold text-[#F2F7FF] inline-flex items-center gap-1.5"
              >
                <BookOpen size={13} /> Cite TDA Rule
              </SatinButton>
            </div>
            <textarea
              value={formData.description}
              onChange={(e) => setFormData((prev) => ({ ...prev, description: e.target.value }))}
              placeholder="Describe What Happened..."
              rows={4}
              required
              style={{ width: '100%', padding: '10px 12px', background: '#040D18', border: '2px solid #2A4560', borderRadius: 8, color: '#FFFFFF', fontSize: 14, resize: 'vertical', boxSizing: 'border-box', fontFamily: 'inherit' }}
            />
          </div>

          {/* Follow-Up Required checkbox */}
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: '#BDD0E2', cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={formData.follow_up_required}
              onChange={(e) => setFormData((prev) => ({ ...prev, follow_up_required: e.target.checked }))}
            />
            <span>Flag For Management Follow-Up</span>
          </label>

          {formData.player_id && (
            <label
              data-testid="incident-suspend-card-checkbox"
              style={{
                display: 'flex', alignItems: 'center', gap: 8, fontSize: 13,
                color: '#FCA5A5', cursor: 'pointer', padding: '8px 10px',
                borderRadius: 8, border: '1px solid rgba(239,68,68,0.45)', background: 'rgba(239,68,68,0.12)',
              }}
            >
              <input
                type="checkbox"
                checked={Boolean(formData.suspend_member_card)}
                onChange={(e) => setFormData((prev) => ({ ...prev, suspend_member_card: e.target.checked }))}
              />
              <span>Immediately Suspend Card, Revoke Live Mobile Passes &amp; Broadcast Floor Alert</span>
            </label>
          )}

          <div style={{ display: 'flex', gap: 10, paddingTop: 4 }}>
            <SatinButton
              variant="secondary"
              onClick={onClose}
              className="flex-1 h-11 text-sm font-semibold justify-center"
            >
              Cancel
            </SatinButton>
            <SatinButton
              type="submit"
              variant={isEdit ? 'primary' : 'danger'}
              disabled={submitting || !formData.description.trim()}
              className="flex-1 h-11 text-sm font-bold flex items-center justify-center gap-1.5"
            >
              {submitting ? <Loader2 size={16} className="animate-spin" /> : (
                isEdit ? 'Save Changes' : <><AlertTriangle size={16} /> Report Incident</>
              )}
            </SatinButton>
          </div>
        </form>
      </SatinDialog>
      {showRulebook && (
        <RulebookLookupModal
          isOpen={showRulebook}
          onClose={() => setShowRulebook(false)}
          onSelectRule={(citation) => {
            if (citation) {
              setFormData((prev) => ({
                ...prev,
                description: prev.description.trim() ? `${prev.description.trim()} ${citation}` : citation,
              }));
            }
            setShowRulebook(false);
          }}
          selectLabel="Cite TDA Rule"
        />
      )}
    </>
  );
}

function IncidentDetailModal({
  incident,
  venueName,
  nvrCameraMap,
  canPromoteBolo = false,
  promotingBolo = false,
  onPromoteBolo,
  onResolve,
  onReopen,
  onEdit,
  onBanPlayer,
  onClose,
}) {
  const [resolution, setResolution] = useState('');
  const [actionTaken, setActionTaken] = useState(incident.action_taken || '');
  const [followUpRequired, setFollowUpRequired] = useState(Boolean(incident.follow_up_required));
  const [loading, setLoading] = useState(false);
  const [showRulebook, setShowRulebook] = useState(false);
  const detailCameraClipUrl = incident.nvr_bookmark_url || resolveIncidentNvrBookmarkUrl(nvrCameraMap, incident);

  const sev = SEVERITY_LEVELS.find((s) => s.value === incident.severity) || SEVERITY_LEVELS[1];
  const typeInfo = INCIDENT_TYPES.find((t) => t.value === incident.incident_type) || INCIDENT_TYPES[5];

  async function handleResolve() {
    if (!resolution.trim() || loading) return;
    setLoading(true);
    try {
      await onResolve(incident.id, {
        resolution: resolution.trim(),
        action_taken: actionTaken || undefined,
        follow_up_required: followUpRequired,
      });
    } finally {
      setLoading(false);
    }
  }

  async function handleReopenClick() {
    if (loading) return;
    setLoading(true);
    try {
      await onReopen(incident.id);
    } finally {
      setLoading(false);
    }
  }

  function handlePrintComplianceReport() {
    const createdStr = incident.created_at ? new Date(incident.created_at).toLocaleString() : 'Unknown';
    const resolvedStr = incident.resolved_at ? new Date(incident.resolved_at).toLocaleString() : 'Open';
    const html = `<!DOCTYPE html>
<html>
<head>
  <title>Incident Compliance Report - ${escapeHtml(incident.id)}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; color: #111; max-width: 720px; margin: 24px auto; padding: 0 16px; }
    h1 { font-size: 20px; margin: 0 0 6px; }
    .meta { border-bottom: 2px solid #111; padding-bottom: 10px; margin-bottom: 16px; font-size: 13px; color: #333; }
    table { width: 100%; border-collapse: collapse; margin-bottom: 16px; font-size: 13px; }
    td { padding: 7px 6px; border-bottom: 1px solid #ddd; vertical-align: top; }
    td.lbl { font-weight: 700; width: 32%; color: #222; }
    .box { border: 1px solid #ccc; padding: 12px; border-radius: 6px; white-space: pre-wrap; font-size: 13px; margin-bottom: 14px; }
    .sig { margin-top: 32px; display: flex; justify-content: space-between; font-size: 13px; }
    .sig-line { border-top: 1px solid #111; width: 45%; padding-top: 6px; }
  </style>
</head>
<body>
  <h1>Gaming Floor Incident &amp; Compliance Report</h1>
  <div class="meta">
    <div><strong>Venue:</strong> ${escapeHtml(venueName || 'Club Commander Poker Room')}</div>
    <div><strong>Incident ID:</strong> ${escapeHtml(incident.id)}</div>
    <div><strong>Printed:</strong> ${escapeHtml(new Date().toLocaleString())}</div>
  </div>
  <table>
    <tr><td class="lbl">Status</td><td>${incident.resolved ? 'Resolved' : 'Open'}${incident.follow_up_required ? ' (Follow-Up Required)' : ''}</td></tr>
    <tr><td class="lbl">Severity</td><td>${escapeHtml(sev.label)}</td></tr>
    <tr><td class="lbl">Category</td><td>${escapeHtml(typeInfo.label)}</td></tr>
    <tr><td class="lbl">Reported At</td><td>${escapeHtml(createdStr)}</td></tr>
    <tr><td class="lbl">Reported By</td><td>${escapeHtml(incident.reported_by_name || 'Floor Staff')}</td></tr>
    <tr><td class="lbl">Table</td><td>${incident.table_number ? `Table ${escapeHtml(incident.table_number)}` : 'Not Specified'}</td></tr>
    <tr><td class="lbl">Players Involved</td><td>${asArray(incident.players_involved).length > 0 ? escapeHtml(asArray(incident.players_involved).join(', ')) : 'None Listed'}</td></tr>
    <tr><td class="lbl">Floor Ruling / Action Taken</td><td>${escapeHtml(incident.action_taken || 'None Recorded')}</td></tr>
    <tr><td class="lbl">Witnesses</td><td>${escapeHtml(incident.witnesses || 'None Recorded')}</td></tr>
  </table>
  <h2>Incident Description</h2>
  <div class="box">${escapeHtml(incident.description)}</div>
  ${incident.resolved ? `
  <h2>Resolution</h2>
  <div class="box">${escapeHtml(incident.resolution || 'Resolved')}\n\nResolved By: ${escapeHtml(incident.resolved_by_name || 'Floor Staff')} At ${escapeHtml(resolvedStr)}</div>
  ` : ''}
  <div class="sig">
    <div class="sig-line">Floor Supervisor Signature</div>
    <div class="sig-line">Manager Review / Date</div>
  </div>
</body>
</html>`;

    const win = window.open('', '_blank', 'width=820,height=900');
    if (!win) return;
    win.document.write(html);
    win.document.close();
    win.focus();
    setTimeout(() => win.print(), 250);
  }

  return (
    <>
      <SatinDialog
        id="incident-detail"
        open
        tone={incident.severity === 'critical' ? 'danger' : 'info'}
        onDismiss={() => { if (!loading && !showRulebook) onClose(); }}
        disableEscape={loading || showRulebook}
        labelledBy="incident-detail-title"
        sheetClassName="w-full max-w-[520px] max-h-[90vh] overflow-y-auto p-6"
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 18, gap: 8 }}>
          <h2 id="incident-detail-title" style={{ color: '#FFFFFF', fontSize: 18, fontWeight: 800 }}>Incident Details</h2>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={handlePrintComplianceReport}
              title="Print Compliance Report"
              aria-label="Print Compliance Report"
              className="p-2 text-[#F2F7FF] flex items-center"
            >
              <Printer size={16} />
            </SatinButton>
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={() => onEdit(incident)}
              title="Edit Incident"
              aria-label="Edit Incident"
              className="p-2 flex items-center"
            >
              <Edit2 size={16} />
            </SatinButton>
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={onClose}
              aria-label="Close Details"
              className="p-2 flex items-center"
            >
              <X size={18} />
            </SatinButton>
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {/* Header badges */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ background: `${sev.color}18`, color: sev.color, border: `1px solid ${sev.color}40`, padding: '3px 10px', borderRadius: 6, fontSize: 12, fontWeight: 700 }}>
              {sev.label}
            </span>
            <span style={{ background: '#132A42', color: '#BDD0E2', padding: '3px 10px', borderRadius: 6, fontSize: 12, fontWeight: 600 }}>
              {typeInfo.label}
            </span>
            {incident.resolved && (
              <span style={{ background: '#2D53D318', color: '#F2F7FF', padding: '3px 10px', borderRadius: 6, fontSize: 12, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 4 }}>
                <Check size={12} /> Resolved
              </span>
            )}
            {incident.follow_up_required && (
              <span style={{ background: '#2D53D318', color: '#F2F7FF', border: '1px solid #2D53D340', padding: '3px 10px', borderRadius: 6, fontSize: 12, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 4 }}>
                <Flag size={12} /> Follow-Up Needed
              </span>
            )}
            {incident.is_group_bolo && (
              <span
                data-testid="incident-detail-group-bolo-badge"
                style={{ background: '#EF444422', color: '#FCA5A5', border: '1px solid #EF444466', padding: '3px 10px', borderRadius: 6, fontSize: 12, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 4 }}
              >
                <ShieldAlert size={12} /> Corporate Group BOLO
              </span>
            )}
            {incident.nvr_bookmark_url && (
              <span
                data-testid="incident-detail-nvr-bookmark-badge"
                style={{ background: '#0C55C025', color: '#F2F7FF', border: '1px solid #1054AE66', padding: '3px 10px', borderRadius: 6, fontSize: 12, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 4 }}
              >
                <Video size={12} /> NVR Bookmark
              </span>
            )}
          </div>

          {/* Info grid */}
          <div style={{ background: '#040D18', borderRadius: 10, padding: 14, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <div>
              <div style={{ fontSize: 12, color: '#9FB3C8', fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.5 }}>When</div>
              <div style={{ fontSize: 13, color: '#FFFFFF', fontWeight: 600 }}>
                {incident.created_at ? new Date(incident.created_at).toLocaleString() : 'Unknown'}
              </div>
            </div>
            {incident.table_number && (
              <div>
                <div style={{ fontSize: 12, color: '#9FB3C8', fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.5 }}>Table</div>
                <div style={{ fontSize: 13, color: '#F2F7FF', fontWeight: 600 }}>Table {incident.table_number}</div>
              </div>
            )}
            <div>
              <div style={{ fontSize: 12, color: '#9FB3C8', fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.5 }}>Reported By</div>
              <div style={{ fontSize: 13, color: '#FFFFFF', fontWeight: 600 }}>{incident.reported_by_name || 'Floor Staff'}</div>
            </div>
            {incident.action_taken && (
              <div>
                <div style={{ fontSize: 12, color: '#9FB3C8', fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.5 }}>Floor Ruling</div>
                <div style={{ fontSize: 13, color: '#F2F7FF', fontWeight: 600 }}>{incident.action_taken}</div>
              </div>
            )}
            {asArray(incident.players_involved).length > 0 && (
              <div style={{ gridColumn: '1 / -1' }}>
                <div style={{ fontSize: 12, color: '#9FB3C8', fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.5 }}>Players Involved</div>
                <div style={{ fontSize: 13, color: '#FFFFFF', fontWeight: 600 }}>{asArray(incident.players_involved).join(', ')}</div>
              </div>
            )}
            {incident.witnesses && (
              <div style={{ gridColumn: '1 / -1' }}>
                <div style={{ fontSize: 12, color: '#9FB3C8', fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.5 }}>Witnesses</div>
                <div style={{ fontSize: 13, color: '#BDD0E2', fontWeight: 500 }}>{incident.witnesses}</div>
              </div>
            )}
          </div>

          {/* Description - preserved exact inline style for smarterdesignPolish.law.test.js */}
          <div>
            <div style={{ fontSize: 12, color: '#9FB3C8', fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 4 }}>Description</div>
            <p style={{ fontSize: 14, color: '#F2F7FF', lineHeight: 1.5, whiteSpace: 'pre-wrap' }}>{incident.description}</p>
          </div>

          {detailCameraClipUrl && (
            <a
              href={detailCameraClipUrl}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="incident-detail-nvr-camera-link"
              className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl bg-[#102238] border border-[#0C55C0] hover:bg-[#1054AE]/25 text-[13px] font-bold text-[#F2F7FF] flex items-center justify-center gap-1.5"
            >
              <Video size={15} aria-hidden="true" />
              Open Camera (T-30s)
            </a>
          )}

          {canPromoteBolo && !incident.is_group_bolo && typeof onPromoteBolo === 'function' && (
            <SatinButton
              variant="primary"
              disabled={promotingBolo || loading}
              onClick={() => onPromoteBolo(incident)}
              data-testid="incident-promote-group-bolo-btn"
              className="w-full min-h-[44px] text-[13px] font-bold flex items-center justify-center gap-1.5"
            >
              {promotingBolo ? <Loader2 size={15} className="animate-spin" aria-hidden="true" /> : <ShieldAlert size={15} aria-hidden="true" />}
              {promotingBolo ? 'Promoting To Corporate Group BOLO...' : 'Promote To Corporate Group BOLO'}
            </SatinButton>
          )}

          {/* Ban / Exclusion Bridge (IN-P1-1) */}
          <SatinButton
            variant="danger"
            onClick={() => onBanPlayer(incident)}
            className="w-full h-11 sm:h-10 text-[13px] font-bold flex items-center justify-center gap-1.5"
          >
            <ShieldAlert size={15} /> Flag Or Ban Player In Responsible Gaming
          </SatinButton>

          {/* Resolution / Reopen */}
          {incident.resolved ? (
            <div style={{ background: '#2D53D314', border: '1px solid #2D53D335', borderRadius: 10, padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div>
                <div style={{ fontSize: 12, color: '#F2F7FF', fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 4 }}>Resolution</div>
                <div style={{ fontSize: 14, color: '#F2F7FF', lineHeight: 1.5 }}>{incident.resolution || 'Resolved'}</div>
                <div style={{ fontSize: 12, color: '#9FB3C8', marginTop: 6 }}>
                  {incident.resolved_by_name ? `Resolved By ${incident.resolved_by_name}` : 'Resolved'}
                  {incident.resolved_at ? ` On ${new Date(incident.resolved_at).toLocaleString()}` : ''}
                </div>
              </div>
              <SatinButton
                variant="secondary"
                disabled={loading}
                onClick={handleReopenClick}
                className="w-full h-11 sm:h-10 text-[13px] font-semibold text-[#F2F7FF] flex items-center justify-center gap-1.5"
              >
                {loading ? <Loader2 size={14} className="animate-spin" /> : <RotateCcw size={14} />}
                Reopen Incident
              </SatinButton>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div>
                <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#BDD0E2', marginBottom: 6 }}>Floor Ruling / Action Taken</label>
                <select
                  value={actionTaken}
                  onChange={(e) => setActionTaken(e.target.value)}
                  style={{ width: '100%', height: 40, padding: '0 10px', background: '#040D18', border: '2px solid #2A4560', borderRadius: 8, color: '#FFFFFF', fontSize: 13, boxSizing: 'border-box' }}
                >
                  <option value="">Select Ruling (Optional)...</option>
                  {FLOOR_RULINGS.filter(Boolean).map((r) => (
                    <option key={r} value={r}>{r}</option>
                  ))}
                </select>
              </div>

              <div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 6 }}>
                  <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#BDD0E2' }}>Resolution Notes *</label>
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    onClick={() => setShowRulebook(true)}
                    className="px-2.5 py-1 text-xs font-bold text-[#F2F7FF] inline-flex items-center gap-1.5"
                  >
                    <BookOpen size={13} /> Cite TDA Rule
                  </SatinButton>
                </div>
                <textarea
                  value={resolution}
                  onChange={(e) => setResolution(e.target.value)}
                  placeholder="Describe How This Incident Was Resolved..."
                  rows={3}
                  style={{ width: '100%', padding: '10px 12px', background: '#040D18', border: '2px solid #2A4560', borderRadius: 8, color: '#FFFFFF', fontSize: 14, resize: 'none', boxSizing: 'border-box', fontFamily: 'inherit' }}
                />
              </div>

              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: '#BDD0E2', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={followUpRequired}
                  onChange={(e) => setFollowUpRequired(e.target.checked)}
                />
                <span>Requires Follow-Up Review</span>
              </label>

              <button
                type="button"
                onClick={handleResolve}
                className="cmd-btn-primary"
                disabled={loading || !resolution.trim()}
                style={{
                  width: '100%',
                  height: 44,
                  color: '#FFFFFF',
                  borderRadius: 10,
                  fontSize: 14,
                  fontWeight: 700,
                  cursor: 'pointer',
                  opacity: (loading || !resolution.trim()) ? 0.5 : 1,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6,
                }}
              >
                {loading ? <Loader2 size={16} className="animate-spin" /> : <><Check size={16} /> Mark As Resolved</>}
              </button>
            </div>
          )}

          <SatinButton
            variant="secondary"
            onClick={onClose}
            className="w-full h-11 sm:h-[42px] text-sm font-semibold justify-center"
          >
            Close
          </SatinButton>
        </div>
      </SatinDialog>
      {showRulebook && (
        <RulebookLookupModal
          isOpen={showRulebook}
          onClose={() => setShowRulebook(false)}
          onSelectRule={(citation) => {
            if (citation) {
              setResolution((prev) => (prev.trim() ? `${prev.trim()} ${citation}` : citation));
            }
            setShowRulebook(false);
          }}
          selectLabel="Cite TDA Rule"
        />
      )}
    </>
  );
}

/* Page Help tour (Dan, 2026-10-17: the header words moved behind the "?"). */
const INCIDENT_STEPS = [
  {
    title: 'Report An Incident',
    body: 'Log A Dispute, Rule Violation Or Safety Issue With Live Table Picker, Linked Member, Floor Ruling, And Witnesses.',
    target: '[data-tour="inc-report"]',
  },
  {
    title: 'At A Glance',
    body: 'Open, High Or Critical, And Resolved Counts Update Live As Incidents Are Logged, Edited, And Closed.',
    target: '[data-tour="inc-stats"]',
  },
  {
    title: 'Search And Filter',
    body: 'Search By Player, Table, Ruling, Reporter, Or Detail, And Filter By Status, Severity, Type, Or Follow-Up.',
    target: '[data-tour="inc-search"]',
  },
  {
    title: 'Resolve, Print, Or Escalate',
    body: 'Tap An Incident To Edit, Resolve, Reopen, Print A Compliance Sheet, Or Jump To Responsible Gaming.',
  },
];

export default function IncidentsPage() {
  const router = useRouter();
  const [now, setNow] = useClientNow();

  useEffect(() => { busEmit.sessionStart('commander-incidents'); }, []);
  const [staff, setStaff] = useState(null);
  const [venueId, setVenueId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [incidents, setIncidents] = useState([]);
  const [venueTables, setVenueTables] = useState([]);
  const [nvrCameraMap, setNvrCameraMap] = useState(null);

  // Filters
  const [filter, setFilter] = useState('all');
  const [severityFilter, setSeverityFilter] = useState('all');
  const [typeFilter, setTypeFilter] = useState('all');
  const [followUpOnly, setFollowUpOnly] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const debouncedSearchQuery = useDebounce(searchQuery, 250);

  // Modals
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [scannedIncidentSeed, setScannedIncidentSeed] = useState(null);
  const [showRulebookModal, setShowRulebookModal] = useState(false);
  const [editingIncident, setEditingIncident] = useState(null);
  const [selectedIncident, setSelectedIncident] = useState(null);
  const [promotingBoloId, setPromotingBoloId] = useState(null);
  const [toast, setToast] = useState(null);
  const canPromoteBolo = hasRole(staff, INCIDENT_ROLES);

  // Hardware QR & Driver License PDF417 scan -> pre-fills a new Incident with verified member record
  useEffect(() => {
    if (!venueId) return undefined;
    const onHardwareScan = async (event) => {
      if (event?.defaultPrevented) return;
      const parsed = event?.detail;
      if (!isMemberCardScan(parsed) && !isDriverLicenseScan(parsed)) return;
      event.preventDefault();
      try {
        let member = null;
        let fallbackName = '';
        let serverErr = '';
        if (isDriverLicenseScan(parsed)) {
          const { parseAamva } = await import('../../vendor/commander-shared/src/lib/idscan/aamva.mjs');
          const rec = parseAamva(parsed.raw);
          fallbackName = `${rec?.fields?.first_name || ''} ${rec?.fields?.last_name || ''}`.trim();
          const idNum = String(rec?.fields?.id_number || '').trim().toLowerCase();
          const first = String(rec?.fields?.first_name || '').trim().toLowerCase();
          const last = String(rec?.fields?.last_name || '').trim().toLowerCase();
          const term = String(rec?.fields?.id_number || fallbackName).trim();
          if (term) {
            const res = await commanderFetch(`/api/commander/members?venue_id=${encodeURIComponent(venueId)}&search=${encodeURIComponent(term)}&limit=10`);
            const json = await readJson(res);
            const rows = asArray(apiData(json).members);
            member = rows.find((m) =>
              (idNum && m.id_number && String(m.id_number).trim().toLowerCase() === idNum) ||
              (first && last &&
                String(m.first_name || '').trim().toLowerCase() === first &&
                String(m.last_name || '').trim().toLowerCase() === last)
            ) || null;
          }
        } else {
          const code = parsed.code || parsed.raw;
          const res = await commanderFetch('/api/commander/members/scan', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ qr_code: code, venue_id: venueId, record_visit: false }),
          });
          const json = await readJson(res);
          serverErr =
            (typeof json?.error === 'string' && json.error.trim()) ||
            (json?.error && typeof json.error.message === 'string' && json.error.message.trim()) ||
            '';
          member = apiData(json).member || null;
        }
        const playerName = member
          ? `${member.first_name || ''} ${member.last_name || ''}`.trim()
          : fallbackName;
        if (!member?.id && !playerName) {
          playScanTone('error');
          setToast({ type: 'error', text: serverErr || 'Member Not Found For Incident Report' });
          return;
        }
        playScanTone('success');
        recordScanTelemetry({
          venueId,
          eventType: 'incident_qr_scan',
          message: `Incident Form QR Attached: ${playerName || 'Member'}`,
          memberId: member?.id || null,
        });
        setScannedIncidentSeed({
          _nonce: Date.now(),
          player_id: member?.id || '',
          players_involved: playerName ? [playerName] : [],
        });
        setShowCreateModal(true);
        setToast({ type: 'success', text: `Attached ${playerName || 'Member'} To Incident Report` });
      } catch {
        playScanTone('error');
        setToast({ type: 'error', text: 'Could Not Verify Member Card For Incident' });
      }
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
  }, [venueId]);

  useEffect(() => {
    if (!toast) return undefined;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    const storedStaff = getStaffSession();
    if (!storedStaff) {
      router.push('/commander/login').catch((e) => console.warn('[App] Handled promise rejection:', e?.message || e));
      return undefined;
    }
    try {
      const staffData = JSON.parse(storedStaff);
      if (!staffData.venue_id) {
        router.push('/commander/login').catch((e) => console.warn('[App] Handled promise rejection:', e?.message || e));
        return undefined;
      }
      setStaff(staffData);
      setVenueId(staffData.venue_id);
    } catch {
      router.push('/commander/login').catch((e) => console.warn('[App] Handled promise rejection:', e?.message || e));
    }
    return undefined;
  }, [router]);

  const fetchIncidents = useCallback(async (signal, silent = false) => {
    if (!venueId) return;
    if (!silent) setLoading(true);
    try {
      const opts = signal instanceof AbortSignal ? { signal } : {};
      const [incRes, tblRes, settingsRes] = await Promise.all([
        commanderFetch(`/api/commander/incidents?venue_id=${venueId}`, opts),
        commanderFetch(`/api/commander/tables?venue_id=${venueId}`, opts).catch(() => null),
        commanderFetch(`/api/commander/settings?venue_id=${venueId}`, opts).catch(() => null),
      ]);
      const [incJson, tblJson, settingsJson] = await Promise.all([
        readJson(incRes),
        tblRes ? readJson(tblRes) : Promise.resolve(null),
        settingsRes ? readJson(settingsRes) : Promise.resolve(null),
      ]);

      if (apiFailed(incRes, incJson)) {
        setLoadError(apiError(incRes, incJson, 'Incidents'));
        return;
      }
      setLoadError('');
      setIncidents(asArray(apiData(incJson).incidents));

      if (tblJson?.success) {
        const list = Array.isArray(tblJson.data) ? asArray(tblJson.data) : asArray(apiData(tblJson).tables);
        setVenueTables(list.sort((a, b) => Number(a.table_number) - Number(b.table_number)));
      }
      if (settingsJson?.success) {
        const sd = apiData(settingsJson);
        const rawMap = sd?.settings?.nvr_camera_map || sd?.nvr_camera_map || null;
        setNvrCameraMap(rawMap && typeof rawMap === 'object' ? rawMap : null);
      }
    } catch (err) {
      if (err?.name === 'AbortError') return;
      console.warn('Fetch incidents failed:', err);
      setLoadError('Could Not Load Incidents');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [venueId]);

  useEffect(() => {
    if (!venueId) return undefined;
    const ctrl = new AbortController();
    fetchIncidents(ctrl.signal);
    return () => ctrl.abort();
  }, [venueId, fetchIncidents]);

  // Commander Data Bus - wrap callback to avoid passing entity string as AbortSignal
  useCommanderSync(venueId || '', () => fetchIncidents(undefined, true), { entities: ['incidents'] });
  useVisibilityPolling(() => { fetchIncidents(undefined, true); }, 30000, { enabled: Boolean(venueId) });
  useVisibilityPolling(() => setNow(new Date()), 30000);

  async function handleCreateIncident(payload) {
    const { suspend_member_card, ...incidentPayload } = payload || {};
    try {
      const res = await commanderFetch('/api/commander/incidents', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          ...incidentPayload,
          suspend_member_card: Boolean(suspend_member_card),
        }),
      });
      const result = await readJson(res);
      if (!res.ok || apiFailed(res, result)) {
        setToast({ type: 'error', text: extractErrorMessage(result, `Create Incident Failed (${res.status})`) });
        return;
      }
      const d = apiData(result);
      let suspendNotice = '';
      if (suspend_member_card && incidentPayload.player_id) {
        if (d.card_suspended) {
          broadcastChange('members');
          broadcastChange('floor_calls');
          suspendNotice = ' - Member Card Suspended & Alert Broadcast';
        } else {
          setToast({ type: 'error', text: 'Incident Saved, But Member Card Suspension Could Not Be Confirmed.' });
          fetchIncidents();
          broadcastChange('incidents');
          return;
        }
      }
      setShowCreateModal(false);
      setToast({ type: 'success', text: `Incident Reported Successfully${suspendNotice}` });
      fetchIncidents();
      broadcastChange('incidents');
      busEmit.screenShake('medium');
    } catch (err) {
      console.warn('Create incident failed:', err);
      setToast({ type: 'error', text: 'Action Failed: Create Incident Failed. Please Try Again.' });
    }
  }

  async function handleUpdateIncident(payload) {
    if (!editingIncident?.id) return;
    try {
      const res = await commanderFetch(`/api/commander/incidents/${editingIncident.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const result = await readJson(res);
      if (!res.ok || apiFailed(res, result)) {
        setToast({ type: 'error', text: extractErrorMessage(result, `Update Incident Failed (${res.status})`) });
        return;
      }
      const d = apiData(result);
      if (payload?.suspend_member_card && payload?.player_id) {
        if (d.card_suspended) {
          broadcastChange('members');
          broadcastChange('floor_calls');
        } else {
          setToast({ type: 'error', text: 'Incident Updated, But Member Card Suspension Could Not Be Confirmed.' });
          fetchIncidents();
          broadcastChange('incidents');
          return;
        }
      }
      setEditingIncident(null);
      setSelectedIncident(null);
      setToast({
        type: 'success',
        text: d.card_suspended
          ? 'Incident Updated & Member Card Suspended'
          : 'Incident Updated Successfully',
      });
      fetchIncidents();
      broadcastChange('incidents');
    } catch (err) {
      console.warn('Update incident failed:', err);
      setToast({ type: 'error', text: 'Action Failed: Update Incident Failed. Please Try Again.' });
    }
  }

  async function handleResolveIncident(incidentId, payload) {
    try {
      const res = await commanderFetch(`/api/commander/incidents/${incidentId}/resolve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setToast({ type: 'error', text: extractErrorMessage(json, `Resolve Incident Failed (${res.status})`) });
        return;
      }
      setSelectedIncident(null);
      setToast({ type: 'success', text: 'Incident Marked As Resolved' });
      fetchIncidents();
      broadcastChange('incidents');
    } catch (err) {
      console.warn('Resolve incident failed:', err);
      setToast({ type: 'error', text: 'Action Failed: Resolve Incident Failed. Please Try Again.' });
    }
  }

  async function handleReopenIncident(incidentId) {
    try {
      const res = await commanderFetch(`/api/commander/incidents/${incidentId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ incident_status: 'open' }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setToast({ type: 'error', text: extractErrorMessage(json, 'Failed To Reopen Incident') });
        return;
      }
      setSelectedIncident(null);
      setToast({ type: 'success', text: 'Incident Reopened' });
      fetchIncidents();
      broadcastChange('incidents');
    } catch (err) {
      console.warn('Reopen incident failed:', err);
      setToast({ type: 'error', text: 'Could Not Reopen Incident. Please Try Again.' });
    }
  }

  async function handlePromoteToGroupBolo(inc) {
    if (!inc?.id || !venueId || promotingBoloId) return;
    setPromotingBoloId(inc.id);
    try {
      const res = await commanderFetch('/api/commander/incidents/bolo-check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          incident_id: inc.id,
          ...(inc.table_number ? { table_number: inc.table_number } : {}),
          ...(inc.created_at ? { incident_time: inc.created_at } : {}),
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setToast({
          type: 'error',
          text: apiError(json, 'Could Not Promote Incident To Corporate Group BOLO'),
        });
        return;
      }
      const updated = apiData(json)?.incident || { ...inc, is_group_bolo: true };
      setSelectedIncident((prev) => (prev && prev.id === inc.id ? { ...prev, ...updated } : prev));
      setIncidents((prev) => prev.map((row) => (row.id === inc.id ? { ...row, ...updated } : row)));
      setToast({ type: 'success', text: 'Incident Promoted To Corporate Group BOLO' });
      broadcastChange('incidents');
      fetchIncidents();
    } catch {
      setToast({
        type: 'error',
        text: 'Network Error Promoting Incident To Corporate Group BOLO',
      });
    } finally {
      setPromotingBoloId(null);
    }
  }

  function handleExportCsv() {
    const csvEscape = (val) => `"${String(val ?? '').replace(/"/g, '""')}"`;
    const headers = [
      'ID', 'Created At', 'Status', 'Severity', 'Type', 'Table', 'Players Involved',
      'Floor Ruling', 'Witnesses', 'Follow-Up', 'Reported By', 'Description', 'Resolution', 'Resolved At',
    ];
    const lines = [
      headers.map(csvEscape).join(','),
      ...filteredIncidents.map((i) => [
        i.id,
        i.created_at || '',
        i.resolved ? 'Resolved' : 'Open',
        i.severity || '',
        i.incident_type || '',
        i.table_number ? `T${i.table_number}` : '',
        asArray(i.players_involved).join('; '),
        i.action_taken || '',
        i.witnesses || '',
        i.follow_up_required ? 'Yes' : 'No',
        i.reported_by_name || '',
        i.description || '',
        i.resolution || '',
        i.resolved_at || '',
      ].map(csvEscape).join(',')),
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'commander-incidents.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setToast({ type: 'success', text: `Exported ${filteredIncidents.length} Incident(s) To CSV` });
  }

  const q = debouncedSearchQuery.trim().toLowerCase();
  const filteredIncidents = incidents
    .filter((i) => {
      if (filter === 'open') return !i.resolved;
      if (filter === 'resolved') return i.resolved;
      return true;
    })
    .filter((i) => (severityFilter === 'all' ? true : i.severity === severityFilter))
    .filter((i) => (typeFilter === 'all' ? true : i.incident_type === typeFilter))
    .filter((i) => (followUpOnly ? Boolean(i.follow_up_required) : true))
    .filter((i) => {
      if (!q) return true;
      return (
        String(i.description || '').toLowerCase().includes(q) ||
        String(i.incident_type || '').toLowerCase().includes(q) ||
        String(i.reported_by_name || '').toLowerCase().includes(q) ||
        String(i.table_number || '').toLowerCase().includes(q) ||
        String(`t${i.table_number || ''}`).toLowerCase().includes(q) ||
        String(i.action_taken || '').toLowerCase().includes(q) ||
        String(i.witnesses || '').toLowerCase().includes(q) ||
        asArray(i.players_involved).some((p) => String(p).toLowerCase().includes(q))
      );
    });

  const openCount = incidents.filter((i) => !i.resolved).length;
  const resolvedCount = incidents.filter((i) => i.resolved).length;
  const criticalCount = incidents.filter((i) => !i.resolved && (i.severity === 'critical' || i.severity === 'high')).length;

  if (!staff) {
    return (
      <CommanderLayout title="Incidents" backHref="/commander/dashboard?card=staff">
      <CobaltWorkspace section="staff">
        <div style={{ minHeight: '100vh', background: '#040D18', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <Loader2 size={28} className="animate-spin" color="#1054AE" />
        </div>

      </CobaltWorkspace>
    </CommanderLayout>
    );
  }

  return (
    <CommanderLayout title="Incidents" backHref="/commander/dashboard?card=staff">
      <CobaltWorkspace section="staff">
      <SEOHead title="Commander - Incidents" description="Incident Management." noindex={true} />
      <div style={{ minHeight: '100vh', background: '#040D18', fontFamily: 'Inter, system-ui, sans-serif' }}>
        <PageBar
          title="Incident Log"
          summary="Track Disputes, Violations, And Safety Issues."
          steps={INCIDENT_STEPS}
          style={{ background: '#0A1829', borderBottom: '2px solid #2A4560', padding: '6px 16px' }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={() => setShowRulebookModal(true)}
              className="px-3 min-h-[44px] text-[13px] font-bold text-[#F2F7FF] flex items-center gap-1.5"
            >
              <BookOpen size={15} /> TDA Rulebook
            </SatinButton>
            {filteredIncidents.length > 0 && (
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={handleExportCsv}
                aria-label="Export Incidents CSV"
                className="px-3 min-h-[44px] text-[13px] font-semibold text-[#F2F7FF] flex items-center gap-1.5"
              >
                <Download size={15} /> CSV
              </SatinButton>
            )}
            <SatinButton
              variant="danger"
              size="sm"
              onClick={() => setShowCreateModal(true)}
              data-tour="inc-report"
              className="px-4 min-h-[44px] text-[13px] font-bold flex items-center gap-1.5"
            >
              <Plus size={16} /> Report
            </SatinButton>
          </div>
        </PageBar>

        <div style={{ padding: 16, maxWidth: 1280, margin: '0 auto' }}>
          {/* Stats Dashboard */}
          <CobaltMetrics data-tour="inc-stats" items={[
            { label: 'Open', value: openCount, icon: AlertTriangle, tone: openCount > 0 ? 'danger' : undefined },
            { label: 'High / Critical', value: criticalCount, icon: ShieldAlert, tone: criticalCount > 0 ? 'danger' : undefined },
            { label: 'Resolved', value: resolvedCount, icon: Check },
          ]} />

          {venueId && (
            <div className="mb-4">
              <SurveillanceBookmarksPanel venueId={venueId} onNotify={setToast} />
            </div>
          )}

          {/* Search + Status + Severity + Type + Follow-Up Filters */}
          <CobaltSection title="Find An Incident" icon={Search} data-tour="inc-search" className="mb-4">
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <div style={{ position: 'relative', flex: 1, minWidth: 200 }}>
                <Search size={16} color="#9FB3C8" style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)' }} />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search Player, Table, Ruling, Or Detail..."
                  style={{ width: '100%', height: 42, paddingLeft: 36, paddingRight: 12, background: '#0A1829', border: '2px solid #2A4560', borderRadius: 10, color: '#FFFFFF', fontSize: 13, boxSizing: 'border-box' }}
                />
              </div>
              <div style={{ display: 'flex', gap: 4 }}>
                {[
                  { value: 'all', label: 'All' },
                  { value: 'open', label: 'Open' },
                  { value: 'resolved', label: 'Done' },
                ].map((f) => (
                  <SatinChip
                    key={f.value}
                    selected={filter === f.value}
                    onClick={() => setFilter(f.value)}
                    className="px-3.5 py-1.5 text-[13px] font-semibold"
                  >
                    {f.label}
                  </SatinChip>
                ))}
              </div>
            </div>

            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              {[{ value: 'all', label: 'All Severity', color: '#F2F7FF' }, ...SEVERITY_LEVELS].map((s) => (
                <SatinChip
                  key={s.value}
                  selected={severityFilter === s.value}
                  tone={s.value === 'critical' ? 'danger' : 'default'}
                  onClick={() => setSeverityFilter(s.value)}
                  className="px-2.5 py-1 text-xs font-semibold"
                >
                  {s.label}
                </SatinChip>
              ))}

              <select
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value)}
                aria-label="Filter By Incident Type"
                style={{ height: 32, padding: '0 8px', borderRadius: 8, background: '#0A1829', border: '1px solid #2A4560', color: '#BDD0E2', fontSize: 12, fontWeight: 600 }}
              >
                <option value="all">All Types</option>
                {INCIDENT_TYPES.map((t) => (
                  <option key={t.value} value={t.value}>{t.label}</option>
                ))}
              </select>

              <SatinChip
                selected={followUpOnly}
                onClick={() => setFollowUpOnly((v) => !v)}
                className="px-2.5 py-1 text-xs font-semibold flex items-center gap-1"
              >
                <Flag size={12} /> Follow-Up Needed
              </SatinChip>
            </div>
          </CobaltSection>

          {/* Load Error OR Incidents List */}
          {loading ? (
            <div style={{ textAlign: 'center', padding: 48 }}>
              <Loader2 size={28} className="animate-spin" color="#1054AE" style={{ margin: '0 auto' }} />
            </div>
          ) : loadError ? (
            <LoadError message={loadError} onRetry={() => fetchIncidents()} />
          ) : filteredIncidents.length > 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {filteredIncidents.map((incident) => (
                <IncidentCard
                  key={incident.id}
                  incident={incident}
                  now={now}
                  nvrCameraMap={nvrCameraMap}
                  onClick={() => setSelectedIncident(incident)}
                />
              ))}
            </div>
          ) : (
            <div style={{ background: '#0A1829', borderRadius: 12, padding: 48, textAlign: 'center', border: '2px solid #2A4560' }}>
              <Shield size={36} color="#445E77" style={{ margin: '0 auto 8px' }} />
              <p style={{ color: '#9FB3C8', fontSize: 14 }}>
                {searchQuery || severityFilter !== 'all' || typeFilter !== 'all' || followUpOnly
                  ? 'No Incidents Match Your Filters'
                  : 'No Incidents Reported. All Clear'}
              </p>
            </div>
          )}
        </div>
      </div>

      {/* Create Modal */}
      {showCreateModal && (
        <IncidentFormModal
          venueId={venueId}
          venueTables={venueTables}
          initialIncident={scannedIncidentSeed}
          scannedPlayer={scannedIncidentSeed}
          onSubmit={async (payload) => {
            await handleCreateIncident(payload);
            setScannedIncidentSeed(null);
          }}
          onClose={() => {
            setShowCreateModal(false);
            setScannedIncidentSeed(null);
          }}
        />
      )}

      {/* Edit Modal */}
      {editingIncident && (
        <IncidentFormModal
          venueId={venueId}
          venueTables={venueTables}
          initialIncident={editingIncident}
          onSubmit={handleUpdateIncident}
          onClose={() => setEditingIncident(null)}
        />
      )}

      {/* Detail Modal */}
      {selectedIncident && !editingIncident && (
        <IncidentDetailModal
          incident={selectedIncident}
          venueName={staff?.venue_name || ''}
          nvrCameraMap={nvrCameraMap}
          canPromoteBolo={canPromoteBolo}
          promotingBolo={promotingBoloId === selectedIncident.id}
          onPromoteBolo={handlePromoteToGroupBolo}
          onResolve={handleResolveIncident}
          onReopen={handleReopenIncident}
          onEdit={(inc) => setEditingIncident(inc)}
          onBanPlayer={(inc) => {
            const target = inc.player_id
              ? `/commander/responsible-gaming?player_id=${encodeURIComponent(inc.player_id)}`
              : '/commander/responsible-gaming';
            router.push(target);
          }}
          onClose={() => setSelectedIncident(null)}
        />
      )}

      {/* Lazy-Loaded TDA Rulebook Modal */}
      {showRulebookModal && (
        <RulebookLookupModal
          isOpen={showRulebookModal}
          onClose={() => setShowRulebookModal(false)}
        />
      )}

      {/* TOAST */}
      {toast && (
        <div
          style={{
            position: 'fixed', bottom: 24, right: 24, zIndex: 9999,
            padding: '12px 20px', borderRadius: 12,
            background: toast.type === 'success' ? '#1054AE' : '#DC2626',
            color: '#FFFFFF', fontSize: 13, fontWeight: 600,
            boxShadow: '0 8px 32px rgba(0,0,0,0.4)',
            display: 'flex', alignItems: 'center', gap: 8,
            maxWidth: 360,
          }}
        >
          <span>{toast.text}</span>
          <button
            onClick={() => setToast(null)}
            aria-label="Dismiss Notification"
            style={{
              background: 'none', border: 'none', color: '#FFFFFF',
              cursor: 'pointer', fontSize: 16, lineHeight: 1, padding: 0, marginLeft: 8,
            }}
          >
            x
          </button>
        </div>
      )}

      </CobaltWorkspace>
    </CommanderLayout>
  );
}
