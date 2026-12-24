// @vitest-environment jsdom
/**
 * Add Game offers the room's games first (2026-12-22, Club JAQK).
 * A list typed by hand ("PL 2/5/10") beside the running game it was meant for ("PLO2510 2/5") is how one game
 * became two columns. The game and its stakes are two drop-downs that fill the room's own code and stakes; a
 * custom entry that is probably a known game is named before it is added. The submit contract
 * (onSubmit(pin, requestId), parent state) holds.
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
const nameSelect = () => screen.getByLabelText('Game Name');
const stakesSelect = () => screen.getByLabelText('Stakes');
const typeField = () => screen.queryByLabelText('Custom Game Name');
const stakesField = () => screen.queryByLabelText('Custom Stakes');
const choose = (field, value) => fireEvent.change(field, { target: { value } });
const options = field => [...field.options].map(option => option.textContent);
const typeGame = (name, stakes) => {
  choose(nameSelect(), '::custom');
  choose(stakesSelect(), '::custom');
  choose(typeField(), name);
  choose(stakesField(), stakes);
};
const pinField = () => document.querySelector('input[type="password"]');
const addKey = () => screen.getByRole('button', { name: 'Add Game' });

describe('Add Game without the room game list', () => {
  it('offers the standard games and stakes, each list ending in its custom entry', () => {
    render(React.createElement(Harness));
    expect(options(nameSelect())).toEqual(expect.arrayContaining(["NL Hold'em", 'PLO', 'Big O']));
    expect(options(nameSelect()).at(-1)).toBe('Add Custom Name');
    expect(options(stakesSelect()).at(-1)).toBe('Add Custom Stakes');
    expect(typeField()).toBeNull();
    expect(stakesField()).toBeNull();
    choose(nameSelect(), "NL Hold'em");
    choose(stakesSelect(), '1/3');
    expect(state()).toEqual(['NLH', '1/3', '']);
  });

  it('keeps the submit contract: the PIN and one request id per distinct entry', () => {
    const onSubmit = vi.fn();
    render(React.createElement(Harness, { onSubmit }));
    expect(addKey().disabled).toBe(true);
    choose(nameSelect(), "NL Hold'em");
    choose(stakesSelect(), '5/10');
    expect(addKey().disabled).toBe(true);
    choose(pinField(), '12a34');
    expect(pinField().value).toBe('1234');
    fireEvent.click(addKey());
    fireEvent.click(addKey());
    expect(onSubmit).toHaveBeenCalledTimes(2);
    const [pin, first] = onSubmit.mock.calls[0];
    expect(pin).toBe('1234');
    expect(first).toMatch(/^[0-9a-f-]{36}$/);
    expect(onSubmit.mock.calls[1][1]).toBe(first);
    choose(stakesSelect(), '10/20');
    fireEvent.click(addKey());
    expect(onSubmit.mock.calls[2][1]).not.toBe(first);
  });

  it('still warns from the board alone when only the columns are passed', () => {
    render(React.createElement(Harness, { boardColumns: board }));
    typeGame('pl', '2/5/10');
    expect(state()).toEqual(['pl', '2/5/10', '']);
    expect(screen.getByRole('status').textContent).toContain('This Looks Like PLO 2/5/10, Already On The Board At T4');
  });
});

describe('Add Game with the room game list', () => {
  it('sends the room code when the chosen name and stakes are a room game', () => {
    const onSubmit = vi.fn();
    render(React.createElement(Harness, { venueGameTypes: catalog, boardColumns: [], onSubmit }));
    choose(nameSelect(), 'PLO');
    choose(stakesSelect(), '2/5/10');
    expect(state()).toEqual(['PLO2510', '2/5', '']);
    expect(nameSelect().value).toBe('PLO');
    expect(stakesSelect().value).toBe('2/5/10');
    expect(screen.getByText('Not On The Board')).toBeTruthy();
    expect(screen.queryByRole('status')).toBeNull();
    choose(pinField(), '1234');
    fireEvent.click(addKey());
    expect(onSubmit).toHaveBeenCalledWith('1234', expect.stringMatching(/^[0-9a-f-]{36}$/));
  });

  it('says where the chosen game already is', () => {
    render(React.createElement(Harness, { venueGameTypes: catalog, boardColumns: [board[0]] }));
    choose(nameSelect(), 'PLO');
    choose(stakesSelect(), '2/5/10');
    expect(screen.getByText('Running At T4')).toBeTruthy();
  });

  it('names the game on the board that a custom entry probably is, and swaps to it on request', () => {
    render(React.createElement(Harness, { venueGameTypes: catalog, boardColumns: board }));
    typeGame('pl', '2/5/10');
    const note = screen.getByRole('status');
    expect(note.textContent).toContain('This Looks Like PLO 2/5/10, Already On The Board At T4. Adding This Makes A Second List For The Same Game.');
    fireEvent.click(within(note).getByRole('button', { name: 'Use PLO 2/5/10' }));
    expect(state()).toEqual(['PLO2510', '2/5', '']);
    expect(nameSelect().value).toBe('PLO');
    expect(stakesSelect().value).toBe('2/5/10');
    expect(typeField()).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('points a custom entry at the room game list when the game is not on the board', () => {
    render(React.createElement(Harness, { venueGameTypes: catalog, boardColumns: [] }));
    typeGame('nl', '$2/$5');
    expect(screen.getByRole('status').textContent).toContain("This Looks Like NL Hold'em 2/5 In The Room's Game List");
    fireEvent.click(screen.getByRole('button', { name: "Use NL Hold'em 2/5" }));
    expect(state()).toEqual(['NLH25', '2/5', '']);
  });

  it('takes a name and stakes on neither list exactly as typed', () => {
    render(React.createElement(Harness, { venueGameTypes: catalog, boardColumns: board }));
    typeGame('Dealers Choice', 'Spread Limit');
    expect(state()).toEqual(['Dealers Choice', 'Spread Limit', '']);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('warns that a hand-typed list is already on the board when its room game is chosen, without offering the typed name', () => {
    render(React.createElement(Harness, { venueGameTypes: catalog, boardColumns: [{ label: 'PL 2/5/10', tables: [], waiting: 3 }] }));
    choose(nameSelect(), 'PLO');
    choose(stakesSelect(), '2/5/10');
    const note = screen.getByRole('status');
    expect(note.textContent).toContain('This Looks Like PL 2/5/10, Already On The Board As An Interest List. Opening This Leaves Two Lists For One Game Until They Are Merged.');
    expect(within(note).queryByRole('button')).toBeNull();
    expect(state()).toEqual(['PLO2510', '2/5', '']);
  });

  it('matches a game chosen before the room list arrived to the room code', () => {
    const view = render(React.createElement(Harness, { venueGameTypes: [], boardColumns: [] }));
    choose(nameSelect(), 'PLO');
    choose(stakesSelect(), '2/5/10');
    expect(state()).toEqual(['PLO', '2/5/10', '']);
    view.rerender(React.createElement(Harness, { venueGameTypes: catalog, boardColumns: [] }));
    expect(state()).toEqual(['PLO2510', '2/5', '']);
    expect(stakesSelect().value).toBe('2/5/10');
  });

  it('uses the room games when the list arrives after the window opened', () => {
    const view = render(React.createElement(Harness, { venueGameTypes: [], boardColumns: [] }));
    view.rerender(React.createElement(Harness, { venueGameTypes: catalog, boardColumns: [] }));
    choose(nameSelect(), 'PLO');
    choose(stakesSelect(), '1/2/5');
    expect(state()).toEqual(['PLO125', '1/2', '']);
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
    expect(options(nameSelect()).slice(1, 3)).toEqual(["NL Hold'em", 'PLO']);
  });

  it('keeps dashes and emoji out of the window and its helper', () => {
    for (const file of ['src/components/commander/waitlist/WaitlistSecondaryModals.jsx', 'src/lib/commander/waitlistGameMatch.js']) {
      const source = readFileSync(new URL('../../' + file, import.meta.url), 'utf8');
      const added = file.endsWith('.jsx') ? source.slice(source.indexOf('export function addGameCatalog'), source.indexOf('export function WaitlistDeskSettingsModal')) : source;
      expect(added, file).not.toMatch(/[\u2012-\u2015\u{1F300}-\u{1FAFF}]/u);
    }
  });
});
