/**
 * Leagues staff screens hardening (2026-12-13).
 * docs/changelog/2026-12-13-commander-leagues-ui-hardening.md
 *
 * One guard per defect: pure-function tests where the rule now lives in a
 * helper, source laws where the defect was a pattern in a screen.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { weeklyOccurrences, skipDateSet, localDateKey } from '../../src/lib/commander/weeklySchedule';
import {
  formatMoney, ordinal, payoutPctTotal, payoutLadderError, rulesEditPayload, duesReceiptPayload,
  championshipEventsUrl, leagueTvFunding, leagueTvStandingsUrl, noLeaguesFoundText,
} from '../../src/lib/commander/seasonUi';
import { parseLeagueConfig, buildLeagueTemplates } from '../../src/lib/commander/leagueConfig';
import { zonedParts } from '../../src/lib/commander/businessDate';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const CONSOLE = read('src/components/commander/leagues/LeagueSeasonConsole.jsx');
const LEAGUES = read('pages/commander/leagues.js');
const BUILDER = read('src/components/commander/leagues/LeagueBuilderForm.jsx');

/** Source of one top-level function in the console. */
function fnSource(src, name) {
  const start = src.indexOf(`function ${name}(`);
  expect(start).toBeGreaterThan(-1);
  const next = src.indexOf('\nfunction ', start + 10);
  return src.slice(start, next === -1 ? undefined : next);
}

describe('1. a season payout ladder over 100% cannot be saved', () => {
  it('totals and blocks over 100', () => {
    expect(payoutPctTotal([{ pct: 50 }, { pct: 30 }, { pct: 20 }])).toBe(100);
    expect(payoutLadderError([{ pct: 50 }, { pct: 30 }, { pct: 20 }])).toBeNull();
    expect(payoutLadderError([{ pct: 60 }, { pct: 30 }, { pct: 20 }])).toBe('Payouts Total 110%. Lower Them To 100% Or Less To Save');
    expect(payoutLadderError([{ pct: 33.33 }, { pct: 33.33 }, { pct: 33.34 }])).toBeNull();
    expect(payoutLadderError([])).toBeNull();
  });
  it('the builder disables Save and the page refuses to submit', () => {
    expect(BUILDER).toMatch(/disabled=\{submitting \|\| Boolean\(payoutError\)\}/);
    expect(LEAGUES).toMatch(/payoutLadderError\(leagueForm\.config\?\.payout_structure\)/);
  });
});

describe('2. Season Console toasts are above the dialog scrim', () => {
  it('the leagues toast is a fixed layer over z-index 99999', () => {
    const at = LEAGUES.indexOf('{toast && (');
    const block = LEAGUES.slice(at, at + 600);
    expect(block).toMatch(/\bfixed\b/);
    const z = Number((block.match(/z-\[(\d+)\]/) || [])[1]);
    expect(z).toBeGreaterThan(99999);
    expect(read('styles/commander-satin-primitives.css')).toMatch(/\.cmd-satin-scrim \{[^}]*z-index: 99999/);
  });
});

describe('3. season schedule weeks are local to the venue', () => {
  const tz = 'America/Chicago';
  it('keeps 7:00 PM across the November DST change instead of drifting an hour', () => {
    const first = new Date('2026-10-30T00:00:00Z'); // Thu 2026-10-29 19:00 CDT
    const weeks = weeklyOccurrences({ start: first, timeZone: tz, weeks: 4 });
    expect(weeks.map(w => w.dateKey)).toEqual(['2026-10-29', '2026-11-05', '2026-11-12', '2026-11-19']);
    for (const w of weeks) {
      const p = zonedParts(w.start, tz);
      expect([p.hour, p.minute]).toEqual([19, 0]);
    }
    expect(weeks[1].start.toISOString()).toBe('2026-11-06T01:00:00.000Z');
    // The old fixed 7-day step lands at 6:00 PM local.
    expect(zonedParts(new Date(first.getTime() + 7 * 86400000), tz).hour).toBe(18);
  });
  it('matches a skip date against the LOCAL date of an evening event', () => {
    const first = new Date('2026-12-18T01:00:00Z'); // Thu 2026-12-17 19:00 CST
    const weeks = weeklyOccurrences({ start: first, timeZone: tz, weeks: 3, skipDates: '2026-12-24, 2026-12-31' });
    expect(weeks.map(w => [w.dateKey, w.skipped])).toEqual([['2026-12-17', false], ['2026-12-24', true], ['2026-12-31', true]]);
    // The UTC date of the 12-24 event is 12-25: the old comparison never matched.
    expect(weeks[1].start.toISOString().slice(0, 10)).toBe('2026-12-25');
    expect(localDateKey(weeks[1].start, tz)).toBe('2026-12-24');
  });
  it('skip date parsing drops junk', () => {
    expect([...skipDateSet('2026-12-24 nope,2026-02-30, 2026-12-31')]).toEqual(['2026-12-24', '2026-12-31']);
  });
  it('the API and the console both use the shared rule; a single event honours skip_dates', () => {
    const api = read('pages/api/tournaments/index.js');
    expect(api).not.toMatch(/WEEK_MS/);
    expect(api).not.toMatch(/startIso\.slice\(0, 10\)/);
    expect(api).toMatch(/weeklyOccurrences\(/);
    const single = api.slice(api.indexOf('const singleSkip'), api.indexOf("const requestId = req.body.setup_request_id"));
    expect(single).toMatch(/localDateKey\(scheduled_start, venueTz\)/);
    expect(single).toMatch(/SKIPPED_DATE/);
    const gen = fnSource(CONSOLE, 'ScheduleGenerator');
    expect(gen).not.toMatch(/offset \* 7 \* 86400000/);
    expect(gen).toMatch(/weeklyOccurrences\(/);
    expect(gen).toMatch(/block\.every\(w => w\.skipped\)/);
  });
});

describe('4. the no-show panel reloads after seating qualifiers', () => {
  it('depends on the console revision', () => {
    const panel = fnSource(CONSOLE, 'NoShowPanel');
    expect(panel).toMatch(/useEffect\(\(\) => \{ load\(\); \}, \[load, revision\]\)/);
    expect(fnSource(CONSOLE, 'ChampionshipTab')).toMatch(/<NoShowPanel tid=\{tid\} revision=\{revision\}/);
    // A reload:false action still bumps the revision.
    expect(CONSOLE).toMatch(/if \(reload\) await loadBoard\(\);\s*else bump\(\);/);
  });
});

describe('5. the championship picker lists upcoming events from today', () => {
  it('asks for scheduled and registration events from earlier today, soonest first', () => {
    const url = championshipEventsUrl(7, new Date('2026-12-13T20:00:00Z'));
    expect(url).toContain('status=upcoming');
    expect(url).toContain(`from_date=${encodeURIComponent('2026-12-13T08:00:00.000Z')}`);
    expect(url).toContain('sort=asc');
    expect(fnSource(CONSOLE, 'ChampionshipTab')).not.toMatch(/status=scheduled&limit=100/);
    // The API maps upcoming to both statuses.
    expect(read('pages/api/tournaments/index.js')).toMatch(/if \(label === 'upcoming'\) return \['scheduled', 'registration'\]/);
  });
});

describe('6. the player drawer breakdown reloads after a change', () => {
  it('re-reads the breakdown when the revision changes', () => {
    expect(fnSource(CONSOLE, 'PlayerDrawer')).toMatch(/\}, \[player\.player_key, view, revision\]\);/);
  });
});

describe('7. Season tab panels reload after actions', () => {
  it('checklist, revenue, insights and payouts depend on the revision', () => {
    const tab = fnSource(CONSOLE, 'SeasonTab');
    expect(tab).toMatch(/view\('checklist'\)[\s\S]*?\}, \[view, revision\]\);/);
    expect(tab).toMatch(/loadPayouts\(\);\s*\}, \[view, loadPayouts, revision\]\);/);
  });
});

describe('8. saved league templates are visible, usable and deletable', () => {
  it('the page loads, uses and deletes them; the section shows them', () => {
    expect(LEAGUES).toMatch(/commanderFetch\('\/api\/commander\/leagues\/templates'\)/);
    expect(LEAGUES).toMatch(/\/api\/commander\/leagues\/templates\?id=\$\{encodeURIComponent\(tpl\.id\)\}`, \{ method: 'DELETE' \}/);
    expect(LEAGUES).toMatch(/onTemplateSaved=\{/);
    const section = read('src/components/commander/leagues/LeagueTemplatesSection.jsx');
    expect(section).toMatch(/savedTemplates\.map/);
    expect(section).toMatch(/onUseSaved\?\.\(tpl\)/);
    expect(section).toMatch(/onDeleteSaved\?\.\(tpl\)/);
    expect(fnSource(CONSOLE, 'SeasonTab')).toMatch(/onTemplateSaved\?\.\(\)/);
  });
});

describe('9. the printed poster is fully translated', () => {
  it('has no literal placeholder and no hard-coded English', () => {
    const src = read('pages/commander/leagues/print.js');
    expect(src).not.toContain("'{T.scan}'");
    expect(src).not.toMatch(/>Scan The QR Code/);
    expect(src).not.toMatch(/` To \$\{String\(league\.season_end\)/);
    expect(src).not.toMatch(/`Place \$\{p\.place\}`/);
    const text = src.slice(src.indexOf('const POSTER_TEXT = {'), src.indexOf('const PRINT_CSS'));
    // Evaluate the literal on its own: it is plain data.
    const POSTER_TEXT = new Function(`return ${text.replace('const POSTER_TEXT = ', '').trim().replace(/;$/, '')}`)();
    for (const lang of ['en', 'es']) {
      for (const k of ['scan', 'to', 'place']) {
        expect(POSTER_TEXT[lang][k]).toBeTruthy();
        expect(POSTER_TEXT[lang][k]).not.toMatch(/\{/);
      }
    }
    expect(POSTER_TEXT.es.to).not.toBe(POSTER_TEXT.en.to);
    expect(src).toMatch(/\{T\.scan\}/);
  });
});

describe('10. the TV shows the funded pool and the server ladder, polled with sync=0', () => {
  it('prefers summary.prize_pool and payout_ladder', () => {
    const f = leagueTvFunding({ summary: { prize_pool: 1250 }, payout_ladder: [{ place: 1, pct: 50, amount: 625 }, { place: 2, pct: 30, amount: 375 }] }, { prize_pool: 5000 });
    expect(f.pool).toBe(1250);
    expect(f.ladder).toEqual([{ place: 1, label: 'Place #1', amount: 625, text: '' }, { place: 2, label: 'Place #2', amount: 375, text: '' }]);
    expect(leagueTvFunding({}, { prize_pool: 5000 })).toEqual({ pool: 5000, ladder: null });
    expect(leagueTvFunding({ summary: { prize_pool: 0 } }, { prize_pool: 5000 }).pool).toBeNull();
    expect(leagueTvStandingsUrl('L1', 7)).toBe('/api/commander/leagues/L1/standings?venue_id=7&sync=0');
  });
  it('the display uses them', () => {
    const tv = read('pages/commander/displays/leaderboard.js');
    expect(tv).toMatch(/leagueTvStandingsUrl\(lg\.id, venueId\)/);
    expect(tv).toMatch(/prizePoolTotal: funding\.pool/);
    expect(tv).not.toMatch(/prizePoolTotal: Number\(lg\.prize_pool/);
  });
});

describe('11. the empty filter line is Title Case', () => {
  it('capitalises the status', () => {
    expect(noLeaguesFoundText('active')).toBe('No Active Leagues Found.');
    expect(noLeaguesFoundText('upcoming')).toBe('No Upcoming Leagues Found.');
    expect(noLeaguesFoundText('completed')).toBe('No Completed Leagues Found.');
    expect(noLeaguesFoundText('on_hold')).toBe('No On Hold Leagues Found.');
    expect(LEAGUES).not.toMatch(/`No \$\{leagueStatusFilter\} Leagues Found\.`/);
  });
});

describe('12. the dues receipt uses the shared cashier receipt, not an inline style popup', () => {
  it('maps the receipt and drops document.write', () => {
    const p = duesReceiptPayload({ league: 'Thursday', season: 'Q1', player_name: 'Mike', amount: 25, payment_method: 'cash', staff: 'Ann', at: '2026-12-13T20:00:00Z', transaction_id: 'abcdef123456' }, 'Room');
    expect(p.title).toBe('League Dues Receipt');
    expect(p.venueName).toBe('Room');
    expect(p.subtitle).toBe('Thursday (Q1)');
    expect(p.lines.find(l => l.label === 'Amount').value).toBe('$25.00');
    expect(p.lines.find(l => l.label === 'Ref').value).toBe('ABCDEF12');
    const receipt = fnSource(CONSOLE, 'DuesReceipt');
    expect(receipt).not.toMatch(/document\.write/);
    expect(receipt).not.toMatch(/<style>/);
    expect(receipt).toMatch(/buildCashierReceiptHtml\(duesReceiptPayload\(/);
  });
});

describe('13. money always shows two decimals when there are cents', () => {
  it('formats', () => {
    expect(formatMoney(12.5)).toBe('$12.50');
    expect(formatMoney(1234.05)).toBe('$1,234.05');
    expect(formatMoney(100)).toBe('$100');
    expect(formatMoney(0)).toBe('$0');
    expect(formatMoney('abc')).toBe('$0');
    expect(formatMoney(0.1 + 0.2)).toBe('$0.30');
    expect(CONSOLE).toMatch(/const money = formatMoney;/);
  });
});

describe('14. payout place labels use real ordinals', () => {
  it('ordinal', () => {
    const got = [1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 101, 111, 112].map(ordinal);
    expect(got).toEqual(['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '23rd', '101st', '111th', '112th']);
    expect(BUILDER).not.toMatch(/`\$\{nextPlace\}th Place`/);
    expect(BUILDER).toMatch(/`\$\{ordinal\(nextPlace\)\} Place`/);
  });
});

describe('15. a failed season load offers Retry', () => {
  it('renders an error with a retry button', () => {
    const main = CONSOLE.slice(CONSOLE.indexOf('export default function LeagueSeasonConsole'), CONSOLE.indexOf('function StandingsTab('));
    expect(main).toMatch(/onClick=\{\(\) => loadBoard\(\)\}/);
    expect(main).toMatch(/error \? 'Season Did Not Load' : 'Loading Season'/);
  });
});

describe('16. the check-in league strip belongs to the member just checked in', () => {
  it('clears at the start of each check-in and names the player', () => {
    const members = read('pages/commander/members.js');
    const fn = members.slice(members.indexOf('const handleScanCheckIn = useCallback'), members.indexOf("commanderFetch('/api/commander/members/checkin'"));
    expect(fn).toMatch(/setCheckinLeague\(null\)/);
    const strip = members.slice(members.indexOf('data-testid="checkin-league-badges"'), members.indexOf('data-testid="checkin-league-badges"') + 700);
    expect(strip).toMatch(/Checked In: \{checkinLeague\.name\}/);
    expect(strip).toMatch(/onClick=\{\(\) => setCheckinLeague\(null\)\}/);
  });
});

describe('17. editing a rules-locked league compares rules the way the server does', () => {
  const tpl = buildLeagueTemplates(new Date('2026-12-13T12:00:00Z'))[0];
  const stored = { ...tpl.config, rules_locked: true, cancelled_weeks: [{ date: '2026-12-24', reason: 'Holiday' }] };
  it('an untouched formula is unchanged even when the form copy is stale on season-owned keys', () => {
    const staleForm = parseLeagueConfig({ ...tpl.config, rules_locked: true }); // opened before the week was cancelled
    const r = rulesEditPayload(stored, staleForm);
    expect(r.changed).toBe(false);
    // and the season-owned keys sent are the stored ones, never the stale copy
    expect(r.scoring_system.cancelled_weeks).toEqual([{ date: '2026-12-24', reason: 'Holiday' }]);
  });
  it('a real formula change is detected', () => {
    const form = parseLeagueConfig({ ...stored, participation: Number(parseLeagueConfig(stored).participation) + 5 });
    expect(rulesEditPayload(stored, form).changed).toBe(true);
  });
  it('the page omits scoring_system when unchanged and gates the preview and PIN on the same answer', () => {
    expect(LEAGUES).toMatch(/\.\.\.\(rulesEdit\.changed \? \{ scoring_system: cleanConfig \} : \{\}\)/);
    expect(LEAGUES).toMatch(/if \(existingLeague && rulesEdit\.changed\) \{/);
    expect(LEAGUES).not.toMatch(/JSON\.stringify\(parseLeagueConfig\(existingLeague\.scoring_system\)\) !== /);
  });
});
