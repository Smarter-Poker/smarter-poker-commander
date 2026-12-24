/**
 * 2026-12-07 tournament QA sweep (tester B, venue 3707). Each block pins a
 * defect found by driving the live screens; the reason is written beside it.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { dealPayoutTable } from '../../src/lib/commander/recordedDeal';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

function extractFunction(src, name) {
  const start = src.indexOf(`export function ${name}(`);
  if (start < 0) throw new Error(`${name} not found`);
  let depth = 0; let i = src.indexOf('{', start);
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) break; }
  }
  const body = src.slice(start, i + 1).replace(/^export /, '');
  // eslint-disable-next-line no-new-func
  return new Function(`${body}; return ${name};`)();
}

describe('copying a multi-day flight keeps it in its event', () => {
  // Moved to the shared copy library on 2026-12-08 (clone + copy-day use it).
  const src = read('src/lib/commander/tournamentClone.js');
  const flightLinkForClone = extractFunction(src, 'flightLinkForClone');
  const day2 = { scheduled_start: '2026-12-20T01:00:00Z' };
  const flight = { is_multi_day: true, current_day: 1, parent_tournament_id: 'p1', flight_label: 'Day 1A' };

  it('links a copy that runs before the Day 2 to the same Day 2', () => {
    const out = flightLinkForClone(flight, day2, new Date('2026-12-16T01:00:00Z'), 'Day 1B');
    expect(out).toEqual({ current_day: 1, parent_tournament_id: 'p1', flight_label: 'Day 1B' });
  });

  it('does not hang a copy off a Day 2 that has already started', () => {
    const out = flightLinkForClone(flight, day2, new Date('2026-12-27T01:00:00Z'), '');
    expect(out.parent_tournament_id).toBeNull();
    expect(out.flight_label).toBeUndefined();
  });

  it('leaves a one-day event alone', () => {
    expect(flightLinkForClone({ is_multi_day: false }, null, new Date(), 'X')).toEqual({});
  });

  it('is applied to every inserted copy and the modal offers a flight label', () => {
    expect(src).toMatch(/\.\.\.flightLinkForClone\(source, parentEvent, startAt, flightLabel\)/);
    expect(read('pages/api/tournaments/[id]/clone.js')).toMatch(/buildCloneRows\(source, targetDates, \{[\s\S]*?flightLabel: cloneFlightLabel/);
    const page = read('pages/commander/tournaments/index.js');
    expect(page).toMatch(/body\.flight_label = cloneFlight\.trim\(\)/);
  });
});

describe('public tournament page counts places in English', () => {
  const src = read('pages/commander/tournaments/[id]/public.js');
  it('says "1 Paid Place", not "1 Paid Places"', () => {
    expect(src).not.toMatch(/\{paidPlaces\} Paid Places/);
    expect(src).not.toMatch(/\{payoutStructure\.length\} Places\)/);
  });
});

describe('tournament settings tabs fit a phone', () => {
  it('the tab row scrolls inside itself instead of widening the page', () => {
    const src = read('pages/commander/tournaments/[id]/settings.js');
    expect(src).toMatch(/px-4 flex gap-1 overflow-x-auto" data-settings-tabs/);
  });
});

describe('a TD registration carries the venue member it was made for', () => {
  it('the register screen sends member_id and phone so the server exclusion check runs', () => {
    const page = read('pages/commander/td/[tournamentId]/register.js');
    expect(page).toContain('member_id: memberId');
    expect(page).toContain('m._from_waitlist');
    expect(page).toContain('memberId && e.member_id === memberId');
    expect(page).toMatch(/member_id: selectedPlayer\.member_id/);
    expect(page).toMatch(/player_phone: selectedPlayer\.phone/);
  });
  it('the API keeps only a member of this venue on the entry', () => {
    const api = read('pages/api/tournaments/[id]/register.js');
    expect(api).toContain('String(memberRow.venue_id) !== String(tournament.venue_id)');
    expect(api).toContain("code: 'MEMBER_NOT_IN_VENUE'");
    expect(api).toMatch(/venueMemberId \? \{ member_id: venueMemberId \}/);
  });
});

describe('the TD register screen takes a walk-in', () => {
  it('offers a walk-in registration when the search finds no member', () => {
    const page = read('pages/commander/td/[tournamentId]/register.js');
    expect(page).toMatch(/data-walk-in-register/);
    expect(page).toMatch(/setSelectedPlayer\(\{ id: null, member_id: null, player_name: walkInName/);
  });
});

describe('a re-entry gives back the place its busted entry held (money)', () => {
  it('register releases the prior finish_position unless that entry was paid', () => {
    const api = read('pages/api/tournaments/[id]/register.js');
    expect(api).toMatch(/priorEntry && priorEntry\.finish_position != null && !\(Number\(priorEntry\.payout_amount\) > 0\)/);
    expect(api).toMatch(/finish_position: null,\s*metadata: \{\s*\.\.\.\(priorEntry\.metadata \|\| \{\}\),\s*released_finish_position: priorEntry\.finish_position/);
  });
});

describe('an event finished on the TD screens scores season points', () => {
  it('eliminate awards points for every placed entry when it completes the event', () => {
    const api = read('pages/api/tournaments/[id]/eliminate.js');
    expect(api).toMatch(/awardTournamentPoints \} from '\.\/payout'/);
    const done = api.indexOf("status: 'completed'");
    const award = api.indexOf('await awardSeasonPointsForFinishedEvent(tournament, tournamentId)');
    expect(done).toBeGreaterThan(0);
    expect(award).toBeGreaterThan(done);
    expect(read('pages/api/tournaments/[id]/payout.js')).toMatch(/export async function awardTournamentPoints/);
  });
});

describe('POY standings count events that were played', () => {
  it('a scheduled event with no finishers is not counted', async () => {
    const { aggregateSeriesLeaderboard } = await import('../../src/lib/commander/seriesPointsEngine.js');
    const board = aggregateSeriesLeaderboard({
      events: [{ id: 'done', current_entries: 2, buyin_amount: 100 }, { id: 'later', current_entries: 0, buyin_amount: 100 }],
      results: [
        { event_id: 'done', player_name: 'A', place: 1, prize: 150 },
        { event_id: 'done', player_name: 'B', place: 2, prize: 50 },
      ],
      formula: 'linear_top10',
    });
    expect(board.total_events).toBe(1);
  });
  it('the POY board says "1 Event", not "1 Events"', () => {
    const page = read('pages/commander/displays/leaderboard.js');
    expect(page).not.toMatch(/\$\{Number\(s\.events_played \|\| 0\)\} Events`/);
  });
});

describe('a bounty is only advertised where one is collected', () => {
  it('the tournament list and template launcher gate the bounty on bounty or PKO formats', () => {
    const page = read('pages/commander/tournaments/index.js');
    expect(page).toMatch(/t\.bounty_amount > 0 && isBountyFormat\(t\.tournament_type\)/);
    expect(read('pages/commander/tournament-settings.js')).toMatch(/bounty_amount: !isBountyFormat\(launchTemplate\.tournament_type\) \? null/);
    const fn = extractFunction(read('src/lib/commander/tournamentFormat.js'), 'isBountyFormat');
    expect(fn('pko')).toBe(true);
    expect(fn('Bounty')).toBe(true);
    expect(fn('rebuy')).toBe(false);
  });
});

describe('the level clock stops with the day and restarts with the next one', () => {
  it('freezes a running clock and resumes it with the same time left', async () => {
    const { frozenDayClockState, resumedDayClockState } = await import('../../src/lib/commander/dayClock.js');
    const start = Date.parse('2026-12-07T20:00:00Z');
    const running = { isRunning: true, levelStartedAt: new Date(start).toISOString(), pausedDuration: 0, messages: ['keep'] };
    const bagAt = start + 5 * 60000;
    const frozen = frozenDayClockState(running, bagAt);
    expect(frozen.isRunning).toBe(false);
    expect(frozen.pausedAt).toBe(new Date(bagAt).toISOString());
    expect(frozen.messages).toEqual(['keep']);
    const nextDay = bagAt + 16 * 3600000;
    const resumed = resumedDayClockState(frozen, nextDay);
    expect(resumed.isRunning).toBe(true);
    // elapsed in level when resumed = 5 minutes, as when the bags closed
    expect(nextDay - start - resumed.pausedDuration).toBe(5 * 60000);
  });
  it('bag-and-tag and resume-day both write the clock', () => {
    expect(read('pages/api/tournaments/[id]/bag-and-tag.js')).toMatch(/p_clock_state: frozenDayClockState\(priorClock/);
    expect(read('pages/api/tournaments/[id]/resume-day.js')).toMatch(/p_clock_state: resumedDayClockState\(priorClock/);
  });
});

describe('the Day 2 merge lists real flights', () => {
  it('offers multi-day events, linked flights first, counted by entries (bagged players are not "remaining")', () => {
    const src = read('src/components/commander/td/FlightMergeModal.jsx');
    expect(src).toMatch(/others\.filter\(\(t\) => t\.is_multi_day\)/);
    expect(src).not.toMatch(/flight\.players_remaining \?\? flight\.current_entries \?\? 0\} Players/);
  });
});

describe('the Day 2 prize pool is what the flights collected (money)', () => {
  it('sums every merged flight and direct Day 2 registrations', () => {
    const src = read('pages/api/tournaments/[id]/merge-flights.js');
    const day2PrizePool = extractFunction(src, 'day2PrizePool');
    expect(day2PrizePool([7500, 6000], 0)).toBe(13500);
    expect(day2PrizePool([600], 200)).toBe(800);
    expect(src).toMatch(/day2Pool = await pinDay2PrizePool\(supabase, targetTournament, sourceIds\)/);
    expect(src).toMatch(/actual_prizepool: pool, settings: \{ \.\.\.settings, merged_flight_ids: mergedIds \}/);
  });
});

describe('money handed back before play is voided in the drawer (money)', () => {
  it('cancel voids every live buy-in and add-on; unregister voids that entry\'s money only', async () => {
    const { pickRefundRows, isPreStart } = await import('../../src/lib/commander/tournamentRefunds.js');
    const rows = [
      { id: 1, type: 'buy_in', player_name: 'Amy', notes: 'Tournament: X (Buy-In: $1, Fee: $0) (ID: e-1)', created_at: '2026-12-07T01:00:00Z' },
      { id: 2, type: 'buy_in', player_name: 'Amy', idempotency_key: 'tournament_register:e-2', created_at: '2026-12-07T02:00:00Z' },
      { id: 3, type: 'buy_in', player_name: 'Ben', created_at: '2026-12-07T01:00:00Z', voided_at: '2026-12-07T03:00:00Z' },
      { id: 4, type: 'add_on', player_name: 'Cy', created_at: '2026-12-07T01:00:00Z' },
      { id: 5, type: 'cash_out', player_name: 'Cy', created_at: '2026-12-07T01:00:00Z' },
    ];
    expect(pickRefundRows(rows).map((r) => r.id)).toEqual([1, 2, 4]);
    expect(pickRefundRows(rows, 'e-2').map((r) => r.id)).toEqual([2]);
    expect(pickRefundRows(rows, 'e-1').map((r) => r.id)).toEqual([1]);
    expect(pickRefundRows(rows, 'e-9')).toEqual([]);
    expect(isPreStart('registration')).toBe(true);
    expect(isPreStart('running')).toBe(false);
  });
  it('the cancel and unregister routes call it', () => {
    expect(read('pages/api/tournaments/[id].js')).toMatch(/if \(isPreStart\(existing\.status\)\) \{\s*try \{\s*refund = await refundTournamentMoney/);
    expect(read('pages/api/tournaments/[id]/entries.js')).toMatch(/handsMoneyBack = isAuthorizedStaff && isPreStart\(tournament\.status\)/);
  });
});

describe('the structure display fits a phone', () => {
  it('narrow columns and a wrapping header below the sm breakpoint', () => {
    const src = read('pages/commander/tournaments/[id]/structure-display.js');
    expect(src).toMatch(/grid-cols-\[36px_1fr_1fr_1fr_52px\] sm:grid-cols-\[72px_1fr_1fr_1fr_100px\]/);
    expect(src).toMatch(/flex flex-wrap items-center justify-between gap-3 sm:gap-4 flex-shrink-0/);
  });
});

describe('the public payouts tab keeps places paid before a deal', () => {
  it('adds finishers below the deal to the deal rows', () => {
    const src = read('pages/api/tournaments/[id]/clock.js');
    const rows = dealPayoutTable(
      [{ position: 1, amount: 515 }, { position: 2, amount: 415 }, { position: 3, amount: 395 }, { position: 4, amount: 385 }],
      [{ finish_position: 5, payout_amount: '190.00' }, { finish_position: 6, payout_amount: '0.00' }, { finish_position: 1, payout_amount: 515 }]
    );
    expect(rows.map((r) => r.position)).toEqual([1, 2, 3, 4, 5]);
    expect(rows.reduce((s, r) => s + r.amount, 0)).toBe(1900);
    expect(src).toMatch(/\? dealPayoutTable\(tournament\.final_payouts, entries, dealSavedForFirst\(tournament\)\)/);
  });
});

describe('every list of tournaments carries the real prize pool', () => {
  it('the list API adds prize_pool and the card and results report read it', () => {
    const api = read('pages/api/tournaments/index.js');
    expect(api).toMatch(/tournaments: await withPrizePools\(data \|\| \[\]\)/);
    expect(api).toMatch(/return effectivePrizePool\(t, collectedPrizePool\(t, counts\)\)/);
    expect(read('pages/commander/tournaments/index.js')).toMatch(/const prize = t\.prize_pool != null/);
    expect(read('pages/commander/reports/tournament-results.js')).toMatch(/asNumber\(t\.prize_pool, asNumber\(t\.actual_prizepool/);
  });
});

describe('the seating display counts in English', () => {
  it('says "1 Table"', () => {
    expect(read('pages/commander/tournaments/[id]/seating-display.js')).toMatch(/=== 1 \? 'Table' : 'Tables'/);
  });
});

describe('only tournament directors direct a tournament (roles)', () => {
  it('owner, manager, dual rate and floor pass; cashier and dealer are refused', async () => {
    const { isTournamentDirector } = await import('../../src/lib/commander/tournamentRoles.js');
    for (const r of ['owner', 'manager', 'dualrate', 'floor']) expect(isTournamentDirector({ role: r })).toBe(true);
    for (const r of ['cashier', 'dealer', 'brush', 'security', undefined]) expect(isTournamentDirector({ role: r })).toBe(false);
  });
  it('create, update and clock routes check it', () => {
    expect(read('pages/api/tournaments/index.js')).toMatch(/if \(denyNonDirector\(res, staff\)\) return;/);
    expect(read('pages/api/tournaments/[id].js')).toMatch(/if \(denyNonDirector\(res, _g\)\) return;\s*return updateTournament/);
    expect(read('pages/api/tournaments/[id]/clock.js')).toMatch(/if \(!isDisplayAutoAdvance && denyNonDirector\(res, _g\)\) return;/);
  });
});

describe('the maintenance calendar leaves room above the Quick Jump toolbar', () => {
  it('relies on the toolbar\'s own page-wide bottom reserve (wave 2), not a page patch', () => {
    expect(read('pages/commander/tournament-maintenance.js')).toMatch(/px-4 py-6 space-y-4" data-maint-root/);
    expect(read('src/components/commander/shared/CommanderPowerHost.jsx')).toMatch(/installDock\(document\)/);
  });
});
