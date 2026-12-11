// @vitest-environment jsdom
// Render tests for the Needs Attention panel (2026-12-11, floor resilience).
// Only the realtime subscription is replaced; every request goes through the
// real commanderFetch to a stubbed window.fetch.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement as h } from 'react';
import { cleanup, render, screen, waitFor, fireEvent } from '@testing-library/react';

vi.mock('../../src/lib/commander/useCommanderSync', () => ({
  useCommanderSync: () => {},
  broadcastChange: () => {},
  default: () => {},
}));

const { default: FloorAttention } = await import('../../src/components/commander/floor/FloorAttention.jsx');

const staff = { id: 'staff-1', venue_id: 'v1', role: 'owner' };
const json = (body, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));
const now = Date.now();
const EMPTY = {
  'floor-calls': { success: true, data: [] },
  'dealers/push-string': { success: true, data: { string_slots: [] } },
  'games/must-move-status': { success: true, data: { move_alerts: [] } },
  'displays/status': { success: true, data: [] },
  tables: { success: true, data: [] },
};

function stubFetch(feeds, pending = false) {
  const fetch = vi.fn((url) => {
    if (pending) return new Promise(() => {});
    const path = String(url).split('/api/commander/')[1]?.split('?')[0];
    const body = feeds[path];
    if (body === 'down') return json({ success: false, error: 'Down' }, 503);
    return json(body ?? { success: false, error: 'Unknown' }, body ? 200 : 404);
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

beforeEach(() => {
  localStorage.setItem('commander_staff', JSON.stringify(staff));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('FloorAttention renders', () => {
  it('shows the checking state while the feeds load', () => {
    stubFetch(EMPTY, true);
    render(h(FloorAttention, { staff, tier: 'club' }));
    expect(screen.getByRole('region', { name: 'Needs Attention' })).toBeTruthy();
    expect(screen.getByText('Checking The Floor…')).toBeTruthy();
  });

  it('says there is nothing outstanding when every feed is empty', async () => {
    stubFetch(EMPTY);
    render(h(FloorAttention, { staff, tier: 'club' }));
    expect(await screen.findByText('No Outstanding Alerts.')).toBeTruthy();
    expect(screen.queryByText(/Unavailable/)).toBeNull();
  });

  it('lists rows with links, most urgent first', async () => {
    stubFetch({
      ...EMPTY,
      'floor-calls': { success: true, data: [{ id: 'c1', status: 'pending', priority: 'urgent', reason: 'chip_fill', table_number: 7, created_at: new Date(now - 4 * 60000).toISOString() }] },
      'dealers/push-string': { success: true, data: { string_slots: [{ table_id: 't3', table_number: 3, game_label: '1/2 NLH' }] } },
    });
    render(h(FloorAttention, { staff, tier: 'club' }));
    const first = await screen.findByText('Table 7 · Urgent Chip Fill');
    const links = screen.getAllByRole('link');
    expect(links[0].getAttribute('href')).toBe('/commander/floor-calls?callId=c1');
    expect(first.closest('a')).toBe(links[0]);
    expect(screen.getByText('Table 3 Needs A Dealer')).toBeTruthy();
    expect(screen.queryByText('No Outstanding Alerts.')).toBeNull();
  });

  it('names one unavailable feed with a Retry that reads again', async () => {
    const fetch = stubFetch({ ...EMPTY, 'games/must-move-status': 'down' });
    render(h(FloorAttention, { staff, tier: 'club' }));
    expect(await screen.findByText(/Must-Move Transfers Unavailable\./)).toBeTruthy();
    // An unavailable feed is never reported as "nothing outstanding".
    expect(screen.queryByText('No Outstanding Alerts.')).toBeNull();
    const before = fetch.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(fetch.mock.calls.length).toBeGreaterThan(before));
  });
});
