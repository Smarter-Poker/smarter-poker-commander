// @vitest-environment jsdom
/**
 * The Split Table and Break Feeder dialogs and the Feeder Order setting,
 * rendered and driven the way staff use them (2026-12-22 waitlist desk
 * follow-up). The desk wires them; these pin what each one sends.
 */
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import SplitTableDialog from '../../src/components/commander/waitlist/SplitTableDialog';
import BreakFeederDialog from '../../src/components/commander/waitlist/BreakFeederDialog';
import FeederOrderSetting from '../../src/components/commander/waitlist/FeederOrderSetting';

afterEach(cleanup);
const h = React.createElement;
const button = name => screen.getByRole('button', { name });

describe('Split Table dialog', () => {
  const game = { label: 'NLH 1/3', title: 'No Limit 1/3', tables: [4, 1], mainTable: 1 };
  const catalog = [
    { name: 'No Limit 1/3', short_code: 'NLH', stakes: '1/3' },
    { name: 'PLO 2/5/10', short_code: 'PLO2510', stakes: '2/5' },
    { name: 'No Limit 2/5', short_code: 'NLH', stakes: '2/5' },
  ];
  const open = (props = {}) => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const onDismiss = vi.fn();
    render(h(SplitTableDialog, { game, venueGameTypes: catalog, takenLabels: ['NLH 1/3', 'PLO2510 2/5'], onDismiss, onSubmit, ...props }));
    return { onSubmit, onDismiss };
  };

  it('is the registered dialog and names the game and its tables', () => {
    open();
    const dialog = screen.getByRole('dialog', { name: 'Split Table' });
    expect(dialog.getAttribute('data-satin-dialog')).toBe('waitlist-split-table');
    expect(screen.getByText('No Limit 1/3 · T1 · T4')).toBeTruthy();
    expect(button('Split Table').disabled).toBe(true);
  });

  it('sends the chosen table, the new game from the room list and the PIN, once', async () => {
    const { onSubmit } = open();
    fireEvent.click(button(/^T4/));
    // The game itself and a game already on the desk are not offered.
    expect(screen.queryByRole('button', { name: /PLO 2\/5\/10/ })).toBeNull();
    fireEvent.click(button(/No Limit 2\/5/));
    expect(screen.getByText('Two Games')).toBeTruthy();
    expect(screen.getByText('T4 Leaves The Must-Move Chain. Tables That Fed It Feed The Table It Fed. Waiting Players Stay With No Limit 1/3.')).toBeTruthy();
    expect(button('Split Table').disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Staff PIN'), { target: { value: '4821' } });
    await act(async () => { fireEvent.click(button('Split Table')); });
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith({ table: 4, gameType: 'NLH', stakes: '2/5', pin: '4821' });
    expect(screen.getByLabelText('Staff PIN').value).toBe('');
  });

  it('accepts a typed game, refuses a name already on the board, and shows a refusal from the server', async () => {
    const onSubmit = vi.fn().mockRejectedValue(new Error("Choose A Game From This Room's Catalog."));
    open({ onSubmit });
    fireEvent.click(button(/^T1/));
    fireEvent.change(screen.getByLabelText('Game'), { target: { value: 'plo2510' } });
    fireEvent.change(screen.getByLabelText('Stakes'), { target: { value: '$2/$5' } });
    expect(screen.getByRole('alert').textContent).toBe('That Game Is Already On The Board. Split Into A Different Game.');
    expect(screen.queryByLabelText('Staff PIN')).toBeNull();
    fireEvent.change(screen.getByLabelText('Game'), { target: { value: 'not a game' } });
    fireEvent.change(screen.getByLabelText('Staff PIN'), { target: { value: '4821' } });
    await act(async () => { fireEvent.click(button('Split Table')); });
    expect(onSubmit).toHaveBeenCalledWith({ table: 1, gameType: 'NOT A GAME', stakes: '$2/$5', pin: '4821' });
    expect(screen.getByRole('alert').textContent).toBe("Choose A Game From This Room's Catalog.");
  });

  it('a game on one table cannot be split: it points to rename', () => {
    open({ game: { label: 'NLH 1/3', title: 'No Limit 1/3', tables: [4] } });
    expect(screen.getByText('This Game Runs On One Table. Rename The Game Instead.')).toBeTruthy();
    expect(screen.queryByText('Table To Split Out')).toBeNull();
    expect(button('Split Table').disabled).toBe(true);
  });
});

describe('Break Feeder dialog', () => {
  const seat = (id, number, name, seated_at) => ({ id, seat_number: number, player_name: name, seated_at, status: 'occupied' });
  const group = { chain: [
    { id: 'g1', table_number: 1, is_must_move: false, parent_game_id: null, open_seats: [2], seats: [] },
    { id: 'g2', table_number: 2, is_must_move: true, parent_game_id: 'g1', move_target_game_id: 'g1', open_seats: [1], seats: [] },
    { id: 'g3', table_number: 3, is_must_move: true, parent_game_id: 'g2', move_target_game_id: 'g2', open_seats: [],
      seats: [seat('d', 2, 'Dee', '2026-12-22T19:59:00Z'), seat('c', 4, 'Cal', '2026-12-22T17:00:00Z'), seat('b', 9, 'Ben', '2026-12-22T18:00:00Z')] },
    { id: 'g5', table_number: 5, is_must_move: true, parent_game_id: 'g3', move_target_game_id: 'g3', open_seats: [1], seats: [] },
  ] };
  const server = {
    order: 'feeder', preview: 'f'.repeat(32),
    moves: [{ from_seat: 4, player_name: 'Cal', to_table: 2, to_seat: 1, seated_at: '2026-12-22T17:00:00Z' },
      { from_seat: 9, player_name: 'Ben', to_table: 1, to_seat: 2, seated_at: '2026-12-22T18:00:00Z' }],
    waitlist: [{ from_seat: 2, player_name: 'Dee', seated_at: '2026-12-22T19:59:00Z' }],
  };
  const names = () => screen.getAllByRole('listitem').map(item => item.textContent.replace(/\s+/g, ' '));

  it('shows its own plan at once, then the plan the server reviewed, and confirms exactly that plan', async () => {
    let answer;
    const onPreview = vi.fn(() => new Promise(resolve => { answer = resolve; }));
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(h(BreakFeederDialog, { group, feederGameId: 'g3', onDismiss: vi.fn(), onPreview, onSubmit }));
    const dialog = screen.getByRole('dialog', { name: 'Break Feeder' });
    expect(dialog.getAttribute('data-satin-dialog')).toBe('waitlist-break-feeder');
    expect(screen.getByText(/^T3 Into T2/)).toBeTruthy();
    // Longest seated first, before the server has answered.
    expect(names().map(text => text.match(/Cal|Ben|Dee/)[0])).toEqual(['Cal', 'Ben', 'Dee']);
    expect(names()[0]).toContain('T2');
    expect(names()[2]).toContain('Waitlist');
    expect(button('Checking').disabled).toBe(true);
    expect(onSubmit).not.toHaveBeenCalled();

    await act(async () => { answer(server); });
    expect(onPreview).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Reviewed With The Room As It Is Now. T3 Closes When You Confirm.')).toBeTruthy();
    expect(screen.getByText('Tables That Fed T3 Then Feed T2: T5')).toBeTruthy();
    expect(screen.getByText(/^No Open Seat For 1 Of These Players/)).toBeTruthy();
    await act(async () => { fireEvent.click(button('Break Table')); });
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith({ expected: 'f'.repeat(32) });
  });

  it('shows the server plan when it differs from the local one (an away player the status read leaves out)', async () => {
    const onPreview = vi.fn().mockResolvedValue({ ...server,
      moves: [{ from_seat: 6, player_name: 'Away Amy', to_table: 2, to_seat: 1, seated_at: '2026-12-22T16:00:00Z' }, { ...server.moves[0], to_table: 1, to_seat: 2 }],
      waitlist: [server.moves[1], server.waitlist[0]] });
    render(h(BreakFeederDialog, { group, feederGameId: 'g3', onDismiss: vi.fn(), onPreview, onSubmit: vi.fn() }));
    await waitFor(() => expect(button('Break Table').disabled).toBe(false));
    expect(names().map(text => text.match(/Away Amy|Cal|Ben|Dee/)[0])).toEqual(['Away Amy', 'Cal', 'Ben', 'Dee']);
  });

  it('a refused confirmation spends the reviewed plan: the dialog reports it and reviews again', async () => {
    const onPreview = vi.fn().mockResolvedValue(server);
    const onSubmit = vi.fn().mockRejectedValue(new Error('The Reviewed Players Or Open Seats Changed. Review The Break Again.'));
    render(h(BreakFeederDialog, { group, feederGameId: 'g3', onDismiss: vi.fn(), onPreview, onSubmit }));
    await waitFor(() => expect(button('Break Table').disabled).toBe(false));
    await act(async () => { fireEvent.click(button('Break Table')); });
    expect(screen.getByRole('alert').textContent).toBe('The Reviewed Players Or Open Seats Changed. Review The Break Again.');
    expect(screen.queryByRole('button', { name: 'Break Table' })).toBeNull();
    await act(async () => { fireEvent.click(button('Review Again')); });
    expect(onPreview).toHaveBeenCalledTimes(2);
    expect(button('Break Table').disabled).toBe(false);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('cannot confirm a break the server would not review', async () => {
    const onPreview = vi.fn().mockRejectedValue(new Error('No Open Seat For Timed Player(s) Dee. Settle Unused Time On The Tablet First.'));
    const onSubmit = vi.fn();
    render(h(BreakFeederDialog, { group, feederGameId: 'g3', onDismiss: vi.fn(), onPreview, onSubmit }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Settle Unused Time On The Tablet First'));
    expect(screen.queryByRole('button', { name: 'Break Table' })).toBeNull();
    expect(button('Review Again')).toBeTruthy();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('a table that is not a feeder is never sent to the server', () => {
    const onPreview = vi.fn();
    render(h(BreakFeederDialog, { group, feederGameId: 'g1', onDismiss: vi.fn(), onPreview, onSubmit: vi.fn() }));
    expect(screen.getByText('This Table Is Not A Feeder')).toBeTruthy();
    expect(onPreview).not.toHaveBeenCalled();
    expect(button('Break Table').disabled).toBe(true);
  });
});

describe('Feeder Order setting', () => {
  it('shows the room order (the default is the original time) and reports a change once', () => {
    const onChange = vi.fn();
    const view = render(h(FeederOrderSetting, { value: undefined, onChange }));
    expect(button(/Original Time/).getAttribute('aria-pressed')).toBe('true');
    expect(button(/Time At This Table/).getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(button(/Original Time/));
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(button(/Time At This Table/));
    expect(onChange).toHaveBeenCalledWith('reseat');
    view.rerender(h(FeederOrderSetting, { value: 'reseat', onChange }));
    expect(button(/Time At This Table/).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(button(/Original Time/));
    expect(onChange).toHaveBeenLastCalledWith('original');
  });
});
