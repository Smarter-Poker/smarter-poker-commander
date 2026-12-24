/**
 * TOURNAMENT WATCH (2026-12-14, Phase 4)
 *
 * Checks every real room's tournaments without anyone opening a screen.
 * Two modes, both run by the hub's Open Claw dispatcher through
 * pages/api/internal/tournament-watch.js:
 *
 *  - live (hourly): every running / paused / final-table event. The room's own
 *    money report must still load (a failure here is a live error on the
 *    screens staff are using), the cage must not have paid out more than the
 *    prize pool, and the chips on the tables must not exceed the chips ever
 *    issued (opening stacks + rebuys + add-ons).
 *  - money (nightly): every event that finished in the last 36 hours. The
 *    closeout must balance: no reconciliation errors and nothing over or short.
 *    (Bagged Day 1 flights stay 'paused', so the hourly live run holds their
 *    bags to the chip rule.)
 *
 * Read-only. Test events (settings.test_batch) and sandbox rooms are skipped.
 * A problem of severity 'error' makes the run fail, which is what pages.
 */
import { readAllPages } from './pagedRead';

export const RELAY_PURPOSE_TOURNAMENT_WATCH = 'commander-tournament-watch';
export const WATCH_MODES = Object.freeze(['live', 'money']);
const LIVE_STATUSES = ['running', 'paused', 'final_table'];
const LIVE_ENTRY = ['registered', 'seated', 'active', 'alternate', 'bagged'];
const MAX_EVENTS = 200;
export const SANDBOX_SOURCES = Object.freeze(['floor_sandbox_probe', 'tournament_practice_room']);

const money = (n) => Math.round((Number(n) || 0) * 100) / 100;

async function sandboxVenues(sb, venueIds) {
  if (!venueIds.length) return new Set();
  // Sandbox and practice rooms carry their provisioning marker in `source`
  // (scripts/sandbox/*.sql); the database also flags them is_sandbox.
  const { data, error } = await sb.from('poker_venues').select('id, source').in('id', venueIds);
  if (error) throw new Error(`venue read failed: ${error.message}`);
  return new Set((data || []).filter((v) => SANDBOX_SOURCES.includes(v.source)).map((v) => String(v.id)));
}

/** Chips ever issued to an event: each entry's first recorded stack, plus rebuys and add-ons. */
export function chipsIssued(tournament, entries, firstStacks) {
  let total = 0;
  for (const e of entries) {
    const opening = firstStacks.has(String(e.id)) ? Number(firstStacks.get(String(e.id))) : Number(tournament.starting_chips) || 0;
    total += Math.max(0, opening);
    total += (Number(e.rebuy_count) || 0) * (Number(tournament.rebuy_chips) || Number(tournament.starting_chips) || 0);
    if (e.addon_taken) total += Number(tournament.addon_chips) || Number(tournament.starting_chips) || 0;
  }
  return total;
}

async function chipCheck(sb, tournament) {
  const { rows: entries } = await readAllPages(() => sb
    .from('commander_tournament_entries')
    .select('id, status, current_chips, rebuy_count, addon_taken')
    .eq('tournament_id', tournament.id)
    .neq('status', 'cancelled'));
  const { rows: history } = await readAllPages(() => sb
    .from('commander_tournament_chip_history')
    .select('id, entry_id, chips, recorded_at')
    .eq('tournament_id', tournament.id));
  // Each entry's opening stack is its earliest chip-history row (the insert,
  // which already includes any bonus chips it was registered with).
  const ordered = [...history].sort((x, y) => String(x.recorded_at || '').localeCompare(String(y.recorded_at || '')) || Number(x.id) - Number(y.id));
  const firstStacks = new Map();
  for (const h of ordered) if (!firstStacks.has(String(h.entry_id))) firstStacks.set(String(h.entry_id), h.chips);
  const issued = chipsIssued(tournament, entries, firstStacks);
  const inPlay = entries.filter((e) => LIVE_ENTRY.includes(e.status)).reduce((t, e) => t + (Number(e.current_chips) || 0), 0);
  return { issued, inPlay };
}

/**
 * @param sb  service-role Supabase client
 * @param opts.mode  'live' | 'money'
 * @param opts.build  buildReconciliation(tournamentId, staff) from the reconciliation route
 */
export async function runTournamentWatch(sb, opts = {}) {
  const { mode, build, now = Date.now(), lookbackHours = 36 } = opts;
  if (!WATCH_MODES.includes(mode)) throw new Error(`unknown mode ${mode}`);
  const since = new Date(now - lookbackHours * 3600 * 1000).toISOString();
  let query = sb.from('commander_tournaments')
    .select('id, venue_id, name, status, ended_at, starting_chips, rebuy_chips, addon_chips, day_end_chip_counts, settings')
    .is('settings->>test_batch', null);
  query = mode === 'live'
    ? query.in('status', LIVE_STATUSES)
    : query.eq('status', 'completed').gte('ended_at', since);
  const { data, error } = await query.order('id').limit(MAX_EVENTS);
  if (error) return { ok: false, mode, checked: 0, problems: [], error: `tournament read failed: ${error.message}` };

  const sandbox = await sandboxVenues(sb, [...new Set((data || []).map((t) => t.venue_id).filter((v) => v != null))]);
  const events = (data || []).filter((t) => t.venue_id != null && !sandbox.has(String(t.venue_id)));
  const problems = [];
  const add = (t, code, severity, detail) => problems.push({ tournament_id: t.id, venue_id: t.venue_id, name: t.name, code, severity, detail });

  for (const t of events) {
    let rec;
    try {
      const built = await build(t.id, { id: 'tournament-watch', role: 'owner', venue_id: t.venue_id });
      if (built.error || !built.data) {
        add(t, 'MONEY_REPORT_FAILED', 'error', built.error?.message || `status ${built.status}`);
      } else rec = built.data;
    } catch (err) {
      add(t, 'MONEY_REPORT_FAILED', 'error', String(err?.message || err).slice(0, 200));
    }

    if (rec) {
      const paidOut = money(rec.variance?.cash_out?.actual);
      const pool = money(rec.derivation?.effective_prize_pool) + money(rec.derivation?.bounty_pool_collected);
      if (paidOut > pool + 0.01) add(t, 'PAID_OVER_POOL', 'error', `Cage Paid ${paidOut} Against A Pool Of ${pool}`);
      if (mode === 'money') {
        const errors = (rec.discrepancies || []).filter((d) => d.severity === 'error');
        for (const d of errors) add(t, d.code || 'RECONCILIATION_ERROR', 'error', String(d.message || '').slice(0, 300));
        const overShort = money(rec.variance?.over_short);
        if (Math.abs(overShort) > 0.01) add(t, 'OVER_SHORT', 'error', `Closeout Is ${overShort > 0 ? 'Over' : 'Short'} By ${Math.abs(overShort)}`);
      }
    }

    // Chips: live events, and finished events whose day ended with bags.
    if (mode === 'live' || (t.day_end_chip_counts && Object.keys(t.day_end_chip_counts).length)) {
      try {
        const { issued, inPlay } = await chipCheck(sb, t);
        if (issued > 0 && inPlay > issued) add(t, 'CHIPS_OVER_ISSUED', 'error', `${inPlay} Chips Counted But Only ${issued} Were Ever Issued`);
      } catch (err) {
        add(t, 'CHIP_READ_FAILED', 'error', String(err?.message || err).slice(0, 200));
      }
    }

    // Stuck paused clock watchdog (live mode only): alerts when a live tournament
    // has been paused beyond threshold without being on break or bagged for Day 1.
    if (mode === 'live') {
      const clockState = (t.settings?.clock_state && typeof t.settings.clock_state === 'object')
        ? t.settings.clock_state
        : {};
      const isClockPaused = t.status === 'paused' || (clockState.isRunning === false && Boolean(clockState.pausedAt));
      if (isClockPaused && clockState.pausedAt) {
        const pausedAtMs = Date.parse(clockState.pausedAt);
        const isBagged = (Array.isArray(t.day_end_chip_counts) && t.day_end_chip_counts.length > 0)
          || (!Array.isArray(t.day_end_chip_counts) && t.day_end_chip_counts && typeof t.day_end_chip_counts === 'object' && Object.keys(t.day_end_chip_counts).length > 0)
          || clockState.pause_reason === 'Bag And Tag'
          || clockState.pause_reason === 'Day 1 Bag And Tag Target Reached';
        const stuckThresholdMs = (Number(opts.stuckPauseMinutes) || 45) * 60 * 1000;
        if (!clockState.on_break && !isBagged && Number.isFinite(pausedAtMs) && (now - pausedAtMs) >= stuckThresholdMs) {
          const mins = Math.floor((now - pausedAtMs) / 60000);
          add(t, 'stuck_paused_clock', 'warning', `paused for ${mins}m (${clockState.pause_reason || 'no reason recorded'})`);
        }
      }
    }
  }
  const ok = !problems.some((p) => p.severity === 'error');
  // More events than one run reads: say so, so a busy night is never half-checked in silence.
  const truncated = (data || []).length >= MAX_EVENTS;
  if (truncated) problems.push({ tournament_id: null, venue_id: null, name: null, code: 'TOO_MANY_EVENTS', severity: 'warning', detail: `Only The First ${MAX_EVENTS} Events Were Checked` });
  return { ok, mode, checked: events.length, skipped_sandbox: (data || []).length - events.length, truncated, problems };
}
