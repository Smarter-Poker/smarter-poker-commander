/**
 * Player Free Roll Progress, RSVP & Kiosk Self-Check-In Panel
 *
 * Reusable across:
 *  - /commander/my-promos (mode="player")
 *  - /commander/kiosk (mode="kiosk")
 *
 * Fetches GET /api/commander/freerolls/my (with ?venue_id=&player_id= in kiosk mode)
 * and dispatches POST /api/commander/freerolls/my for 1-tap RSVP confirmation/decline
 * and Kiosk / Event-Day Self Check-In with Early Bird bonus confirmation and optional
 * thermal seat voucher printing.
 *
 * Renders null cleanly when 0 active freerolls exist or on any degraded/empty API response.
 * Strictly #SMARTERDESIGN palette, Satin primitives, Title Case UI strings, zero em-dashes.
 */
import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Trophy,
  CheckCircle2,
  XCircle,
  Sparkles,
  Calendar,
  Printer,
  Clock,
  Loader2,
  Award,
  AlertCircle,
} from 'lucide-react';
import { SatinButton, SatinPanel } from '../shared/Satin';
import { apiData, asArray, readJson } from '../../../lib/commander/apiShape';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { getToken } from '../../../lib/commander/clientAuth';
import {
  FREEROLL_QUALIFICATION_TYPES,
  evaluateQualification,
  normalizeFreerollSettings,
} from '../../../lib/commander/freerollTemplates';
import { escapeHtml } from '../../../lib/commander/freerollExports';
import { formatClientDateTime } from '../../../hooks/useClientNow';

function formatMoney(val) {
  const n = Math.max(0, Number(val) || 0);
  return `$${Math.round(n).toLocaleString('en-US')}`;
}

function formatChips(val) {
  const n = Math.max(0, Number(val) || 0);
  return Math.round(n).toLocaleString('en-US');
}

function isSameLocalCalendarDay(isoDate) {
  if (!isoDate) return false;
  const target = new Date(isoDate);
  if (Number.isNaN(target.getTime())) return false;
  const now = new Date();
  return (
    target.getFullYear() === now.getFullYear() &&
    target.getMonth() === now.getMonth() &&
    target.getDate() === now.getDate()
  );
}

function extractApiError(json, fallback) {
  if (typeof json?.error === 'string' && json.error.trim()) return json.error;
  if (typeof json?.error?.message === 'string' && json.error.message.trim()) return json.error.message;
  if (typeof json?.message === 'string' && json.message.trim()) return json.message;
  return fallback;
}

function computeNextStackTier(freeroll, settings, metricValue, currentTierChips) {
  const sc = settings?.stack_config || {};
  if (sc.mode !== 'tiered' || !Array.isArray(sc.tiers) || sc.tiers.length === 0) return null;
  const metricTiers = sc.tiers
    .filter((t) => Number(t.min_value) > 0 && !Number(t.max_rank))
    .sort((a, b) => Number(a.min_value) - Number(b.min_value));
  const next = metricTiers.find(
    (t) => Number(t.min_value) > metricValue && Number(t.chips || 0) > currentTierChips
  );
  if (!next) return null;
  const qType = freeroll?.qualification_type || 'cash_hours';
  const unit = qType === 'tournament_points' ? 'Pts' : qType === 'high_hand' ? 'Hits' : 'Hrs';
  const needed = Math.max(0, Math.round((Number(next.min_value) - metricValue) * 10) / 10);
  return {
    label: next.label || `${next.min_value}+ ${unit}`,
    chips: Number(next.chips) || 0,
    needed,
    unit,
  };
}

function normalizeMyFreerollItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const fr = raw.freeroll && typeof raw.freeroll === 'object' ? raw.freeroll : raw;
  if (!fr.id && !fr.name) return null;

  const status = String(fr.status || 'qualifying').toLowerCase();
  if (status === 'cancelled' || status === 'completed') return null;

  const qual =
    (raw.qualification && typeof raw.qualification === 'object' && raw.qualification) ||
    (raw.my_qualification && typeof raw.my_qualification === 'object' && raw.my_qualification) ||
    raw;

  const settings = normalizeFreerollSettings(fr.settings);
  const evalResult = evaluateQualification(fr, qual);
  const qType = fr.qualification_type || 'cash_hours';
  const qMeta = FREEROLL_QUALIFICATION_TYPES.find((t) => t.value === qType) || {
    label: 'Cash Game Hours',
    shortLabel: 'Cash Hours',
    unit: 'hrs',
  };

  const hoursLogged = Math.max(0, Number(qual.hours_logged ?? raw.hours_logged ?? 0) || 0);
  const pointsEarned = Math.max(0, Number(qual.points_earned ?? raw.points_earned ?? 0) || 0);
  const threshold = Math.max(0, Number(fr.qualification_threshold) || 0);
  const pointsThreshold = Math.max(0, Number(settings.points_threshold) || threshold);

  const isPointsMode = qType === 'tournament_points';
  const currentValue = isPointsMode ? pointsEarned : hoursLogged;
  const targetValue = isPointsMode ? pointsThreshold : threshold;
  const unitLabel = isPointsMode ? 'Pts' : qType === 'high_hand' ? 'Hits' : 'Hrs';
  const remaining = Math.max(0, Math.round((targetValue - currentValue) * 10) / 10);

  const progressPct = Number.isFinite(Number(raw.progress_percent))
    ? Math.max(0, Math.min(100, Math.round(Number(raw.progress_percent))))
    : evalResult.progressPercent;

  const isQualified = Boolean(qual.is_qualified ?? raw.is_qualified ?? evalResult.isQualified);
  const isAlternate = Boolean(qual.is_alternate ?? raw.is_alternate);
  const rsvpStatus = String(qual.rsvp_status || raw.rsvp_status || 'pending').toLowerCase();
  const checkedInAt =
    qual.checked_in_at ||
    qual.attendance?.checked_in_at ||
    raw.checked_in_at ||
    null;
  const earlyBirdAwarded = Boolean(qual.early_bird_awarded ?? raw.early_bird_awarded);
  const startingChips = Number(qual.starting_chips ?? raw.starting_chips) > 0
    ? Number(qual.starting_chips ?? raw.starting_chips)
    : evalResult.startingChips;
  const bonusChips = Number.isFinite(Number(qual.bonus_chips ?? raw.bonus_chips))
    ? Math.max(0, Number(qual.bonus_chips ?? raw.bonus_chips))
    : evalResult.bonusChips;
  const totalChips = Number(raw.total_chips) > 0 ? Number(raw.total_chips) : startingChips + bonusChips;
  const tierLabel = qual.tier_label || raw.tier_label || evalResult.tierLabel;
  const rawNext = raw.next_tier || raw.next_stack_tier || null;
  const nextTier = rawNext
    ? {
        label: rawNext.label || 'Next Tier',
        chips: Number(rawNext.chips) || 0,
        needed: Number.isFinite(Number(rawNext.needed))
          ? Number(rawNext.needed)
          : Math.max(0, Number(rawNext.remaining) || 0),
        unit: rawNext.unit || unitLabel,
      }
    : computeNextStackTier(fr, settings, currentValue, startingChips);

  return {
    id: String(fr.id || raw.freeroll_id || fr.name),
    venueId: fr.venue_id ?? raw.venue_id ?? null,
    venueName: fr.venue_name || raw.venue_name || '',
    name: String(fr.name || 'Club Free Roll'),
    status,
    scheduledDate: fr.scheduled_date || null,
    prizePool: Math.max(0, Number(fr.prize_pool) || 0),
    prizeDescription: fr.prize_description || '',
    qualificationType: qType,
    qualificationLabel: qMeta.shortLabel || qMeta.label,
    currentValue,
    targetValue,
    unitLabel,
    remaining,
    progressPct,
    isQualified,
    isAlternate,
    rsvpStatus,
    checkedInAt,
    earlyBirdAwarded,
    earlyBirdChips: Number(raw.early_bird_chips ?? settings.bonus_chips?.early_bird_chips) || 0,
    earlyBirdEnabled: Boolean(raw.early_bird_enabled ?? settings.bonus_chips?.early_bird_enabled),
    startingChips,
    bonusChips,
    totalChips,
    tierLabel,
    nextTier,
    seatDrawTable: qual.seat_draw_table ?? raw.seat_draw_table ?? null,
    seatDrawSeat: qual.seat_draw_seat ?? raw.seat_draw_seat ?? null,
    raffleTickets: Math.max(0, Number(qual.raffle_tickets ?? raw.raffle_tickets ?? 0) || 0),
    sponsor:
      (raw.sponsor && raw.sponsor.name ? raw.sponsor : null) ||
      (settings.sponsor?.enabled && settings.sponsor?.name ? settings.sponsor : null),
    settings,
  };
}

function buildSeatVoucherHtml(item, playerName, clubName) {
  const seatText =
    item.seatDrawTable && item.seatDrawSeat
      ? `Table ${item.seatDrawTable} / Seat ${item.seatDrawSeat}`
      : 'See Podium For Seat Draw';
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Free Roll Seat Voucher</title>
  <style>
    body { font-family: 'Courier New', Courier, monospace; width: 300px; margin: 12px auto; color: #0D192E; font-size: 13px; }
    h1 { font-size: 16px; text-align: center; margin: 0 0 4px; }
    h2 { font-size: 13px; text-align: center; margin: 0 0 10px; border-bottom: 2px solid #0D192E; padding-bottom: 6px; }
    .row { display: flex; justify-content: space-between; margin: 5px 0; gap: 8px; }
    .total { border-top: 1px dashed #0D192E; margin-top: 8px; padding-top: 6px; font-weight: 700; display: flex; justify-content: space-between; font-size: 14px; }
    .footer { text-align: center; margin-top: 12px; border-top: 1px dashed #0D192E; padding-top: 8px; font-size: 11px; }
    @media print { body { margin: 0; } }
  </style>
</head>
<body>
  <h1>${escapeHtml(clubName || item.venueName || 'Club Commander Poker Room')}</h1>
  <h2>FREE ROLL SEAT VOUCHER</h2>
  <div class="row"><span>Event</span><strong>${escapeHtml(item.name)}</strong></div>
  <div class="row"><span>Player</span><strong>${escapeHtml(playerName || 'Verified Member')}</strong></div>
  <div class="row"><span>Tier</span><strong>${escapeHtml(item.tierLabel || 'Qualified')}</strong></div>
  <div class="row"><span>Seat Draw</span><strong>${escapeHtml(seatText)}</strong></div>
  <div class="row"><span>Base Stack</span><strong>${escapeHtml(formatChips(item.startingChips))}</strong></div>
  ${item.bonusChips > 0 ? `<div class="row"><span>Bonus Chips</span><strong>+${escapeHtml(formatChips(item.bonusChips))}</strong></div>` : ''}
  <div class="total"><span>TOTAL STACK</span><span>${escapeHtml(formatChips(item.totalChips))}</span></div>
  <div class="footer">Present At Podium For Chip Distribution<br />Smarter.Poker Club Commander</div>
</body>
</html>`;
}

export default function PlayerFreerollProgressPanel({
  mode = 'player',
  venueId = null,
  playerId = null,
  memberName = '',
  resolvePlayerToken = null,
  staffHeader = '',
  venueName = '',
}) {
  const [items, setItems] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [busyKey, setBusyKey] = useState('');
  const [feedbackById, setFeedbackById] = useState({});
  const [voucherOpenId, setVoucherOpenId] = useState('');

  const isKiosk = mode === 'kiosk';

  const getAuthHeaders = useCallback(async () => {
    const headers = {};
    if (isKiosk) {
      if (staffHeader) headers['x-staff-session'] = staffHeader;
      return headers;
    }
    let token = null;
    if (typeof resolvePlayerToken === 'function') {
      try {
        token = await resolvePlayerToken();
      } catch {
        token = null;
      }
    }
    if (!token) {
      token = getToken() || null;
    }
    if (token) headers.Authorization = `Bearer ${token}`;
    return headers;
  }, [isKiosk, staffHeader, resolvePlayerToken]);

  const fetchMyFreerolls = useCallback(
    async (signal) => {
      if (isKiosk && (!venueId || !playerId)) {
        setItems([]);
        setLoaded(true);
        return;
      }
      try {
        const params = new URLSearchParams();
        if (venueId && String(venueId) !== 'all') {
          params.set('venue_id', String(venueId));
        }
        if (isKiosk && playerId) {
          params.set('player_id', String(playerId));
        }
        const qs = params.toString();
        const url = `/api/commander/freerolls/my${qs ? `?${qs}` : ''}`;
        const headers = await getAuthHeaders();
        if (signal?.aborted) return;

        const res = isKiosk
          ? await commanderFetch(url, { headers, ...(signal ? { signal } : {}) })
          : await fetch(url, {
              headers,
              credentials: 'same-origin',
              ...(signal ? { signal } : {}),
            });

        if (signal?.aborted) return;
        if (!res || !res.ok) {
          setItems([]);
          setLoaded(true);
          return;
        }

        const json = await readJson(res);
        if (signal?.aborted) return;
        if (!json || json.success === false) {
          setItems([]);
          setLoaded(true);
          return;
        }

        const d = apiData(json);
        const rawList =
          asArray(d.freerolls).length > 0
            ? asArray(d.freerolls)
            : asArray(d.items).length > 0
              ? asArray(d.items)
              : asArray(d.entries).length > 0
                ? asArray(d.entries)
                : asArray(json.data);

        const normalized = rawList.map(normalizeMyFreerollItem).filter(Boolean);
        setItems(normalized);
      } catch (err) {
        if (err?.name !== 'AbortError') {
          setItems([]);
        }
      } finally {
        if (!signal?.aborted) setLoaded(true);
      }
    },
    [isKiosk, venueId, playerId, getAuthHeaders]
  );

  useEffect(() => {
    const controller = new AbortController();
    fetchMyFreerolls(controller.signal);
    return () => controller.abort();
  }, [fetchMyFreerolls]);

  const handleRsvp = async (item, rsvpStatus) => {
    const key = `rsvp:${item.id}:${rsvpStatus}`;
    if (busyKey) return;
    setBusyKey(key);
    setFeedbackById((prev) => ({ ...prev, [item.id]: null }));
    try {
      const headers = {
        'Content-Type': 'application/json',
        ...(await getAuthHeaders()),
      };
      const body = {
        action: 'rsvp',
        freeroll_id: item.id,
        rsvp_status: rsvpStatus,
        ...(venueId && String(venueId) !== 'all' ? { venue_id: venueId } : {}),
        ...(isKiosk && playerId ? { player_id: playerId } : {}),
      };
      const res = isKiosk
        ? await commanderFetch('/api/commander/freerolls/my', {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
          })
        : await fetch('/api/commander/freerolls/my', {
            method: 'POST',
            headers,
            credentials: 'same-origin',
            body: JSON.stringify(body),
          });
      const json = await readJson(res);
      if (!res?.ok || json?.success === false) {
        setFeedbackById((prev) => ({
          ...prev,
          [item.id]: {
            ok: false,
            text: extractApiError(json, 'Could Not Update Your RSVP. Please Try Again.'),
          },
        }));
        return;
      }
      setItems((prev) =>
        prev.map((row) => (row.id === item.id ? { ...row, rsvpStatus } : row))
      );
      setFeedbackById((prev) => ({
        ...prev,
        [item.id]: {
          ok: true,
          text:
            rsvpStatus === 'confirmed'
              ? 'Seat Confirmed! See You At The Tables.'
              : 'RSVP Updated To Declined. Your Seat Can Be Offered To An Alternate.',
        },
      }));
    } catch {
      setFeedbackById((prev) => ({
        ...prev,
        [item.id]: {
          ok: false,
          text: 'Connection Issue. Could Not Save Your RSVP.',
        },
      }));
    } finally {
      setBusyKey('');
    }
  };

  const handleSelfCheckIn = async (item) => {
    const key = `checkin:${item.id}`;
    if (busyKey) return;
    setBusyKey(key);
    setFeedbackById((prev) => ({ ...prev, [item.id]: null }));
    try {
      const headers = {
        'Content-Type': 'application/json',
        ...(await getAuthHeaders()),
      };
      const body = {
        action: 'kiosk_check_in',
        freeroll_id: item.id,
        ...(venueId && String(venueId) !== 'all' ? { venue_id: venueId } : {}),
        ...(isKiosk && playerId ? { player_id: playerId } : {}),
        ...(memberName ? { player_name: memberName } : {}),
      };
      const res = isKiosk
        ? await commanderFetch('/api/commander/freerolls/my', {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
          })
        : await fetch('/api/commander/freerolls/my', {
            method: 'POST',
            headers,
            credentials: 'same-origin',
            body: JSON.stringify(body),
          });
      const json = await readJson(res);
      if (!res?.ok || json?.success === false) {
        setFeedbackById((prev) => ({
          ...prev,
          [item.id]: {
            ok: false,
            text: extractApiError(json, 'Self Check-In Failed. Please See The Front Desk.'),
          },
        }));
        return;
      }
      const d = apiData(json);
      const qUpdate = d.qualification && typeof d.qualification === 'object' ? d.qualification : d;
      const awardedEarlyBird = Boolean(qUpdate.early_bird_awarded ?? d.early_bird_awarded);
      const nextBonus = Number.isFinite(Number(qUpdate.bonus_chips))
        ? Math.max(0, Number(qUpdate.bonus_chips))
        : awardedEarlyBird
          ? Math.max(item.bonusChips, item.earlyBirdChips)
          : item.bonusChips;
      const nextStarting = Number(qUpdate.starting_chips) > 0 ? Number(qUpdate.starting_chips) : item.startingChips;
      const nextTotal = nextStarting + nextBonus;

      setItems((prev) =>
        prev.map((row) =>
          row.id === item.id
            ? {
                ...row,
                checkedInAt: qUpdate.checked_in_at || new Date().toISOString(),
                rsvpStatus: 'confirmed',
                earlyBirdAwarded: awardedEarlyBird,
                startingChips: nextStarting,
                bonusChips: nextBonus,
                totalChips: nextTotal,
                seatDrawTable: qUpdate.seat_draw_table ?? row.seatDrawTable,
                seatDrawSeat: qUpdate.seat_draw_seat ?? row.seatDrawSeat,
              }
            : row
        )
      );
      setVoucherOpenId(item.id);
      setFeedbackById((prev) => ({
        ...prev,
        [item.id]: {
          ok: true,
          text: awardedEarlyBird
            ? `Checked In! Early Bird Bonus Awarded (+${formatChips(nextBonus)} Chips). Total Stack: ${formatChips(nextTotal)}.`
            : `Checked In! Total Starting Stack: ${formatChips(nextTotal)} Chips.`,
        },
      }));
    } catch {
      setFeedbackById((prev) => ({
        ...prev,
        [item.id]: {
          ok: false,
          text: 'Connection Issue. Please See The Front Desk To Check In.',
        },
      }));
    } finally {
      setBusyKey('');
    }
  };

  const handlePrintSeatVoucher = (item) => {
    if (typeof window === 'undefined') return;
    const html = buildSeatVoucherHtml(item, memberName, venueName || item.venueName);
    const win = typeof window.open === 'function' ? window.open('', '_blank', 'width=380,height=520') : null;
    if (win) {
      win.document.open();
      win.document.write(html);
      win.document.close();
      if (typeof win.focus === 'function') win.focus();
      if (typeof win.print === 'function') {
        setTimeout(() => {
          try {
            win.print();
          } catch {
            // Ignore print cancel
          }
        }, 120);
      }
      return;
    }
    if (typeof window.print === 'function') {
      window.print();
    }
  };

  const visibleItems = useMemo(() => {
    if (!venueId || String(venueId) === 'all') return items;
    return items.filter((item) => !item.venueId || String(item.venueId) === String(venueId));
  }, [items, venueId]);

  if (!loaded || visibleItems.length === 0) {
    return null;
  }

  return (
    <SatinPanel
      depth="raised"
      className="rounded-2xl p-4 sm:p-5 space-y-4 min-w-0 text-left"
      data-testid={isKiosk ? 'kiosk-freeroll-progress-panel' : 'player-freeroll-progress-panel'}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#445E77]/60">
        <div className="min-w-0">
          <h2 className="text-base font-bold text-[#F2F7FF] flex items-center gap-2">
            <Trophy className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" aria-hidden="true" />
            <span>Free Roll Qualification &amp; Check-In</span>
          </h2>
          <p className="text-xs text-[#BDD0E2] mt-0.5">
            Track Your Free Roll Hours, Starting Stack Tier, Seat RSVP, And Event-Day Check-In
          </p>
        </div>
        <span className="text-[11px] font-bold px-2.5 py-1 rounded-full bg-[#0C55C0]/20 border border-[#1054AE]/50 text-[#F2F7FF]">
          {visibleItems.length} Active {visibleItems.length === 1 ? 'Event' : 'Events'}
        </span>
      </div>

      <div className="space-y-3.5">
        {visibleItems.map((item) => {
          const feedback = feedbackById[item.id];
          const isEventDay = isSameLocalCalendarDay(item.scheduledDate) || item.status === 'running';
          const canSelfCheckIn = item.isQualified && !item.checkedInAt && (isKiosk || isEventDay);
          const showVoucher = Boolean(item.checkedInAt) && voucherOpenId === item.id;

          return (
            <SatinPanel
              key={item.id}
              depth="inset"
              className="rounded-xl p-4 space-y-3 min-w-0"
              data-testid={`freeroll-progress-card-${item.id}`}
            >
              {/* Event Header */}
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <h3 className="text-sm sm:text-base font-bold text-[#F2F7FF] [overflow-wrap:anywhere]">
                      {item.name}
                    </h3>
                    {item.checkedInAt ? (
                      <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-[#1054AE] text-[#FFFFFF]">
                        Checked In
                      </span>
                    ) : item.isQualified ? (
                      <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-[#0C55C0]/25 border border-[#1054AE]/60 text-[#F2F7FF]">
                        {item.isAlternate ? 'Alternate' : 'Qualified'}
                      </span>
                    ) : (
                      <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[#132A42] border border-[#445E77] text-[#BDD0E2]">
                        In Progress
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-1 text-xs text-[#9FB3C8]">
                    {item.scheduledDate && (
                      <span className="inline-flex items-center gap-1">
                        <Calendar className="w-3.5 h-3.5 flex-shrink-0" aria-hidden="true" />
                        <span>
                          {formatClientDateTime(item.scheduledDate, {
                            weekday: 'short',
                            month: 'short',
                            day: 'numeric',
                            hour: 'numeric',
                            minute: '2-digit',
                          })}
                        </span>
                      </span>
                    )}
                    <span>{item.qualificationLabel}</span>
                    {item.venueName && !isKiosk && <span>{item.venueName}</span>}
                  </div>
                </div>

                {item.prizePool > 0 && (
                  <div className="text-left sm:text-right flex-shrink-0">
                    <p className="text-[11px] uppercase tracking-wide text-[#9FB3C8] font-semibold">
                      Guaranteed Pool
                    </p>
                    <p className="text-lg font-extrabold text-[#F2F7FF]">
                      {formatMoney(item.prizePool)} GTD
                    </p>
                  </div>
                )}
              </div>

              {/* Sponsor Tagline */}
              {item.sponsor && (
                <div className="rounded-lg bg-[#0D192E] border border-[#445E77]/70 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-bold text-[#F2F7FF]">
                    Presented By {item.sponsor.name}
                  </span>
                  {item.sponsor.tagline && (
                    <span className="text-[#BDD0E2] [overflow-wrap:anywhere]">{item.sponsor.tagline}</span>
                  )}
                </div>
              )}

              {/* Qualification Progress Bar */}
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-bold text-[#F2F7FF]">
                    {item.targetValue > 0
                      ? `${item.currentValue} / ${item.targetValue} ${item.unitLabel}`
                      : `${item.currentValue} ${item.unitLabel} Logged`}
                  </span>
                  <span className="text-[#BDD0E2] font-semibold">
                    {item.isQualified
                      ? 'Seat Locked In'
                      : item.remaining > 0
                        ? `${item.remaining} ${item.unitLabel} Remaining To Qualify`
                        : `${item.progressPct}% Complete`}
                  </span>
                </div>
                <div className="w-full h-2.5 rounded-full bg-[#132A42] overflow-hidden border border-[#445E77]/50">
                  <div
                    className="h-full bg-[#1054AE] rounded-full transition-all duration-300"
                    style={{ width: `${Math.max(item.isQualified ? 100 : 0, item.progressPct)}%` }}
                  />
                </div>
              </div>

              {/* Current Tier & Next Stack Tier Target */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div className="rounded-lg bg-[#0D192E] border border-[#445E77]/70 px-3 py-2.5 min-w-0">
                  <p className="text-[11px] uppercase tracking-wide text-[#9FB3C8] font-semibold flex items-center gap-1">
                    <Award className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
                    <span>Current Stack Tier</span>
                  </p>
                  <p className="text-sm font-bold text-[#F2F7FF] mt-0.5 truncate">
                    {item.tierLabel} ({formatChips(item.totalChips)} Chips)
                  </p>
                  {item.bonusChips > 0 && (
                    <p className="text-[11px] text-[#BDD0E2] mt-0.5">
                      Includes +{formatChips(item.bonusChips)} Bonus Chips
                    </p>
                  )}
                </div>

                <div className="rounded-lg bg-[#0D192E] border border-[#445E77]/70 px-3 py-2.5 min-w-0">
                  <p className="text-[11px] uppercase tracking-wide text-[#9FB3C8] font-semibold flex items-center gap-1">
                    <Sparkles className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
                    <span>Next Stack Target</span>
                  </p>
                  {item.nextTier ? (
                    <>
                      <p className="text-sm font-bold text-[#F2F7FF] mt-0.5 truncate">
                        {item.nextTier.label} ({formatChips(item.nextTier.chips)} Chips)
                      </p>
                      <p className="text-[11px] text-[#BDD0E2] mt-0.5">
                        +{item.nextTier.needed} {item.nextTier.unit} To Level Up Stack
                      </p>
                    </>
                  ) : (
                    <p className="text-sm font-bold text-[#F2F7FF] mt-0.5">
                      {item.isQualified ? 'Top Stack Tier Reached' : 'Qualify For Starting Stack'}
                    </p>
                  )}
                </div>
              </div>

              {/* Feedback Banner */}
              {feedback && (
                <div
                  role="status"
                  className={`rounded-xl px-3 py-2.5 text-xs font-semibold flex items-center gap-2 border ${
                    feedback.ok
                      ? 'bg-[#0C55C0]/20 border-[#1054AE]/60 text-[#F2F7FF]'
                      : 'bg-[#EF4444]/15 border-[#EF4444]/50 text-[#F2F7FF]'
                  }`}
                >
                  {feedback.ok ? (
                    <CheckCircle2 className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" aria-hidden="true" />
                  ) : (
                    <AlertCircle className="w-4 h-4 text-[#EF4444] flex-shrink-0" aria-hidden="true" />
                  )}
                  <span className="[overflow-wrap:anywhere]">{feedback.text}</span>
                </div>
              )}

              {/* Qualified Actions: 1-Tap RSVP + Event-Day / Kiosk Self Check-In */}
              {item.isQualified && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {!item.checkedInAt && (
                    <>
                      <SatinButton
                        variant={item.rsvpStatus === 'confirmed' ? 'primary' : 'secondary'}
                        size="sm"
                        pressed={item.rsvpStatus === 'confirmed'}
                        disabled={Boolean(busyKey)}
                        onClick={() => handleRsvp(item, 'confirmed')}
                        data-testid={`freeroll-rsvp-confirm-${item.id}`}
                        className="min-h-[44px] px-3.5 py-2 text-xs font-semibold flex items-center gap-1.5"
                      >
                        {busyKey === `rsvp:${item.id}:confirmed` ? (
                          <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                        ) : (
                          <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
                        )}
                        <span>{item.rsvpStatus === 'confirmed' ? 'Seat Confirmed' : 'Confirm Seat'}</span>
                      </SatinButton>

                      <SatinButton
                        variant={item.rsvpStatus === 'declined' ? 'danger' : 'ghost'}
                        size="sm"
                        pressed={item.rsvpStatus === 'declined'}
                        disabled={Boolean(busyKey)}
                        onClick={() => handleRsvp(item, 'declined')}
                        data-testid={`freeroll-rsvp-decline-${item.id}`}
                        className="min-h-[44px] px-3.5 py-2 text-xs font-semibold flex items-center gap-1.5"
                      >
                        {busyKey === `rsvp:${item.id}:declined` ? (
                          <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                        ) : (
                          <XCircle className="w-4 h-4" aria-hidden="true" />
                        )}
                        <span>{"Can't Make It"}</span>
                      </SatinButton>
                    </>
                  )}

                  {canSelfCheckIn && (
                    <SatinButton
                      variant="primary"
                      size="sm"
                      disabled={Boolean(busyKey)}
                      onClick={() => handleSelfCheckIn(item)}
                      data-testid={`freeroll-self-checkin-${item.id}`}
                      className="min-h-[44px] px-4 py-2 text-xs font-bold flex items-center gap-1.5"
                    >
                      {busyKey === `checkin:${item.id}` ? (
                        <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                      ) : (
                        <Clock className="w-4 h-4" aria-hidden="true" />
                      )}
                      <span>Self Check-In</span>
                    </SatinButton>
                  )}

                  {item.checkedInAt && (
                    <SatinButton
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        setVoucherOpenId(item.id);
                        handlePrintSeatVoucher(item);
                      }}
                      data-testid={`freeroll-print-voucher-${item.id}`}
                      className="min-h-[44px] px-3.5 py-2 text-xs font-semibold flex items-center gap-1.5"
                    >
                      <Printer className="w-4 h-4" aria-hidden="true" />
                      <span>Print Seat Voucher</span>
                    </SatinButton>
                  )}
                </div>
              )}

              {/* Thermal Seat Voucher Preview (after Self Check-In) */}
              {showVoucher && (
                <div
                  data-testid={`freeroll-seat-voucher-${item.id}`}
                  className="rounded-xl bg-[#0D192E] border border-[#1054AE] p-3.5 space-y-1.5 font-mono text-xs text-[#F2F7FF]"
                >
                  <div className="flex items-center justify-between border-b border-[#445E77]/60 pb-1.5">
                    <span className="font-bold uppercase">Seat Voucher Ready</span>
                    <span className="text-[#BDD0E2]">
                      {item.seatDrawTable && item.seatDrawSeat
                        ? `Table ${item.seatDrawTable} / Seat ${item.seatDrawSeat}`
                        : 'Podium Seat Draw'}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[#9FB3C8]">Base Chips</span>
                    <span>{formatChips(item.startingChips)}</span>
                  </div>
                  {item.earlyBirdAwarded && item.bonusChips > 0 && (
                    <div className="flex justify-between">
                      <span className="text-[#9FB3C8]">Early Bird Bonus</span>
                      <span>+{formatChips(item.bonusChips)}</span>
                    </div>
                  )}
                  <div className="flex justify-between font-bold border-t border-[#445E77]/60 pt-1.5">
                    <span>Total Starting Stack</span>
                    <span>{formatChips(item.totalChips)}</span>
                  </div>
                </div>
              )}
            </SatinPanel>
          );
        })}
      </div>
    </SatinPanel>
  );
}
