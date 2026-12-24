// @vitest-environment jsdom
import React, { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import TableTabletModals from '../../src/components/commander/tablets/TableTabletModals';
import { CallClock } from '../../src/components/commander/tablets/DealerTools';

afterEach(cleanup);

const player = { player_name: 'Sam Rivers', seat_number: 1, entry_id: 'entry-1', verified: true, status: 'active' };
const click = name => fireEvent.click(screen.getByRole('button', { name, exact: true }));

function PlayerMenu({ save }) {
  const [menu, setMenu] = useState(null);
  const [chips, setChips] = useState(null);
  const props = {
    tables: [{ table_number: 4, mode: 'tournament', tournament_id: 'game-1' }],
    showPlayerMenu: menu, setShowPlayerMenu: setMenu,
    chipCountInput: chips, setChipCountInput: setChips,
    haptic: () => {}, updateTournamentChipCount: save,
  };
  return React.createElement(React.Fragment, null,
    React.createElement('button', { onClick: () => setMenu({ number: 1, tableNumber: 4, taken: player }) }, 'Open Menu'),
    React.createElement(TableTabletModals, props));
}

describe('Table popup dismissal', () => {
  it.each(['Cancel', 'Escape', 'Backdrop', 'Close Player Action Menu'])('drops unsaved chip drafts on %s', method => {
    const save = vi.fn();
    render(React.createElement(PlayerMenu, { save }));
    click('Open Menu');
    click('Update Chip Count');
    click('7');
    const dialog = screen.getByRole('dialog', { name: 'Player Actions' });
    expect(within(dialog).getByRole('button', { name: /Save - 7 Chips/ })).toBeTruthy();
    const cancel = within(dialog).getByRole('button', { name: 'Cancel', exact: true });
    expect(cancel.closest('.tt-player-menu__body')).toBeNull();
    if (method === 'Escape') fireEvent.keyDown(cancel, { key: 'Escape' });
    else if (method === 'Backdrop') fireEvent.click(dialog.closest('.tt-player-menu-layer'));
    else click(method);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(save).not.toHaveBeenCalled();
    click('Open Menu');
    expect(screen.queryByRole('button', { name: /Save -/ })).toBeNull();
  });

  it('resets the setup when cancelled and keeps an active clock running through Escape', () => {
    render(React.createElement(CallClock, { tableNumber: 4, players: [player] }));
    click('Call Clock');
    fireEvent.change(screen.getByLabelText('Player'), { target: { value: '1/entry-1' } });
    fireEvent.change(screen.getByLabelText('Duration'), { target: { value: '120' } });
    click('Cancel');
    expect(screen.queryByRole('dialog')).toBeNull();
    click('Call Clock');
    expect(screen.getByLabelText('Player').value).toBe('');
    expect(screen.getByLabelText('Duration').value).toBe('60');
    click('Start Clock');
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.getByRole('timer')).toBeTruthy();
    click('End Clock');
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
