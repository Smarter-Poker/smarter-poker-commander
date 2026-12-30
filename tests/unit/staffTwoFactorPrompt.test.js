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
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('../../src/lib/supabase', () => ({ supabase: { auth: {} } }));
vi.mock('../../src/lib/commander/commanderFetch', () => ({ commanderFetch: vi.fn() }));

const { default: StaffTwoFactorPrompt, shouldPrompt, declinePrompt, promptDay, isClubJaqkDemoPromptSession, PROMPT_KEY_PREFIX, DECLINED_METADATA_KEY } = await import('../../src/components/commander/security/StaffTwoFactorPrompt.jsx');

function memoryStore() {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), m };
}
function client({ userId = 'u1', verified = false, account = {}, failSave = false, failRead = false } = {}) {
  const user = () => userId ? { id: userId, user_metadata: { ...account } } : null;
  return {
    auth: {
      getSession: async () => ({ data: { session: userId ? { user: { id: userId, user_metadata: {} } } : null } }),
      getUser: vi.fn(async () => ({ data: { user: user() }, error: failRead ? new Error('offline') : null })),
      updateUser: vi.fn(async ({ data }) => {
        if (failSave) return { error: new Error('offline') };
        Object.assign(account, data);
        return { data: { user: user() }, error: null };
      }),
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

  it('No persists on the account and suppresses tomorrow on a fresh device, but not another account', async () => {
    const account = { unrelated: 'preserve' };
    const firstClient = client({ account });
    render(h(StaffTwoFactorPrompt, { client: firstClient, store: memoryStore(), now: NOW, role: async () => 'owner', pathname: '/commander/dashboard', delayMs: 0 }));
    fireEvent.click(await screen.findByRole('button', { name: 'No' }));
    await waitFor(() => expect(screen.queryByTestId('staff-two-factor-prompt')).toBeNull());
    expect(firstClient.auth.updateUser).toHaveBeenCalledTimes(1);
    expect(firstClient.auth.updateUser).toHaveBeenCalledWith({ data: { [DECLINED_METADATA_KEY]: 'u1' } });
    expect(account).toEqual({ unrelated: 'preserve', [DECLINED_METADATA_KEY]: 'u1' });
    const nextDay = () => new Date('2026-12-12T18:00:00Z');
    const fresh = { store: memoryStore(), now: nextDay, role: async () => 'owner', pathname: '/commander/dashboard' };
    expect((await shouldPrompt({ ...fresh, client: client({ account }) })).show).toBe(false);
    expect((await shouldPrompt({ ...fresh, client: client({ userId: 'u2' }) })).show).toBe(true);
  });

  it('ignores a dismissal marker belonging to a different account', async () => {
    const c = client({ userId: 'u2', account: { [DECLINED_METADATA_KEY]: 'u1' } });
    expect((await shouldPrompt({ client: c, store: memoryStore(), now: NOW, role: async () => 'cashier' })).show).toBe(true);
  });

  it('Later does not save an opt-out and prompts again the next Chicago day', async () => {
    const c = client();
    const store = memoryStore();
    const props = { client: c, store, now: NOW, role: async () => 'owner', pathname: '/commander/dashboard', delayMs: 0 };
    render(h(StaffTwoFactorPrompt, props));
    fireEvent.click(await screen.findByRole('button', { name: 'Later' }));
    expect(c.auth.updateUser).not.toHaveBeenCalled();
    expect((await shouldPrompt({ ...props, now: () => new Date('2026-12-12T18:00:00Z') })).show).toBe(true);
  });

  it('does not silently claim a permanent opt-out if saving fails', async () => {
    const c = client({ failSave: true });
    render(h(StaffTwoFactorPrompt, { client: c, store: memoryStore(), now: NOW, role: async () => 'owner', pathname: '/commander/dashboard', delayMs: 0 }));
    fireEvent.click(await screen.findByRole('button', { name: 'No' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Could Not Save Your Choice. Try Again.');
    expect(screen.getByRole('button', { name: 'No' }).disabled).toBe(false);
  });

  it('never writes the preference to a different signed-in account', async () => {
    const c = client({ userId: 'u2' });
    await expect(declinePrompt(c, 'u1')).rejects.toThrow();
    expect(c.auth.updateUser).not.toHaveBeenCalled();
  });

  it('does not nag when the authoritative account preference cannot be read', async () => {
    const c = client({ failRead: true });
    expect((await shouldPrompt({ client: c, store: memoryStore(), now: NOW, role: async () => 'owner' })).show).toBe(false);
  });

  it('a manual menu request still opens setup after the user declined', async () => {
    const c = client({ account: { [DECLINED_METADATA_KEY]: 'u1' } });
    const props = { client: c, store: memoryStore(), now: NOW, role: async () => 'cashier', pathname: '/commander/cashier', delayMs: 0 };
    const view = render(h(StaffTwoFactorPrompt, props));
    await tick();
    expect(screen.queryByTestId('staff-two-factor-prompt')).toBeNull();
    view.rerender(h(StaffTwoFactorPrompt, { ...props, openRequest: 1 }));
    expect(await screen.findByRole('dialog')).toBeTruthy();
    expect(c.auth.updateUser).not.toHaveBeenCalled();
  });

  it('manual-only host does not consume the daily reminder or perform an automatic auth read', async () => {
    const c = client();
    const store = memoryStore();
    const role = vi.fn(async () => 'owner');
    const props = { client: c, store, now: NOW, role, pathname: '/commander/waitlist/desk', delayMs: 0, reminderEnabled: false };
    const view = render(h(StaffTwoFactorPrompt, props));
    await tick();
    expect(c.auth.getUser).not.toHaveBeenCalled();
    expect(role).not.toHaveBeenCalled();
    expect(store.m.size).toBe(0);
    view.rerender(h(StaffTwoFactorPrompt, { ...props, openRequest: 1 }));
    expect(await screen.findByRole('dialog')).toBeTruthy();
    expect(store.m.size).toBe(0);
    expect(c.auth.updateUser).not.toHaveBeenCalled();
  });

  it('does not confirm permanent dismissal from an invalid or unacknowledged response', async () => {
    for (const response of [null, { data: [] }, { data: { user: null } }, { data: { user: { id: 'u1', user_metadata: {} } } }]) {
      const c = client();
      c.auth.updateUser.mockResolvedValueOnce(response);
      await expect(declinePrompt(c, 'u1')).rejects.toThrow('Two-Factor Reminder Preference Could Not Be Saved');
    }
  });

  it('a retry after a lost save response recognizes the already persisted choice without another write', async () => {
    const account = {};
    const c = client({ account });
    c.auth.updateUser.mockImplementationOnce(async ({ data }) => {
      Object.assign(account, data);
      throw new Error('lost response');
    });
    await expect(declinePrompt(c, 'u1')).rejects.toThrow();
    await expect(declinePrompt(c, 'u1')).resolves.toBeUndefined();
    expect(c.auth.updateUser).toHaveBeenCalledTimes(1);
    expect(account[DECLINED_METADATA_KEY]).toBe('u1');
  });

  it('suppresses the 2FA reminder ONLY on the Club JAQK test account while keeping it active for real club owners, managers, and cashiers', async () => {
    // 1. Demo cached staff session on venue 1996 never prompts and skips Auth calls
    const demoStore = memoryStore();
    demoStore.setItem('commander_staff', JSON.stringify({
      id: 'demo-staff',
      venue_id: 1996,
      role: 'manager',
      email: 'demo@clubjaqk.com',
      is_demo: true,
    }));
    const demoClient = client({ userId: 'demo-u1' });
    expect(isClubJaqkDemoPromptSession({ store: demoStore })).toBe(true);
    expect((await shouldPrompt({ client: demoClient, store: demoStore, now: NOW, role: async () => 'manager', pathname: '/commander/dashboard' })).show).toBe(false);
    expect(demoClient.auth.getUser).not.toHaveBeenCalled();

    // 2. Demo auth user metadata (`is_demo_sandbox: true` or `demo@clubjaqk.com`) suppresses prompt even with empty localStorage
    const metaDemoClient = client({ userId: 'demo-u2', account: { is_demo_sandbox: true } });
    expect((await shouldPrompt({ client: metaDemoClient, store: memoryStore(), now: NOW, role: async () => 'manager', pathname: '/commander/dashboard' })).show).toBe(false);

    // 3. Real Club JAQK owner (`daniel@bekavactrading.com`, role: 'owner' on venue 1996) STILL gets the 2FA reminder!
    const ownerStore = memoryStore();
    ownerStore.setItem('commander_staff', JSON.stringify({
      id: 'real-owner',
      venue_id: 1996,
      role: 'owner',
      email: 'daniel@bekavactrading.com',
    }));
    ownerStore.setItem('commander_demo_mode', 'jaqk'); // stale flag must never suppress real owner
    expect(isClubJaqkDemoPromptSession({ store: ownerStore })).toBe(false);
    expect((await shouldPrompt({ client: client({ userId: 'real-owner-uid' }), store: ownerStore, now: NOW, role: async () => 'owner', pathname: '/commander/dashboard' })).show).toBe(true);

    // 4. Real managers and cashiers on other Club Commander venues STILL get the 2FA reminder!
    const realManagerStore = memoryStore();
    realManagerStore.setItem('commander_staff', JSON.stringify({
      id: 'real-mgr',
      venue_id: 2045,
      role: 'manager',
      email: 'floor@texascardhouse.com',
    }));
    expect((await shouldPrompt({ client: client({ userId: 'real-mgr-uid' }), store: realManagerStore, now: NOW, role: async () => 'manager', pathname: '/commander/dashboard' })).show).toBe(true);
  });
});
