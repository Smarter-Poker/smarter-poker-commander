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
// Needs Attention reads one combined endpoint (/api/commander/floor/attention)
// that returns every feed the caller may see, each as {rows} or {unavailable}.
const EMPTY = { calls: { rows: [] }, dealers: { rows: [] }, moves: { rows: [] }, tablets: { rows: [] }, clocks: { rows: [] } };

function stubFetch(feeds, { pending = false, status = 200 } = {}) {
  const fetch = vi.fn((url) => {
    if (pending) return new Promise(() => {});
    const path = String(url).split('/api/commander/')[1]?.split('?')[0];
    if (path !== 'floor/attention') return json({ success: false, error: 'Unknown' }, 404);
    if (status !== 200) return json({ success: false, error: 'Down' }, status);
    return json({ success: true, feeds, generated_at: new Date(now).toISOString() });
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
    stubFetch(EMPTY, { pending: true });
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
      dealers: { rows: [{ href: '/commander/dealer-rotation?tableId=t3&focus=assign-dealer', label: 'Table 3 Needs A Dealer', detail: '1/2 NLH', rank: 1 }] },
      calls: { rows: [{ href: '/commander/floor-calls?callId=c1', label: 'Table 7 · Urgent Chip Fill', detail: 'Unclaimed · 4 min', rank: 0, since: now - 4 * 60000 }] },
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
    const fetch = stubFetch({ ...EMPTY, moves: { unavailable: true } });
    render(h(FloorAttention, { staff, tier: 'club' }));
    expect(await screen.findByText(/Must-Move Transfers Unavailable\./)).toBeTruthy();
    // An unavailable feed is never reported as "nothing outstanding".
    expect(screen.queryByText('No Outstanding Alerts.')).toBeNull();
    const before = fetch.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(fetch.mock.calls.length).toBeGreaterThan(before));
  });

  it('reports every feed it shows as unavailable when the combined read fails', async () => {
    stubFetch(EMPTY, { status: 503 });
    render(h(FloorAttention, { staff, tier: 'club' }));
    expect(await screen.findByText(/Floor Calls.*Unavailable\./)).toBeTruthy();
    expect(screen.queryByText('No Outstanding Alerts.')).toBeNull();
  });
});
