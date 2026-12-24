import { useEffect, useState } from 'react';

import { waitlistGameKey } from '../lib/commander/waitlistGameChoices';
import { PUBLIC_WAITLIST_POLL_MS } from '../lib/requestPace/publicRoomBudget.mjs';

const deskOnly = { mode: 'desk' };

export function usePublicWaitlistDetails(venueId, profile) {
  const room = venueId != null && profile?.id != null && String(profile.id) === String(venueId)
    && profile.public_waitlist_available === true ? String(venueId) : '';
  const [access, setAccess] = useState(null);
  useEffect(() => {
    setAccess(null);
    if (!room) return;
    const controller = new AbortController();
    let latest = 0;
    async function refresh() {
      const request = ++latest;
      let details = deskOnly;
      try {
        const response = await fetch('/api/commander/waitlist/venue/' + encodeURIComponent(room) + '?mobile_access=1', {
          // Keep the browser's same-origin edge session. This public read sends no floor credentials.
          signal: controller.signal, credentials: 'same-origin', cache: 'no-store',
        });
        const json = response.ok ? await response.json() : null;
        const data = json?.success ? json.data : null;
        if (String(data?.venue_id) === room && ['join', 'view'].includes(data.mobile_waitlist_mode)) {
          const games = new Map();
          for (const game of Array.isArray(data.mobile_games) ? data.mobile_games : []) {
            if (game?.game_type && game.stakes && ['running', 'interest'].includes(game.kind)) {
              games.set(waitlistGameKey(game.game_type, game.stakes), game.kind);
            }
          }
          details = { mode: data.mobile_waitlist_mode, reason: data.mobile_waitlist_reason, games };
        }
      } catch { /* Reconcile from the next successful public read. */ }
      if (!controller.signal.aborted && request === latest) setAccess({ room, ...details });
    }
    refresh();
    const timer = setInterval(refresh, PUBLIC_WAITLIST_POLL_MS);
    return () => { controller.abort(); clearInterval(timer); };
  }, [room]);
  return room && access?.room === room ? access : deskOnly;
}

export default function usePublicWaitlistAccess(venueId, profile) {
  return usePublicWaitlistDetails(venueId, profile).mode;
}
