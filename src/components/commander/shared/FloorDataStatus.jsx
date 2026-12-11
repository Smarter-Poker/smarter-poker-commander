/**
 * FloorDataStatus - "Not Updated Since 2:41 PM. Retry" when a floor page's
 * refresh failed after it had data (src/lib/commander/useLastGoodData.js),
 * 2026-12-11 floor resilience. The club switch notice is ClubSwitchNotice.jsx.
 *
 * Same palette as LoadError so the floor reads one way. The message is all
 * text (no icon: the Tables first-load budget has no room for one).
 */

export const VENUE_TIME_ZONE_CACHE = 'commander_venue_timezone';

/** The venue zone this browser cached for the signed-in venue, else null (browser zone). */
export function cachedVenueTimeZone(storage = typeof window !== 'undefined' ? window.localStorage : null) {
  try {
    if (!storage) return null;
    const staff = JSON.parse(storage.getItem('commander_staff') || '{}');
    const cached = JSON.parse(storage.getItem(VENUE_TIME_ZONE_CACHE) || '{}');
    if (!cached?.time_zone || String(cached.venue_id) !== String(staff?.venue_id)) return null;
    new Intl.DateTimeFormat('en-US', { timeZone: cached.time_zone });
    return cached.time_zone;
  } catch {
    return null;
  }
}

/** "2:41 PM" in the venue zone when known, else the browser's own zone. */
export function formatLastGoodTime(at, timeZone = null) {
  if (at == null) return '';
  const options = { hour: 'numeric', minute: '2-digit' };
  if (timeZone) options.timeZone = timeZone;
  try {
    return new Date(at).toLocaleTimeString('en-US', options);
  } catch {
    return new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  }
}

export function StaleDataBanner({ lastGood, onRetry, timeZone }) {
  if (!lastGood?.stale) return null;
  const zone = timeZone === undefined ? cachedVenueTimeZone() : timeZone;
  const since = formatLastGoodTime(lastGood.loadedAt, zone);
  return (
    <div
      role="status"
      data-stale-banner=""
      className="flex items-center justify-between gap-3 mx-4 my-2 px-3 py-1 bg-[#0A1829] border border-[#445E77] rounded-lg"
    >
      <span className="flex items-center gap-2 text-sm text-[#F2F7FF]">
        Not Updated Since {since}.
      </span>{' '}
      {onRetry ? (
        <button
          type="button"
          onClick={() => onRetry()}
          className="inline-flex items-center gap-2 min-h-[44px] px-4 bg-[#0C55C0] text-white rounded-lg text-sm font-medium shrink-0"
        >
          Retry
        </button>
      ) : null}
    </div>
  );
}

/** The stale banner, for pages that import the default. */
export default function FloorDataStatus({ lastGood, onRetry, timeZone }) {
  return <StaleDataBanner lastGood={lastGood} onRetry={onRetry} timeZone={timeZone} />;
}
