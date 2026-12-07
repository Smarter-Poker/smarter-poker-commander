/**
 * LAW: a "contains" filter on a JSON column uses JSON brackets.
 * commander_leagues.venues is JSON ([1996]). `venues.cs.{1996}` is the Postgres
 * array form; the database rejects it for JSON and the Leagues list answered
 * 500 for every room until the click-through found it (2026-12-07).
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, out); else if (e.name.endsWith('.js')) out.push(full);
  }
  return out;
}

describe('leagues list filter law', () => {
  it('the leagues list asks for JSON containment', () => {
    const src = fs.readFileSync('pages/api/leagues/index.js', 'utf8');
    expect(src).toContain('venues.cs.[${Number(staffVenueId)}]');
  });

  it('no route filters commander_leagues.venues with the array form', () => {
    const offenders = walk('pages/api').filter((f) => /venues\.cs\.\{/.test(fs.readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });
});

describe('a table tablet never shows another room', () => {
  it('with no venue named, the tablet feed answers only when one room has that table number', () => {
    const src = fs.readFileSync('pages/api/dealer/tablet-data.js', 'utf8');
    expect(src).toMatch(/tableQuery\.limit\(venue_id \? 1 : 2\)/);
    expect(src).toMatch(/if \(!venue_id && \(tableRows \|\| \[\]\)\.length > 1\) \{[\s\S]{0,200}VENUE_REQUIRED/);
  });

  it('the player and table tablets accept either spelling of the venue on their link', () => {
    for (const page of ['player', 'tablet']) {
      const src = fs.readFileSync(`pages/commander/${page}/[tableNumber].js`, 'utf8');
      expect(src).toMatch(/router\.query\.venue \|\| router\.query\.venue_id/);
    }
  });
});
