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
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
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
  ChevronDown,
  ChevronUp,
  ArrowRightCircle,
  Ticket,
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
import { printFreerollSeatVoucherThermal } from '../../../lib/commander/freerollExports';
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

  const prizePool = Math.max(0, Number(fr.prize_pool) || 0);
  const progressivePoolAccrued = Math.max(
    0,
    Number(fr.progressive_pool_accrued ?? raw.progressive_pool_accrued) || 0
  );
  const effectivePrizePool = Math.max(
    0,
    Number(fr.effective_prize_pool ?? raw.effective_prize_pool) || prizePool + progressivePoolAccrued
  );
  const rawSessions = Array.isArray(qual.session_breakdown)
    ? qual.session_breakdown
    : Array.isArray(raw.session_breakdown)
      ? raw.session_breakdown
      : [];
  const rawDeferTargets = asArray(raw.defer_targets ?? raw.deferTargets)
    .filter((t) => t && t.id)
    .map((t) => ({
      id: String(t.id),
      name: String(t.name || 'Upcoming Free Roll'),
      scheduledDate: t.scheduled_date || t.scheduledDate || null,
    }));
  const doubleQualifierPolicy = String(
    raw.double_qualifier_policy || settings.double_qualifier_policy || 'bonus_chips'
  );
  const deferAllowed =
    raw.defer_allowed === true ||
    doubleQualifierPolicy === 'defer_next' ||
    settings.registration_rules?.no_show_policy === 'defer_allowed';
  const voucherValue = Math.max(
    0,
    Number(
      raw.voucher_value ??
        raw.double_qualifier_voucher_value ??
        settings.double_qualifier_voucher_value
    ) || 0
  );
  const deferredToFreerollId = qual.deferred_to_freeroll_id ?? raw.deferred_to_freeroll_id ?? null;
  const voucherClaimedAmount = Math.max(
    0,
    Number(qual.voucher_claimed_amount ?? raw.voucher_claimed_amount) || 0
  );

  return {
    id: String(fr.id || raw.freeroll_id || fr.name),
    venueId: fr.venue_id ?? raw.venue_id ?? null,
    venueName: fr.venue_name || raw.venue_name || '',
    name: String(fr.name || 'Club Free Roll'),
    status,
    scheduledDate: fr.scheduled_date || null,
    prizePool,
    progressivePoolAccrued,
    effectivePrizePool,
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
    sessionBreakdown: rawSessions,
    doubleQualifierPolicy,
    doubleQualCount: Math.max(1, Number(raw.double_qual_count ?? qual.double_qual_count) || 1),
    deferAllowed,
    deferTargets: rawDeferTargets,
    voucherValue,
    deferredToFreerollId,
    voucherClaimedAmount,
    sponsor:
      (raw.sponsor && raw.sponsor.name ? raw.sponsor : null) ||
      (settings.sponsor?.enabled && settings.sponsor?.name ? settings.sponsor : null),
    settings,
  };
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
  const [rsvpTokenFeedback, setRsvpTokenFeedback] = useState(null);
  const [voucherOpenId, setVoucherOpenId] = useState('');
  const [expandedBreakdownIds, setExpandedBreakdownIds] = useState({});
  const [selectedDeferTargetById, setSelectedDeferTargetById] = useState({});
  const rsvpTokenSubmittedRef = useRef(false);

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

  // 1-Tap Deep-Link RSVP Auto-Handling (?rsvp_token=...)
  useEffect(() => {
    if (isKiosk || typeof window === 'undefined' || rsvpTokenSubmittedRef.current) return undefined;
    const params = new URLSearchParams(window.location.search || '');
    const rsvpToken = params.get('rsvp_token');
    if (!rsvpToken || !rsvpToken.trim()) return undefined;

    rsvpTokenSubmittedRef.current = true;
    const controller = new AbortController();

    (async () => {
      try {
        const headers = {
          'Content-Type': 'application/json',
          ...(await getAuthHeaders()),
        };
        if (controller.signal.aborted) return;
        const res = await fetch('/api/commander/freerolls/my', {
          method: 'POST',
          headers,
          credentials: 'same-origin',
          signal: controller.signal,
          body: JSON.stringify({
            action: 'rsvp_token',
            rsvp_token: rsvpToken.trim(),
          }),
        });
        const json = await readJson(res);
        if (controller.signal.aborted) return;

        if (!res?.ok || json?.success === false) {
          setRsvpTokenFeedback({
            ok: false,
            text: extractApiError(json, 'RSVP Link Expired Or Invalid. Please Confirm Below.'),
          });
          return;
        }

        const d = apiData(json);
        const updatedStatus = String(
          d.rsvp_status || d.qualification?.rsvp_status || 'confirmed'
        ).toLowerCase();
        setRsvpTokenFeedback({
          ok: true,
          text:
            updatedStatus === 'declined'
              ? '1-Tap RSVP Recorded: Declined. Your Seat Can Be Offered To An Alternate.'
              : '1-Tap RSVP Confirmed! Your Free Roll Seat Is Locked In.',
        });

        try {
          params.delete('rsvp_token');
          const nextQs = params.toString();
          const nextUrl = `${window.location.pathname}${nextQs ? `?${nextQs}` : ''}${window.location.hash || ''}`;
          window.history.replaceState({}, '', nextUrl);
        } catch {
          // Ignore history replace errors
        }

        fetchMyFreerolls();
      } catch (err) {
        if (err?.name !== 'AbortError') {
          setRsvpTokenFeedback({
            ok: false,
            text: 'Connection Issue While Processing Your 1-Tap RSVP Link.',
          });
        }
      }
    })();

    return () => controller.abort();
  }, [isKiosk, getAuthHeaders, fetchMyFreerolls]);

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

  const handleDeferSeat = async (item) => {
    const targetId = selectedDeferTargetById[item.id] || item.deferTargets?.[0]?.id || '';
    if (!targetId || busyKey) return;
    const key = `defer:${item.id}`;
    setBusyKey(key);
    setFeedbackById((prev) => ({ ...prev, [item.id]: null }));
    try {
      const headers = {
        'Content-Type': 'application/json',
        ...(await getAuthHeaders()),
      };
      const body = {
        action: 'defer_seat',
        freeroll_id: item.id,
        target_freeroll_id: targetId,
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
            text: extractApiError(json, 'Could Not Defer Your Seat. Please See The Front Desk.'),
          },
        }));
        return;
      }
      const targetName =
        item.deferTargets.find((t) => t.id === targetId)?.name || 'The Next Series Free Roll';
      setItems((prev) =>
        prev.map((row) =>
          row.id === item.id
            ? {
                ...row,
                isQualified: false,
                rsvpStatus: 'declined',
                deferredToFreerollId: targetId,
              }
            : row
        )
      );
      setFeedbackById((prev) => ({
        ...prev,
        [item.id]: {
          ok: true,
          text: `Seat Deferred To ${targetName}. Your Prior Seat Has Been Released.`,
        },
      }));
      fetchMyFreerolls();
    } catch {
      setFeedbackById((prev) => ({
        ...prev,
        [item.id]: {
          ok: false,
          text: 'Connection Issue. Could Not Defer Your Seat.',
        },
      }));
    } finally {
      setBusyKey('');
    }
  };

  const handleClaimVoucher = async (item) => {
    if (busyKey) return;
    const key = `voucher:${item.id}`;
    setBusyKey(key);
    setFeedbackById((prev) => ({ ...prev, [item.id]: null }));
    try {
      const headers = {
        'Content-Type': 'application/json',
        ...(await getAuthHeaders()),
      };
      const body = {
        action: 'claim_voucher',
        freeroll_id: item.id,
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
            text: extractApiError(json, 'Could Not Claim Club Voucher. Please See The Front Desk.'),
          },
        }));
        return;
      }
      const d = apiData(json);
      const claimedAmt = Math.max(0, Number(d.voucher_amount ?? item.voucherValue) || 0);
      setItems((prev) =>
        prev.map((row) =>
          row.id === item.id
            ? {
                ...row,
                isQualified: false,
                rsvpStatus: 'declined',
                voucherClaimedAmount: claimedAmt,
              }
            : row
        )
      );
      setFeedbackById((prev) => ({
        ...prev,
        [item.id]: {
          ok: true,
          text: `${formatMoney(claimedAmt)} Club Voucher Credited To Your Account!`,
        },
      }));
    } catch {
      setFeedbackById((prev) => ({
        ...prev,
        [item.id]: {
          ok: false,
          text: 'Connection Issue. Could Not Claim Club Voucher.',
        },
      }));
    } finally {
      setBusyKey('');
    }
  };

  const handlePrintSeatVoucher = async (item) => {
    if (typeof window === 'undefined') return;
    try {
      const result = await printFreerollSeatVoucherThermal({
        freeroll: {
          id: item.id,
          name: item.name,
          venue_name: venueName || item.venueName,
        },
        playerName: memberName || 'Verified Member',
        tierLabel: item.tierLabel || 'Qualified',
        startingChips: item.startingChips,
        bonusChips: item.bonusChips,
        seatDrawTable: item.seatDrawTable,
        seatDrawSeat: item.seatDrawSeat,
        venueName: venueName || item.venueName || 'Poker Room',
      });
      if (result?.ok) {
        setFeedbackById((prev) => ({
          ...prev,
          [item.id]: {
            ok: true,
            text:
              result.method === 'browser_window'
                ? 'Seat Voucher Opened For Printing.'
                : 'Seat Voucher Sent Directly To Thermal Printer.',
          },
        }));
      }
    } catch {
      if (typeof window.print === 'function') {
        window.print();
      }
    }
  };

  const toggleSessionBreakdown = (id) => {
    setExpandedBreakdownIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const visibleItems = useMemo(() => {
    if (!venueId || String(venueId) === 'all') return items;
    return items.filter((item) => !item.venueId || String(item.venueId) === String(venueId));
  }, [items, venueId]);

  if (!loaded && !rsvpTokenFeedback) {
    return null;
  }
  if (visibleItems.length === 0 && !rsvpTokenFeedback) {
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

      {/* 1-Tap Deep-Link RSVP Banner */}
      {rsvpTokenFeedback && (
        <div
          role="status"
          data-testid="freeroll-rsvp-token-banner"
          className={`rounded-xl px-3.5 py-2.5 text-xs font-semibold flex items-center gap-2 border ${
            rsvpTokenFeedback.ok
              ? 'bg-[#0C55C0]/20 border-[#1054AE]/60 text-[#F2F7FF]'
              : 'bg-[#EF4444]/15 border-[#EF4444]/50 text-[#F2F7FF]'
          }`}
        >
          {rsvpTokenFeedback.ok ? (
            <CheckCircle2 className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" aria-hidden="true" />
          ) : (
            <AlertCircle className="w-4 h-4 text-[#EF4444] flex-shrink-0" aria-hidden="true" />
          )}
          <span className="[overflow-wrap:anywhere]">{rsvpTokenFeedback.text}</span>
        </div>
      )}

      <div className="space-y-3.5">
        {visibleItems.map((item) => {
          const feedback = feedbackById[item.id];
          const isEventDay = isSameLocalCalendarDay(item.scheduledDate) || item.status === 'running';
          const canSelfCheckIn = item.isQualified && !item.checkedInAt && (isKiosk || isEventDay);
          const showVoucher = Boolean(item.checkedInAt) && voucherOpenId === item.id;
          const hasSessions = Array.isArray(item.sessionBreakdown) && item.sessionBreakdown.length > 0;
          const isBreakdownOpen = Boolean(expandedBreakdownIds[item.id]);
          const canDeferSeat =
            item.isQualified &&
            !item.checkedInAt &&
            !item.deferredToFreerollId &&
            item.voucherClaimedAmount <= 0 &&
            item.deferAllowed &&
            item.deferTargets.length > 0;
          const canClaimVoucher =
            item.isQualified &&
            !item.checkedInAt &&
            !item.deferredToFreerollId &&
            item.voucherClaimedAmount <= 0 &&
            item.doubleQualifierPolicy === 'club_voucher' &&
            item.doubleQualCount >= 2 &&
            item.voucherValue > 0;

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
                    ) : item.deferredToFreerollId ? (
                      <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-[#132A42] border border-[#445E77] text-[#BDD0E2]">
                        Seat Deferred
                      </span>
                    ) : item.voucherClaimedAmount > 0 ? (
                      <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-[#0C55C0]/25 border border-[#1054AE]/60 text-[#F2F7FF]">
                        {formatMoney(item.voucherClaimedAmount)} Voucher Claimed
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

                {item.effectivePrizePool > 0 && (
                  <div className="text-left sm:text-right flex-shrink-0">
                    <p className="text-[11px] uppercase tracking-wide text-[#9FB3C8] font-semibold">
                      Guaranteed Pool
                    </p>
                    <p className="text-lg font-extrabold text-[#F2F7FF]">
                      {formatMoney(item.effectivePrizePool)} GTD
                    </p>
                    {item.progressivePoolAccrued > 0 && (
                      <span
                        data-testid={`freeroll-progressive-badge-${item.id}`}
                        className="inline-block mt-0.5 text-[11px] font-bold px-2 py-0.5 rounded-full bg-[#0C55C0]/25 border border-[#1054AE]/60 text-[#F2F7FF]"
                      >
                        Base + {formatMoney(item.progressivePoolAccrued)} Progressive
                      </span>
                    )}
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

              {/* Expandable Session Breakdown Audit Toggle */}
              {hasSessions && (
                <div className="space-y-2">
                  <SatinButton
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-expanded={isBreakdownOpen}
                    onClick={() => toggleSessionBreakdown(item.id)}
                    data-testid={`freeroll-session-breakdown-toggle-${item.id}`}
                    className="min-h-[38px] px-3 py-1.5 text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    {isBreakdownOpen ? (
                      <ChevronUp className="w-4 h-4" aria-hidden="true" />
                    ) : (
                      <ChevronDown className="w-4 h-4" aria-hidden="true" />
                    )}
                    <span>
                      {isBreakdownOpen ? 'Hide Session Breakdown' : 'View Session Breakdown'} ({item.sessionBreakdown.length})
                    </span>
                  </SatinButton>

                  {isBreakdownOpen && (
                    <div
                      data-testid={`freeroll-session-breakdown-${item.id}`}
                      className="rounded-xl bg-[#0D192E] border border-[#445E77]/70 divide-y divide-[#445E77]/40 text-xs"
                    >
                      {item.sessionBreakdown.map((sess, idx) => {
                        const rawDate = sess.started_at || sess.check_in_at || sess.date || sess.session_date || null;
                        const dateText = rawDate
                          ? formatClientDateTime(rawDate, {
                              month: 'short',
                              day: 'numeric',
                              hour: 'numeric',
                              minute: '2-digit',
                            })
                          : `Session #${idx + 1}`;
                        const tableLabel =
                          sess.table_number != null
                            ? `Table ${sess.table_number}`
                            : sess.table_name || sess.game_type || 'Cash Table';
                        const mins = Math.max(
                          0,
                          Math.round(
                            Number(
                              sess.duration_minutes ??
                                sess.minutes ??
                                (Number(sess.hours) > 0 ? Number(sess.hours) * 60 : 0)
                            ) || 0
                          )
                        );
                        const mult = Number(sess.off_peak_multiplier ?? sess.multiplier) || 1;
                        const creditedHrs = Number(sess.credited_hours ?? sess.weighted_hours);
                        const pts = Math.max(0, Number(sess.points ?? sess.points_earned) || 0);

                        return (
                          <div
                            key={sess.id || `${item.id}-sess-${idx}`}
                            className="px-3 py-2 flex flex-wrap items-center justify-between gap-2"
                          >
                            <div className="min-w-0">
                              <p className="font-bold text-[#F2F7FF] truncate">{dateText}</p>
                              <p className="text-[11px] text-[#9FB3C8] truncate">{tableLabel}</p>
                            </div>
                            <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                              <span className="font-bold text-[#F2F7FF]">{mins} Min</span>
                              {mult > 1 && (
                                <span className="px-2 py-0.5 rounded-full bg-[#0C55C0]/25 border border-[#1054AE]/60 text-[#F2F7FF] font-bold">
                                  {mult}x Off-Peak
                                  {Number.isFinite(creditedHrs) && creditedHrs > 0
                                    ? ` (${creditedHrs.toFixed(1)}h)`
                                    : ''}
                                </span>
                              )}
                              {pts > 0 && (
                                <span className="font-bold text-[#BDD0E2]">
                                  +{Math.round(pts)} Pts
                                </span>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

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

                  {canDeferSeat && (
                    <div className="flex flex-wrap items-center gap-2">
                      {item.deferTargets.length > 1 && (
                        <select
                          aria-label="Select Target Free Roll For Seat Deferral"
                          value={selectedDeferTargetById[item.id] || item.deferTargets[0].id}
                          onChange={(e) =>
                            setSelectedDeferTargetById((prev) => ({
                              ...prev,
                              [item.id]: e.target.value,
                            }))
                          }
                          className="min-h-[44px] rounded-lg border border-[#445E77] bg-[#0A1829] px-2.5 py-1.5 text-xs font-semibold text-[#F2F7FF]"
                        >
                          {item.deferTargets.map((target) => (
                            <option key={target.id} value={target.id}>
                              {target.name}
                            </option>
                          ))}
                        </select>
                      )}
                      <SatinButton
                        type="button"
                        variant="secondary"
                        size="sm"
                        disabled={Boolean(busyKey)}
                        onClick={() => handleDeferSeat(item)}
                        data-testid={`freeroll-defer-seat-${item.id}`}
                        className="min-h-[44px] px-3.5 py-2 text-xs font-semibold flex items-center gap-1.5"
                      >
                        {busyKey === `defer:${item.id}` ? (
                          <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                        ) : (
                          <ArrowRightCircle className="w-4 h-4" aria-hidden="true" />
                        )}
                        <span>Defer Seat To Next Event</span>
                      </SatinButton>
                    </div>
                  )}

                  {canClaimVoucher && (
                    <SatinButton
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={Boolean(busyKey)}
                      onClick={() => handleClaimVoucher(item)}
                      data-testid={`freeroll-claim-voucher-${item.id}`}
                      className="min-h-[44px] px-3.5 py-2 text-xs font-semibold flex items-center gap-1.5"
                    >
                      {busyKey === `voucher:${item.id}` ? (
                        <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                      ) : (
                        <Ticket className="w-4 h-4" aria-hidden="true" />
                      )}
                      <span>Claim {formatMoney(item.voucherValue)} Club Voucher</span>
                    </SatinButton>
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
