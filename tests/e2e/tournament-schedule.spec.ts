import { test, expect } from '@playwright/test';

test.use({ serviceWorkers: 'block', timezoneId: 'America/Chicago', video: 'off' });

test('director previews a recurring venue-time change and confirms it before the list reloads', async ({ page, context, baseURL }) => {
  const origin = new URL(baseURL || 'http://127.0.0.1:3199').origin;
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin)) throw Error('Use a local fixture server');
  const zone = 'America/New_York';
  const id = 'e1100000-0000-0000-0000-000000000001';
  const venue = 990001;
  const event = { id, venue_id: venue, name: 'Schedule Qualification', scheduled_start: '2099-12-10T23:00:00Z', status: 'registration', current_entries: 6, max_entries: 40 };
  const changes = [
    { id, name: event.name, before: event.scheduled_start, after: '2099-12-11T00:00:00Z' },
    { id: 'e1100000-0000-0000-0000-000000000002', name: event.name, before: '2099-12-11T23:00:00Z', after: '2099-12-12T00:00:00Z' },
  ];
  const requests: Record<string, unknown>[] = [];
  const listFilters: (string | null)[] = [];
  await context.routeWebSocket('**/*', socket => socket.close());
  await context.addInitScript(({ zone, venue }) => {
    const now = Date.now();
    localStorage.setItem('commander_staff', JSON.stringify({ id: 'synthetic-director', venue_id: venue, role: 'owner', display_name: 'Director', venue_name: 'Qualification Club', auth_type: 'pin', pin_verified: true, sig: 'invalid-local-test-only', session_ts: now, expires_at: new Date(now + 864e5).toISOString() }));
    localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: venue, tier: 'enterprise', status: 'active', created_at: new Date(now).toISOString() }));
    localStorage.setItem('commander_venue_timezone', JSON.stringify({ venue_id: venue, time_zone: zone }));
    localStorage.setItem('commander_venue', JSON.stringify({ id: venue, name: 'Qualification Club', timezone: zone }));
  }, { zone, venue });
  await context.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    const headers = { 'access-control-allow-origin': origin, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,OPTIONS' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.pathname.startsWith('/api/')) {
      const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
      let data: unknown = {};
      if (path === '/tournaments') {
        listFilters.push(url.searchParams.get('test_data'));
        data = { tournaments: [event] };
      }
      if (path === '/tournaments/templates') data = { templates: [] };
      if (path === '/settings') data = { venue_id: venue, room_open: true, venue_profile: { id: venue, name: 'Qualification Club' } };
      if (path === `/tournaments/${id}/schedule`) {
        const body = req.postDataJSON();
        requests.push(body);
        if (body.action === 'apply') event.scheduled_start = changes[0].after;
        data = changes;
      }
      return route.fulfill({ status: 200, headers, json: { success: true, data } });
    }
    if (url.pathname.startsWith('/rest/v1/')) return route.fulfill({ status: 200, headers, json: url.pathname.endsWith('/poker_venues') ? { timezone: zone } : [] });
    if (url.origin !== origin) return route.abort('blockedbyclient');
    return route.continue();
  });
  await page.goto('/commander/tournaments');
  await expect(page.getByText('6:00 PM EST venue · 5:00 PM CST local')).toBeVisible();
  await page.getByLabel('Filter Test Data').selectOption('only');
  await expect.poll(() => listFilters.at(-1)).toBe('only');
  await page.getByRole('button', { name: /From Template/i }).click();
  await expect(page).toHaveURL(/\/commander\/tournament-settings/);
  await page.goBack();
  await expect(page.getByLabel('Filter Test Data')).toHaveValue('only');
  await page.getByRole('button', { name: /^Edit Schedule$/i }).click();
  const dialog = page.getByRole('dialog', { name: /^Edit Schedule$/i });
  await dialog.getByLabel(/New Start/i).fill('2099-12-10T19:00');
  await dialog.getByLabel(/Apply To/i).selectOption('future');
  await dialog.getByRole('button', { name: /^Preview Changes$/i }).click();
  await expect(dialog.getByText(/2 events will move/i)).toBeVisible();
  expect(requests.map(r => r.action)).toEqual(['preview']);
  await dialog.getByRole('button', { name: /^Apply Changes$/i }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText('7:00 PM EST venue · 6:00 PM CST local')).toBeVisible();
  expect(requests[1]).toMatchObject({ action: 'apply', expected: changes, scope: 'future', venue_id: venue, local_start: '2099-12-10T19:00' });
});
