/**
 * League Season Console (2026-12-13, leagues phase 2)
 *
 * The tournament director's whole season in one place, opened from a league
 * card on /commander/leagues:
 *   Standings    cut line, movement arrows, CLINCHED, dues, teams, titles,
 *                player breakdown drawer, audited adjustments, merges
 *   Events       scored events with include / exclude and 1.5x / 2x / 3x
 *                majors, plus the one-click season schedule generator
 *   Players      roster, opt-in enrollment, teams, dues at the cage with a
 *                receipt, starting-standings CSV import, adjustment voids
 *   Championship qualifiers seated in the Final by snake seeding or a draw
 *   Season       awards, team board, turnout insights, prize ladder paid
 *                through the cage, Hall of Fame archive, rules poster,
 *                weekly recap card, website embed, rules lock
 *   Audit        every change, who made it, before and after
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowUp, ArrowDown, Minus, Lock, Unlock, Printer, Image as ImageIcon, Code, Trophy,
  Users, Calendar, ShieldCheck, History, Crown, Loader2, X, Download, AlertTriangle,
  CheckCircle2, XCircle, Send,
} from 'lucide-react';
import { SatinButton, SatinChip, SatinDialog, SatinPanel } from '../shared/Satin';
import { SatinInput, SatinSelect, SatinTextarea } from '../shared/SatinForms';
import { useConfirmAction } from '../shared/ConfirmModal';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, apiFailed, readJson } from '../../../lib/commander/apiShape';
import { parseLeagueConfig, EVENT_MULTIPLIERS, computeLockedRulesDigest } from '../../../lib/commander/leagueConfig';
import { zonedTimeToDate } from '../../../lib/commander/businessDate';
import { weeklyOccurrences, skipDateSet } from '../../../lib/commander/weeklySchedule';
import { formatMoney, duesReceiptPayload, championshipEventsUrl } from '../../../lib/commander/seasonUi';
import { parseStandingsCsv } from '../../../lib/commander/leagueCsv';
import { drawLeagueRecapCard } from '../../../lib/commander/leagueRecapCard';
import usePromoIdExpiredStop, { idOverridePayload } from '../promotions/usePromoIdExpiredStop';
import usePromoW9TinGate, { isW9TinRequiredStop, w9GatePayload } from '../../../lib/commander/usePromoW9TinGate';
import { isIdExpiredStop } from '../cashier/expiredIdStopClient';

const TABS = [
  { id: 'standings', label: 'Standings', icon: Trophy },
  { id: 'events', label: 'Events', icon: Calendar },
  { id: 'players', label: 'Players', icon: Users },
  { id: 'championship', label: 'Championship', icon: Crown },
  { id: 'season', label: 'Season', icon: ShieldCheck },
  { id: 'integrity', label: 'Integrity', icon: AlertTriangle },
  { id: 'audit', label: 'Audit', icon: History },
];

function errText(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string') return json.error;
  return json.error?.message || fallback;
}

// One money format for the console: two decimals whenever there are cents.
const money = formatMoney;

function Movement({ delta }) {
  if (delta === null || delta === undefined) return <span className="text-[#5E7591] w-10 inline-flex justify-center"><Minus className="w-3 h-3" aria-label="No Change" /></span>;
  if (delta > 0) return <span className="text-[#F2F7FF] text-xs font-bold w-10 inline-flex items-center justify-center gap-0.5"><ArrowUp className="w-3 h-3" aria-hidden="true" />{delta}</span>;
  if (delta < 0) return <span className="text-[#F87171] text-xs font-bold w-10 inline-flex items-center justify-center gap-0.5"><ArrowDown className="w-3 h-3" aria-hidden="true" />{Math.abs(delta)}</span>;
  return <span className="text-[#5E7591] w-10 inline-flex justify-center"><Minus className="w-3 h-3" aria-label="No Change" /></span>;
}

function Badge({ children, tone = 'blue' }) {
  const tones = {
    blue: 'bg-[#1054AE]/25 border-[#1054AE]/50 text-[#F2F7FF]',
    green: 'bg-[#285681]/40 border-[#1054AE]/50 text-[#F2F7FF]',
    amber: 'bg-[#0C55C0]/30 border-[#F2F7FF]/40 text-[#F2F7FF]',
    grey: 'bg-[#1B3753] border-[#36506E] text-[#BDD0E2]',
    danger: 'bg-[#DC2626]/20 border-[#DC2626]/60 text-[#F2F7FF]',
  };
  return <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase border ${tones[tone] || tones.blue}`}>{children}</span>;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getStandingDivision(s) {
  const raw = String(s?.division || '').trim().toLowerCase();
  if (raw === 'championship') return 'Championship';
  if (raw === 'silver' || s?.silver_qualified) return 'Silver';
  if (raw === 'wildcard' || s?.wildcard_qualified) return 'Wildcard';
  return null;
}

function getStandingStreakBadges(s, cfg) {
  const badges = [];
  const add = (label) => {
    if (label && !badges.includes(label)) badges.push(label);
  };
  for (const b of asArray(s?.streak_badges || s?.badges)) {
    add(typeof b === 'string' ? b : b?.label);
  }
  if (s?.ironman || s?.is_ironman) add('Ironman');
  if (s?.ft_machine || s?.is_ft_machine) add('FT Machine');
  if (s?.bounty_hunter || s?.is_bounty_hunter) add('Bounty Hunter');
  if (
    s?.defending_champion
    || s?.is_defending_champion
    || (cfg?.defending_champion_key && cfg.defending_champion_key === s?.player_key)
  ) {
    add('Defending Champ');
  }
  return badges;
}

export default function LeagueSeasonConsole({ league, leagues = [], staff, timeZone, onClose, onChanged, onTemplateSaved, showToast, confirm: confirmProp }) {
  const { requestConfirm, ConfirmDialog } = useConfirmAction();
  const askConfirm = confirmProp || requestConfirm;
  const [tab, setTab] = useState('standings');
  const [board, setBoard] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  // Bumped after every board load and every saved action, so panels that read
  // their own views (breakdown, checklist, revenue, insights, no-shows) reload.
  const [revision, setRevision] = useState(0);
  const bump = useCallback(() => setRevision(n => n + 1), []);
  const cfg = useMemo(() => parseLeagueConfig(league?.scoring_system), [league?.scoring_system]);
  const role = String(staff?.role || '').toLowerCase();
  const isManager = ['owner', 'manager', 'admin'].includes(role);

  const loadBoard = useCallback(async (recalculate = false) => {
    setLoading(true);
    setError(null);
    try {
      const res = await commanderFetch(`/api/commander/leagues/${league.id}/standings?limit=1000${recalculate ? '&recalculate=1' : ''}`);
      const json = await readJson(res);
      if (apiFailed(res, json)) { setError(errText(json, 'Could Not Load Standings')); return; }
      setBoard(apiData(json));
      bump();
    } catch {
      setError('Could Not Load Standings');
    } finally {
      setLoading(false);
    }
  }, [league.id, bump]);

  useEffect(() => { loadBoard(); }, [loadBoard]);

  const act = useCallback(async (payload, { success, reload = true, quietError = false } = {}) => {
    setBusy(true);
    try {
      const res = await commanderFetch(`/api/commander/leagues/${league.id}/season`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        if (!quietError && !isIdExpiredStop(json) && !isW9TinRequiredStop(json)) {
          showToast?.('error', errText(json, 'That Change Did Not Save'));
        }
        return { ok: false, json };
      }
      if (success) showToast?.('success', success);
      if (reload) await loadBoard();
      else bump();
      onChanged?.();
      return { ok: true, data: apiData(json) };
    } catch {
      if (!quietError) showToast?.('error', 'That Change Did Not Save');
      return { ok: false };
    } finally {
      setBusy(false);
    }
  }, [league.id, loadBoard, bump, onChanged, showToast]);

  const view = useCallback(async (name, extra = '') => {
    const res = await commanderFetch(`/api/commander/leagues/${league.id}/season?view=${name}${extra}`);
    const json = await readJson(res);
    if (apiFailed(res, json)) throw new Error(errText(json, 'Could Not Load'));
    return apiData(json);
  }, [league.id]);

  return (
    <SatinDialog id="league-season-console" onDismiss={onClose} label={`${league.name} Season Console`} sheetClassName="w-full max-w-5xl max-h-[92vh] overflow-y-auto">
      <div className="p-4 sm:p-5 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-white flex items-center gap-2">
              {league.name}
              {cfg.rules_locked && <Badge tone="amber"><span className="inline-flex items-center gap-1"><Lock className="w-3 h-3" aria-hidden="true" />Rules Locked</span></Badge>}
            </h2>
            <p className="text-xs text-[#9FB3C8]">
              {league.season ? `${league.season} · ` : ''}
              {board?.summary ? `${board.summary.total_events} Of ${board.summary.planned_events} Events · ${board.summary.total_players} Players · Pool ${money(board.summary.prize_pool)}` : error ? 'Season Did Not Load' : 'Loading Season'}
            </p>
          </div>
          <SatinButton variant="ghost" size="sm" onClick={onClose} aria-label="Close Season Console"><X className="w-4 h-4" /></SatinButton>
        </div>

        <div className="flex gap-2 flex-wrap" role="tablist" aria-label="Season Console Sections">
          {TABS.map(t => (
            <SatinChip key={t.id} selected={tab === t.id} onClick={() => setTab(t.id)} role="tab" aria-selected={tab === t.id}>
              <span className="inline-flex items-center gap-1.5"><t.icon className="w-3.5 h-3.5" aria-hidden="true" />{t.label}</span>
            </SatinChip>
          ))}
        </div>

        {error && (
          <div className="flex items-center gap-3 flex-wrap" role="alert">
            <p className="text-sm text-[#F87171]">{error}</p>
            <SatinButton size="sm" disabled={loading} onClick={() => loadBoard()}>{loading ? 'Retrying...' : 'Retry'}</SatinButton>
          </div>
        )}
        {loading && !board ? (
          <div className="p-8 flex justify-center"><Loader2 className="w-6 h-6 animate-spin text-[#F2F7FF]" aria-label="Loading" /></div>
        ) : board ? (
          <>
            {tab === 'standings' && <StandingsTab board={board} revision={revision} cfg={cfg} act={act} busy={busy} view={view} isManager={isManager} onRecalculate={() => loadBoard(true)} otherLeagues={leagues.filter(l => l.id !== league.id && l.status === 'active')} />}
            {tab === 'events' && <EventsTab league={league} cfg={cfg} act={act} busy={busy} view={view} staff={staff} timeZone={timeZone} showToast={showToast} />}
            {tab === 'players' && <PlayersTab league={league} staff={staff} cfg={cfg} board={board} act={act} busy={busy} view={view} isManager={isManager} askConfirm={askConfirm} showToast={showToast} />}
            {tab === 'championship' && <ChampionshipTab league={league} cfg={cfg} board={board} revision={revision} act={act} busy={busy} staff={staff} />}
            {tab === 'season' && <SeasonTab league={league} cfg={cfg} board={board} revision={revision} act={act} busy={busy} view={view} isManager={isManager} askConfirm={askConfirm} showToast={showToast} staff={staff} onTemplateSaved={onTemplateSaved} />}
            {tab === 'integrity' && <IntegrityTab league={league} cfg={cfg} board={board} act={act} busy={busy} view={view} isManager={isManager} askConfirm={askConfirm} />}
            {tab === 'audit' && <AuditTab view={view} />}
          </>
        ) : null}
      </div>
      {!confirmProp && <ConfirmDialog />}
    </SatinDialog>
  );
}

// ───────────────────────────────────────────────────────── Standings ──

function StandingsTab({ board, revision, cfg, act, busy, view, isManager, onRecalculate, otherLeagues = [] }) {
  const [openKey, setOpenKey] = useState(null);
  const [integrity, setIntegrity] = useState(null);
  const [health, setHealth] = useState(null);
  const [bubbleWatch, setBubbleWatch] = useState(null);
  const loadIntegrity = useCallback(() => {
    view('integrity').then(setIntegrity).catch(() => setIntegrity(null));
  }, [view]);
  useEffect(() => {
    loadIntegrity();
    view('health').then(setHealth).catch(() => setHealth(null));
    view('bubble_watch').then(setBubbleWatch).catch(() => setBubbleWatch(null));
  }, [loadIntegrity, view, revision]);
  const integrityIssues = asArray(integrity?.issues);
  const rows = board.standings || [];
  const cutRank = board.summary?.cut_line_rank || null;
  const open = rows.find(r => r.player_key === openKey) || null;
  return (
    <div className="space-y-3">
      {health && (health.race_competitiveness !== undefined || health.dues_collection_pct !== undefined || health.repeat_retention_pct !== undefined) && (
        <SatinPanel depth="inset" className="p-3 space-y-2" data-testid="league-season-health">
          <p className="text-xs font-semibold text-[#BDD0E2] uppercase">Owner Season Health</p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <div className="p-2 rounded bg-[#0D192E] border border-[#1B3753]">
              <p className="text-[10px] uppercase font-semibold text-[#9FB3C8]">Race Competitiveness</p>
              <p className="text-sm font-bold text-[#F2F7FF] mt-0.5">{health.race_competitiveness || 'Balanced'}</p>
              {health.leader_gap !== undefined && health.leader_gap !== null && (
                <p className="text-[11px] text-[#9FB3C8]">Leader Gap: {health.leader_gap} Pts</p>
              )}
            </div>
            <div className="p-2 rounded bg-[#0D192E] border border-[#1B3753]">
              <p className="text-[10px] uppercase font-semibold text-[#9FB3C8]">Dues Collection</p>
              <p className="text-sm font-bold text-[#F2F7FF] mt-0.5">{Number(health.dues_collection_pct || 0)}%</p>
              <p className="text-[11px] text-[#9FB3C8]">{Number(health.dues_paid_count || 0)} Of {Number(health.enrolled_count || 0)} Paid</p>
            </div>
            <div className="p-2 rounded bg-[#0D192E] border border-[#1B3753]">
              <p className="text-[10px] uppercase font-semibold text-[#9FB3C8]">Repeat Retention</p>
              <p className="text-sm font-bold text-[#F2F7FF] mt-0.5">{Number(health.repeat_retention_pct || 0)}%</p>
              <p className="text-[11px] text-[#9FB3C8]">{Number(health.one_and_done_count || 0)} One-And-Done</p>
            </div>
          </div>
        </SatinPanel>
      )}
      {bubbleWatch && (asArray(bubbleWatch.top_climbers).length > 0 || asArray(bubbleWatch.bubble_players).length > 0 || asArray(bubbleWatch.newly_clinched).length > 0) && (
        <SatinPanel depth="inset" className="p-3 space-y-2" data-testid="league-bubble-watch">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <p className="text-xs font-semibold text-[#BDD0E2] uppercase">Biggest Movers &amp; Bubble Watch</p>
            {bubbleWatch.leader?.player_name && (
              <span className="text-[11px] text-[#F2F7FF] font-semibold">
                Leader: {bubbleWatch.leader.player_name} ({bubbleWatch.leader.points} Pts)
              </span>
            )}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {asArray(bubbleWatch.top_climbers).length > 0 && (
              <div className="p-2 rounded bg-[#0D192E] border border-[#1B3753] space-y-1">
                <p className="text-[10px] uppercase font-semibold text-[#9FB3C8]">Top Climbers</p>
                {asArray(bubbleWatch.top_climbers).slice(0, 4).map((c) => (
                  <p key={`${c.rank}-${c.player_name}`} className="text-xs text-[#F2F7FF] flex justify-between gap-2">
                    <span>#{c.rank} {c.player_name}</span>
                    <span className="font-bold">Up {c.rank_delta}</span>
                  </p>
                ))}
              </div>
            )}
            {asArray(bubbleWatch.bubble_players).length > 0 && (
              <div className="p-2 rounded bg-[#0D192E] border border-[#1B3753] space-y-1">
                <p className="text-[10px] uppercase font-semibold text-[#9FB3C8]">Bubble Players</p>
                {asArray(bubbleWatch.bubble_players).slice(0, 4).map((b) => (
                  <p key={`${b.rank}-${b.player_name}`} className="text-xs text-[#F2F7FF] flex justify-between gap-2">
                    <span>#{b.rank} {b.player_name}</span>
                    <span className="text-[#BDD0E2]">{b.qualified ? 'On Cut Line' : `${b.points_from_cut} Pts Back`}</span>
                  </p>
                ))}
              </div>
            )}
          </div>
          {asArray(bubbleWatch.newly_clinched).length > 0 && (
            <p className="text-[11px] text-[#BDD0E2]">
              Newly Clinched: {asArray(bubbleWatch.newly_clinched).map((p) => `#${p.rank} ${p.player_name}`).join(' · ')}
            </p>
          )}
        </SatinPanel>
      )}
      {integrityIssues.length > 0 && (
        <SatinPanel
          depth="raised"
          data-testid="league-integrity-banner"
          className="p-3 border border-[#DC2626]/60 bg-[#0A1829] space-y-2"
        >
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <p className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF] flex items-center gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 text-[#DC2626]" aria-hidden="true" />
              Integrity Check ({integrityIssues.length} {integrityIssues.length === 1 ? 'Issue' : 'Issues'})
            </p>
            {integrity?.checked_at && (
              <span className="text-[11px] text-[#9FB3C8]">
                Checked {new Date(integrity.checked_at).toLocaleTimeString()}
              </span>
            )}
          </div>
          <div className="space-y-1.5">
            {integrityIssues.map((issue) => (
              <div
                key={issue.id || `${issue.type}-${issue.summary}`}
                className="flex items-center justify-between gap-2 flex-wrap px-2.5 py-2 rounded bg-[#0D192E] border border-[#1B3753] text-xs"
              >
                <div className="flex items-center gap-2 min-w-0 flex-1">
                  <Badge tone={issue.severity === 'high' || issue.severity === 'critical' ? 'danger' : 'amber'}>
                    {issue.severity || 'Alert'}
                  </Badge>
                  <span className="text-[#F2F7FF]">{issue.summary}</span>
                </div>
                {issue.type === 'duplicate_player' && issue.source_key && issue.target_key && (
                  <SatinButton
                    size="sm"
                    variant="primary"
                    disabled={busy}
                    onClick={async () => {
                      const r = await act(
                        {
                          action: 'merge_duplicate_alias',
                          source_key: issue.source_key,
                          target_key: issue.target_key,
                        },
                        { success: 'Duplicate Alias Merged' }
                      );
                      if (r.ok) loadIntegrity();
                    }}
                  >
                    Merge Alias
                  </SatinButton>
                )}
              </div>
            ))}
          </div>
        </SatinPanel>
      )}
      <div className="flex items-center justify-between flex-wrap gap-2">
        <p className="text-xs text-[#9FB3C8]">
          {cfg.championship_enabled && cutRank ? `Cut Line: Top ${cutRank} Qualify For ${cfg.championship_name} · ${board.summary.clinched_count} Clinched · ${board.summary.events_remaining} Events Left` : `${rows.length} Players`}
        </p>
        <SatinButton size="sm" onClick={onRecalculate} disabled={busy}>Recalculate From Events</SatinButton>
      </div>
      {board.summary?.sync_error && <p className="text-xs text-[#F2F7FF]">{board.summary.sync_error}</p>}
      {rows.length === 0 ? (
        <SatinPanel depth="inset" className="p-4 text-sm text-[#9FB3C8] text-center">No Standings Yet. Finished Tournaments In This Season Score Automatically.</SatinPanel>
      ) : (
        <div className="space-y-1">
          {rows.map(s => {
            const divisionLabel = getStandingDivision(s);
            const streakBadges = getStandingStreakBadges(s, cfg);
            return (
            <div key={s.player_key}>
              <SatinButton
                variant="card"
                className="w-full text-left px-3 py-2 flex items-center gap-2 text-sm"
                onClick={() => setOpenKey(openKey === s.player_key ? null : s.player_key)}
                aria-expanded={openKey === s.player_key}
              >
                <span className="font-bold text-white w-8">{s.rank}</span>
                <Movement delta={s.rank_delta} />
                <span className="flex-1 min-w-0">
                  <span className="font-medium text-white">{s.player_name || 'Player'}</span>
                  <span className="ml-2 inline-flex gap-1 flex-wrap align-middle">
                    {s.clinched && <Badge tone="green">Clinched</Badge>}
                    {!s.clinched && s.qualified && <Badge>Qualified</Badge>}
                    {!s.qualified && s.semi_final_qualified && <Badge tone="grey">Semi-Final</Badge>}
                    {divisionLabel && <Badge tone={divisionLabel === 'Championship' ? 'blue' : 'grey'}>{divisionLabel}</Badge>}
                    {streakBadges.map((b) => <Badge key={b} tone="amber">{b}</Badge>)}
                    {s.dues_paid === true && <Badge tone="grey">Paid</Badge>}
                    {cfg.season_dues > 0 && s.dues_paid === false && <Badge tone="amber">Dues Unpaid</Badge>}
                    {s.team_name && <Badge tone="grey">{s.team_name}</Badge>}
                    {s.titles > 0 && <Badge tone="amber">{s.titles}x Champion</Badge>}
                  </span>
                  <span className="block text-[11px] text-[#9FB3C8]">
                    {s.events_played} Events · {s.wins} Wins · {s.cashes} ITM · {s.knockouts} KOs · {s.final_tables} Final Tables
                    {s.points_from_cut ? ` · ${s.points_from_cut} Pts From Cut Line` : ''}
                  </span>
                </span>
                <span className="font-bold text-[#F2F7FF] whitespace-nowrap">{s.points} Pts</span>
              </SatinButton>
              {cutRank && s.rank === cutRank && rows.length > cutRank && (
                <div className="my-1 flex items-center gap-2" role="separator" aria-label="Championship Cut Line">
                  <div className="h-px flex-1 bg-[#1054AE]" />
                  <span className="text-[10px] font-bold uppercase text-[#F2F7FF]">Championship Cut Line</span>
                  <div className="h-px flex-1 bg-[#1054AE]" />
                </div>
              )}
              {openKey === s.player_key && open && (
                <PlayerDrawer player={open} revision={revision} rows={rows} act={act} busy={busy} view={view} isManager={isManager} otherLeagues={otherLeagues} />
              )}
            </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function PlayerDrawer({ player, revision, rows, act, busy, view, isManager, otherLeagues = [] }) {
  const [detail, setDetail] = useState(null);
  const [moveTo, setMoveTo] = useState('');
  const [carry, setCarry] = useState(true);
  const [pts, setPts] = useState('');
  const [reason, setReason] = useState('');
  const [mergeFrom, setMergeFrom] = useState('');
  useEffect(() => {
    let alive = true;
    view('breakdown', `&player_key=${encodeURIComponent(player.player_key)}`).then(d => { if (alive) setDetail(d); }).catch(() => { if (alive) setDetail({ events: [], adjustments: [], failed: true }); });
    return () => { alive = false; };
  }, [player.player_key, view, revision]);
  const others = rows.filter(r => r.player_key !== player.player_key);
  return (
    <SatinPanel depth="inset" className="p-3 mt-1 space-y-3">
      <p className="text-xs font-semibold text-[#BDD0E2] uppercase">Points Breakdown</p>
      {!detail ? <Loader2 className="w-4 h-4 animate-spin text-[#F2F7FF]" aria-label="Loading" /> : (
        <div className="space-y-1 text-xs">
          {detail.failed && <p className="text-[#F87171]">Could Not Load The Breakdown</p>}
          {asArray(detail.events).map(e => (
            <div key={e.id} className={`flex justify-between gap-2 ${e.counted ? 'text-[#F2F7FF]' : 'text-[#5E7591] line-through'}`}>
              <span>{e.event_date || ''} · {e.tournament_name} · {e.finish_position ? `#${e.finish_position}` : 'No Finish'}{e.knockouts ? ` · ${e.knockouts} KOs` : ''}{Number(e.multiplier) > 1 ? ` · ${e.multiplier}x` : ''}{e.early_bird ? ' · Early Bird' : ''}</span>
              <span>{e.points} Pts{e.counted ? '' : ' (Dropped)'}</span>
            </div>
          ))}
          {asArray(detail.adjustments).map(a => (
            <div key={a.id} className="flex justify-between gap-2 text-[#F2F7FF]">
              <span>{String(a.adjustment_type).toUpperCase()} · {a.reason} · {a.staff_name || ''}</span>
              <span>{a.points_delta > 0 ? '+' : ''}{a.points_delta} Pts</span>
            </div>
          ))}
          {!asArray(detail.events).length && !asArray(detail.adjustments).length && <p className="text-[#9FB3C8]">No Scored Events Yet</p>}
        </div>
      )}
      <div className="grid sm:grid-cols-[110px_1fr_auto] gap-2 items-end">
        <label className="text-[11px] text-[#9FB3C8]">Points (+/-)
          <SatinInput type="number" value={pts} onChange={e => setPts(e.target.value)} placeholder="25" />
        </label>
        <label className="text-[11px] text-[#9FB3C8]">Reason (Required, Recorded In The Audit Log)
          <SatinInput value={reason} onChange={e => setReason(e.target.value)} placeholder="Early Bird Missed By Kiosk" />
        </label>
        <SatinButton
          variant="primary"
          disabled={busy || !Number(pts) || reason.trim().length < 3}
          onClick={async () => {
            const r = await act({ action: 'adjust', player_key: player.player_key, player_name: player.player_name, points_delta: Number(pts), reason }, { success: 'Adjustment Recorded' });
            if (r.ok) { setPts(''); setReason(''); }
          }}
        >Apply Adjustment</SatinButton>
      </div>
      <div className="grid sm:grid-cols-[1fr_auto] gap-2 items-end">
        <label className="text-[11px] text-[#9FB3C8]">Merge A Duplicate Record Into {player.player_name}
          <SatinSelect value={mergeFrom} onChange={e => setMergeFrom(e.target.value)}>
            <option value="">Choose The Duplicate</option>
            {others.map(o => <option key={o.player_key} value={o.player_key}>{o.player_name} ({o.points} Pts, {o.events_played} Events)</option>)}
          </SatinSelect>
        </label>
        <SatinButton
          disabled={busy || !mergeFrom}
          onClick={async () => {
            const r = await act({ action: 'merge_players', to_key: player.player_key, to_name: player.player_name, from_keys: [mergeFrom] }, { success: 'Players Merged And Standings Recalculated' });
            if (r.ok) setMergeFrom('');
          }}
        >Merge Players</SatinButton>
      </div>
      {isManager && otherLeagues.length > 0 && (
        <div className="grid sm:grid-cols-[1fr_auto_auto] gap-2 items-end">
          <label className="text-[11px] text-[#9FB3C8]">Move {player.player_name} To Another Division
            <SatinSelect value={moveTo} onChange={e => setMoveTo(e.target.value)}>
              <option value="">Choose The Division</option>
              {otherLeagues.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
            </SatinSelect>
          </label>
          <SatinChip selected={carry} onClick={() => setCarry(v => !v)}>{carry ? 'Carry Points' : 'Start At Zero'}</SatinChip>
          <SatinButton disabled={busy || !moveTo} onClick={async () => {
            const r = await act({ action: 'move_player', player_key: player.player_key, to_league_id: moveTo, carry_points: carry }, { success: 'Player Moved To The New Division' });
            if (r.ok) setMoveTo('');
          }}>Move Player</SatinButton>
        </div>
      )}
      {!isManager && <p className="text-[11px] text-[#5E7591]">Voiding Adjustments And Imports Needs A Manager Login.</p>}
    </SatinPanel>
  );
}

// ──────────────────────────────────────────────────────────── Events ──

function EventsTab({ league, cfg, act, busy, view, staff, timeZone, showToast }) {
  const [events, setEvents] = useState(null);
  const [pin, setPin] = useState('');
  const load = useCallback(() => { view('events').then(d => setEvents(asArray(d.events))).catch(() => setEvents([])); }, [view]);
  useEffect(() => { load(); }, [load]);
  const override = async (e, patch) => {
    const r = await act({ action: 'event_override', tournament_id: e.tournament_id, excluded: e.excluded, multiplier: e.multiplier, label: e.label, ...patch, manager_pin: pin || undefined }, { success: 'Event Scoring Updated' });
    if (r.ok) load();
  };
  return (
    <div className="space-y-4">
      <ScheduleGenerator league={league} cfg={cfg} staff={staff} timeZone={timeZone} act={act} busy={busy} showToast={showToast} onDone={load} />
      <OfflineFinishSheetPanel act={act} busy={busy} onDone={load} />
      {cfg.rules_locked && (
        <label className="block text-[11px] text-[#F2F7FF]">Rules Are Locked. Manager PIN To Change Event Scoring
          <SatinInput type="password" inputMode="numeric" value={pin} onChange={e => setPin(e.target.value)} className="max-w-[160px]" />
        </label>
      )}
      {!events ? <Loader2 className="w-5 h-5 animate-spin text-[#F2F7FF]" aria-label="Loading" /> : events.length === 0 ? (
        <SatinPanel depth="inset" className="p-4 text-sm text-[#9FB3C8]">No Room Events In This Season Yet</SatinPanel>
      ) : (
        <div className="space-y-1.5">
          {events.map(e => (
            <SatinPanel key={e.tournament_id} depth="row" className="px-3 py-2 flex items-center gap-2 flex-wrap text-sm">
              <span className="flex-1 min-w-[180px]">
                <span className="text-white font-medium">{e.name}</span>
                <span className="block text-[11px] text-[#9FB3C8]">
                  {e.scheduled_start ? new Date(e.scheduled_start).toLocaleDateString() : ''} · ${e.buyin} · {e.status === 'completed' ? (e.scored ? `${e.players} Scored, ${e.points_awarded} Pts` : 'Not Scored') : 'Upcoming'}
                  {e.linked ? ' · Scheduled For This League' : ''}
                </span>
              </span>
              {e.excluded && <Badge tone="amber">Excluded</Badge>}
              {!e.excluded && e.multiplier > 1 && <Badge tone="green">{e.multiplier}x Major</Badge>}
              <div className="flex gap-1">
                {EVENT_MULTIPLIERS.map(m => (
                  <SatinChip key={m} selected={!e.excluded && e.multiplier === m} disabled={busy} onClick={() => override(e, { excluded: false, multiplier: m, label: m > 1 ? 'Major' : '' })}>{m}x</SatinChip>
                ))}
              </div>
              <SatinButton size="sm" variant={e.excluded ? 'primary' : 'secondary'} disabled={busy} onClick={() => override(e, { excluded: !e.excluded })}>
                {e.excluded ? 'Include' : 'Exclude'}
              </SatinButton>
            </SatinPanel>
          ))}
        </div>
      )}
    </div>
  );
}

function ScheduleGenerator({ league, cfg, staff, timeZone, act, busy, showToast, onDone }) {
  const [templates, setTemplates] = useState([]);
  const [tplId, setTplId] = useState('');
  const [date, setDate] = useState(String(league.season_start || '').slice(0, 10));
  const [time, setTime] = useState('19:00');
  const [weeks, setWeeks] = useState(String(cfg.planned_events || 12));
  const [cadence, setCadence] = useState(['weekly', 'biweekly', 'monthly'].includes(cfg.cadence) ? cfg.cadence : 'weekly');
  const [directBuyin, setDirectBuyin] = useState('60');
  const [skip, setSkip] = useState('');
  const [working, setWorking] = useState(false);
  useEffect(() => {
    if (!staff?.venue_id) return;
    commanderFetch(`/api/commander/tournaments/templates?venue_id=${encodeURIComponent(staff.venue_id)}`)
      .then(readJson).then(json => setTemplates(asArray(apiData(json)?.templates))).catch(() => setTemplates([]));
  }, [staff?.venue_id]);
  const tpl = templates.find(t => String(t.id) === String(tplId)) || null;

  const generate = async () => {
    const total = Math.round(Number(weeks));
    if (!date || !time || !(total >= 1 && total <= 52)) { showToast?.('error', 'Choose A Start Date, Time And 1 To 52 Events'); return; }
    if (!tpl) {
      const r = await act({
        action: 'generate_schedule',
        start_date: date,
        start_time: time,
        count: total,
        cadence,
        buyin_amount: Math.max(0, Number(directBuyin) || 0),
        skip_dates: skip,
      }, { success: 'Recurring League Schedule Created On The Calendar', reload: false });
      if (r.ok) onDone?.();
      return;
    }
    const [h, m] = time.split(':').map(Number);
    const tz = timeZone || 'America/Chicago';
    const first = zonedTimeToDate(date, tz, h, m);
    if (!first) { showToast?.('error', 'Enter A Valid Start Date And Time'); return; }
    const skipDates = [...skipDateSet(skip)];
    // Every week is the same local time in the venue zone (DST safe) and skip
    // dates match the local date: src/lib/commander/weeklySchedule.js, the same
    // rule the tournaments API applies inside each block.
    const weeksList = weeklyOccurrences({ start: first, timeZone: tz, weeks: total, skipDates });
    if (!weeksList.some(w => !w.skipped)) { showToast?.('error', 'Every Week Is On The Skip List'); return; }
    setWorking(true);
    const created = [];
    const groupId = (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : undefined;
    try {
      // The tournaments API repeats up to 12 weeks per request; longer seasons go in blocks.
      for (let offset = 0; offset < total; offset += 12) {
        const block = weeksList.slice(offset, offset + 12);
        // A block whose every week is a skip date creates nothing; a one-week
        // block used to ignore skip_dates entirely.
        if (!block.length || block.every(w => w.skipped)) continue;
        const n = block.length;
        const start = block[0].start;
        const body = {
          venue_id: staff.venue_id,
          name: `${league.name} Week`,
          tournament_type: tpl.tournament_type || 'freezeout',
          buyin_amount: Number(tpl.buyin_amount) || 0,
          buyin_fee: Number(tpl.buyin_fee) || 0,
          starting_chips: Number(tpl.starting_chips) || 15000,
          scheduled_start: start.toISOString(),
          blind_structure: tpl.blind_structure || [],
          break_schedule: tpl.break_schedule || [],
          payout_structure: tpl.payout_structure || [],
          late_registration_levels: tpl.late_registration_levels ?? undefined,
          allows_rebuys: Boolean(tpl.allows_rebuys),
          rebuy_amount: tpl.rebuy_amount ?? null,
          rebuy_chips: tpl.rebuy_chips ?? null,
          max_rebuys: tpl.max_rebuys ?? null,
          allows_addon: Boolean(tpl.allows_addon),
          addon_amount: tpl.addon_amount ?? null,
          addon_chips: tpl.addon_chips ?? null,
          max_entries: tpl.max_entries ?? null,
          settings: { ...(tpl.settings && typeof tpl.settings === 'object' ? tpl.settings : {}), template_id: tpl.id, league_ids: [league.id] },
          ...(n > 1 ? { repeat_weeks: n } : {}),
          ...(groupId ? { schedule_group_id: groupId } : {}),
          skip_dates: skipDates,
        };
        const res = await commanderFetch('/api/commander/tournaments', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        const json = await readJson(res);
        if (apiFailed(res, json)) { showToast?.('error', errText(json, 'Could Not Create The Schedule')); break; }
        const d = apiData(json);
        const list = asArray(d.tournaments).length ? asArray(d.tournaments) : (d.tournament ? [d.tournament] : []);
        created.push(...list.map(t => t.id).filter(Boolean));
      }
      if (created.length) {
        const r = await act({ action: 'link_schedule', tournament_ids: created, schedule_group_id: groupId }, { success: `${created.length} Weekly Events Added To The Tournament Calendar`, reload: false });
        if (r.ok) onDone?.();
      }
    } finally {
      setWorking(false);
    }
  };

  return (
    <SatinPanel depth="inset" className="p-3 space-y-2">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <p className="text-xs font-semibold text-[#BDD0E2] uppercase">Generate Season Schedule</p>
        <SatinButton
          size="sm"
          disabled={busy || working}
          onClick={() => act({ action: 'send_reminders' }, { success: 'League-Night Reminders Sent To Eligible Players', reload: false })}
        >
          Send League-Night Reminders
        </SatinButton>
      </div>
      <div className="grid sm:grid-cols-6 gap-2 items-end">
        <label className="text-[11px] text-[#9FB3C8] sm:col-span-2">Tournament Template (Optional)
          <SatinSelect value={tplId} onChange={e => setTplId(e.target.value)}>
            <option value="">Direct Quick Schedule (${directBuyin})</option>
            {templates.map(t => <option key={t.id} value={t.id}>{t.name} (${Number(t.buyin_amount) || 0})</option>)}
          </SatinSelect>
        </label>
        <label className="text-[11px] text-[#9FB3C8]">Cadence
          <SatinSelect value={cadence} onChange={e => setCadence(e.target.value)} disabled={Boolean(tpl)}>
            <option value="weekly">Weekly</option>
            <option value="biweekly">Biweekly</option>
            <option value="monthly">Monthly</option>
          </SatinSelect>
        </label>
        <label className="text-[11px] text-[#9FB3C8]">First Event Date
          <SatinInput type="date" value={date} onChange={e => setDate(e.target.value)} />
        </label>
        <label className="text-[11px] text-[#9FB3C8]">Start Time
          <SatinInput type="time" value={time} onChange={e => setTime(e.target.value)} />
        </label>
        <label className="text-[11px] text-[#9FB3C8]">Events
          <SatinInput type="number" min="1" max="52" value={weeks} onChange={e => setWeeks(e.target.value)} />
        </label>
      </div>
      <div className="grid sm:grid-cols-[140px_1fr] gap-2 items-end">
        <label className="text-[11px] text-[#9FB3C8]">Buy-In $ (No Template)
          <SatinInput type="number" min="0" value={directBuyin} onChange={e => setDirectBuyin(e.target.value)} disabled={Boolean(tpl)} />
        </label>
        <label className="block text-[11px] text-[#9FB3C8]">Skip Dates (Holidays, YYYY-MM-DD, Comma Separated)
          <SatinInput value={skip} onChange={e => setSkip(e.target.value)} placeholder="2026-12-24, 2026-12-31" />
        </label>
      </div>
      <div className="flex justify-between items-center gap-2 flex-wrap">
        <p className="text-[11px] text-[#9FB3C8]">Every Event Is Pre-Linked To This League On The Tournament Calendar.</p>
        <SatinButton variant="primary" disabled={busy || working || !date} onClick={generate}>{working ? 'Creating Events...' : 'Generate Schedule'}</SatinButton>
      </div>
    </SatinPanel>
  );
}

function OfflineFinishSheetPanel({ act, busy, onDone }) {
  const [label, setLabel] = useState('');
  const [eventDate, setEventDate] = useState('');
  const [mult, setMult] = useState('1');
  const [sheet, setSheet] = useState('');

  const parsedFinishes = useMemo(() => {
    return sheet
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(Boolean)
      .map((line, idx) => {
        const parts = line.split(',').map(s => s.trim());
        return {
          player_name: parts[0],
          finish_position: idx + 1,
          knockouts: Math.max(0, Number(parts[1]) || 0),
        };
      })
      .filter(r => r.player_name);
  }, [sheet]);

  return (
    <SatinPanel depth="inset" className="p-3 space-y-2">
      <p className="text-xs font-semibold text-[#BDD0E2] uppercase">Quick Bar-Night Finish Sheet (Offline Event)</p>
      <p className="text-[11px] text-[#9FB3C8]">Ran A Bar Or Charity Night Without The Tournament Clock? List Finishing Order (One Player Per Line, Optional Comma + Knockouts) To Score Automatically Under This League&apos;s Formula.</p>
      <div className="grid sm:grid-cols-[1fr_160px_120px] gap-2 items-end">
        <label className="text-[11px] text-[#9FB3C8]">Event Label
          <SatinInput value={label} onChange={e => setLabel(e.target.value)} placeholder="Week 4 Bar Night" />
        </label>
        <label className="text-[11px] text-[#9FB3C8]">Event Date
          <SatinInput type="date" value={eventDate} onChange={e => setEventDate(e.target.value)} />
        </label>
        <label className="text-[11px] text-[#9FB3C8]">Multiplier
          <SatinSelect value={mult} onChange={e => setMult(e.target.value)}>
            {EVENT_MULTIPLIERS.map(m => <option key={m} value={String(m)}>{m}x</option>)}
          </SatinSelect>
        </label>
      </div>
      <SatinTextarea
        rows={3}
        value={sheet}
        onChange={e => setSheet(e.target.value)}
        placeholder={'Mike Smith, 3\nSarah Lee, 1\nAlex Chen, 0'}
      />
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <span className="text-[11px] text-[#9FB3C8]">{parsedFinishes.length ? `${parsedFinishes.length} Finishers Ready To Score` : '1st Place On Line 1, 2nd Place On Line 2, Etc.'}</span>
        <SatinButton
          variant="primary"
          disabled={busy || label.trim().length < 2 || parsedFinishes.length === 0}
          onClick={async () => {
            const r = await act({
              action: 'log_offline_event',
              event_label: label.trim(),
              event_date: eventDate || undefined,
              multiplier: Number(mult) || 1,
              finishes: parsedFinishes,
            }, { success: 'Offline Event Scored And Added To Standings' });
            if (r.ok) {
              setLabel('');
              setSheet('');
              onDone?.();
            }
          }}
        >
          Score Offline Event
        </SatinButton>
      </div>
    </SatinPanel>
  );
}

// ─────────────────────────────────────────────────────────── Players ──

function PlayersTab({ league, staff, cfg, board, act, busy, view, isManager, askConfirm, showToast }) {
  const [members, setMembers] = useState(null);
  const [adjustments, setAdjustments] = useState([]);
  const [rosterRequests, setRosterRequests] = useState([]);
  // What failed to load, by view. A failed read is never shown as an empty list.
  const [loadErrors, setLoadErrors] = useState({});
  const [name, setName] = useState('');
  const [team, setTeam] = useState('');
  const [csv, setCsv] = useState('');
  const [csvPreview, setCsvPreview] = useState(null);
  const [csvResult, setCsvResult] = useState(null);
  const [receipt, setReceipt] = useState(null);
  const [teamEdit, setTeamEdit] = useState({ key: null, value: '' });
  const [cardCode, setCardCode] = useState('');
  const [picked, setPicked] = useState(() => new Set());
  const [bulkReceipts, setBulkReceipts] = useState(null);
  const [voidEdit, setVoidEdit] = useState({ id: null, reason: '' });
  const load = useCallback(() => {
    const loadView = (name, show) => view(name)
      .then(d => { show(d); setLoadErrors(prev => ({ ...prev, [name]: null })); })
      .catch(err => setLoadErrors(prev => ({ ...prev, [name]: err?.message || 'Could Not Load' })));
    loadView('members', d => setMembers(asArray(d.members)));
    loadView('adjustments', d => setAdjustments(asArray(d.adjustments)));
    loadView('roster_requests', d => setRosterRequests(asArray(d.requests)));
  }, [view]);
  useEffect(() => { load(); }, [load]);
  const parsed = useMemo(() => parseStandingsCsv(csv), [csv]);
  const voided = new Set(adjustments.filter(a => a.adjustment_type === 'void').map(a => (String(a.reason).match(/^\[VOID ([0-9a-f-]{36})\]/i) || [])[1]));
  const playersNotOnRoster = (board.standings || []).filter(s => !(members || []).some(m => m.player_key === s.player_key && m.enrolled));

  const collect = async (m) => {
    const r = await act({ action: 'collect_dues', player_key: m.player_key, player_name: m.player_name, amount: cfg.season_dues, payment_method: 'cash' }, { success: 'Dues Collected And Logged At The Cage' });
    if (r.ok) { setReceipt(r.data?.receipt || null); load(); }
  };

  const payWithComps = async (m) => {
    const r = await act(
      {
        action: 'pay_dues_comp',
        player_key: m.player_key,
        player_name: m.player_name,
        member_id: m.member_id,
      },
      { reload: true }
    );
    if (r.ok) {
      const amt = r.data?.amount ?? cfg.season_dues;
      const rem = r.data?.remaining_comp_balance;
      showToast?.(
        'success',
        rem !== undefined && rem !== null
          ? `Dues Paid With Comps (${money(amt)} · ${money(rem)} Remaining)`
          : `Dues Paid With Comps (${money(amt)})`
      );
      load();
    }
  };

  return (
    <div className="space-y-4">
      <SatinPanel depth="inset" className="p-3 space-y-2">
        <p className="text-xs font-semibold text-[#BDD0E2] uppercase">Roster · {cfg.enrollment_mode === 'auto' ? 'Every Entrant Earns Points' : cfg.enrollment_mode === 'paid_only' ? 'Paid Members Only Earn Points' : 'Registered Members Only Earn Points'}{cfg.season_dues > 0 ? ` · Dues ${money(cfg.season_dues)}` : ''}</p>
        <div className="grid sm:grid-cols-[1fr_160px_auto] gap-2 items-end">
          <label className="text-[11px] text-[#9FB3C8]">Player Name
            <SatinInput value={name} onChange={e => setName(e.target.value)} placeholder="Mike Smith" list="league-roster-names" />
            <datalist id="league-roster-names">{playersNotOnRoster.map(p => <option key={p.player_key} value={p.player_name} />)}</datalist>
          </label>
          {cfg.teams_enabled ? (
            <label className="text-[11px] text-[#9FB3C8]">Team
              <SatinInput value={team} onChange={e => setTeam(e.target.value)} placeholder="Aces High" />
            </label>
          ) : <span />}
          <SatinButton variant="primary" disabled={busy || !name.trim()} onClick={async () => {
            const match = (board.standings || []).find(s => String(s.player_name || '').toLowerCase() === name.trim().toLowerCase());
            const r = await act({ action: 'enroll', player_key: match?.player_key, player_name: name.trim(), team_name: team.trim() || undefined }, { success: 'Player Enrolled' });
            if (r.ok) { setName(''); setTeam(''); load(); }
          }}>Enroll Player</SatinButton>
        </div>
        <div className="grid sm:grid-cols-[1fr_auto] gap-2 items-end">
          <label className="text-[11px] text-[#9FB3C8]">Scan A Member Card Or Type The Member Number
            <SatinInput value={cardCode} onChange={e => setCardCode(e.target.value)} placeholder="Member Number" onKeyDown={async e => {
              if (e.key !== 'Enter' || !cardCode.trim()) return;
              const r = await act({ action: 'enroll', member_code: cardCode.trim() }, { success: 'Member Enrolled' });
              if (r.ok) { setCardCode(''); load(); }
            }} />
          </label>
          <SatinButton disabled={busy || !cardCode.trim()} onClick={async () => {
            const r = await act({ action: 'enroll', member_code: cardCode.trim() }, { success: 'Member Enrolled' });
            if (r.ok) { setCardCode(''); load(); }
          }}>Enroll By Card</SatinButton>
        </div>
        {cfg.season_dues > 0 && picked.size > 0 && (
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-xs text-[#F2F7FF]">{picked.size} Selected</span>
            <SatinButton size="sm" variant="primary" disabled={busy} onClick={async () => {
              const players = (members || []).filter(m => picked.has(m.player_key)).map(m => ({ player_key: m.player_key, player_name: m.player_name }));
              const r = await act({ action: 'collect_dues_bulk', players, amount: cfg.season_dues, payment_method: 'cash' }, { success: 'Dues Collected For The Selected Players' });
              if (r.ok) { setBulkReceipts(r.data); setPicked(new Set()); load(); }
            }}>Collect {money(cfg.season_dues * picked.size)} From {picked.size} Players</SatinButton>
          </div>
        )}
        {bulkReceipts && (
          <p className="text-[11px] text-[#F2F7FF]">{asArray(bulkReceipts.receipts).length} Dues Recorded At The Cage{asArray(bulkReceipts.skipped).length ? ` · Skipped: ${bulkReceipts.skipped.map(x => `${x.player_name} (${x.reason})`).join(', ')}` : ''}</p>
        )}
        {loadErrors.adjustments && <p role="alert" className="text-xs text-[#F87171]">Adjustments: {loadErrors.adjustments}</p>}
        {loadErrors.members && <p role="alert" className="text-xs text-[#F87171]">Roster: {loadErrors.members}</p>}
        {!members ? !loadErrors.members && <Loader2 className="w-4 h-4 animate-spin text-[#F2F7FF]" aria-label="Loading" /> : members.length === 0 ? (
          <p className="text-[11px] text-[#9FB3C8]">No Enrolled Players Yet. Players Who Join In The App Appear Here.</p>
        ) : (
          <div className="space-y-1">
            {members.map(m => (
              <div key={m.id} className="flex items-center gap-2 flex-wrap text-sm px-2 py-1.5 rounded bg-[#0D192E]">
                {cfg.season_dues > 0 && !m.dues_paid && m.enrolled && (
                  <input type="checkbox" aria-label={`Select ${m.player_name || 'Player'} For Dues`} checked={picked.has(m.player_key)} onChange={() => setPicked(prev => { const n = new Set(prev); if (n.has(m.player_key)) n.delete(m.player_key); else n.add(m.player_key); return n; })} />
                )}
                <span className={`flex-1 ${m.enrolled ? 'text-white' : 'text-[#5E7591] line-through'}`}>{m.player_name || m.player_key}</span>
                {m.team_name && <Badge tone="grey">{m.team_name}</Badge>}
                {m.dues_paid ? <Badge tone="green">Paid {money(m.dues_amount)}</Badge> : cfg.season_dues > 0 && <Badge tone="amber">Unpaid</Badge>}
                {cfg.season_dues > 0 && !m.dues_paid && m.enrolled && (
                  <>
                    <SatinButton size="sm" variant="primary" disabled={busy} onClick={() => collect(m)}>Collect {money(cfg.season_dues)}</SatinButton>
                    {m.member_id && (
                      <SatinButton size="sm" variant="secondary" disabled={busy} onClick={() => payWithComps(m)}>Pay With Comps</SatinButton>
                    )}
                  </>
                )}
                {cfg.teams_enabled && m.enrolled && (teamEdit.key === m.player_key ? (
                  <span className="inline-flex items-center gap-1">
                    <SatinInput aria-label="Team Name" value={teamEdit.value} onChange={e => setTeamEdit({ key: m.player_key, value: e.target.value })} placeholder="Team Name" className="max-w-[140px]" />
                    <SatinButton size="sm" variant="primary" disabled={busy} onClick={async () => {
                      const r = await act({ action: 'set_team', player_key: m.player_key, player_name: m.player_name, team_name: teamEdit.value.trim() }, { success: 'Team Updated' });
                      if (r.ok) { setTeamEdit({ key: null, value: '' }); load(); }
                    }}>Save</SatinButton>
                  </span>
                ) : (
                  <SatinButton size="sm" disabled={busy} onClick={() => setTeamEdit({ key: m.player_key, value: m.team_name || '' })}>Team</SatinButton>
                ))}
                {m.enrolled && (
                  <SatinButton size="sm" disabled={busy} onClick={async () => {
                    const ok = await askConfirm(`Remove ${m.player_name || 'This Player'} From The Roster?`);
                    if (!ok) return;
                    const r = await act({ action: 'unenroll', player_key: m.player_key, player_name: m.player_name }, { success: 'Player Removed From Roster' });
                    if (r.ok) load();
                  }}>Remove</SatinButton>
                )}
              </div>
            ))}
          </div>
        )}
      </SatinPanel>

      {receipt && <DuesReceipt receipt={receipt} venueName={staff?.venue_name} onClose={() => setReceipt(null)} />}

      {/* Team Captain Roster Requests */}
      <SatinPanel depth="inset" className="p-3 space-y-2" data-testid="roster-requests-panel">
        <p className="text-xs font-semibold text-[#BDD0E2] uppercase">
          Team Captain Roster Requests ({rosterRequests.filter(r => !r.status || r.status === 'pending').length} Pending)
        </p>
        {loadErrors.roster_requests && (
          <div className="flex items-center gap-2 flex-wrap">
            <p role="alert" className="text-xs text-[#F87171]">Roster Requests: {loadErrors.roster_requests}</p>
            <SatinButton size="sm" onClick={load}>Try Again</SatinButton>
          </div>
        )}
        {rosterRequests.length === 0 ? !loadErrors.roster_requests && (
          <p className="text-[11px] text-[#9FB3C8]">No Team Captain Roster Requests Yet.</p>
        ) : (
          <div className="space-y-1.5">
            {rosterRequests.map((req) => {
              const isPending = !req.status || req.status === 'pending';
              return (
                <div
                  key={req.id}
                  className="flex items-center justify-between gap-2 flex-wrap px-2.5 py-2 rounded bg-[#0D192E] border border-[#1B3753] text-xs"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="font-bold text-[#F2F7FF]">{req.team_name || 'Team'}</span>
                      <Badge tone={req.status === 'approved' ? 'green' : req.status === 'rejected' ? 'danger' : 'amber'}>
                        {req.status || 'pending'}
                      </Badge>
                      <span className="text-[#9FB3C8]">
                        {String(req.request_type || 'roster_change').replace(/_/g, ' ')} · By {req.captain_name || 'Captain'}
                      </span>
                    </div>
                    <p className="text-[#BDD0E2]">
                      Player: <strong className="text-[#F2F7FF]">{req.target_player_name}</strong>
                      {req.replacing_player_name ? ` (Replacing ${req.replacing_player_name})` : ''}
                      {req.notes ? ` · ${req.notes}` : ''}
                    </p>
                  </div>
                  {isPending && (
                    <div className="flex items-center gap-1.5 shrink-0">
                      <SatinButton
                        size="sm"
                        variant="primary"
                        disabled={busy}
                        onClick={async () => {
                          const r = await act(
                            { action: 'review_roster_request', request_id: req.id, decision: 'approved', review_note: '' },
                            { success: 'Roster Request Approved' }
                          );
                          if (r.ok) load();
                        }}
                      >
                        Approve
                      </SatinButton>
                      <SatinButton
                        size="sm"
                        variant="secondary"
                        disabled={busy}
                        onClick={async () => {
                          const r = await act(
                            { action: 'review_roster_request', request_id: req.id, decision: 'rejected', review_note: '' },
                            { success: 'Roster Request Rejected' }
                          );
                          if (r.ok) load();
                        }}
                      >
                        Reject
                      </SatinButton>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </SatinPanel>

      <SatinPanel depth="inset" className="p-3 space-y-2" data-testid="mid-season-csv-importer">
        <p className="text-xs font-semibold text-[#BDD0E2] uppercase">Mid-Season CSV Importer</p>
        <p className="text-[11px] text-[#9FB3C8]">Switching Mid-Season? Paste Or Load A CSV With player_name,points,events_played,wins,cashes. Preview Matches First, Then Commit.</p>
        <SatinTextarea
          rows={4}
          value={csv}
          onChange={e => { setCsv(e.target.value); setCsvPreview(null); setCsvResult(null); }}
          placeholder={'player_name,points,events_played,wins,cashes\nMike Smith,420,6,1,3'}
        />
        <div className="flex items-center gap-2 flex-wrap">
          <label className="text-[11px] text-[#9FB3C8]">
            <span className="sr-only">Load CSV File</span>
            <input type="file" accept=".csv,text/csv" className="text-[11px] text-[#9FB3C8]" onChange={async e => { const f = e.target.files?.[0]; if (f) { setCsv(await f.text()); setCsvPreview(null); setCsvResult(null); } }} />
          </label>
          <span className="text-[11px] text-[#9FB3C8] flex-1">{csv ? `${parsed.rows.length} Rows Detected${parsed.errors.length ? ` · ${parsed.errors.length} Skipped` : ''}` : ''}</span>
          <SatinButton
            size="sm"
            disabled={busy || !csv.trim()}
            onClick={async () => {
              const r = await act({ action: 'import_csv', csv_text: csv, dry_run: true }, { reload: false });
              if (r.ok) setCsvPreview(r.data || null);
            }}
          >
            Preview Import
          </SatinButton>
          <SatinButton
            variant="primary"
            disabled={busy || !isManager || !csv.trim()}
            onClick={async () => {
              const r = await act({ action: 'import_csv', csv_text: csv, dry_run: false }, { success: 'Mid-Season CSV Imported' });
              if (r.ok) {
                setCsvResult(r.data || null);
                setCsvPreview(null);
                setCsv('');
                load();
              }
            }}
          >
            Commit Import
          </SatinButton>
        </div>
        {csvPreview && (
          <div className="p-2.5 rounded bg-[#0D192E] border border-[#1054AE]/40 text-xs space-y-1">
            <p className="font-semibold text-[#F2F7FF]">
              Preview Ready: {Number(csvPreview.matched_count || 0)} Matched · {Number(csvPreview.new_count || 0)} New Players
            </p>
            {asArray(csvPreview.preview_rows).slice(0, 8).map((row, idx) => (
              <p key={idx} className="text-[#BDD0E2]">
                {row.player_name} · {row.points} Pts · {row.events_played ?? 0} Events · {row.wins ?? 0} Wins · {row.cashes ?? 0} Cashes
              </p>
            ))}
          </div>
        )}
        {csvResult && (
          <p className="text-xs font-semibold text-[#F2F7FF]">
            Imported {Number(csvResult.imported_count ?? csvResult.matched_count ?? 0)} Players Into Standings.
          </p>
        )}
        {!isManager && <p className="text-[11px] text-[#5E7591]">Imports Need A Manager Login.</p>}
      </SatinPanel>

      <SatinPanel depth="inset" className="p-3 space-y-1">
        <p className="text-xs font-semibold text-[#BDD0E2] uppercase">Adjustments And Imports</p>
        {adjustments.length === 0 ? <p className="text-[11px] text-[#9FB3C8]">None Yet</p> : adjustments.slice(0, 200).map(a => (
          <div key={a.id} className="flex items-center gap-2 text-xs flex-wrap">
            <span className={`flex-1 ${voided.has(a.id) ? 'line-through text-[#5E7591]' : 'text-[#F2F7FF]'}`}>
              {new Date(a.created_at).toLocaleDateString()} · {a.player_name || a.player_key} · {String(a.adjustment_type).toUpperCase()} · {a.reason} · {a.staff_name || ''}
            </span>
            <span className="text-[#F2F7FF]">{a.points_delta > 0 ? '+' : ''}{a.points_delta} Pts</span>
            {isManager && a.adjustment_type !== 'void' && !voided.has(a.id) && (voidEdit.id === a.id ? (
              <span className="inline-flex items-center gap-1">
                <SatinInput aria-label="Reason For Voiding" value={voidEdit.reason} onChange={e => setVoidEdit({ id: a.id, reason: e.target.value })} placeholder="Reason" className="max-w-[180px]" />
                <SatinButton size="sm" variant="danger" disabled={busy || voidEdit.reason.trim().length < 3} onClick={async () => {
                  const r = await act({ action: 'void_adjustment', adjustment_id: a.id, reason: voidEdit.reason.trim() }, { success: 'Adjustment Voided' });
                  if (r.ok) { setVoidEdit({ id: null, reason: '' }); load(); }
                }}>Confirm Void</SatinButton>
              </span>
            ) : (
              <SatinButton size="sm" disabled={busy} onClick={() => setVoidEdit({ id: a.id, reason: '' })}>Void</SatinButton>
            ))}
          </div>
        ))}
      </SatinPanel>
    </div>
  );
}

function DuesReceipt({ receipt, venueName, onClose }) {
  const [printFailed, setPrintFailed] = useState(false);
  // The shared 80mm cashier receipt (receiptTemplates), not a hand-written
  // popup document with its own inline style block.
  const print = async () => {
    try {
      const { buildCashierReceiptHtml, printHtml } = await import('../../../lib/commander/receiptTemplates');
      const ok = printHtml(buildCashierReceiptHtml(duesReceiptPayload(receipt, venueName)), { title: 'League Dues Receipt' });
      setPrintFailed(!ok);
    } catch {
      setPrintFailed(true);
    }
  };
  return (
    <SatinPanel depth="raised" className="p-3 flex items-center gap-3 flex-wrap">
      <span className="flex-1 text-sm text-white">Dues Receipt: {receipt.player_name} · {money(receipt.amount)} · {String(receipt.payment_method).toUpperCase()}</span>
      <SatinButton size="sm" variant="primary" onClick={print}><span className="inline-flex items-center gap-1"><Printer className="w-3.5 h-3.5" aria-hidden="true" />Print Cage Receipt</span></SatinButton>
      <SatinButton size="sm" onClick={onClose}>Done</SatinButton>
      {printFailed && <p className="w-full text-[11px] text-[#F87171]">The Receipt Did Not Print. Allow Pop-Ups For This Site And Try Again.</p>}
    </SatinPanel>
  );
}

// ────────────────────────────────────────────────────── Championship ──

function ChampionshipTab({ league, cfg, board, revision, act, busy, staff }) {
  const [events, setEvents] = useState([]);
  const [tid, setTid] = useState('');
  const [seeding, setSeeding] = useState('snake');
  const [perTable, setPerTable] = useState('9');
  const [result, setResult] = useState(null);
  const qualifiers = (board.standings || []).filter(s => s.qualified);
  useEffect(() => {
    if (!staff?.venue_id) return;
    // Upcoming from today (scheduled or open for registration), soonest first.
    // The old status=scheduled list started at the OLDEST stale event, so the
    // real Final was often past the first 100 and could not be picked.
    commanderFetch(championshipEventsUrl(staff.venue_id))
      .then(readJson).then(json => setEvents(asArray(apiData(json)?.tournaments))).catch(() => setEvents([]));
  }, [staff?.venue_id]);
  if (!cfg.championship_enabled) {
    return <SatinPanel depth="inset" className="p-4 text-sm text-[#9FB3C8]">Turn On The Championship Final In Edit League To Seat Qualifiers.</SatinPanel>;
  }
  return (
    <div className="space-y-3">
      <SatinPanel depth="inset" className="p-3 space-y-2">
        <p className="text-xs font-semibold text-[#BDD0E2] uppercase">Launch {cfg.championship_name}</p>
        <p className="text-[11px] text-[#9FB3C8]">Create The Final On The Tournament Calendar (Use Generate Schedule With 1 Week Or Tournament Settings), Then Seat Every Qualifier Here With Their Earned Starting Stack.</p>
        <div className="grid sm:grid-cols-[1fr_170px_110px_auto] gap-2 items-end">
          <label className="text-[11px] text-[#9FB3C8]">Championship Event
            <SatinSelect value={tid} onChange={e => setTid(e.target.value)}>
              <option value="">Choose A Scheduled Event</option>
              {events.map(e => <option key={e.id} value={e.id}>{e.name} · {e.scheduled_start ? new Date(e.scheduled_start).toLocaleString() : ''}</option>)}
            </SatinSelect>
          </label>
          <label className="text-[11px] text-[#9FB3C8]">Seating
            <SatinSelect value={seeding} onChange={e => setSeeding(e.target.value)}>
              <option value="snake">Rank-Based Snake Seeding</option>
              <option value="random">Random Draw</option>
            </SatinSelect>
          </label>
          <label className="text-[11px] text-[#9FB3C8]">Seats / Table
            <SatinInput type="number" min="2" max="10" value={perTable} onChange={e => setPerTable(e.target.value)} />
          </label>
          <SatinButton variant="primary" disabled={busy || !tid || !qualifiers.length} onClick={async () => {
            const r = await act({ action: 'seed_championship', tournament_id: tid, seeding, seats_per_table: Number(perTable) || 9 }, { success: 'Qualifiers Seated In The Championship Final', reload: false });
            if (r.ok) setResult(r.data);
          }}>Seat {qualifiers.length} Qualifiers</SatinButton>
        </div>
      </SatinPanel>
      {tid && <NoShowPanel tid={tid} revision={revision} act={act} busy={busy} />}
      {result && (
        <SatinPanel depth="raised" className="p-3 text-xs space-y-1">
          <p className="font-semibold text-white">{result.seated} Seated By {result.seeding === 'snake' ? 'Snake Seeding' : 'Random Draw'}</p>
          {asArray(result.assignments).map(a => (
            <p key={`${a.table}-${a.seat}`} className="text-[#F2F7FF]">#{a.rank} {a.player_name} · Table {a.table} Seat {a.seat} · {Number(a.chips).toLocaleString()} Chips</p>
          ))}
        </SatinPanel>
      )}
      <SatinPanel depth="inset" className="p-3 text-xs space-y-1">
        <p className="font-semibold text-[#BDD0E2] uppercase">Qualifiers ({qualifiers.length})</p>
        {qualifiers.map(q => <p key={q.player_key} className="text-[#F2F7FF]">#{q.rank} {q.player_name} · {q.points} Pts · {Number(q.championship_chips || 0).toLocaleString()} Chips{q.clinched ? ' · Clinched' : ''}</p>)}
      </SatinPanel>
    </div>
  );
}

// ──────────────────────────────────────────────────────────── Season ──

function SeasonTab({ league, cfg, board, revision, act, busy, view, isManager, askConfirm, showToast, staff, onTemplateSaved }) {
  const [insights, setInsights] = useState(null);
  const [payouts, setPayouts] = useState(null);
  const [pin, setPin] = useState('');
  const [revenue, setRevenue] = useState(null);
  const [checklist, setChecklist] = useState(null);
  const [regional, setRegional] = useState(null);
  const [sponsorRoi, setSponsorRoi] = useState(null);
  const [readiness, setReadiness] = useState(null);
  const [broadcastSegment, setBroadcastSegment] = useState('all_active');
  const [broadcastMessage, setBroadcastMessage] = useState('');
  const [broadcastResult, setBroadcastResult] = useState(null);
  const [circuitPushResult, setCircuitPushResult] = useState(null);
  const [finale, setFinale] = useState({
    name: cfg.championship_name || `${league.name} TOC Finale`,
    scheduled_start: '',
    buyin_amount: '0',
  });
  const [finaleResult, setFinaleResult] = useState(null);
  const [rollover, setRollover] = useState({
    name: league.name,
    season: '',
    shift_days: '90',
    carry_roster: true,
    tag_defending_champion: true,
  });
  const [rolloverResult, setRolloverResult] = useState(null);
  const [next, setNext] = useState({ name: league.name, season: '', start: '', end: '', carry: true });
  const [winbackSent, setWinbackSent] = useState(() => new Set());
  const idStop = usePromoIdExpiredStop();
  const w9Gate = usePromoW9TinGate();
  const rulesDigest = useMemo(() => computeLockedRulesDigest(league), [league]);
  useEffect(() => {
    view('revenue').then(setRevenue).catch(() => setRevenue(null));
    view('checklist').then(setChecklist).catch(() => setChecklist(null));
    view('regional').then(setRegional).catch(() => setRegional(null));
    view('sponsor_roi').then(setSponsorRoi).catch(() => setSponsorRoi(null));
    view('readiness').then(setReadiness).catch(() => setReadiness(null));
  }, [view, revision]);
  const loadPayouts = useCallback(() => { view('payouts').then(setPayouts).catch(() => setPayouts(null)); }, [view]);
  useEffect(() => {
    view('insights').then(setInsights).catch(() => setInsights(null));
    loadPayouts();
  }, [view, loadPayouts, revision]);
  const awards = board.secondary_awards || {};
  const awardList = [
    ['monthly_leader', 'Monthly Mini-Race', a => `${a.points} Pts This Month`],
    ['bounty_hunter', 'Bounty Hunter', a => `${a.knockouts} Knockouts`],
    ['iron_man', 'Iron Man', a => `${a.events_played} Events${a.perfect ? ' · Perfect Attendance' : a.streak ? ` · ${a.streak} In A Row` : ''}`],
    ['final_table_machine', 'Final Table Machine', a => `${a.final_tables} Final Tables`],
    ['biggest_climber', 'Biggest Climber This Week', a => `Up ${a.rank_delta} Spots`],
  ];
  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://commander.smarter.poker';
  const embedCode = `<iframe src="${origin}/commander/displays/league-embed?league_id=${league.id}" title="${String(league.name).replace(/"/g, '')} Standings" style="width:100%;max-width:640px;height:620px;border:0;border-radius:12px" loading="lazy"></iframe>`;
  const maxPlayers = Math.max(1, ...asArray(insights?.events).map(e => e.players));

  const exportPayouts = async () => {
    try {
      const d = await view('payout_export');
      const { downloadCsv } = await import('../../../lib/commander/reportExport');
      downloadCsv({
        filename: `${String(league.name).toLowerCase().replace(/[^a-z0-9]+/g, '-')}-season-payouts.csv`,
        headers: ['Paid At', 'League', 'Season', 'Place', 'Player', 'Amount', 'Cage Transaction', 'Tax Event', 'Paid By'],
        rows: asArray(d.rows).map(r => [new Date(r.paid_at).toLocaleString(), r.league, r.season, r.place, r.player_name, r.amount, r.cash_transaction_id, r.tax_event_id, r.paid_by]),
      });
    } catch { showToast?.('error', 'Could Not Export Payouts'); }
  };
  const openPromoKit = async () => {
    const win = window.open('', '_blank', 'width=840,height=980');
    if (!win) {
      showToast?.('error', 'Allow Pop-Ups To Open The Printable Promo Kit');
      return;
    }
    const hubUrl = `https://smarter.poker/hub/commander/leagues/${league.id}`;
    const icsUrl = `${origin}/api/commander/public/league-calendar?league_id=${league.id}`;
    let qrUrl = '';
    try {
      const QRCodeMod = await import('qrcode');
      const QRCode = QRCodeMod.default || QRCodeMod;
      qrUrl = await QRCode.toDataURL(hubUrl, { width: 180, margin: 1 });
    } catch {
      qrUrl = '';
    }
    const poolStr = money(board?.summary?.prize_pool || league.prize_pool || 0);
    const sponsorBlock = cfg.sponsor?.name
      ? `<div class="sponsor">${cfg.sponsor.logo_url ? `<img src="${escapeHtml(cfg.sponsor.logo_url)}" alt="${escapeHtml(cfg.sponsor.name)}" />` : ''}<div><strong>Presented By ${escapeHtml(cfg.sponsor.name)}</strong>${cfg.sponsor.tagline ? `<p>${escapeHtml(cfg.sponsor.tagline)}</p>` : ''}</div></div>`
      : '';
    const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(league.name)} - Printable League Promo Kit</title>
<style>
  body { margin: 0; padding: 32px; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background: #0D192E; color: #F2F7FF; }
  .sheet { max-width: 760px; margin: 0 auto; background: #0A1829; border: 2px solid #1054AE; border-radius: 16px; padding: 28px; }
  .header { display: flex; justify-content: space-between; align-items: flex-start; gap: 20px; border-bottom: 1px solid #1B3753; padding-bottom: 18px; }
  h1 { margin: 0 0 6px; font-size: 28px; color: #F2F7FF; }
  .sub { margin: 0; font-size: 14px; color: #9FB3C8; }
  .pool { margin-top: 12px; display: inline-block; padding: 8px 14px; border-radius: 10px; background: #1054AE; color: #F2F7FF; font-weight: 800; font-size: 16px; }
  .qr { text-align: center; background: #F2F7FF; color: #0D192E; padding: 10px; border-radius: 12px; }
  .qr img { width: 150px; height: 150px; display: block; }
  .qr small { display: block; margin-top: 6px; font-weight: 700; font-size: 11px; }
  .sponsor { margin-top: 18px; padding: 12px 16px; background: #1B3753; border: 1px solid #445E77; border-radius: 10px; display: flex; align-items: center; gap: 14px; }
  .sponsor img { max-height: 44px; border-radius: 6px; }
  .sponsor p { margin: 2px 0 0; font-size: 12px; color: #BDD0E2; }
  .box { margin-top: 18px; padding: 16px; background: #0D192E; border: 1px solid #1B3753; border-radius: 10px; }
  .box h2 { margin: 0 0 8px; font-size: 13px; text-transform: uppercase; letter-spacing: 0.08em; color: #BDD0E2; }
  .box p { margin: 4px 0; font-size: 13px; color: #F2F7FF; word-break: break-all; }
  .digest { font-family: ui-monospace, SFMono-Regular, monospace; font-weight: 700; color: #F2F7FF; }
  .actions { margin-top: 20px; text-align: right; }
  .btn { background: #1054AE; color: #F2F7FF; border: 0; border-radius: 8px; padding: 10px 18px; font-weight: 700; cursor: pointer; }
  @media print { .actions { display: none; } body { background: #0D192E; -webkit-print-color-adjust: exact; print-color-adjust: exact; } }
</style>
</head>
<body>
  <div class="sheet">
    <div class="header">
      <div>
        <h1>${escapeHtml(league.name)}</h1>
        <p class="sub">${escapeHtml(league.season || 'Official Poker League')}${staff?.venue_name ? ` · ${escapeHtml(staff.venue_name)}` : ''}</p>
        <div class="pool">Prize Pool: ${escapeHtml(poolStr)}</div>
      </div>
      <div class="qr">
        <img src="${qrUrl}" alt="League QR Code" />
        <small>Scan For Live Standings</small>
      </div>
    </div>
    ${sponsorBlock}
    <div class="box">
      <h2>Player Links &amp; Calendar</h2>
      <p><strong>Live League Hub:</strong> ${escapeHtml(hubUrl)}</p>
      <p><strong>Subscribe To Schedule (.ics):</strong> ${escapeHtml(icsUrl)}</p>
    </div>
    <div class="box">
      <h2>Official Posted Rulebook</h2>
      <p>${escapeHtml(league.description || 'Official Venue Poker League Standings And Championship Qualification Rules Apply.')}</p>
      <p><strong>Scoring:</strong> ${escapeHtml(board?.summary?.scoring_label || cfg.formula_type || 'Points')} · <strong>Planned Events:</strong> ${escapeHtml(cfg.planned_events || 12)}</p>
      <p><strong>Cryptographic Verification Digest:</strong> <span class="digest">${escapeHtml(rulesDigest)}</span></p>
    </div>
  </div>
</body>
</html>`;
    win.document.open();
    win.document.write(html);
    win.document.close();
    win.focus();
    win.print();
  };

  return (
    <div className="space-y-4">
      {readiness && asArray(readiness.checks).length > 0 && (
        <SatinPanel depth="inset" className="p-3 space-y-2" data-testid="league-readiness-gate">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <p className="text-xs font-semibold text-[#BDD0E2] uppercase">Pre-Finale Readiness Gate</p>
            <Badge tone={readiness.ready ? 'green' : 'amber'}>
              {readiness.ready ? 'Ready For Finale' : 'Action Needed'}
            </Badge>
          </div>
          <div className="space-y-1.5">
            {asArray(readiness.checks).map((chk) => (
              <div
                key={chk.id || chk.label}
                className="flex items-start gap-2 px-2.5 py-1.5 rounded bg-[#0D192E] border border-[#1B3753] text-xs"
              >
                {chk.passed ? (
                  <CheckCircle2 className="w-4 h-4 text-[#F2F7FF] shrink-0 mt-0.5" aria-label="Passed" />
                ) : (
                  <XCircle className="w-4 h-4 text-[#F87171] shrink-0 mt-0.5" aria-label="Failed" />
                )}
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-[#F2F7FF]">{chk.label}</p>
                  {chk.detail && <p className="text-[11px] text-[#9FB3C8]">{chk.detail}</p>}
                </div>
              </div>
            ))}
          </div>
          {asArray(readiness.w2g_alerts).length > 0 && (
            <div className="p-2.5 rounded bg-[#0A1829] border border-[#DC2626]/60 space-y-1" data-testid="league-w2g-alert">
              <p className="text-xs font-bold text-[#F2F7FF] flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 text-[#DC2626]" aria-hidden="true" />
                IRS Form W-2G Threshold Alert ($5,000+)
              </p>
              {asArray(readiness.w2g_alerts).map((a) => (
                <p key={`${a.place}-${a.player_name}`} className="text-xs text-[#BDD0E2]">
                  Place #{a.place} · {a.player_name} · {money(a.amount)}
                </p>
              ))}
            </div>
          )}
        </SatinPanel>
      )}

      <SatinPanel depth="inset" className="p-3 space-y-2" data-testid="league-segmented-broadcast">
        <p className="text-xs font-semibold text-[#BDD0E2] uppercase">Segmented League Broadcast</p>
        <p className="text-[11px] text-[#9FB3C8]">Send Targeted Updates To Specific Player Groups While Respecting Quiet Hours And Responsible Gaming Exclusions.</p>
        <div className="grid sm:grid-cols-[200px_1fr_auto] gap-2 items-end">
          <label className="text-[11px] text-[#9FB3C8]">Target Segment
            <SatinSelect value={broadcastSegment} onChange={e => setBroadcastSegment(e.target.value)}>
              <option value="all_active">All Active Players</option>
              <option value="bubble">Bubble Players</option>
              <option value="unpaid_dues">Unpaid Dues</option>
              <option value="qualifiers">TOC Qualifiers</option>
            </SatinSelect>
          </label>
          <label className="text-[11px] text-[#9FB3C8]">Broadcast Message
            <SatinInput
              value={broadcastMessage}
              onChange={e => setBroadcastMessage(e.target.value)}
              placeholder="Double Points Night Starts At 7 PM"
            />
          </label>
          <SatinButton
            size="sm"
            variant="primary"
            disabled={busy || !broadcastMessage.trim()}
            onClick={async () => {
              const r = await act(
                {
                  action: 'send_segmented_broadcast',
                  segment: broadcastSegment,
                  message: broadcastMessage.trim(),
                },
                { success: 'Segment Broadcast Sent', reload: false }
              );
              if (r.ok) {
                setBroadcastResult(r.data || null);
                setBroadcastMessage('');
              }
            }}
          >
            <span className="inline-flex items-center gap-1">
              <Send className="w-3.5 h-3.5" aria-hidden="true" />
              Send Segment Broadcast
            </span>
          </SatinButton>
        </div>
        {broadcastResult && (
          <p className="text-xs font-semibold text-[#F2F7FF]">
            Sent To {Number(broadcastResult.sent || 0)} Players · {Number(broadcastResult.skipped_quiet_hours || 0)} Quiet Hours · {Number(broadcastResult.skipped_rg || 0)} RG Skipped
          </p>
        )}
      </SatinPanel>

      {/* Phase 6: 1-Click TOC Finale & Season Rollover + Sponsor ROI */}
      <div className="grid sm:grid-cols-2 gap-3">
        <SatinPanel depth="inset" className="p-3 space-y-2" data-testid="launch-toc-finale-card">
          <p className="text-xs font-semibold text-[#BDD0E2] uppercase">1-Click Launch TOC Finale</p>
          <p className="text-[11px] text-[#9FB3C8]">Create The Championship Finale, Auto-Register All Qualifiers With Earned Stacks, And Queue Seat Cards.</p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <label className="text-[11px] text-[#9FB3C8] sm:col-span-3">Finale Name
              <SatinInput value={finale.name} onChange={e => setFinale(f => ({ ...f, name: e.target.value }))} placeholder="Quarterly TOC Finale" />
            </label>
            <label className="text-[11px] text-[#9FB3C8] sm:col-span-2">Scheduled Start
              <SatinInput type="datetime-local" value={finale.scheduled_start} onChange={e => setFinale(f => ({ ...f, scheduled_start: e.target.value }))} />
            </label>
            <label className="text-[11px] text-[#9FB3C8]">Buy-In $
              <SatinInput type="number" min="0" value={finale.buyin_amount} onChange={e => setFinale(f => ({ ...f, buyin_amount: e.target.value }))} />
            </label>
          </div>
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <SatinButton
              size="sm"
              variant="primary"
              disabled={busy || !finale.name.trim()}
              onClick={async () => {
                const r = await act(
                  {
                    action: 'launch_toc_finale',
                    name: finale.name.trim(),
                    scheduled_start: finale.scheduled_start || undefined,
                    buyin_amount: Math.max(0, Number(finale.buyin_amount) || 0),
                  },
                  { success: 'TOC Finale Launched', reload: false }
                );
                if (r.ok) setFinaleResult(r.data || null);
              }}
            >
              Launch TOC Finale
            </SatinButton>
            {finaleResult && (
              <span className="text-xs font-semibold text-[#F2F7FF]">
                {Number(finaleResult.registered_count || 0)} Registered · {Number(finaleResult.print_jobs_queued || 0)} Print Jobs Queued
              </span>
            )}
            {finaleResult?.print_error && (
              <span role="alert" className="text-xs font-semibold text-[#F87171]">{finaleResult.print_error}</span>
            )}
          </div>
        </SatinPanel>

        <SatinPanel depth="inset" className="p-3 space-y-2" data-testid="rollover-season-card">
          <p className="text-xs font-semibold text-[#BDD0E2] uppercase">1-Click Roll Over To Next Season</p>
          <p className="text-[11px] text-[#9FB3C8]">Clone Scoring Rules, Shift Season Dates, Carry The Roster, And Tag Your Defending Champion.</p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <label className="text-[11px] text-[#9FB3C8] sm:col-span-2">Next Season Name
              <SatinInput value={rollover.name} onChange={e => setRollover(r => ({ ...r, name: e.target.value }))} placeholder="League Name" />
            </label>
            <label className="text-[11px] text-[#9FB3C8]">Season Label
              <SatinInput value={rollover.season} onChange={e => setRollover(r => ({ ...r, season: e.target.value }))} placeholder="Q1 2027" />
            </label>
          </div>
          <div className="flex items-center gap-3 flex-wrap text-xs text-[#BDD0E2]">
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={rollover.carry_roster}
                onChange={e => setRollover(r => ({ ...r, carry_roster: e.target.checked }))}
              />
              Carry Roster
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={rollover.tag_defending_champion}
                onChange={e => setRollover(r => ({ ...r, tag_defending_champion: e.target.checked }))}
              />
              Tag Defending Champion
            </label>
            <label className="flex items-center gap-1 text-[11px] text-[#9FB3C8]">
              Shift Days
              <input
                type="number"
                min="7"
                max="365"
                value={rollover.shift_days}
                onChange={e => setRollover(r => ({ ...r, shift_days: e.target.value }))}
                className="w-16 px-2 py-1 rounded bg-[#0D192E] border border-[#1B3753] text-xs text-[#F2F7FF]"
              />
            </label>
          </div>
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <SatinButton
              size="sm"
              variant="primary"
              disabled={busy || !rollover.name.trim()}
              onClick={async () => {
                const r = await act(
                  {
                    action: 'rollover_season',
                    name: rollover.name.trim(),
                    season: rollover.season.trim() || undefined,
                    shift_days: Math.max(1, Number(rollover.shift_days) || 90),
                    carry_roster: rollover.carry_roster,
                    tag_defending_champion: rollover.tag_defending_champion,
                  },
                  { success: 'Rolled Over To Next Season' }
                );
                if (r.ok) setRolloverResult(r.data || null);
              }}
            >
              Roll Over To Next Season
            </SatinButton>
            {rolloverResult && (
              <span className="text-xs font-semibold text-[#F2F7FF]">
                Created {rolloverResult.name} ({Number(rolloverResult.carried_members || 0)} Carried)
              </span>
            )}
          </div>
        </SatinPanel>
      </div>

      {sponsorRoi && (
        <SatinPanel depth="inset" className="p-3 space-y-2" data-testid="sponsor-roi-card">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <p className="text-xs font-semibold text-[#BDD0E2] uppercase">
              Sponsor ROI &amp; Impressions{sponsorRoi.sponsor_name ? ` · ${sponsorRoi.sponsor_name}` : ''}
            </p>
            <span className="text-xs font-bold text-[#F2F7FF] font-mono">
              {Number(sponsorRoi.totals?.impressions || 0).toLocaleString()} Impressions · {Number(sponsorRoi.totals?.clicks || 0).toLocaleString()} Clicks · {Number(sponsorRoi.totals?.ctr_pct || 0).toFixed(2)}% CTR
            </span>
          </div>
          {asArray(sponsorRoi.surfaces).length > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {asArray(sponsorRoi.surfaces).map((surf) => (
                <div key={surf.surface} className="p-2 rounded bg-[#0D192E] border border-[#1B3753] text-xs">
                  <p className="font-bold uppercase text-[#9FB3C8] text-[10px]">{surf.surface}</p>
                  <p className="text-[#F2F7FF] font-mono mt-0.5">
                    {Number(surf.impressions || 0).toLocaleString()} Imp · {Number(surf.clicks || 0).toLocaleString()} Clicks · {Number(surf.ctr_pct || 0).toFixed(2)}%
                  </p>
                </div>
              ))}
            </div>
          )}
        </SatinPanel>
      )}

      {checklist && (
        <SatinPanel depth="inset" className="p-3 space-y-1">
          <p className="text-xs font-semibold text-[#BDD0E2] uppercase">Season-End Checklist</p>
          {asArray(checklist.steps).map(st => (
            <p key={st.id} className={`text-xs ${st.done ? 'text-[#F2F7FF]' : 'text-[#9FB3C8]'}`}>{st.done ? 'Done' : 'To Do'} · {st.label}</p>
          ))}
        </SatinPanel>
      )}
      {revenue && revenue.league_nights && (
        <SatinPanel depth="inset" className="p-3 space-y-1">
          <p className="text-xs font-semibold text-[#BDD0E2] uppercase">League Nights Versus Other Nights</p>
          <p className="text-xs text-[#F2F7FF]">League Nights ({revenue.league_nights.nights}): {money(revenue.league_nights.revenue)} Average · {revenue.league_nights.players} Players · {revenue.league_nights.hours} Hours Played</p>
          {revenue.other_nights && <p className="text-xs text-[#BDD0E2]">Other Nights ({revenue.other_nights.nights}): {money(revenue.other_nights.revenue)} Average · {revenue.other_nights.players} Players · {revenue.other_nights.hours} Hours Played</p>}
          {revenue.lift_pct !== null && <p className="text-xs font-bold text-[#F2F7FF]">League Nights Bring {revenue.lift_pct >= 0 ? `${revenue.lift_pct}% More` : `${Math.abs(revenue.lift_pct)}% Less`} Revenue{revenue.player_lift_pct !== null ? ` And ${revenue.player_lift_pct >= 0 ? `${revenue.player_lift_pct}% More` : `${Math.abs(revenue.player_lift_pct)}% Fewer`} Players` : ''}</p>}
        </SatinPanel>
      )}
      <div className="grid sm:grid-cols-3 lg:grid-cols-5 gap-2">
        {awardList.map(([k, title, fmt]) => (
          <SatinPanel key={k} depth="inset" className="p-3">
            <p className="text-[10px] uppercase font-semibold text-[#9FB3C8]">{title}</p>
            {awards[k] ? (<><p className="text-sm font-bold text-white">{awards[k].player_name}</p><p className="text-[11px] text-[#BDD0E2]">{fmt(awards[k])}</p></>) : <p className="text-[11px] text-[#5E7591]">Not Yet Awarded</p>}
          </SatinPanel>
        ))}
      </div>

      {cfg.teams_enabled && asArray(board.team_standings).length > 0 && (
        <SatinPanel depth="inset" className="p-3 space-y-1">
          <p className="text-xs font-semibold text-[#BDD0E2] uppercase">Team Leaderboard</p>
          {board.team_standings.map(t => <p key={t.team_name} className="text-sm text-[#F2F7FF] flex justify-between"><span>#{t.rank} {t.team_name} · {t.members} Players</span><span className="font-bold">{t.points} Pts</span></p>)}
        </SatinPanel>
      )}

      {regional && asArray(regional.feeder_leagues).length > 0 && (
        <SatinPanel depth="inset" className="p-3 space-y-2">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <p className="text-xs font-semibold text-[#BDD0E2] uppercase">Regional Circuit Rollup ({regional.feeder_leagues.length} Feeder Leagues)</p>
            <SatinButton
              size="sm"
              variant="primary"
              disabled={busy || !isManager}
              onClick={async () => {
                const r = await act(
                  { action: 'push_circuit_rules', include_sponsor: true },
                  { success: 'Circuit Rules And Sponsor Pushed To Feeders', reload: false }
                );
                if (r.ok) setCircuitPushResult(r.data || null);
              }}
            >
              Push Rules &amp; Sponsor To Feeders
            </SatinButton>
          </div>
          {circuitPushResult && (
            <p className="text-xs font-semibold text-[#F2F7FF]">
              Updated {Number(circuitPushResult.updated_feeders || 0)} Feeders{asArray(circuitPushResult.feeder_names).length ? ` · ${asArray(circuitPushResult.feeder_names).join(', ')}` : ''}
            </p>
          )}
          {asArray(regional.standings).slice(0, 10).map(r => (
            <p key={r.player_key} className="text-sm text-[#F2F7FF] flex justify-between">
              <span>#{r.rank} {r.player_name} · {r.events_played} Events · {r.feeder_count} Rooms</span>
              <span className="font-bold">{r.points} Pts</span>
            </p>
          ))}
        </SatinPanel>
      )}

      <SatinPanel depth="inset" className="p-3 space-y-2">
        <p className="text-xs font-semibold text-[#BDD0E2] uppercase">Attendance And Churn</p>
        {!insights ? <Loader2 className="w-4 h-4 animate-spin text-[#F2F7FF]" aria-label="Loading" /> : (
          <>
            <p className="text-[11px] text-[#9FB3C8]">Average Field {insights.average_field} · {insights.unique_players} Unique Players · {insights.returning_rate}% Came Back For 2+ Events</p>
            <div className="flex items-end gap-1 h-24" aria-label="Players Per Event">
              {asArray(insights.events).map(e => (
                <div key={e.tournament_id} className="flex-1 bg-[#1054AE] rounded-t min-w-[6px]" style={{ height: `${Math.max(6, (e.players / maxPlayers) * 100)}%` }} title={`${e.event_date || ''}: ${e.players} Players`} />
              ))}
            </div>
            {asArray(insights.at_risk_regulars).length > 0 && (
              <div className="space-y-1">
                <p className="text-[11px] text-[#F2F7FF]">At-Risk Regulars ({insights.at_risk_regulars.length} Missed The Last 2 Events)</p>
                {insights.at_risk_regulars.slice(0, 20).map(p => {
                  const memberId = String(p.player_key || '').startsWith('m:') ? String(p.player_key).slice(2) : null;
                  return (
                    <div key={p.player_key} className="flex items-center gap-2 text-xs">
                      <span className="flex-1 text-[#BDD0E2]">{p.player_name} · Played {p.events_played}</span>
                      {isManager && memberId && (winbackSent.has(p.player_key) ? <Badge tone="green">Message Sent</Badge> : (
                        <SatinButton size="sm" disabled={busy} onClick={async () => {
                          try {
                            const res = await commanderFetch('/api/commander/ai/churn-winback', {
                              method: 'POST', headers: { 'Content-Type': 'application/json' },
                              body: JSON.stringify({ venue_id: staff?.venue_id, member_id: memberId, comp_amount: 0, message: `We Miss You At ${league.name}! Your Seat Is Waiting This Week.`, channels: ['in_app'] }),
                            });
                            const json = await readJson(res);
                            if (apiFailed(res, json)) { showToast?.('error', errText(json, 'Could Not Send The Message')); return; }
                            setWinbackSent(prev => new Set(prev).add(p.player_key));
                            showToast?.('success', 'Win-Back Message Sent');
                          } catch { showToast?.('error', 'Could Not Send The Message'); }
                        }}>Send Win-Back</SatinButton>
                      ))}
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </SatinPanel>

      <SatinPanel depth="inset" className="p-3 space-y-2">
        <p className="text-xs font-semibold text-[#BDD0E2] uppercase">Season Prize Pool {payouts ? money(payouts.pool) : ''}{payouts && payouts.accrued > 0 ? ` (Accrued Withholding ${money(payouts.accrued)})` : ''}</p>
        {asArray(payouts?.ladder).map(p => {
          const executePaySeasonPlace = async ({ idOverride, w9Resolution } = {}) => {
            const r = await act(
              {
                action: 'pay_place',
                place: p.place,
                ...idOverridePayload(idOverride),
                ...w9GatePayload(w9Resolution),
              },
              { success: 'Season Prize Paid And Logged', reload: false, quietError: true }
            );
            if (r.ok) {
              idStop.close();
              w9Gate.close();
              loadPayouts();
              return;
            }
            if (idStop.ask(r.json, {
              detail: `Pay ${money(p.amount)} To ${p.player_name}`,
              retry: (ov) => executePaySeasonPlace({ idOverride: ov, w9Resolution }),
            })) return;
            if (w9Gate.ask(r.json, {
              detail: `Pay ${money(p.amount)} To ${p.player_name}`,
              recipientName: p.player_name || '',
              retry: (w9) => executePaySeasonPlace({ idOverride, w9Resolution: w9 }),
            })) return;
            const msg = errText(r.json, 'Season Prize Payout Failed');
            if (w9Gate.active && w9Resolution) {
              w9Gate.fail(msg);
              return;
            }
            if (idOverride) {
              idStop.fail(msg);
              return;
            }
            showToast?.('error', msg);
          };
          return (
          <div key={p.place} className="flex items-center gap-2 text-sm flex-wrap">
            <span className="flex-1 text-[#F2F7FF]">#{p.place} {p.player_name || 'TBD'} · {p.pct}% · {money(p.amount)}</span>
            {p.paid ? <Badge tone="green">Paid {new Date(p.paid.paid_at).toLocaleDateString()}</Badge> : payouts?.season_completed && isManager && p.amount > 0 && p.player_name && (
              <SatinButton size="sm" variant="primary" disabled={busy} onClick={async () => {
                const ok = await askConfirm(`Pay ${money(p.amount)} To ${p.player_name} From The Cage? It Is Logged On Today's Cage Ledger And Tax Records.`);
                if (!ok) return;
                await executePaySeasonPlace();
              }}>Pay Through Cage</SatinButton>
            )}
          </div>
          );
        })}
        {payouts && !payouts.season_completed && <p className="text-[11px] text-[#9FB3C8]">Prizes Are Paid Through The Cage Once The Season Is Archived.</p>}
        {payouts && Number(league.prize_pool) > 0 && Number(payouts.pool) < Number(league.prize_pool) && (
          <p className="text-[11px] text-[#F2F7FF]">Funded {money(payouts.pool)} Of The {money(league.prize_pool)} Target. Each Place Is Paid Its Share Of What Was Actually Funded.</p>
        )}
        {isManager && <SatinButton size="sm" onClick={exportPayouts}><span className="inline-flex items-center gap-1"><Download className="w-3.5 h-3.5" aria-hidden="true" />Export Payouts For Accounting</span></SatinButton>}
      </SatinPanel>

      <div className="grid sm:grid-cols-2 gap-2">
        <SatinPanel depth="inset" className="p-3 space-y-2">
          <p className="text-xs font-semibold text-[#BDD0E2] uppercase">Share And Print</p>
          <div className="flex gap-2 flex-wrap">
            <SatinButton size="sm" onClick={() => window.open(`/commander/leagues/print?league_id=${league.id}`, '_blank')}><span className="inline-flex items-center gap-1"><Printer className="w-3.5 h-3.5" aria-hidden="true" />Rules Poster</span></SatinButton>
            <SatinButton size="sm" onClick={() => window.open(`/commander/leagues/print?league_id=${league.id}&lang=es`, '_blank')}><span className="inline-flex items-center gap-1"><Printer className="w-3.5 h-3.5" aria-hidden="true" />Spanish Poster</span></SatinButton>
            <SatinButton size="sm" onClick={() => window.open(`/commander/leagues/print?league_id=${league.id}&sheet=standings`, '_blank')}><span className="inline-flex items-center gap-1"><Printer className="w-3.5 h-3.5" aria-hidden="true" />Standings Sheet</span></SatinButton>
            <SatinButton size="sm" onClick={openPromoKit}><span className="inline-flex items-center gap-1"><Printer className="w-3.5 h-3.5" aria-hidden="true" />Printable League Promo Kit</span></SatinButton>
            <SatinButton size="sm" onClick={async () => {
              try {
                const url = await drawLeagueRecapCard({ league, board });
                const a = document.createElement('a');
                a.href = url;
                a.download = `${String(league.name).toLowerCase().replace(/[^a-z0-9]+/g, '-')}-week-${board.summary.total_events}-recap.png`;
                a.click();
                act({ action: 'recap_shared', week: board.summary.total_events }, { reload: false });
                showToast?.('success', 'Weekly Recap Card Downloaded');
              } catch {
                showToast?.('error', 'Could Not Draw The Recap Card');
              }
            }}><span className="inline-flex items-center gap-1"><ImageIcon className="w-3.5 h-3.5" aria-hidden="true" />Weekly Recap Card</span></SatinButton>
            <SatinButton
              size="sm"
              disabled={busy || Boolean(cfg.practice)}
              onClick={async () => {
                const r = await act({ action: 'publish_social_recap' }, { reload: false });
                if (r.ok) {
                  if (r.data?.published) showToast?.('success', r.data?.deduplicated ? 'Standings Recap Already Posted For This Week' : 'Standings Recap Posted To Venue Social Page');
                  else showToast?.('error', 'Link A Venue Social Page First To Auto-Post Standings');
                }
              }}
            >
              Post To Venue Social Page
            </SatinButton>
          </div>
          <label className="block text-[11px] text-[#9FB3C8]"><span className="inline-flex items-center gap-1"><Code className="w-3 h-3" aria-hidden="true" />Website Embed Code{cfg.public_standings ? '' : ' (Turn On Public Standings In Edit League)'}</span>
            <SatinTextarea readOnly rows={3} value={embedCode} onFocus={e => e.target.select()} />
          </label>
          <SatinButton size="sm" onClick={async () => { try { await navigator.clipboard.writeText(embedCode); showToast?.('success', 'Embed Code Copied'); } catch { showToast?.('error', 'Copy Failed, Select The Code Instead'); } }}>Copy Embed Code</SatinButton>
        </SatinPanel>

        <SatinPanel depth="inset" className="p-3 space-y-2">
          <p className="text-xs font-semibold text-[#BDD0E2] uppercase">Rules Lock And Hall Of Fame</p>
          <p className="text-[11px] text-[#9FB3C8]">{cfg.rules_locked ? `Scoring Rules Are Locked (Verification Digest: ${rulesDigest}). Floor Staff Cannot Change The Formula Without A Manager PIN.` : 'Lock The Scoring Rules So A Live Race Cannot Be Changed By Accident.'}</p>
          {cfg.rules_locked && !isManager && (
            <SatinInput type="password" inputMode="numeric" placeholder="Manager PIN" value={pin} onChange={e => setPin(e.target.value)} className="max-w-[160px]" />
          )}
          <SatinButton size="sm" disabled={busy} onClick={() => act({ action: cfg.rules_locked ? 'unlock_rules' : 'lock_rules', manager_pin: pin || undefined }, { success: cfg.rules_locked ? 'Rules Unlocked' : 'Rules Locked' }).then(r => { if (r.ok) setPin(''); })}>
            <span className="inline-flex items-center gap-1">{cfg.rules_locked ? <Unlock className="w-3.5 h-3.5" aria-hidden="true" /> : <Lock className="w-3.5 h-3.5" aria-hidden="true" />}{cfg.rules_locked ? 'Unlock Rules' : 'Lock Scoring Rules'}</span>
          </SatinButton>
          <div className="pt-2 border-t border-[#1B3753]">
            <SatinButton size="sm" variant="primary" disabled={busy || !isManager} onClick={async () => {
              const ok = await askConfirm('Archive This Season To The Hall Of Fame? The Champion, Podium And Final Standings Are Locked Forever And The League Is Marked Completed.');
              if (!ok) return;
              await act({ action: 'archive_season' }, { success: 'Season Archived To The Hall Of Fame' });
              loadPayouts();
            }}><span className="inline-flex items-center gap-1"><Crown className="w-3.5 h-3.5" aria-hidden="true" />Archive Season To Hall Of Fame</span></SatinButton>
          </div>
          <div className="pt-2 border-t border-[#1B3753] space-y-2">
            <p className="text-[11px] font-semibold text-[#BDD0E2] uppercase">Start The Next Season</p>
            <div className="grid grid-cols-2 gap-2">
              <SatinInput aria-label="Next Season Name" value={next.name} onChange={e => setNext(n => ({ ...n, name: e.target.value }))} placeholder="League Name" />
              <SatinInput aria-label="Season Label" value={next.season} onChange={e => setNext(n => ({ ...n, season: e.target.value }))} placeholder="Q1 2027" />
              <SatinInput type="date" aria-label="Season Start" value={next.start} onChange={e => setNext(n => ({ ...n, start: e.target.value }))} />
              <SatinInput type="date" aria-label="Season End" value={next.end} onChange={e => setNext(n => ({ ...n, end: e.target.value }))} />
            </div>
            <div className="flex gap-2 flex-wrap">
              <SatinChip selected={next.carry} onClick={() => setNext(n => ({ ...n, carry: !n.carry }))}>{next.carry ? 'Carry Roster And Teams' : 'Start With An Empty Roster'}</SatinChip>
              <SatinButton size="sm" variant="primary" disabled={busy || !isManager || !next.start || !next.end} onClick={() => act({ action: 'start_next_season', name: next.name, season: next.season, season_start: next.start, season_end: next.end, carry_roster: next.carry, carry_teams: next.carry }, { success: 'Next Season Created' })}>Create Next Season</SatinButton>
              <SatinButton size="sm" disabled={busy} onClick={async () => {
                try {
                  const res = await commanderFetch('/api/commander/leagues/templates', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ league_id: league.id }) });
                  const json = await readJson(res);
                  if (apiFailed(res, json)) { showToast?.('error', errText(json, 'Could Not Save The Template')); return; }
                  showToast?.('success', 'Saved To Your League Templates On The Leagues Page');
                  onTemplateSaved?.();
                } catch { showToast?.('error', 'Could Not Save The Template'); }
              }}>Save As Template</SatinButton>
            </div>
          </div>
          {asArray(board.hall_of_fame).length > 0 && (
            <div className="space-y-0.5 text-[11px]">
              {board.hall_of_fame.slice(0, 8).map(h => <p key={h.id} className="text-[#F2F7FF]">{h.league_name}{h.season_label ? ` (${h.season_label})` : ''}: {h.champion_name} · {h.points} Pts</p>)}
            </div>
          )}
        </SatinPanel>
      </div>
      {idStop.modal}
      {w9Gate.modal}
    </div>
  );
}

function NoShowPanel({ tid, revision, act, busy }) {
  const [seats, setSeats] = useState(null);
  const [last, setLast] = useState(null);
  const load = useCallback(() => {
    commanderFetch(`/api/commander/tournaments/${tid}/entries`).then(readJson)
      .then(json => setSeats(asArray(apiData(json)?.entries).filter(e => e.status !== 'cancelled' && e.metadata?.league_qualifier_of)))
      .catch(() => setSeats([]));
  }, [tid]);
  // revision changes after Seat N Qualifiers, so newly seated players appear.
  useEffect(() => { load(); }, [load, revision]);
  if (!seats || !seats.length) return null;
  return (
    <SatinPanel depth="inset" className="p-3 space-y-1 text-xs">
      <p className="font-semibold text-[#BDD0E2] uppercase">Seated Qualifiers · Mark A No-Show To Offer The Seat To The Next Player Below The Cut</p>
      {last && <p className="text-[#F2F7FF]">{last.no_show} Removed{last.alternate ? `. ${last.alternate.player_name} (#${last.alternate.rank}) Takes Table ${last.alternate.table} Seat ${last.alternate.seat}` : '. No Alternate Was Eligible'}</p>}
      {seats.map(e => (
        <div key={e.id} className="flex items-center gap-2">
          <span className="flex-1 text-[#F2F7FF]">#{e.metadata?.league_rank} {e.player_name} · Table {e.table_number} Seat {e.seat_number}</span>
          <SatinButton size="sm" disabled={busy} onClick={async () => {
            const r = await act({ action: 'championship_no_show', tournament_id: tid, entry_id: e.id }, { success: 'Seat Offered To The Next Alternate', reload: false });
            if (r.ok) { setLast(r.data); load(); }
          }}>No-Show</SatinButton>
        </div>
      ))}
    </SatinPanel>
  );
}

// ───────────────────────────────────────────────────────── Integrity ──

function IntegrityTab({ league, cfg, board, act, busy, view, isManager, askConfirm }) {
  const [data, setData] = useState(null);
  const [reason, setReason] = useState('');
  const [answers, setAnswers] = useState({});
  const [cancelDate, setCancelDate] = useState('');
  const [cancelWhy, setCancelWhy] = useState('');
  const load = useCallback(() => { view('integrity').then(setData).catch(() => setData({ failed: true })); }, [view]);
  useEffect(() => { load(); }, [load]);
  if (!data) return <Loader2 className="w-5 h-5 animate-spin text-[#F2F7FF]" aria-label="Loading" />;
  if (data.failed) return <p className="text-sm text-[#F87171]">Could Not Load The Integrity Review</p>;
  const fin = data.finalization || {};
  const run = async (payload, success) => { const r = await act(payload, { success }); if (r.ok) load(); return r; };
  return (
    <div className="space-y-3">
      <SatinPanel depth="inset" className="p-3 space-y-2">
        <p className="text-xs font-semibold text-[#BDD0E2] uppercase">Final Standings Review</p>
        {fin.finalized ? (
          <p className="text-xs text-[#F2F7FF]">
            Published {new Date(fin.finalized_at).toLocaleString()} By {fin.finalized_by || 'Staff'}. Players Can Review Until {new Date(fin.review_until).toLocaleString()}.
            {fin.open_disputes ? ` ${fin.open_disputes} Open Question${fin.open_disputes === 1 ? '' : 's'}.` : ''} {fin.payable ? 'Prizes Can Now Be Paid.' : 'Prizes Are Held Until The Review Ends And Every Question Is Answered.'}
          </p>
        ) : (
          <p className="text-xs text-[#9FB3C8]">Publish The Final Standings Before Paying Prizes. Players Get {cfg.dispute_window_hours} Hours To Raise A Question, And The Cage Pays The Published Order.</p>
        )}
        <div className="flex gap-2 flex-wrap items-end">
          {!fin.finalized && <SatinButton variant="primary" disabled={busy || !isManager} onClick={async () => {
            const ok = await askConfirm('Publish The Final Standings For Player Review? Prizes Are Paid In This Order Once The Review Ends.');
            if (ok) run({ action: 'finalize_standings' }, 'Final Standings Published For Review');
          }}>Publish Final Standings</SatinButton>}
          {fin.finalized && isManager && (
            <>
              <SatinInput aria-label="Reason To Reopen" value={reason} onChange={e => setReason(e.target.value)} placeholder="Reason To Reopen" className="max-w-[240px]" />
              <SatinButton disabled={busy || reason.trim().length < 3} onClick={() => run({ action: 'reopen_standings', reason }, 'Standings Reopened').then(r => { if (r.ok) setReason(''); })}>Reopen</SatinButton>
            </>
          )}
        </div>
        {data.cut_line_tie && <p className="text-xs text-[#F2F7FF]">{data.cut_line_tie.message}: {data.cut_line_tie.players.map(p => `#${p.rank} ${p.player_name}`).join(', ')}</p>}
      </SatinPanel>

      <SatinPanel depth="inset" className="p-3 space-y-2">
        <p className="text-xs font-semibold text-[#BDD0E2] uppercase">Player Questions ({asArray(data.disputes).filter(d => d.status === 'open').length} Open)</p>
        {asArray(data.disputes).length === 0 ? <p className="text-[11px] text-[#9FB3C8]">No Questions From Players</p> : data.disputes.map(d => (
          <div key={d.id} className="text-xs space-y-1 border-b border-[#1B3753] pb-2">
            <p className="text-[#F2F7FF]">{d.player_name}: {d.message}</p>
            <p className="text-[#9FB3C8]">{new Date(d.opened_at).toLocaleString()} · {d.status === 'open' ? 'Open' : `Answered By ${d.resolved_by || 'Staff'}: ${d.resolution}`}</p>
            {d.status === 'open' && (
              <div className="flex gap-2">
                <SatinInput aria-label="Answer" value={answers[d.id] || ''} onChange={e => setAnswers(a => ({ ...a, [d.id]: e.target.value }))} placeholder="What You Checked And Decided" />
                <SatinButton size="sm" variant="primary" disabled={busy || (answers[d.id] || '').trim().length < 3} onClick={() => run({ action: 'resolve_dispute', dispute_id: d.id, resolution: answers[d.id] }, 'Answer Recorded')}>Answer</SatinButton>
              </div>
            )}
          </div>
        ))}
      </SatinPanel>

      <SatinPanel depth="inset" className="p-3 space-y-1">
        <p className="text-xs font-semibold text-[#BDD0E2] uppercase">Soft-Play And Collusion Signals</p>
        <p className="text-[11px] text-[#9FB3C8]">Patterns Worth A Look, Never Automatic Penalties.</p>
        {asArray(data.signals).length === 0 ? <p className="text-[11px] text-[#9FB3C8]">Nothing Unusual This Season</p> : data.signals.map((g, i) => <p key={i} className="text-xs text-[#F2F7FF]">{g.message}</p>)}
      </SatinPanel>

      <SatinPanel depth="inset" className="p-3 space-y-1">
        <p className="text-xs font-semibold text-[#BDD0E2] uppercase">Off The Board</p>
        {asArray(data.removed).length === 0 ? <p className="text-[11px] text-[#9FB3C8]">Everyone With Points Is Eligible</p> : data.removed.map(r => (
          <p key={r.player_key} className="text-xs text-[#F2F7FF]">{r.player_name}: {r.reason === 'moved' ? 'Moved To Another Division' : 'Self-Excluded Or Banned, No Rank, Seat Or Prize'}</p>
        ))}
      </SatinPanel>

      <SatinPanel depth="inset" className="p-3 space-y-2">
        <p className="text-xs font-semibold text-[#BDD0E2] uppercase">Cancelled Weeks</p>
        {asArray(data.cancelled_weeks).map(w => (
          <div key={w.date} className="flex items-center gap-2 text-xs">
            <span className="flex-1 text-[#F2F7FF]">{w.date} · {w.reason}</span>
            <SatinButton size="sm" disabled={busy} onClick={() => run({ action: 'restore_week', date: w.date }, 'Week Restored')}>Restore</SatinButton>
          </div>
        ))}
        <div className="flex gap-2 flex-wrap items-end">
          <SatinInput type="date" aria-label="Cancelled Week" value={cancelDate} onChange={e => setCancelDate(e.target.value)} className="max-w-[170px]" />
          <SatinInput aria-label="Reason" value={cancelWhy} onChange={e => setCancelWhy(e.target.value)} placeholder="Weather, Holiday" className="max-w-[200px]" />
          <SatinButton disabled={busy || !cancelDate} onClick={() => run({ action: 'cancel_week', date: cancelDate, reason: cancelWhy }, 'Week Cancelled').then(r => { if (r.ok) { setCancelDate(''); setCancelWhy(''); } })}>Cancel Week</SatinButton>
        </div>
      </SatinPanel>

      <SatinPanel depth="inset" className="p-3 space-y-1">
        <p className="text-xs font-semibold text-[#BDD0E2] uppercase">Merged Players</p>
        {asArray(data.merges).length === 0 ? <p className="text-[11px] text-[#9FB3C8]">No Merges</p> : data.merges.map(m => (
          <div key={m.from_key} className="flex items-center gap-2 text-xs">
            <span className="flex-1 text-[#F2F7FF]">{m.from_name || 'Merged Record'} Into {m.to_name || 'Kept Record'}</span>
            {isManager && <SatinButton size="sm" disabled={busy} onClick={() => run({ action: 'undo_merge', from_key: m.from_key, from_name: m.from_name }, 'Merge Undone')}>Undo Merge</SatinButton>}
          </div>
        ))}
      </SatinPanel>
    </div>
  );
}

// ───────────────────────────────────────────────────────────── Audit ──

function AuditTab({ view }) {
  const [rows, setRows] = useState(null);
  useEffect(() => { view('audit').then(d => setRows(asArray(d.audit))).catch(() => setRows([])); }, [view]);
  if (!rows) return <Loader2 className="w-5 h-5 animate-spin text-[#F2F7FF]" aria-label="Loading" />;
  if (!rows.length) return <SatinPanel depth="inset" className="p-4 text-sm text-[#9FB3C8]">No Changes Recorded Yet</SatinPanel>;
  const exportCsv = async () => {
    const { downloadCsv } = await import('../../../lib/commander/reportExport');
    downloadCsv({ filename: 'league-audit-log.csv', headers: ['When', 'Who', 'Action', 'Summary'], rows: rows.map(r => [new Date(r.created_at).toLocaleString(), r.actor_name || '', r.action, r.summary]) });
  };
  return (
    <div className="space-y-2">
      <div className="flex justify-end"><SatinButton size="sm" onClick={exportCsv}><span className="inline-flex items-center gap-1"><Download className="w-3.5 h-3.5" aria-hidden="true" />Export Audit Log</span></SatinButton></div>
      {rows.map(r => (
        <SatinPanel key={r.id} depth="row" className="px-3 py-2 text-xs">
          <p className="text-white">{r.summary}</p>
          <p className="text-[#9FB3C8]">{new Date(r.created_at).toLocaleString()} · {r.actor_name || 'System'} · {String(r.action).replace(/_/g, ' ').toUpperCase()}</p>
        </SatinPanel>
      ))}
    </div>
  );
}
