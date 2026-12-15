/**
 * Club Commander Free Roll Podium Express Check-In Scanner
 *
 * Compact podium bar mounted inside an expanded freeroll card:
 *  - USB-HID / Bluetooth keyboard-wedge RFID, NFC, QR & barcode scanning via useCardWedgeScanner
 *  - Live roster + offline roster cache matching by player name, member ID, or scan code
 *  - Displays matched player Tier, Starting Stack, Seat Draw (T#-S#), and optional Early Bird /
 *    Dealer Add-On toggles
 *  - 1-tap Express Check-In & Print Ticket (Star TSP100III / ESC-POS silent thermal print)
 *  - Offline outage resilience via enqueueOfflineCheckIn / replayOfflineCheckInQueue
 */
import { useState, useMemo, useEffect, useCallback } from 'react';
import {
  ScanLine,
  Printer,
  CheckCircle2,
  WifiOff,
  RefreshCw,
  Loader2,
  Award,
  Coins,
  Search,
  X,
} from 'lucide-react';
import { useCardWedgeScanner } from '../../lib/commander/useCardWedgeScanner';
import { commanderFetch } from '../../lib/commander/commanderFetch';
import { apiData, apiFailed, asArray, readJson } from '../../lib/commander/apiShape';
import { broadcastChange } from '../../lib/commander/useCommanderSync';
import { normalizeFreerollSettings } from '../../lib/commander/freerollTemplates';
import { playerStackSummary, rosterStatus } from '../../lib/commander/freerollRoster';
import { printFreerollSeatVoucherThermal } from '../../lib/commander/freerollExports';
import {
  loadOfflineFreerollRoster,
  getOfflineCheckInQueue,
  enqueueOfflineCheckIn,
  replayOfflineCheckInQueue,
} from '../../lib/commander/freerollOfflineCache';
import { SatinButton } from './shared/Satin';

function extractError(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) {
    return json.error.message.trim();
  }
  return fallback;
}

function matchRowsByQuery(list, rawQuery) {
  const q = String(rawQuery || '').trim().toLowerCase();
  if (!q) return [];
  const exact = [];
  const partial = [];
  for (const row of list) {
    const id = String(row.id || '').toLowerCase();
    const pid = String(row.player_id || '').toLowerCase();
    const name = String(row.player_name || '').toLowerCase();
    const custom = String(row.custom_value || '').toLowerCase();
    const memberNum = String(row.member_number || row.qr_code || row.card_number || '').toLowerCase();

    if ((pid && pid === q) || (id && id === q) || (memberNum && memberNum === q) || (name && name === q)) {
      exact.push(row);
    } else if (
      (name && name.includes(q)) ||
      (pid && pid.includes(q)) ||
      (memberNum && memberNum.includes(q)) ||
      (custom && custom.includes(q))
    ) {
      partial.push(row);
    }
  }
  return [...exact, ...partial].slice(0, 8);
}

export default function FreerollPodiumScanner({
  freeroll,
  rows = [],
  venueName = 'Poker Room',
  onRefresh,
  onToast,
}) {
  const settings = useMemo(() => normalizeFreerollSettings(freeroll?.settings), [freeroll?.settings]);
  const frozen = ['cancelled', 'completed'].includes(freeroll?.status);

  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState(null);
  const [includeEarlyBird, setIncludeEarlyBird] = useState(Boolean(settings.bonus_chips?.early_bird_enabled));
  const [includeDealerAddon, setIncludeDealerAddon] = useState(false);
  const [busy, setBusy] = useState(false);
  const [replaying, setReplaying] = useState(false);
  const [scanStatus, setScanStatus] = useState('');
  const [pendingQueue, setPendingQueue] = useState([]);
  const [cachedFallbackRows, setCachedFallbackRows] = useState([]);

  const notify = useCallback(
    (type, msg) => {
      if (onToast) onToast(type, msg);
    },
    [onToast]
  );

  const refreshQueueState = useCallback(() => {
    if (!freeroll?.id) {
      setPendingQueue([]);
      return;
    }
    setPendingQueue(getOfflineCheckInQueue(freeroll.id));
  }, [freeroll?.id]);

  useEffect(() => {
    refreshQueueState();
    if (freeroll?.id) {
      const cached = loadOfflineFreerollRoster(freeroll.id);
      setCachedFallbackRows(Array.isArray(cached?.rows) ? cached.rows : []);
    } else {
      setCachedFallbackRows([]);
    }
  }, [freeroll?.id, rows.length, refreshQueueState]);

  const effectiveRows = useMemo(
    () => (Array.isArray(rows) && rows.length > 0 ? rows : cachedFallbackRows),
    [rows, cachedFallbackRows]
  );

  const matches = useMemo(() => matchRowsByQuery(effectiveRows, query), [effectiveRows, query]);

  const matchedRow = useMemo(() => {
    if (selectedId) {
      const found = effectiveRows.find((r) => String(r.id) === String(selectedId));
      if (found) return found;
    }
    if (matches.length === 1) return matches[0];
    return null;
  }, [effectiveRows, matches, selectedId]);

  useEffect(() => {
    if (!matchedRow) return;
    setIncludeEarlyBird(Boolean(settings.bonus_chips?.early_bird_enabled) && !matchedRow.early_bird_awarded);
    setIncludeDealerAddon(false);
  }, [matchedRow?.id, matchedRow?.early_bird_awarded, settings.bonus_chips?.early_bird_enabled]);

  const handleCardScan = useCallback(
    async (scan) => {
      const scannedVal = String(scan?.value || '').trim();
      if (!scannedVal) return;
      setQuery(scannedVal);
      setSelectedId(null);

      const direct = matchRowsByQuery(effectiveRows, scannedVal);
      if (direct.length > 0) {
        setSelectedId(direct[0].id);
        setScanStatus(`Matched ${direct[0].player_name || 'Qualifier'} From Card Scan`);
        return;
      }

      // Resolve club member card code via API when online so player_id / name maps to the freeroll roster
      try {
        const res = await commanderFetch(`/api/commander/members/search?q=${encodeURIComponent(scannedVal)}&limit=5`);
        const json = await readJson(res);
        if (!apiFailed(res, json)) {
          const d = apiData(json);
          const members = asArray(d.members).length > 0 ? asArray(d.members) : Array.isArray(json?.data) ? json.data : [];
          for (const m of members) {
            const fullName = [m.first_name, m.last_name].filter(Boolean).join(' ').trim();
            const found = effectiveRows.find(
              (r) =>
                (m.user_id && r.player_id && String(r.player_id) === String(m.user_id)) ||
                (m.id && r.player_id && String(r.player_id) === String(m.id)) ||
                (fullName && String(r.player_name || '').trim().toLowerCase() === fullName.toLowerCase())
            );
            if (found) {
              setSelectedId(found.id);
              setQuery(found.player_name || scannedVal);
              setScanStatus(`Matched ${found.player_name || 'Qualifier'} Via Member Card`);
              return;
            }
          }
        }
      } catch {
        /* Offline or lookup unavailable: retain raw scan query */
      }
      setScanStatus(`No Qualifier Matched Scan "${scannedVal}"`);
    },
    [effectiveRows]
  );

  useCardWedgeScanner({
    enabled: !frozen && Boolean(freeroll?.id),
    onScan: handleCardScan,
  });

  const handleExpressCheckIn = async () => {
    if (!matchedRow || !freeroll?.id || busy || frozen) return;
    setBusy(true);
    setScanStatus('');

    const stack = playerStackSummary(freeroll, matchedRow);
    const shouldAwardEarlyBird = Boolean(includeEarlyBird && !matchedRow.early_bird_awarded);
    const shouldCollectAddon = Boolean(includeDealerAddon && !matchedRow.dealer_addon_paid);
    const extraEarlyBirdChips = shouldAwardEarlyBird
      ? Math.max(0, Number(settings.bonus_chips?.early_bird_chips) || 0)
      : 0;
    const extraAddonChips = shouldCollectAddon
      ? Math.max(0, Number(settings.bonus_chips?.dealer_addon_chips) || 0)
      : 0;

    const ticketPayload = {
      freeroll,
      playerName: matchedRow.player_name || 'Verified Member',
      tierLabel: stack.tierLabel,
      startingChips: stack.startingChips,
      bonusChips: stack.bonusChips + extraEarlyBirdChips + extraAddonChips,
      seatDrawTable: matchedRow.seat_draw_table || null,
      seatDrawSeat: matchedRow.seat_draw_seat || null,
      venueName,
    };

    const queueOfflineFallback = async (reasonLabel) => {
      enqueueOfflineCheckIn({
        freerollId: freeroll.id,
        qualificationId: matchedRow.id,
        playerName: matchedRow.player_name || 'Player',
        includeEarlyBird: shouldAwardEarlyBird,
        includeDealerAddon: shouldCollectAddon,
      });
      refreshQueueState();
      await printFreerollSeatVoucherThermal(ticketPayload);
      setScanStatus(`Queued Offline (${reasonLabel}) & Ticket Sent For ${matchedRow.player_name || 'Player'}`);
      notify('info', `Queued Offline Check-In For ${matchedRow.player_name || 'Player'} And Printed Ticket`);
      setQuery('');
      setSelectedId(null);
    };

    try {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        await queueOfflineFallback('Offline Mode');
        return;
      }

      const checkInRes = await commanderFetch(`/api/commander/freerolls/${freeroll.id}/qualifications`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'kiosk_check_in',
          qualification_id: matchedRow.id,
        }),
      });
      if (checkInRes.status >= 500) {
        await queueOfflineFallback('Server Unreachable');
        return;
      }
      const checkInJson = await readJson(checkInRes);
      if (apiFailed(checkInRes, checkInJson)) {
        notify('error', extractError(checkInJson, 'Could Not Complete Express Check-In'));
        return;
      }

      if (shouldAwardEarlyBird) {
        await commanderFetch(`/api/commander/freerolls/${freeroll.id}/qualifications`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'award_early_bird',
            qualification_id: matchedRow.id,
          }),
        }).catch(() => null);
      }

      if (shouldCollectAddon) {
        await commanderFetch(`/api/commander/freerolls/${freeroll.id}/qualifications`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'record_dealer_addon',
            qualification_id: matchedRow.id,
          }),
        }).catch(() => null);
      }

      await printFreerollSeatVoucherThermal(ticketPayload);
      broadcastChange('freeroll-attendance');
      setScanStatus(`Checked In & Printed Ticket For ${matchedRow.player_name || 'Player'}`);
      notify('success', `Checked In ${matchedRow.player_name || 'Player'} And Sent Seat Ticket`);
      setQuery('');
      setSelectedId(null);
      if (onRefresh) await onRefresh(freeroll.id);
    } catch {
      await queueOfflineFallback('Network Interrupted');
    } finally {
      setBusy(false);
    }
  };

  const handleReplayOfflineQueue = async () => {
    if (!freeroll?.id || replaying) return;
    setReplaying(true);
    try {
      const result = await replayOfflineCheckInQueue(freeroll.id, commanderFetch);
      refreshQueueState();
      if (result.replayed > 0) {
        broadcastChange('freeroll-attendance');
        if (onRefresh) await onRefresh(freeroll.id);
      }
      if (result.failed > 0) {
        notify('error', `Replayed ${result.replayed} Offline Check-Ins; ${result.failed} Still Pending`);
      } else if (result.replayed > 0) {
        notify('success', `Replayed ${result.replayed} Queued Offline Check-Ins`);
      } else {
        notify('info', 'No Queued Offline Check-Ins Pending');
      }
    } catch {
      notify('error', 'Could Not Replay Offline Queue Yet');
    } finally {
      setReplaying(false);
    }
  };

  const matchedStack = matchedRow ? playerStackSummary(freeroll, matchedRow) : null;
  const matchedStatus = matchedRow ? rosterStatus(matchedRow) : null;
  const earlyBirdBonusChips = Math.max(0, Number(settings.bonus_chips?.early_bird_chips) || 0);
  const dealerAddonFee = Math.max(0, Number(settings.bonus_chips?.dealer_addon_fee) || 0);
  const dealerAddonChips = Math.max(0, Number(settings.bonus_chips?.dealer_addon_chips) || 0);

  return (
    <div
      className="p-3.5 rounded-xl bg-[#0D192E] border border-[#1054AE]/50 space-y-2.5"
      data-testid="freeroll-podium-scanner"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ScanLine className="w-4 h-4 text-[#F2F7FF]" />
          <h3 className="text-xs font-bold uppercase tracking-wider text-white">
            Podium Express Check-In
          </h3>
          <span className="text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded bg-[#132240] border border-[#1E3A5F] text-[#BDD0E2]">
            {frozen ? 'Event Closed' : 'Wedge Scanner Ready'}
          </span>
        </div>

        {pendingQueue.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              data-testid="offline-queue-badge"
              className="text-[11px] font-bold px-2 py-0.5 rounded border bg-[#EF4444]/10 border-[#EF4444]/40 text-[#EF4444] inline-flex items-center gap-1"
            >
              <WifiOff className="w-3 h-3" />
              Queued Offline ({pendingQueue.length} Pending)
            </span>
            <SatinButton
              variant="secondary"
              size="sm"
              disabled={replaying}
              onClick={handleReplayOfflineQueue}
              className="px-2.5 py-1 rounded-lg text-[11px] font-semibold flex items-center gap-1"
            >
              {replaying ? (
                <Loader2 className="w-3 h-3 animate-spin" />
              ) : (
                <RefreshCw className="w-3 h-3" />
              )}
              Replay Offline Queue
            </SatinButton>
          </div>
        )}
      </div>

      {/* Scan / Manual Lookup Input */}
      <div className="relative">
        <Search className="w-4 h-4 text-[#8FA6BE] absolute left-3 top-1/2 -translate-y-1/2" />
        <input
          type="text"
          aria-label="Scan Member Card Or Search Qualifier"
          value={query}
          disabled={frozen}
          onChange={(e) => {
            setQuery(e.target.value);
            setSelectedId(null);
            setScanStatus('');
          }}
          placeholder="Scan Member QR / Barcode Or Type Player Name For Express Check-In..."
          className="w-full pl-9 pr-8 py-2 bg-[#132240] border border-[#1E3A5F] rounded-lg text-white text-sm placeholder-[#8FA6BE] focus:border-[#2D53D3] focus:outline-none disabled:opacity-60"
        />
        {query && (
          <SatinButton
            variant="ghost"
            size="sm"
            onClick={() => {
              setQuery('');
              setSelectedId(null);
              setScanStatus('');
            }}
            aria-label="Clear Scanner Input"
            className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1 rounded"
          >
            <X className="w-3.5 h-3.5" />
          </SatinButton>
        )}
      </div>

      {scanStatus && (
        <p role="status" className="text-xs text-[#BDD0E2]">
          {scanStatus}
        </p>
      )}

      {/* Multiple Match Picker */}
      {!matchedRow && matches.length > 1 && (
        <div className="flex flex-wrap gap-1.5" role="listbox" aria-label="Matching Qualifiers">
          {matches.map((m) => {
            const st = playerStackSummary(freeroll, m);
            return (
              <SatinButton
                key={m.id}
                variant="secondary"
                size="sm"
                onClick={() => {
                  setSelectedId(m.id);
                  setQuery(m.player_name || '');
                }}
                className="px-2.5 py-1 rounded-lg text-xs font-semibold flex items-center gap-1.5"
              >
                <span>{m.player_name || 'Unnamed Player'}</span>
                <span className="text-[#A9BDD1]">
                  {st.totalChips.toLocaleString()} Chips
                </span>
              </SatinButton>
            );
          })}
        </div>
      )}

      {query.trim().length > 0 && matches.length === 0 && !matchedRow && (
        <p className="text-xs text-[#9FB3C8]">
          No Matching Qualifier Found On Live Or Offline Roster.
        </p>
      )}

      {/* Matched Qualifier Card + 1-Tap Check-In & Print */}
      {matchedRow && matchedStack && (
        <div className="p-3 rounded-xl bg-[#132240] border border-[#1054AE]/50 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="space-y-0.5 min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" />
                <strong className="text-sm text-white truncate">
                  {matchedRow.player_name || 'Unnamed Player'}
                </strong>
                <span className="text-[11px] font-semibold uppercase px-2 py-0.5 rounded bg-[#0D192E] border border-[#1E3A5F] text-[#F2F7FF]">
                  {matchedStatus}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-3 text-xs text-[#BDD0E2]">
                <span>
                  Tier: <strong className="text-white">{matchedStack.tierLabel}</strong>
                </span>
                <span>
                  Starting Stack:{' '}
                  <strong className="text-white">{matchedStack.totalChips.toLocaleString()}</strong>
                </span>
                <span>
                  Seat Draw:{' '}
                  <strong className="text-white">
                    {matchedRow.seat_draw_table && matchedRow.seat_draw_seat
                      ? `T${matchedRow.seat_draw_table}-S${matchedRow.seat_draw_seat}`
                      : 'Unassigned'}
                  </strong>
                </span>
              </div>
            </div>

            <SatinButton
              variant="primary"
              size="sm"
              disabled={busy || frozen}
              onClick={handleExpressCheckIn}
              className="px-3.5 py-2 rounded-lg text-xs font-bold flex items-center gap-1.5"
            >
              {busy ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Printer className="w-3.5 h-3.5" />
              )}
              {busy ? 'Checking In...' : 'Express Check-In & Print Ticket'}
            </SatinButton>
          </div>

          <div className="flex flex-wrap items-center gap-4 pt-2 border-t border-[#1E3A5F] text-xs text-[#F2F7FF]">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                disabled={frozen || Boolean(matchedRow.early_bird_awarded)}
                checked={Boolean(matchedRow.early_bird_awarded) || includeEarlyBird}
                onChange={(e) => setIncludeEarlyBird(e.target.checked)}
              />
              <Award className="w-3.5 h-3.5 text-[#BDD0E2]" />
              <span>
                Award Early Bird
                {matchedRow.early_bird_awarded
                  ? ' (Already Awarded)'
                  : earlyBirdBonusChips > 0
                    ? ` (+${earlyBirdBonusChips.toLocaleString()} Chips)`
                    : ''}
              </span>
            </label>

            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                disabled={frozen || Boolean(matchedRow.dealer_addon_paid)}
                checked={Boolean(matchedRow.dealer_addon_paid) || includeDealerAddon}
                onChange={(e) => setIncludeDealerAddon(e.target.checked)}
              />
              <Coins className="w-3.5 h-3.5 text-[#BDD0E2]" />
              <span>
                Collect Dealer Add-On
                {matchedRow.dealer_addon_paid
                  ? ' (Already Paid)'
                  : dealerAddonFee > 0 || dealerAddonChips > 0
                    ? ` ($${dealerAddonFee} / +${dealerAddonChips.toLocaleString()} Chips)`
                    : ''}
              </span>
            </label>
          </div>
        </div>
      )}
    </div>
  );
}
