// @vitest-environment jsdom
/**
 * The two screens the server lane touched, rendered for real: the desk history
 * drawer prints the signed game changes, and the desk settings dialog saves
 * who may merge through its own Save (no desk wiring).
 */
import { createElement as h } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock('../../src/lib/commander/commanderFetch', () => ({ commanderFetch: fetchMock }));

const { default: WaitlistHistoryDrawer, timeAgo } = await import('../../src/components/commander/waitlist/WaitlistHistoryDrawer');
const { WaitlistDeskSettingsModal } = await import('../../src/components/commander/waitlist/WaitlistSecondaryModals');

const answer = body => ({ ok: true, json: async () => body });
afterEach(() => { cleanup(); fetchMock.mockReset(); });

describe('Waitlist History drawer', () => {
  it('shows merges, undo, main game and seat moves with their signer above the removed names', async () => {
    fetchMock.mockImplementation(async (url) => (String(url).includes('audit-trail')
      ? answer({ success: true, data: { game_events: [
        { id: 'e1', action: 'waitlist_games_merged', title: 'Lists Merged: PL 2/5/10 Into PLO2510 2/5', details: ['3 Players Moved', 'Main Table T4'], signed_by: 'evening lead', created_at: new Date(Date.now() - 120000).toISOString() },
        { id: 'e2', action: 'waitlist_manual_seat_move', title: 'Player Moved: T7 Seat 1 To T4 Seat 3', details: ['Dana Rivers'], signed_by: 'Floor Staff', created_at: new Date().toISOString() },
      ] } })
      : answer({ success: true, data: [{ id: 'w1', player_name: 'pat lee', game_type: 'nlh', stakes: '1/2', status: 'removed', created_at: new Date().toISOString() }] })));
    render(h(WaitlistHistoryDrawer, { isOpen: true, venueId: 12, onClose: () => {} }));
    await waitFor(() => expect(screen.getAllByTestId('waitlist-history-game-change')).toHaveLength(2));
    expect(fetchMock).toHaveBeenCalledWith('/api/commander/waitlist/audit-trail?venue_id=12');
    expect(screen.getByText('Lists Merged: PL 2/5/10 Into PLO2510 2/5')).toBeTruthy();
    expect(screen.getByText('3 Players Moved · Main Table T4')).toBeTruthy();
    expect(screen.getByText(/Signed By Evening Lead · 2m Ago/)).toBeTruthy();
    expect(screen.getByText('Player Moved: T7 Seat 1 To T4 Seat 3')).toBeTruthy();
    expect(screen.getByText('Dana Rivers')).toBeTruthy();
    expect(screen.getByText('Pat Lee')).toBeTruthy();
    expect(screen.getByText('Restore')).toBeTruthy();
  });

  it('keeps the removed names usable when the game changes cannot be read', async () => {
    fetchMock.mockImplementation(async (url) => (String(url).includes('audit-trail')
      ? { ok: false, json: async () => ({ success: false }) }
      : answer({ success: true, data: [{ id: 'w1', player_name: 'pat lee', game_type: 'nlh', stakes: '1/2', status: 'removed', created_at: new Date().toISOString() }] })));
    render(h(WaitlistHistoryDrawer, { isOpen: true, venueId: 12, onClose: () => {} }));
    await waitFor(() => expect(screen.getByText('Game Changes Could Not Be Loaded')).toBeTruthy());
    expect(screen.getByText('Pat Lee')).toBeTruthy();
  });

  it('says so when there were no game changes', async () => {
    fetchMock.mockImplementation(async (url) => answer(String(url).includes('audit-trail') ? { success: true, data: { game_events: [] } } : { success: true, data: [] }));
    render(h(WaitlistHistoryDrawer, { isOpen: true, venueId: 12, onClose: () => {} }));
    await waitFor(() => expect(screen.getByText('No Game Changes In The Last 7 Days')).toBeTruthy());
  });

  it('prints how long ago in minutes, hours and days', () => {
    const now = Date.parse('2026-12-23T04:00:00Z');
    expect(timeAgo('2026-12-23T03:58:00Z', now)).toBe('2m Ago');
    expect(timeAgo('2026-12-23T01:30:00Z', now)).toBe('2h 30m Ago');
    expect(timeAgo('2026-12-20T04:00:00Z', now)).toBe('3d Ago');
    expect(timeAgo(null, now)).toBe('');
  });
});

describe('Desk settings: who may merge games', () => {
  const custom = { headerColor: '#1054AE', accentColor: '#1054AE', bgColor: '#040D18', cardBgColor: '#0A1829', textColor: '#F2F7FF', borderColor: '#445E77', logoUrl: '', tickerMessage: '', gameTypes: ['NLH 1/2'], playerFontSize: 28 };
  const open = (extra = {}) => {
    const onSave = vi.fn(); const onUpdate = vi.fn();
    render(h(WaitlistDeskSettingsModal, { busy: false, custom: { ...custom, ...extra }, defaultCustom: custom, onSave,
      onClose: () => {}, onUpdate, onUploadLogo: async () => ({}), renderColorPicker: () => null }));
    fireEvent.click(screen.getByText('Merge Games'));
    return { onSave, onUpdate };
  };
  const pressed = role => screen.getByTestId(`merge-role-${role}`).getAttribute('aria-pressed');

  it('starts from the supervisor roles and saves the chosen roles with the rest of the dialog', () => {
    const { onSave } = open();
    expect(pressed('floor')).toBe('true');
    expect(pressed('dualrate')).toBe('true');
    expect(pressed('brush')).toBe('false');
    expect(screen.getByText('Owner And Manager')).toBeTruthy();
    fireEvent.click(screen.getByTestId('merge-role-brush'));
    fireEvent.click(screen.getByTestId('merge-role-floor'));
    expect(pressed('brush')).toBe('true');
    expect(pressed('floor')).toBe('false');
    fireEvent.click(screen.getByText('Save Settings'));
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][0]).toMatchObject({ gameTypes: ['NLH 1/2'], headerColor: '#1054AE' });
    expect([...onSave.mock.calls[0][0].mergeRoles].sort()).toEqual(['brush', 'dualrate']);
  });

  it('shows what the room already chose, and saves nothing about roles when they are left alone', () => {
    const { onSave } = open({ mergeRoles: [] });
    expect(pressed('floor')).toBe('false');
    fireEvent.click(screen.getByText('Save Settings'));
    expect(onSave.mock.calls[0][0].mergeRoles).toEqual([]);
    cleanup();
    const second = open();
    fireEvent.click(screen.getByText('Save Settings'));
    expect(second.onSave.mock.calls[0][0].mergeRoles).toBeUndefined();
  });
});
