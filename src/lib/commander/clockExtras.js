/**
 * TOURNAMENT CLOCK EXTRAS (Clock Builder Phase 2, 2026-12-13)
 *
 * Records the optional clock tiles read that the clock feeds did not carry:
 * re-entries, the last player eliminated, seating, the linked league's
 * standings, remaining mystery bounties and the room's next tournament, plus
 * the late registration countdown that follows unscheduled breaks.
 *
 * The public clock GET reports them only when a TV asks
 * (?include=extras&tiles=...), and only the tiles asked for. Nothing here
 * invents a value: a record that does not exist, or a read that fails, is
 * left out and its tile stays hidden. Player names leave as the public alias
 * unless the caller is the room's own staff or paired device.
 */
import { publicAlias } from './publicAlias';
import { readAllPages } from './pagedRead';
import { fetchVenueBusinessContext } from './venueTimeZone';
import { leagueForLiveTournament, sortStandingsByTiebreakers } from './leagueStandings';
import { calculateEventPoints, getScoringLabel, parseLeagueConfig } from './leagueConfig';
import { cutLineCount } from './leagueBoard';

export const CLOCK_EXTRA_TILES = Object.freeze(['re_entries', 'last_eliminated', 'seating', 'league_standings', 'mystery_bounties', 'next_tournament']);
const NOT_STARTED = ['scheduled', 'registration', 'registering'];
const SEATED = ['registered', 'seated', 'active'];
const num = value => (Number.isFinite(Number(value)) ? Number(value) : 0);

/** The tiles a request named, limited to the ones this module serves. */
export function requestedClockExtras(raw) {
  const asked = String(raw || '').split(',').map(part => part.trim().toLowerCase()).filter(Boolean);
  return CLOCK_EXTRA_TILES.filter(id => asked.includes(id));
}

/**
 * Late registration as the clock itself sees it. Registration stays open
 * through the break that follows its last level, exactly as the registration
 * desk enforces it, and an unscheduled break adds its own remaining time.
 * `counting` is false while the clock is stopped with no known end, so a TV
 * holds the number instead of counting down a paused clock.
 */
export function lateRegistrationFeed({ tournament, blindStructure = [], currentLevelIndex = 0, remainingSeconds = null, clockState = null, nowMs = Date.now() } = {}) {
  const levels = Math.round(num(tournament?.late_registration_levels));
  if (levels <= 0) return null;
  const status = tournament.status;
  const base = { at_ms: nowMs, seconds_left: null, counting: false };
  if (NOT_STARTED.includes(status)) return { ...base, open: true };
  if (['completed', 'cancelled'].includes(status)) return { ...base, open: false };
  const rows = Array.isArray(blindStructure) ? blindStructure : [];
  const index = Math.max(0, Math.round(num(currentLevelIndex)));
  let play = 0;
  for (let i = 0; i <= Math.min(index, rows.length - 1); i++) if (!rows[i]?.is_break) play++;
  if (!rows.length || play > levels) return { ...base, open: false };
  if (remainingSeconds === null || remainingSeconds === undefined || !Number.isFinite(Number(remainingSeconds))) return { ...base, open: true };
  let seconds = Math.max(0, Math.round(Number(remainingSeconds)));
  for (let i = index + 1; i < rows.length; i++) {
    const row = rows[i], length = Math.max(0, Math.round(num(row?.duration ?? row?.duration_minutes) * 60));
    if (row?.is_break) {
      if (play >= levels) { seconds += length; break; }
      seconds += length;
    } else {
      play++;
      if (play > levels) break;
      seconds += length;
    }
  }
  const breakEnds = clockState?.on_break && clockState.break_ends_at ? new Date(clockState.break_ends_at).getTime() : NaN;
  const timedBreak = Number.isFinite(breakEnds);
  if (timedBreak) seconds += Math.max(0, Math.floor((breakEnds - nowMs) / 1000));
  return { ...base, open: true, seconds_left: seconds, counting: timedBreak || (Boolean(clockState?.isRunning) && status !== 'paused' && !clockState?.on_break) };
}

const entryName = entry => entry?.metadata?.ticket_name || entry?.player_name || '';
const shownName = (name, fullNames) => (fullNames ? (String(name || '').trim() || 'Player') : publicAlias(name));

/** Re-entries, the last elimination and seating from the entry rows. Pure. */
export function entryClockExtras(entries, { tiles = CLOCK_EXTRA_TILES, fullNames = false, seatsByTable = {}, defaultSeats = 9 } = {}) {
  const list = (Array.isArray(entries) ? entries : []).filter(entry => entry && entry.status !== 'cancelled');
  const out = {};
  if (tiles.includes('re_entries')) {
    out.reentries = list.filter(entry => entry.is_reentry === true || entry.metadata?.is_reentry === true).length;
  }
  if (tiles.includes('last_eliminated')) {
    const time = entry => { const at = Date.parse(entry.eliminated_at || ''); return Number.isFinite(at) ? at : 0; };
    const last = list.filter(entry => entry.status === 'eliminated')
      .sort((a, b) => time(b) - time(a) || (num(a.finish_position) || Infinity) - (num(b.finish_position) || Infinity))[0];
    out.last_eliminated = last ? { name: shownName(entryName(last), fullNames), place: num(last.finish_position) || null } : null;
  }
  if (tiles.includes('seating')) {
    const perTable = new Map();
    for (const entry of list) if (SEATED.includes(entry.status) && entry.table_number) perTable.set(entry.table_number, (perTable.get(entry.table_number) || 0) + 1);
    let seated = 0, open = 0;
    for (const [table, count] of perTable) {
      seated += count;
      open += Math.max(0, (num(seatsByTable[table]) || num(defaultSeats) || 9) - count);
    }
    out.seating = perTable.size ? { tables: perTable.size, seated, open_seats: open } : null;
  }
  return out;
}

/** Top remaining mystery bounty prizes from the vault summary the clock already computes. Pure. */
export function mysteryClockExtras(vault) {
  const tiers = (Array.isArray(vault?.tiers) ? vault.tiers : [])
    .filter(tier => num(tier?.amount) > 0 && num(tier?.remaining) > 0)
    .sort((a, b) => num(b.amount) - num(a.amount))
    .slice(0, 4).map(tier => ({ amount: num(tier.amount), remaining: num(tier.remaining) }));
  return tiers.length ? { tiers } : null;
}

/**
 * Read what the asked-for tiles need. Each part is independent: a failed read
 * is logged and left out, so one missing record never takes the others down.
 */
export async function loadClockExtras(supabase, { tournament, tiles, fullNames = false, mysteryVault = null, nowMs = Date.now() } = {}) {
  const want = id => tiles.includes(id);
  const extras = {};
  const part = async (name, read) => {
    try { await read(); } catch (err) { console.warn(`[clock extras] ${name} unavailable:`, err?.message || err); }
  };
  const jobs = [];

  if (want('re_entries') || want('last_eliminated') || want('seating')) jobs.push(part('entries', async () => {
    const { rows } = await readAllPages(() => supabase
      .from('commander_tournament_entries')
      .select('id, player_name, status, table_number, seat_number, finish_position, eliminated_at, is_reentry, metadata')
      .eq('tournament_id', tournament.id)
      .neq('status', 'cancelled'), { maxRows: 50000 });
    const seatsByTable = {};
    const tableNumbers = [...new Set(rows.filter(entry => SEATED.includes(entry.status)).map(entry => entry.table_number).filter(Boolean))];
    if (want('seating') && tableNumbers.length) {
      const { data, error } = await supabase.from('commander_tables').select('table_number, max_seats')
        .eq('venue_id', tournament.venue_id).in('table_number', tableNumbers).limit(100);
      if (error) throw error;
      for (const row of data || []) seatsByTable[row.table_number] = row.max_seats;
    }
    Object.assign(extras, entryClockExtras(rows, { tiles, fullNames, seatsByTable, defaultSeats: num(tournament.settings?.table_max) || 9 }));
  }));

  if (want('mystery_bounties')) extras.mystery_bounty = mysteryClockExtras(mysteryVault);

  if (want('league_standings')) jobs.push(part('league', async () => {
    const league = await leagueForLiveTournament(supabase, tournament);
    // A league whose owner turned public standings off is shown only on the room's own screens.
    if (!league || (!fullNames && league.config?.public_standings === false)) { extras.league = null; return; }
    const cfg = league.config || parseLeagueConfig(league.scoring_system);
    const { data, error } = await supabase.from('commander_league_standings')
      .select('player_name, points, wins, cashes, earnings, events_played, profiles(display_name)')
      .eq('league_id', league.id).gt('points', 0)
      .order('points', { ascending: false }).order('wins', { ascending: false }).limit(100);
    if (error) throw error;
    const sorted = sortStandingsByTiebreakers((data || []).map(row => ({
      player_name: row.profiles?.display_name || row.player_name || 'Player',
      points: num(row.points), wins: num(row.wins), cashes: num(row.cashes), earnings: num(row.earnings), events_played: num(row.events_played),
    })), cfg.tiebreakers);
    const cutRank = cutLineCount(cfg, sorted.length);
    const cutPoints = cutRank && cutRank <= sorted.length ? sorted[cutRank - 1]?.points ?? null : null;
    const fieldEst = Math.max(9, num(tournament.current_entries) || 18);
    const buyinAmt = num(tournament.buyin_amount);
    const pointsLadder = Array.from({ length: 9 }, (_, idx) => ({
      place: idx + 1,
      points: calculateEventPoints(
        { finish_position: idx + 1, knockouts: 0, cashed: idx < 3, early_bird: false, entries: 1 },
        cfg,
        { fieldSize: fieldEst, buyin: buyinAmt, multiplier: 1 }
      ),
    }));
    extras.league = sorted.length ? {
      league_id: league.id || null,
      name: league.name || null,
      scoring_label: getScoringLabel(league.scoring_system),
      cut_line_rank: cutRank,
      cut_line_points: cutPoints,
      points_ladder: pointsLadder,
      standings: sorted.slice(0, 5).map((row, i) => ({ rank: i + 1, name: shownName(row.player_name, fullNames), points: row.points })),
    } : null;
  }));

  if (want('next_tournament')) jobs.push(part('next tournament', async () => {
    const { data, error } = await supabase.from('commander_tournaments')
      .select('id, name, scheduled_start, buyin_amount, buyin_fee, status')
      .eq('venue_id', tournament.venue_id).in('status', ['scheduled', 'registration'])
      .gt('scheduled_start', new Date(nowMs).toISOString()).neq('id', tournament.id)
      .order('scheduled_start', { ascending: true }).limit(1);
    if (error) throw error;
    const next = (data || [])[0];
    if (!next) { extras.next_tournament = null; return; }
    let timeZone = null;
    try { ({ timeZone } = await fetchVenueBusinessContext(supabase, tournament.venue_id)); } catch { timeZone = null; }
    extras.next_tournament = { name: next.name, scheduled_start: next.scheduled_start,
      buyin_amount: num(next.buyin_amount), buyin_fee: num(next.buyin_fee), time_zone: timeZone || null };
  }));

  await Promise.all(jobs);
  return extras;
}
