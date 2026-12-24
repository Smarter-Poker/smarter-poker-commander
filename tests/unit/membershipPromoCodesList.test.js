// @vitest-environment jsdom
/**
 * The Membership Plans page lists the codes its API returns (2026-12-18).
 * GET /api/memberships/promo-codes answers `data` as a list, and apiData()
 * gives {} for a list, so the page always said "No Promo Codes Yet".
 */
import { afterEach, expect, it, vi } from 'vitest';
import * as React from 'react';
import { cleanup, render, screen } from '@testing-library/react';

globalThis.React = React;
vi.mock('next/link', () => ({ default: ({ children }) => children }));
vi.mock('../../src/lib/commander/commanderFetch', () => ({
  commanderFetch: async (url) => new Response(JSON.stringify({
    success: true,
    data: url.includes('promo-codes')
      ? [{ id: 'p1', code: 'WELCOME', kind: 'percent', value: 20, is_active: true, redemptions: 0, discount_total: 0 }]
      : { soon: [], grace: [], grace_hours: 48 },
  }), { status: 200, headers: { 'content-type': 'application/json' } }),
}));
const { default: MembershipLifecycleAdmin } = await import('../../src/components/commander/members/MembershipLifecycleAdmin.jsx');
afterEach(cleanup);

it('shows a promo code the API returned', async () => {
  render(React.createElement(MembershipLifecycleAdmin, { venueId: 990001, plans: [], canManage: true }));
  expect(await screen.findByText('WELCOME')).toBeTruthy();
  expect(screen.queryByText('No Promo Codes Yet')).toBeNull();
});
