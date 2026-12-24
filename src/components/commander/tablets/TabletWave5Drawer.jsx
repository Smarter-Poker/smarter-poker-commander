/**
 * Lazy-Loaded Wave 5 Floor Tools, Bag Photo Proof & Wave 6 Chip-Race Wizard
 *
 * Loaded via next/dynamic({ ssr: false }) ONLY when the dealer opens Floor Tools
 * (or Bag Photo Proof / Chip-Race Wizard), reclaiming first-load JS headroom on
 * /commander/tablet/[tableNumber] and /commander/dealer/[tableNumber].
 */
import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  Camera,
  RefreshCw,
  Sparkles,
  Users,
  X,
} from 'lucide-react';
import { TabletActionIcon } from './TabletActionIcon';
import { SatinButton, SatinDialog } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, apiError } from '../../../lib/commander/apiShape';
import {
  buildFloorDispatchTicket,
  evaluatePlayerPenaltyState,
  computeMixedGameRotationState,
  reconcileBreakChipCounts,
  evaluateTagTeamRosterState,
} from '../../../lib/commander/tournamentOperationsWave5';
import {
  computeChipRaceAudit,
} from '../../../lib/commander/tournamentOperationsWave6';

const CHIP_RACE_PRESETS = [
  { retiring: 25, next: 100, label: '25 -> 100' },
  { retiring: 100, next: 500, label: '100 -> 500' },
  { retiring: 500, next: 1000, label: '500 -> 1,000' },
  { retiring: 1000, next: 5000, label: '1,000 -> 5,000' },
];

function normalizeWave5Penalties(raw) {
  if (Array.isArray(raw)) return raw.filter((item) => item && typeof item === 'object');
  if (raw && typeof raw === 'object') {
    if (Array.isArray(raw.active_penalties)) return raw.active_penalties.filter((item) => item && typeof item === 'object');
    if (Array.isArray(raw.penalties)) return raw.penalties.filter((item) => item && typeof item === 'object');
    return Object.values(raw).filter((item) => item && typeof item === 'object');
  }
  return [];
}

function isPenaltyActiveRecord(pen) {
  if (!pen || typeof pen !== 'object') return false;
  if (pen.active === false || pen.is_active === false) return false;
  const st = String(pen.status || '').trim().toLowerCase();
  if (['cleared', 'expired', 'resolved', 'completed', 'cancelled', 'canceled'].includes(st)) return false;
  return true;
}

function matchPenaltyToSeat(seat, penalties, tableNum) {
  const seatNum = Number(seat?.seat_number);
  const seatIds = [seat?.player_id, seat?.entry_id, seat?.id]
    .filter((v) => v !== null && v !== undefined && String(v).trim() !== '')
    .map((v) => String(v).trim());
  const seatName = String(seat?.player_name || seat?.name || '').trim().toLowerCase();

  for (const pen of penalties) {
    if (!isPenaltyActiveRecord(pen)) continue;
    const penTable = Number(pen.table_number);
    if (Number.isInteger(penTable) && penTable > 0 && Number.isInteger(tableNum) && tableNum > 0 && penTable !== tableNum) {
      continue;
    }
    const penSeat = Number(pen.seat_number);
    if (Number.isInteger(penSeat) && penSeat > 0 && Number.isInteger(seatNum) && seatNum > 0 && penSeat === seatNum) {
      return pen;
    }
    const penIds = [pen.player_id, pen.entry_id]
      .filter((v) => v !== null && v !== undefined && String(v).trim() !== '')
      .map((v) => String(v).trim());
    if (penIds.length > 0 && seatIds.some((idVal) => penIds.includes(idVal))) {
      return pen;
    }
    const penName = String(pen.player_name || pen.name || '').trim().toLowerCase();
    if (penName && seatName && penName === seatName) {
      return pen;
    }
  }
  return null;
}

function resolveWave5TagTeamRoster(wave5Telemetry, settings, tableNum) {
  const tNum = Number(tableNum) || 0;
  const teamKey = `table-${tNum || 1}`;
  const sources = [
    wave5Telemetry?.tag_team_rosters,
    settings?.wave5_tag_team?.rosters,
    settings?.wave5_tag_team,
    settings?.tag_team?.rosters,
    settings?.tag_team,
    settings?.wave5?.tag_team,
  ];
  for (const src of sources) {
    if (!src) continue;
    if (Array.isArray(src)) {
      const match = src.find(
        (r) => r && typeof r === 'object' && (
          String(r.team_id || '') === teamKey
          || (tNum > 0 && Number(r.table_number) === tNum)
        )
      ) || src.find((r) => r && typeof r === 'object' && Array.isArray(r.members) && r.members.length >= 2);
      if (match) return match;
    } else if (typeof src === 'object') {
      if (src[teamKey] && typeof src[teamKey] === 'object') return src[teamKey];
      if (tNum > 0 && src[String(tNum)] && typeof src[String(tNum)] === 'object') return src[String(tNum)];
      if (Array.isArray(src.teams)) {
        const match = src.teams.find(
          (r) => r && typeof r === 'object' && (
            String(r.team_id || '') === teamKey
            || (tNum > 0 && Number(r.table_number) === tNum)
          )
        ) || src.teams[0];
        if (match) return match;
      }
      if (Array.isArray(src.members) || src.active_member_id || Array.isArray(src.swap_history)) {
        return src;
      }
    }
  }
  return null;
}

async function readCompactBagPhotoProof(file, tableNum) {
  const cleanName = String(file?.name || 'bag.jpg').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 36);
  const sizeBytes = Number(file?.size) || 0;
  const modMs = Number(file?.lastModified) || 0;
  const fallbackFingerprint = async () => {
    try {
      if (typeof file?.arrayBuffer === 'function' && typeof crypto !== 'undefined' && crypto.subtle?.digest) {
        const buf = await file.arrayBuffer();
        const hashBuf = await crypto.subtle.digest('SHA-256', buf);
        const hex = Array.from(new Uint8Array(hashBuf)).slice(0, 8).map((b) => b.toString(16).padStart(2, '0')).join('');
        return `BAGPROOF-T${tableNum || '0'}-${hex}-${sizeBytes}B-${cleanName}`;
      }
    } catch { /* fall through to metadata fingerprint */ }
    return `BAGPROOF-T${tableNum || '0'}-${sizeBytes}B-${modMs}-${cleanName}`;
  };

  if (typeof FileReader === 'undefined') {
    return fallbackFingerprint();
  }

  const rawDataUrl = await new Promise((resolve) => {
    try {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
      reader.onerror = () => resolve('');
      reader.readAsDataURL(file);
    } catch {
      resolve('');
    }
  });

  if (rawDataUrl && rawDataUrl.startsWith('data:image/') && typeof document !== 'undefined' && typeof Image !== 'undefined') {
    const thumb = await new Promise((resolve) => {
      try {
        const img = new Image();
        img.onload = () => {
          try {
            const maxDim = 320;
            const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round((img.width || maxDim) * scale));
            canvas.height = Math.max(1, Math.round((img.height || maxDim) * scale));
            const ctx = canvas.getContext('2d');
            if (!ctx) { resolve(''); return; }
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
            const compact = canvas.toDataURL('image/jpeg', 0.65);
            resolve(compact && compact.length <= 48000 ? compact : '');
          } catch {
            resolve('');
          }
        };
        img.onerror = () => resolve('');
        img.src = rawDataUrl;
      } catch {
        resolve('');
      }
    });
    if (thumb) return thumb;
  }

  if (rawDataUrl && rawDataUrl.length <= 48000) {
    return rawDataUrl;
  }
  return fallbackFingerprint();
}

/**
 * Wave 6 Interactive Chip-Race & Color-Up Wizard Dialog
 * Computes deterministic high-card winners via computeChipRaceAudit and
 * persists the audit via POST action: 'record_chip_race' to the clock API.
 */
export function ChipRaceWizardDialog({
  open,
  onClose,
  tournamentId,
  tableNumber,
  seats = [],
  fetchFn,
  parseApiResponse,
  broadcastChange,
  setToast,
  haptic,
  disabled = false,
}) {
  const [retiringDenom, setRetiringDenom] = useState(25);
  const [nextDenom, setNextDenom] = useState(100);
  const [seatInputs, setSeatInputs] = useState({});
  const [submitting, setSubmitting] = useState(false);

  const seatRows = useMemo(() => {
    const active = asArray(seats)
      .filter((s) => s && s.status !== 'eliminated' && Number(s.seat_number) > 0)
      .sort((a, b) => Number(a.seat_number) - Number(b.seat_number));
    if (active.length > 0) {
      return active.map((s) => ({
        seat_number: Number(s.seat_number),
        player_name: String(s.player_name || s.name || `Seat ${s.seat_number}`),
      }));
    }
    return Array.from({ length: 9 }, (_, idx) => ({
      seat_number: idx + 1,
      player_name: `Seat ${idx + 1}`,
    }));
  }, [seats]);

  const mappedSeats = useMemo(() => seatRows.map((row) => {
    const inp = seatInputs[row.seat_number] || {};
    const oddChips = Math.max(0, Math.floor(Number(inp.odd_chips) || 0));
    const drawnCards = String(inp.drawn_cards || '')
      .split(/[\s,]+/)
      .map((c) => c.trim().toUpperCase())
      .filter(Boolean);
    return {
      seat_number: row.seat_number,
      player_name: row.player_name,
      odd_chips: oddChips,
      drawn_cards: drawnCards,
    };
  }), [seatRows, seatInputs]);

  const audit = useMemo(() => computeChipRaceAudit({
    retiringDenom,
    nextDenom,
    seats: mappedSeats,
  }), [mappedSeats, retiringDenom, nextDenom]);

  const handleSubmitChipRace = useCallback(async (e) => {
    e?.preventDefault?.();
    const tid = tournamentId;
    const tNum = Number(tableNumber);
    if (!tid || !Number.isInteger(tNum) || tNum <= 0 || submitting || disabled) return;
    haptic?.();
    setSubmitting(true);
    try {
      const doFetch = fetchFn || commanderFetch;
      const r = await doFetch(`/api/commander/tournaments/${encodeURIComponent(tid)}/clock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'record_chip_race',
          table_number: tNum,
          retiring_denom: audit.retiring_denom,
          next_denom: audit.next_denom,
          seats: mappedSeats,
          total_odd_value: audit.total_odd_value,
          new_chips_awarded_count: audit.new_chips_awarded_count,
          total_awarded_value: audit.total_awarded_value,
          chip_drift: audit.chip_drift,
          winners: audit.winners,
          audit,
        }),
      });
      const j = parseApiResponse ? await parseApiResponse(r) : await r.json().catch(() => null);
      if (r.ok && j?.success !== false) {
        broadcastChange?.('tournaments');
        setToast?.({
          type: 'success',
          text: `Chip-Race Recorded For Table ${tNum} (${audit.new_chips_awarded_count} Chip${audit.new_chips_awarded_count === 1 ? '' : 's'} Awarded)`,
        });
        onClose?.();
      } else {
        setToast?.({ type: 'error', text: apiError(j, 'Could Not Record Chip-Race Audit') });
      }
    } catch {
      setToast?.({ type: 'error', text: 'Network Error Recording Chip-Race Audit' });
    } finally {
      setSubmitting(false);
    }
  }, [tournamentId, tableNumber, submitting, disabled, haptic, fetchFn, parseApiResponse, mappedSeats, audit, broadcastChange, setToast, onClose]);

  if (!open) return null;

  return (
    <SatinDialog
      id="wave6-chip-race-wizard"
      open={open}
      onDismiss={() => !submitting && onClose?.()}
      label="Interactive Chip-Race And Color-Up Wizard"
      style={{ maxWidth: 560, width: '100%', maxHeight: '90vh', overflowY: 'auto', padding: 20, background: '#0A1829', border: '1px solid #445E77', borderRadius: 16 }}
    >
      <form
        data-testid="chip-race-wizard-dialog"
        onSubmit={handleSubmitChipRace}
        style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Sparkles size={18} color="#F2F7FF" aria-hidden="true" />
            <h3 style={{ margin: 0, fontSize: 16, fontWeight: 800, color: '#F2F7FF' }}>
              Chip-Race &amp; Color-Up Wizard · Table {tableNumber}
            </h3>
          </div>
          <SatinButton
            variant="ghost"
            size="sm"
            type="button"
            aria-label="Close Chip-Race Wizard"
            onClick={() => onClose?.()}
            style={{ minHeight: 38, minWidth: 38 }}
          >
            <X size={16} aria-hidden="true" />
          </SatinButton>
        </div>

        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {CHIP_RACE_PRESETS.map((preset) => {
            const active = retiringDenom === preset.retiring && nextDenom === preset.next;
            return (
              <SatinButton
                key={preset.label}
                variant={active ? 'primary' : 'secondary'}
                size="sm"
                type="button"
                pressed={active}
                onClick={() => {
                  setRetiringDenom(preset.retiring);
                  setNextDenom(preset.next);
                }}
                style={{ minHeight: 34, padding: '4px 10px', fontSize: 11, fontWeight: 800 }}
              >
                {preset.label}
              </SatinButton>
            );
          })}
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          <label style={{ fontSize: 12, fontWeight: 700, color: '#A9BDD1' }}>
            Retiring Denomination
            <input
              type="number"
              min={1}
              value={retiringDenom}
              onChange={(e) => setRetiringDenom(Math.max(1, Number(e.target.value) || 25))}
              style={{ display: 'block', width: '100%', marginTop: 4, minHeight: 38, borderRadius: 8, border: '1px solid #445E77', background: '#0D192E', color: '#F2F7FF', padding: '6px 10px' }}
            />
          </label>
          <label style={{ fontSize: 12, fontWeight: 700, color: '#A9BDD1' }}>
            Next Denomination
            <input
              type="number"
              min={1}
              value={nextDenom}
              onChange={(e) => setNextDenom(Math.max(1, Number(e.target.value) || 100))}
              style={{ display: 'block', width: '100%', marginTop: 4, minHeight: 38, borderRadius: 8, border: '1px solid #445E77', background: '#0D192E', color: '#F2F7FF', padding: '6px 10px' }}
            />
          </label>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
          <div style={{ borderRadius: 10, background: '#0D192E', border: '1px solid #1E3A5F', padding: '8px 10px', textAlign: 'center' }}>
            <div style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', color: '#9FB3C8' }}>Odd Value</div>
            <div style={{ fontSize: 16, fontWeight: 900, color: '#F2F7FF', fontVariantNumeric: 'tabular-nums' }}>
              {audit.total_odd_value.toLocaleString()}
            </div>
          </div>
          <div style={{ borderRadius: 10, background: '#0D192E', border: '1px solid #1054AE', padding: '8px 10px', textAlign: 'center' }}>
            <div style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', color: '#9FB3C8' }}>New Chips</div>
            <div data-testid="chip-race-awarded-count" style={{ fontSize: 16, fontWeight: 900, color: '#FFFFFF', fontVariantNumeric: 'tabular-nums' }}>
              {audit.new_chips_awarded_count} × {audit.next_denom}
            </div>
          </div>
          <div style={{ borderRadius: 10, background: '#0D192E', border: '1px solid #1E3A5F', padding: '8px 10px', textAlign: 'center' }}>
            <div style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', color: '#9FB3C8' }}>Chip Drift</div>
            <div style={{ fontSize: 16, fontWeight: 900, color: '#F2F7FF', fontVariantNumeric: 'tabular-nums' }}>
              +{audit.chip_drift.toLocaleString()}
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 220, overflowY: 'auto' }}>
          {seatRows.map((row) => {
            const cur = seatInputs[row.seat_number] || { odd_chips: '', drawn_cards: '' };
            return (
              <div
                key={row.seat_number}
                style={{
                  display: 'grid', gridTemplateColumns: '1.2fr 0.8fr 1fr', gap: 8, alignItems: 'center',
                  padding: '6px 8px', borderRadius: 10, background: '#0D192E', border: '1px solid #1E3A5F',
                }}
              >
                <div style={{ fontSize: 12, fontWeight: 700, color: '#F2F7FF', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  S{row.seat_number} · {row.player_name}
                </div>
                <input
                  type="number"
                  min={0}
                  placeholder="Odd Chips"
                  aria-label={`Seat ${row.seat_number} Odd Chips`}
                  value={cur.odd_chips}
                  onChange={(e) => setSeatInputs((prev) => ({
                    ...prev,
                    [row.seat_number]: { ...(prev[row.seat_number] || {}), odd_chips: e.target.value },
                  }))}
                  style={{ minHeight: 34, borderRadius: 8, border: '1px solid #445E77', background: '#0A1829', color: '#F2F7FF', padding: '4px 8px', fontSize: 12 }}
                />
                <input
                  type="text"
                  placeholder="Cards (AS, KH)"
                  aria-label={`Seat ${row.seat_number} Drawn Cards`}
                  value={cur.drawn_cards}
                  onChange={(e) => setSeatInputs((prev) => ({
                    ...prev,
                    [row.seat_number]: { ...(prev[row.seat_number] || {}), drawn_cards: e.target.value },
                  }))}
                  style={{ minHeight: 34, borderRadius: 8, border: '1px solid #445E77', background: '#0A1829', color: '#F2F7FF', padding: '4px 8px', fontSize: 12 }}
                />
              </div>
            );
          })}
        </div>

        {audit.winners.length > 0 && (
          <div
            data-testid="chip-race-winners-list"
            style={{ borderRadius: 10, background: '#0D192E', border: '1px solid #1054AE', padding: 10, display: 'flex', flexDirection: 'column', gap: 4 }}
          >
            <div style={{ fontSize: 11, fontWeight: 800, color: '#A9BDD1', textTransform: 'uppercase' }}>
              High-Card Race Winners
            </div>
            {audit.winners.map((w) => (
              <div key={`${w.seat_number}-${w.winning_card}`} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, fontWeight: 700, color: '#F2F7FF' }}>
                <span>Seat {w.seat_number} · {w.player_name} ({w.winning_card})</span>
                <span>+{w.awarded_value.toLocaleString()}</span>
              </div>
            ))}
          </div>
        )}

        <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
          <SatinButton
            variant="secondary"
            size="md"
            type="button"
            disabled={submitting}
            onClick={() => onClose?.()}
            style={{ flex: 1, minHeight: 44 }}
          >
            Cancel
          </SatinButton>
          <SatinButton
            variant="primary"
            size="md"
            type="submit"
            disabled={submitting || disabled}
            data-testid="chip-race-submit-btn"
            style={{ flex: 1, minHeight: 44 }}
          >
            {submitting ? 'Recording...' : 'Record Chip-Race Audit'}
          </SatinButton>
        </div>
      </form>
    </SatinDialog>
  );
}

/**
 * Default export: Expanded Wave 5 Floor Tools + Bag Photo Proof + Wave 6 Chip-Race Wizard.
 * Dynamically mounted from TabletFleetPanels.jsx ONLY when Floor Tools or Bag Proof is open.
 */
export default function TabletWave5Drawer({
  showBar = false,
  bagProofOpen = false,
  onCloseBagProof,
  onOpenBagProof,
  fullscreenTable,
  fullscreenTableNum,
  fullscreenSeats = [],
  tournamentData = {},
  tournamentSettings = {},
  haptic,
  commanderFetchFn,
  parseApiResponse,
  broadcastChange,
  setToast,
  onStacksSaved,
}) {
  const [wave5Busy, setWave5Busy] = useState('');
  const [wave5MixedHand, setWave5MixedHand] = useState(1);
  const [wave5TagTeamIdx, setWave5TagTeamIdx] = useState(0);
  const [wave5TagSwaps, setWave5TagSwaps] = useState([]);
  const [chipRaceOpen, setChipRaceOpen] = useState(false);
  const [tdaServedDelta, setTdaServedDelta] = useState({});

  const [bagProofEntryId, setBagProofEntryId] = useState('');
  const [bagProofSeal, setBagProofSeal] = useState('');
  const [bagProofChips, setBagProofChips] = useState('');
  const [bagProofPhotoRef, setBagProofPhotoRef] = useState('');
  const [bagProofDealerBadge, setBagProofDealerBadge] = useState('');
  const [bagProofPlayerPin, setBagProofPlayerPin] = useState('');
  const [bagProofBusy, setBagProofBusy] = useState(false);

  const n = fullscreenTableNum || fullscreenTable?.table_number || fullscreenTable?.number || 1;
  const tid = fullscreenTable?.tournament_id || null;

  useEffect(() => {
    if (!bagProofOpen) return;
    const firstEntry = asArray(fullscreenSeats).find((s) => s && (s.entry_id || s.id));
    setBagProofEntryId(firstEntry ? String(firstEntry.entry_id || firstEntry.id) : '');
    setBagProofChips(firstEntry?.current_chips ? String(firstEntry.current_chips) : '');
  }, [bagProofOpen, fullscreenSeats]);

  const wave5Telemetry = useMemo(
    () => (
      tournamentData.wave5_telemetry
      || tournamentData.clock?.wave5_telemetry
      || tournamentSettings.wave5_telemetry
      || {}
    ),
    [tournamentData.wave5_telemetry, tournamentData.clock?.wave5_telemetry, tournamentSettings.wave5_telemetry]
  );

  const wave8Telemetry = useMemo(
    () => (
      tournamentData.wave8_telemetry
      || tournamentData.clock?.wave8_telemetry
      || tournamentSettings.wave8_telemetry
      || {}
    ),
    [tournamentData.wave8_telemetry, tournamentData.clock?.wave8_telemetry, tournamentSettings.wave8_telemetry]
  );

  const wave8TdaPenalties = useMemo(() => {
    const tNum = Number(fullscreenTableNum || n) || 0;
    const rawList = asArray(wave8Telemetry?.tda_rulings?.active_penalties);
    return rawList
      .filter((pen) => {
        if (!pen || typeof pen !== 'object') return false;
        if (pen.active === false) return false;
        const penTable = Number(pen.table_number);
        if (Number.isInteger(penTable) && penTable > 0 && tNum > 0 && penTable !== tNum) {
          return false;
        }
        return true;
      })
      .map((pen, idx) => {
        const id = String(pen.id || `tda-pen-${idx + 1}`);
        const total = Math.max(0, Number(pen.total_missed_hands ?? pen.missed_hands_total ?? 0) || 0);
        const baseServed = Math.max(0, Number(pen.served_missed_hands ?? pen.missed_hands_served ?? 0) || 0);
        const localDelta = Math.max(0, Number(tdaServedDelta[id] || 0));
        const served = total > 0 ? Math.min(total, baseServed + localDelta) : baseServed + localDelta;
        const remaining = total > 0
          ? Math.max(0, total - served)
          : Math.max(0, (Number(pen.remaining_missed_hands ?? 0) || 0) - localDelta);
        return {
          ...pen,
          id,
          total_missed_hands: total,
          served_missed_hands: served,
          remaining_missed_hands: remaining,
        };
      })
      .filter((pen) => pen.penalty_type === 'disqualification' || pen.remaining_missed_hands > 0);
  }, [wave8Telemetry?.tda_rulings?.active_penalties, fullscreenTableNum, n, tdaServedDelta]);

  const wave5TagTeamRoster = useMemo(
    () => resolveWave5TagTeamRoster(wave5Telemetry, tournamentSettings, fullscreenTableNum),
    [wave5Telemetry, tournamentSettings, fullscreenTableNum]
  );

  useEffect(() => {
    if (!fullscreenTableNum) return;
    const mgHand = Number(
      wave5Telemetry.mixed_game_rotation?.current_hand_number
      ?? tournamentSettings.wave5_mixed_game?.current_hand_number
      ?? tournamentSettings.mixed_game?.current_hand_number
      ?? tournamentSettings.wave5?.mixed_game?.current_hand_number
      ?? tournamentData.mixed_game?.current_hand_number
    );
    if (Number.isFinite(mgHand) && mgHand >= 1) {
      setWave5MixedHand(mgHand);
    }
    if (wave5TagTeamRoster) {
      const rosterMembers = asArray(wave5TagTeamRoster.members);
      if (wave5TagTeamRoster.active_member_id && rosterMembers.length > 0) {
        const idx = rosterMembers.findIndex((m) => String(m?.id) === String(wave5TagTeamRoster.active_member_id));
        if (idx >= 0) setWave5TagTeamIdx(idx);
      }
      if (Array.isArray(wave5TagTeamRoster.swap_history)) {
        setWave5TagSwaps(wave5TagTeamRoster.swap_history);
      }
    }
  }, [
    fullscreenTableNum,
    wave5Telemetry.mixed_game_rotation?.current_hand_number,
    tournamentSettings.wave5_mixed_game?.current_hand_number,
    tournamentSettings.mixed_game?.current_hand_number,
    tournamentSettings.wave5?.mixed_game?.current_hand_number,
    tournamentData.mixed_game?.current_hand_number,
    wave5TagTeamRoster,
  ]);

  const wave5MixedCfg = wave5Telemetry.mixed_game_rotation
    || tournamentSettings.wave5_mixed_game
    || tournamentSettings.mixed_game
    || tournamentSettings.wave5?.mixed_game
    || tournamentData.mixed_game
    || {};

  const wave5MixedState = useMemo(() => computeMixedGameRotationState({
    rotationKey: wave5MixedCfg.rotation_key || wave5MixedCfg.rotationKey || tournamentSettings.game_variant || 'horse',
    customGames: Array.isArray(wave5MixedCfg.custom_games || wave5MixedCfg.games) ? (wave5MixedCfg.custom_games || wave5MixedCfg.games) : null,
    mode: wave5MixedCfg.mode || 'hands',
    handsPerGame: Number(wave5MixedCfg.hands_per_game ?? wave5MixedCfg.handsPerGame ?? 8) || 8,
    minutesPerGame: Number(wave5MixedCfg.minutes_per_game ?? wave5MixedCfg.minutesPerGame ?? 30) || 30,
    currentHandNumber: wave5MixedHand,
    elapsedMinutes: Number(wave5MixedCfg.elapsed_minutes ?? wave5MixedCfg.elapsedMinutes ?? 0) || 0,
    dealerSelectedGame: wave5MixedCfg.dealer_selected_game || wave5MixedCfg.dealerSelectedGame || '',
  }), [wave5MixedCfg, tournamentSettings.game_variant, wave5MixedHand]);

  const wave5ActivePenalties = useMemo(() => {
    const telemetryPens = normalizeWave5Penalties(wave5Telemetry.active_penalties);
    const settingsPens = normalizeWave5Penalties(tournamentSettings.wave5_penalties);
    return telemetryPens.length > 0 ? telemetryPens : settingsPens;
  }, [wave5Telemetry.active_penalties, tournamentSettings.wave5_penalties]);

  const wave5PenalizedSeats = useMemo(() => {
    const tNum = Number(fullscreenTableNum) || 0;
    const out = [];
    const seenKeys = new Set();
    for (const seat of fullscreenSeats) {
      const pen = seat?.penalty
        || seat?.active_penalty
        || seat?.metadata?.penalty
        || matchPenaltyToSeat(seat, wave5ActivePenalties, tNum);
      if (!pen || !isPenaltyActiveRecord(pen)) continue;
      const evalState = evaluatePlayerPenaltyState({
        penaltyType: pen.penalty_type || pen.type || '1_orbit',
        tableSeats: Number(fullscreenTable?.max_seats || 9),
        handsElapsed: Number(pen.hands_elapsed || 0),
        startedAtMs: Number(pen.started_at_ms || (pen.started_at ? Date.parse(pen.started_at) : 0)) || 0,
        priorPenaltyCount: Number(pen.prior_penalty_count || 0),
        reason: pen.reason || '',
      });
      if (evalState.is_active) {
        const key = `${seat.seat_number ?? ''}:${String(seat.player_name || '').toLowerCase()}`;
        seenKeys.add(key);
        out.push({
          seatNumber: seat.seat_number,
          playerName: seat.player_name || `Seat ${seat.seat_number}`,
          banner: evalState.sitting_out_banner,
        });
      }
    }
    for (const pen of wave5ActivePenalties) {
      if (!isPenaltyActiveRecord(pen)) continue;
      const penTable = Number(pen.table_number);
      if (Number.isInteger(penTable) && penTable > 0 && tNum > 0 && penTable !== tNum) continue;
      const key = `${pen.seat_number ?? ''}:${String(pen.player_name || '').toLowerCase()}`;
      if (seenKeys.has(key)) continue;
      const evalState = evaluatePlayerPenaltyState({
        penaltyType: pen.penalty_type || pen.type || '1_orbit',
        tableSeats: Number(fullscreenTable?.max_seats || 9),
        handsElapsed: Number(pen.hands_elapsed || 0),
        startedAtMs: Number(pen.started_at_ms || (pen.started_at ? Date.parse(pen.started_at) : 0)) || 0,
        priorPenaltyCount: Number(pen.prior_penalty_count || 0),
        reason: pen.reason || '',
      });
      if (evalState.is_active) {
        seenKeys.add(key);
        out.push({
          seatNumber: pen.seat_number ?? '?',
          playerName: pen.player_name || (pen.seat_number ? `Seat ${pen.seat_number}` : 'Player'),
          banner: evalState.sitting_out_banner,
        });
      }
    }
    return out;
  }, [fullscreenSeats, fullscreenTable?.max_seats, fullscreenTableNum, wave5ActivePenalties]);

  const wave5TagTeamMembers = useMemo(() => {
    const rosterMembers = asArray(wave5TagTeamRoster?.members);
    if (rosterMembers.length >= 2) return rosterMembers;
    const cfgMembers = asArray(
      tournamentSettings.wave5_tag_team?.members
      || tournamentSettings.tag_team?.members
      || tournamentSettings.wave5?.tag_team?.members
    );
    if (cfgMembers.length >= 2) return cfgMembers;
    return [
      { id: 'member-a', name: 'Partner A' },
      { id: 'member-b', name: 'Partner B' },
    ];
  }, [wave5TagTeamRoster, tournamentSettings.wave5_tag_team?.members, tournamentSettings.tag_team?.members, tournamentSettings.wave5?.tag_team?.members]);

  const wave5TagTeamState = useMemo(() => evaluateTagTeamRosterState({
    teamId: wave5TagTeamRoster?.team_id || `table-${fullscreenTableNum || 1}`,
    members: wave5TagTeamMembers,
    activeMemberId: wave5TagTeamMembers[wave5TagTeamIdx % wave5TagTeamMembers.length]?.id,
    swapHistory: wave5TagSwaps,
    mandatoryMinSwaps: 1,
  }), [wave5TagTeamRoster?.team_id, fullscreenTableNum, wave5TagTeamMembers, wave5TagTeamIdx, wave5TagSwaps]);

  const handleWave5FloorDispatch = useCallback(async (category, label) => {
    const tNum = Number(n);
    if (!tid || !Number.isInteger(tNum) || tNum <= 0 || wave5Busy) return;
    haptic?.();
    const ticket = buildFloorDispatchTicket({
      tableNumber: tNum,
      category,
      requestedBy: `Table ${tNum} Tablet`,
    });
    setWave5Busy(category);
    try {
      const fetchFn = commanderFetchFn || commanderFetch;
      const r = await fetchFn(`/api/commander/tournaments/${encodeURIComponent(tid)}/clock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'floor_dispatch_ticket',
          table_number: tNum,
          category: ticket.category,
          ticket,
        }),
      });
      const j = parseApiResponse ? await parseApiResponse(r) : await r.json().catch(() => null);
      if (r.ok && j?.success !== false) {
        const respData = j ? apiData(j) : {};
        const serverTicketId = respData?.ticket?.id || j?.ticket?.id || respData?.id || ticket.id;
        broadcastChange?.('tournaments');
        setToast?.({ type: 'success', text: `${label} Dispatched For Table ${tNum} (${serverTicketId})` });
      } else {
        setToast?.({ type: 'error', text: apiError(j, `${label} Dispatch Failed`) });
      }
    } catch {
      setToast?.({ type: 'error', text: `Network Error Dispatching ${label}` });
    } finally {
      setWave5Busy('');
    }
  }, [tid, n, wave5Busy, haptic, commanderFetchFn, parseApiResponse, broadcastChange, setToast]);

  const handleWave5AdvanceMixedGame = useCallback(async () => {
    const tNum = Number(n);
    if (!tid || !Number.isInteger(tNum) || tNum <= 0 || wave5Busy) return;
    haptic?.();
    const perGame = Number(wave5MixedState.units_per_game || 8);
    const nextHand = wave5MixedHand + perGame;
    setWave5Busy('advance_mixed_game');
    try {
      const fetchFn = commanderFetchFn || commanderFetch;
      const r = await fetchFn(`/api/commander/tournaments/${encodeURIComponent(tid)}/clock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'advance_mixed_game',
          table_number: tNum,
          current_hand_number: nextHand,
          next_game: wave5MixedState.next_game,
        }),
      });
      const j = parseApiResponse ? await parseApiResponse(r) : await r.json().catch(() => null);
      if (r.ok && j?.success !== false) {
        const respData = j ? apiData(j) : {};
        const serverHand = Number(
          respData?.mixed_game_rotation?.current_hand_number
          ?? respData?.wave5_telemetry?.mixed_game_rotation?.current_hand_number
          ?? nextHand
        );
        setWave5MixedHand(Number.isFinite(serverHand) && serverHand >= 1 ? serverHand : nextHand);
        broadcastChange?.('tournaments');
        setToast?.({ type: 'success', text: `Mixed Game Advanced To ${wave5MixedState.next_game}` });
      } else {
        setToast?.({ type: 'error', text: apiError(j, 'Advance Mixed Game Failed') });
      }
    } catch {
      setToast?.({ type: 'error', text: 'Network Error Advancing Mixed Game' });
    } finally {
      setWave5Busy('');
    }
  }, [tid, n, wave5Busy, haptic, wave5MixedState, wave5MixedHand, commanderFetchFn, parseApiResponse, broadcastChange, setToast]);

  const handleWave5SubmitBreakChips = useCallback(async () => {
    const tNum = Number(n);
    if (!tid || !Number.isInteger(tNum) || tNum <= 0 || wave5Busy) return;
    haptic?.();
    const submissions = fullscreenSeats
      .filter((s) => s && s.status !== 'eliminated')
      .map((s) => ({
        player_id: s.player_id || s.entry_id || s.id || null,
        player_name: String(s.player_name || `Seat ${s.seat_number || 0}`).trim(),
        table_number: tNum,
        seat_number: Math.max(0, Number(s.seat_number) || 0),
        chip_count: Math.max(0, Math.round(Number(s.current_chips ?? s.chips ?? 0) || 0)),
        dealer_verified: true,
      }));
    const reconciled = reconcileBreakChipCounts(submissions, {
      totalChipsInPlay: Number(tournamentData.total_chips_in_play || 0),
    });
    setWave5Busy('submit_break_chips');
    try {
      const fetchFn = commanderFetchFn || commanderFetch;
      const r = await fetchFn(`/api/commander/tournaments/${encodeURIComponent(tid)}/clock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'submit_break_chips',
          table_number: tNum,
          dealer_verified: true,
          submissions,
          summary: reconciled,
        }),
      });
      const j = parseApiResponse ? await parseApiResponse(r) : await r.json().catch(() => null);
      if (r.ok && j?.success !== false) {
        broadcastChange?.('tournaments');
        setToast?.({ type: 'success', text: `Dealer-Verified Break Chips Submitted (${reconciled.verified_count} Seats)` });
      } else {
        setToast?.({ type: 'error', text: apiError(j, 'Break Chip Count Submit Failed') });
      }
    } catch {
      setToast?.({ type: 'error', text: 'Network Error Submitting Break Chip Counts' });
    } finally {
      setWave5Busy('');
    }
  }, [tid, n, wave5Busy, haptic, fullscreenSeats, tournamentData.total_chips_in_play, commanderFetchFn, parseApiResponse, broadcastChange, setToast]);

  const handleWave8ServeTdaPenaltyHand = useCallback(async (penalty) => {
    const tNum = Number(n);
    if (!tid || !Number.isInteger(tNum) || tNum <= 0 || !penalty || wave5Busy) return;
    haptic?.();
    const busyKey = `tda_penalty_${penalty.id}`;
    const nextServed = (Number(penalty.served_missed_hands) || 0) + 1;
    setWave5Busy(busyKey);
    try {
      const fetchFn = commanderFetchFn || commanderFetch;
      const r = await fetchFn(`/api/commander/tournaments/${encodeURIComponent(tid)}/clock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'record_tda_penalty',
          operation: 'serve_hand',
          hands_served: 1,
          table_number: tNum,
          penalty_id: penalty.id,
          player_id: penalty.player_id || undefined,
          player_name: penalty.player_name,
          seat_number: penalty.seat_number || undefined,
          penalty_type: penalty.penalty_type || '1_orbit',
          ruling_code: penalty.ruling_code || 'TDA-71',
          reason: penalty.reason || 'Floor Ruling',
          missed_hands_total: Number(penalty.total_missed_hands) || 0,
          missed_hands_served: nextServed,
        }),
      });
      const j = parseApiResponse ? await parseApiResponse(r) : await r.json().catch(() => null);
      if (r.ok && j?.success !== false) {
        setTdaServedDelta((prev) => ({ ...prev, [penalty.id]: (Number(prev[penalty.id]) || 0) + 1 }));
        broadcastChange?.('tournaments');
        const nextRemaining = Math.max(0, (Number(penalty.remaining_missed_hands) || 1) - 1);
        setToast?.({
          type: 'success',
          text: nextRemaining > 0
            ? `${penalty.player_name}: ${nextRemaining} Missed Hand${nextRemaining === 1 ? '' : 's'} Remaining`
            : `${penalty.player_name}: TDA Penalty Orbit Completed`,
        });
      } else {
        setToast?.({ type: 'error', text: apiError(j, 'Could Not Update TDA Penalty Countdown') });
      }
    } catch {
      setToast?.({ type: 'error', text: 'Network Error Updating TDA Penalty Countdown' });
    } finally {
      setWave5Busy('');
    }
  }, [tid, n, wave5Busy, haptic, commanderFetchFn, parseApiResponse, broadcastChange, setToast]);

  const handleWave5TagTeamSwap = useCallback(async () => {
    const tNum = Number(n);
    if (!tid || !Number.isInteger(tNum) || tNum <= 0 || wave5Busy) return;
    haptic?.();
    const currentMember = wave5TagTeamMembers[wave5TagTeamIdx % wave5TagTeamMembers.length];
    const nextIdx = (wave5TagTeamIdx + 1) % wave5TagTeamMembers.length;
    const nextMember = wave5TagTeamMembers[nextIdx];
    const nextSwaps = [
      ...wave5TagSwaps,
      {
        from_member_id: currentMember?.id || null,
        to_member_id: nextMember?.id || null,
        at: new Date().toISOString(),
      },
    ];
    const teamId = wave5TagTeamRoster?.team_id || `table-${tNum}`;
    const firstActiveSeat = fullscreenSeats.find((s) => s && s.status !== 'eliminated');
    const seatNum = Number(wave5TagTeamRoster?.seat_number ?? firstActiveSeat?.seat_number ?? 1) || 1;
    setWave5Busy('tag_team_swap');
    try {
      const fetchFn = commanderFetchFn || commanderFetch;
      const r = await fetchFn(`/api/commander/tournaments/${encodeURIComponent(tid)}/clock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'tag_team_swap',
          table_number: tNum,
          seat_number: seatNum,
          team_id: teamId,
          members: wave5TagTeamMembers,
          active_member_id: nextMember?.id,
          swap_history: nextSwaps,
        }),
      });
      const j = parseApiResponse ? await parseApiResponse(r) : await r.json().catch(() => null);
      if (r.ok && j?.success !== false) {
        const respData = j ? apiData(j) : {};
        const serverRoster = respData?.roster || respData?.tag_team_roster || null;
        if (serverRoster?.active_member_id) {
          const foundIdx = wave5TagTeamMembers.findIndex((m) => String(m?.id) === String(serverRoster.active_member_id));
          setWave5TagTeamIdx(foundIdx >= 0 ? foundIdx : nextIdx);
        } else {
          setWave5TagTeamIdx(nextIdx);
        }
        setWave5TagSwaps(Array.isArray(serverRoster?.swap_history) ? serverRoster.swap_history : nextSwaps);
        broadcastChange?.('tournaments');
        setToast?.({ type: 'success', text: `Tag-Team Active Player Swapped To ${nextMember?.name || 'Partner'}` });
      } else {
        setToast?.({ type: 'error', text: apiError(j, 'Tag-Team Swap Failed') });
      }
    } catch {
      setToast?.({ type: 'error', text: 'Network Error Recording Tag-Team Swap' });
    } finally {
      setWave5Busy('');
    }
  }, [tid, n, wave5Busy, haptic, wave5TagTeamMembers, wave5TagTeamIdx, wave5TagSwaps, wave5TagTeamRoster, fullscreenSeats, commanderFetchFn, parseApiResponse, broadcastChange, setToast]);

  const handleFullscreenBagPhotoAttach = useCallback(async (e) => {
    const file = e?.target?.files?.[0];
    if (!file) return;
    const proof = await readCompactBagPhotoProof(file, fullscreenTableNum);
    setBagProofPhotoRef(proof);
  }, [fullscreenTableNum]);

  const handleSubmitFullscreenBagProof = useCallback(async (e) => {
    e?.preventDefault?.();
    const tNum = Number(n);
    if (!tid || bagProofBusy) return;
    if (!bagProofDealerBadge.trim()) {
      setToast?.({ type: 'error', text: 'Enter Dealer Badge Or PIN To Sign Off.' });
      return;
    }
    if (!/^\d{4}$/.test(bagProofPlayerPin.trim())) {
      setToast?.({ type: 'error', text: 'Enter Player 4-Digit Confirmation PIN.' });
      return;
    }
    const activeIds = fullscreenSeats
      .map((s) => s?.entry_id || s?.id)
      .filter((v) => typeof v === 'string' && v.trim().length > 0);
    const entryIds = bagProofEntryId ? [bagProofEntryId] : activeIds;
    const cleanedPhotoRef = bagProofPhotoRef.trim();
    const isDataUrl = cleanedPhotoRef.startsWith('data:image/');
    setBagProofBusy(true);
    try {
      const fetchFn = commanderFetchFn || commanderFetch;
      const r = await fetchFn(`/api/commander/tournaments/${encodeURIComponent(tid)}/bag-and-tag`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(entryIds.length > 0 ? { entry_ids: entryIds } : {}),
          table_number: Number.isInteger(tNum) ? tNum : undefined,
          bag_seal_number: bagProofSeal.trim() || undefined,
          verified_chips: bagProofChips ? Number(bagProofChips) : undefined,
          bag_photo_ref: cleanedPhotoRef || undefined,
          photo_proof_ref: cleanedPhotoRef || undefined,
          ...(isDataUrl ? { bag_photo_data_url: cleanedPhotoRef } : {}),
          dealer_verified_by: bagProofDealerBadge.trim(),
          dealer_badge: bagProofDealerBadge.trim(),
          player_confirmed: true,
          player_pin_confirm: bagProofPlayerPin.trim(),
          dual_pin_verified: true,
        }),
      });
      const j = parseApiResponse ? await parseApiResponse(r) : await r.json().catch(() => null);
      if (r.ok && j?.success !== false) {
        broadcastChange?.('tournaments');
        onCloseBagProof?.();
        setBagProofPlayerPin('');
        setToast?.({ type: 'success', text: `Bag Photo Proof & Dual-PIN Sign-Off Recorded For Table ${tNum}` });
        onStacksSaved?.();
      } else {
        setToast?.({ type: 'error', text: apiError(j, 'Bag-And-Tag Sign-Off Failed') });
      }
    } catch {
      setToast?.({ type: 'error', text: 'Network Error Submitting Bag-And-Tag Proof' });
    } finally {
      setBagProofBusy(false);
    }
  }, [tid, n, bagProofBusy, bagProofDealerBadge, bagProofPlayerPin, bagProofEntryId, bagProofSeal, bagProofChips, bagProofPhotoRef, fullscreenSeats, commanderFetchFn, parseApiResponse, broadcastChange, onCloseBagProof, setToast, onStacksSaved]);

  return (
    <>
      {showBar && (
        <>
          <SatinButton
            variant="secondary"
            size="sm"
            disabled={Boolean(wave5Busy)}
            data-testid="fullscreen-w5-call-floor"
            data-tablet-action="floor"
            onClick={() => handleWave5FloorDispatch('floor_call', 'Floor Call')}
            style={{ minHeight: 34, padding: '4px 10px', fontSize: 11, fontWeight: 800 }}
          >
            <TabletActionIcon action="floor" state={wave5Busy === 'floor_call' ? 'busy' : 'idle'} /> Call Floor
          </SatinButton>
          <SatinButton
            variant="secondary"
            size="sm"
            disabled={Boolean(wave5Busy)}
            data-testid="fullscreen-w5-chip-fill"
            data-tablet-action="chips"
            onClick={() => handleWave5FloorDispatch('chip_fill', 'Chip Fill')}
            style={{ minHeight: 34, padding: '4px 10px', fontSize: 11, fontWeight: 800 }}
          >
            <TabletActionIcon action="chips" state={wave5Busy === 'chip_fill' ? 'busy' : 'idle'} /> Chip Fill
          </SatinButton>
          <SatinButton
            variant="secondary"
            size="sm"
            disabled={Boolean(wave5Busy)}
            data-testid="fullscreen-w5-color-up-runner"
            onClick={() => handleWave5FloorDispatch('color_up_runner', 'Color-Up Runner')}
            style={{ minHeight: 34, padding: '4px 10px', fontSize: 11, fontWeight: 800 }}
          >
            <RefreshCw size={13} aria-hidden="true" /> Color-Up Runner
          </SatinButton>
          <SatinButton
            variant="primary"
            size="sm"
            data-testid="fullscreen-w6-chip-race-btn"
            onClick={() => { haptic?.(); setChipRaceOpen(true); }}
            style={{ minHeight: 34, padding: '4px 10px', fontSize: 11, fontWeight: 800 }}
          >
            <Sparkles size={13} aria-hidden="true" /> Chip-Race Wizard
          </SatinButton>
          {typeof onOpenBagProof === 'function' && (
            <SatinButton
              variant="secondary"
              size="sm"
              data-testid="fullscreen-w5-bag-photo-btn"
              onClick={() => { haptic?.(); onOpenBagProof(); }}
              style={{ minHeight: 34, padding: '4px 10px', fontSize: 11, fontWeight: 800 }}
            >
              <Camera size={13} aria-hidden="true" /> Bag Photo Proof
            </SatinButton>
          )}
          <span
            data-testid="fullscreen-w5-mixed-game-pill"
            style={{
              display: 'inline-flex', alignItems: 'center', gap: 6,
              padding: '4px 10px', borderRadius: 999,
              background: '#0D192E', border: '1px solid #1054AE',
              color: '#F2F7FF', fontSize: 11, fontWeight: 800,
            }}
          >
            {wave5MixedState.active_game} · Next: {wave5MixedState.next_game}
          </span>
          <SatinButton
            variant="primary"
            size="sm"
            disabled={Boolean(wave5Busy)}
            data-testid="fullscreen-w5-advance-mixed"
            onClick={handleWave5AdvanceMixedGame}
            style={{ minHeight: 34, padding: '4px 10px', fontSize: 11, fontWeight: 800 }}
          >
            Advance Game
          </SatinButton>
          <SatinButton
            variant="secondary"
            size="sm"
            disabled={Boolean(wave5Busy)}
            data-testid="fullscreen-w5-break-chips"
            data-tablet-action="update-stacks"
            onClick={handleWave5SubmitBreakChips}
            style={{ minHeight: 34, padding: '4px 10px', fontSize: 11, fontWeight: 800 }}
          >
            <TabletActionIcon action="update-stacks" state={wave5Busy === 'submit_break_chips' ? 'busy' : 'idle'} /> Break Chip Count
          </SatinButton>
          <SatinButton
            variant="secondary"
            size="sm"
            data-testid="fullscreen-w5-tag-team-swap"
            onClick={handleWave5TagTeamSwap}
            style={{ minHeight: 34, padding: '4px 10px', fontSize: 11, fontWeight: 800 }}
          >
            <Users size={13} aria-hidden="true" /> Tag-Team: {wave5TagTeamState.active_player_name}
          </SatinButton>
          {wave5PenalizedSeats.map((p) => (
            <span
              key={`pen-${p.seatNumber}`}
              data-testid={`fullscreen-w5-penalty-seat-${p.seatNumber}`}
              style={{
                display: 'inline-flex', alignItems: 'center', gap: 4,
                padding: '4px 8px', borderRadius: 999,
                background: '#0D192E', border: '1px solid #EF4444',
                color: '#FCA5A5', fontSize: 10, fontWeight: 800,
              }}
            >
              S{p.seatNumber}: {p.banner}
            </span>
          ))}
          {wave8TdaPenalties.length > 0 && (
            <div
              data-testid="fullscreen-w8-tda-orbit-countdown"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                flexWrap: 'wrap',
                padding: '4px 8px',
                borderRadius: 10,
                background: '#0D192E',
                border: '1px solid #EF4444',
              }}
            >
              <span style={{ fontSize: 10, fontWeight: 800, textTransform: 'uppercase', color: '#FCA5A5' }}>
                TDA Penalty Orbit:
              </span>
              {wave8TdaPenalties.map((pen) => (
                <span
                  key={pen.id}
                  data-testid={`fullscreen-w8-tda-penalty-${pen.id}`}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11, fontWeight: 800, color: '#F2F7FF' }}
                >
                  <span>
                    {pen.seat_number ? `S${pen.seat_number} ` : ''}{pen.player_name} ({pen.remaining_missed_hands} Left)
                  </span>
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    disabled={Boolean(wave5Busy) || pen.remaining_missed_hands <= 0}
                    data-testid={`fullscreen-w8-tda-serve-${pen.id}`}
                    onClick={() => handleWave8ServeTdaPenaltyHand(pen)}
                    style={{ minHeight: 28, padding: '2px 8px', fontSize: 10, fontWeight: 800 }}
                  >
                    -1 Hand Served
                  </SatinButton>
                </span>
              ))}
            </div>
          )}
        </>
      )}

      <ChipRaceWizardDialog
        open={chipRaceOpen}
        onClose={() => setChipRaceOpen(false)}
        tournamentId={tid}
        tableNumber={n}
        seats={fullscreenSeats}
        fetchFn={commanderFetchFn}
        parseApiResponse={parseApiResponse}
        broadcastChange={broadcastChange}
        setToast={setToast}
        haptic={haptic}
      />

      {bagProofOpen && (
        <SatinDialog
          id="fullscreen-bag-photo-proof"
          open={bagProofOpen}
          onDismiss={() => !bagProofBusy && onCloseBagProof?.()}
          label="Bag-And-Tag Photo Proof And Dual-PIN Sign-Off"
          style={{ maxWidth: 480, width: '100%', padding: 20, background: '#0A1829', border: '1px solid #445E77', borderRadius: 16 }}
        >
          <form onSubmit={handleSubmitFullscreenBagProof} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <h3 style={{ margin: 0, fontSize: 16, fontWeight: 800, color: '#F2F7FF' }}>
                Bag Photo Proof &amp; Dual-PIN · Table {n}
              </h3>
              <SatinButton
                variant="ghost"
                size="sm"
                type="button"
                aria-label="Close Bag Photo Proof"
                onClick={() => onCloseBagProof?.()}
                style={{ minHeight: 38, minWidth: 38 }}
              >
                <X size={16} aria-hidden="true" />
              </SatinButton>
            </div>
            <label style={{ fontSize: 12, fontWeight: 700, color: '#A9BDD1' }}>
              Seated Player
              <select
                value={bagProofEntryId}
                onChange={(e) => {
                  const val = e.target.value;
                  setBagProofEntryId(val);
                  const found = fullscreenSeats.find((s) => String(s?.entry_id || s?.id) === val);
                  if (found?.current_chips) setBagProofChips(String(found.current_chips));
                }}
                style={{ display: 'block', width: '100%', marginTop: 4, minHeight: 40, borderRadius: 8, border: '1px solid #445E77', background: '#0D192E', color: '#F2F7FF', padding: '6px 10px' }}
              >
                <option value="">All Active Table Seats</option>
                {fullscreenSeats
                  .filter((s) => s && (s.entry_id || s.id))
                  .map((s) => (
                    <option key={s.entry_id || s.id} value={String(s.entry_id || s.id)}>
                      S{s.seat_number} · {s.player_name || 'Player'} ({Number(s.current_chips || 0).toLocaleString()})
                    </option>
                  ))}
              </select>
            </label>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <label style={{ fontSize: 12, fontWeight: 700, color: '#A9BDD1' }}>
                Bag Seal #
                <input
                  type="text"
                  value={bagProofSeal}
                  onChange={(e) => setBagProofSeal(e.target.value)}
                  placeholder="SEAL-104"
                  style={{ display: 'block', width: '100%', marginTop: 4, minHeight: 40, borderRadius: 8, border: '1px solid #445E77', background: '#0D192E', color: '#F2F7FF', padding: '6px 10px' }}
                />
              </label>
              <label style={{ fontSize: 12, fontWeight: 700, color: '#A9BDD1' }}>
                Verified Chips
                <input
                  type="number"
                  value={bagProofChips}
                  onChange={(e) => setBagProofChips(e.target.value)}
                  placeholder="145000"
                  style={{ display: 'block', width: '100%', marginTop: 4, minHeight: 40, borderRadius: 8, border: '1px solid #445E77', background: '#0D192E', color: '#F2F7FF', padding: '6px 10px' }}
                />
              </label>
            </div>
            <label style={{ fontSize: 12, fontWeight: 700, color: '#A9BDD1' }}>
              Bag Photo Reference (Capture Or Enter Seal Photo Ref)
              <input
                type="file"
                accept="image/*"
                capture="environment"
                onChange={handleFullscreenBagPhotoAttach}
                style={{ display: 'block', width: '100%', marginTop: 4, fontSize: 12, color: '#A9BDD1' }}
              />
              <input
                type="text"
                value={bagProofPhotoRef}
                onChange={(e) => setBagProofPhotoRef(e.target.value)}
                placeholder="BAGPHOTO-T01-SEAL"
                style={{ display: 'block', width: '100%', marginTop: 6, minHeight: 38, borderRadius: 8, border: '1px solid #445E77', background: '#0D192E', color: '#F2F7FF', padding: '6px 10px' }}
              />
            </label>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <label style={{ fontSize: 12, fontWeight: 700, color: '#A9BDD1' }}>
                Dealer Badge / PIN
                <input
                  type="text"
                  value={bagProofDealerBadge}
                  onChange={(e) => setBagProofDealerBadge(e.target.value)}
                  placeholder="DLR-204"
                  style={{ display: 'block', width: '100%', marginTop: 4, minHeight: 40, borderRadius: 8, border: '1px solid #445E77', background: '#0D192E', color: '#F2F7FF', padding: '6px 10px' }}
                />
              </label>
              <label style={{ fontSize: 12, fontWeight: 700, color: '#A9BDD1' }}>
                Player 4-Digit PIN
                <input
                  type="password"
                  inputMode="numeric"
                  maxLength={4}
                  value={bagProofPlayerPin}
                  onChange={(e) => setBagProofPlayerPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                  placeholder="4 Digits"
                  style={{ display: 'block', width: '100%', marginTop: 4, minHeight: 40, borderRadius: 8, border: '1px solid #445E77', background: '#0D192E', color: '#F2F7FF', padding: '6px 10px' }}
                />
              </label>
            </div>
            <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
              <SatinButton
                variant="secondary"
                size="md"
                type="button"
                disabled={bagProofBusy}
                onClick={() => onCloseBagProof?.()}
                style={{ flex: 1, minHeight: 44 }}
              >
                Cancel
              </SatinButton>
              <SatinButton
                variant="primary"
                size="md"
                type="submit"
                disabled={bagProofBusy}
                style={{ flex: 1, minHeight: 44 }}
              >
                {bagProofBusy ? 'Submitting...' : 'Confirm Bag & Sign-Off'}
              </SatinButton>
            </div>
          </form>
        </SatinDialog>
      )}
    </>
  );
}
