/**
 * ActiveFreerollTicker - Lightweight Room-Wide Free Roll Hook
 *
 * Variants:
 *  - 'waitlist': Slim 1-line cobalt-navy ticker strip for Room TV Waitlist Display
 *  - 'phone':    Compact mobile companion ticker for Player Waitlist Status page
 *  - 'dealer':   Compact pill shown on Dealer Tablet ONLY during active off-peak multiplier window
 *
 * Fail-silent: returns null when venueId is missing, 0 matching freerolls exist, or any fetch fails.
 */
import { useState, useEffect } from 'react';
import { Trophy, Zap } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray } from '../../../lib/commander/apiShape';
import { isWithinOffPeakWindow } from '../../../lib/commander/freerollOperations';

function resolveOffPeakMultiplier(fr) {
  const m1 = Number(fr?.off_peak_multiplier) || 0;
  const m2 = Number(fr?.settings?.off_peak_multiplier) || 0;
  const m3 = fr?.off_peak_bonus?.enabled ? Number(fr?.off_peak_bonus?.multiplier) || 0 : 0;
  const m4 = fr?.settings?.off_peak_bonus?.enabled ? Number(fr?.settings?.off_peak_bonus?.multiplier) || 0 : 0;
  return Math.max(1, m1, m2, m3, m4);
}

function resolveOffPeakSchedule(fr) {
  return fr?.settings?.off_peak_schedule || fr?.off_peak_schedule || '';
}

function isOffPeakWindowActive(fr, nowIso) {
  const mult = resolveOffPeakMultiplier(fr);
  if (mult <= 1) return false;
  return isWithinOffPeakWindow(nowIso, resolveOffPeakSchedule(fr), fr?.venue_time_zone);
}

function resolvePrizePool(fr) {
  return Math.max(
    0,
    Math.round((Number(fr?.prize_pool) || 0) + (Number(fr?.progressive_pool_accrued) || 0))
  );
}

export default function ActiveFreerollTicker({ venueId, variant = 'waitlist' }) {
  const [freerolls, setFreerolls] = useState([]);

  useEffect(() => {
    if (!venueId) {
      setFreerolls([]);
      return undefined;
    }

    let alive = true;
    const controller = new AbortController();

    async function loadPublicFreerolls() {
      try {
        const url = `/api/commander/freerolls/public?venue_id=${encodeURIComponent(String(venueId))}`;
        const res =
          variant === 'phone'
            ? await fetch(url, { signal: controller.signal })
            : await commanderFetch(url, { signal: controller.signal });
        if (!alive || !res?.ok) return;
        const json = await res.json().catch(() => null);
        if (!alive || !json || json.success === false) return;
        const d = apiData(json);
        const list =
          asArray(d.freerolls).length > 0
            ? asArray(d.freerolls)
            : d.freeroll && typeof d.freeroll === 'object'
              ? [d.freeroll]
              : asArray(json.data);
        setFreerolls(list.filter((item) => item && typeof item === 'object'));
      } catch {
        // Fail-silent by contract
      }
    }

    loadPublicFreerolls();
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      loadPublicFreerolls();
    }, 60000);

    return () => {
      alive = false;
      controller.abort();
      clearInterval(interval);
    };
  }, [venueId, variant]);

  if (!venueId || freerolls.length === 0) return null;

  const nowIso = new Date().toISOString();

  if (variant === 'dealer') {
    const offPeakEvent = freerolls.find((fr) => isOffPeakWindowActive(fr, nowIso));
    if (!offPeakEvent) return null;
    const mult = resolveOffPeakMultiplier(offPeakEvent);
    return (
      <div
        data-testid="dealer-offpeak-freeroll-pill"
        className="inline-flex items-center gap-1.5 rounded-lg bg-[#1054AE]/20 border border-[#1054AE] px-2.5 py-1 flex-shrink-0"
      >
        <Zap className="w-3.5 h-3.5 text-[#F2F7FF] flex-shrink-0" aria-hidden="true" />
        <span className="text-xs font-extrabold text-[#FFFFFF] whitespace-nowrap">
          {`${mult}x Free Roll Hours Active`}
        </span>
      </div>
    );
  }

  const featured =
    freerolls.find((fr) => ['qualifying', 'upcoming'].includes(String(fr.status || '').toLowerCase())) ||
    freerolls[0];
  if (!featured || !featured.name) return null;

  const pool = resolvePrizePool(featured);
  const mult = resolveOffPeakMultiplier(featured);
  const offPeakActive = isOffPeakWindowActive(featured, nowIso);
  const headline = pool > 0 ? `${featured.name} - $${pool.toLocaleString('en-US')} GTD` : String(featured.name);

  if (variant === 'phone') {
    return (
      <div
        data-testid="phone-freeroll-ticker"
        className="w-full rounded-xl bg-[#0D192E] border border-[#1054AE]/60 px-3.5 py-2.5 flex items-center justify-between gap-2"
      >
        <div className="flex items-center gap-2 min-w-0">
          <Trophy className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" aria-hidden="true" />
          <span className="text-xs font-bold text-[#FFFFFF] truncate">{headline}</span>
        </div>
        {offPeakActive && (
          <span className="flex-shrink-0 inline-flex items-center gap-1 rounded-full bg-[#1054AE] px-2 py-0.5 text-[11px] font-extrabold text-[#FFFFFF] whitespace-nowrap">
            <Zap className="w-3 h-3 text-[#FFFFFF]" aria-hidden="true" />
            {`${mult}x Off-Peak Active`}
          </span>
        )}
      </div>
    );
  }

  return (
    <div
      data-testid="waitlist-freeroll-ticker"
      className="shrink-0 w-full bg-[#0D192E] border-t border-[#1054AE]/70 px-4 py-1.5 flex items-center justify-between gap-3 overflow-hidden"
    >
      <div className="flex items-center gap-2.5 min-w-0">
        <span className="inline-flex items-center gap-1 rounded-md bg-[#1054AE] px-2 py-0.5 text-xs font-extrabold uppercase tracking-wider text-[#FFFFFF] flex-shrink-0">
          <Trophy className="w-3.5 h-3.5 text-[#FFFFFF]" aria-hidden="true" />
          Free Roll
        </span>
        <span className="text-sm font-extrabold text-[#F2F7FF] truncate">{headline}</span>
      </div>
      {offPeakActive && (
        <span className="flex-shrink-0 inline-flex items-center gap-1 rounded-full bg-[#132240] border border-[#1054AE] px-2.5 py-0.5 text-xs font-extrabold text-[#FFFFFF] whitespace-nowrap">
          <Zap className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
          {`${mult}x Off-Peak Active`}
        </span>
      )}
    </div>
  );
}
