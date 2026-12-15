/**
 * One earned-tier lookup per screen refresh (Phase 4, 2026-12-14).
 *
 * Pass the ids on screen (member ids or linked user ids) and a refresh token
 * that the screen bumps when it reloads its own data. A new set of ids or a
 * new token makes ONE request to /api/commander/members/earned-tiers; the
 * answer maps each id to its badge. With rewards off the map stays empty.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { commanderFetch } from './commanderFetch';
import { apiData, readJson } from './apiShape';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function earnedTierIdKey(ids) {
  return [...new Set((ids || []).map((v) => String(v || '').trim().toLowerCase()).filter((v) => UUID_RE.test(v)))]
    .sort()
    .slice(0, 120)
    .join(',');
}

export function badgeForId(badges, id) {
  const key = String(id || '').trim().toLowerCase();
  if (!key || !badges) return null;
  return badges.by_member?.[key] || badges.by_user?.[key] || null;
}

export default function useEarnedTierBadges(venueId, ids, refreshToken = 0) {
  const [badges, setBadges] = useState(null);
  const idKey = useMemo(() => earnedTierIdKey(ids), [ids]);
  const seq = useRef(0);

  useEffect(() => {
    if (!venueId || !idKey) {
      setBadges(null);
      return undefined;
    }
    const mine = ++seq.current;
    const controller = new AbortController();
    const q = encodeURIComponent(idKey);
    commanderFetch(`/api/commander/members/earned-tiers?venue_id=${encodeURIComponent(venueId)}&member_ids=${q}&user_ids=${q}`, { signal: controller.signal })
      .then(async (res) => {
        if (!res?.ok || mine !== seq.current) return;
        const data = apiData(await readJson(res));
        if (mine === seq.current) setBadges(data && data.enabled ? data : null);
      })
      .catch(() => { /* badges are decoration: keep the last answer */ });
    return () => controller.abort();
  }, [venueId, idKey, refreshToken]);

  return badges;
}
