// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const testState = vi.hoisted(() => ({
    data: null,
    pinValid: true,
    router: { isReady: true, query: { tableNumber: '4', venue: '42' }, push: vi.fn(), replace: vi.fn() },
    setNow: vi.fn(),
    now: 1800000000000,
    inspect: vi.fn(() => false),
    clearRevoked: vi.fn(),
    pairDevice: vi.fn(async () => true),
}));

vi.mock('next/router', () => ({ useRouter: () => testState.router }));
vi.mock('next/head', () => ({ default: () => null }));
vi.mock('next/dynamic', async () => {
    const { default: TabletActionModals } = await import('../../src/components/commander/tablets/TabletActionModals');
    const { default: TabletTournamentPanels } = await import('../../src/components/commander/tablets/TabletTournamentPanels');
    const { default: TabletSyncBridge } = await import('../../src/components/commander/tablets/TabletSyncBridge');
    const { default: TabletFeedbackControls } = await import('../../src/components/commander/tablets/TabletFeedbackControls');
    return { default: (loader) => {
        if (loader.toString().includes('TabletActionModals')) return TabletActionModals;
        if (loader.toString().includes('TabletTournamentPanels')) return TabletTournamentPanels;
        if (loader.toString().includes('loadTabletSyncBridge')) return TabletSyncBridge;
        if (loader.toString().includes('TabletFeedbackControls')) return TabletFeedbackControls;
        return () => null;
    } };
});
vi.mock('../../src/hooks/useAppHeaderOffset', () => ({ default: () => 0 }));
vi.mock('../../src/hooks/useClientNow', () => ({ default: () => [testState.now, testState.setNow] }));
vi.mock('../../src/lib/commander/clientAuth', () => ({ getVenueId: () => '42', getStaffSession: () => null, getToken: () => null }));
vi.mock('../../src/lib/commander/useCommanderSync', () => ({ useCommanderSync: vi.fn(), broadcastChange: vi.fn() }));
vi.mock('../../src/lib/supabase', () => ({ supabase: null }));
vi.mock('../../src/engine/EventBus', () => ({ busEmit: { sessionStart: vi.fn() } }));
vi.mock('../../src/lib/commander/offlineQueue', () => ({ flushOfflineQueue: vi.fn(async () => ({})), clearOfflineQueue: vi.fn() }));
vi.mock('../../src/lib/commander/tabletCredentialClient', () => ({
    getDeviceCredential: () => testState.data?.access === 'device' ? { token: 'table-bound-proof' } : null,
    pairDevice: testState.pairDevice,
    clearDeviceCredential: vi.fn(),
    storeDeviceCredential: vi.fn(),
}));
vi.mock('../../src/lib/commander/tabletDeviceHooks', () => ({
    useTabletBatteryTelemetry: () => ({ batteryPct: null, isCharging: null }),
    useTabletPingAlert: () => ({ pingActive: false, dismissPing: vi.fn() }),
    useTabletRevocationGuard: () => ({ revokedState: { revoked: false }, inspectResponse: testState.inspect, clearRevokedState: testState.clearRevoked }),
    useScreenWakeLock: () => ({ isActive: false }),
    useTabletOnlineStatus: () => ({ isOnline: true, justReconnected: false }),
    appendBatteryQueryParams: (url) => url,
    buildBatteryHeaders: () => ({}),
    createGuardedTabletFetch: () => (...args) => globalThis.fetch(...args),
}));
vi.mock('../../src/components/commander/tablets/TabletWave3Overlays', () => ({
    tabletOfflineQueue: {
        getPendingTabletActions: () => [], getPendingVerifyEntryIds: () => new Set(),
        flushTabletOfflineQueue: async () => ({ succeeded: 0 }), clearTabletOfflineQueue: vi.fn(),
        createTabletIdempotencyKey: () => 'key-1', isTabletNetworkError: () => false,
    },
    tabletTelemetry: { collectTabletTelemetry: async () => null },
}));
vi.mock('../../src/lib/commander/tabletFeedback', () => ({
    tabletControlFeedback: vi.fn(), tabletFeedback: vi.fn(),
    tabletHapticsEnabled: () => true, setTabletHapticsEnabled: vi.fn(), TABLET_HAPTICS_EVENT: 'tablet-haptics-test',
}));
vi.mock('../../src/lib/commander/soundEngine', () => ({ isAudioMuted: () => false, setAudioMuted: vi.fn() }));

// Next supports JSX in Pages Router .js files; Vitest's import parser does not.
// Compile the unchanged real page with its JSX runtime and the same imports.
const pageImports = {
    react: await import('react'),
    'react/jsx-runtime': await import('react/jsx-runtime'),
    'next/dynamic': await import('next/dynamic'),
    'next/router': await import('next/router'),
    'next/head': await import('next/head'),
    'lucide-react': await import('lucide-react'),
    '../../../src/lib/commander/clientAuth': await import('../../src/lib/commander/clientAuth'),
    '../../../src/lib/commander/useCommanderSync': await import('../../src/lib/commander/useCommanderSync'),
    '../../../src/components/commander/shared/InlineStyle': await import('../../src/components/commander/shared/InlineStyle'),
    '../../../src/hooks/useClientNow': await import('../../src/hooks/useClientNow'),
    '../../../src/lib/commander/tabletBackground': await import('../../src/lib/commander/tabletBackground'),
    '../../../src/lib/commander/tabletTheme': await import('../../src/lib/commander/tabletTheme'),
    '../../../src/lib/commander/tabletTournamentTitle': await import('../../src/lib/commander/tabletTournamentTitle'),
    '../../../src/lib/commander/tabletFeedback': await import('../../src/lib/commander/tabletFeedback'),
    '../../../src/lib/commander/cashClockUrgent': await import('../../src/lib/commander/cashClockUrgent'),
    '../../../src/components/commander/tablets/SeatPortrait': await import('../../src/components/commander/tablets/SeatPortrait'),
    '../../../src/components/commander/tablets/TabletFeltIdentity': await import('../../src/components/commander/tablets/TabletFeltIdentity'),
    '../../../src/components/commander/tablets/TabletFeederPanel': await import('../../src/components/commander/tablets/TabletFeederPanel'),
    '../../../src/hooks/useTabletPlayerPress': await import('../../src/hooks/useTabletPlayerPress'),
    '../../../src/components/commander/tablets/landscapeSeats': await import('../../src/components/commander/tablets/landscapeSeats'),
    '../../../src/components/commander/shared/ClubArenaTable': await import('../../src/components/commander/shared/ClubArenaTable'),
    '../../../src/components/commander/shared/EarnedTierBadge': await import('../../src/components/commander/shared/EarnedTierBadge'),
    '../../../src/lib/commander/apiShape': await import('../../src/lib/commander/apiShape'),
    '../../../src/lib/commander/dealerDownAlerts': await import('../../src/lib/commander/dealerDownAlerts'),
    '../../../src/hooks/useAppHeaderOffset': await import('../../src/hooks/useAppHeaderOffset'),
    '../../../src/hooks/useEscapeToClose': await import('../../src/hooks/useEscapeToClose'),
    '../../../src/lib/commander/tabletCredentialClient': await import('../../src/lib/commander/tabletCredentialClient'),
    '../../../src/components/commander/dealers/DealerStrings': await import('../../src/components/commander/dealers/DealerStrings'),
    '../../../src/components/commander/shared/Satin': await import('../../src/components/commander/shared/Satin'),
    '../../../src/lib/commander/staffPinRules': await import('../../src/lib/commander/staffPinRules'),
    '../../../src/lib/commander/seatAwayTimer': await import('../../src/lib/commander/seatAwayTimer'),
    '../../../src/lib/commander/tabletDeviceHooks': await import('../../src/lib/commander/tabletDeviceHooks'),
    '../../../src/components/commander/tablets/TabletWave3Overlays': await import('../../src/components/commander/tablets/TabletWave3Overlays'),
    '../../../src/lib/commander/offlineQueue': await import('../../src/lib/commander/offlineQueue'),
    '../../../src/lib/commander/tabletPowerGovernor': await import('../../src/lib/commander/tabletPowerGovernor'),
    '../../../src/lib/supabase': await import('../../src/lib/supabase'),
    '../../../src/engine/EventBus': await import('../../src/engine/EventBus'),
};
const pageSource = readFileSync('pages/commander/tablet/[tableNumber].js', 'utf8');
const compiledPage = ts.transpileModule(pageSource, {
    fileName: 'tablet-page.jsx',
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
});
const pageModule = { exports: {} };
new Function('require', 'exports', 'module', compiledPage.outputText)((specifier) => {
    if (!pageImports[specifier]) throw new Error(`Unprepared Page Import: ${specifier}`);
    return { __esModule: true, ...pageImports[specifier] };
}, pageModule.exports, pageModule);
const { default: TabletDisplay, tabletPlayerActionTarget } = pageModule.exports;

const reply = (body, status = 200) => new Response(JSON.stringify(body), { status });
const fixture = () => ({
    access: 'device',
    table: { id: 'table-4', venue_id: '42', table_number: 4, max_seats: 9, status: 'in_use', game_type: 'NLH', stakes: '1 / 2' },
    venue_name: 'Club JAQK',
    tablet_ops: { table_background: 'black-diamond' },
    players: [{
        seat_number: 1, player_name: 'River Player', session_id: 'session-1', current_chips: 0,
        has_time_clock: false, membership_required: false, membership_tier: 'Platinum',
        membership_valid: false, session_status: 'paused', time_remaining: 0, is_expired: true,
    }],
    dealer: { name: 'Dealer One' },
});

beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    window.sessionStorage.clear();
    testState.data = fixture();
    testState.pinValid = true;
    testState.now = 1800000000000;
    testState.router.query = { tableNumber: '4', venue: '42' };
    testState.router.push.mockResolvedValue(true);
    window.requestIdleCallback = vi.fn();
    window.PointerEvent = window.MouseEvent;
    vi.stubGlobal('fetch', vi.fn(async (url) => {
        const path = String(url);
        if (path.includes('/dealer/tablet-data?')) return reply({ success: true, data: testState.data });
        if (path.includes('/staff/verify-pin')) return testState.pinValid
            ? reply({ success: true, data: { valid: true, staff: { id: 'staff-1', venue_id: '42', role: 'dealer' } } })
            : reply({ success: false, error: 'Invalid Staff PIN' }, 403);
        if (path.includes('/clock')) return reply({ success: true, data: { tournament: {}, currentBlind: null } });
        return reply({ success: true, data: {} });
    }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

async function loadSeat() {
    render(React.createElement(TabletDisplay));
    return screen.findByRole('button', { name: 'Seat 1 - River Player' });
}

async function holdSeat(seat) {
    fireEvent.pointerDown(seat, { button: 0, pointerId: 1, clientX: 20, clientY: 20 });
    const modal = await screen.findByTestId('tablet-pin-modal', {}, { timeout: 1800 });
    fireEvent.pointerUp(seat, { button: 0, pointerId: 1 });
    return modal;
}

function enterPin(modal) {
    for (const digit of ['1', '2', '3', '4']) fireEvent.click(within(modal).getByRole('button', { name: digit, exact: true }));
    fireEvent.click(within(modal).getByRole('button', { name: 'Unlock' }));
}

describe('Tablet themes and authoritative cash policy', () => {
    it.each(['cobalt-edge', 'midnight-reserve', 'arena-command', 'emerald-club', 'arctic-steel'])('renders the saved %s design with live seats', async (theme) => {
        testState.data.tablet_ops.table_theme = theme;
        const seat = await loadSeat();
        expect(seat.closest('[data-tablet-theme]').getAttribute('data-tablet-theme')).toBe(theme);
        expect(document.querySelector('[data-tablet-theme-art]').getAttribute('data-tablet-theme-art')).toBe(theme);
        expect(within(seat).getByText('0 Chips')).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Mute Sound' })).toBeTruthy();
    });

    it.each([undefined, 'black-diamond', 'retired-background'])('uses the approved default without the %j background and hides club-only labels for an unclocked seat', async (background) => {
        testState.data.tablet_ops.table_background = background;
        const seat = await loadSeat();
        expect(seat.closest('[data-tablet-theme]').getAttribute('data-tablet-theme')).toBe('cobalt-edge');
        expect(document.querySelector('.tt-felt-area').style.backgroundImage).toBe('');
        expect(within(seat).getByText('Away')).toBeTruthy();
        expect(within(seat).queryByText('EXPIRED')).toBeNull();
        expect(within(seat).queryByText('Platinum')).toBeNull();
        expect(within(seat).queryByText('Membership Check Required')).toBeNull();
    });

    it('shows cash time and membership validation only for explicitly clocked club seats', async () => {
        Object.assign(testState.data.players[0], { has_time_clock: true, membership_required: true, session_status: 'active' });
        const seat = await loadSeat();
        expect(within(seat).getByText('EXPIRED')).toBeTruthy();
        expect(within(seat).getByText('Platinum')).toBeTruthy();
        expect(within(seat).getByText('Membership Check Required')).toBeTruthy();
    });

    it('renders the actual tournament entry price and name below the club identity', async () => {
        testState.data.table.tournament_id = 'tournament-1';
        testState.data.tournament = { name: 'Nightly Bounty', buyin_amount: 360, buyin_fee: 40, bounty_amount: 100 };
        testState.data.players[0].is_tournament_player = true;
        testState.data.players[0].verified = true;
        await loadSeat();
        expect(screen.getByTestId('tablet-event-title').textContent).toBe('$400 Nightly Bounty');
        expect(screen.getByText('Smarter.Poker')).toBeTruthy();
    });
});

describe('cash countdown final ten seconds', () => {
    it('uses the adjusted live countdown to start at ten and stop at zero', async () => {
        vi.spyOn(Date, 'now').mockReturnValue(testState.now);
        Object.assign(testState.data.players[0], { has_time_clock: true, session_status: 'active', time_remaining: 11, is_expired: false });
        const view = render(React.createElement(TabletDisplay));
        const seat = await screen.findByRole('button', { name: 'Seat 1 - River Player' });
        expect(seat.querySelector('.tt-cash-time')?.getAttribute('data-urgent')).toBe('false');
        expect(seat.querySelector('.tt-cash-time')?.textContent).toBe('0:11');
        testState.now += 1000;
        view.rerender(React.createElement(TabletDisplay));
        expect(seat.querySelector('.tt-cash-time')?.getAttribute('data-urgent')).toBe('true');
        expect(seat.querySelector('.tt-cash-time')?.textContent).toBe('0:10');
        testState.now += 10000;
        view.rerender(React.createElement(TabletDisplay));
        expect(seat.querySelector('.tt-cash-time')?.getAttribute('data-urgent')).toBe('false');
        expect(seat.querySelector('.tt-cash-time')?.textContent).toBe('EXPIRED');
    });

    it.each(['paused', 'meal_break'])('keeps %s cash time frozen without flashing', async session_status => {
        vi.spyOn(Date, 'now').mockReturnValue(testState.now);
        Object.assign(testState.data.players[0], { has_time_clock: true, session_status, time_remaining: 10, is_expired: false });
        const view = render(React.createElement(TabletDisplay));
        const seat = await screen.findByRole('button', { name: 'Seat 1 - River Player' });
        testState.now += 30000;
        view.rerender(React.createElement(TabletDisplay));
        expect(seat.querySelector('.tt-cash-time')?.getAttribute('data-urgent')).toBe('false');
        expect(seat.querySelector('.tt-cash-time')?.textContent).toBe('0:10');
    });

    it.each([false, undefined])('renders no cash timer or flashing state when has_time_clock=%s', async has_time_clock => {
        vi.spyOn(Date, 'now').mockReturnValue(testState.now);
        Object.assign(testState.data.players[0], { has_time_clock, session_status: 'active', time_remaining: 10, is_expired: false });
        const seat = await loadSeat();
        expect(seat.querySelector('.tt-cash-time')).toBeNull();
        expect(seat.querySelector('[data-urgent="true"]')).toBeNull();
        expect(within(seat).queryByText('0:10')).toBeNull();
    });
});

describe('Full-card player action PIN handoff', () => {
    it('requires successful staff PIN before passing a paired-device player identity to dealer controls', async () => {
        const seat = await loadSeat();
        const modal = await holdSeat(seat);
        expect(testState.router.push).not.toHaveBeenCalled();
        expect(fetch.mock.calls.some(([url]) => String(url).includes('/session-action'))).toBe(false);
        enterPin(modal);
        await waitFor(() => expect(testState.router.push).toHaveBeenCalledTimes(1));
        const target = new URL(testState.router.push.mock.calls[0][0], 'https://commander.example');
        expect(target.pathname).toBe('/commander/dealer/4');
        expect(target.searchParams.get('player_seat')).toBe('1');
        expect(target.searchParams.get('player_session')).toBe('session-1');
        expect(testState.pairDevice).toHaveBeenCalledWith({ venueId: '42', tableNumber: 4, staffSession: { id: 'staff-1', venue_id: '42', role: 'dealer' } });
        expect(JSON.parse(window.localStorage.getItem('commander_staff'))).toMatchObject({ id: 'staff-1', pin_verified: true });
        expect(window.sessionStorage.getItem('commander_kiosk_pin_handoff')).toBe('1');
    });

    it('keeps an invalid PIN in the PIN dialog without a dealer navigation or staff mutation', async () => {
        testState.pinValid = false;
        const modal = await holdSeat(await loadSeat());
        enterPin(modal);
        await screen.findByText('Invalid Staff PIN');
        expect(testState.router.push).not.toHaveBeenCalled();
        expect(testState.pairDevice).not.toHaveBeenCalled();
        expect(window.localStorage.getItem('commander_staff')).toBeNull();
        expect(fetch.mock.calls.some(([url]) => String(url).includes('/session-action'))).toBe(false);
    });

    it('passes only a seat hint from a public roster and never treats its synthetic identity as authorization', async () => {
        testState.data.access = 'public';
        Object.assign(testState.data.players[0], { session_id: 'seat-4-1', member_id: 'not-public-authority', occupancy_id: 'also-not-authority' });
        const modal = await holdSeat(await loadSeat());
        expect(testState.router.push).not.toHaveBeenCalled();
        enterPin(modal);
        await waitFor(() => expect(testState.router.push).toHaveBeenCalledTimes(1));
        const target = new URL(testState.router.push.mock.calls[0][0], 'https://commander.example');
        expect([...target.searchParams.entries()]).toEqual([['player_seat', '1']]);
    });

    it('cancels the full-card hold when the pointer moves to scroll', async () => {
        const seat = await loadSeat();
        fireEvent.pointerDown(seat, { button: 0, pointerId: 1, clientX: 20, clientY: 20 });
        fireEvent.pointerMove(seat, { pointerId: 1, clientX: 20, clientY: 60 });
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 560)); });
        expect(screen.queryByTestId('tablet-pin-modal')).toBeNull();
        expect(testState.router.push).not.toHaveBeenCalled();
    });

    it('keeps public or unknown access as a hint while preserving real untimed/tournament identities for authenticated views', () => {
        const seat = { number: 3, player: { session_id: 'session-1', occupancy_id: 'occupancy-1', entry_id: 'entry-1', member_id: 'member-1' } };
        for (const access of ['public', undefined, 'unknown']) expect(tabletPlayerActionTarget(seat, access)).toEqual({ player_seat: '3' });
        for (const access of ['staff', 'device']) expect(tabletPlayerActionTarget(seat, access)).toEqual({
            player_seat: '3', player_session: 'session-1', player_occupancy: 'occupancy-1', player_entry: 'entry-1', player_member: 'member-1',
        });
        expect(tabletPlayerActionTarget({ number: 3, player: null }, 'staff')).toBeNull();
    });
});

describe('an away timer belongs to the player it was started for', () => {
    const KEY = 'commander_seat_timers_42_t4';
    const store = (occupant) => window.localStorage.setItem(KEY, JSON.stringify({
        1: { kind: 'tmw', label: 'Away / TMW (15m)', shortLabel: 'AWAY', expiresAt: testState.now - 1000, playerName: 'River Player', ...(occupant ? { occupant } : {}) },
    }));

    it('still calls time on the same sitting, and not on the next player in the seat', async () => {
        store('session:session-1');
        await loadSeat();
        expect(await screen.findByText('PICK UP 0:00')).toBeTruthy();
        cleanup();
        Object.assign(testState.data.players[0], { session_id: 'session-2', player_name: 'Turn Player' });
        render(React.createElement(TabletDisplay));
        await screen.findByRole('button', { name: 'Seat 1 - Turn Player' });
        expect(screen.queryByText('PICK UP 0:00')).toBeNull();
    });

    it('drops a timer that does not say whose it is', async () => {
        store(null);
        await loadSeat();
        expect(screen.queryByText('PICK UP 0:00')).toBeNull();
    });
});

describe('verifying a player who was moved to another table', () => {
    it('says so and reloads the table instead of asking to pair the tablet again', async () => {
        testState.data.table.tournament_id = 'tournament-1';
        testState.data.tournament = { name: 'Nightly Bounty' };
        Object.assign(testState.data.players[0], {
            is_tournament_player: true, tournament_id: 'tournament-1', entry_id: 'entry-1', session_id: 'tournament-entry-1',
            verified: false, pending_verification: true, session_status: 'active', has_time_clock: false,
        });
        const base = fetch.getMockImplementation();
        fetch.mockImplementation(async (url, init) => (String(url).includes('/verify')
            ? reply({ success: false, code: 'WRONG_TABLE', error: { code: 'TABLE_MISMATCH', message: 'Device Credential Is Locked To Another Table' } }, 403)
            : base(url, init)));
        render(React.createElement(TabletDisplay));
        const seat = await screen.findByRole('group', { name: /Seat 1 - River Player/ });
        const verify = within(seat).getByRole('button', { name: /Verify/ });
        const reads = () => fetch.mock.calls.filter(([url]) => String(url).includes('/dealer/tablet-data?')).length;
        const before = reads();
        fireEvent.click(verify);
        await screen.findByText('Device Credential Is Locked To Another Table');
        expect(screen.queryByTestId('tablet-pin-modal')).toBeNull();
        expect(reads()).toBeGreaterThan(before);
    });
});
