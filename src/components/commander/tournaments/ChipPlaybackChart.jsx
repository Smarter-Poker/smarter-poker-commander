/**
 * Chip-count Playback (2026-12-08). One line per player from the event's
 * recorded stack changes, with a scrubber that replays the standings at any
 * moment of the event. Data: /api/commander/tournaments/[id]/chip-history,
 * written by the database trigger on every stack change.
 */
import { useEffect, useMemo, useState } from 'react';
import { Activity, Play, Pause } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { stacksAt } from '../../../lib/commander/chipPlaybackView';

const COLORS = [
  'var(--sd-chart-1, #1054AE)',
  'var(--sd-text, #F2F7FF)',
  'var(--sd-chart-2, #1D6AD4)',
  'var(--sd-danger-ink, #EF4444)',
  'var(--sd-chart-3, #2E7BE0)',
  'var(--sd-silver, #BDD0E2)',
  'var(--sd-chart-1, #1054AE)',
  'var(--sd-muted, #9FB3C8)',
  'var(--sd-chart-2, #1D6AD4)',
  'var(--sd-text, #F2F7FF)',
];
const W = 640;
const H = 220;
const PAD = { l: 48, r: 12, t: 10, b: 22 };

function fmtChips(n) {
  const v = Number(n) || 0;
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
  if (v >= 10_000) return `${Math.round(v / 1000)}K`;
  return v.toLocaleString();
}

export default function ChipPlaybackChart({ tournamentId, refreshKey = 0, top = 10, title = 'Chip Count Playback' }) {
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(false);
  const [pos, setPos] = useState(1000);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    if (!tournamentId) return undefined;
    let alive = true;
    commanderFetch(`/api/commander/tournaments/${tournamentId}/chip-history?top=${top}`)
      .then((r) => r.json())
      .then((j) => { if (alive) { if (j && j.success) { setData(j.data); setFailed(false); } else setFailed(true); } })
      .catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, [tournamentId, refreshKey, top]);

  useEffect(() => {
    if (!playing) return undefined;
    const t = setInterval(() => {
      setPos((p) => {
        if (p >= 1000) { setPlaying(false); return 1000; }
        return Math.min(1000, p + 10);
      });
    }, 60);
    return () => clearInterval(t);
  }, [playing]);

  const view = useMemo(() => {
    if (!data || !data.first_at || !data.series || data.series.length === 0) return null;
    const t0 = Date.parse(data.first_at);
    const t1 = Math.max(Date.parse(data.last_at), t0 + 60_000);
    const maxChips = Math.max(1, ...data.series.flatMap((s) => s.points.map((p) => p.chips)));
    const x = (ms) => PAD.l + ((ms - t0) / (t1 - t0)) * (W - PAD.l - PAD.r);
    const y = (c) => H - PAD.b - (c / maxChips) * (H - PAD.t - PAD.b);
    const cursorMs = t0 + ((t1 - t0) * pos) / 1000;
    const lines = data.series.map((s, i) => {
      const pts = s.points.filter((p) => Date.parse(p.at) <= cursorMs);
      let d = '';
      pts.forEach((p, j) => {
        const px = x(Date.parse(p.at)).toFixed(1);
        const py = y(p.chips).toFixed(1);
        if (j === 0) d += `M${px},${py}`;
        else d += `H${px}V${py}`;
      });
      if (pts.length) d += `H${x(cursorMs).toFixed(1)}`;
      return { key: s.entry_id, d, color: COLORS[i % COLORS.length] };
    });
    return { lines, maxChips, cursorMs, x, standings: stacksAt(data.series, cursorMs) };
  }, [data, pos]);

  if (failed || !view) return null;

  return (
    <div className="bg-[#0A1829] border border-[#2A4560] rounded-xl overflow-hidden" data-testid="chip-playback">
      <div className="px-4 py-3 border-b border-[#2A4560] flex items-center justify-between bg-[#132A42]/50">
        <div className="flex items-center gap-2">
          <Activity className="w-4 h-4 text-[#F2F7FF]" />
          <h2 className="text-sm font-bold text-[#F2F7FF]">{title}</h2>
        </div>
        <span className="text-xs text-[#F2F7FF] font-semibold">
          {new Date(view.cursorMs).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
        </span>
      </div>
      <div className="px-2 pt-2">
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto" role="img" aria-label="Chip Counts Over Time">
          <line x1={PAD.l} y1={H - PAD.b} x2={W - PAD.r} y2={H - PAD.b} stroke="var(--sd-chart-grid, #2A4560)" />
          <text x={PAD.l - 6} y={PAD.t + 8} textAnchor="end" fontSize="10" fill="var(--sd-muted, #9FB3C8)">{fmtChips(view.maxChips)}</text>
          <text x={PAD.l - 6} y={H - PAD.b} textAnchor="end" fontSize="10" fill="var(--sd-muted, #9FB3C8)">0</text>
          {view.lines.map((l) => (
            <path key={l.key} d={l.d} fill="none" stroke={l.color} strokeWidth="2" strokeLinejoin="round" />
          ))}
          <line x1={view.x(view.cursorMs)} y1={PAD.t} x2={view.x(view.cursorMs)} y2={H - PAD.b} stroke="var(--sd-border, #445E77)" strokeDasharray="3 3" />
        </svg>
      </div>
      <div className="px-4 pb-2 flex items-center gap-3">
        <button
          type="button"
          onClick={() => { if (pos >= 1000) setPos(0); setPlaying((p) => !p); }}
          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#132A42] border border-[#2A4560] text-xs font-bold text-[#F2F7FF]"
          aria-label={playing ? 'Pause Playback' : 'Play Playback'}
        >
          {playing ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
          {playing ? 'Pause' : 'Play'}
        </button>
        <input
          type="range"
          min="0"
          max="1000"
          value={pos}
          onChange={(e) => { setPlaying(false); setPos(Number(e.target.value)); }}
          className="flex-1"
          aria-label="Playback Position"
        />
      </div>
      <div className="px-4 pb-3 grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-1">
        {view.standings.map((s) => {
          const i = data.series.findIndex((x) => x.entry_id === s.entry_id);
          return (
            <div key={s.entry_id} className="flex items-center justify-between text-xs">
              <span className="flex items-center gap-1.5 text-[#F2F7FF] truncate">
                <span className="inline-block w-2 h-2 rounded-full" style={{ background: COLORS[i % COLORS.length] }} />
                {s.name}
              </span>
              <span className="text-[#F2F7FF] font-semibold">{s.chips.toLocaleString()}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
