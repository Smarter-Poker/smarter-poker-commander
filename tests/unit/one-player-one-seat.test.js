import { cleanDisplayNotes } from '../../src/lib/commander/waitlistDisplayNotes.js';
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { isSamePlayer, findSeatedElsewhere } from '../../src/lib/commander/playerIdentity.js';

// QA wave 2 A13 (2026-12-07): the same walk-in name could be seated at two
// tables at once, and a seated walk-in with no phone stayed on other lists.

function db(tables) {
  return {
    from(name) {
      const f = [];
      const api = {
        select() { return api; },
        eq(k, v) { f.push((r) => r[k] === v); return api; },
        gte(k, v) { f.push((r) => String(r[k]) >= v); return api; },
        limit() { return Promise.resolve({ data: (tables[name] || []).filter((r) => f.every((fn) => fn(r))), error: null }); },
      };
      return api;
    },
  };
}

describe('isSamePlayer', () => {
  it('matches a walk-in by name, ignoring case and spaces', () => {
    expect(isSamePlayer({ player_name: 'Bob  Smith' }, { player_name: 'bob smith ' })).toBe(true);
  });
  it('different phones are different people', () => {
    expect(isSamePlayer({ player_name: 'Bob', player_phone: '(708) 555-0100' }, { player_name: 'Bob', player_phone: '7085550199' })).toBe(false);
    expect(isSamePlayer({ player_name: 'Bob', player_phone: '1-708-555-0100' }, { player_name: 'bob', player_phone: '7085550100' })).toBe(true);
  });
  it('account ids decide when both rows have one', () => {
    expect(isSamePlayer({ player_id: 'a', player_name: 'Bob' }, { player_id: 'b', player_name: 'Bob' })).toBe(false);
    expect(isSamePlayer({ player_id: 'a', player_name: 'Bob' }, { player_id: 'a', player_name: 'Robert' })).toBe(true);
  });
});

describe('findSeatedElsewhere', () => {
  const seats = [{ venue_id: 1, status: 'occupied', table_number: 2, seat_number: 5, player_name: 'QA Dana Walkin' }];
  it('finds a walk-in already seated by name', async () => {
    const { seat } = await findSeatedElsewhere(db({ commander_table_seats: seats, commander_waitlist: [] }), { venueId: 1, entry: { id: 'x', player_name: 'qa dana walkin' } });
    expect(seat).toEqual({ table_number: 2, seat_number: 5, player_name: 'QA Dana Walkin' });
  });
  it('a same-name player with a different phone is someone else', async () => {
    const wl = [{ id: 'old', venue_id: 1, status: 'seated', seated_at: new Date().toISOString(), player_name: 'QA Dana Walkin', player_phone: '7085550100' }];
    const { seat } = await findSeatedElsewhere(db({ commander_table_seats: seats, commander_waitlist: wl }), { venueId: 1, entry: { id: 'x', player_name: 'QA Dana Walkin', player_phone: '7085550199' } });
    expect(seat).toBeNull();
  });
});

describe('waitlist/seat wiring', () => {
  const src = fs.readFileSync('pages/api/waitlist/seat.js', 'utf8');
  it('refuses a second seat unless the desk asks to move', () => {
    expect(src).toMatch(/PLAYER_ALREADY_SEATED/);
    expect(src).toMatch(/move_existing !== true/);
  });
  it('clears other lists with the same identity rule', () => {
    expect(src).toMatch(/isSamePlayer\(row, entry\)/);
  });
});

describe('desk notes hide machine tags', () => {
  it('strips [TC:], [SOURCE:] and hold markers', () => {
    const src = fs.readFileSync('pages/commander/waitlist/desk.js', 'utf8');
    expect(src).toContain('cleanDisplayNotes(entry.notes)');
    expect(cleanDisplayNotes('[SOURCE:walk_in] [TC:T2 S3] [Arrival Hold Expired] [Player Self-Pass] Call Alex')).toBe('Call Alex');
  });
});
