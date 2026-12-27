import { test, expect, type Page, type TestInfo } from '@playwright/test';
import { createHmac } from 'node:crypto';

test.use({ serviceWorkers: 'block', video: 'off' });

const pilot = {
  id: 'qa-pilot', venue_name: 'KingFish QA Pilot', state: 'TX', status: 'active',
  uptime_percentage: 99.8, support_tickets_count: 0, staff_satisfaction_score: 4.5,
  player_adoption_percentage: 72, live_active_games: null, live_tables_count: 4,
};
const lead = {
  id: 'qa-lead', venue_name: 'Club JAQK QA Lead', source: 'onboarding',
  status: 'demo_scheduled', contact_name: 'Staging Contact', city: 'Austin', state: 'TX',
};

async function adminFixture(page: Page, baseURL: string | undefined) {
  const origin = new URL(baseURL || 'http://127.0.0.1:3199').origin;
  if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)) throw Error('Admin fixtures require loopback');
  const payload = Buffer.from(JSON.stringify({ userId: 'local-metrics-qa', exp: Math.floor(Date.now()/1000) + 600 })).toString('base64url');
  const signature = createHmac('sha256', 'local-commander-metrics-test-only').update(payload).digest('base64url');
  await page.context().addCookies([{ name: 'commander_admin_session', value: payload + '.' + signature, url: origin, httpOnly: true }]);
  await page.context().routeWebSocket('**/*', socket => socket.close());
  await page.addInitScript(() => {
    const now = Date.now();
    localStorage.setItem('commander_staff', JSON.stringify({
      id: 'fixture', role: 'owner', venue_id: 990001, venue_name: 'Club JAQK QA', display_name: 'QA Staff',
      auth_type: 'pin', pin_verified: true, sig: 'invalid-local-fixture', session_ts: now,
      expires_at: new Date(now + 864e5).toISOString(),
    }));
    localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: 990001, tier: 'enterprise', status: 'active', created_at: new Date(now).toISOString() }));
    localStorage.setItem('commander_venue', JSON.stringify({ id: 990001, name: 'Club JAQK QA', timezone: 'America/Chicago' }));
  });
  let mode: 'denied' | 'empty' | 'populated' | 'stress' | 'partial' = 'denied';
  await page.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    const headers = { 'access-control-allow-origin': origin, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, OPTIONS' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.pathname.startsWith('/api/')) {
      const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
      if (path === '/admin/leads' || path === '/admin/pilots') {
        expect(req.method()).toBe('GET');
        if (mode === 'denied') return route.fulfill({ status: 403, headers, json: { error: 'Platform Admin Access Required' } });
        const populated = mode !== 'empty';
        const json = path === '/admin/leads'
          ? { success: true, data: { leads: populated ? [lead] : [], partial: mode === 'partial', stats: mode === 'partial' ? null : mode === 'stress' ? { demo_scheduled: 123456789, signed: 123456789 } : populated ? { demo_scheduled: 1 } : {} } }
          : { success: true, pilots: populated ? [pilot] : [] };
        return route.fulfill({ headers, json });
      }
      if (path === '/reports/summary') return route.fulfill({ headers, json: { success: true, data: { revenue: 1234567890.12, deltas: { revenue_pct: 12345.67 } } } });
      if (path === '/staff/verify-pin') {
        expect(req.postDataJSON().pin_code).toBe('0000');
        return route.fulfill({ headers, json: { success: true, data: { staff: { role: 'owner' } } } });
      }
      return route.fulfill({ headers, json: { success: true, data: {} } });
    }
    if (url.pathname.startsWith('/rest/v1/')) return route.fulfill({ headers, json: [] });
    if (url.origin !== origin) return route.abort('blockedbyclient');
    return route.continue();
  });
  return (next: typeof mode) => { mode = next; };
}

async function photograph(page: Page, info: TestInfo, name: string) {
  await page.evaluate(() => document.fonts.ready);
  const path = info.outputPath(name + '.png');
  await page.screenshot({ path, animations: 'disabled' });
  await info.attach(name, { path, contentType: 'image/png' });
}

test('failed and empty requests produce distinct totals and empty states', async ({ page, baseURL }) => {
  const mode = await adminFixture(page, baseURL);
  for (const route of ['leads', 'pilots']) {
    mode('denied');
    await page.goto('/commander/admin/' + route);
    await expect(page.getByRole('alert').filter({ hasText: 'Platform Admin Access Required' })).toBeVisible();
    const values = page.locator('.cmd-metric-value');
    const count = route === 'leads' ? 6 : 4;
    await expect(values).toHaveText(Array(count).fill('Unavailable'));
    for (const width of [320, 390, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      await page.evaluate(() => document.fonts.ready.then(() => true));
      await expect.poll(() => values.evaluateAll(items => items.every(item => {
        const style = getComputedStyle(item);
        const label = item.parentElement!.querySelector('.cmd-metric-label')!;
        return item.clientHeight <= Math.ceil(parseFloat(style.lineHeight))
          && item.scrollWidth <= item.clientWidth && style.fontSize === getComputedStyle(label).fontSize;
      })), { message: route + ' status must remain whole at ' + width }).toBe(true);
    }
    await expect(page.getByText('No Pilot Venues Yet')).toHaveCount(0);
    await expect(page.getByText('No Leads Found')).toHaveCount(0);
    if (route === 'leads') {
      mode('partial');
      await page.getByRole('button', { name: 'Try Again' }).click();
      await expect(page.getByText('Only Some Lead Sources Loaded.', { exact: false })).toBeVisible();
      await expect(values).toHaveText(Array(6).fill('Unavailable'));
      await expect(page.getByRole('row').filter({ hasText: lead.venue_name })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Export CSV' })).toBeDisabled();
    }
    mode('empty');
    await page.getByRole('button', { name: route === 'leads' ? 'Retry' : 'Try Again', exact: true }).click();
    if (route === 'leads') {
      await expect(values).toHaveText(['0','0','0','0','0','0.0%']);
      await expect(page.getByText('No Leads Found')).toBeVisible();
    } else {
      await expect(values).toHaveText(Array(4).fill('Pending'));
      await expect(page.getByText('No Pilot Venues Yet')).toBeVisible();
      await expect(page.getByText('0/5 Venues', { exact: true })).toBeVisible();
    }
  }
});

for (const width of [320, 390, 1440]) {
  test('metric alignment, lead status and admin record details at ' + width, async ({ page, baseURL }, info) => {
    const mode = await adminFixture(page, baseURL);
    mode(width === 320 ? 'stress' : 'populated');
    await page.setViewportSize({ width, height: width > 400 ? 1000 : 844 });
    await page.goto('/commander/admin/leads');
    if (width === 320) await page.evaluate(() => document.documentElement.style.setProperty('font-size', '200%', 'important'));
    await expect(page.locator('.cmd-metric-value').first()).toHaveText(width === 320 ? '246913578' : '1');
    for (const card of await page.locator('.cmd-metric-card').all()) {
      const fit = await card.evaluate(el => {
        const elements = [el.querySelector('.cmd-metric-label')!, el.querySelector('.cmd-metric-value')!];
        const [label, value] = elements.map(node => getComputedStyle(node));
        const bounds = el.getBoundingClientRect();
        const rows = elements.map(node => node.getBoundingClientRect());
        const centerY = (Math.min(...rows.map(r => r.top)) + Math.max(...rows.map(r => r.bottom))) / 2;
        return {
          fontSizes: [label.fontSize, value.fontSize],
          textAlignments: [label.textAlign, value.textAlign],
          centerOffset: Math.abs(centerY - (bounds.top + bounds.bottom) / 2),
          right: bounds.right,
          viewportWidth: innerWidth,
          content: elements.map(node => ({
            text: node.textContent,
            clientWidth: node.clientWidth,
            scrollWidth: node.scrollWidth,
            clientHeight: node.clientHeight,
            scrollHeight: node.scrollHeight,
          })),
        };
      });
      expect(fit.fontSizes[0]).toBe(fit.fontSizes[1]);
      expect(fit.textAlignments).toEqual(['center', 'center']);
      expect(fit.centerOffset).toBeLessThan(2);
      expect(fit.right).toBeLessThanOrEqual(fit.viewportWidth);
      for (const row of fit.content) {
        expect(row.scrollWidth, `${row.text} must fit horizontally`).toBeLessThanOrEqual(row.clientWidth);
        expect(row.scrollHeight, `${row.text} must fit vertically`).toBeLessThanOrEqual(row.clientHeight);
      }
    }
    if (width === 320) {
      // The data table may scroll inside its wrapper; page controls stay on screen.
      const pageWidth = await page.evaluate(() => ({
        content: document.documentElement.scrollWidth,
        viewport: document.documentElement.clientWidth,
      }));
      expect(pageWidth.content).toBeLessThanOrEqual(pageWidth.viewport);
      for (const name of ['Export CSV', 'Lock Admin']) {
        const bounds = await page.getByRole('button', { name, exact: true }).boundingBox();
        expect(bounds).not.toBeNull();
        expect(bounds!.x).toBeGreaterThanOrEqual(0);
        expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
      }
      await page.goto('/commander/reports');
      await page.getByPlaceholder('• • • •').fill('0000');
      await page.getByRole('button', { name: 'Unlock', exact: true }).click();
      await page.evaluate(() => document.documentElement.style.setProperty('font-size', '200%', 'important'));
      const revenue = page.locator('.cmd-metric-card').filter({ hasText: 'House Revenue' });
      await expect(revenue.locator('.cmd-metric-value')).toHaveText('$1,234,567,890.12');
      await expect(revenue).not.toContainText('+12345.67%');
      await expect(revenue.locator('svg')).toHaveCount(0);
      expect(await revenue.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight)).toBe(true);
      return;
    }
    const row = page.getByRole('row').filter({ hasText: lead.venue_name });
    await row.getByRole('button', { name: 'Demo Scheduled', exact: true }).click();
    const choices = page.getByRole('group', { name: 'Lead Status Choices' });
    await expect(choices.getByRole('button')).toHaveCount(10);
    // Phone browsers can finish scrolling the table after the trigger receives its tap.
    await row.evaluate(el => el.closest('table')?.parentElement?.dispatchEvent(new Event('scroll')));
    await expect(choices.getByRole('button')).toHaveCount(10);
    await expect(choices.getByRole('button', { name: 'Lost', exact: true })).toBeInViewport();
    await photograph(page, info, 'lead-status-' + width);
    await page.keyboard.press('Escape');
    await row.getByRole('button', { name: 'Open Lead Details' }).click();
    await expect(page.getByRole('button', { name: 'Close Lead Details' })).toBeVisible();
    await photograph(page, info, 'lead-detail-' + width);
    await page.goto('/commander/admin/pilots');
    await page.getByRole('heading', { name: pilot.venue_name }).click();
    await expect(page.getByRole('button', { name: 'Close Pilot Modal' })).toBeVisible();
    await expect(page.getByText('Unavailable Games / 4 Tables', { exact: true })).toBeVisible();
    await photograph(page, info, 'pilot-detail-' + width);
  });
}

for (const width of [390, 1440]) {
  test(`dashboard and tournament controls center metrics and clear search icons at ${width}`, async ({ page, baseURL }, info) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    await adminFixture(page, baseURL);
    await page.goto('/commander/admin/leads');
    const search = page.getByPlaceholder('Search Leads...');
    await expect(search).toBeVisible();
    expect(await search.evaluate(el => {
      const icon = el.parentElement!.querySelector('svg')!.getBoundingClientRect();
      return el.getBoundingClientRect().left + parseFloat(getComputedStyle(el).paddingLeft) - icon.right;
    })).toBeGreaterThan(4);

    for (const [route, caption] of [
      ['reports/table-utilization', 'Table-Open Hours'],
      ['admin', 'System Health Score'],
      ['analytics', 'Waitlist Abandonment'],
    ]) {
      await page.goto('/commander/' + route);
      const card = page.locator('.cmd-metric-card').filter({ has: page.getByText(caption, { exact: true }) }).first();
      const gate = page.locator('.cmd-pin-gate-input');
      await expect(card.or(gate).first()).toBeVisible();
      if (await gate.isVisible()) {
        await gate.fill('0000');
        await page.getByRole('button', { name: 'Unlock', exact: true }).click();
      }
      await expect(card).toBeVisible();
      const size = await card.locator('.cmd-metric-value').evaluate(el => getComputedStyle(el).fontSize);
      await expect(card.locator('.cmd-metric-label')).toHaveCSS('font-size', size);
      await expect(card).toHaveCSS('text-align', 'center');
      await expect(card).not.toHaveCSS('box-shadow', 'none');
    }

    await page.goto('/commander/dashboard');
    const pulse = page.getByRole('button', { name: /^Open Tables:/ }).first();
    await expect(pulse).toBeVisible();
    await expect(pulse).toHaveCSS('text-align', 'center');
    // The compact Pulse stacks the visible numeric value and its caption
    // inside a left-aligned text group, centered alongside the artwork.
    // Select the actual visible content, not the number/order of span wrappers.
    const pulseCaption = pulse.getByText('Tables Active', { exact: true });
    const pulseValue = pulse.getByText(/^(?:--|[0-9]+)$/, { exact: true });
    await expect(pulseCaption).toBeVisible();
    await expect(pulseValue).toBeVisible();
    const label = await pulseCaption.evaluate(el => parseFloat(getComputedStyle(el).fontSize));
    const value = await pulseValue.evaluate(el => parseFloat(getComputedStyle(el).fontSize));
    expect(label).toBeGreaterThanOrEqual(10);
    expect(value).toBeGreaterThan(label);
    expect(value).toBeGreaterThanOrEqual(20);
    const captionBox = (await pulseCaption.boundingBox())!;
    const valueBox = (await pulseValue.boundingBox())!;
    const metricBox = (await pulse.boundingBox())!;
    expect(Math.abs(valueBox.x - captionBox.x)).toBeLessThanOrEqual(1);
    expect(valueBox.y + valueBox.height).toBeLessThanOrEqual(captionBox.y + 1);
    for (const box of [captionBox, valueBox]) {
      expect(box.x).toBeGreaterThanOrEqual(metricBox.x);
      expect(box.x + box.width).toBeLessThanOrEqual(metricBox.x + metricBox.width + 1);
    }
    await photograph(page, info, 'dashboard-centered-pulse');

    await page.goto('/commander/tournaments');
    const metric = page.locator('button.cmd-metric-card').filter({ hasText: 'Upcoming' });
    await expect(metric).toBeVisible();
    const size = await metric.locator('.cmd-metric-value').evaluate(el => parseFloat(getComputedStyle(el).fontSize));
    const caption = metric.locator('.cmd-metric-label');
    await expect(caption).toContainText('Today And Beyond');
    expect(size).toBeGreaterThan(await caption.evaluate(el => parseFloat(getComputedStyle(el).fontSize)));
    await expect(metric.locator('svg')).toHaveCount(0);
    const actionBar = page.locator('[data-page-bar]').filter({ has: page.getByRole('button', { name: 'Refresh Tournaments' }) });
    const dimensions = await actionBar.locator('button').evaluateAll(buttons =>
      buttons.slice(0, 4).map(button => (
        button instanceof HTMLElement
          ? [button.offsetWidth, button.offsetHeight]
          : [Math.round(button.getBoundingClientRect().width), Math.round(button.getBoundingClientRect().height)]
      )));
    expect(dimensions).toHaveLength(4);
    for (const pair of dimensions) expect(pair).toEqual(dimensions[0]);
    await expect(metric).not.toHaveCSS('box-shadow', 'none');
    const director = page.getByRole('button', { name: /Tournament Director.*Open Director/ });
    await expect(director).not.toHaveCSS('background-image', 'none');
    await expect(director.locator('img')).toHaveAttribute('src', /poker-tools\/tournament-controls\.webp$/);
    await metric.click();
    await expect(metric).toHaveAttribute('aria-pressed', 'true');
    await photograph(page, info, 'tournament-director-and-metrics');
  });
}

test('Close Day with an unavailable readiness source cannot advance', async ({ page, baseURL }) => {
  await adminFixture(page, baseURL);
  await page.route(/\/api\/(?:commander\/)?waitlist\?/, route => route.fulfill({
    status: 503, json: { success: false, error: 'Waitlist Fixture Offline' },
  }));
  await page.goto('/commander/close-day');
  const pin = page.getByPlaceholder('• • • •');
  if (await pin.isVisible()) {
    await pin.fill('0000');
    await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  }
  await expect(page.getByText(/Waitlist Fixture Offline/)).toBeVisible();
  await expect(page.getByRole('button', { name: /Next: Z-Report/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Force Close All' })).toHaveCount(0);
});

test('Exports distinguishes unavailable tournaments and refuses an incomplete room snapshot', async ({ page, baseURL }) => {
  await adminFixture(page, baseURL);
  await page.route(/\/api\/(?:commander\/)?tournaments\?/, route => route.fulfill({
    status: 503, json: { success: false, error: 'Tournament Fixture Offline' },
  }));
  await page.route(/\/api\/(?:commander\/)?tables\?/, route => route.fulfill({
    status: 503, json: { success: false, error: 'Tables Fixture Offline' },
  }));
  await page.goto('/commander/exports');
  const pin = page.getByPlaceholder('• • • •');
  await pin.fill('0000');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.getByText(/Tournament Fixture Offline/)).toBeVisible();
  await expect(page.getByText('No Completed Tournaments Found')).toHaveCount(0);
  const downloads: string[] = [];
  page.on('download', file => downloads.push(file.suggestedFilename()));
  await page.getByRole('button', { name: 'Download Daily Room Snapshot (JSON)', exact: true }).click();
  await expect(page.getByText('Could Not Build Room Snapshot. Tables Data Is Unavailable.')).toBeVisible();
  expect(downloads).toEqual([]);
});

test('Downloads switches operating systems and reports denied clipboard writes', async ({ page, baseURL }) => {
  await adminFixture(page, baseURL);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => { throw new Error('Fixture permission denied'); } } });
  });
  await page.route(/\/api\/(?:commander\/)?desktop-release$/, route => route.fulfill({
    json: {
      available: true,
      release: { version: '1.2.3', macArches: ['arm64'], platforms: {
        windows: [{ label: 'Windows Installer', kind: 'win-setup', fileName: 'fixture.exe', url: '/fixture.exe' }],
        mac: [{ label: 'macOS Disk Image', kind: 'mac-dmg', fileName: 'fixture.dmg', url: '/fixture.dmg' }],
        linux: [{ label: 'Linux AppImage', kind: 'linux-appimage', fileName: 'fixture.AppImage', url: '/fixture.AppImage' }],
      } },
    },
  }));
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto('/commander/downloads');
  await page.getByRole('button', { name: 'Windows', exact: true }).click();
  await expect(page.getByRole('link', { name: 'Download Windows Installer' })).toHaveAttribute('href', '/fixture.exe');
  await page.getByRole('button', { name: 'Linux', exact: true }).click();
  await expect(page.getByRole('link', { name: 'Download Linux AppImage' })).toHaveAttribute('href', '/fixture.AppImage');
  await page.getByRole('button', { name: 'macOS', exact: true }).click();
  await expect(page.getByRole('link', { name: 'Download macOS Disk Image' })).toHaveAttribute('href', '/fixture.dmg');
  await page.getByRole('button', { name: 'Copy URL' }).first().click();
  await expect(page.getByText(/Could Not Copy/)).toBeVisible();
});

test('Settings switch exposes its state and prevents a second write while saving', async ({ page, baseURL }) => {
  await adminFixture(page, baseURL);
  let writes = 0;
  let releaseWrite!: () => void;
  const pending = new Promise<void>(resolve => { releaseWrite = resolve; });
  await page.route(/\/api\/(?:commander\/)?settings(?:\?|$)/, async route => {
    if (route.request().method() === 'PUT') {
      writes++;
      expect(route.request().postDataJSON()).toEqual({ security_gate_enabled: false });
      await pending;
      return route.fulfill({ status: 503, json: { success: false, error: 'Settings Fixture Offline' } });
    }
    return route.fulfill({ json: { success: true, data: { security_gate_enabled: true } } });
  });
  await page.goto('/commander/settings#security');
  const pin = page.getByPlaceholder('• • • •');
  await pin.fill('0000');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  const control = page.getByRole('switch', { name: 'Require PIN For Sensitive Pages' });
  await expect(control).toBeChecked();
  await control.evaluate(el => {
    (el as HTMLButtonElement).click();
    (el as HTMLButtonElement).click();
  });
  await expect(control).toBeDisabled();
  await expect.poll(() => writes).toBe(1);
  releaseWrite();
  await expect(page.getByText('Settings Fixture Offline')).toBeVisible();
  await expect(control).toBeChecked();
  await expect(control).toBeEnabled();
});
