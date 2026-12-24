// @vitest-environment jsdom
/**
 * A comp saved offline and then pressed again is one comp (2026-12-23). The page
 * made a key per PIN window, so the press and the queue each posted it.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const server = vi.hoisted(() => ({ calls: [], down: false }));
vi.mock('../../src/lib/commander/commanderFetch', () => ({
  commanderFetch: async (url, init = {}) => {
    server.calls.push({ url, key: init.headers['Idempotency-Key'] || JSON.parse(init.body).idempotency_key });
    if (server.down) throw new TypeError('Failed to fetch');
    const body = { success: true, data: { new_balance: 5 } };
    return { ok: true, status: 200, headers: new Map(), json: async () => body, text: async () => JSON.stringify(body) };
  },
}));
vi.mock('../../src/lib/commander/scanFeedback', () => ({ playScanTone: () => {}, recordScanTelemetry: () => {} }));
const { sendCompRequest } = await import('../../src/lib/commander/compRequest');
const { listPendingActions, retryPendingAction } = await import('../../src/lib/commander/offlineActionQueue');
const { default: CompQuickRedeemBar } = await import('../../src/components/commander/comps/CompQuickRedeemBar');

const redeem = (amount = 10, extra = {}) => sendCompRequest({
  venueId: 12, url: '/api/commander/comps/redeem', headers: { 'x-staff-override': 'signed' }, offlineLabel: `Redeem $${amount}`,
  body: { venue_id: 12, member_id: 'm1', amount, redemption_type: 'food_beverage', ...extra },
});
beforeEach(() => { server.calls.length = 0; server.down = false; localStorage.clear(); });

describe('one key per comp', () => {
  it('Try Again after Saved Offline sends the queued key and takes the queued copy away', async () => {
    server.down = true;
    expect((await redeem()).savedOffline).toBe(true);
    expect(listPendingActions(12)).toHaveLength(1);
    server.down = false;
    // Approved by someone else this time: still the same comp.
    expect((await redeem(10, { authorized_by: 'Another Manager' })).ok).toBe(true);
    expect(server.calls[1].key).toBe(server.calls[0].key);
    expect(listPendingActions(12)).toHaveLength(0);
  });

  it('once the queue has sent it, the same comp given again is a new one', async () => {
    server.down = true;
    await redeem(12);
    server.down = false;
    await retryPendingAction(12, listPendingActions(12)[0].id);
    await redeem(12);
    expect(server.calls[1].key).toBe(server.calls[0].key);
    expect(server.calls[2].key).not.toBe(server.calls[0].key);
  });

  it('the quick bar repeats its key after a lost answer and makes a new one after a success', async () => {
    render(createElement(CompQuickRedeemBar, { venueId: 12, member: { id: 'm9', first_name: 'Pat', comp_balance: 100 } }));
    const tap = async (n) => {
      await waitFor(() => expect(screen.getByRole('button', { name: /\$10 Food/ }).disabled).toBe(false));
      fireEvent.click(screen.getByRole('button', { name: /\$10 Food/ }));
      await waitFor(() => expect(server.calls).toHaveLength(n));
    };
    server.down = true;
    await tap(1);
    server.down = false;
    await tap(2);
    await tap(3);
    expect(server.calls[1].key).toBe(server.calls[0].key);
    expect(server.calls[2].key).not.toBe(server.calls[0].key);
  });
});
