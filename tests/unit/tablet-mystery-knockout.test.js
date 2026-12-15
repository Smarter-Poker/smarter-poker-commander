// @vitest-environment jsdom
import React, { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import TableTabletModals from '../../src/components/commander/tablets/TableTabletModals';
import MysteryKnockoutPicker from '../../src/components/commander/tablets/MysteryKnockoutPicker';

afterEach(cleanup);

const entrant = (seat, name, extra) => ({
  seat_number: seat, entry_id: `entry-${seat}`, player_name: name, status: 'active', tournament_id: 'event', ...extra,
});
const victim = entrant(7, 'Sky');
const winner = entrant(2, 'Courtney', { status: 'seated' });
const expected = {
  entry_id: 'entry-7', table_number: 4, seat_number: 7,
  expected_seat: { table: 4, seat: 7 },
  eliminated_by_entry_id: 'entry-2', eliminated_by_id: 'entry-2', eliminated_by_seat: 2,
};
const button = name => screen.getByRole('button', { name });
const tap = name => fireEvent.click(button(name));

function TableMenu({ action, requestConfirm, tournamentType = 'mystery_bounty' }) {
  const [menu, setMenu] = useState({ tableNumber: 4, number: 7, taken: victim });
  return React.createElement(TableTabletModals, {
    showPlayerMenu: menu, setShowPlayerMenu: setMenu,
    haptic: vi.fn(), setChipCountInput: vi.fn(), requestConfirm,
    bustTournamentPlayer: action,
    tables: [{
      mode: 'tournament', table_number: 4, tournament_id: 'event',
      _tournamentData: { tournament_type: tournamentType, bounty_amount: 0 },
      seats: [victim, winner, entrant(5, 'Taylor')],
    }, { mode: 'tournament', table_number: 8, tournament_id: 'event', seats: [entrant(8, 'Sam')] }],
  });
}

describe('Mystery knockout on the table and dealer tablets', () => {
  it('selects a winner on the actual table even with no fixed bounty and requires a separate confirmation', () => {
    const action = vi.fn();
    render(React.createElement(TableMenu, { action }));
    tap('Bust Player');
    expect(button('Confirm Bust').disabled).toBe(true);
    expect(screen.queryByRole('button', { name: /Sky|Sam|Unknown|Split/ })).toBeNull();
    tap('Seat 5 Taylor');
    tap('Back');
    tap('Bust Player');
    expect(button('Confirm Bust').disabled).toBe(true);
    tap('Seat 2 Courtney');
    expect(action).not.toHaveBeenCalled();
    tap('Confirm Bust');
    expect(action).toHaveBeenCalledTimes(1);
    expect(action).toHaveBeenCalledWith('event', 'entry-7', 'Sky', expected);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('preserves the ordinary elimination confirmation on non-mystery events', async () => {
    const action = vi.fn();
    const requestConfirm = vi.fn();
    render(React.createElement(TableMenu, { action, requestConfirm, tournamentType: 'freezeout' }));
    tap('Bust Player');
    expect(action).not.toHaveBeenCalled();
    await requestConfirm.mock.calls[0][0].onConfirm();
    expect(action).toHaveBeenCalledWith('event', 'entry-7', 'Sky');
  });

  it('matches the winning seat and entry against the live roster and submits only once', () => {
    const onConfirm = vi.fn();
    const picker = players => React.createElement(MysteryKnockoutPicker, {
      player: victim, players, tableNumber: '4', tournamentId: 'event', onConfirm,
    });
    const view = render(picker([
      victim, winner, entrant(1, 'Gone', { status: 'eliminated' }), entrant(3, 'Moving', { incoming_move: true }),
      entrant(4, 'Wrong', { table_number: 5 }), entrant(5, 'Other', { tournament_id: 'other' }),
      entrant(6, 'Away', { absent_marked: true }), entrant(8, 'Bagged', { status: 'bagged' }),
    ]));
    expect(screen.getAllByRole('button')).toHaveLength(3);
    tap('Seat 2 Courtney');
    view.rerender(picker([victim, { ...winner, seat_number: 3 }, entrant(2, 'Replacement', { entry_id: 'entry-9' })]));
    expect(button('Confirm Bust').disabled).toBe(true);
    view.rerender(picker([victim, winner]));
    expect(button('Confirm Bust').disabled).toBe(true);
    tap('Seat 2 Courtney');
    tap('Confirm Bust');
    tap('Confirm Bust');
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onConfirm).toHaveBeenCalledWith(expected);
  });

  it('prevents confirming if the busted player has moved or the dealer cancels', () => {
    const action = vi.fn();
    render(React.createElement(TableMenu, { action }));
    tap('Bust Player');
    tap('Seat 2 Courtney');
    tap('Cancel');
    expect(action).not.toHaveBeenCalled();
    render(React.createElement(MysteryKnockoutPicker, {
      player: victim, players: [winner, { ...victim, seat_number: 8 }], tableNumber: '4', tournamentId: 'event', onConfirm: action,
    }));
    expect(button('Confirm Bust').disabled).toBe(true);
    expect(screen.getByRole('alert').textContent).toMatch(/Seat Changed/);
  });
});
