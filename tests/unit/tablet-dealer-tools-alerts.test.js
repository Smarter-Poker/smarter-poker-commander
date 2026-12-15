// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { CashAlerts, CallClock } from '../../src/components/commander/tablets/DealerTools';

afterEach(cleanup);

describe('Table tablet cash alerts respect venue requirements', () => {
  it('ignores legacy membership and time values for excluded or unspecified venues', () => {
    const adjustTime = vi.fn(() => 0);
    const players = [
      { seat_number: 1, player_name: 'Casino Player', membership_required: false, membership_expired: true, membership_status: 'expired', has_time_clock: false, time_remaining: 10 },
      { seat_number: 2, player_name: 'Home Game Player', membership_required: false, membership_valid: false, membership_check_status: 'unavailable', has_time_clock: false, time_remaining: 0, session_status: 'meal_break' },
      { seat_number: 3, player_name: 'Old Payload', membership_expired: true, membership_status: 'expired', time_remaining: 0 },
    ];
    const { container } = render(React.createElement(CashAlerts, { players, adjustTime }));
    expect(container.textContent).toBe('');
    expect(adjustTime).not.toHaveBeenCalled();
  });

  it('separates expired, missing, and inactive memberships after an authoritative check', () => {
    const checked = { membership_required: true, membership_check_status: 'checked', membership_valid: false, has_time_clock: false };
    render(React.createElement(CashAlerts, { players: [
      { ...checked, seat_number: 1, player_name: 'Expired Player', membership_status: 'expired' },
      { ...checked, seat_number: 2, player_name: 'Missing Player', membership_status: 'missing' },
      { ...checked, seat_number: 3, player_name: 'Inactive Player', membership_status: 'inactive' },
      { ...checked, seat_number: 4, player_name: 'Valid Player', membership_valid: true, membership_expired: true },
    ] }));
    expect(screen.getByText('Membership Expired')).toBeTruthy();
    expect(screen.getByText('Membership Required')).toBeTruthy();
    expect(screen.getByText('Membership Not Active')).toBeTruthy();
    expect(screen.queryByText(/Valid Player/)).toBeNull();
    expect(screen.queryByText('Time Expired')).toBeNull();
  });

  it('shows unavailable checks distinctly and never labels an unknown membership valid or expired', () => {
    render(React.createElement(CashAlerts, { players: [
      { seat_number: 1, membership_required: true, membership_check_status: 'unavailable', membership_valid: null, membership_expired: true },
      { seat_number: 2, membership_required: true, membership_check_status: 'checked', membership_valid: null },
      { seat_number: 3, membership_required: true, membership_valid: true },
    ] }));
    expect(screen.getAllByText('Membership Check Unavailable')).toHaveLength(3);
    expect(screen.queryByText('Membership Expired')).toBeNull();
    expect(screen.queryByText('Membership Required')).toBeNull();
    expect(screen.queryByText('Time Expired')).toBeNull();
  });

  it('adjusts only real running cash clocks, preserves paused time, and refuses unknown values', () => {
    const adjustTime = vi.fn((seconds) => seconds - 600);
    render(React.createElement(CashAlerts, { adjustTime, players: [
      { seat_number: 1, player_name: 'Running', has_time_clock: true, time_remaining: 700, session_status: 'active' },
      { seat_number: 2, player_name: 'Paused', has_time_clock: true, time_remaining: 600, session_status: 'paused' },
      { seat_number: 3, player_name: 'Expired', has_time_clock: true, time_remaining: 0, session_status: 'active' },
      { seat_number: 4, player_name: 'Unknown', has_time_clock: true, time_remaining: null },
      { seat_number: 5, player_name: 'Not Timed', has_time_clock: false, time_remaining: 1, session_status: 'paused' },
    ] }));
    expect(screen.getByText('Low Time 1:40')).toBeTruthy();
    expect(screen.getByText('Paused 10:00')).toBeTruthy();
    expect(screen.getByText('Time Expired')).toBeTruthy();
    expect(screen.queryByText(/Unknown/)).toBeNull();
    expect(screen.queryByText(/Not Timed/)).toBeNull();
    expect(adjustTime.mock.calls).toEqual([[700], [0]]);
  });

  it('keeps the ordinary Call Clock available for non-club players', () => {
    render(React.createElement(CallClock, { tableNumber: 4, players: [{ seat_number: 1, membership_required: false, has_time_clock: false }] }));
    expect(screen.getByRole('button', { name: 'Call Clock' }).disabled).toBe(false);
  });

  it('labels the Call Clock player and duration fields independently of their options', () => {
    render(React.createElement(CallClock, { tableNumber: 4, players: [
      { seat_number: 1, entry_id: 'entry-hugh', player_name: 'Hugh Jennings', verified: true },
      { seat_number: 2, entry_id: 'entry-pending', player_name: 'Pending Player', pending_verification: true },
    ] }));
    fireEvent.click(screen.getByRole('button', { name: 'Call Clock' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Call Clock', exact: true }));
    const player = dialog.getByLabelText('Player', { exact: true });
    const duration = dialog.getByLabelText('Duration', { exact: true });
    expect(dialog.getByRole('combobox', { name: 'Player', exact: true })).toBe(player);
    expect(dialog.getByRole('combobox', { name: 'Duration', exact: true })).toBe(duration);
    expect(Array.from(player.labels, label => label.textContent)).toEqual(['Player']);
    expect(Array.from(duration.labels, label => label.textContent)).toEqual(['Duration']);
    expect(within(player).queryByRole('option', { name: /Pending Player/ })).toBeNull();
    fireEvent.change(player, { target: { value: '1/entry-hugh' } });
    fireEvent.change(duration, { target: { value: '30' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Start Clock' }));
    expect(dialog.getByRole('heading', { name: 'Seat 1 · Hugh Jennings', exact: true })).toBeTruthy();
    expect(dialog.getByRole('timer', { name: 'Call Clock: 30 Seconds', exact: true })).toBeTruthy();
  });
});
