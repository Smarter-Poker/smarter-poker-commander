// @vitest-environment jsdom
import React from 'react';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import useTabletCountdown from '../../src/hooks/useTabletCountdown';
import useTabletPlayerPress from '../../src/hooks/useTabletPlayerPress';
import TabletClockDial, { useTabletClockFeedback } from '../../src/components/commander/tablets/TabletClockDial';
import { tabletTournamentTitle } from '../../src/lib/commander/tabletTournamentTitle';
import { saveCashChipCount } from '../../src/lib/commander/saveCashChipCount';
import { sameCashSitting } from '../../src/lib/commander/tabletPlayerIdentity';
import { cashClockUrgent } from '../../src/lib/commander/cashClockUrgent';
import { tabletFeedback } from '../../src/lib/commander/tabletFeedback';

vi.mock('../../src/lib/commander/tabletFeedback', () => ({ tabletFeedback: vi.fn() }));
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-14T19:00:00Z')); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.clearAllMocks(); });

describe('club cash countdown warning', () => {
  it('uses displayed seconds and only flashes from ten through one', () => {
    const player = { has_time_clock: true, session_status: 'active', time_remaining: 600 };
    for (const seconds of [11, 0, -1, null, undefined, NaN, Infinity]) expect(cashClockUrgent(player, seconds)).toBe(false);
    expect(cashClockUrgent(player, 10)).toBe(true);
    expect(cashClockUrgent(player, 1)).toBe(true);
  });
  it('freezes paused and meal-break seats and requires the explicit clock policy', () => {
    for (const session_status of ['paused', 'meal_break']) {
      expect(cashClockUrgent({ has_time_clock: true, session_status }, 10)).toBe(false);
      expect(cashClockUrgent({ has_time_clock: true, status: session_status }, 10)).toBe(false);
    }
    for (const has_time_clock of [false, undefined, 'true']) expect(cashClockUrgent({ has_time_clock }, 10)).toBe(false);
    expect(cashClockUrgent(null, 10)).toBe(false);
  });
  it('connects both fleet and public countdown markup to their adjusted remaining seconds', () => {
    const fleet = readFileSync('pages/commander/table-tablets.js', 'utf8');
    const tablet = readFileSync('pages/commander/tablet/[tableNumber].js', 'utf8');
    expect(fleet).toContain('timerUrgent = cashClockUrgent(seat.taken, rem)');
    expect(fleet).toContain('const rem = isPausedOrBreak ? Math.max(0, seat.taken.time_remaining) : adjustTime(seat.taken.time_remaining)');
    expect(tablet).toContain('timerUrgent = cashClockUrgent(seat.player, rem, pStatus)');
    expect(tablet).toContain('const rem = adjustTime(seat.player.time_remaining, pStatus)');
    for (const source of [fleet, tablet]) expect(source).toContain('className="ca-seat__meta tt-cash-time" data-urgent={timerUrgent}');
  });
  it('connects all three dealer cash readouts and removes their older expiry flash', () => {
    const dealer = readFileSync('pages/commander/dealer/[tableNumber].js', 'utf8');
    const readouts = dealer.match(/<span[^>]*tt-cash-time[^>]*>/g) || [];
    expect(readouts).toHaveLength(3);
    for (const readout of readouts) {
      expect(readout).toContain('data-urgent={cashClockUrgent(');
      expect(readout).not.toContain('time-warn');
    }
    expect(dealer).toContain('const player = displayPlayers.find(p => p.seat_number === pos.seat)');
    expect(dealer).not.toContain("isExpired ? 'border-[#EF4444]/80 time-warn'");
    expect(dealer).not.toContain("isCritical ? 'border-[#EF4444]/60 time-warn'");
  });
});

describe('dealer-controlled countdown', () => {
  it('uses a real deadline across delayed ticks and stays expired until the next player', () => {
    const { result } = renderHook(() => useTabletCountdown('table4'));
    act(() => result.current.start(30));
    expect(result.current.remaining).toBe(30);
    act(() => { vi.setSystemTime(Date.now() + 25000); vi.advanceTimersByTime(100); });
    expect(result.current.remaining).toBe(5);
    act(() => vi.advanceTimersByTime(5500));
    expect(result.current).toMatchObject({ remaining: 0, phase: 'expired' });
    act(() => vi.advanceTimersByTime(60000));
    expect(result.current).toMatchObject({ remaining: 0, phase: 'expired' });
    act(() => result.current.start(30));
    expect(result.current).toMatchObject({ remaining: 30, phase: 'running' });
  });
  it('pauses accurately, extends a paused clock, resumes, and clears when the table changes', () => {
    const { result, rerender } = renderHook(({ scope }) => useTabletCountdown(scope), { initialProps: { scope: 'a' } });
    act(() => result.current.start(30));
    act(() => vi.advanceTimersByTime(4500));
    act(() => result.current.pause());
    act(() => vi.advanceTimersByTime(30000));
    expect(result.current).toMatchObject({ remaining: 26, phase: 'paused' });
    act(() => result.current.extend(30));
    expect(result.current.remaining).toBe(56);
    act(() => result.current.resume());
    act(() => vi.advanceTimersByTime(5500));
    expect(result.current.remaining).toBe(50);
    rerender({ scope: 'b' });
    expect(result.current.phase).toBe('idle');
    expect(result.current.remaining).toBeNull();
  });
  it('warns once at ten, ticks during the final five, and emits one expiration cue', () => {
    const { rerender } = renderHook(({ seconds }) => useTabletClockFeedback(seconds, true, 'decision-1'), { initialProps: { seconds: 11 } });
    rerender({ seconds: 10 }); rerender({ seconds: 10 });
    expect(tabletFeedback).toHaveBeenCalledTimes(1);
    expect(tabletFeedback).toHaveBeenCalledWith('warning');
    rerender({ seconds: 5 }); rerender({ seconds: 0 }); rerender({ seconds: 0 });
    expect(tabletFeedback.mock.calls.map(([type]) => type)).toEqual(['warning', 'tick', 'expired']);
  });
  it('starts the visible flashing state at ten seconds and keeps expiry readable', () => {
    const { container, rerender } = render(React.createElement(TabletClockDial, { seconds: 11, duration: 30 }));
    expect(container.querySelector('[data-urgent="true"]')).toBeNull();
    rerender(React.createElement(TabletClockDial, { seconds: 10, duration: 30 }));
    expect(container.querySelector('[data-urgent="true"]')).toBeTruthy();
    expect(screen.getByRole('timer').textContent).toContain('10');
    rerender(React.createElement(TabletClockDial, { seconds: 0, duration: 30 }));
    expect(screen.getByRole('status').textContent).toContain("Time's Up");
    expect(container.querySelector('[data-urgent="true"]')).toBeNull();
  });
});

function PlayerCard({ scope = 'a', onOpen }) {
  const bind = useTabletPlayerPress(scope);
  return React.createElement('div', { 'data-testid': 'card', ...bind('seat1', onOpen) },
    React.createElement('span', null, 'Player Name'), React.createElement('button', { onClick: onOpen, className: 'tt-player-avatar' }, 'Portrait'));
}
describe('hold anywhere on a player card', () => {
  function startTouch(target, identifier = 1) {
    fireEvent.pointerDown(target);
    fireEvent.touchStart(target, { changedTouches: [{ identifier }] });
  }
  it('cancels only the held contact before its click can land on the new menu or backdrop', () => {
    const open = vi.fn();
    render(React.createElement(PlayerCard, { onOpen: open }));
    const avatar = screen.getByRole('button');
    startTouch(avatar);
    act(() => vi.advanceTimersByTime(500));
    expect(open).toHaveBeenCalledTimes(1);
    expect(fireEvent.touchEnd(avatar, { changedTouches: [{ identifier: 2 }] })).toBe(true);
    // Chromium sends pointerup before touchend, then hit-tests for a compatibility click.
    fireEvent.pointerUp(avatar);
    expect(fireEvent.touchEnd(avatar, { changedTouches: [{ identifier: 1 }] })).toBe(false);
    fireEvent.click(avatar, { detail: 0 }); // A later keyboard activation must still work.
    expect(open).toHaveBeenCalledTimes(2);

    startTouch(avatar);
    fireEvent.pointerUp(avatar);
    expect(fireEvent.touchEnd(avatar, { changedTouches: [{ identifier: 1 }] })).toBe(true);
    fireEvent.click(avatar);
    expect(open).toHaveBeenCalledTimes(3);
  });
  it('disarms touch release protection on contact cancellation, table change and unmount', () => {
    const { rerender, unmount } = render(React.createElement(PlayerCard, { onOpen: vi.fn() }));
    const label = screen.getByText('Player Name');
    const contact = { changedTouches: [{ identifier: 1 }] };
    for (const reset of [
      () => fireEvent.touchCancel(label, contact),
      () => rerender(React.createElement(PlayerCard, { scope: 'b', onOpen: vi.fn() })),
      unmount,
    ]) {
      startTouch(label);
      act(() => vi.advanceTimersByTime(500));
      reset();
      expect(fireEvent.touchEnd(label, contact)).toBe(true);
    }
  });
  it('opens once from the name and consumes the follow-up click', () => {
    const open = vi.fn();
    render(React.createElement(PlayerCard, { onOpen: open }));
    fireEvent.pointerDown(screen.getByText('Player Name'), { button: 0, clientX: 30, clientY: 30 });
    act(() => vi.advanceTimersByTime(500));
    fireEvent.pointerUp(screen.getByTestId('card'));
    fireEvent.click(screen.getByRole('button'));
    expect(open).toHaveBeenCalledTimes(1);
  });
  it('cancels a short tap, pointer cancel, table change, and unmount', () => {
    const open = vi.fn();
    const { rerender, unmount } = render(React.createElement(PlayerCard, { onOpen: open }));
    const card = screen.getByTestId('card');
    fireEvent.pointerDown(card); fireEvent.pointerUp(card);
    act(() => vi.advanceTimersByTime(500));
    fireEvent.pointerDown(card); fireEvent.pointerCancel(card);
    act(() => vi.advanceTimersByTime(500));
    fireEvent.pointerDown(card); rerender(React.createElement(PlayerCard, { scope: 'b', onOpen: open }));
    act(() => vi.advanceTimersByTime(500));
    fireEvent.pointerDown(card); unmount();
    act(() => vi.advanceTimersByTime(500));
    expect(open).not.toHaveBeenCalled();
  });
  it('keeps a hold that begins on the new table before the old table teardown has flushed', () => {
    const open = vi.fn();
    // A layout effect runs inside the commit, ahead of passive effect cleanup:
    // the earliest moment a press can land on the newly committed table.
    function PressDuringCommit({ scope }) {
      React.useLayoutEffect(() => {
        if (scope === 'b') fireEvent.pointerDown(screen.getByTestId('card'), { button: 0, clientX: 30, clientY: 30 });
      }, [scope]);
      return React.createElement(PlayerCard, { scope, onOpen: open });
    }
    const { rerender } = render(React.createElement(PressDuringCommit, { scope: 'a' }));
    fireEvent.pointerDown(screen.getByTestId('card'), { button: 0, clientX: 30, clientY: 30 });
    rerender(React.createElement(PressDuringCommit, { scope: 'b' }));
    act(() => vi.advanceTimersByTime(499));
    expect(open).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(open).toHaveBeenCalledTimes(1); // Only the new table's hold; the old one was cancelled.
  });
  it('cancels when an ancestor scrolls without another pointer movement', () => {
    const open = vi.fn();
    render(React.createElement('div', { 'data-testid': 'scroll-container' }, React.createElement(PlayerCard, { onOpen: open })));
    fireEvent.pointerDown(screen.getByTestId('card'));
    act(() => vi.advanceTimersByTime(250));
    fireEvent.scroll(screen.getByTestId('scroll-container'));
    act(() => vi.advanceTimersByTime(500));
    expect(open).not.toHaveBeenCalled();
  });
  it('cancels pointer movement outside the tolerance and permits a fresh stationary hold', () => {
    const open = vi.fn();
    render(React.createElement(PlayerCard, { onOpen: open }));
    const card = screen.getByTestId('card');
    fireEvent(card, new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 30, clientY: 30 }));
    fireEvent(card, new MouseEvent('pointermove', { bubbles: true, clientX: 45, clientY: 30 }));
    act(() => vi.advanceTimersByTime(500));
    expect(open).not.toHaveBeenCalled();
    fireEvent(card, new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 30, clientY: 30 }));
    act(() => vi.advanceTimersByTime(500));
    expect(open).toHaveBeenCalledTimes(1);
  });
});

describe('live tournament title and guarded cash count save', () => {
  it('never adopts a replacement player in the same seat or follows a moved sitting', () => {
    const selected = { seat_number: 3, session_id: 'a' };
    expect(sameCashSitting({ seat_number: 3, session_id: 'b' }, selected)).toBe(false);
    expect(sameCashSitting({ seat_number: 4, session_id: 'a' }, selected)).toBe(false);
    expect(sameCashSitting({ seat_number: 3, session_id: 'a', current_chips: 500 }, selected)).toBe(true);
    const untimed = { seat_number: 3, is_untimed_seat: true, occupancy_id: 'sitting1' };
    expect(sameCashSitting({ ...untimed, occupancy_id: 'sitting2' }, untimed)).toBe(false);
    expect(sameCashSitting({ seat_number: 3 }, { seat_number: 3 })).toBe(false);
  });
  it('uses real entry cost without adding the included bounty twice', () => {
    expect(tabletTournamentTitle({ name: 'Nightly Bounty', buyin_amount: 360, buyin_fee: 40, bounty_amount: 100 })).toBe('$400 Nightly Bounty');
    expect(tabletTournamentTitle({ name: 'Free Roll', buyin_amount: 0, buyin_fee: 0 })).toBe('$0 Free Roll');
    expect(tabletTournamentTitle(null, 'Mystery Bounty')).toBe('Mystery Bounty');
  });
  it('submits the occupant and count guards and requires the persisted echo', async () => {
    const fetchFn = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true, data: { chip_count: 0, occupancy_id: 'occupancy1' } }) });
    const player = { is_untimed_seat: true, occupancy_id: 'occupancy1', seat_number: 4, current_chips: 500 };
    const data = await saveCashChipCount(fetchFn, { venueId: 9, tableNumber: 4, player, chipCount: 0 });
    expect(data.current_chips).toBe(0);
    expect(JSON.parse(fetchFn.mock.calls[0][1].body)).toMatchObject({ expected_occupancy_id: 'occupancy1', expected_session_id: null, expected_chip_count: 500, chip_count: 0 });
    fetchFn.mockResolvedValue({ ok: true, json: async () => ({ success: true, data: { chip_count: 0, occupancy_id: 'replacement' } }) });
    await expect(saveCashChipCount(fetchFn, { venueId: 9, tableNumber: 4, player, chipCount: 0 })).rejects.toThrow('Could Not Be Confirmed');
  });
});
