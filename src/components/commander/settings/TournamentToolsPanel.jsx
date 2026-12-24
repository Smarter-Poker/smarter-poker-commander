/**
 * Tournament Tools: per-room on/off switches for the Wave 3 tournament tools
 * (2026-12-14). Owners and managers flip a tool off in seconds if it misbehaves
 * on a busy night; every other role sees the current state read-only.
 * Saves through PUT /api/commander/tournaments/tool-switches (one key at a time,
 * never erasing other room settings) and tells open screens to update.
 */
import { useEffect, useState } from 'react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, extractErrorMessage, readJson } from '../../../lib/commander/apiShape';
import { getStaffData } from '../../../lib/commander/clientAuth';
import { hasRole, MANAGER_ROLES } from '../../../lib/commander/roleGuard';
import { TOURNAMENT_TOOLS, isToolOn, storedSwitch } from '../../../lib/commander/tournamentToolSwitches';
import { toolUsageLabel } from '../../../lib/commander/toolUsage';
import { primeTournamentToolSwitches } from '../../../hooks/useTournamentToolSwitches';
import { SatinPanel } from '../shared/Satin';
import s from './SettingsPage.module.css';

const USAGE_DAYS = 30;

export default function TournamentToolsPanel() {
  const [switches, setSwitches] = useState({});
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [savingKey, setSavingKey] = useState(null);
  const [status, setStatus] = useState(null);
  const [canEdit, setCanEdit] = useState(false);
  const [usage, setUsage] = useState(null);
  const [openGuide, setOpenGuide] = useState(null);

  // How often this room used each tool (owners and managers; best effort).
  useEffect(() => {
    if (!hasRole(getStaffData(), MANAGER_ROLES)) return undefined;
    let alive = true;
    (async () => {
      try {
        const res = await commanderFetch(`/api/commander/usage?days=${USAGE_DAYS}`);
        const json = await readJson(res);
        if (alive && res.ok && json?.success) setUsage(apiData(json)?.tools || null);
      } catch {
        // usage counts are a nice-to-have; the switches still work
      }
    })();
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    setCanEdit(hasRole(getStaffData(), MANAGER_ROLES));
    let alive = true;
    (async () => {
      try {
        const res = await commanderFetch('/api/commander/tournaments/tool-switches');
        const json = await readJson(res);
        if (!alive) return;
        if (!res.ok || !json?.success) {
          setLoadFailed(true);
        } else {
          setSwitches(apiData(json)?.switches || {});
        }
      } catch {
        if (alive) setLoadFailed(true);
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, []);

  const toggle = async (key) => {
    if (!canEdit || savingKey) return;
    const nextOn = !isToolOn(switches, key);
    const before = switches;
    const optimistic = { ...switches };
    const stored = storedSwitch(key, nextOn);
    if (stored === null) delete optimistic[key]; else optimistic[key] = stored;
    setSwitches(optimistic);
    setSavingKey(key);
    setStatus(null);
    try {
      const res = await commanderFetch('/api/commander/tournaments/tool-switches', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key, enabled: nextOn }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        setSwitches(before);
        setStatus({ type: 'error', text: extractErrorMessage(json?.error, 'Could Not Save The Tool Switch.') });
        return;
      }
      const saved = apiData(json)?.switches || {};
      setSwitches(saved);
      primeTournamentToolSwitches(saved);
      const label = (TOURNAMENT_TOOLS.find((t) => t.key === key) || {}).label || 'Tool';
      setStatus({ type: 'success', text: `${label} Is Now ${nextOn ? 'On' : 'Off'} For This Room.` });
    } catch {
      setSwitches(before);
      setStatus({ type: 'error', text: 'Network Error. The Tool Switch Was Not Saved.' });
    } finally {
      setSavingKey(null);
    }
  };

  return (
    <SatinPanel className="p-4 space-y-2" data-testid="tournament-tools-panel" aria-labelledby="tournament-tools-heading">
      <div>
        <h2 id="tournament-tools-heading" className="text-sm font-bold uppercase tracking-wider text-[#F2F7FF]">Tournament Tools</h2>
        <p className="text-xs text-[#A9BDD1]">
          Switch Off Any Tool That Is Not Working Right For Your Room. It Takes Effect On Every Screen Within A Minute.
          {!canEdit && ' Only Owners And Managers Can Change These.'}
        </p>
      </div>
      {loading && <p className="text-xs text-[#A9BDD1]">Loading Tournament Tools…</p>}
      {!loading && loadFailed && (
        <p className="text-xs text-[#EF4444]" role="alert">Could Not Load Tournament Tools. Every Tool Stays On.</p>
      )}
      {!loading && !loadFailed && TOURNAMENT_TOOLS.map((tool) => {
        const on = isToolOn(switches, tool.key);
        const used = Array.isArray(usage) ? usage.find((u) => u.tool === tool.key) : null;
        const guideOpen = openGuide === tool.key;
        const guideId = `tournament-tool-guide-${tool.key}`;
        return (
          <div key={tool.key}>
          <div className={s.row}>
            <div className={s.rowText}>
              <p className={s.rowLabel}>{tool.label}</p>
              <p className={s.rowHint}>{tool.description}</p>
              {used && (
                <p className={s.rowHint} data-testid={`tournament-tool-usage-${tool.key}`}>{toolUsageLabel(used, USAGE_DAYS)}</p>
              )}
              {Array.isArray(tool.guide) && tool.guide.length > 0 && (
                <button
                  type="button"
                  className="mt-1 min-h-[44px] px-3 text-xs font-semibold text-[#9CC3FF] underline underline-offset-2"
                  aria-expanded={guideOpen}
                  aria-controls={guideId}
                  onClick={() => setOpenGuide(guideOpen ? null : tool.key)}
                  data-testid={`tournament-tool-guide-toggle-${tool.key}`}
                >
                  {guideOpen ? 'Hide How To Use' : 'How To Use'}
                </button>
              )}
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={on}
              aria-label={tool.label}
              disabled={!canEdit || Boolean(savingKey)}
              onClick={() => toggle(tool.key)}
              className={s.switch}
              data-testid={`tournament-tool-${tool.key}`}
            >
              <span className={s.switchTrack} aria-hidden="true">
                <span className={s.switchThumb} />
              </span>
            </button>
          </div>
          {guideOpen && (
            <ol id={guideId} className="list-decimal pl-6 pb-2 space-y-1 text-xs text-[#D7E3F1]" data-testid={guideId}>
              {tool.guide.map((step) => <li key={step}>{step}</li>)}
            </ol>
          )}
          </div>
        );
      })}
      {status && (
        <p className="text-xs" role="status" style={{ color: status.type === 'error' ? '#EF4444' : '#F2F7FF' }}>{status.text}</p>
      )}
    </SatinPanel>
  );
}
