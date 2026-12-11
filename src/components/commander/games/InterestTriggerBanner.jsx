/**
 * Player-Driven Interest List ("Request A Game" Crowd-Trigger) Banner
 * Lazy-loaded inside /commander/open-game via next/dynamic({ ssr: false }).
 */
import { useState, useEffect, useCallback } from 'react';
import { Flame, Play, Users, Loader2, RefreshCw } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData } from '../../../lib/commander/apiShape';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';

export default function InterestTriggerBanner({ onGameLaunched }) {
  const [groups, setGroups] = useState([]);
  const [idleTables, setIdleTables] = useState([]);
  const [loading, setLoading] = useState(true);
  const [launchingKey, setLaunchingKey] = useState(null);
  const [statusMsg, setStatusMsg] = useState(null);

  const loadTriggers = useCallback(async () => {
    setLoading(true);
    try {
      const res = await commanderFetch('/api/commander/games/interest-trigger');
      const json = await res.json().catch(() => ({}));
      if (res.ok && json?.success) {
        const d = apiData(json) || {};
        setGroups(Array.isArray(d.groups) ? d.groups : []);
        setIdleTables(Array.isArray(d.idle_tables) ? d.idle_tables : []);
      }
    } catch {
      // non-blocking banner
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadTriggers();
  }, [loadTriggers]);

  const handleLaunch = async (group) => {
    setLaunchingKey(group.key);
    setStatusMsg(null);
    try {
      const res = await commanderFetch('/api/commander/games/interest-trigger', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          game_type: group.game_type,
          stakes: group.stakes,
          table_id: idleTables[0]?.id || undefined,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.success) {
        setStatusMsg({ type: 'error', text: json?.error?.message || 'Could Not Launch Requested Game' });
        return;
      }
      const d = apiData(json) || {};
      setStatusMsg({
        type: 'success',
        text: `Launched ${group.label} On Table ${d.table_number || ''} And Notified ${d.called_count || 0} Players`,
      });
      broadcastChange('games');
      broadcastChange('waitlist');
      await loadTriggers();
      if (typeof onGameLaunched === 'function') onGameLaunched(d);
    } catch {
      setStatusMsg({ type: 'error', text: 'Connection Error Launching Requested Game' });
    } finally {
      setLaunchingKey(null);
    }
  };

  if (loading && groups.length === 0) return null;
  if (groups.length === 0) return null;

  const readyGroups = groups.filter((g) => g.ready_to_launch);
  const displayGroups = readyGroups.length > 0 ? readyGroups : groups.slice(0, 3);

  return (
    <section className="rounded-2xl bg-[#0A1829] border border-[#22D3EE]/50 p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-[#22D3EE]/15 flex items-center justify-center">
            <Flame className="w-4 h-4 text-[#22D3EE]" />
          </div>
          <div>
            <h2 className="text-sm font-bold text-white">Player Interest Crowd-Triggers</h2>
            <p className="text-xs text-[#BDD0E2]">
              One-Click Launch When Waiting Players Hit Threshold
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={loadTriggers}
          className="px-3 py-1.5 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-semibold text-[#86DAFF] flex items-center gap-1.5"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Refresh
        </button>
      </div>

      {statusMsg && (
        <div
          className={`rounded-xl px-3 py-2 text-xs font-semibold border ${
            statusMsg.type === 'success'
              ? 'bg-[#0C55C0]/15 border-[#5AA9FF]/40 text-[#5AA9FF]'
              : 'bg-[#2A0A0A] border-[#EF4444]/40 text-[#EF4444]'
          }`}
        >
          {statusMsg.text}
        </div>
      )}

      <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
        {displayGroups.map((group) => {
          const isLaunching = launchingKey === group.key;
          return (
            <div
              key={group.key}
              className={`rounded-xl p-3.5 bg-[#040D18] border flex flex-col justify-between gap-3 ${
                group.ready_to_launch
                  ? 'border-[#5AA9FF] shadow-lg shadow-[#5AA9FF]/10'
                  : 'border-[#2A4560]'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="text-sm font-bold text-white">{group.label}</p>
                  <p className="text-xs text-[#9FB3C8] flex items-center gap-1 mt-0.5">
                    <Users className="w-3.5 h-3.5 text-[#86DAFF]" />
                    {group.count} Interested ({group.checked_in_count} Checked In)
                  </p>
                </div>
                <span
                  className={`px-2 py-0.5 rounded-full text-xs font-bold ${
                    group.ready_to_launch
                      ? 'bg-[#0C55C0]/20 text-[#5AA9FF] border border-[#5AA9FF]/50 animate-pulse'
                      : 'bg-[#1981EC]/15 text-[#86DAFF] border border-[#1981EC]/40'
                  }`}
                >
                  {group.ready_to_launch ? 'Ready To Launch' : `Need ${group.players_needed} More`}
                </span>
              </div>

              <button
                type="button"
                onClick={() => handleLaunch(group)}
                disabled={isLaunching || idleTables.length === 0}
                className="w-full py-2 px-3 rounded-lg bg-[#0C55C0] hover:bg-[#285681] text-white text-xs font-bold flex items-center justify-center gap-1.5 disabled:opacity-50"
              >
                {isLaunching ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                {idleTables.length > 0 ? 'Launch & Notify Players' : 'No Open Cash Table'}
              </button>
            </div>
          );
        })}
      </div>
    </section>
  );
}
