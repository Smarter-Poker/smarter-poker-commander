// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const auth = vi.hoisted(() => ({ callback: null, unsubscribe: vi.fn() }));
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    auth: {
      onAuthStateChange: (callback) => {
        auth.callback = callback;
        return { data: { subscription: { unsubscribe: auth.unsubscribe } } };
      },
    },
  },
}));

import DigitalCustomerReceipts from '../../src/components/commander/player/DigitalCustomerReceipts';

const venues = [
  { venue: { id: 42, name: 'Player Cardroom' }, membership: { id: 'linked-member' } },
  { venue: { id: 43, name: 'Second Cardroom' }, membership: { id: 'second-member' } },
  { venue: { id: 44, name: 'Comps Only' }, membership: null },
];
const customerFixture = {
  reference: '1234ABCD', type: 'cash_out', amount: 42.15,
  payment_method: 'card', issued_at: '2026-12-13T12:00:00.000Z', voided: false,
};
const response = {
  ok: true,
  json: async () => ({ success: true, data: { receipts: [customerFixture] } }),
};

function show(fetchImpl) {
  vi.stubGlobal('fetch', fetchImpl);
  render(React.createElement(DigitalCustomerReceipts, {
    venues,
    userId: 'verified-user',
    resolvePlayerToken: async () => 'player-token',
  }));
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('digital customer receipts panel', () => {
  it('only reads history on request, and clears receipts when changing rooms', async () => {
    const fetchMock = vi.fn(async () => response);
    show(fetchMock);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.queryByRole('option', { name: 'Comps Only' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'View Receipts' }));
    expect(await screen.findByText('CUSTOMER COPY')).toBeTruthy();
    expect(screen.getByText('$42.15')).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith('/api/commander/player/my-receipts?venue_id=42', expect.objectContaining({
      cache: 'no-store', headers: { Authorization: 'Bearer player-token' },
    }));
    fireEvent.change(screen.getByLabelText('Poker Room'), { target: { value: '43' } });
    expect(screen.queryByText('$42.15')).toBeNull();
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('ignores an in-flight response after the account changes', async () => {
    let resolveFetch;
    const fetchMock = vi.fn(() => new Promise((resolve) => { resolveFetch = resolve; }));
    show(fetchMock);
    fireEvent.click(screen.getByRole('button', { name: 'View Receipts' }));
    await act(async () => {});
    const { signal } = fetchMock.mock.calls[0][1];
    await act(async () => {
      auth.callback('SIGNED_IN', { user: { id: 'different-user' } });
      resolveFetch(response);
    });
    expect(signal.aborted).toBe(true);
    expect(screen.queryByText('CUSTOMER COPY')).toBeNull();
    expect(screen.queryByRole('button', { name: 'View Receipts' })).toBeNull();
  });
});
