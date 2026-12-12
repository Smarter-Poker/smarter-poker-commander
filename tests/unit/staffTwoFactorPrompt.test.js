// @vitest-environment jsdom
/**
 * "Protect Your Club: Turn On Two-Factor" (2026-12-11, security wave 2).
 *
 * An owner, manager or cashier with no verified authenticator sees the prompt
 * once per Chicago day; Turn On opens the enrolment dialog; Later hides it.
 * A dealer, an enrolled account, a signed-out (PIN-only) device, the sign-in
 * page and a second open the same day see nothing. Fails before this change:
 * the component did not exist.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement as h } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('../../src/lib/supabase', () => ({ supabase: { auth: {} } }));
vi.mock('../../src/lib/commander/commanderFetch', () => ({ commanderFetch: vi.fn() }));

const { default: StaffTwoFactorPrompt, shouldPrompt, promptDay, PROMPT_KEY_PREFIX } = await import('../../src/components/commander/security/StaffTwoFactorPrompt.jsx');

function memoryStore() {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), m };
}
function client({ userId = 'u1', verified = false } = {}) {
  return {
    auth: {
      getSession: async () => ({ data: { session: userId ? { user: { id: userId } } : null } }),
      mfa: {
        listFactors: async () => ({ data: { all: verified ? [{ id: 'f', factor_type: 'totp', status: 'verified' }] : [] }, error: null }),
        enroll: async () => ({ data: { id: 'f-new', totp: { qr_code: '<svg/>', secret: 'ABCDEFGHIJKLMNOP' } }, error: null }),
        unenroll: async () => ({ data: {}, error: null }),
        challenge: vi.fn(),
        verify: vi.fn(),
      },
    },
  };
}
const NOW = () => new Date('2026-12-11T18:00:00Z');
const tick = () => new Promise((r) => setTimeout(r, 20));
afterEach(cleanup);

describe('StaffTwoFactorPrompt', () => {
  it('the day is Chicago\'s', () => {
    expect(promptDay(new Date('2026-12-12T03:00:00Z'))).toBe('2026-12-11');
  });

  it('an unenrolled owner sees it once per day; Turn On opens the enrolment dialog', async () => {
    const store = memoryStore();
    const props = { client: client(), store, now: NOW, role: async () => 'owner', pathname: '/commander/dashboard', delayMs: 0 };
    render(h(StaffTwoFactorPrompt, props));
    expect(await screen.findByText('Protect Your Club: Turn On Two-Factor')).toBeTruthy();
    expect(store.m.get(`${PROMPT_KEY_PREFIX}u1`)).toBe('2026-12-11');
    fireEvent.click(screen.getByRole('button', { name: 'Turn On' }));
    expect(screen.queryByText('Protect Your Club: Turn On Two-Factor')).toBeNull();
    expect(await screen.findByRole('dialog')).toBeTruthy();
    cleanup();
    render(h(StaffTwoFactorPrompt, props));
    await tick();
    expect(screen.queryByText('Protect Your Club: Turn On Two-Factor')).toBeNull();
  });

  it('Later hides it; managers and cashiers are prompted too', async () => {
    render(h(StaffTwoFactorPrompt, { client: client(), store: memoryStore(), now: NOW, role: async () => 'cashier', pathname: '/commander/cashier', delayMs: 0 }));
    fireEvent.click(await screen.findByRole('button', { name: 'Later' }));
    expect(screen.queryByText('Protect Your Club: Turn On Two-Factor')).toBeNull();
    expect((await shouldPrompt({ client: client(), store: memoryStore(), now: NOW, role: async () => 'manager', pathname: '/commander/staff' })).show).toBe(true);
  });

  it('waits for the page to settle: unmounted before the delay, nothing is asked', async () => {
    const role = vi.fn(async () => 'owner');
    const c = client();
    const getSession = vi.spyOn(c.auth, 'getSession');
    const view = render(h(StaffTwoFactorPrompt, { client: c, store: memoryStore(), now: NOW, role, pathname: '/commander/dashboard', delayMs: 50 }));
    view.unmount();
    await new Promise((r) => setTimeout(r, 120));
    expect(getSession).not.toHaveBeenCalled();
    expect(role).not.toHaveBeenCalled();
  });

  it('a dealer, an enrolled account, a signed-out device and the sign-in page see nothing', async () => {
    const role = vi.fn(async () => 'owner');
    const cases = [
      { client: client(), role: async () => 'dealer', pathname: '/commander/floor' },
      { client: client({ verified: true }), role, pathname: '/commander/floor' },
      { client: client({ userId: null }), role, pathname: '/commander/floor' },
      { client: client(), role, pathname: '/commander/login' },
    ];
    for (const c of cases) {
      expect((await shouldPrompt({ ...c, store: memoryStore(), now: NOW })).show).toBe(false);
    }
    expect(role).not.toHaveBeenCalled();
  });
});
