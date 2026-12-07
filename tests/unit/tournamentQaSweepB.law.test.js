/**
 * 2026-12-07 tournament QA sweep (tester B, venue 3707). Each block pins a
 * defect found by driving the live screens; the reason is written beside it.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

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
  const src = read('pages/api/tournaments/[id]/clone.js');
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
    expect(src).toMatch(/\.\.\.flightLinkForClone\(source, parentEvent, startAt, cloneFlightLabel\)/);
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
    expect(page).toMatch(/member_id: m\.id \|\| null/);
    expect(page).toMatch(/member_id: selectedPlayer\.member_id/);
    expect(page).toMatch(/player_phone: selectedPlayer\.phone/);
  });
  it('the API keeps only a member of this venue on the entry', () => {
    const api = read('pages/api/tournaments/[id]/register.js');
    expect(api).toMatch(/String\(memberRow\.venue_id\) === String\(tournament\.venue_id\)\) venueMemberId = memberRow\.id/);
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
