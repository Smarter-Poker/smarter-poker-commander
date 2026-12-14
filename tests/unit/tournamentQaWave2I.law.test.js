/**
 * 2026-12-07 tournament QA wave 2 (agent I, venue 3707). Each block pins a
 * fix to an open finding; the finding id is in the describe line.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { entryIdentity, parsePlayerKey, nameKey } from '../../src/lib/commander/playerIdentity';
import {
  eventResultsByPlayer, pointsFor, leagueScoring, standingsFromResults,
} from '../../src/lib/commander/leagueStandings';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

describe('B-27 one identity for every player (accounts, members, walk-ins)', () => {
  it('keys an account, a member card and a walk-in differently and stably', () => {
    expect(entryIdentity({ player_id: 'a1', player_name: 'Ann' }).player_key).toBe('p:a1');
    expect(entryIdentity({ player_id: null, metadata: { member_id: 'm9' }, player_name: 'Bo' }).player_key).toBe('m:m9');
    expect(entryIdentity({ player_id: null, metadata: {}, player_name: '  Walk   Oscar ' }).player_key).toBe('n:walk oscar');
    expect(nameKey('WALK oscar')).toBe('n:walk oscar');
    expect(entryIdentity({ player_id: null, player_name: '' })).toBeNull();
  });

  it('a key maps back to the column it came from', () => {
    expect(parsePlayerKey('p:x')).toEqual({ kind: 'profile', player_id: 'x', member_id: null });
    expect(parsePlayerKey('m:y')).toEqual({ kind: 'member', player_id: null, member_id: 'y' });
    expect(parsePlayerKey('n:z').kind).toBe('name');
    expect(parsePlayerKey('bogus')).toBeNull();
  });

  it('the Leaderboard Builder stores rows on player_key, not the profiles-only player_id', () => {
    const src = read('pages/api/leaderboards/[id]/entries.js');
    expect(src).not.toMatch(/onConflict: 'leaderboard_id,player_id'/);
    // Manual add and Auto-Calculate upsert on player_key; the +10 / -10 adjust
    // is a compare-and-set since 2026-12-11 (insert on player_key, update by id).
    expect(src.match(/onConflict: 'leaderboard_id,player_key'/g).length).toBeGreaterThanOrEqual(2);
    expect(src).toContain(".eq('player_key', who.player_key)");
    expect(src).toMatch(/\.insert\(\{\s*leaderboard_id: leaderboardId,\s*player_key: who\.player_key,/);
    // tournament points no longer skip entries without a platform account
    expect(src).not.toMatch(/if \(!entry\.player_id\) return;/);
    expect(src).toMatch(/entryIdentity\(entry\)/);
  });

  it('ships with the migration that adds player_key', () => {
    const sql = read('supabase/migrations/20261207204500_commander_boards_and_leagues_count_every_player.sql');
    expect(sql).toMatch(/commander_leaderboard_entries[\s\S]*ADD COLUMN IF NOT EXISTS player_key/);
    expect(sql).toMatch(/uq_commander_leaderboard_entries_board_player_key/);
  });
});

describe('B-28 finishing a tournament updates league standings, idempotently', () => {
  const entries = [
    { id: 'e1', player_id: null, player_name: 'Walk Oscar', metadata: {}, status: 'eliminated', finish_position: null, payout_amount: 0 }, // re-entered
    { id: 'e2', player_id: null, player_name: 'Walk Oscar', metadata: { reentry_of: 'e1' }, status: 'eliminated', finish_position: 3, payout_amount: 20 },
    { id: 'e3', player_id: 'u1', player_name: 'Ann', metadata: {}, status: 'winner', finish_position: 1, payout_amount: 70, bounties_collected: 2 },
    { id: 'e4', player_id: null, player_name: 'Mem', metadata: { member_id: 'm1' }, status: 'eliminated', finish_position: 2, payout_amount: 40 },
    { id: 'e5', player_id: null, player_name: 'Gone', metadata: {}, status: 'cancelled', finish_position: null, payout_amount: 0 },
  ];

  it('a player with a re-entry is one result with their best place', () => {
    const r = eventResultsByPlayer(entries);
    expect(r).toHaveLength(3);
    const oscar = r.find(x => x.player_key === 'n:walk oscar');
    expect(oscar.finish_position).toBe(3);
    expect(oscar.earnings).toBe(20);
  });

  it('points: participation plus the place, or knockouts for a bounty league', () => {
    const pts = leagueScoring({ scoring_system: 'points' });
    const bty = leagueScoring({ scoring_system: 'bounty' });
    const r = eventResultsByPlayer(entries);
    const ann = r.find(x => x.player_key === 'p:u1');
    expect(pointsFor(ann, pts)).toBe(110);
    expect(pointsFor(ann, bty)).toBe(60);
  });

  it('standings are the SUM of event rows, so applying an event twice changes nothing', () => {
    const rows = [
      { player_key: 'p:u1', points: 110, cashed: true, won: true, earnings: 70 },
      { player_key: 'p:u1', points: 40, cashed: false, won: false, earnings: 0 },
      { player_key: 'n:walk oscar', player_name: 'Walk Oscar', points: 60, cashed: true, won: false, earnings: 20 },
    ];
    const s = standingsFromResults(rows);
    const ann = s.find(x => x.player_key === 'p:u1');
    expect(ann).toMatchObject({ points: 150, events_played: 2, cashes: 1, wins: 1, earnings: 70 });
    expect(standingsFromResults(rows)).toEqual(s);
  });

  it('every completion path applies the event, and the results table is unique per event and player', () => {
    expect(read('pages/api/tournaments/[id]/eliminate.js')).toMatch(/applyTournamentToLeagues\(getSupabase\(\), tournamentId\)/);
    expect(read('pages/api/tournaments/[id].js')).toMatch(/applyTournamentToLeagues\(getSupabase\(\), id\)/);
    expect(read('pages/api/tournaments/[id]/payout.js')).toMatch(/applyTournamentToLeagues\(getSupabase\(\), tournamentId\)/);
    expect(read('pages/api/leagues/[id]/standings.js')).toMatch(/syncLeagueWithFinishedEvents/);
    const sql = read('supabase/migrations/20261207204500_commander_boards_and_leagues_count_every_player.sql');
    expect(sql).toMatch(/uq_commander_league_event_results_once[\s\S]*\(league_id, tournament_id, player_key\)/);
    expect(read('src/lib/commander/leagueStandings.js')).toMatch(/onConflict: 'league_id,tournament_id,player_key'/);
  });
});

describe('B-08 a busted entry has no chips', () => {
  it('elimination zeroes the stack and keeps the count for Restore', () => {
    const src = read('pages/api/tournaments/[id]/eliminate.js');
    expect(src).toMatch(/current_chips: 0,/);
    expect(src).toMatch(/chips_at_bust:/);
    expect(read('pages/api/tournaments/[id]/entries/[entryId]/restore.js')).toMatch(/metadata\.chips_at_bust/);
  });
});

describe('finish-position hardening: re-entered entries never hold a place', () => {
  it('the migration releases unpaid superseded places and ignores superseded entries in the walk-down', () => {
    const sql = read('supabase/migrations/20261207205000_commander_claim_finish_position_skips_reentered.sql');
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.commander_claim_finish_position/);
    expect(sql).toMatch(/COALESCE\(old\.payout_amount, 0\) <= 0/);
    expect(sql).toMatch(/re\.reentry_of = old\.id OR re\.metadata->>'reentry_of' = old\.id::text/);
    expect(sql).toMatch(/AND NOT EXISTS \(/);
  });
});

describe('B-24 a flight merge claims the tables the Day 2 field sits at', () => {
  const src = read('pages/api/tournaments/[id]/merge-flights.js');
  const start = src.indexOf('export function tablesToClaim(');
  let depth = 0; let i = src.indexOf('{', start);
  for (; i < src.length; i++) { if (src[i] === '{') depth++; else if (src[i] === '}') { depth--; if (depth === 0) break; } }
  // eslint-disable-next-line no-new-func
  const tablesToClaim = new Function(`${src.slice(start, i + 1).replace(/^export /, '')}; return tablesToClaim;`)();

  it('takes free tables and tables held by the merged flights, never another live event or a running cash game', () => {
    const room = [
      { id: 'a', table_number: 1, tournament_id: 'day1a', mode: 'tournament', status: 'in_use' },
      { id: 'b', table_number: 2, tournament_id: null, mode: 'tournament', status: 'available' },
      { id: 'c', table_number: 3, tournament_id: 'other', mode: 'tournament', status: 'in_use' },
      { id: 'd', table_number: 4, tournament_id: null, mode: 'cash', status: 'in_use' },
      { id: 'e', table_number: 5, tournament_id: 'day2', mode: 'tournament', status: 'in_use' },
    ];
    const { claim, blocked } = tablesToClaim(room, [1, 2, 3, 4, 5], 'day2', ['day1a']);
    expect(claim.map(t => t.table_number)).toEqual([1, 2]);
    expect(blocked).toEqual([3, 4]);
  });

  it('both merge paths claim and report the tables', () => {
    expect(src.match(/await commitDay2Seating\(/g).length).toBe(2);
    expect(src.match(/tables_claimed: seating\.claimed/g).length).toBe(2);
  });
});

describe('B-26 the deal pop-up shows what the cage pays', () => {
  it('the calculator rounds with the same function the API uses and sends the denomination', () => {
    const page = read('pages/commander/td/[tournamentId]/payouts.js');
    expect(page).toMatch(/import \{ roundPayoutsToDenomination \} from '..\/..\/..\/..\/src\/lib\/commander\/payoutRounding'/);
    expect(page).toMatch(/amount: paidAmounts\[i\] \|\| 0/);
    expect(page).toMatch(/denomination: dealDenomination/);
    expect(read('pages/api/tournaments/[id]/payout.js')).toMatch(/from '..\/..\/..\/..\/src\/lib\/commander\/payoutRounding'/);
  });

  it('rounding a rounded deal again changes nothing, so Apply pays the printed numbers', async () => {
    const { roundPayoutsToDenomination } = await import('../../src/lib/commander/payoutRounding');
    const first = roundPayoutsToDenomination([3334, 3333, 3333], 10000, 5).amounts;
    expect(first.reduce((a, b) => a + b, 0)).toBe(10000);
    expect(first.slice(1).every(a => a % 5 === 0)).toBe(true);
    expect(roundPayoutsToDenomination(first, 10000, 5).amounts).toEqual(first);
  });
});

describe('B-07 balancing is refused while a table break is moving players', () => {
  it('guards both handlers and disables the buttons', () => {
    const src = read('pages/commander/td/[tournamentId]/tables.js');
    expect(src).toMatch(/const tableBreakInProgress = actionLoading === 'break' \|\| breakExecuting;/);
    expect(src.match(/if \(tableBreakInProgress\) \{/g).length).toBe(2);
    expect(src.match(/tableBreakInProgress/g).length).toBeGreaterThanOrEqual(6);
  });
});

describe('B-30 a manual break has a real countdown', () => {
  it('start_break sets an end time, the server ends it, and the screens count it down', () => {
    const api = read('pages/api/tournaments/[id]/clock.js');
    expect(api).toMatch(/break_ends_at: breakEndsAt/);
    expect(api).toMatch(/export async function endOverdueBreak/);
    expect(api).toMatch(/breakSecondsLeft: breakSecondsLeft\(clockState, serverNowMs\)/);
    expect(read('pages/api/tournaments/[id]/floor-view.js')).toMatch(/await endOverdueBreak\(tournament\)/);
    expect(read('pages/commander/tournaments/[id]/clock-display.js')).toMatch(/manualBreakSeconds/);
    expect(read('pages/commander/td/[tournamentId]/clock.js')).toMatch(/manualBreakSecondsLeft/);
  });
});

describe('B-29 the cashier pays prizes from Results', () => {
  it('the cashier gets a pay-only Results view with a way back to the cage', () => {
    const src = read('pages/commander/td/[tournamentId]/results.js');
    expect(src).toMatch(/\(getStaffData\(\) \|\| \{\}\)\.role === 'cashier'/);
    expect(src).toMatch(/!isCompleted && !isCashier/);
    expect(src).toContain("returnToPreviousPage(router, '/commander/cashier')");
  });
});

describe('wave 2 live findings: event end and cancel', () => {
  it('the last bust finds a survivor still registered (no seat draw) and closes the event', () => {
    const src = read('pages/api/tournaments/[id]/eliminate.js');
    // Since 2026-12-08 the list is the shared LIVE_ENTRY_STATUSES (registered,
    // seated, active, bagged): tests/unit/pageAudit20261208.law.test.js.
    expect(src).toMatch(/\.in\('status', LIVE_ENTRY_STATUSES\)\s*\n\s*\.neq\('id', entry_id\)/);
  });

  it('every way an event ends gives its tables back', () => {
    expect(read('pages/api/tournaments/[id]/eliminate.js')).toMatch(/releaseEventTables\(getSupabase\(\), \{ tournamentId, venueId: tournament\.venue_id \}\)/);
    expect(read('pages/api/tournaments/[id].js').match(/releaseEventTables\(getSupabase\(\)/g).length).toBe(2);
    expect(read('pages/api/tournaments/[id]/clock.js')).toMatch(/updates\.status === 'completed' && tournament\.status !== 'completed'/);
  });

  it('a cancel sent as a settings save voids the buy-ins like the Cancel button', () => {
    const src = read('pages/api/tournaments/[id].js');
    expect(src).toMatch(/if \(isCancelling && tournament\?\.status === 'cancelled' && isPreStart\(existing\.status\)\)/);
  });

  it('a Day 2 merge may take a table an ended event still holds', () => {
    const src = read('pages/api/tournaments/[id]/merge-flights.js');
    expect(src).toMatch(/export function tablesToClaim\(roomTables, tableNumbers, day2Id, sourceIds = \[\], endedHolderIds = \[\]\)/);
  });
});

describe('wave 2 live findings: bounty money', () => {
  it('an entry born with bounty_value 0 carries the event head until it is claimed', async () => {
    const { entryBountyValue } = await import('../../src/lib/commander/tournamentBounty');
    const pko = { tournament_type: 'pko', buyin_amount: 100, bounty_amount: 40 };
    expect(entryBountyValue(pko, { bounty_value: 0, metadata: {} })).toBeGreaterThan(0);
    expect(entryBountyValue(pko, { bounty_value: 0, metadata: { bounty_claimed_at: '2026-12-07T00:00:00Z' } })).toBe(0);
    expect(entryBountyValue({ tournament_type: 'bounty', bounty_amount: 50 }, { bounty_value: 0, metadata: {} })).toBe(50);
    expect(entryBountyValue(pko, { bounty_value: 60, metadata: {} })).toBe(60);
  });

  it('a mystery bounty draw credits the winning entry once', () => {
    const src = read('pages/api/tournaments/[id]/mystery-bounty.js');
    expect(src).toContain("rpc('commander_chest_action'");
    const sql = read('supabase/migrations/20261213195930_commander_director_live_floor.sql');
    expect(sql).toContain('mystery_bounty_draw_ids');
    expect(sql).toContain('bounty_winnings=coalesce(bounty_winnings,0)+');
    expect(sql).toContain('unique(tournament_id, loser)');
    expect(sql).toContain('if d.picked is not null then');
  });

  it('dealer pushes without a table say so instead of "Table undefined"', () => {
    const src = read('pages/api/tournaments/[id]/dealers.js');
    expect(src).toMatch(/Choose The Table Whose Dealer Goes On Break\./);
    expect(src).toMatch(/Choose The Table To Push A Dealer To\./);
  });
});

describe('wave 2 live findings: displays and English', () => {
  it('a clock preset changed while the TV is on applies on the next poll', () => {
    const src = read('pages/commander/tournaments/[id]/clock-display.js');
    expect(src).toMatch(/floor-view\?include=.*presetQueryParam \? '' : ',preset'/);
    expect(src).toMatch(/payload\.preset !== undefined\) \{[\s\S]*?applyPreset\(payload\.preset\)/);
  });

  it('the seat draw says "1 Table" and "1 Player"', () => {
    const src = read('pages/api/tournaments/[id]/seat-draw.js');
    expect(src).toMatch(/Player\$\{assignments\.length === 1 \? '' : 's'\} Seated Across \$\{tables\.length\} Table\$\{tables\.length === 1 \? '' : 's'\}/);
  });
});
