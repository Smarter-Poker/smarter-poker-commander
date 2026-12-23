// @vitest-environment jsdom
/**
 * Add Game offers the room's games first (2026-12-22, Club JAQK).
 * A list typed by hand ("PL 2/5/10") beside the running game it was meant for ("PLO2510 2/5") is how one game
 * became two columns. With the room's game list the window fills the exact code and stakes; typing is the
 * "Other Game" fallback and a likely second spelling is named before it is added. Without the two new props the
 * window is the free-typed form it was, and the submit contract (onSubmit(pin, requestId), parent state) holds.
 */
import React, { useState } from 'react';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import WaitlistSecondaryModals, { WaitlistAddGameModal, addGameCatalog } from '../../src/components/commander/waitlist/WaitlistSecondaryModals';

afterEach(cleanup);

const custom = { headerColor: '#1054AE', accentColor: '#1054AE', bgColor: '#040D18', cardBgColor: '#0A1829', textColor: '#F2F7FF', borderColor: '#445E77' };
const catalog = [
  { short_code: 'NLH12', name: "NL Hold'em 1/2", stakes: '1/2', is_active: true },
  { short_code: 'NLH25', name: "NL Hold'em 2/5", stakes: '2/5', is_active: true },
  { short_code: 'PLO125', name: 'PLO 1/2/5', stakes: '1/2', is_active: true },
  { short_code: 'PLO2510', name: 'PLO 2/5/10', stakes: '2/5', is_active: true },
  { short_code: 'OLD', name: 'Retired Game', stakes: '4/8', is_active: false },
  { short_code: 'NOSTAKES', name: 'Dealer Choice', stakes: '', is_active: true },
];
const board = [
  { label: 'PLO2510 2/5', title: 'PLO 2/5/10', tables: [4], waiting: 0 },
  { label: 'PLO 1/2/5', title: 'PLO 1/2/5 (PLO)', tables: [], waiting: 3 },
];

function Harness({ onSubmit = () => {}, onClose = () => {}, initial = {}, ...props }) {
  const [type, setType] = useState(initial.type || '');
  const [stakes, setStakes] = useState(initial.stakes || '');
  const [table, setTable] = useState(initial.table || '');
  return React.createElement(React.Fragment, null,
    React.createElement(WaitlistAddGameModal, { busy: false, custom, newGameType: type, setNewGameType: setType, newGameStakes: stakes,
      setNewGameStakes: setStakes, newGameTable: table, setNewGameTable: setTable, onSubmit, onClose, ...props }),
    React.createElement('pre', { 'data-testid': 'state' }, JSON.stringify([type, stakes, table])));
}
const state = () => JSON.parse(screen.getByTestId('state').textContent);
const typeField = () => screen.queryByPlaceholderText('NLH, PLO, Etc.');
const stakesField = () => screen.queryByPlaceholderText('$1/$3, $2/$5, Etc.');
const pinField = () => document.querySelector('input[type="password"]');
const key = name => screen.getByRole('button', { name });
const addKey = () => screen.getByRole('button', { name: 'Add Game' });

describe('Add Game without the room game list', () => {
  it('is the free-typed form: both fields, no room keys, no warning', () => {
    render(React.createElement(Harness));
    expect(typeField()).toBeTruthy();
    expect(stakesField()).toBeTruthy();
    expect(screen.queryByText('Room Games')).toBeNull();
    expect(screen.queryByRole('button', { name: /Other Game/ })).toBeNull();
    fireEvent.change(typeField(), { target: { value: 'pl' } });
    fireEvent.change(stakesField(), { target: { value: '2/5/10' } });
    expect(state()).toEqual(['pl', '2/5/10', '']);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('keeps the submit contract: the PIN and one request id per distinct entry', () => {
    const onSubmit = vi.fn();
    render(React.createElement(Harness, { onSubmit }));
    expect(addKey().disabled).toBe(true);
    fireEvent.change(typeField(), { target: { value: 'nlh' } });
    fireEvent.change(stakesField(), { target: { value: '5/10' } });
    expect(addKey().disabled).toBe(true);
    fireEvent.change(pinField(), { target: { value: '12a34' } });
    expect(pinField().value).toBe('1234');
    fireEvent.click(addKey());
    fireEvent.click(addKey());
    expect(onSubmit).toHaveBeenCalledTimes(2);
    const [pin, first] = onSubmit.mock.calls[0];
    expect(pin).toBe('1234');
    expect(first).toMatch(/^[0-9a-f-]{36}$/);
    expect(onSubmit.mock.calls[1][1]).toBe(first);
    fireEvent.change(stakesField(), { target: { value: '10/20' } });
    fireEvent.click(addKey());
    expect(onSubmit.mock.calls[2][1]).not.toBe(first);
  });

  it('still warns from the board alone when only the columns are passed', () => {
    render(React.createElement(Harness, { boardColumns: board }));
    fireEvent.change(typeField(), { target: { value: 'pl' } });
    fireEvent.change(stakesField(), { target: { value: '2/5/10' } });
    expect(screen.getByRole('status').textContent).toContain('This Looks Like PLO 2/5/10, Already On The Board At T4');
  });
});

describe('Add Game with the room game list', () => {
  it('offers each active room game by the room name, then Other Game, and hides the typed fields', () => {
    render(React.createElement(Harness, { venueGameTypes: catalog, boardColumns: board }));
    const group = screen.getByRole('group', { name: 'Room Games' });
    const names = within(group).getAllByRole('button').map(node => node.querySelector('strong').textContent);
    expect(names).toEqual(["NL Hold'em 1/2", "NL Hold'em 2/5", 'PLO 1/2/5', 'PLO 2/5/10', 'Other Game']);
    expect(key(/^PLO 2\/5\/10/).textContent).toContain('Running At T4');
    expect(key(/^NL Hold'em 1\/2/).textContent).toContain('Not On The Board');
    expect(typeField()).toBeNull();
    expect(stakesField()).toBeNull();
    for (const node of within(group).getAllByRole('button')) {
      expect(node.className).toContain('cmd-satin-btn');
      expect(node.getAttribute('aria-pressed')).toBe('false');
    }
  });

  it('fills the catalog code and stakes when a room game is chosen, and sends them', () => {
    const onSubmit = vi.fn();
    render(React.createElement(Harness, { venueGameTypes: catalog, boardColumns: [], onSubmit }));
    fireEvent.click(key(/^PLO 2\/5\/10/));
    expect(state()).toEqual(['PLO2510', '2/5', '']);
    expect(key(/^PLO 2\/5\/10/).getAttribute('aria-pressed')).toBe('true');
    expect(key(/^NL Hold'em 2\/5/).getAttribute('aria-pressed')).toBe('false');
    expect(typeField()).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    fireEvent.change(pinField(), { target: { value: '1234' } });
    fireEvent.click(addKey());
    expect(onSubmit).toHaveBeenCalledWith('1234', expect.stringMatching(/^[0-9a-f-]{36}$/));
  });

  it('keeps free typing as Other Game and clears a chosen room game when it is opened', () => {
    render(React.createElement(Harness, { venueGameTypes: catalog, boardColumns: [] }));
    fireEvent.click(key(/^NL Hold'em 2\/5/));
    fireEvent.click(key(/^Other Game/));
    expect(state()).toEqual(['', '', '']);
    expect(key(/^Other Game/).getAttribute('aria-pressed')).toBe('true');
    expect(key(/^NL Hold'em 2\/5/).getAttribute('aria-pressed')).toBe('false');
    fireEvent.change(typeField(), { target: { value: 'Big O' } });
    fireEvent.change(stakesField(), { target: { value: '5/10' } });
    expect(state()).toEqual(['Big O', '5/10', '']);
    expect(screen.queryByRole('status')).toBeNull();
    // Choosing a room game again leaves the typed entry behind.
    fireEvent.click(key(/^PLO 1\/2\/5/));
    expect(state()).toEqual(['PLO125', '1/2', '']);
    expect(typeField()).toBeNull();
  });

  it('names the game on the board that a typed entry probably is, and swaps to it on request', () => {
    render(React.createElement(Harness, { venueGameTypes: catalog, boardColumns: board }));
    fireEvent.click(key(/^Other Game/));
    fireEvent.change(typeField(), { target: { value: 'pl' } });
    fireEvent.change(stakesField(), { target: { value: '2/5/10' } });
    const note = screen.getByRole('status');
    expect(note.textContent).toContain('This Looks Like PLO 2/5/10, Already On The Board At T4. Adding This Makes A Second List For The Same Game.');
    fireEvent.click(within(note).getByRole('button', { name: 'Use PLO 2/5/10' }));
    expect(state()).toEqual(['PLO2510', '2/5', '']);
    expect(key(/^PLO 2\/5\/10/).getAttribute('aria-pressed')).toBe('true');
    expect(typeField()).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('points a typed entry at the room game list when the game is not on the board', () => {
    render(React.createElement(Harness, { venueGameTypes: catalog, boardColumns: [] }));
    fireEvent.click(key(/^Other Game/));
    fireEvent.change(typeField(), { target: { value: 'nl' } });
    fireEvent.change(stakesField(), { target: { value: '$2/$5' } });
    expect(screen.getByRole('status').textContent).toContain("This Looks Like NL Hold'em 2/5 In The Room's Game List");
    fireEvent.click(screen.getByRole('button', { name: "Use NL Hold'em 2/5" }));
    expect(state()).toEqual(['NLH25', '2/5', '']);
  });

  it('says nothing for a different game: NLH 5/10 beside NLH 1/2 and 2/5', () => {
    render(React.createElement(Harness, { venueGameTypes: catalog, boardColumns: board }));
    fireEvent.click(key(/^Other Game/));
    fireEvent.change(typeField(), { target: { value: 'nlh' } });
    fireEvent.change(stakesField(), { target: { value: '5/10' } });
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('warns that a hand-typed list is already on the board when its room game is chosen, without offering the typed name', () => {
    render(React.createElement(Harness, { venueGameTypes: catalog, boardColumns: [{ label: 'PL 2/5/10', tables: [], waiting: 3 }] }));
    fireEvent.click(key(/^PLO 2\/5\/10/));
    const note = screen.getByRole('status');
    expect(note.textContent).toContain('This Looks Like PL 2/5/10, Already On The Board As An Interest List. Opening This Leaves Two Lists For One Game Until They Are Merged.');
    expect(within(note).queryByRole('button')).toBeNull();
    expect(state()).toEqual(['PLO2510', '2/5', '']);
  });

  it('shows the typed fields for an entry the desk already holds that is not a room game', () => {
    render(React.createElement(Harness, { venueGameTypes: catalog, boardColumns: [], initial: { type: 'MIXED', stakes: '4/8' } }));
    expect(typeField().value).toBe('MIXED');
    expect(key(/^Other Game/).getAttribute('aria-pressed')).toBe('true');
  });

  it('offers the room games when the list arrives after the window opened', () => {
    const view = render(React.createElement(Harness, { venueGameTypes: [], boardColumns: [] }));
    expect(typeField()).toBeTruthy();
    view.rerender(React.createElement(Harness, { venueGameTypes: catalog, boardColumns: [] }));
    expect(screen.getByRole('group', { name: 'Room Games' })).toBeTruthy();
    expect(typeField()).toBeNull();
  });
});

describe('addGameCatalog', () => {
  it('keeps active games with a code and stakes, once each, and tells twins apart by code', () => {
    expect(addGameCatalog(catalog).map(game => [game.gameType, game.stakes, game.title])).toEqual([
      ['NLH12', '1/2', "NL Hold'em 1/2"], ['NLH25', '2/5', "NL Hold'em 2/5"], ['PLO125', '1/2', 'PLO 1/2/5'], ['PLO2510', '2/5', 'PLO 2/5/10'],
    ]);
    const twins = [{ short_code: 'PLO_X', name: 'Five Card Omaha', stakes: '5/10' }, { short_code: 'PLO_Y', name: 'Five Card Omaha', stakes: '5/10' },
      { short_code: 'plo_x', name: 'Five Card Omaha', stakes: '$5/$10' }];
    expect(addGameCatalog(twins).map(game => game.title)).toEqual(['Five Card Omaha 5/10 (PLO_X)', 'Five Card Omaha 5/10 (PLO_Y)']);
    expect(addGameCatalog(undefined)).toEqual([]);
    expect(addGameCatalog([null, {}, { name: 'No Code', stakes: '1/2' }])).toEqual([]);
  });
});

describe('the desk forms pass the two props through', () => {
  it('renders the room games from the default export', () => {
    render(React.createElement(WaitlistSecondaryModals, { custom, showAddGame: true, newGameType: '', setNewGameType() {}, newGameStakes: '',
      setNewGameStakes() {}, newGameTable: '', setNewGameTable() {}, onAddGame() {}, onCloseAddGame() {}, venueGameTypes: catalog, boardColumns: board }));
    expect(screen.getByRole('group', { name: 'Room Games' })).toBeTruthy();
    expect(key(/^PLO 2\/5\/10/).textContent).toContain('Running At T4');
  });

  it('keeps dashes and emoji out of the window and its helper', () => {
    for (const file of ['src/components/commander/waitlist/WaitlistSecondaryModals.jsx', 'src/lib/commander/waitlistGameMatch.js']) {
      const source = readFileSync(new URL('../../' + file, import.meta.url), 'utf8');
      const added = file.endsWith('.jsx') ? source.slice(source.indexOf('export function addGameCatalog'), source.indexOf('export function WaitlistDeskSettingsModal')) : source;
      expect(added, file).not.toMatch(/[\u2012-\u2015\u{1F300}-\u{1FAFF}]/u);
    }
  });
});
