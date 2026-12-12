/**
 * useClubSwitchFollow - a floor page follows a club switch made in another
 * tab (2026-12-11, floor resilience).
 *
 * The club switcher re-mints `commander_staff` for the new venue. Another
 * open tab sees that as a `storage` event (and the same tab sees
 * 'commander:staff-session-refreshed'). Floor pages read their venue once at
 * mount, so before this hook a second tab kept showing and acting on the old
 * club's tables with the new club's session.
 *
 * The page reloads its route when the signed-in venue changes: every
 * selection, open drawer and half-typed form belonged to the old club, so a
 * clean load is the only safe state. The new club's name is parked in
 * sessionStorage and shown after the reload as "Switched To <Club>".
 * A sign-out (no staff session) is left to CommanderLayout.
 *
 * CommanderPowerHost (mounted by _app on every staff route, lazily, so no
 * floor page pays first-load bytes for it) runs this hook on FLOOR_ROUTES and
 * shows the notice. Everywhere else it keeps sending a club switch to the
 * dashboard.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  purgeOfflineIndexedDB,
  purgeSensitiveOperatorStorageSync,
  purgeServiceWorkerCaches,
} from '../commanderLogout';

export const CLUB_SWITCH_NOTICE_KEY = 'commander_club_switch_notice';
export const STAFF_KEY = 'commander_staff';

/** Floor pages that stay where they are and reload for the new club. */
export const FLOOR_ROUTES = new Set([
  '/commander/tables',
  '/commander/dealer-rotation',
  '/commander/floor-calls',
  '/commander/floor',
  '/commander/open-game',
  '/commander/table-tablets',
  '/commander/table-assignments',
  '/commander/must-move',
]);

export function isFloorRoute(pathname) {
  return FLOOR_ROUTES.has(String(pathname || '').split('?')[0]);
}

function venueKey(id) {
  return id === null || id === undefined || id === '' ? '' : String(id);
}

/** The venue the stored staff session names now, or null when there is none. */
export function readStaffVenue(raw) {
  if (!raw) return null;
  try {
    const staff = JSON.parse(raw);
    const id = venueKey(staff?.venue_id);
    if (!id) return null;
    return { id, name: typeof staff.venue_name === 'string' ? staff.venue_name.trim() : '' };
  } catch {
    return null;
  }
}

/**
 * Pure decision: given the venue the page is showing and the staff session as
 * stored now, the new venue when the club changed, else null.
 */
export function detectClubSwitch(pageVenueId, storedStaffRaw) {
  const page = venueKey(pageVenueId);
  if (!page) return null;
  const now = readStaffVenue(storedStaffRaw);
  if (!now || now.id === page) return null;
  return now;
}

/** Only storage events for the staff key (or a full clear) can switch the club. */
export function isStaffStorageEvent(event) {
  if (!event) return false;
  if (event.type !== 'storage') return true;
  return event.key === null || event.key === STAFF_KEY;
}

export function clubSwitchNotice(name) {
  const clean = String(name || '').trim();
  return clean ? `Switched To ${clean}` : 'Switched To Another Club';
}

function storageGet(storage, key) {
  try { return storage?.getItem(key) ?? null; } catch { return null; }
}

export default function useClubSwitchFollow(venueId, {
  reload = () => window.location.reload(),
  readStaff = () => storageGet(window.localStorage, STAFF_KEY),
} = {}) {
  const [notice, setNotice] = useState(null);
  const venueRef = useRef(venueId);
  venueRef.current = venueId;
  // The venue a reload is already under way for; a renew event that follows
  // the switch must not reload a second time.
  const followingRef = useRef(null);
  const reloadRef = useRef(reload);
  reloadRef.current = reload;
  const readRef = useRef(readStaff);
  readRef.current = readStaff;

  // Show the notice parked by the reload that brought this page here. It
  // stays parked until dismissed, so the page's loaded view (a second mount
  // after the loading view) still shows it.
  useEffect(() => {
    const parked = storageGet(window.sessionStorage, CLUB_SWITCH_NOTICE_KEY);
    if (parked) setNotice(parked);
  }, []);

  useEffect(() => {
    const onChange = (event) => {
      if (!isStaffStorageEvent(event)) return;
      const next = detectClubSwitch(venueRef.current, readRef.current());
      if (!next || followingRef.current === next.id) return;
      followingRef.current = next.id;
      const text = clubSwitchNotice(next.name);
      try { window.sessionStorage.setItem(CLUB_SWITCH_NOTICE_KEY, text); } catch { /* private mode */ }
      purgeSensitiveOperatorStorageSync({ preserveReturnUrl: true, preserveClubSwitchNotice: true });
      void Promise.allSettled([purgeOfflineIndexedDB(), purgeServiceWorkerCaches()]);
      setNotice(text);
      reloadRef.current();
    };
    window.addEventListener('storage', onChange);
    window.addEventListener('commander:staff-session-refreshed', onChange);
    return () => {
      window.removeEventListener('storage', onChange);
      window.removeEventListener('commander:staff-session-refreshed', onChange);
    };
  }, []);

  const dismiss = useCallback(() => {
    try { window.sessionStorage.removeItem(CLUB_SWITCH_NOTICE_KEY); } catch { /* private mode */ }
    setNotice(null);
  }, []);
  return { notice, dismiss };
}
