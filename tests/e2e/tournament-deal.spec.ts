/**
 * The Deal Calculator sends what the server records (2026-12-24). The screen
 * and the route once disagreed about the request, every deal was refused, and
 * no test crossed the gap. The server half is tests/unit/tournamentDealMoney.
 * Local app only; every API answer is a fixture.
 */
import { expect, test } from '@playwright/test';

const id = 'deal-fixture';
test.use({ serviceWorkers: 'block', video: 'off' });

test('the Director applies a deal in one request, and a finisher keeps their own share', async ({ context, page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin)) throw new Error('Local browser rehearsal only');
  await context.addInitScript(() => {
    const now = Date.now();
    localStorage.setItem('commander_staff', JSON.stringify({ id: 'fixture', venue_id: 990001, role: 'owner', auth_type: 'pin', pin_verified: true, sig: 'fixture-only', session_ts: now, expires_at: new Date(now + 864e5).toISOString() }));
    localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: 990001, tier: 'enterprise', status: 'active' }));
    localStorage.setItem('commander_venue', JSON.stringify({ id: 990001, name: 'Rehearsal Room', timezone: 'America/Chicago' }));
  });
  const players = [['a', 'Ana Lead', 50000], ['b', 'Ben Middle', 30000], ['c', 'Cy Short', 20000]] as const;
  let dealt = false;
  const writes: { method: string; body: any }[] = [];
  await context.routeWebSocket('**/*', (socket) => socket.close());
  await context.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.fulfill({ status: 204, body: '' });
    if (!url.pathname.startsWith('/api/')) return route.continue();
    let data: unknown = {};
    if (url.pathname.endsWith('/floor-view')) {
      data = { tournament: { id, name: 'Deal Event', status: 'running' }, stats: {},
        entries: players.map(([entry_id, player_name, current_chips]) => ({ entry_id, player_name, current_chips, status: 'seated' })) };
    } else if (url.pathname.endsWith('/payout') && request.method() !== 'GET') {
      writes.push({ method: request.method(), body: request.postDataJSON() });
      dealt = true;
      data = { updated: 3, deal_recorded: true, rounding_adjustments: [] };
    } else if (url.pathname.endsWith('/payout')) {
      // After the deal the chip leader busts third: Ana's 700 is hers at 3rd.
      const slot = (position: number, amount: number, entry_id: string | null, extra = {}) => ({ position, percentage: amount / 20, amount, entry_id, player_id: null, player_name: entry_id, ...extra });
      data = { prize_pool: 2000, total_entries: 10, denomination: 1, saved_for_first: dealt ? 200 : 0,
        final_payouts: dealt ? [{ entry_id: 'a', position: 1, amount: 700 }, { entry_id: 'b', position: 2, amount: 600 }, { entry_id: 'c', position: 3, amount: 500 }] : null,
        calculated_payouts: dealt
          ? [slot(1, 1000, 'b', { is_projected: true }), slot(2, 600, 'c', { is_projected: true }), slot(3, 400, 'a', { recorded_amount: 700 })]
          : [slot(1, 1000, 'a', { is_projected: true }), slot(2, 600, 'b', { is_projected: true }), slot(3, 400, 'c', { is_projected: true })] };
    } else if (url.pathname.endsWith(`/tournaments/${id}`)) {
      data = { tournament: { id, name: 'Deal Event', status: 'running', buyin_amount: 200, venue_id: 990001 } };
    } else if (url.pathname.endsWith('/entries')) {
      data = { entries: [] };
    }
    return route.fulfill({ json: { success: true, data } });
  });

  await page.goto(`/commander/td/${id}/payouts`);
  await page.getByRole('button', { name: 'ICM Deal', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Live ICM / Chip-Chop Deal Calculator' });
  await expect(dialog.getByText('3 Players Remaining')).toBeVisible();
  await dialog.getByRole('button', { name: '10%', exact: true }).click();
  await expect(dialog.getByText(/Paid To Whoever Wins/)).toBeVisible();
  await dialog.getByRole('button', { name: 'Apply Deal' }).click();
  await expect.poll(() => writes.length).toBe(1);

  const [{ method, body }] = writes;
  expect(method).toBe('PUT');
  expect(body).toMatchObject({ deal_only: true, deal: { mode: 'icm', saved_for_first: 200 } });
  expect(body.payouts.map((p: any) => p.entry_id)).toEqual(['a', 'b', 'c']);
  // The saved money is in nobody's share.
  expect(body.payouts.reduce((sum: number, p: any) => sum + p.amount, 0)).toBe(1800);

  await expect(dialog).toBeHidden();
  await expect(page.getByLabel('Payout Override For Position 3')).toHaveValue('700');
  await expect(page.getByLabel('Payout Override For Position 1')).toHaveValue('600');
  await expect(page.getByText(/\$200 Saved To Play For 1st Place/)).toBeVisible();
});
