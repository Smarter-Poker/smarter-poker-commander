/**
 * TabletLivePitAlertsBanner (Phase 4 - P4-09 & P4-10)
 *
 * Dynamically mounted (`next/dynamic(..., { ssr: false })`) on both
 * `/commander/tablet/[tableNumber]` and `/commander/dealer/[tableNumber]`.
 *
 * Displays:
 *  - Live Dealer-Push Bomb-Pot trigger alerts
 *  - Provably Fair HMAC-SHA256 Splash-Pot winner alerts
 *  - Server-backed 30m / 12m Third-Man-Walking absent-seat timers with 1-tap
 *    `Start Absent Timer` and `Player Returned` actions via `/api/commander/floor/absent-timers`
 *
 * Rule 0: Zero em-dashes or en-dashes anywhere.
 */
import { useState, useEffect } from 'react';
import { Timer, Zap, Sparkles, AlertTriangle, CheckCircle2, X } from 'lucide-react';
import { SatinPanel, SatinButton, SatinChip } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { asArray, asNumber, readJson } from '../../../lib/commander/apiShape';

function formatCountdownClock(dueAt, nowMs) {
  const dueMs = Date.parse(String(dueAt || ''));
  if (!Number.isFinite(dueMs) || !Number.isFinite(nowMs)) return '--:--';
  const deltaSec = Math.ceil((dueMs - nowMs) / 1000);
  if (deltaSec <= 0) {
    const overSec = Math.abs(deltaSec);
    const mins = Math.floor(overSec / 60);
    const secs = overSec % 60;
    return `+${mins}:${String(secs).padStart(2, '0')} Overdue`;
  }
  const mins = Math.floor(deltaSec / 60);
  const secs = deltaSec % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export default function TabletLivePitAlertsBanner({
  venueId,
  tableNumber,
  players = [],
  absentTimers = [],
  livePitAlerts = null,
  canManage = false,
  onRefresh,
  onNotify,
}) {
  const [nowMs, setNowMs] = useState(null);
  const [busyKey, setBusyKey] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [dismissedBombKey, setDismissedBombKey] = useState('');
  const [dismissedSplashKey, setDismissedSplashKey] = useState('');

  useEffect(() => {
    setNowMs(Date.now());
    const t = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const timers = asArray(absentTimers);
  const activeAwaySeatSet = new Set(timers.map((tm) => Number(tm?.seat_number)).filter((n) => n > 0));
  const eligibleSeats = asArray(players).filter(
    (p) => p && Number(p.seat_number) > 0 && !activeAwaySeatSet.has(Number(p.seat_number)),
  );

  const bombTrigger = livePitAlerts?.last_bomb_pot_trigger?.triggered
    ? livePitAlerts.last_bomb_pot_trigger
    : null;
  const bombKey = bombTrigger
    ? String(bombTrigger.triggered_at || bombTrigger.push_index || 'bomb')
    : '';
  const showBombBanner = Boolean(bombTrigger && dismissedBombKey !== bombKey);

  const splashDraw = livePitAlerts?.last_splash_pot_draw?.selected
    ? livePitAlerts.last_splash_pot_draw
    : null;
  const splashKey = splashDraw
    ? String(splashDraw.round_key || splashDraw.triggered_at || splashDraw.hmac_digest || 'splash')
    : '';
  const showSplashBanner = Boolean(splashDraw && dismissedSplashKey !== splashKey);

  const notify = (msg) => {
    if (typeof onNotify === 'function') onNotify(msg);
  };

  const handleStartAbsentTimer = async (player) => {
    if (!venueId || !tableNumber || !player || busyKey) return;
    const seatNum = Number(player.seat_number);
    setBusyKey(`away-${seatNum}`);
    try {
      const res = await commanderFetch('/api/commander/floor/absent-timers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: Number(venueId),
          action: 'mark_away',
          table_number: Number(tableNumber),
          seat_number: seatNum,
          player_name: player.player_name || `Seat ${seatNum}`,
          member_id: player.member_id || null,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        notify(json?.error?.message || json?.error || 'Could Not Start Absent Timer');
        return;
      }
      setPickerOpen(false);
      notify(`Absent Timer Started For Seat ${seatNum}`);
      if (typeof onRefresh === 'function') onRefresh();
    } catch {
      notify('Network Error Starting Absent Timer');
    } finally {
      setBusyKey('');
    }
  };

  const handleMarkReturned = async (timer) => {
    if (!venueId || !timer?.id || busyKey) return;
    setBusyKey(`ret-${timer.id}`);
    try {
      const res = await commanderFetch('/api/commander/floor/absent-timers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: Number(venueId),
          action: 'mark_returned',
          timer_id: timer.id,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        notify(json?.error?.message || json?.error || 'Could Not Clear Absent Timer');
        return;
      }
      notify(`Seat ${timer.seat_number} Marked Returned`);
      if (typeof onRefresh === 'function') onRefresh();
    } catch {
      notify('Network Error Updating Absent Timer');
    } finally {
      setBusyKey('');
    }
  };

  if (!showBombBanner && !showSplashBanner && timers.length === 0 && !canManage) {
    return null;
  }

  return (
    <div data-testid="tablet-live-pit-alerts-banner" className="px-3 py-1.5 space-y-1.5 bg-[#040D18] border-b border-[#1E3A5F]">
      {showBombBanner && (
        <SatinPanel
          depth="raised"
          data-testid="tablet-bomb-pot-alert"
          className="px-3 py-2 rounded-xl border border-[#1054AE] flex flex-wrap items-center justify-between gap-2"
        >
          <div className="flex items-center gap-2 text-xs font-extrabold text-[#F2F7FF]">
            <Zap className="w-4 h-4 text-[#F2F7FF] shrink-0" />
            <span>
              {bombTrigger.announcement ||
                `Bomb Pot Active: $${asNumber(bombTrigger.ante_dollars, 5)} Ante · ${
                  bombTrigger.is_double_board ? 'Double Board' : 'Single Board'
                } ${String(bombTrigger.game_variant || 'PLO').replace(/_/g, ' ').toUpperCase()}`}
            </span>
          </div>
          <SatinButton
            type="button"
            variant="ghost"
            size="sm"
            aria-label="Dismiss Bomb-Pot Alert"
            onClick={() => setDismissedBombKey(bombKey)}
            className="min-h-[44px] px-2.5 text-xs font-semibold flex items-center gap-1"
          >
            <X className="w-3.5 h-3.5" />
            Dismiss
          </SatinButton>
        </SatinPanel>
      )}

      {showSplashBanner && (
        <SatinPanel
          depth="raised"
          data-testid="tablet-splash-pot-alert"
          className="px-3 py-2 rounded-xl border border-[#1054AE] flex flex-wrap items-center justify-between gap-2"
        >
          <div className="flex items-center gap-2 text-xs font-extrabold text-[#F2F7FF]">
            <Sparkles className="w-4 h-4 text-[#F2F7FF] shrink-0" />
            <span>
              {splashDraw.is_winner_table
                ? `Splash-Pot Winner On This Table! Seat ${splashDraw.selected.seat_number}${
                    splashDraw.selected.player_name ? ` (${splashDraw.selected.player_name})` : ''
                  } · $${asNumber(splashDraw.splash_amount_dollars, 100)}`
                : `Room Splash-Pot Draw: Table ${splashDraw.selected.table_number} Seat ${
                    splashDraw.selected.seat_number
                  } · $${asNumber(splashDraw.splash_amount_dollars, 100)}`}
            </span>
          </div>
          <SatinButton
            type="button"
            variant="ghost"
            size="sm"
            aria-label="Dismiss Splash-Pot Alert"
            onClick={() => setDismissedSplashKey(splashKey)}
            className="min-h-[44px] px-2.5 text-xs font-semibold flex items-center gap-1"
          >
            <X className="w-3.5 h-3.5" />
            Dismiss
          </SatinButton>
        </SatinPanel>
      )}

      {(timers.length > 0 || (canManage && eligibleSeats.length > 0)) && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {timers.map((tm) => {
              const dueMs = Date.parse(String(tm.due_at || ''));
              const overdue = Boolean(tm.is_overdue || (Number.isFinite(dueMs) && dueMs <= nowMs));
              return (
                <SatinPanel
                  key={tm.id}
                  depth="inset"
                  data-testid={`tablet-absent-timer-seat-${tm.seat_number}`}
                  className={`px-2.5 py-1.5 rounded-xl border flex items-center gap-2 ${
                    overdue ? 'border-[#EF4444]' : 'border-[#1E3A5F]'
                  }`}
                >
                  {overdue ? (
                    <AlertTriangle className="w-3.5 h-3.5 text-[#EF4444] shrink-0" />
                  ) : (
                    <Timer className="w-3.5 h-3.5 text-[#BDD0E2] shrink-0" />
                  )}
                  <div className="text-xs">
                    <span className="font-bold text-[#F2F7FF]">
                      S{tm.seat_number} {tm.player_name}
                    </span>
                    <span className="ml-1.5 text-[#BDD0E2]">
                      ({tm.is_third_man_walking ? 'TMW 12m' : `${tm.allowed_minutes}m`} · {formatCountdownClock(tm.due_at, nowMs)})
                    </span>
                  </div>
                  {canManage && (
                    <SatinButton
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={Boolean(busyKey)}
                      onClick={() => handleMarkReturned(tm)}
                      className="min-h-[44px] px-2.5 text-xs font-bold flex items-center gap-1"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Player Returned
                    </SatinButton>
                  )}
                </SatinPanel>
              );
            })}
          </div>

          {canManage && eligibleSeats.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <SatinButton
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setPickerOpen((prev) => !prev)}
                data-testid="tablet-start-absent-timer-btn"
                className="min-h-[44px] px-3 text-xs font-bold flex items-center gap-1.5"
              >
                <Timer className="w-3.5 h-3.5" />
                {pickerOpen ? 'Close Seat Picker' : 'Start Absent Timer'}
              </SatinButton>
              {pickerOpen &&
                eligibleSeats.map((p) => (
                  <SatinChip
                    key={p.seat_number}
                    selected={false}
                    disabled={Boolean(busyKey)}
                    onClick={() => handleStartAbsentTimer(p)}
                    className="min-h-[44px] px-2.5 text-xs font-bold"
                  >
                    S{p.seat_number} {p.player_name}
                  </SatinChip>
                ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
