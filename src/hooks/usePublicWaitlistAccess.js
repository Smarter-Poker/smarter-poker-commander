import { useEffect, useState } from 'react';

export default function usePublicWaitlistAccess(venueId, profile) {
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
      let mode = 'desk';
      try {
        const response = await fetch('/api/commander/waitlist/venue/' + encodeURIComponent(room) + '?mobile_access=1', {
          signal: controller.signal, credentials: 'omit', cache: 'no-store',
        });
        const json = response.ok ? await response.json() : null;
        const data = json?.success ? json.data : null;
        if (String(data?.venue_id) === room && ['join', 'view'].includes(data.mobile_waitlist_mode)) {
          mode = data.mobile_waitlist_mode;
        }
      } catch { /* Reconcile from the next successful public read. */ }
      if (!controller.signal.aborted && request === latest) setAccess({ room, mode });
    }
    refresh();
    const timer = setInterval(refresh, 30000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [room]);
  return room && access?.room === room ? access.mode : 'desk';
}
