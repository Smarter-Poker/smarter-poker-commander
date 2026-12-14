/**
 * useTournamentToolSwitches - which Wave 3 tournament tools are on for the
 * signed-in staff member's room (2026-12-14).
 *
 *   const tools = useTournamentToolSwitches();
 *   {tools.isOn('restart_gate') && <RestartGatePanel />}
 *
 * Every tool reads as ON until the room's switches load (and if they cannot be
 * read), so a slow or failed read never hides a tool a room relies on. Saving a
 * switch in Tournament Settings fires TOOL_SWITCHES_EVENT so open screens update.
 */
import { useCallback, useEffect, useState } from 'react';
import { commanderFetch } from '../lib/commander/commanderFetch';
import { apiData, readJson } from '../lib/commander/apiShape';
import { isToolOn, normalizeToolSwitches } from '../lib/commander/tournamentToolSwitches';

export const TOOL_SWITCHES_EVENT = 'commander:tournament-tools-updated';
const TTL_MS = 60 * 1000;
let cache = { at: 0, switches: null, pending: null };

export function primeTournamentToolSwitches(switches) {
  cache = { at: Date.now(), switches: normalizeToolSwitches(switches), pending: null };
  if (typeof window !== 'undefined') {
    try { window.dispatchEvent(new CustomEvent(TOOL_SWITCHES_EVENT, { detail: cache.switches })); } catch { /* old browsers */ }
  }
}

async function loadSwitches(force = false) {
  if (!force && cache.switches && Date.now() - cache.at < TTL_MS) return cache.switches;
  if (!force && cache.pending) return cache.pending;
  cache.pending = (async () => {
    try {
      const res = await commanderFetch('/api/commander/tournaments/tool-switches');
      const json = await readJson(res);
      if (!res.ok || !json?.success) return cache.switches || {};
      const next = normalizeToolSwitches(apiData(json)?.switches);
      cache = { at: Date.now(), switches: next, pending: null };
      return next;
    } catch {
      return cache.switches || {};
    } finally {
      cache.pending = null;
    }
  })();
  return cache.pending;
}

export default function useTournamentToolSwitches({ enabled = true } = {}) {
  const [switches, setSwitches] = useState({});
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (!enabled) return undefined;
    let alive = true;
    loadSwitches().then((s) => { if (alive) { setSwitches(s || {}); setLoaded(true); } });
    const onUpdate = (e) => { if (alive) setSwitches(normalizeToolSwitches(e?.detail)); };
    window.addEventListener(TOOL_SWITCHES_EVENT, onUpdate);
    return () => { alive = false; window.removeEventListener(TOOL_SWITCHES_EVENT, onUpdate); };
  }, [enabled]);

  const isOn = useCallback((key) => isToolOn(switches, key), [switches]);
  const reload = useCallback(async () => {
    const s = await loadSwitches(true);
    setSwitches(s || {});
    setLoaded(true);
    return s;
  }, []);

  return { switches, isOn, loaded, reload };
}
