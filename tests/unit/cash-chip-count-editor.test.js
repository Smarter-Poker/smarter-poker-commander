// @vitest-environment jsdom
import React, { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import CashChipCountEditor from '../../src/components/commander/tablets/CashChipCountEditor';
import TableTabletModals from '../../src/components/commander/tablets/TableTabletModals';

afterEach(cleanup);

const player = { session_id: 'session-1', member_id: 'member-1', current_chips: 15000 };
const saved = (current_chips, extra = {}) => ({ success: true, data: { ...player, current_chips, ...extra } });

function startEditor(value = '25000') {
    fireEvent.click(screen.getByRole('button', { name: /^(Add|Update) Chip Count$/ }));
    const input = screen.getByRole('spinbutton', { name: 'Chip Count' });
    fireEvent.change(input, { target: { value } });
    return { input, form: screen.getByRole('form', { name: 'Cash Chip Count' }) };
}

describe('Cash chip count editor', () => {
    it('saves a valid zero and displays the confirmed persisted result', async () => {
        const onSave = vi.fn().mockResolvedValue(saved(0));
        const onSaved = vi.fn();
        render(React.createElement(CashChipCountEditor, { player, onSave, onSaved }));
        expect(screen.getByText('15,000 Chips')).toBeTruthy();
        const { form } = startEditor('0');
        fireEvent.submit(form);
        await screen.findByRole('status');
        expect(onSave).toHaveBeenCalledTimes(1);
        expect(onSave).toHaveBeenCalledWith(0);
        expect(onSaved).toHaveBeenCalledTimes(1);
        expect(onSaved).toHaveBeenCalledWith(saved(0).data);
        expect(screen.getByText('0 Chips')).toBeTruthy();
        expect(screen.queryByRole('spinbutton')).toBeNull();
        expect(screen.getByRole('button', { name: 'Update Chip Count' })).toBeTruthy();
    });

    it('adds the first chip count for a member without a clock session', async () => {
        const onSave = vi.fn().mockResolvedValue({ member_id: 'member-1', current_chips: 700 });
        render(React.createElement(CashChipCountEditor, { player: { member_id: 'member-1', current_chips: null }, onSave }));
        expect(screen.getByRole('button', { name: 'Add Chip Count' })).toBeTruthy();
        const { form } = startEditor('700');
        fireEvent.submit(form);
        await screen.findByText('Chip Count Saved');
        expect(onSave).toHaveBeenCalledTimes(1);
        expect(onSave).toHaveBeenCalledWith(700);
        expect(screen.getByText('700 Chips')).toBeTruthy();
    });

    it.each(['', '-1', '2.5', '1e3', '2000000001', '9007199254740992', 'not-a-number'])('rejects the invalid count %j without invoking persistence', (value) => {
        const onSave = vi.fn();
        render(React.createElement(CashChipCountEditor, { player, onSave }));
        const { input, form } = startEditor(value);
        fireEvent.submit(form);
        expect(screen.getByRole('alert').textContent).toContain('Enter A Whole Chip Count');
        expect(input.getAttribute('aria-invalid')).toBe('true');
        expect(input.getAttribute('aria-describedby')).toBe(screen.getByRole('alert').id);
        expect(onSave).not.toHaveBeenCalled();
        expect(screen.getByText('15,000 Chips')).toBeTruthy();
    });

    it('keeps the draft and real callback error visible, then permits a successful retry', async () => {
        const onSave = vi.fn()
            .mockRejectedValueOnce(new Error('The Seat Is No Longer Occupied'))
            .mockResolvedValueOnce(saved(25000));
        render(React.createElement(CashChipCountEditor, { player, onSave }));
        const { input, form } = startEditor();
        fireEvent.submit(form);
        await screen.findByText('The Seat Is No Longer Occupied');
        expect(input.value).toBe('25000');
        expect(screen.getByRole('button', { name: 'Save Chip Count' }).disabled).toBe(false);
        expect(screen.queryByRole('status')).toBeNull();
        fireEvent.submit(form);
        await screen.findByText('Chip Count Saved');
        expect(screen.getByText('25,000 Chips')).toBeTruthy();
        expect(onSave).toHaveBeenCalledTimes(2);
    });

    it.each([
        [{ success: false, error: { message: 'This Session Has Ended' } }, 'This Session Has Ended'],
        [{ success: true, data: {} }, 'The Saved Chip Count Could Not Be Confirmed'],
        [saved(25000, { session_id: 'different-session' }), 'The Player Session Changed. Reopen The Player Menu.'],
    ])('never reports an unconfirmed or mismatched response as saved', async (response, message) => {
        const onSaved = vi.fn();
        render(React.createElement(CashChipCountEditor, { player, onSave: vi.fn().mockResolvedValue(response), onSaved }));
        const { form } = startEditor();
        fireEvent.submit(form);
        expect((await screen.findByRole('alert')).textContent).toBe(message);
        expect(screen.queryByRole('status')).toBeNull();
        expect(onSaved).not.toHaveBeenCalled();
        expect(screen.getByText('15,000 Chips')).toBeTruthy();
    });

    it('blocks two synchronous submits and keeps the editor busy until the real save resolves', async () => {
        let finish;
        const onSave = vi.fn(() => new Promise((resolve) => { finish = resolve; }));
        render(React.createElement(CashChipCountEditor, { player, onSave }));
        const { input, form } = startEditor('600');
        act(() => {
            fireEvent.submit(form);
            fireEvent.submit(form);
        });
        expect(onSave).toHaveBeenCalledTimes(1);
        expect(onSave).toHaveBeenCalledWith(600);
        expect(input.disabled).toBe(true);
        expect(screen.getByRole('button', { name: 'Saving...' }).disabled).toBe(true);
        expect(screen.getByRole('button', { name: 'Cancel Edit' }).disabled).toBe(true);
        await act(async () => { finish(saved(600)); });
        expect(screen.getByText('600 Chips')).toBeTruthy();
        expect(screen.getByText('Chip Count Saved')).toBeTruthy();
    });

    it('preserves a draft through same-player refreshes and ignores a previous player late save', async () => {
        let finish;
        const onSave = vi.fn(() => new Promise((resolve) => { finish = resolve; }));
        const onSaved = vi.fn();
        const { rerender } = render(React.createElement(CashChipCountEditor, { player, onSave, onSaved }));
        const { input, form } = startEditor('16000');
        rerender(React.createElement(CashChipCountEditor, { player: { ...player }, onSave, onSaved }));
        expect(input.value).toBe('16000');
        fireEvent.submit(form);
        rerender(React.createElement(CashChipCountEditor, {
            player: { session_id: 'session-2', member_id: 'member-2', current_chips: 900 }, onSave, onSaved,
        }));
        expect(screen.queryByRole('spinbutton')).toBeNull();
        expect(screen.getByText('900 Chips')).toBeTruthy();
        await act(async () => { finish(saved(16000)); });
        expect(screen.getByText('900 Chips')).toBeTruthy();
        expect(screen.queryByRole('status')).toBeNull();
        expect(onSaved).not.toHaveBeenCalled();
    });

    it('resets the draft when an untimed occupancy changes for the same member', () => {
        const onSave = vi.fn();
        const untimedPlayer = { member_id: 'member-1', occupancy_id: 'occupancy-1', current_chips: null };
        const { rerender } = render(React.createElement(CashChipCountEditor, { player: untimedPlayer, onSave }));
        startEditor('500');
        rerender(React.createElement(CashChipCountEditor, {
            player: { ...untimedPlayer, occupancy_id: 'occupancy-2' }, onSave,
        }));
        expect(screen.queryByRole('spinbutton')).toBeNull();
        expect(screen.getByRole('button', { name: 'Add Chip Count' })).toBeTruthy();
        expect(onSave).not.toHaveBeenCalled();
    });

    it('accepts the exact backend maximum without losing integer precision', async () => {
        const onSave = vi.fn().mockResolvedValue(saved(2000000000));
        render(React.createElement(CashChipCountEditor, { player, onSave }));
        const { form } = startEditor('2000000000');
        fireEvent.submit(form);
        await screen.findByText('Chip Count Saved');
        expect(onSave).toHaveBeenCalledWith(2000000000);
        expect(screen.getByText('2,000,000,000 Chips')).toBeTruthy();
    });
});

function modalProps(overrides = {}) {
    return {
        haptic: vi.fn(),
        tables: [{ table_number: 4, mode: 'cash' }],
        showPlayerMenu: { number: 3, tableNumber: 4, taken: { ...player, player_name: 'River Player', session_status: 'active' } },
        setShowPlayerMenu: vi.fn(),
        setMovingPlayer: vi.fn(),
        setCrossTableMoveFor: vi.fn(),
        removePlayer: vi.fn(),
        callSessionAction: vi.fn().mockResolvedValue({ success: true, data: { player_name: 'River Player' } }),
        fetchAll: vi.fn(),
        setToast: vi.fn(),
        playerActionLoading: false,
        chipCountInput: null,
        setChipCountInput: vi.fn(),
        lastBustedEntry: null,
        setAddTimeMinutes: vi.fn(),
        setAddTimeModal: vi.fn(),
        ...overrides,
    };
}

describe('Fleet cash player menu parity', () => {
    it.each([undefined, false, 'true'])('requires an explicit time-clock flag and preserves untimed operations (%j)', (clockFlag) => {
        const props = modalProps();
        props.showPlayerMenu.taken.has_time_clock = clockFlag;
        props.showPlayerMenu.taken.membership_required = false;
        render(React.createElement(TableTabletModals, props));
        expect(screen.queryByRole('button', { name: 'Add Time' })).toBeNull();
        expect(screen.queryByRole('button', { name: /Timer|30-Min/ })).toBeNull();
        for (const name of ['Mark Away', 'Meal Break', 'Move Seat (This Table)', 'Move To Another Table', 'Missed Blinds', 'Remove Player']) {
            expect(screen.getByRole('button', { name })).toBeTruthy();
        }
        expect(screen.getByText('15,000 Chips')).toBeTruthy();
        expect(screen.queryByRole('button', { name: 'Brush' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Dealer Break' })).toBeNull();
    });

    it('preserves Add Time and pause/resume wording only on clocked seats', () => {
        const props = modalProps();
        props.showPlayerMenu.taken.has_time_clock = true;
        props.showPlayerMenu.taken.membership_required = true;
        const { rerender } = render(React.createElement(TableTabletModals, props));
        expect(screen.getByRole('button', { name: 'Pause Timer' })).toBeTruthy();
        expect(screen.getByRole('button', { name: '30-Min Meal Break' })).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: 'Add Time' }));
        expect(props.setAddTimeModal).toHaveBeenCalledWith({ tableNumber: 4, seatNumber: 3, playerName: 'River Player' });
        rerender(React.createElement(TableTabletModals, {
            ...props, showPlayerMenu: { ...props.showPlayerMenu, taken: { ...props.showPlayerMenu.taken, session_status: 'paused' } },
        }));
        expect(screen.getByRole('button', { name: 'Resume Timer' })).toBeTruthy();
    });

    it('routes Mark Away and Back In Play through the existing session actions', async () => {
        const props = modalProps();
        const { rerender } = render(React.createElement(TableTabletModals, props));
        fireEvent.click(screen.getByRole('button', { name: 'Mark Away' }));
        await waitFor(() => expect(props.setToast).toHaveBeenCalledWith({ type: 'success', text: 'River Player Marked Away' }));
        expect(props.callSessionAction).toHaveBeenCalledWith(4, 3, 'pause');
        rerender(React.createElement(TableTabletModals, {
            ...props, showPlayerMenu: { ...props.showPlayerMenu, taken: { ...props.showPlayerMenu.taken, session_status: 'paused' } },
        }));
        fireEvent.click(screen.getByRole('button', { name: 'Back In Play' }));
        await waitFor(() => expect(props.setToast).toHaveBeenCalledWith({ type: 'success', text: 'River Player Back In Play' }));
        expect(props.callSessionAction).toHaveBeenCalledWith(4, 3, 'resume');
    });

    it('passes the selected cash player and integer count to the owner and updates the menu from its saved result', async () => {
        const props = modalProps({ onUpdateCashChipCount: vi.fn().mockResolvedValue(saved(0)) });
        function MenuHarness() {
            const [menu, setMenu] = useState(props.showPlayerMenu);
            return React.createElement(TableTabletModals, { ...props, showPlayerMenu: menu, setShowPlayerMenu: setMenu });
        }
        render(React.createElement(MenuHarness));
        const { form } = startEditor('0');
        fireEvent.submit(form);
        await screen.findByText('Chip Count Saved');
        expect(props.onUpdateCashChipCount).toHaveBeenCalledTimes(1);
        expect(props.onUpdateCashChipCount).toHaveBeenCalledWith(props.showPlayerMenu, 0);
        expect(screen.queryAllByText('15,000 Chips')).toHaveLength(0);
        expect(screen.getAllByText('0 Chips')).toHaveLength(2);
    });

    it('leaves the tournament editor and existing tournament actions intact', () => {
        const props = modalProps({
            tables: [{ table_number: 4, mode: 'tournament', tournament_id: 'tournament-1' }],
            onUpdateCashChipCount: vi.fn(),
        });
        props.showPlayerMenu.taken.entry_id = 'entry-1';
        render(React.createElement(TableTabletModals, props));
        fireEvent.click(screen.getByRole('button', { name: 'Update Chip Count' }));
        expect(props.setChipCountInput).toHaveBeenCalledWith('');
        expect(screen.queryByRole('form', { name: 'Cash Chip Count' })).toBeNull();
        for (const name of ['Move Player (This Table)', 'Move To Another Table', 'Bust Player', 'Rebuy', 'Add-On']) {
            expect(screen.getByRole('button', { name })).toBeTruthy();
        }
    });
});
