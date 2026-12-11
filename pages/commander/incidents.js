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
  Gavel, Users, ShieldAlert, BookOpen
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import PageBar from '../../src/components/commander/shared/PageBar';
import LoadError from '../../src/components/commander/shared/LoadError';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import useDebounce from '../../src/hooks/useDebounce';
import useClientNow from '../../src/hooks/useClientNow';
import { busEmit } from '../../src/engine/EventBus';
import { getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { apiData, asArray, apiFailed, apiError, readJson } from '../../src/lib/commander/apiShape';

const RulebookLookupModal = dynamic(
  () => import('../../src/components/commander/ops/RulebookLookupModal'),
  { ssr: false }
);

const INCIDENT_TYPES = [
  { value: 'dispute', label: 'Player Dispute' },
  { value: 'rules_violation', label: 'Rules Violation' },
  { value: 'behavior', label: 'Behavior Issue' },
  { value: 'safety', label: 'Safety Concern' },
  { value: 'equipment', label: 'Equipment Issue' },
  { value: 'other', label: 'Other' },
];

const SEVERITY_LEVELS = [
  { value: 'low', label: 'Low', color: '#5AA9FF', icon: Shield },
  { value: 'medium', label: 'Medium', color: '#38BDF8', icon: AlertTriangle },
  { value: 'high', label: 'High', color: '#22D3EE', icon: Flame },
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

function IncidentCard({ incident, now, onClick }) {
  const sev = SEVERITY_LEVELS.find((s) => s.value === incident.severity) || SEVERITY_LEVELS[1];
  const typeInfo = INCIDENT_TYPES.find((t) => t.value === incident.incident_type) || INCIDENT_TYPES[5];
  const elapsed = formatElapsed(incident.created_at, now);

  return (
    <button
      onClick={onClick}
      className="w-full text-left transition-all active:scale-[0.99]"
      style={{
        background: '#0A1829',
        border: `2px solid ${incident.resolved ? '#2A4560' : `${sev.color}40`}`,
        borderRadius: 12,
        padding: 14,
        borderLeft: `4px solid ${incident.resolved ? '#5AA9FF' : sev.color}`,
      }}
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
              color: '#86DAFF',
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
              background: '#22D3EE18',
              color: '#22D3EE',
              border: '1px solid #22D3EE40',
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
        </div>
        {incident.resolved ? (
          <span style={{
            background: '#5AA9FF18',
            color: '#5AA9FF',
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
          <span style={{ display: 'flex', alignItems: 'center', gap: 4, color: '#86DAFF', fontWeight: 600 }}>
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
    </button>
  );
}

function IncidentFormModal({ venueId, venueTables, initialIncident, onSubmit, onClose }) {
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
  const [memberSearch, setMemberSearch] = useState('');
  const debouncedMemberSearch = useDebounce(memberSearch, 250);
  const [memberResults, setMemberResults] = useState([]);
  const [searchingMembers, setSearchingMembers] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [showRulebook, setShowRulebook] = useState(false);

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !showRulebook) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, showRulebook]);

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
      description: formData.description.trim(),
    });
    setSubmitting(false);
  }

  return (
    <div
      onClick={onClose}
      style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.75)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 50, padding: 16 }}
    >
      <div
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        style={{ width: '100%', maxWidth: 520, background: '#0A1829', borderRadius: 16, border: '2px solid #445E77', padding: 24, maxHeight: '90vh', overflowY: 'auto' }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 18 }}>
          <h2 style={{ color: '#FFFFFF', fontSize: 18, fontWeight: 800 }}>
            {isEdit ? 'Edit Incident Report' : 'Report Incident'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Modal"
            style={{ background: '#132A42', border: '1px solid #445E77', borderRadius: 8, padding: 8, cursor: 'pointer' }}
          >
            <X size={18} color="#BDD0E2" />
          </button>
        </div>

        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {/* Incident Type */}
          <div>
            <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#BDD0E2', marginBottom: 6 }}>Type Of Incident</label>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
              {INCIDENT_TYPES.map((type) => (
                <button
                  key={type.value}
                  type="button"
                  onClick={() => setFormData((prev) => ({ ...prev, incident_type: type.value }))}
                  style={{
                    padding: '10px 12px',
                    borderRadius: 8,
                    border: `2px solid ${formData.incident_type === type.value ? '#1981EC' : '#2A4560'}`,
                    background: formData.incident_type === type.value ? '#1981EC18' : '#040D18',
                    color: formData.incident_type === type.value ? '#86DAFF' : '#BDD0E2',
                    cursor: 'pointer',
                    fontSize: 13,
                    fontWeight: 600,
                    textAlign: 'left',
                  }}
                >
                  {type.label}
                </button>
              ))}
            </div>
          </div>

          {/* Severity */}
          <div>
            <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#BDD0E2', marginBottom: 6 }}>Severity Level</label>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 6 }}>
              {SEVERITY_LEVELS.map((level) => (
                <button
                  key={level.value}
                  type="button"
                  onClick={() => setFormData((prev) => ({ ...prev, severity: level.value }))}
                  style={{
                    padding: '9px 4px',
                    borderRadius: 8,
                    border: `2px solid ${formData.severity === level.value ? level.color : '#2A4560'}`,
                    background: formData.severity === level.value ? `${level.color}18` : '#040D18',
                    color: formData.severity === level.value ? level.color : '#9FB3C8',
                    cursor: 'pointer',
                    fontSize: 12,
                    fontWeight: 700,
                    textAlign: 'center',
                  }}
                >
                  {level.label}
                </button>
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
                    <span style={{ fontSize: 12, color: '#86DAFF' }}>{m.member_number || m.membership_status || 'Link'}</span>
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
              <button
                type="button"
                onClick={() => setShowRulebook(true)}
                style={{
                  padding: '4px 10px',
                  borderRadius: 8,
                  background: '#132240',
                  color: '#22D3EE',
                  border: '1px solid #22D3EE',
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                }}
              >
                <BookOpen size={13} /> Cite TDA Rule
              </button>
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

          <div style={{ display: 'flex', gap: 10, paddingTop: 4 }}>
            <button
              type="button"
              onClick={onClose}
              style={{ flex: 1, height: 44, background: '#132A42', color: '#BDD0E2', border: '1px solid #445E77', borderRadius: 10, fontSize: 14, fontWeight: 600, cursor: 'pointer' }}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting || !formData.description.trim()}
              style={{
                flex: 1,
                height: 44,
                background: isEdit ? '#0C55C0' : '#EF4444',
                color: '#FFFFFF',
                border: 'none',
                borderRadius: 10,
                fontSize: 14,
                fontWeight: 700,
                cursor: 'pointer',
                opacity: (submitting || !formData.description.trim()) ? 0.5 : 1,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 6,
              }}
            >
              {submitting ? <Loader2 size={16} className="animate-spin" /> : (
                isEdit ? 'Save Changes' : <><AlertTriangle size={16} /> Report Incident</>
              )}
            </button>
          </div>
        </form>
      </div>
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
    </div>
  );
}

function IncidentDetailModal({ incident, venueName, onResolve, onReopen, onEdit, onBanPlayer, onClose }) {
  const [resolution, setResolution] = useState('');
  const [actionTaken, setActionTaken] = useState(incident.action_taken || '');
  const [followUpRequired, setFollowUpRequired] = useState(Boolean(incident.follow_up_required));
  const [loading, setLoading] = useState(false);
  const [showRulebook, setShowRulebook] = useState(false);

  const sev = SEVERITY_LEVELS.find((s) => s.value === incident.severity) || SEVERITY_LEVELS[1];
  const typeInfo = INCIDENT_TYPES.find((t) => t.value === incident.incident_type) || INCIDENT_TYPES[5];

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !showRulebook) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, showRulebook]);

  async function handleResolve() {
    if (!resolution.trim() || loading) return;
    setLoading(true);
    await onResolve(incident.id, {
      resolution: resolution.trim(),
      action_taken: actionTaken || undefined,
      follow_up_required: followUpRequired,
    });
    setLoading(false);
  }

  async function handleReopenClick() {
    if (loading) return;
    setLoading(true);
    await onReopen(incident.id);
    setLoading(false);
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
    <div
      onClick={onClose}
      style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.75)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 50, padding: 16 }}
    >
      <div
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        style={{ width: '100%', maxWidth: 520, background: '#0A1829', borderRadius: 16, border: `2px solid ${sev.color}40`, padding: 24, maxHeight: '90vh', overflowY: 'auto' }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 18, gap: 8 }}>
          <h2 style={{ color: '#FFFFFF', fontSize: 18, fontWeight: 800 }}>Incident Details</h2>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              type="button"
              onClick={handlePrintComplianceReport}
              title="Print Compliance Report"
              aria-label="Print Compliance Report"
              style={{ background: '#132A42', border: '1px solid #445E77', borderRadius: 8, padding: 8, cursor: 'pointer', color: '#86DAFF', display: 'flex', alignItems: 'center' }}
            >
              <Printer size={16} />
            </button>
            <button
              type="button"
              onClick={() => onEdit(incident)}
              title="Edit Incident"
              aria-label="Edit Incident"
              style={{ background: '#132A42', border: '1px solid #445E77', borderRadius: 8, padding: 8, cursor: 'pointer', color: '#BDD0E2', display: 'flex', alignItems: 'center' }}
            >
              <Edit2 size={16} />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Details"
              style={{ background: '#132A42', border: '1px solid #445E77', borderRadius: 8, padding: 8, cursor: 'pointer', display: 'flex', alignItems: 'center' }}
            >
              <X size={18} color="#BDD0E2" />
            </button>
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
              <span style={{ background: '#5AA9FF18', color: '#5AA9FF', padding: '3px 10px', borderRadius: 6, fontSize: 12, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 4 }}>
                <Check size={12} /> Resolved
              </span>
            )}
            {incident.follow_up_required && (
              <span style={{ background: '#22D3EE18', color: '#22D3EE', border: '1px solid #22D3EE40', padding: '3px 10px', borderRadius: 6, fontSize: 12, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 4 }}>
                <Flag size={12} /> Follow-Up Needed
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
                <div style={{ fontSize: 13, color: '#86DAFF', fontWeight: 600 }}>Table {incident.table_number}</div>
              </div>
            )}
            <div>
              <div style={{ fontSize: 12, color: '#9FB3C8', fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.5 }}>Reported By</div>
              <div style={{ fontSize: 13, color: '#FFFFFF', fontWeight: 600 }}>{incident.reported_by_name || 'Floor Staff'}</div>
            </div>
            {incident.action_taken && (
              <div>
                <div style={{ fontSize: 12, color: '#9FB3C8', fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.5 }}>Floor Ruling</div>
                <div style={{ fontSize: 13, color: '#86DAFF', fontWeight: 600 }}>{incident.action_taken}</div>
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

          {/* Ban / Exclusion Bridge (IN-P1-1) */}
          <button
            type="button"
            onClick={() => onBanPlayer(incident)}
            style={{
              width: '100%',
              height: 40,
              background: '#EF444418',
              color: '#EF4444',
              border: '1px solid #EF444440',
              borderRadius: 10,
              fontSize: 13,
              fontWeight: 700,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 6,
            }}
          >
            <ShieldAlert size={15} /> Flag Or Ban Player In Responsible Gaming
          </button>

          {/* Resolution / Reopen */}
          {incident.resolved ? (
            <div style={{ background: '#5AA9FF14', border: '1px solid #5AA9FF35', borderRadius: 10, padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div>
                <div style={{ fontSize: 12, color: '#5AA9FF', fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 4 }}>Resolution</div>
                <div style={{ fontSize: 14, color: '#F2F7FF', lineHeight: 1.5 }}>{incident.resolution || 'Resolved'}</div>
                <div style={{ fontSize: 12, color: '#9FB3C8', marginTop: 6 }}>
                  {incident.resolved_by_name ? `Resolved By ${incident.resolved_by_name}` : 'Resolved'}
                  {incident.resolved_at ? ` On ${new Date(incident.resolved_at).toLocaleString()}` : ''}
                </div>
              </div>
              <button
                type="button"
                disabled={loading}
                onClick={handleReopenClick}
                style={{
                  width: '100%',
                  height: 40,
                  background: '#132A42',
                  color: '#86DAFF',
                  border: '1px solid #445E77',
                  borderRadius: 8,
                  fontSize: 13,
                  fontWeight: 600,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6,
                }}
              >
                {loading ? <Loader2 size={14} className="animate-spin" /> : <RotateCcw size={14} />}
                Reopen Incident
              </button>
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
                  <button
                    type="button"
                    onClick={() => setShowRulebook(true)}
                    style={{
                      padding: '4px 10px',
                      borderRadius: 8,
                      background: '#132240',
                      color: '#22D3EE',
                      border: '1px solid #22D3EE',
                      fontSize: 12,
                      fontWeight: 700,
                      cursor: 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                    }}
                  >
                    <BookOpen size={13} /> Cite TDA Rule
                  </button>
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
                disabled={loading || !resolution.trim()}
                style={{
                  width: '100%',
                  height: 44,
                  background: '#5AA9FF',
                  color: '#FFFFFF',
                  border: 'none',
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

          <button
            type="button"
            onClick={onClose}
            style={{ width: '100%', height: 42, background: '#132A42', color: '#BDD0E2', border: '1px solid #445E77', borderRadius: 10, fontSize: 14, fontWeight: 600, cursor: 'pointer' }}
          >
            Close
          </button>
        </div>
      </div>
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
    </div>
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
  const [now] = useClientNow({ intervalMs: 30000 });

  useEffect(() => { busEmit.sessionStart('commander-incidents'); }, []);
  const [staff, setStaff] = useState(null);
  const [venueId, setVenueId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [incidents, setIncidents] = useState([]);
  const [venueTables, setVenueTables] = useState([]);

  // Filters
  const [filter, setFilter] = useState('all');
  const [severityFilter, setSeverityFilter] = useState('all');
  const [typeFilter, setTypeFilter] = useState('all');
  const [followUpOnly, setFollowUpOnly] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const debouncedSearchQuery = useDebounce(searchQuery, 250);

  // Modals
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showRulebookModal, setShowRulebookModal] = useState(false);
  const [editingIncident, setEditingIncident] = useState(null);
  const [selectedIncident, setSelectedIncident] = useState(null);
  const [toast, setToast] = useState(null);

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

  const fetchIncidents = useCallback(async (signal) => {
    if (!venueId) return;
    setLoading(true);
    try {
      const opts = signal instanceof AbortSignal ? { signal } : {};
      const [incRes, tblRes] = await Promise.all([
        commanderFetch(`/api/commander/incidents?venue_id=${venueId}`, opts),
        commanderFetch(`/api/commander/tables?venue_id=${venueId}`, opts).catch(() => null),
      ]);
      const [incJson, tblJson] = await Promise.all([
        readJson(incRes),
        tblRes ? readJson(tblRes) : Promise.resolve(null),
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
    } catch (err) {
      if (err?.name === 'AbortError') return;
      console.warn('Fetch incidents failed:', err);
      setLoadError('Could Not Load Incidents');
    } finally {
      setLoading(false);
    }
  }, [venueId]);

  useEffect(() => {
    if (!venueId) return undefined;
    const ctrl = new AbortController();
    fetchIncidents(ctrl.signal);
    return () => ctrl.abort();
  }, [venueId, fetchIncidents]);

  // Commander Data Bus - wrap callback to avoid passing entity string as AbortSignal
  useCommanderSync(venueId || '', () => fetchIncidents(), { entities: ['incidents'] });

  async function handleCreateIncident(payload) {
    try {
      const res = await commanderFetch('/api/commander/incidents', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId, ...payload }),
      });
      const result = await readJson(res);
      if (apiFailed(res, result)) {
        setToast({ type: 'error', text: extractErrorMessage(result, `Create Incident Failed (${res.status})`) });
        return;
      }
      setShowCreateModal(false);
      setToast({ type: 'success', text: 'Incident Reported Successfully' });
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
      if (apiFailed(res, result)) {
        setToast({ type: 'error', text: extractErrorMessage(result, `Update Incident Failed (${res.status})`) });
        return;
      }
      setEditingIncident(null);
      setSelectedIncident(null);
      setToast({ type: 'success', text: 'Incident Updated Successfully' });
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
        <div style={{ minHeight: '100vh', background: '#040D18', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <Loader2 size={28} className="animate-spin" color="#1981EC" />
        </div>
      </CommanderLayout>
    );
  }

  return (
    <CommanderLayout title="Incidents" backHref="/commander/dashboard?card=staff">
      <SEOHead title="Commander - Incidents" description="Incident Management." noindex={true} />
      <div style={{ minHeight: '100vh', background: '#040D18', fontFamily: 'Inter, system-ui, sans-serif' }}>
        <PageBar
          title="Incident Log"
          summary="Track Disputes, Violations, And Safety Issues."
          steps={INCIDENT_STEPS}
          style={{ background: '#0A1829', borderBottom: '2px solid #2A4560', padding: '6px 16px' }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={() => setShowRulebookModal(true)}
              style={{ background: '#132240', color: '#22D3EE', border: '1px solid #445E77', borderRadius: 10, padding: '0 12px', minHeight: 44, fontSize: 13, fontWeight: 700, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6 }}
            >
              <BookOpen size={15} /> TDA Rulebook
            </button>
            {filteredIncidents.length > 0 && (
              <button
                onClick={handleExportCsv}
                aria-label="Export Incidents CSV"
                style={{ background: '#132A42', color: '#86DAFF', border: '1px solid #445E77', borderRadius: 10, padding: '0 12px', minHeight: 44, fontSize: 13, fontWeight: 600, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6 }}
              >
                <Download size={15} /> CSV
              </button>
            )}
            <button
              onClick={() => setShowCreateModal(true)}
              data-tour="inc-report"
              style={{ background: '#EF4444', color: '#FFFFFF', border: 'none', borderRadius: 10, padding: '0 16px', minHeight: 44, fontSize: 13, fontWeight: 700, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 5 }}
            >
              <Plus size={16} /> Report
            </button>
          </div>
        </PageBar>

        <div style={{ padding: 16, maxWidth: 720, margin: '0 auto' }}>
          {/* Stats Dashboard */}
          <div data-tour="inc-stats" style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8, marginBottom: 14 }}>
            <div style={{ background: '#0A1829', borderRadius: 10, padding: 12, textAlign: 'center', border: openCount > 0 ? '1px solid #EF444440' : '1px solid #2A4560' }}>
              <div style={{ fontSize: 24, fontWeight: 800, color: openCount > 0 ? '#EF4444' : '#9FB3C8' }}>{openCount}</div>
              <div style={{ fontSize: 12, color: '#BDD0E2', fontWeight: 600 }}>Open</div>
            </div>
            <div style={{ background: '#0A1829', borderRadius: 10, padding: 12, textAlign: 'center', border: criticalCount > 0 ? '1px solid #22D3EE40' : '1px solid #2A4560' }}>
              <div style={{ fontSize: 24, fontWeight: 800, color: criticalCount > 0 ? '#22D3EE' : '#9FB3C8' }}>{criticalCount}</div>
              <div style={{ fontSize: 12, color: '#BDD0E2', fontWeight: 600 }}>High / Critical</div>
            </div>
            <div style={{ background: '#0A1829', borderRadius: 10, padding: 12, textAlign: 'center', border: '1px solid #2A4560' }}>
              <div style={{ fontSize: 24, fontWeight: 800, color: resolvedCount > 0 ? '#5AA9FF' : '#9FB3C8' }}>{resolvedCount}</div>
              <div style={{ fontSize: 12, color: '#BDD0E2', fontWeight: 600 }}>Resolved</div>
            </div>
          </div>

          {/* Search + Status + Severity + Type + Follow-Up Filters */}
          <div data-tour="inc-search" style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 14 }}>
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
                  <button
                    key={f.value}
                    onClick={() => setFilter(f.value)}
                    style={{
                      padding: '6px 14px',
                      borderRadius: 8,
                      border: 'none',
                      background: filter === f.value ? '#0C55C0' : '#0A1829',
                      color: filter === f.value ? '#FFFFFF' : '#BDD0E2',
                      fontSize: 13,
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              {[{ value: 'all', label: 'All Severity', color: '#86DAFF' }, ...SEVERITY_LEVELS].map((s) => (
                <button
                  key={s.value}
                  onClick={() => setSeverityFilter(s.value)}
                  style={{
                    padding: '5px 10px',
                    borderRadius: 8,
                    border: `1px solid ${severityFilter === s.value ? s.color : '#2A4560'}`,
                    background: severityFilter === s.value ? `${s.color}18` : '#0A1829',
                    color: severityFilter === s.value ? s.color : '#BDD0E2',
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  {s.label}
                </button>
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

              <button
                onClick={() => setFollowUpOnly((v) => !v)}
                style={{
                  padding: '5px 10px',
                  borderRadius: 8,
                  border: `1px solid ${followUpOnly ? '#22D3EE' : '#2A4560'}`,
                  background: followUpOnly ? '#22D3EE18' : '#0A1829',
                  color: followUpOnly ? '#22D3EE' : '#BDD0E2',
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 4,
                }}
              >
                <Flag size={12} /> Follow-Up Needed
              </button>
            </div>
          </div>

          {/* Load Error OR Incidents List */}
          {loading ? (
            <div style={{ textAlign: 'center', padding: 48 }}>
              <Loader2 size={28} className="animate-spin" color="#1981EC" style={{ margin: '0 auto' }} />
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
          initialIncident={null}
          onSubmit={handleCreateIncident}
          onClose={() => setShowCreateModal(false)}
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
            background: toast.type === 'success' ? '#5AA9FF' : '#EF4444',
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
    </CommanderLayout>
  );
}
