/**
 * ClubSwitchNotice - "Switched To <Club>" after another tab switched the club
 * and a floor page reloaded for it (src/lib/commander/useClubSwitchFollow.js).
 * Rendered by CommanderPowerHost; same palette as LoadError, message in text.
 */
import { useEffect } from 'react';

export default function ClubSwitchNotice({ notice, onDone, durationMs = 6000 }) {
  useEffect(() => {
    if (!notice || !onDone) return undefined;
    const id = setTimeout(onDone, durationMs);
    return () => clearTimeout(id);
  }, [notice, onDone, durationMs]);
  if (!notice) return null;
  return (
    <div
      role="status"
      data-club-switch-notice=""
      className="fixed top-20 left-1/2 -translate-x-1/2 z-[75] max-w-[92vw] px-4 py-3 bg-[#0A1829] border border-[#1981EC] rounded-lg text-sm font-semibold text-[#F2F7FF] shadow-2xl print:hidden"
    >
      {notice}
    </div>
  );
}
