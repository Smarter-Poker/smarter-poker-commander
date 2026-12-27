import { expect, test, type BrowserContext } from '@playwright/test';

// Owner ruling 2026-12-23: the Director sees the alternates in order on every
// Director page, clicks one, picks the chair, and that player is seated.
const event = { id: 'td-alternates', name: 'Noon Rehearsal', prize_pool: 900, status: 'running', venue_id: 990001 };
type AlternateEntryFixture = {
  entry_id: string;
  user_id: string | null;
  player_name: string;
  status: string;
  table_number: number | null;
  seat_number: number | null;
  current_chips: number;
  registered_at: string;
  seat_paid?: boolean;
};

const person = (n: number, name: string, more: Partial<AlternateEntryFixture> = {}): AlternateEntryFixture => ({
  entry_id: `aabbee1${n}-2222-4444-8888-333333333333`, user_id: null, player_name: name, status: 'active',
  table_number: null, seat_number: null, current_chips: 20000,
  registered_at: new Date(Date.now() - (60 - n) * 60000).toISOString(), ...more,
});

async function room(context: BrowserContext, baseURL?: string) {
  const origin = new URL(baseURL!).origin;
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin)) throw new Error('Local browser rehearsal only');
  const seated = person(1, 'Sam Seated', { table_number: 5, seat_number: 1 });
  const line = [person(2, 'Anna First', { status: 'alternate' }), person(3, 'Ollie Online', { status: 'alternate', seat_paid: false }), person(4, 'Ben Third', { status: 'alternate' })];
  const promoted: { path: string; body: Record<string, unknown> }[] = [];
  let refuseOnce = false;
  await context.addInitScript(() => {
    const now = Date.now();
    localStorage.setItem('commander_staff', JSON.stringify({ id: 'fixture', venue_id: 990001, role: 'owner', auth_type: 'pin', pin_verified: true, sig: 'fixture-only', session_ts: now, expires_at: new Date(now + 864e5).toISOString() }));
    localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: 990001, tier: 'enterprise', status: 'active' }));
    localStorage.setItem('commander_venue', JSON.stringify({ id: 990001, name: 'Rehearsal Room', timezone: 'America/Chicago' }));
  });
  await context.routeWebSocket('**/*', ws => ws.close());
  await context.route('**/*', async route => {
    const req = route.request();
    const u = new URL(req.url());
    const headers = { 'access-control-allow-origin': origin, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST, PUT, OPTIONS' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (u.pathname.startsWith('/api/')) {
      let data: unknown = {};
      const everyone = [seated, ...line];
      if (u.pathname.endsWith('/floor-view')) {
        const waiting = line.filter(p => p.status === 'alternate');
        const at = (n: number) => everyone.filter(p => p.table_number === n);
        data = {
          tournament: event, stats: { players_alternate: waiting.length }, clock: {},
          tables: [5, 6].filter(n => at(n).length).map(n => ({ table_number: n, max_seats: 3, available_seats: 3 - at(n).length, players: at(n) })),
          alternates: waiting.map((p, i) => ({ entry_id: p.entry_id, player_name: p.player_name, queue_position: i + 1, waiting_since: p.registered_at, seat_paid: p.seat_paid !== false })),
          entries: everyone.map(p => ({ ...p, queue_position: waiting.indexOf(p) + 1 || undefined })),
          entries_page: { offset: 0, returned: everyone.length, total: everyone.length, has_more: false, next_offset: null },
        };
      } else if (u.pathname.endsWith('/tables') && req.method() === 'GET') {
        data = { tournament_id: event.id, available_tables: [], assigned_tables: [5, 6].map(n => ({ id: `room-${n}`, table_number: n, max_seats: 3, player_count: everyone.filter(p => p.table_number === n).length })) };
      } else if (u.pathname.endsWith('/promote')) {
        const body = req.postDataJSON();
        promoted.push({ path: u.pathname, body });
        if (refuseOnce) {
          refuseOnce = false;
          return route.fulfill({ status: 409, headers, json: { success: false, error: { code: 'SEAT_OCCUPIED', message: 'That Seat Was Just Taken' } } });
        }
        const entry = line.find(p => u.pathname.includes(p.entry_id))!;
        Object.assign(entry, { status: 'seated', table_number: body.table_number, seat_number: body.seat_number });
        data = { entry, message: `${entry.player_name} Seated At Table ${body.table_number}, Seat ${body.seat_number}. The Dealer Verifies Them When They Sit Down.` };
      } else if (u.pathname.endsWith('/settings')) data = { security_gate_enabled: false };
      return route.fulfill({ headers, json: { success: true, data } });
    }
    if (u.pathname.startsWith('/rest/v1/')) return route.fulfill({ headers, json: [] });
    if (u.origin !== origin) return route.fulfill({ status: 204, body: '' });
    return route.continue();
  });
  return { line, promoted, refuse: () => { refuseOnce = true; } };
}

test.use({ serviceWorkers: 'block', video: 'off' });

for (const [name, path, viewport] of [
  ['Control Center', '', { width: 1280, height: 900 }],
  ['Players', '/players', { width: 820, height: 1180 }],
  ['Tables', '/tables', { width: 393, height: 780 }],
] as const) {
  test(`${name}: the Director seats an alternate from the ordered list`, async ({ page, context, baseURL }, info) => {
    const state = await room(context, baseURL);
    await page.setViewportSize(viewport);
    await page.goto(`/commander/td/${event.id}${path}`);
    const desk = page.getByTestId('alternates-desk');
    await expect(desk.getByRole('listitem')).toHaveCount(3);
    await expect(desk.getByRole('listitem').nth(0)).toContainText('Anna First');
    await expect(desk.getByRole('listitem').nth(1)).toContainText('Not Paid. Send To The Cage');
    await expect(desk.getByRole('listitem').nth(2)).toContainText('Ben Third');
    await expect(desk).toContainText('3 Waiting · 5 Open Seats');
    await page.screenshot({ path: info.outputPath('list.png') });

    await desk.getByRole('button', { name: 'Seat Anna First' }).click();
    // The empty table is offered first; the Director picks another chair.
    await expect(page.getByRole('button', { name: 'Seat At Table 6, Seat 1' })).toBeEnabled();
    await page.getByRole('button', { name: 'Table 5, Seat 3' }).click();
    await page.screenshot({ path: info.outputPath('picker.png') });
    state.refuse();
    await page.getByRole('button', { name: 'Seat At Table 5, Seat 3' }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'That Seat Was Just Taken' })).toBeVisible();
    expect(state.line[0].status).toBe('alternate');

    await page.getByRole('button', { name: 'Table 5, Seat 2' }).click();
    await page.getByRole('button', { name: 'Seat At Table 5, Seat 2' }).click();
    await expect(page.getByText('Anna First Seated At Table 5, Seat 2. The Dealer Verifies Them When They Sit Down.')).toBeVisible();
    await expect(desk.getByRole('listitem')).toHaveCount(2);
    expect(state.promoted.at(-1)!.body).toEqual({ table_number: 5, seat_number: 2, expected_table_id: 'room-5' });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  });
}
