import { expect, test } from '@playwright/test';

const event = { id: 'closeout-fixture', name: 'Tuesday Main Event', status: 'completed', current_day: 2, flight_label: 'Day 1B', venue_id: 990001 };
const endpoint = `/commander/td/${event.id}`;
const ticketId = 'b1c2d3e4-1111-4444-8888-010101010101';

test.use({ serviceWorkers: 'block', video: 'off' });

test('staff can review handoff and closeout and handle a superseded correction on a short tablet', async ({ context, page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin)) throw new Error('Local browser rehearsal only');

  await context.addInitScript(() => {
    const now = Date.now();
    localStorage.setItem('commander_staff', JSON.stringify({ id: 'fixture', venue_id: 990001, role: 'owner', auth_type: 'pin', pin_verified: true, sig: 'fixture-only', session_ts: now, expires_at: new Date(now + 864e5).toISOString() }));
    localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: 990001, tier: 'enterprise', status: 'active' }));
    localStorage.setItem('commander_venue', JSON.stringify({ id: 990001, name: 'Rehearsal Room', timezone: 'America/Chicago' }));
  });
  const field = Array.from({ length: 1080 }, (_, index) => ({
    entry_id: index === 1075 ? ticketId : `busy-player-${index}`,
    player_name: index === 1075 ? 'Last Page Player' : `Rehearsal Player ${index}`,
    status: index === 17 ? 'alternate' : 'active', current_chips: 20_000,
    table_number: index === 17 ? null : Math.floor(index / 9) + 1,
    seat_number: index === 17 ? null : (index % 9) + 1
  }));
  const currentTables = () => Array.from({ length: 120 }, (_, index) => {
    const players = field.filter(row => row.table_number === index + 1);
    return { table_number: index + 1, max_seats: 9, available_seats: 9 - players.length, players };
  });
  const continuationIncludes: string[] = [];
  let clockWrites = 0;
  let correctionWrites = 0;
  let seatWrites = 0;
  let liveClock = 83;
  let clockFloorReads = 0;
  await context.routeWebSocket('**/*', socket => socket.close());
  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.fulfill({ status: 204, body: '' });
    if (!url.pathname.startsWith('/api/')) return route.continue();
    let data: unknown = {};
    if (url.pathname.endsWith('/floor-view')) {
      const limit = Number(url.searchParams.get('entries_limit')) || 100;
      const offset = Number(url.searchParams.get('entries_offset')) || 0;
      const requested = url.searchParams.get('include');
      if (offset) continuationIncludes.push(requested || '');
      if (requested === 'tournament,clock,stats,alerts') clockFloorReads++;
      const entries = field.slice(offset, offset + limit);
      const hasMore = offset + entries.length < field.length;
      const entries_page = { offset, limit, returned: entries.length, total: field.length,
        has_more: hasMore, next_offset: hasMore ? offset + entries.length : null };
      data = requested === 'entries' ? { entries, entries_page } : {
        tournament: { ...event, name: event.name, status: url.searchParams.has('include') ? 'running' : event.status },
        clock: { display_level: 8, clock_state: { status: 'paused', remaining_seconds: liveClock } },
        stats: { players_alternate: 2 },
        alerts: { seat_conflicts: [{ table_number: 2, seat_number: 4 }] },
        entries, entries_page, tables: currentTables()
      };
    } else if (url.pathname.endsWith('/tables')) {
      data = { tournament_id: event.id, assigned_count: 120, available_tables: [],
        assigned_tables: currentTables().map(t => ({
          id: 'table-' + t.table_number, table_number: t.table_number, max_seats: t.max_seats, player_count: t.players.length
        })) };
    } else if (url.pathname.endsWith('/clock')) {
      if (request.method() === 'POST') {
        expect(request.postDataJSON()).toMatchObject({ action: 'adjust_time', delta_seconds: 60 });
        clockWrites++;
        liveClock += 60;
      }
      data = { tournament: { ...event, status: 'paused' }, clock: { timeRemaining: liveClock, isPaused: true, isRunning: false }, remaining_seconds: liveClock, server_now_ms: Date.now() };
    } else if (url.pathname.endsWith('/move-player')) {
      seatWrites++;
      const body = request.postDataJSON();
      const player = field.find(row => row.entry_id === body.entry_id)!;
      expect(body.expected_table_id).toBe('table-2');
      expect(body.expected_seat).toEqual({ table: player.table_number, seat: player.seat_number });
      const move = { from_table: player.table_number, from_seat: player.seat_number, to_table: body.to_table, to_seat: body.to_seat };
      player.table_number = body.to_table;
      player.seat_number = body.to_seat;
      data = { move };
    } else if (url.pathname.endsWith('/reconciliation')) {
      // The owner scorecards under every tab read the full drawer view; Closeout reads its own.
      if (url.searchParams.get('view') !== 'closeout') {
        expect(url.searchParams.get('view')).toBeNull();
        return route.fulfill({ json: { success: true, data: { tournament: event } } });
      }
      data = {
        tournament: event, counts: { entries: 360, rebuys: 59 }, eliminations: 359,
        expected_out: { payouts: 12000 }, actual_out: { total: 11500 },
        standings: [{ entry_id: ticketId, player_name: '=Prize Winner', finish_position: 1, payout_amount: 500, paid: false }],
        discrepancies: [{ code: 'UNPAID', severity: 'warning', message: 'One payout awaits cage review.' }]
      };
    } else if (url.pathname.endsWith('/reports') && url.searchParams.get('type') === 'corrections') {
      data = { can_correct: true, corrections: [{
        id: 'audit-1', entry_id: ticketId, correction_id: 'version-1', action: 'ticket_correction',
        at: '2026-12-10T22:10:00Z', actor: 'Floor Supervisor', player_name: 'Corrected Name',
        changes: { ticket_name: { old: 'Previous Name', new: 'Corrected Name' } }
      }] };
    } else if (url.pathname.endsWith('/ticket')) {
      expect(request.postDataJSON()).toEqual({
        expected_correction_id: 'version-1', expected_name: 'Corrected Name', ticket_name: 'Previous Name'
      });
      correctionWrites++;
      if (correctionWrites === 1) return route.fulfill({
        status: 409, json: { success: false, error: { code: 'ENTRY_CHANGED', message: 'This entry changed on another device.' } }
      });
      return route.fulfill({ json: {} });
    } else if (url.pathname.endsWith('/settings')) {
      data = { security_gate_enabled: false };
    }
    return route.fulfill({ json: { success: true, data } });
  });
  await page.setViewportSize({ width: 768, height: 620 });
  await page.goto(endpoint);
  const handoff = page.getByText('Shift Handoff', { exact: true });
  await handoff.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText('Day 2 · Day 1B')).toBeVisible();
  await expect(page.getByRole('button', { name: '1 seat conflict' })).toBeVisible();
  await expect(page.getByText(/Last Confirmed/)).toBeVisible();

  await page.goto(`${endpoint}/reports`);
  await page.getByRole('button', { name: 'Closeout', exact: true }).click();
  const closeout = page.getByRole('region', { name: 'Tournament Closeout' });
  await expect(closeout.getByText('One payout awaits cage review.')).toBeVisible();
  await expect(closeout.getByRole('row', { name: /Prize Winner.*500.*Pending/ })).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'CSV', exact: true }).click();
  expect((await download).suggestedFilename()).toBe('tournament_closeout_closeout-fixture.csv');

  await page.getByRole('button', { name: 'Corrections', exact: true }).click();
  await expect(page.getByText('Previous Name → Corrected Name')).toBeVisible();
  await page.getByRole('button', { name: 'Restore Previous Value' }).click();
  await page.getByRole('button', { name: 'Confirm Restore' }).click();
  await expect(page.getByText(/entry changed on another device/i)).toBeVisible();
  await page.getByRole('button', { name: 'Restore Previous Value' }).click();
  await page.getByRole('button', { name: 'Confirm Restore' }).click();
  await expect(page.getByText('Outcome Unavailable. Check The Current Ticket Or Seat Before Trying Again.')).toBeVisible();
  await expect(page.getByText('Previous Value Restored')).toHaveCount(0);
  expect(correctionWrites).toBe(2);


  await page.goto(`${endpoint}/players`);
  const search = page.getByLabel('Search Players Or Ticket Number', { exact: true });
  await expect(search).toBeVisible();
  const searchStarted = Date.now();
  await search.fill('B1C2D3E4');
  await expect(page.getByRole('button', { name: /Last Page Player/ })).toBeVisible();
  test.info().annotations.push({ type: 'busy-room', description: `1080-entry ticket search: ${Date.now() - searchStarted} ms in local Chromium` });
  expect(continuationIncludes.length).toBeGreaterThan(0);
  expect(continuationIncludes.every(include => include === 'entries')).toBe(true);
  const player = page.getByRole('button', { name: /Last Page Player/ });
  await player.click();
  await page.getByRole('button', { name: 'Move Player', exact: true }).click();
  await page.getByRole('button', { name: /T2 \(/ }).click();
  await page.getByRole('button', { name: '9 Open' }).click();
  const moveStarted = Date.now();
  await page.getByRole('button', { name: 'Confirm Move' }).click();
  await expect.poll(() => seatWrites).toBe(1);
  test.info().annotations.push({ type: 'busy-room', description: `120-table seat move: ${Date.now() - moveStarted} ms to local fixture acknowledgment` });

  await page.goto(`${endpoint}/clock`);
  const addMinute = page.getByRole('button', { name: 'Add One Minute', exact: true });
  await expect(addMinute).toBeEnabled();
  const readsBeforeAdjustment = clockFloorReads;
  const clockStarted = Date.now();
  await addMinute.click();
  await expect.poll(() => clockWrites).toBe(1);
  await expect(addMinute).toBeEnabled();
  test.info().annotations.push({ type: 'busy-room', description: `Clock update: ${Date.now() - clockStarted} ms to controls re-enabled in local Chromium` });
  expect(liveClock).toBe(143);
  expect(clockFloorReads).toBe(readsBeforeAdjustment);
});
