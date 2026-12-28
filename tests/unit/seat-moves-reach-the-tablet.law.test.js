/**
 * Law (2026-12-23): whoever changes a tournament chair tells the tablets, and
 * whoever moves a player uses the one patch that sends them to the dealer.
 *
 * Eleven routes wrote chairs without a word to the tablets, and eight moved
 * players who then still read "Verified" at a table they had not reached.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = 'pages/api/tournaments';
const routes = readdirSync(ROOT, { recursive: true }).map(String).filter((f) => f.endsWith('.js')).map((f) => join(ROOT, f));
const strip = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

/** The argument text of every .update( / .insert( on commander_tournament_entries. */
function entryWrites(src) {
  const out = [];
  for (const m of src.matchAll(/from\(\s*'commander_tournament_entries'\s*\)\s*\.(?:update|insert)\(/g)) {
    let depth = 0;
    let end = m.index + m[0].length;
    for (; end < src.length; end += 1) {
      if ('({['.includes(src[end])) depth += 1;
      else if (')}]'.includes(src[end])) { if (depth === 0) break; depth -= 1; }
    }
    const arg = src.slice(m.index + m[0].length, end).trim();
    // A payload held in a variable is read where it is built.
    const named = /^\w+$/.test(arg) ? src.slice(src.search(new RegExp(`\\b(?:const|let)\\s+${arg}\\s*=`))).slice(0, 1500) : '';
    out.push(`${arg}\n${named}`);
  }
  return out;
}

const SEAT_CALLS = /\b(?:seatMovePatch|executeSeatMoves|claimOpenSeat|checkAndExecuteAutoBreak)\(|'commander_commit_day2_seating'/;
const SEAT_COLUMN = /\b(?:table_number|seat_number)\b\s*[:,]/;
const changesChairs = (src) => SEAT_CALLS.test(src) || entryWrites(src).some((w) => SEAT_COLUMN.test(w))
  || /from\(\s*'commander_tables'\s*\)\s*\.update\(\s*\{[^}]*tournament_id/.test(src);
const tellsTablets = (src) => /\b(?:notifySeatTables|broadcastTableSync)\(/.test(src);

/** Writes a chair, and why it is not a move of a seated player. */
const NOT_A_MOVE = {
  'pages/api/tournaments/[id]/entries.js': 'a new entry',
  'pages/api/tournaments/[id]/register.js': 'a new entry, seated a moment ago in the same request',
  'pages/api/tournaments/[id]/bag-and-tag.js': 'the chair is given up for the night',
  'pages/api/tournaments/[id]/payout.js': 'the player leaves the chair with a seat already won',
  'pages/api/tournaments/[id]/merge-flights.js': 'a new Day 2 entry',
  'pages/api/tournaments/[id]/entries/[entryId]/verify.js': 'the dealer check itself',
  'pages/api/tournaments/[id]/entries/[entryId]/promote.js': 'an alternate takes a first chair',
  'pages/api/tournaments/[id]/entries/[entryId]/restore.js': 'back in the chair they busted from; any other uses the patch',
  'pages/api/tournaments/[id]/seat-conflicts.js': 'the contested chair is cleared, then the patch is used',
  'pages/api/tournaments/index.js': 'the first draw of a sit and go',
};

describe('every chair change reaches the tablets', () => {
  it('the detector sees the mistake', () => {
    const bad = "await db.from('commander_tournament_entries').update({ table_number: 4, seat_number: 2 }).eq('id', id);";
    expect(changesChairs(bad)).toBe(true);
    expect(tellsTablets(bad)).toBe(false);
    expect(changesChairs("const p = { table_number: 4 };\nawait db.from('commander_tournament_entries').update(p)")).toBe(true);
    expect(changesChairs("db.from('commander_tournament_entries').select('table_number, seat_number')")).toBe(false);
  });

  it('a route that changes a chair or a table assignment notifies them', () => {
    const chairs = routes.filter((f) => changesChairs(strip(readFileSync(f, 'utf8'))));
    // Not vacuous: the routes this law was written for are in the list.
    for (const f of ['balance-execute', 'break-table', 'auto-break', 'final-table', 'resume-day', 'merge-flights', 'seat-conflicts', 'tables', 'entries', 'bag-and-tag', 'clock', 'move-player', 'entries/[entryId]/restore']) {
      expect(chairs, f).toContain(`${ROOT}/[id]/${f}.js`);
    }
    // A sit and go is drawn as it is created, before any tablet is on it.
    const silent = chairs.filter((f) => f !== `${ROOT}/index.js` && !tellsTablets(strip(readFileSync(f, 'utf8'))));
    expect(silent).toEqual([]);
  });

  it('a route that breaks a table or bags the day notifies in that branch, not only elsewhere in the file', () => {
    const near = (file, anchor, span) => {
      const src = readFileSync(`${ROOT}/[id]/${file}`, 'utf8');
      const at = src.indexOf(anchor);
      expect(at, `${file}: ${anchor}`).toBeGreaterThan(-1);
      return src.slice(at, at + span);
    };
    expect(near('clock.js', 'await checkAndExecuteAutoBreak(', 500)).toContain('notifySeatTables(');
    expect(near('eliminate.js', '? await checkAndExecuteAutoBreak(', 500)).toContain('notifySeatTables(');
    expect(near('bag-and-tag.js', "status: 'bagged',", 9000)).toContain("reason: 'day_bagged'");
  });
});

describe('every move of a player uses the one patch', () => {
  it('no route writes a chair by hand onto an existing entry', () => {
    const byHand = routes.filter((f) => entryWrites(strip(readFileSync(f, 'utf8')))
      .some((w) => SEAT_COLUMN.test(w) && !/seatMovePatch\(/.test(w)));
    expect(byHand.filter((f) => !NOT_A_MOVE[f])).toEqual([]);
  });

  it('the vendored automatic break writes arrival marks via buildAutoBreakMovePatch', () => {
    const vendored = strip(readFileSync('vendor/commander-shared/src/lib/commander/tournamentAutoBreak.js', 'utf8'));
    expect(vendored).toMatch(/buildAutoBreakMovePatch\(/);
  });
});
