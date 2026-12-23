// @vitest-environment jsdom
/**
 * Game name and stakes are drop-downs ending in a custom entry (owner request, 2026-12-23), and a choice is always
 * stored under the room's own code, so a rename can never start a second spelling of a room game.
 */
import React, { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { WaitlistEditGameModal } from '../../src/components/commander/waitlist/WaitlistSecondaryModals';
import { STANDARD_GAMES, describeGame, gameNameOptions, resolveGame, stakesOptions } from '../../src/lib/commander/gameNameOptions';
import { withCustomGameName } from '../../src/lib/commander/customGameName';

afterEach(cleanup);
const catalog = [
  { short_code: 'NLH12', name: "NL Hold'em 1/2", stakes: '1/2', is_active: true },
  { short_code: 'PLO125', name: 'PLO 1/2/5', stakes: '1/2', is_active: true },
  { short_code: 'PLO125', name: 'PLO 1/2/5', stakes: '1/2', is_active: true },
  { short_code: 'MIX510', name: 'Mixed Game', stakes: '5/10', is_active: true },
];

describe('gameNameOptions', () => {
  it('reads a stored game the way the room says it, and back to the same code', () => {
    for (const row of catalog) {
      const shown = describeGame(row.short_code, row.stakes, catalog);
      expect(resolveGame(shown.name, shown.stakes, catalog)).toEqual({ gameType: row.short_code, stakes: row.stakes });
    }
    expect(describeGame('PLO125', '1/2', catalog)).toEqual({ name: 'PLO', stakes: '1/2/5' });
    expect(describeGame('PL', '2/5/10', catalog)).toEqual({ name: 'PL', stakes: '2/5/10' });
  });

  it('uses the standard code for stakes the room list does not have', () => {
    expect(resolveGame("NL Hold'em", '5/10', catalog)).toEqual({ gameType: 'NLH', stakes: '5/10' });
    expect(resolveGame('Mixed Game', '10/20', catalog)).toEqual({ gameType: 'MIXED', stakes: '10/20' });
    expect(resolveGame('Dealers Choice', '1/2', catalog)).toEqual({ gameType: 'DEALERS CHOICE', stakes: '1/2' });
  });

  it('offers each game and each stake once, with the current one kept', () => {
    const names = gameNameOptions(catalog, 'PL');
    expect(names[0]).toBe('PL');
    expect(names.filter(name => name === 'PLO')).toHaveLength(1);
    expect(new Set(names).size).toBe(names.length);
    const stakes = stakesOptions(catalog, '$1/$2');
    expect(stakes).toContain('$1/$2');
    expect(stakes).not.toContain('1/2');
    expect(stakes.indexOf('1/2/5')).toBeLessThan(stakes.indexOf('2/5'));
    expect(stakesOptions(catalog, 'Spread Limit')[0]).toBe('Spread Limit');
  });

  it('offers only standard codes a table may deal (commander_validate_floor_game_type)', () => {
    const dealt = ['nlh', 'nlhe', 'plo', 'plo4', 'plo5', 'plo6', 'plo8', 'bigo', 'lhe', 'stud', 'stud8', 'razz', 'horse', 'mixed', 'badugi', 'pineapple'];
    for (const game of STANDARD_GAMES) expect(dealt).toContain(game.code.toLowerCase());
  });
});

describe('Edit Game', () => {
  const custom = { accentColor: '#1054AE', cardBgColor: '#0A1829', borderColor: '#445E77' };
  function Harness({ game, onSave = () => {} }) {
    const [editGame, setEditGame] = useState({ oldLabel: 'x', running: true, pin: '1234', ...game });
    return React.createElement(React.Fragment, null,
      React.createElement(WaitlistEditGameModal, { busy: false, editGame, setEditGame, custom, onSave, onRemove() {}, onClose() {}, venueGameTypes: catalog }),
      React.createElement('pre', { 'data-testid': 'state' }, JSON.stringify([editGame.gameType, editGame.stakes])));
  }
  const state = () => JSON.parse(screen.getByTestId('state').textContent);
  const pick = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  const save = () => screen.getByRole('button', { name: 'Save' });

  it('lets a running game change its name and its stakes', () => {
    render(React.createElement(Harness, { game: { gameType: 'PLO125', stakes: '1/2' } }));
    expect(screen.getByLabelText('Game Name').value).toBe('PLO');
    expect(screen.getByLabelText('Stakes').value).toBe('1/2/5');
    expect(screen.getByLabelText('Game Name').disabled).toBe(false);
    expect(save().disabled).toBe(false);
    pick('Stakes', '2/5');
    expect(state()).toEqual(['PLO', '2/5']);
    pick('Game Name', "NL Hold'em");
    pick('Stakes', '1/2');
    expect(state()).toEqual(['NLH12', '1/2']);
  });

  it('hands back the stored pair when both are put back, even for a second spelling', () => {
    render(React.createElement(Harness, { game: { gameType: 'PLO', stakes: '1/2/5' } }));
    pick('Stakes', '2/5');
    pick('Stakes', '1/2/5');
    expect(state()).toEqual(['PLO', '1/2/5']);
  });

  it('takes a custom name and custom stakes, and waits for both', () => {
    render(React.createElement(Harness, { game: { gameType: 'PLO125', stakes: '1/2' } }));
    pick('Game Name', '::custom');
    expect(save().disabled).toBe(true);
    pick('Custom Game Name', 'Tahoe');
    pick('Stakes', '::custom');
    expect(save().disabled).toBe(true);
    pick('Custom Stakes', '3/6/12');
    expect(state()).toEqual(['TAHOE', '3/6/12']);
    expect(save().disabled).toBe(false);
  });

  it('never makes a second spelling of a room game out of a typed name', () => {
    render(React.createElement(Harness, { game: { gameType: 'NLH12', stakes: '1/2' } }));
    pick('Game Name', '::custom');
    pick('Stakes', '1/2/5');
    for (const typed of ['pl', 'PLO', 'plo']) {
      pick('Custom Game Name', typed);
      expect(state()).toEqual(['PLO125', '1/2']);
      expect(screen.getByLabelText('Custom Game Name').value).toBe(typed);
    }
  });
});

describe('a custom name on a running game', () => {
  const refused = { data: null, error: { code: '23514', message: 'Choose a game from this room’s catalog.' } };
  const done = { data: { ok: true }, error: null };
  const terms = { short_code: 'PLO125', stakes: '1/2', min_buyin: 200, max_buyin: 500, rake_type: 'time', rake_percent: 0, rake_cap: 0, time_rate: 12, max_players: 9, color: '#10B981' };
  function database() {
    const calls = { inserted: null, deleted: [] };
    const list = { eq: () => list, limit: async () => ({ data: [terms], error: null }) };
    const gone = { eq: (key, value) => { calls.deleted.push([key, value]); return gone; }, error: null };
    return { calls, from: () => ({ select: () => list, delete: () => gone,
      insert: row => { calls.inserted = row; return { select: () => ({ maybeSingle: async () => ({ data: { id: 'new' }, error: null }) }) }; } }) };
  }
  const options = (db, role = 'manager', gameType = 'TAHOE') => ({ db, venueId: 1996, signer: { role }, gameType, stakes: '1/2', from: { type: 'PLO125', stakes: '1/2' } });

  it('leaves the room list alone when the database takes the name', async () => {
    const db = database();
    expect(await withCustomGameName(async () => done, options(db))).toBe(done);
    expect(db.calls.inserted).toBeNull();
  });

  it('adds the name on a manager PIN with the terms of the game it renames, then runs once more', async () => {
    const db = database();
    const run = vi.fn().mockResolvedValueOnce(refused).mockResolvedValueOnce(done);
    expect(await withCustomGameName(run, options(db))).toBe(done);
    expect(run).toHaveBeenCalledTimes(2);
    expect(db.calls.inserted).toMatchObject({ venue_id: 1996, short_code: 'TAHOE', name: 'TAHOE 1/2', stakes: '1/2', rake_type: 'time', time_rate: 12, rake_cap: 0, min_buyin: 200 });
    expect(db.calls.deleted).toEqual([]);
  });

  it('refuses a supervisor PIN and a long name without touching the list', async () => {
    for (const args of [['floor'], ['owner', 'DEALERS CHOICE MIX']]) {
      const db = database();
      const answer = await withCustomGameName(async () => refused, options(db, ...args));
      expect(answer.error.code).toBe('P0403');
      expect(db.calls.inserted).toBeNull();
    }
  });

  it('takes the name off again when the second run fails, and never retries another refusal', async () => {
    const db = database();
    const clash = { data: null, error: { code: 'P0409', message: 'That game is already on the board. Merge the two games instead.' } };
    const run = vi.fn().mockResolvedValueOnce(refused).mockResolvedValueOnce(clash);
    expect(await withCustomGameName(run, options(db))).toBe(clash);
    expect(db.calls.deleted).toEqual([['venue_id', 1996], ['id', 'new']]);
    const other = vi.fn().mockResolvedValue(clash);
    await withCustomGameName(other, options(database()));
    expect(other).toHaveBeenCalledTimes(1);
  });
});
