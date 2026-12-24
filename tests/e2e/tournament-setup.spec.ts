import { expect, test } from '@playwright/test';

test.use({ serviceWorkers: 'block', timezoneId: 'America/Phoenix', video: 'off' });

test('compare structures and schedule one reviewed event even when its screen needs a retry', async ({ context, page, baseURL }) => {
    const origin = new URL(baseURL || 'http://127.0.0.1:3199').origin;
    if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)) throw new Error('Setup rehearsal requires a local app');
    const created: Record<string, any>[] = [];
    const assignments: Record<string, any>[] = [];
    const saved: Record<string, any>[] = [];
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
            const headers = { 'access-control-allow-origin': origin, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST, PUT, PATCH, GET, OPTIONS' };
            let data: unknown = {};
            let status = 200;
            if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
            if (path === '/sync-tournament-to-club' && req.method() === 'POST') announcements++;
            if (path === '/clock-presets') data = [{ id: 'blue', name: 'Fixture Blue' }];
            if (path === '/displays/status') data = [{ device_type: 'tv', device_id: 'tv1', device_name: 'Main Screen', is_online: true }];
            if (path === '/tournaments/templates' || path === '/tournaments/templates/89001') {
                if (req.method() === 'POST' || req.method() === 'PUT') {
                    saved[0] = { ...req.postDataJSON(), id: '89001' };
                }
                data = { templates: saved, template: saved[0] };
            }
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
    const cards = page.getByRole('article');
    await expect(cards).toHaveCount(4);
    await expect(cards.getByRole('heading')).toHaveText([
        'Summit Deepstack', 'Midnight Turbo', 'Bullseye Bounty', 'Tidal PLO Deepstack',
    ]);
    await expect(cards.first()).toContainText('$150 + $30');
    const artwork = cards.locator('[data-template-artwork]');
    await expect(artwork).toHaveCount(4);
    for (const cover of await artwork.all()) {
        await expect(cover).not.toContainText(/buy[- ]?in|[$£€¥]\d[\d,.]*\s*\+\s*[$£€¥]/i);
    }
    await expect(artwork.nth(0)).toContainText('Freezeout · 24 Levels');
    await expect(artwork.nth(1)).toContainText('Re-Entry · 22 Levels');
    await expect(artwork.nth(3)).toContainText('Re-Entry · 24 Levels');
    await expect(cards.first().locator('dl')).toContainText('15–20 min');
    await expect(cards.nth(1)).toContainText('$80 + $15');
    await expect(artwork.nth(2)).toContainText('$50 Knockout · 22 Levels');
    await expect(cards.nth(3)).toContainText('$200 + $40');
    await expect(page.getByRole('region', { name: 'Template Library' })).not.toContainText(/wsop|wpt|mspt|rungood|club standard|all tours/i);
    await page.getByRole('button', { name: 'Page 13', exact: true }).click();
    await expect(cards).toHaveCount(2);
    const search = page.getByRole('searchbox', { name: 'Search Templates' });
    await search.fill('Vault');
    await expect(cards).toHaveCount(1);
    await expect(cards.first()).toContainText('Vault Mystery Bounty');
    await search.clear();

    // Length is editable on both a starter and the saved venue copy. Breaks never count.
    const count = page.getByLabel('Playing Levels', { exact: true });
    await cards.first().getByText('Levels', { exact: true }).click();
    await count.fill('36');
    await expect(page.getByRole('button', { name: 'Save Venue Template' })).toBeDisabled();
    await page.getByRole('button', { name: 'Apply Count' }).click();
    await page.getByRole('button', { name: 'Save Venue Template' }).click();
    await expect(cards.first()).toContainText('Summit Deepstack Custom');
    await expect(artwork.first()).toContainText('36 Levels');
    await expect(cards.first().getByRole('button', { name: 'Pin Favorite' })).toBeVisible();
    await expect(cards.first().getByRole('button', { name: 'Lock Template' })).toBeVisible();
    expect(saved[0].blind_structure.filter((row: any) => !row.is_break)).toHaveLength(36);
    await cards.first().getByText('Levels', { exact: true }).click();
    await expect(count).toHaveValue('36');
    await count.fill('32');
    await page.getByRole('button', { name: 'Trim To 32' }).click();
    await page.getByRole('button', { name: 'Update Template' }).click();
    await expect(count).toHaveCount(0);
    await cards.first().getByText('Launch Event').click();
    await page.getByText('Edit Blind Structure', { exact: true }).click();
    await expect(count).toHaveValue('32');
    await page.getByRole('button', { name: 'Close Launch Modal' }).click();
    expect(created).toHaveLength(0);

    await page.getByRole('button', { name: 'Compare', exact: true }).click();
    await expect(page.getByText('Compare Two Templates', { exact: true })).toBeVisible();
    await page.getByRole('combobox', { name: 'Template 1', exact: true }).selectOption('daily-deepstack');
    await page.getByRole('combobox', { name: 'Template 2', exact: true }).selectOption('nightly-turbo');
    const comparison = page.getByRole('table').first();
    await expect(comparison.getByText(/250 BB/)).toBeVisible();
    await expect(comparison.getByText('10–12 Min', { exact: true })).toBeVisible();
    await page.getByText('Clock Options', { exact: true }).click();
    const shotClock = page.getByRole('switch', { name: 'Toggle Shot Clock' });
    await shotClock.click();
    await expect(shotClock).toBeChecked();
    await page.getByRole('button', { name: '45s', exact: true }).click();
    await page.getByRole('button', { name: 'Set Up Summit Deepstack' }).click();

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
        scheduled_start: '2026-12-25T01:30:00.000Z', settings: { clock_preset_id: 'blue', shot_clock: { enabled: true, seconds: 45 } } });
    expect(assignments).toEqual(Array(2).fill({ display_mode: 'clock', clock_tournament_id: created[0].setup_request_id }));
    expect(announcements).toBe(0);
    expect(uncaught).toEqual([]);
});

test('browse 50-template library by format, open simulator and reverse structure builder with zero errors', async ({ context, page, baseURL }) => {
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
    await expect(page.getByRole('button', { name: 'Library 50', exact: true })).toBeVisible();
    await page.getByRole('combobox', { name: 'Format', exact: true }).selectOption('multiday');
    await page.getByRole('searchbox', { name: 'Search Templates' }).fill('Endurance');
    await expect(page.getByRole('heading', { name: 'Endurance Freezeout' })).toBeVisible();
    await page.getByRole('button', { name: 'Set Up Endurance Freezeout' }).click();
    const setup = page.getByRole('dialog', { name: 'Set Up Tournament' });
    await expect(setup.getByLabel('Event Name')).toHaveValue('Endurance Freezeout');
    const clock = setup.getByRole('combobox', { name: 'Clock Preset' });
    await expect(clock).toHaveValue('');
    await expect(clock.locator('option:checked')).toHaveText('Follow Room Schedule');
    const popup = page.waitForEvent('popup');
    await setup.getByRole('button', { name: 'Print Structure Sheet' }).click();
    const sheet = await popup;
    await expect(sheet.getByRole('heading', { name: 'Endurance Freezeout' })).toBeVisible();
    await expect(sheet.locator('body')).not.toContainText(/WSOP|WPT|MSPT|RunGood|Club Standard/i);
    await sheet.close();
    await setup.getByRole('button', { name: 'Close Launch Modal' }).click();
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
