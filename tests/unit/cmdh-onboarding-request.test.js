/**
 * Route audit 2026-12-10 (CMD-H, inherited from CMD-G): POST
 * /api/commander/onboarding/request needs no sign-in, mails the address it is
 * given and stored every free-text field unbounded; its only limit was in
 * memory per instance. Every field is now bounded and the durable limiter
 * bounds each network and each destination address (fail closed).
 * Pre-fix run: CMDH_PRE=<copy of the tree before this lane>.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, installPinLimiter } from './helpers/w2cHarness';
import { resetCmdh, routePath } from './helpers/cmdhHarness';

const sent = [];
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock(process.env.CMDH_PRE ? `${process.env.CMDH_PRE}/src/lib/commander/rateLimit` : '../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock(process.env.CMDH_PRE ? `${process.env.CMDH_PRE}/src/lib/commander/emailSender` : '../../src/lib/commander/emailSender', () => ({
  emailConfigured: () => true,
  sendCommanderEmail: vi.fn(async (m) => { sent.push(m.to); return { ok: true }; }),
}));

const { default: onboarding } = await import(routePath('pages/api/onboarding/request.js'));

let limiter;
beforeEach(() => {
  sent.length = 0;
  const db = resetCmdh({ commander_onboarding_leads: [] });
  limiter = installPinLimiter(db);
});

const lead = (extra = {}, ip = '198.51.100.30') => call(onboarding, {
  method: 'POST',
  headers: { 'x-forwarded-for': ip },
  body: { venueName: 'Lead Room', contactName: 'Lee', email: 'victim@example.invalid', phone: '7025550100', city: 'Reno', state: 'NV', tableCount: '6-10', ...extra },
});

describe('POST /api/onboarding/request', () => {
  it('restricted: 50,000 characters of notes is refused and nothing is mailed', async () => {
    const res = await lead({ notes: 'x'.repeat(50000) });
    expect(res.statusCode).toBe(400);
    expect(harness.db.tables.commander_onboarding_leads).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });
  it('restricted: one address is mailed at most twice a day, from any network', async () => {
    for (let i = 0; i < 4; i += 1) await lead({}, `198.51.100.${40 + i}`);
    expect(sent.filter((to) => to === 'victim@example.invalid')).toHaveLength(2);
  });
  it('restricted: when the limiter cannot answer, nothing is saved or sent', async () => {
    limiter.down = true;
    const res = await lead();
    expect(res.statusCode).toBe(503);
    expect(sent).toHaveLength(0);
  });
  it('allowed: an ordinary lead is saved and mailed to the lead and sales', async () => {
    const res = await lead();
    expect(res.statusCode).toBe(200);
    expect(harness.db.tables.commander_onboarding_leads).toHaveLength(1);
    expect(sent).toHaveLength(2);
  });
});
