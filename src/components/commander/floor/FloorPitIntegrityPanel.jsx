/**
 * Live Floor Pit Integrity Console: Third-Man-Walking, 2-Hour Rathole Locks & Bomb-Pot Cadence
 * Phase 3 Wave 2 + Phase 4 (P4-09 & P4-10)
 *
 * Expandable SatinPanel mounted via `next/dynamic(..., { ssr: false })` in `pages/commander/floor.js`.
 * Combines:
 *  - Cash-Game Third-Man-Walking & Absent-Seat Pick-Up Timers (30m ranks 1..2 vs 12m rank 3+)
 *    with inline Dual-Witness Seal-Bag Custody workflow (`abandoned-chip-bags` -> `pickup_chips`)
 *  - Active 2-Hour Rathole Stack Locks & Floor/Manager Overrides
 *  - Synchronized Dealer-Push Bomb-Pot Cadence (`nth_push`, `board_count`, `ante_dollars`,
 *    `game_variant`, `splash_amount_dollars`) & Provably Fair HMAC Splash-Pot Draw
 *
 * Rule 0: Zero em-dashes or en-dashes anywhere.
 */
import { useState, useEffect, useCallback } from 'react';
import { Timer, Lock, Zap, ChevronDown, ChevronUp, RefreshCw, AlertTriangle, ShieldCheck } from 'lucide-react';
import { SatinPanel, SatinButton, SatinChip } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, asNumber, asObject, readJson } from '../../../lib/commander/apiShape';

const BOMB_VARIANT_OPTIONS = [
  { value: 'nlh', label: 'NLH' },
  { value: 'plo', label: 'PLO' },
  { value: 'double_board_plo', label: 'Double-Board PLO' },
];

export default function FloorPitIntegrityPanel({ venueId, onNotify }) {
  const [expanded, setExpanded] = useState(false);
  const [activeTab, setActiveTab] = useState('absent'); // 'absent' | 'rathole' | 'bomb_pot'
  const [busy, setBusy] = useState(false);

  // Absent timers + dual-witness seal-bag custody state
  const [absentTimers, setAbsentTimers] = useState([]);
  const [absentSummary, setAbsentSummary] = useState({});
  const [awayTable, setAwayTable] = useState('1');
  const [awaySeat, setAwaySeat] = useState('1');
  const [awayName, setAwayName] = useState('');
  const [staffList, setStaffList] = useState([]);
  const [sealingTimerId, setSealingTimerId] = useState('');
  const [sealForm, setSealForm] = useState({
    seal_bag_number: '',
    witness_staff_id: '',
    denom_1: '0',
    denom_5: '0',
    denom_25: '0',
    denom_100: '0',
    property_description: '',
  });

  // Rathole locks state
  const [ratholeLocks, setRatholeLocks] = useState([]);
  const [depName, setDepName] = useState('');
  const [depGame, setDepGame] = useState('NLH');
  const [depStakes, setDepStakes] = useState('1/3');
  const [depStackDollars, setDepStackDollars] = useState('900');
  const [overrideReasonMap, setOverrideReasonMap] = useState({});

  // Bomb-pot cadence & splash-pot state
  const [bombConfig, setBombConfig] = useState({
    cadence_mode: 'disabled',
    nth_push: 2,
    board_count: 2,
    ante_dollars: 5,
    game_variant: 'double_board_plo',
  });
  const [splashAmountDollars, setSplashAmountDollars] = useState('100');
  const [splashResult, setSplashResult] = useState(null);

  const report = useCallback((type, text) => {
    if (typeof onNotify === 'function') onNotify({ type, text });
  }, [onNotify]);

  const loadAllPitState = useCallback(async () => {
    if (!venueId) return;
    try {
      const [absRes, ratRes, bpRes, stfRes] = await Promise.all([
        commanderFetch(`/api/commander/floor/absent-timers?venue_id=${encodeURIComponent(venueId)}`),
        commanderFetch(`/api/commander/games/rathole-locks?venue_id=${encodeURIComponent(venueId)}`),
        commanderFetch(`/api/commander/games/bomb-pot-cadence?venue_id=${encodeURIComponent(venueId)}`),
        commanderFetch(`/api/commander/staff?venue_id=${encodeURIComponent(venueId)}`).catch(() => null),
      ]);
      const [absJson, ratJson, bpJson, stfJson] = await Promise.all([
        readJson(absRes),
        readJson(ratRes),
        readJson(bpRes),
        stfRes ? readJson(stfRes) : Promise.resolve(null),
      ]);
      if (absRes.ok && absJson?.success) {
        const d = asObject(apiData(absJson));
        setAbsentTimers(asArray(d.timers));
        setAbsentSummary(asObject(d.summary));
      }
      if (ratRes.ok && ratJson?.success) {
        setRatholeLocks(asArray(apiData(ratJson).active_locks));
      }
      if (bpRes.ok && bpJson?.success) {
        const cfg = asObject(apiData(bpJson).config);
        setBombConfig((prev) => ({
          ...prev,
          ...cfg,
          nth_push: asNumber(cfg.nth_push, 2),
          board_count: Number(cfg.board_count) === 1 ? 1 : 2,
          ante_dollars: asNumber(cfg.ante_dollars, 5),
          game_variant: cfg.game_variant || 'double_board_plo',
        }));
      }
      if (stfRes?.ok && stfJson?.success) {
        const stfPayload = apiData(stfJson);
        const rows = Array.isArray(stfJson?.data)
          ? stfJson.data
          : asArray(stfPayload?.staff);
        setStaffList(rows.filter((s) => s && s.is_active !== false));
      }
    } catch { /* silent */ }
  }, [venueId]);

  useEffect(() => {
    if (expanded && venueId) {
      loadAllPitState();
    }
  }, [expanded, venueId, loadAllPitState]);

  const handleMarkAway = async (e) => {
    e.preventDefault();
    if (!venueId || busy) return;
    setBusy(true);
    try {
      const res = await commanderFetch('/api/commander/floor/absent-timers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'mark_away',
          table_number: Number(awayTable) || 1,
          seat_number: Number(awaySeat) || 1,
          player_name: awayName.trim() || `Seat ${awaySeat}`,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        report('error', json?.error?.message || json?.error || 'Could Not Start Away Timer');
        return;
      }
      const t = asObject(apiData(json).timer);
      setAwayName('');
      report(
        'success',
        t.is_third_man_walking
          ? `Third-Man-Walking Triggered (${t.allowed_minutes}m Limit On T${t.table_number} S${t.seat_number})`
          : `Away Timer Started (${t.allowed_minutes}m On T${t.table_number} S${t.seat_number})`,
      );
      await loadAllPitState();
    } catch {
      report('error', 'Network Error Starting Away Timer');
    } finally {
      setBusy(false);
    }
  };

  const openSealBagForm = (tm) => {
    const suffix = String(Date.now()).slice(-4);
    setSealingTimerId(tm.id);
    setSealForm({
      seal_bag_number: `BAG-T${tm.table_number}S${tm.seat_number}-${suffix}`,
      witness_staff_id: staffList[0]?.id || '',
      denom_1: '0',
      denom_5: '20',
      denom_25: '4',
      denom_100: '0',
      property_description: '',
    });
  };

  const computeSealFormBreakdown = () => {
    const c1 = Math.max(0, Math.trunc(Number(sealForm.denom_1) || 0));
    const c5 = Math.max(0, Math.trunc(Number(sealForm.denom_5) || 0));
    const c25 = Math.max(0, Math.trunc(Number(sealForm.denom_25) || 0));
    const c100 = Math.max(0, Math.trunc(Number(sealForm.denom_100) || 0));
    const breakdown = {};
    if (c1 > 0) breakdown['1'] = c1;
    if (c5 > 0) breakdown['5'] = c5;
    if (c25 > 0) breakdown['25'] = c25;
    if (c100 > 0) breakdown['100'] = c100;
    const totalDollars = c1 * 1 + c5 * 5 + c25 * 25 + c100 * 100;
    return {
      breakdown,
      amount_cents: totalDollars * 100,
      totalDollars,
    };
  };

  const handleTimerAction = async (timerId, action, sealBagId = null) => {
    if (!venueId || busy) return;
    setBusy(true);
    try {
      const res = await commanderFetch('/api/commander/floor/absent-timers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action,
          timer_id: timerId,
          ...(sealBagId ? { seal_bag_id: sealBagId } : {}),
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        report('error', json?.error?.message || json?.error || 'Timer Update Failed');
        return;
      }
      setSealingTimerId('');
      report('success', action === 'pickup_chips' ? 'Seat Picked Up & Linked To Custody Seal Bag' : 'Player Marked Returned');
      await loadAllPitState();
    } catch {
      report('error', 'Network Error Updating Timer');
    } finally {
      setBusy(false);
    }
  };

  const handleSealBagAndPickup = async (tm) => {
    if (!venueId || !tm?.id || busy) return;
    const { breakdown, amount_cents: amountCents } = computeSealFormBreakdown();
    if (!sealForm.seal_bag_number.trim() || !sealForm.witness_staff_id.trim()) {
      report('error', 'Seal Bag Number And Dual-Custody Witness Staff Member Are Required');
      return;
    }
    if (amountCents <= 0) {
      report('error', 'Enter At Least One Positive Chip Denomination Count Before Sealing');
      return;
    }
    setBusy(true);
    try {
      const sealRes = await commanderFetch('/api/commander/custody/abandoned-chip-bags', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'seal_bag',
          seal_bag_number: sealForm.seal_bag_number.trim(),
          item_type: 'abandoned_chips',
          table_number: tm.table_number,
          seat_number: tm.seat_number,
          member_id: tm.member_id || undefined,
          player_id: tm.player_id || undefined,
          patron_name: tm.player_name || undefined,
          amount_cents: amountCents,
          denomination_breakdown: breakdown,
          property_description: sealForm.property_description.trim() || undefined,
          witness_staff_id: sealForm.witness_staff_id.trim(),
        }),
      });
      const sealJson = await readJson(sealRes);
      if (!sealRes.ok || !sealJson?.success) {
        report('error', sealJson?.error?.message || sealJson?.error || 'Could Not Seal Abandoned Chip Custody Bag');
        setBusy(false);
        return;
      }
      const createdBag = asObject(apiData(sealJson).bag);
      const sealBagId = createdBag.id || null;

      const pickRes = await commanderFetch('/api/commander/floor/absent-timers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'pickup_chips',
          timer_id: tm.id,
          ...(sealBagId ? { seal_bag_id: sealBagId } : {}),
        }),
      });
      const pickJson = await readJson(pickRes);
      if (!pickRes.ok || !pickJson?.success) {
        report('error', pickJson?.error?.message || pickJson?.error || 'Bag Sealed But Timer Pick-Up Failed');
        setBusy(false);
        return;
      }
      setSealingTimerId('');
      report('success', `Sealed Bag ${createdBag.seal_bag_number || sealForm.seal_bag_number} & Picked Up T${tm.table_number} S${tm.seat_number}`);
      await loadAllPitState();
    } catch {
      report('error', 'Network Error Sealing Chip Custody Bag');
    } finally {
      setBusy(false);
    }
  };

  const handleRecordRatholeDeparture = async (e) => {
    e.preventDefault();
    if (!venueId || busy || !depName.trim()) return;
    setBusy(true);
    try {
      const res = await commanderFetch('/api/commander/games/rathole-locks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'record_departure',
          player_name: depName.trim(),
          game_type: depGame.trim() || 'NLH',
          stakes: depStakes.trim() || '1/3',
          departing_stack_cents: Math.round((Number(depStackDollars) || 0) * 100),
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        report('error', json?.error?.message || json?.error || 'Could Not Record Rathole Lock');
        return;
      }
      setDepName('');
      report('success', '2-Hour Rathole Departure Stack Lock Recorded');
      await loadAllPitState();
    } catch {
      report('error', 'Network Error Recording Rathole Lock');
    } finally {
      setBusy(false);
    }
  };

  const handleRatholeOverride = async (lockId) => {
    const reason = String(overrideReasonMap[lockId] || '').trim();
    if (!venueId || busy || reason.length < 3) {
      report('error', 'Enter An Override Reason (Min 3 Characters)');
      return;
    }
    setBusy(true);
    try {
      const res = await commanderFetch('/api/commander/games/rathole-locks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'manager_override',
          lock_id: lockId,
          override_reason: reason,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        report('error', json?.error?.message || json?.error || 'Override Rejected');
        return;
      }
      report('success', 'Rathole Lock Cleared With Floor Override');
      await loadAllPitState();
    } catch {
      report('error', 'Network Error Overriding Rathole Lock');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveBombConfig = async (nextModeOverride = null) => {
    if (!venueId || busy) return;
    const mode = nextModeOverride || bombConfig.cadence_mode || 'disabled';
    setBusy(true);
    try {
      const res = await commanderFetch('/api/commander/games/bomb-pot-cadence', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'update_config',
          config: {
            ...bombConfig,
            enabled: mode !== 'disabled',
            cadence_mode: mode,
            nth_push: Math.max(1, Math.min(24, Math.round(Number(bombConfig.nth_push) || 2))),
            board_count: Number(bombConfig.board_count) === 1 ? 1 : 2,
            ante_dollars: Math.max(1, Math.min(1000, Number(bombConfig.ante_dollars) || 5)),
            game_variant: bombConfig.game_variant || 'double_board_plo',
          },
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        report('error', json?.error?.message || json?.error || 'Could Not Save Bomb-Pot Cadence');
        return;
      }
      setBombConfig(asObject(apiData(json).config));
      report('success', `Bomb-Pot Cadence Saved (${mode.toUpperCase()})`);
    } catch {
      report('error', 'Network Error Saving Bomb-Pot Cadence');
    } finally {
      setBusy(false);
    }
  };

  const handleTriggerSplashPot = async () => {
    if (!venueId || busy) return;
    const splashDollars = Math.max(1, Number(splashAmountDollars) || 100);
    setBusy(true);
    try {
      const res = await commanderFetch('/api/commander/games/bomb-pot-cadence', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'trigger_splash_pot',
          splash_amount_dollars: splashDollars,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        report('error', json?.error?.message || json?.error || 'Splash-Pot Draw Failed');
        return;
      }
      const draw = asObject(apiData(json).draw);
      setSplashResult(draw);
      report(
        'success',
        draw.selected
          ? `Provably Fair $${splashDollars} Splash Pot Won By Table ${draw.selected.table_number} Seat ${draw.selected.seat_number}`
          : 'No Occupied Cash Seats Found For Splash-Pot Draw',
      );
    } catch {
      report('error', 'Network Error Running Splash-Pot Draw');
    } finally {
      setBusy(false);
    }
  };

  const sealSummary = computeSealFormBreakdown();

  return (
    <SatinPanel depth="raised" data-testid="floor-pit-integrity-panel" className="rounded-xl p-3.5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-lg bg-[#1054AE]/20 border border-[#1E3A5F] flex items-center justify-center shrink-0">
            <Timer className="w-4 h-4 text-[#F2F7FF]" />
          </div>
          <div>
            <div className="text-xs font-bold text-[#F2F7FF]">
              Live Pit Integrity: Third-Man-Walking, 2h Rathole Locks &amp; Bomb-Pot Cadence
            </div>
            <div className="text-[11px] text-[#9FB3C8]">
              Automated 30m/12m Absent-Seat Pick-Up Timers, Dual-Witness Seal-Bag Custody, Re-Entry Stack Floors, And Dealer-Push Bomb/Splash Pots.
            </div>
          </div>
        </div>
        <SatinButton
          variant="secondary"
          size="sm"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
          className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
        >
          {expanded ? 'Hide Pit Controls' : 'Pit Timers & Rathole'}
          {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
        </SatinButton>
      </div>

      {expanded && (
        <div className="pt-3 border-t border-[#1E3A5F] space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-2">
              <SatinChip
                selected={activeTab === 'absent'}
                onClick={() => setActiveTab('absent')}
                className="min-h-[44px] px-3 text-xs font-semibold"
              >
                Third-Man-Walking ({asNumber(absentSummary.away_count, absentTimers.length)})
              </SatinChip>
              <SatinChip
                selected={activeTab === 'rathole'}
                onClick={() => setActiveTab('rathole')}
                className="min-h-[44px] px-3 text-xs font-semibold"
              >
                <Lock className="w-3.5 h-3.5 mr-1 inline" />
                2h Rathole Locks ({ratholeLocks.length})
              </SatinChip>
              <SatinChip
                selected={activeTab === 'bomb_pot'}
                onClick={() => setActiveTab('bomb_pot')}
                className="min-h-[44px] px-3 text-xs font-semibold"
              >
                <Zap className="w-3.5 h-3.5 mr-1 inline" />
                Bomb &amp; Splash Pots
              </SatinChip>
            </div>
            <SatinButton
              variant="secondary"
              size="sm"
              disabled={busy}
              onClick={() => loadAllPitState()}
              aria-label="Refresh Pit Integrity State"
              className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
            </SatinButton>
          </div>

          {activeTab === 'absent' && (
            <div className="space-y-2.5">
              <SatinPanel depth="inset" className="p-3">
                <form onSubmit={handleMarkAway} className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                  <input
                    type="number"
                    min="1"
                    value={awayTable}
                    onChange={(e) => setAwayTable(e.target.value)}
                    placeholder="Table #"
                    className="min-h-[44px] px-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                  />
                  <input
                    type="number"
                    min="1"
                    max="10"
                    value={awaySeat}
                    onChange={(e) => setAwaySeat(e.target.value)}
                    placeholder="Seat #"
                    className="min-h-[44px] px-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                  />
                  <input
                    type="text"
                    value={awayName}
                    onChange={(e) => setAwayName(e.target.value)}
                    placeholder="Player Name"
                    className="min-h-[44px] px-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                  />
                  <SatinButton
                    type="submit"
                    variant="primary"
                    size="sm"
                    disabled={busy}
                    className="min-h-[44px] text-xs font-bold justify-center"
                  >
                    Mark Seat Away
                  </SatinButton>
                </form>
              </SatinPanel>

              {absentTimers.map((tm) => {
                const isSealingThis = sealingTimerId === tm.id;
                return (
                  <SatinPanel
                    key={tm.id}
                    depth="inset"
                    className={`p-2.5 space-y-2.5 border ${
                      tm.is_overdue ? 'border-[#EF4444]' : 'border-[#1E3A5F]'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="text-xs font-bold text-[#F2F7FF] flex items-center gap-1.5">
                          {tm.is_overdue && <AlertTriangle className="w-3.5 h-3.5 text-[#EF4444]" />}
                          T{tm.table_number} S{tm.seat_number} · {tm.player_name} (Rank #{tm.absence_rank})
                        </div>
                        <div className="text-[11px] text-[#9FB3C8]">
                          {tm.is_third_man_walking ? 'Third-Man-Walking 12m Rule' : `${tm.allowed_minutes}m Break Window`} ·{' '}
                          {tm.is_overdue
                            ? `Overdue By ${Math.ceil(asNumber(tm.overdue_seconds, 0) / 60)}m - Ready For Pick-Up`
                            : `${Math.ceil(asNumber(tm.remaining_seconds, 0) / 60)}m Remaining`}
                        </div>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        <SatinButton
                          variant="secondary"
                          size="sm"
                          disabled={busy}
                          onClick={() => handleTimerAction(tm.id, 'mark_returned')}
                          className="min-h-[44px] px-2.5 text-xs font-semibold"
                        >
                          Returned
                        </SatinButton>
                        <SatinButton
                          variant="danger"
                          size="sm"
                          disabled={busy}
                          data-testid={`pickup-chips-btn-${tm.id}`}
                          onClick={() => (isSealingThis ? setSealingTimerId('') : openSealBagForm(tm))}
                          className="min-h-[44px] px-2.5 text-xs font-bold"
                        >
                          {isSealingThis ? 'Cancel Seal-Bag' : 'Pick Up Chips'}
                        </SatinButton>
                      </div>
                    </div>

                    {isSealingThis && (
                      <div
                        data-testid={`seal-bag-custody-form-${tm.id}`}
                        className="pt-2.5 border-t border-[#1E3A5F] space-y-2.5"
                      >
                        <div className="flex items-center justify-between text-xs font-bold text-[#F2F7FF]">
                          <span className="flex items-center gap-1.5">
                            <ShieldCheck className="w-3.5 h-3.5 text-[#BDD0E2]" />
                            Dual-Witness Seal-Bag Custody (${sealSummary.totalDollars.toLocaleString()})
                          </span>
                          <SatinButton
                            type="button"
                            variant="ghost"
                            size="sm"
                            disabled={busy}
                            onClick={() => handleTimerAction(tm.id, 'pickup_chips')}
                            className="min-h-[44px] px-2.5 text-[11px] font-semibold"
                          >
                            Pick Up Empty Seat (No Chips)
                          </SatinButton>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <div>
                            <label className="text-[11px] text-[#BDD0E2] block mb-1">Tamper-Evident Seal Bag #</label>
                            <input
                              type="text"
                              value={sealForm.seal_bag_number}
                              onChange={(e) => setSealForm((prev) => ({ ...prev, seal_bag_number: e.target.value }))}
                              placeholder="BAG-T1S3-0001"
                              className="w-full min-h-[44px] px-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                            />
                          </div>
                          <div>
                            <label className="text-[11px] text-[#BDD0E2] block mb-1">Dual-Custody Witness Employee</label>
                            {staffList.length > 0 ? (
                              <select
                                value={sealForm.witness_staff_id}
                                aria-label="Dual-Custody Witness Staff"
                                onChange={(e) => setSealForm((prev) => ({ ...prev, witness_staff_id: e.target.value }))}
                                className="w-full min-h-[44px] px-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                              >
                                <option value="">Select Witness Employee</option>
                                {staffList.map((emp) => (
                                  <option key={emp.id} value={emp.id}>
                                    {emp.display_name || emp.name || emp.id}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <input
                                type="text"
                                value={sealForm.witness_staff_id}
                                onChange={(e) => setSealForm((prev) => ({ ...prev, witness_staff_id: e.target.value }))}
                                placeholder="Witness Staff UUID"
                                className="w-full min-h-[44px] px-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                              />
                            )}
                          </div>
                        </div>

                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                          {[
                            { key: 'denom_1', label: '$1 Chips' },
                            { key: 'denom_5', label: '$5 Chips' },
                            { key: 'denom_25', label: '$25 Chips' },
                            { key: 'denom_100', label: '$100 Chips' },
                          ].map((d) => (
                            <div key={d.key}>
                              <label className="text-[11px] text-[#BDD0E2] block mb-1">{d.label}</label>
                              <input
                                type="number"
                                min="0"
                                value={sealForm[d.key]}
                                onChange={(e) => setSealForm((prev) => ({ ...prev, [d.key]: e.target.value }))}
                                className="w-full min-h-[44px] px-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-center text-[#F2F7FF]"
                              />
                            </div>
                          ))}
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            type="text"
                            value={sealForm.property_description}
                            onChange={(e) => setSealForm((prev) => ({ ...prev, property_description: e.target.value }))}
                            placeholder="Optional Left Property Notes (Card Protector, Jacket, Phone)"
                            className="flex-1 min-w-[180px] min-h-[44px] px-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                          />
                          <SatinButton
                            type="button"
                            variant="primary"
                            size="sm"
                            disabled={busy}
                            data-testid={`confirm-seal-pickup-btn-${tm.id}`}
                            onClick={() => handleSealBagAndPickup(tm)}
                            className="min-h-[44px] px-3.5 text-xs font-bold"
                          >
                            Seal Bag &amp; Pick Up Chips
                          </SatinButton>
                        </div>
                      </div>
                    )}
                  </SatinPanel>
                );
              })}
            </div>
          )}

          {activeTab === 'rathole' && (
            <div className="space-y-2.5">
              <SatinPanel depth="inset" className="p-3">
                <form onSubmit={handleRecordRatholeDeparture} className="grid grid-cols-1 sm:grid-cols-5 gap-2">
                  <input
                    type="text"
                    value={depName}
                    onChange={(e) => setDepName(e.target.value)}
                    placeholder="Departing Player"
                    className="min-h-[44px] px-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                  />
                  <input
                    type="text"
                    value={depGame}
                    onChange={(e) => setDepGame(e.target.value)}
                    placeholder="Game (NLH)"
                    className="min-h-[44px] px-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                  />
                  <input
                    type="text"
                    value={depStakes}
                    onChange={(e) => setDepStakes(e.target.value)}
                    placeholder="Stakes (1/3)"
                    className="min-h-[44px] px-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                  />
                  <input
                    type="number"
                    min="1"
                    value={depStackDollars}
                    onChange={(e) => setDepStackDollars(e.target.value)}
                    placeholder="Exit Stack ($)"
                    className="min-h-[44px] px-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                  />
                  <SatinButton
                    type="submit"
                    variant="primary"
                    size="sm"
                    disabled={busy}
                    className="min-h-[44px] text-xs font-bold justify-center"
                  >
                    Lock 2h Stack Floor
                  </SatinButton>
                </form>
              </SatinPanel>

              {ratholeLocks
                .filter((lk) => !lk.consumed_at)
                .map((lk) => (
                  <SatinPanel key={lk.id} depth="inset" className="p-2.5 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="text-xs font-bold text-[#F2F7FF]">
                        {lk.player_name} · {String(lk.game_type).toUpperCase()} {lk.stakes} · Min Re-Entry $
                        {(asNumber(lk.departing_stack_cents, 0) / 100).toFixed(2)}
                      </div>
                      <div className="text-[11px] text-[#9FB3C8]">
                        Expires {new Date(lk.expires_at).toLocaleTimeString()}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        value={overrideReasonMap[lk.id] || ''}
                        onChange={(e) => setOverrideReasonMap((prev) => ({ ...prev, [lk.id]: e.target.value }))}
                        placeholder="Override Reason"
                        className="min-h-[44px] px-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                      />
                      <SatinButton
                        variant="secondary"
                        size="sm"
                        disabled={busy}
                        onClick={() => handleRatholeOverride(lk.id)}
                        className="min-h-[44px] px-3 text-xs font-bold"
                      >
                        Floor Override
                      </SatinButton>
                    </div>
                  </SatinPanel>
                ))}
            </div>
          )}

          {activeTab === 'bomb_pot' && (
            <SatinPanel depth="inset" className="p-3 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-bold text-[#F2F7FF]">
                  Dealer-Push Bomb-Pot Cadence ({String(bombConfig.cadence_mode || 'disabled').toUpperCase()})
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="number"
                    min="1"
                    max="50000"
                    value={splashAmountDollars}
                    aria-label="Splash-Pot Amount Dollars"
                    onChange={(e) => setSplashAmountDollars(e.target.value)}
                    placeholder="Splash ($)"
                    className="w-24 min-h-[44px] px-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-center text-[#F2F7FF]"
                  />
                  <SatinButton
                    variant="primary"
                    size="sm"
                    disabled={busy}
                    onClick={handleTriggerSplashPot}
                    className="min-h-[44px] px-3.5 text-xs font-bold"
                  >
                    Draw Provably Fair Splash-Pot Seat
                  </SatinButton>
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                {['disabled', 'every_push', 'every_nth_push', 'top_of_hour'].map((mode) => (
                  <SatinChip
                    key={mode}
                    selected={bombConfig.cadence_mode === mode}
                    onClick={() => handleSaveBombConfig(mode)}
                    className="min-h-[44px] px-3 text-xs font-semibold"
                  >
                    {mode.replace(/_/g, ' ').toUpperCase()}
                  </SatinChip>
                ))}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1">
                <div>
                  <label htmlFor="bomb-nth-push" className="text-[11px] text-[#BDD0E2] block mb-1">Every Nth Push</label>
                  <input
                    id="bomb-nth-push"
                    type="number"
                    min="1"
                    max="24"
                    value={bombConfig.nth_push ?? 2}
                    onChange={(e) => setBombConfig((prev) => ({ ...prev, nth_push: Number(e.target.value) || 1 }))}
                    className="w-full min-h-[44px] px-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-center text-[#F2F7FF]"
                  />
                </div>
                <div>
                  <label htmlFor="bomb-ante-dollars" className="text-[11px] text-[#BDD0E2] block mb-1">Ante ($)</label>
                  <input
                    id="bomb-ante-dollars"
                    type="number"
                    min="1"
                    max="1000"
                    value={bombConfig.ante_dollars ?? 5}
                    onChange={(e) => setBombConfig((prev) => ({ ...prev, ante_dollars: Number(e.target.value) || 1 }))}
                    className="w-full min-h-[44px] px-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-center text-[#F2F7FF]"
                  />
                </div>
                <div>
                  <span className="text-[11px] text-[#BDD0E2] block mb-1">Board Count</span>
                  <div className="flex gap-1.5">
                    {[1, 2].map((bc) => (
                      <SatinChip
                        key={bc}
                        selected={Number(bombConfig.board_count) === bc}
                        onClick={() => setBombConfig((prev) => ({ ...prev, board_count: bc }))}
                        className="flex-1 min-h-[44px] justify-center text-xs font-bold"
                      >
                        {bc === 2 ? '2 Boards' : '1 Board'}
                      </SatinChip>
                    ))}
                  </div>
                </div>
                <div>
                  <label htmlFor="bomb-game-variant" className="text-[11px] text-[#BDD0E2] block mb-1">Bomb-Pot Variant</label>
                  <select
                    id="bomb-game-variant"
                    value={bombConfig.game_variant || 'double_board_plo'}
                    onChange={(e) => setBombConfig((prev) => ({ ...prev, game_variant: e.target.value }))}
                    className="w-full min-h-[44px] px-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                  >
                    {BOMB_VARIANT_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="flex justify-end">
                <SatinButton
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={busy}
                  onClick={() => handleSaveBombConfig()}
                  className="min-h-[44px] px-3.5 text-xs font-bold"
                >
                  Save Bomb-Pot Parameters
                </SatinButton>
              </div>

              {splashResult && (
                <div className="text-xs text-[#BDD0E2] font-mono break-all">
                  {splashResult.selected
                    ? `Winner: Table ${splashResult.selected.table_number} Seat ${splashResult.selected.seat_number} · HMAC ${String(splashResult.hmac_digest).slice(0, 24)}...`
                    : `No Active Cash Seats · HMAC ${String(splashResult.hmac_digest || '').slice(0, 24)}...`}
                </div>
              )}
            </SatinPanel>
          )}
        </div>
      )}
    </SatinPanel>
  );
}
