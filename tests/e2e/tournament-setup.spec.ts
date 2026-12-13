import { expect, test } from '@playwright/test';

test.use({ serviceWorkers: 'block', timezoneId: 'America/Phoenix', video: 'off' });

test('compare structures and schedule one reviewed event even when its screen needs a retry', async ({ context, page, baseURL }) => {
    const origin = new URL(baseURL || 'http://127.0.0.1:3199').origin;
    if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)) throw new Error('Setup rehearsal requires a local app');
    const created: Record<string, any>[] = [];
    const assignments: Record<string, any>[] = [];
    let announcements = 0;
    const uncaught: string[] = [];
    page.on('pageerror', e => uncaught.push(e.message));
    await context.addInitScript(() => {
        const now = Date.now();
        localStorage.setItem('commander_staff', JSON.stringify({ id: 'fixture', venue_id: 990001, venue_name: 'Test Room', role: 'owner',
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
            const headers = { 'access-control-allow-origin': origin, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST, PATCH, GET, OPTIONS' };
            let data: unknown = {};
            let status = 200;
            if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
            if (path === '/sync-tournament-to-club' && req.method() === 'POST') announcements++;
            if (path === '/clock-presets') data = [{ id: 'blue', name: 'Fixture Blue' }];
            if (path === '/displays/status') data = [{ device_type: 'tv', device_id: 'tv1', device_name: 'Main Screen', is_online: true }];
            if (path === '/tournaments/templates') data = { templates: [] };
            if (path === '/tournaments' && req.method() === 'GET') data = { tournaments: [] };
            if (path === '/tournaments' && req.method() === 'POST') {
                created.push(req.postDataJSON());
                data = { tournament: { ...created[0], id: created[0].setup_request_id } };
                status = 201;
            }
            if (path === '/displays/tv1/config' && req.method() === 'PATCH') {
                assignments.push(req.postDataJSON());
                status = assignments.length === 1 ? 503 : 200;
                data = { display: { device_id: 'tv1', ...req.postDataJSON() } };
            }
            return route.fulfill({ status, headers, json: { success: status < 400, data } });
        }
        if (url.pathname.startsWith('/rest/v1/')) return route.fulfill({ json: url.pathname.endsWith('/poker_venues') ? { timezone: 'America/Chicago' } : [] });
        if (url.origin !== origin) return route.abort();
        return route.continue();
    });

    await page.goto('/commander/tournaments', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'From Template', exact: true }).click();
    await page.getByText('Compare Two Templates', { exact: true }).click();
    await page.getByRole('combobox', { name: 'Template 1', exact: true }).selectOption('daily-deepstack');
    await page.getByRole('combobox', { name: 'Template 2', exact: true }).selectOption('nightly-turbo');
    const comparison = page.getByRole('table').first();
    await expect(comparison.getByText(/250 BB/)).toBeVisible();
    await expect(comparison.getByText('10–12 min', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Set Up Daily Deepstack' }).click();

    const dialog = page.getByRole('dialog', { name: 'Set Up Tournament' });
    await dialog.getByLabel('Event Name').fill('Rehearsal');
    await dialog.getByLabel('Start Date And Time (America/Chicago)').fill('2026-12-24T19:30');
    await expect(dialog.getByRole('checkbox', { name: 'Announce On Smarter.Poker' })).toBeChecked();
    await dialog.getByRole('checkbox', { name: 'Announce On Smarter.Poker' }).uncheck();
    await dialog.getByRole('combobox', { name: 'Clock Preset' }).selectOption('blue');
    await dialog.getByRole('combobox', { name: 'Assigned Screen' }).selectOption('tv1');
    await dialog.getByRole('button', { name: 'Review Tournament' }).click();
    const review = page.getByRole('dialog', { name: 'Review Tournament Setup' });
    await expect(review.getByText('Do Not Publish', { exact: true })).toBeVisible();
    await expect(review.getByText('Main Screen', { exact: true })).toBeVisible();
    await review.getByRole('button', { name: 'Edit Registration Closes' }).click();
    await dialog.getByLabel(/Close Registration After Level/).fill('2');
    await dialog.getByRole('button', { name: 'Review Tournament' }).click();
    await expect(review.getByText(/After Level 2 .*40 Min/)).toBeVisible();
    expect(created).toHaveLength(0);
    await review.getByRole('button', { name: 'Schedule Tournament' }).click();
    await expect(review.getByRole('alert')).toContainText('Event Scheduled');
    await review.getByRole('button', { name: 'Retry Screen Assignment' }).click();
    await expect(page.getByRole('button', { name: 'Open TD Console' })).toBeVisible();
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ name: 'Rehearsal', buyin_amount: 150, buyin_fee: 30, late_registration_levels: 2, broadcast_to_smarter: false,
        scheduled_start: '2026-12-25T01:30:00.000Z', settings: { clock_preset_id: 'blue' } });
    expect(assignments).toEqual(Array(2).fill({ display_mode: 'clock', clock_tournament_id: created[0].setup_request_id }));
    expect(announcements).toBe(0);
    expect(uncaught).toEqual([]);
});

test('browse 50-template library by tour, open simulator and reverse structure builder with zero errors', async ({ context, page, baseURL }) => {
    const origin = new URL(baseURL || 'http://127.0.0.1:3199').origin;
    if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)) throw new Error('Setup rehearsal requires a local app');
    const uncaught: string[] = [];
    page.on('pageerror', e => uncaught.push(e.message));
    await context.addInitScript(() => {
        const now = Date.now();
        localStorage.setItem('commander_staff', JSON.stringify({ id: 'fixture', venue_id: 990001, venue_name: 'Test Room', role: 'owner',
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
            let data: unknown = {};
            if (path === '/clock-presets') data = [];
            if (path === '/displays/status') data = [];
            if (path === '/tournaments/templates') data = { templates: [] };
            if (path === '/tournaments') data = { tournaments: [] };
            return route.fulfill({ status: 200, headers, json: { success: true, data } });
        }
        if (url.pathname.startsWith('/rest/v1/')) return route.fulfill({ json: url.pathname.endsWith('/poker_venues') ? { timezone: 'America/Chicago' } : [] });
        if (url.origin !== origin) return route.fulfill({ status: 204, body: '' });
        return route.continue();
    });

    await page.goto('/commander/tournament-settings', { waitUntil: 'domcontentloaded' });
    await expect(page.getByText(/Industry Template Library \(50 Of 50\)/)).toBeVisible();
    const clockOptions = page.locator('details').filter({has:page.getByText('Clock Options',{exact:true})});
    await clockOptions.locator('summary').first().click();
    await expect(clockOptions.getByRole('combobox').first()).toHaveValue('');
    await expect(clockOptions.locator('select option:checked').first()).toHaveText('Tournament Clock (Default)');
    await page.getByRole('button', { name: /WSOP/i }).first().click();
    await expect(page.getByRole('heading', { name: 'WSOP $10K Main Event Championship' })).toBeVisible();
    await page.getByRole('button', { name: 'Customize' }).first().click();
    await expect(page.getByRole('button', { name: /Simulator & Chips/i })).toBeVisible();
    await page.getByRole('button', { name: /Simulator & Chips/i }).click();
    await expect(page.getByText(/Duration & Chipset Simulator/i)).toBeVisible();
    await page.getByRole('button', { name: /Auto-Build/i }).click();
    await expect(page.getByText(/Reverse Structure Builder/i)).toBeVisible();
    await page.getByRole('button', { name: /Import \/ Export/i }).click();
    await expect(page.getByText(/Import From TTD/i)).toBeVisible();
    expect(uncaught).toEqual([]);
});
