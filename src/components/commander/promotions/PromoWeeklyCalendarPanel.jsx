/**
 * Unified Weekly Promotions & TV Schedule Calendar (Phase 4 Item #17)
 *
 * Renders a 7-day (Sun-Sat) visual timeline combining active/scheduled room
 * promotions (High Hands, Happy Hours, Drawings, Splash Pots, Bad Beat) with
 * paired TV display schedules/playlists side-by-side, highlighting overlapping
 * promotions and dead hours, plus a 1-tap Clone Schedule To Next Week helper.
 */
import { useEffect, useMemo, useState } from 'react';
import { Calendar, Copy, Tv, AlertTriangle, Clock, Loader2 } from 'lucide-react';
import { commanderFetch, commanderFetchJSON } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, readJson } from '../../../lib/commander/apiShape';
import { addDaysToKey } from '../../../lib/commander/businessDate';
import { canDo, reasonFor } from '../../../lib/commander/promotionRoles';
import { SatinButton, SatinPanel } from '../shared/Satin';
import { extractError, sanitizeDuplicatedPromoSettings } from './tabs/promotionsShared';

export const DAY_LABELS = Object.freeze(['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']);

const DAY_NAME_TO_INDEX = Object.freeze({
  sun: 0, sunday: 0,
  mon: 1, monday: 1,
  tue: 2, tues: 2, tuesday: 2,
  wed: 3, wednesday: 3,
  thu: 4, thur: 4, thurs: 4, thursday: 4,
  fri: 5, friday: 5,
  sat: 6, saturday: 6,
});

export function parseTimeMinutes(value) {
  if (typeof value !== 'string') return null;
  const m = /^([01]?\d|2[0-3]):([0-5]\d)/.exec(value.trim());
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

export function formatMinutesLabel(totalMinutes) {
  const safe = Math.max(0, Math.min(1440, Math.round(Number(totalMinutes) || 0)));
  if (safe === 1440) return '24:00';
  const hh = String(Math.floor(safe / 60)).padStart(2, '0');
  const mm = String(safe % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function parsePromoDays(promo) {
  const raw = Array.isArray(promo?.days_of_week) && promo.days_of_week.length > 0
    ? promo.days_of_week
    : (Array.isArray(promo?.days_active) && promo.days_active.length > 0 ? promo.days_active : null);
  if (!raw) return [0, 1, 2, 3, 4, 5, 6];
  const parsed = new Set();
  for (const entry of raw) {
    if (typeof entry === 'number' && Number.isInteger(entry) && entry >= 0 && entry <= 6) {
      parsed.add(entry);
    } else if (typeof entry === 'string') {
      const trimmed = entry.trim().toLowerCase();
      if (/^[0-6]$/.test(trimmed)) parsed.add(Number(trimmed));
      else if (DAY_NAME_TO_INDEX[trimmed] !== undefined) parsed.add(DAY_NAME_TO_INDEX[trimmed]);
    }
  }
  return parsed.size > 0 ? [...parsed].sort((a, b) => a - b) : [0, 1, 2, 3, 4, 5, 6];
}

function normalizeInterval(startRaw, endRaw) {
  const s = parseTimeMinutes(startRaw);
  const e = parseTimeMinutes(endRaw);
  if (s === null && e === null) return { startMinutes: 0, endMinutes: 1440, allDay: true };
  const start = s ?? 0;
  const end = e !== null ? (e > start ? e : 1440) : 1440;
  return { startMinutes: start, endMinutes: Math.max(start + 15, Math.min(1440, end)), allDay: false };
}

/**
 * Pure weekly calendar builder: aligns promotions and TV playlists across Sun..Sat,
 * detects overlapping promotions on the same day, and detects dead hours inside
 * the room's peak operating window (default 12:00 to 24:00).
 */
export function buildWeeklyPromoCalendar({
  promotions = [],
  displays = [],
  peakStartHour = 12,
  peakEndHour = 24,
} = {}) {
  const peakStart = Math.max(0, Math.min(23, Number(peakStartHour) || 12)) * 60;
  const peakEnd = Math.max(peakStart + 60, Math.min(24, Number(peakEndHour) || 24) * 60);

  const eligiblePromos = (Array.isArray(promotions) ? promotions : []).filter((p) => {
    if (!p || typeof p !== 'object') return false;
    const status = String(p.status || '').toLowerCase();
    if (status === 'cancelled' || status === 'completed' || status === 'paused' || status === 'expired') return false;
    return status === 'active' || status === 'scheduled' || p.is_active === true;
  });

  const tvSlots = [];
  for (const d of Array.isArray(displays) ? displays : []) {
    if (!d || typeof d !== 'object') continue;
    const deviceName = d.device_name || d.device_id || 'Room TV';
    const sched = d.config?.tv_schedule;
    if (sched && sched.enabled !== false && Array.isArray(sched.slots) && sched.slots.length > 0) {
      for (const slot of sched.slots) {
        const iv = normalizeInterval(slot.start, slot.end);
        const screens = Array.isArray(slot.rotation_screens) && slot.rotation_screens.length > 0
          ? slot.rotation_screens.join(', ')
          : (slot.display_mode || 'rotation');
        tvSlots.push({
          id: `${d.id || deviceName}-${slot.label || slot.start}`,
          deviceName,
          label: slot.label || 'Scheduled Slot',
          screens,
          startMinutes: iv.startMinutes,
          endMinutes: iv.endMinutes,
          timeLabel: `${formatMinutesLabel(iv.startMinutes)} - ${formatMinutesLabel(iv.endMinutes)}`,
        });
      }
    } else {
      const screens = Array.isArray(d.rotation_screens) && d.rotation_screens.length > 0
        ? d.rotation_screens.join(', ')
        : (d.display_mode || 'rotation');
      tvSlots.push({
        id: `${d.id || deviceName}-default`,
        deviceName,
        label: 'Default Playlist',
        screens,
        startMinutes: 0,
        endMinutes: 1440,
        timeLabel: 'All Day',
      });
    }
  }

  const overlaps = [];
  const deadHours = [];
  const days = DAY_LABELS.map((label, dayIdx) => {
    const dayPromos = [];
    for (const promo of eligiblePromos) {
      const promoDays = parsePromoDays(promo);
      if (!promoDays.includes(dayIdx)) continue;
      const iv = normalizeInterval(promo.start_time, promo.end_time);
      dayPromos.push({
        id: promo.id || `${promo.name}-${dayIdx}`,
        name: promo.name || 'Promotion',
        promotion_type: promo.promotion_type || 'other',
        prize_value: Number(promo.prize_value) || 0,
        is_recurring: Boolean(promo.is_recurring),
        startMinutes: iv.startMinutes,
        endMinutes: iv.endMinutes,
        allDay: iv.allDay,
        timeLabel: iv.allDay ? 'All Day' : `${formatMinutesLabel(iv.startMinutes)} - ${formatMinutesLabel(iv.endMinutes)}`,
        hasOverlap: false,
      });
    }
    dayPromos.sort((a, b) => a.startMinutes - b.startMinutes || a.name.localeCompare(b.name));

    const dayOverlaps = [];
    for (let i = 0; i < dayPromos.length; i += 1) {
      for (let j = i + 1; j < dayPromos.length; j += 1) {
        const a = dayPromos[i];
        const b = dayPromos[j];
        const ovStart = Math.max(a.startMinutes, b.startMinutes);
        const ovEnd = Math.min(a.endMinutes, b.endMinutes);
        if (ovStart < ovEnd) {
          a.hasOverlap = true;
          b.hasOverlap = true;
          const entry = {
            day: dayIdx,
            dayLabel: label,
            promoA: a.name,
            promoB: b.name,
            overlapStart: ovStart,
            overlapEnd: ovEnd,
            label: `${formatMinutesLabel(ovStart)} - ${formatMinutesLabel(ovEnd)}`,
          };
          dayOverlaps.push(entry);
          overlaps.push(entry);
        }
      }
    }

    // Compute dead hours inside [peakStart, peakEnd)
    const covered = dayPromos
      .map((p) => [Math.max(peakStart, p.startMinutes), Math.min(peakEnd, p.endMinutes)])
      .filter(([s, e]) => s < e)
      .sort((a, b) => a[0] - b[0]);

    const merged = [];
    for (const [s, e] of covered) {
      if (merged.length === 0 || s > merged[merged.length - 1][1]) {
        merged.push([s, e]);
      } else {
        merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], e);
      }
    }

    const dayDeadHours = [];
    let cursor = peakStart;
    for (const [s, e] of merged) {
      if (s - cursor >= 60) {
        const gap = {
          day: dayIdx,
          dayLabel: label,
          startMinutes: cursor,
          endMinutes: s,
          label: `${formatMinutesLabel(cursor)} - ${formatMinutesLabel(s)}`,
        };
        dayDeadHours.push(gap);
        deadHours.push(gap);
      }
      cursor = Math.max(cursor, e);
    }
    if (peakEnd - cursor >= 60) {
      const gap = {
        day: dayIdx,
        dayLabel: label,
        startMinutes: cursor,
        endMinutes: peakEnd,
        label: `${formatMinutesLabel(cursor)} - ${formatMinutesLabel(peakEnd)}`,
      };
      dayDeadHours.push(gap);
      deadHours.push(gap);
    }

    return {
      day: dayIdx,
      label,
      promotions: dayPromos,
      tvSlots,
      overlaps: dayOverlaps,
      deadHours: dayDeadHours,
    };
  });

  return {
    days,
    overlaps,
    deadHours,
    totalScheduledPromos: eligiblePromos.length,
    totalTvSlots: tvSlots.length,
  };
}

export function normalizePromoCloneName(name) {
  return String(name || 'Promotion').replace(/(?:\s*\(Next Week\))+$/i, '').trim() || 'Promotion';
}

/**
 * Selects dated active/scheduled promotions eligible to be cloned +7 days,
 * skipping undated promotions (which already recur continuously) and any
 * promotion whose (normalizedName, start_date + 7d) clone already exists.
 */
export function selectCloneableNextWeekPromos(promotions = []) {
  const list = Array.isArray(promotions) ? promotions : [];
  const existingKeys = new Set();
  for (const p of list) {
    if (!p || typeof p !== 'object') continue;
    const status = String(p.status || '').toLowerCase();
    if (status === 'cancelled' || status === 'expired') continue;
    const startKey = p.start_date ? String(p.start_date).slice(0, 10) : '';
    if (!startKey) continue;
    existingKeys.add(`${normalizePromoCloneName(p.name).toLowerCase()}::${startKey}`);
  }

  const out = [];
  const plannedKeys = new Set();
  for (const p of list) {
    if (!p || typeof p !== 'object') continue;
    const status = String(p.status || '').toLowerCase();
    const eligible = status === 'active' || status === 'scheduled' || p.is_active === true;
    if (!eligible || !p.start_date) continue;
    if (/\(Next Week\)\s*$/i.test(String(p.name || '')) && status !== 'active' && p.is_active !== true) {
      continue;
    }
    const nextStart = addDaysToKey(String(p.start_date).slice(0, 10), 7);
    if (!nextStart) continue;
    const targetKey = `${normalizePromoCloneName(p.name).toLowerCase()}::${nextStart}`;
    if (existingKeys.has(targetKey) || plannedKeys.has(targetKey)) continue;
    plannedKeys.add(targetKey);
    out.push(p);
  }
  return out;
}

/**
 * Builds a +7 day scheduled clone payload for a dated promotion.
 */
export function buildNextWeekClonePayload(promo, venueId) {
  const baseName = normalizePromoCloneName(promo.name);
  const nextStart = promo.start_date ? addDaysToKey(String(promo.start_date).slice(0, 10), 7) : null;
  const nextEnd = promo.end_date ? addDaysToKey(String(promo.end_date).slice(0, 10), 7) : null;
  const resolvedDays = Array.isArray(promo.days_of_week) && promo.days_of_week.length > 0
    ? promo.days_of_week
    : parsePromoDays(promo);
  return {
    venue_id: venueId,
    name: `${baseName} (Next Week)`,
    description: promo.description || null,
    promotion_type: promo.promotion_type || 'other',
    prize_type: promo.prize_type || 'cash',
    prize_value: promo.prize_value ?? 0,
    prize_description: promo.prize_description || null,
    start_date: nextStart,
    end_date: nextEnd,
    days_of_week: resolvedDays,
    start_time: promo.start_time || null,
    end_time: promo.end_time || null,
    is_recurring: true,
    min_stakes: promo.min_stakes || null,
    min_hours_played: promo.min_hours_played || null,
    min_buyin: promo.min_buyin || null,
    game_types: promo.game_types || null,
    qualifying_hands: promo.qualifying_hands || null,
    is_featured: false,
    image_url: promo.image_url || null,
    terms_conditions: promo.terms_conditions || null,
    settings: sanitizeDuplicatedPromoSettings(promo.settings),
    status: nextStart ? 'scheduled' : 'draft',
    is_active: false,
  };
}

export default function PromoWeeklyCalendarPanel({
  venueId,
  promotions = [],
  staff,
  onPromotionsChanged,
  onNotify,
}) {
  const canCreatePromos = canDo(staff, 'promotion.create');
  const [displays, setDisplays] = useState([]);
  const [loadingDisplays, setLoadingDisplays] = useState(false);
  const [cloning, setCloning] = useState(false);

  useEffect(() => {
    if (!venueId) return undefined;
    const ctrl = new AbortController();
    setLoadingDisplays(true);
    commanderFetchJSON(`/api/commander/displays?venue_id=${encodeURIComponent(venueId)}`, { signal: ctrl.signal })
      .then((json) => {
        if (ctrl.signal.aborted) return;
        const d = apiData(json);
        setDisplays(asArray(d.displays));
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setDisplays([]);
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoadingDisplays(false);
      });
    return () => ctrl.abort();
  }, [venueId]);

  const calendar = useMemo(
    () => buildWeeklyPromoCalendar({ promotions, displays }),
    [promotions, displays]
  );

  const cloneablePromos = useMemo(
    () => selectCloneableNextWeekPromos(promotions),
    [promotions]
  );

  const handleCloneNextWeek = async () => {
    if (!venueId || !canCreatePromos || cloning || cloneablePromos.length === 0) return;
    setCloning(true);
    try {
      const results = await Promise.allSettled(
        cloneablePromos.map((promo) => {
          const payload = buildNextWeekClonePayload(promo, venueId);
          const idempotencyKey = `clone-next-week:${venueId}:${promo.id || normalizePromoCloneName(promo.name)}:${payload.start_date || 'dated'}`;
          return commanderFetch('/api/commander/promotions', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Idempotency-Key': idempotencyKey,
            },
            body: JSON.stringify(payload),
          }).then(async (res) => {
            const json = await readJson(res);
            if (!res.ok || json?.success === false) {
              throw new Error(extractError(json, `Clone Failed (${res.status})`));
            }
            return json;
          });
        })
      );
      const succeeded = results.filter((r) => r.status === 'fulfilled').length;
      const failed = results.length - succeeded;
      if (failed > 0) {
        onNotify?.({ type: 'error', text: `Cloned ${succeeded} Of ${results.length} Promos (${failed} Failed)` });
      } else {
        onNotify?.({ type: 'success', text: `Cloned ${succeeded} Scheduled Promotion${succeeded === 1 ? '' : 's'} To Next Week` });
      }
      onPromotionsChanged?.();
    } catch (err) {
      onNotify?.({ type: 'error', text: err?.message || 'Could Not Clone Schedule' });
    } finally {
      setCloning(false);
    }
  };

  return (
    <div className="space-y-4" data-testid="promo-weekly-calendar">
      <SatinPanel className="rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-lg bg-[#1054AE]/15 flex items-center justify-center shrink-0">
            <Calendar className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" />
          </div>
          <div>
            <h2 className="text-base font-bold text-white">Weekly Promotions &amp; TV Schedule</h2>
            <p className="text-xs text-[#BDD0E2]">
              {calendar.totalScheduledPromos} Scheduled Promos · {calendar.totalTvSlots} TV Playlist Slots · {calendar.overlaps.length} Overlaps · {calendar.deadHours.length} Dead-Hour Gaps
            </p>
          </div>
        </div>

        <SatinButton
          variant="primary"
          size="sm"
          disabled={!canCreatePromos || cloning || cloneablePromos.length === 0}
          title={canCreatePromos ? undefined : reasonFor('promotion.create')}
          onClick={handleCloneNextWeek}
          data-testid="clone-schedule-next-week-btn"
          className="min-h-[44px] px-3.5 text-xs font-semibold inline-flex items-center gap-1.5"
        >
          {cloning ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Copy className="w-4 h-4" aria-hidden="true" />}
          Clone Schedule To Next Week
        </SatinButton>
      </SatinPanel>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-7 gap-2.5">
        {calendar.days.map((d) => (
          <SatinPanel key={d.day} depth="inset" className="rounded-xl p-3 space-y-2.5 flex flex-col">
            <div className="flex items-center justify-between border-b border-[#445E77]/60 pb-1.5">
              <span className="text-sm font-bold text-white">{d.label}</span>
              <span className="text-xs text-[#93A9C0] font-semibold">{d.promotions.length}</span>
            </div>

            {/* Promotions Lane */}
            <div className="space-y-1.5 flex-1">
              <p className="text-xs font-semibold text-[#BDD0E2]">Promotions</p>
              {d.promotions.length === 0 ? (
                <p className="text-xs text-[#93A9C0]">None Scheduled</p>
              ) : d.promotions.map((p) => (
                <div
                  key={p.id}
                  className={`p-2 rounded-lg border text-xs space-y-0.5 ${
                    p.hasOverlap
                      ? 'bg-[#EF4444]/10 border-[#EF4444]/45'
                      : 'bg-[#0A1829] border-[#2A4560]'
                  }`}
                >
                  <p className="font-bold text-white truncate">{p.name}</p>
                  <p className="text-[#BDD0E2]">{p.timeLabel}</p>
                  {p.hasOverlap && (
                    <span className="inline-flex items-center gap-1 text-[#FCA5A5] font-semibold">
                      <AlertTriangle className="w-3 h-3" aria-hidden="true" />
                      Overlap
                    </span>
                  )}
                </div>
              ))}
            </div>

            {/* Dead Hours */}
            {d.deadHours.length > 0 && (
              <div className="pt-1.5 border-t border-[#445E77]/40 space-y-1">
                <p className="text-xs font-semibold text-[#FCA5A5] inline-flex items-center gap-1">
                  <Clock className="w-3 h-3" aria-hidden="true" />
                  Dead Hours
                </p>
                {d.deadHours.slice(0, 2).map((gap, idx) => (
                  <p key={idx} className="text-xs text-[#93A9C0]" data-testid="calendar-dead-hour">
                    {gap.label}
                  </p>
                ))}
              </div>
            )}

            {/* TV Playlists Lane */}
            <div className="pt-1.5 border-t border-[#445E77]/40 space-y-1">
              <p className="text-xs font-semibold text-[#BDD0E2] inline-flex items-center gap-1">
                <Tv className="w-3 h-3" aria-hidden="true" />
                TV Playlists
              </p>
              {loadingDisplays ? (
                <p className="text-xs text-[#93A9C0]">Loading...</p>
              ) : d.tvSlots.length === 0 ? (
                <p className="text-xs text-[#93A9C0]">No TVs Paired</p>
              ) : d.tvSlots.slice(0, 3).map((slot) => (
                <div key={slot.id} className="text-xs text-[#93A9C0] truncate" title={`${slot.deviceName}: ${slot.screens}`}>
                  <span className="text-[#F2F7FF] font-medium">{slot.deviceName}</span> · {slot.timeLabel}
                </div>
              ))}
            </div>
          </SatinPanel>
        ))}
      </div>
    </div>
  );
}
