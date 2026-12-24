// @vitest-environment jsdom
/**
 * Screens that turned a failed request into an empty list or a success
 * (2026-12-23): the season console's roster requests, the bust to cash dialog,
 * and the phone clock's alert button.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement as h } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';

vi.mock('../../src/lib/commander/commanderFetch', () => ({ commanderFetch: vi.fn() }));

const { default: LeagueSeasonConsole } = await import('../../src/components/commander/leagues/LeagueSeasonConsole.jsx');
const { TdPlayersBustCashBridgeDialog } = await import('../../src/components/commander/td/Wave4TdOperationsPanels.jsx');
const { registerBreakAlert } = await import('../../src/lib/commander/breakAlertClient.js');

const answer = (body, status = 200) => new Response(JSON.stringify(body), { status });
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('season console, Players tab', () => {
  const open = (roster) => {
    commanderFetch.mockImplementation(async (url) => {
      if (url.includes('view=roster_requests')) return roster();
      if (url.includes('/standings')) return answer({ success: true, data: { standings: [], summary: {}, config: {} } });
      return answer({ success: true, data: {} });
    });
    render(h(LeagueSeasonConsole, { league: { id: 'l1', name: 'Winter', scoring_system: {} }, staff: { role: 'owner', venue_id: 12 }, onClose: () => {} }));
  };

  it('shows that roster requests failed to load, not that there are none', async () => {
    open(() => answer({ success: false, error: { message: 'League Season Request Failed' } }, 500));
    fireEvent.click(await screen.findByText('Players'));
    expect(await screen.findByText(/Roster Requests: League Season Request Failed/)).toBeTruthy();
    expect(screen.queryByText('No Team Captain Roster Requests Yet.')).toBeNull();
  });

  it('still says there are none when there are none', async () => {
    open(() => answer({ success: true, data: { requests: [] } }));
    fireEvent.click(await screen.findByText('Players'));
    expect(await screen.findByText('No Team Captain Roster Requests Yet.')).toBeTruthy();
  });
});

describe('bust to cash dialog', () => {
  const open = (response) => {
    commanderFetch.mockImplementation(async (url, options = {}) => {
      // The games collection answers POST only, as production does.
      if (/\/api\/commander\/games\?/.test(url) && (options.method || 'GET') === 'GET') return answer({ success: false }, 405);
      return response();
    });
    render(h(TdPlayersBustCashBridgeDialog, { open: true, venueId: 12, tournament: { id: 't-1' }, bustedPlayer: { id: 'e1', player_name: 'Sam' } }));
  };

  it('offers the live games with their open seats and waits', async () => {
    open(() => answer({ success: true, data: { games: [
      { id: 'g1', game_type: 'nlh', stakes: '1/3', status: 'running', max_players: 9, current_players: 7, waitlist_count: 0 },
      { id: 'g2', game_type: 'plo', stakes: '5/5', status: 'running', max_players: 8, current_players: 8, waitlist_count: 3 },
    ] } }));
    expect(await screen.findByText('2 Open Seats Now')).toBeTruthy();
    expect(screen.getByText('3 Waiting (~36m)')).toBeTruthy();
  });

  it('says the games could not be loaded', async () => {
    open(() => answer({ success: false }, 500));
    expect(await screen.findByText('Could Not Load Live Cash Games')).toBeTruthy();
  });
});

describe('phone clock alert button', () => {
  const subscription = { endpoint: 'https://fcm.googleapis.com/x', keys: { p256dh: 'p', auth: 'a' } };
  const register = (fetchImpl) => registerBreakAlert({ tournamentId: 't-1', subscription, locale: 'en', fetchImpl });

  it('is registered only when the server says so', async () => {
    expect(await register(async () => answer({ success: true }))).toBe(true);
    expect(await register(async () => answer({ success: false }, 500))).toBe(false);
    expect(await register(async () => { throw new Error('offline'); })).toBe(false);
  });

  it('the page uses that answer', () => {
    // A page file with JSX in .js cannot be rendered here, so its wiring is read.
    const page = readFileSync(join(__dirname, '../../pages/commander/tournaments/[id]/phone.js'), 'utf8');
    expect(page).toMatch(/registered = await registerBreakAlert\([\s\S]{0,120}setRegisterFailed\(!registered\)/);
    expect(page).toContain('registerFailed ?');
    expect(page).not.toMatch(/fetch\([^)]*break-alert/);
  });
});
