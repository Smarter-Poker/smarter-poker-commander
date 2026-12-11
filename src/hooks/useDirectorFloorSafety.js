import { useCallback, useEffect, useRef, useState } from 'react';
import { getStaffData } from '../lib/commander/clientAuth';
import { isTournamentDirector } from '../lib/commander/tournamentRoles';
import { commanderFetch } from '../lib/commander/commanderFetch';
import { readConfirmationClub } from '../lib/commander/clubConfirmation';

const SNAPSHOT = 'commander_director_seating';
const PENDING = 'commander_director_unconfirmed_';

function read(key) {
  try { return JSON.parse(sessionStorage.getItem(key)); } catch { return null; }
}
function store(key, value) {
  try {
    if (value == null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, JSON.stringify(value));
  } catch { /* Private mode may offer memory only. */ }
}

function currentScope(eventId) {
  const club = readConfirmationClub();
  const staff = getStaffData();
  if (!isTournamentDirector(staff) || (staff.expires_at && Date.parse(staff.expires_at) <= Date.now())) return null;
  return club && eventId ? JSON.stringify([club.key, String(eventId)]) : null;
}

export function useDirectorFloorSafety(eventId) {
  const [offline, setOffline] = useState(false);
  const [snapshot, setSnapshot] = useState(null);
  const [uncertain, setUncertain] = useState(null);
  const scope = useRef(null);
  const inFlight = useRef(false);
  useEffect(() => {
    const key = currentScope(eventId);
    scope.current = key;
    const saved = read(SNAPSHOT);
    setSnapshot(key && saved?.scope === key ? saved : null);
    setUncertain(key ? read(PENDING + key) : null);
    setOffline(!navigator.onLine);
    const checkIdentity = () => {
      if (currentScope(eventId) !== key) {
        scope.current = null;
        setSnapshot(null);
        setUncertain(null);
        setOffline(true);
      }
    };
    window.addEventListener('storage', checkIdentity);
    window.addEventListener('commander:staff-session-refreshed', checkIdentity);
    const lostConnection = () => setOffline(true);
    window.addEventListener('offline', lostConnection);
    return () => {
      scope.current = null;
      window.removeEventListener('storage', checkIdentity);
      window.removeEventListener('commander:staff-session-refreshed', checkIdentity);
      window.removeEventListener('offline', lostConnection);
    };
  }, [eventId]);

  const confirmFloor = useCallback(data => {
    const key = scope.current;
    if (!key || key !== currentScope(eventId) || String(data?.tournament?.id) !== String(eventId) || !Array.isArray(data.tables)) return false;
    const saved = { scope: key, at: Date.now(), name: data.tournament.name, tables: data.tables.map(table => ({
      number: table.table_number,
      seats: (Array.isArray(table.players) ? table.players : []).map(player => ({ seat: player.seat_number, name: player.player_name, chips: player.current_chips }))
    })) };
    store(SNAPSHOT, saved);
    setSnapshot(saved);
    setOffline(!navigator.onLine);
    return true;
  }, [eventId]);

  const forgetFloor = useCallback(() => {
    if (read(SNAPSHOT)?.scope === scope.current) store(SNAPSHOT, null);
    setSnapshot(null);
  }, []);

  const write = async (url, options) => {
    const key = scope.current;
    if (!key || key !== currentScope(eventId) || !navigator.onLine || offline || inFlight.current || uncertain || read(PENDING + key)) {
      throw new Error('Review The Current Floor Before Submitting Another Change.');
    }
    let body;
    try { body = JSON.parse(options.body); } catch { body = {}; }
    const path = url.split('?')[0];
    const entryId = path.match(/\/entries\/([^/]+)\//)?.[1] || body?.entry_id || body?.reentry_of;
    const pending = { action: path.split('/').pop(), at: Date.now(), ticket: entryId ? String(entryId).slice(0, 8).toUpperCase() : null };
    inFlight.current = true;
    store(PENDING + key, pending);
    try {
      const response = await commanderFetch(url, options);
      // A gateway can lose the response after the server has committed.
      // Read the body too: an interrupted 200 response has the same ambiguity.
      const result = await response.clone().json().catch(() => null);
      if (response.status >= 500 || response.status === 408 || (!result || (response.ok && typeof result.success !== 'boolean'))) {
        throw new Error('Change Outcome Unconfirmed');
      }
      store(PENDING + key, null);
      return response;
    } catch (err) {
      if (scope.current === key) setUncertain(pending);
      throw err;
    } finally { inFlight.current = false; }
  };

  const acknowledge = () => {
    if (scope.current === currentScope(eventId) && !inFlight.current) {
      store(PENDING + scope.current, null);
      setUncertain(null);
    }
  };
  return { offline, snapshot, uncertain, confirmFloor, forgetFloor, write, acknowledge };
}
