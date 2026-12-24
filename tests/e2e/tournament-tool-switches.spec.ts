import { expect, test } from '@playwright/test';

test.use({ serviceWorkers: 'block', timezoneId: 'America/Chicago', video: 'off' });

// 2026-12-14: a manager switches a Wave 3 tool off from Tournament Settings;
// the panel saves exactly that key, and a refused save puts the switch back.
test('a manager switches a tournament tool off and back on, and a failed save is undone', async ({ context, page, baseURL }) => {
    const origin = new URL(baseURL || 'http://127.0.0.1:3199').origin;
    if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)) throw new Error('Tool switch rehearsal requires a local app');
    const uncaught: string[] = [];
    page.on('pageerror', e => uncaught.push(e.message));
    const puts: Record<string, unknown>[] = [];
    let switches: Record<string, boolean> = {};
    let failNext = false;
    await context.addInitScript(() => {
        const now = Date.now();
        localStorage.setItem('commander_staff', JSON.stringify({ id: 'fixture', venue_id: 990001, venue_name: 'Test Room', role: 'manager',
            auth_type: 'pin', pin_verified: true, sig: 'fixture', session_ts: now, expires_at: new Date(now + 864e5).toISOString() }));
        localStorage.setItem('commander_venue_timezone', JSON.stringify({ venue_id: 990001, time_zone: 'America/Chicago' }));
        localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: 990001, tier: 'enterprise', status: 'active', created_at: new Date(now).toISOString() }));
    });
    await context.routeWebSocket('**/*', socket => socket.close());
    await context.route('**/*', async route => {
        const req = route.request();
        const url = new URL(req.url());
        if (url.pathname.startsWith('/api/')) {
            const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
            const headers = { 'access-control-allow-origin': origin, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST, PATCH, PUT, GET, OPTIONS' };
            if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
            if (path === '/tournaments/tool-switches') {
                if (req.method() === 'PUT') {
                    const body = req.postDataJSON();
                    puts.push(body);
                    if (failNext) {
                        failNext = false;
                        return route.fulfill({ status: 500, headers, json: { success: false, error: { code: 'DB_ERROR', message: 'Could Not Save The Tool Switch' } } });
                    }
                    if (body.enabled) delete switches[body.key]; else switches[body.key] = false;
                }
                return route.fulfill({ status: 200, headers, json: { success: true, data: { switches } } });
            }
            let data: unknown = {};
            if (path === '/clock-presets') data = [];
            if (path === '/displays/status') data = [];
            if (path === '/tournaments/templates') data = { templates: [] };
            if (path === '/tournaments') data = { tournaments: [] };
            if (path === '/usage') data = { days: 30, screens: [], visits: [], tools: [{ tool: 'restart_gate', kind: 'used', count: 4, last_at: null }, { tool: 'finish_eta', kind: 'seen', count: 0, last_at: null }] };
            return route.fulfill({ status: 200, headers, json: { success: true, data } });
        }
        if (url.pathname.startsWith('/rest/v1/')) return route.fulfill({ json: url.pathname.endsWith('/poker_venues') ? { timezone: 'America/Chicago' } : [] });
        if (url.origin !== origin) return route.fulfill({ status: 204, body: '' });
        return route.continue();
    });

    await page.goto('/commander/tournament-settings', { waitUntil: 'domcontentloaded' });
    const panel = page.getByTestId('tournament-tools-panel');
    await panel.scrollIntoViewIfNeeded();
    await expect(panel.getByRole('heading', { name: 'Tournament Tools' })).toBeVisible();
    await expect(panel.getByRole('switch')).toHaveCount(10);
    // Messages to players never start by themselves.
    await expect(panel.getByRole('switch', { name: 'Automatic Player Reminders' })).toHaveAttribute('aria-checked', 'false');

    const gate = panel.getByRole('switch', { name: 'All-Tables-Ready Restart Gate' });
    await expect(gate).toHaveAttribute('aria-checked', 'true');
    await gate.click();
    await expect(gate).toHaveAttribute('aria-checked', 'false');
    await expect(panel.getByRole('status')).toContainText('All-Tables-Ready Restart Gate Is Now Off');
    expect(puts.at(-1)).toEqual({ key: 'restart_gate', enabled: false });

    failNext = true;
    await gate.click();
    await expect(gate).toHaveAttribute('aria-checked', 'false');
    await expect(panel.getByRole('status')).toContainText('Could Not Save');

    await gate.click();
    await expect(gate).toHaveAttribute('aria-checked', 'true');
    expect(puts.at(-1)).toEqual({ key: 'restart_gate', enabled: true });
    expect(switches).toEqual({});

    // How often the room used each tool, and a short guide for each.
    await expect(panel.getByTestId('tournament-tool-usage-restart_gate')).toHaveText('Used 4 Times In The Last 30 Days');
    await expect(panel.getByTestId('tournament-tool-usage-finish_eta')).toHaveText('Not Shown In The Last 30 Days');
    const howTo = panel.getByTestId('tournament-tool-guide-toggle-restart_gate');
    await expect(howTo).toHaveAttribute('aria-expanded', 'false');
    await howTo.click();
    await expect(howTo).toHaveAttribute('aria-expanded', 'true');
    await expect(panel.getByTestId('tournament-tool-guide-restart_gate').getByRole('listitem')).toHaveCount(3);
    await expect(panel.getByTestId('tournament-tool-guide-restart_gate')).toContainText('Restart The Clock Once Every Table Is Ready.');
    await howTo.click();
    await expect(panel.getByTestId('tournament-tool-guide-restart_gate')).toHaveCount(0);
    expect(uncaught).toEqual([]);
});
