/**
 * LAW (2026-12-19): Club Commander's Vercel deployment holds no Twilio
 * credentials of its own; it sends texts via World Hub's signed
 * `/api/internal/commander-sms` relay using `SUPABASE_JWT_SECRET`.
 *
 * Every Commander SMS sender and configuration status endpoint must work
 * through the relay when `TWILIO_*` env vars are absent:
 *   1. Waitlist seat calls (`src/lib/commander/waitlistCallDelivery.js`)
 *   2. Urgent floor call SMS escalation (`src/lib/commander/floorCallAlerts.js`)
 *   3. Freeroll SMS notifications (`src/lib/commander/freerollDelivery.js`)
 *   4. Staff schedule broadcast (`pages/api/schedule/broadcast.js`)
 *   5. Room settings status + test SMS (`pages/api/settings.js`)
 *   6. System info SMS health check (`pages/api/system-info.js`)
 *   7. Go-Live readiness `texts` check (`pages/api/readiness.js`)
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { harness, call, installPinLimiter, staffHeader, staffRow } from './helpers/w2cHarness';
import { createRelayStub, RELAY_URL } from './helpers/smsRelayStub';

// A fresh relay stub and fetch spy per test (Phase 6 P6-02). One module-level
// stub was shared by every test, so a request still in flight from an earlier
// test (one that had timed out while cold-importing its route) landed in the
// next test's relay after its reset: settings test_sms then read sid SM2.
let relay;
let fetchSpy;

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/emailSender', () => ({ emailConfigured: () => false, sendCommanderEmail: vi.fn() }));
vi.mock('../../src/lib/commander/webPushSender', () => ({ isWebPushConfigured: () => false, sendWebPushToPlayer: vi.fn() }));
vi.mock('../../src/lib/commander/audit', async (importOriginal) => ({
  ...(await importOriginal()),
  logAction: vi.fn(async () => null),
}));

const MANAGER = staffRow('relay-mgr', 12, 'manager');
const FLOOR = staffRow('relay-floor', 12, 'floor', { phone: '+12025550108' });

function stubRelayOnlyEnv() {
  vi.stubEnv('TWILIO_ACCOUNT_SID', '');
  vi.stubEnv('TWILIO_AUTH_TOKEN', '');
  vi.stubEnv('TWILIO_PHONE_NUMBER', '');
  vi.stubEnv('TWILIO_MESSAGING_SERVICE_SID', '');
  vi.stubEnv('SUPABASE_JWT_SECRET', 'relay-test-secret');
  vi.stubEnv('COMMANDER_SMS_RELAY_URL', RELAY_URL);
}

// Every module under test is imported once here, never inside a test body:
// cold transforms of the broadcast and settings routes took 15-40 s under
// load and blew the per-test timeout. The hook has its own explicit timeout.
const MODULE_IMPORT_TIMEOUT_MS = 180_000;
const mod = {};
beforeAll(async () => {
  mod.waitlistCallDelivery = await import('../../src/lib/commander/waitlistCallDelivery');
  mod.floorCallAlerts = await import('../../src/lib/commander/floorCallAlerts');
  mod.freerollDelivery = await import('../../src/lib/commander/freerollDelivery');
  mod.broadcast = (await import('../../pages/api/schedule/broadcast')).default;
  mod.settings = (await import('../../pages/api/settings')).default;
  mod.systemInfo = (await import('../../pages/api/system-info')).default;
  mod.readiness = (await import('../../pages/api/readiness')).default;
}, MODULE_IMPORT_TIMEOUT_MS);

beforeEach(() => {
  relay = createRelayStub();
  fetchSpy = vi.fn(relay.fetch);
  vi.stubGlobal('fetch', fetchSpy);
  stubRelayOnlyEnv();
  harness.reset({
    commander_staff: [MANAGER, FLOOR],
    commander_staff_shifts: [{
      id: 'shift-relay-1',
      venue_id: 12,
      staff_id: FLOOR.id,
      shift_date: '2026-12-19',
      start_time: '14:00',
      end_time: '22:00',
    }],
    poker_venues: [{ id: 12, name: 'Relay Poker Club', timezone: 'America/Chicago' }],
    commander_venue_settings: [{ venue_id: 12, sms_notifications_enabled: true }],
    commander_notifications: [],
    commander_tables: [{ id: 't1', venue_id: 12 }],
    commander_game_types: [{ id: 'g1', venue_id: 12 }],
    commander_day_closes: [{ id: 'dc1', venue_id: 12 }],
    commander_table_displays: [],
    commander_print_jobs: [],
    commander_waitlist: [],
    commander_floor_calls: [],
    commander_games: [],
  });
  installPinLimiter(harness.db);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('LAW: all Club Commander SMS paths work via World Hub signed Twilio relay', () => {
  it('seat calls send via relay and persist message_sid, and lost relay responses stay unknown', async () => {
    const { recordSeatSms } = mod.waitlistCallDelivery;
    const entry = {
      id: 'wl-relay-1',
      venue_id: 12,
      call_count: 1,
      status: 'called',
      player_phone: '(202) 555-0108',
      last_called_at: '2026-12-19T18:00:00.000Z',
    };

    const outcome = await recordSeatSms(harness.client(), entry, { enabled: true, message: 'Your seat is ready at Table 4' });
    expect(outcome).toBe('sent');
    expect(relay.texts).toHaveLength(1);
    expect(relay.texts[0]).toEqual({ to: '+12025550108', body: 'Your seat is ready at Table 4' });
    expect(harness.db.tables.commander_notifications[0]).toMatchObject({
      status: 'sent',
      metadata: { sms_outcome: 'sent', message_sid: 'SM1', retryable: false },
    });

    fetchSpy.mockRejectedValueOnce(new Error('network reset'));
    const lost = await recordSeatSms(harness.client(), { ...entry, id: 'wl-relay-2' }, { enabled: true, message: 'Seat ready' });
    expect(lost).toBe('unknown');
  });

  it('floorCallAlerts recognizes relay configuration as Twilio SMS configured', async () => {
    const { isTwilioSmsConfigured } = mod.floorCallAlerts;
    expect(isTwilioSmsConfigured({ SUPABASE_JWT_SECRET: 'relay-test-secret' })).toBe(true);
    expect(isTwilioSmsConfigured({})).toBe(false);
  });

  it('freerollDelivery sends SMS through the World Hub relay when TWILIO_* vars are absent', async () => {
    const { deliverFreerollNotifications } = mod.freerollDelivery;
    const res = await deliverFreerollNotifications(
      harness.client(),
      [{
        venue_id: 12,
        player_id: 'p-1',
        notification_type: 'freeroll_qualified',
        title: 'Sunday Freeroll',
        message: 'You qualified for Sunday Freeroll!',
        channel: 'in_app',
        status: 'sent',
        metadata: { freeroll_id: 'fr-1', player_phone: '+12025550108' },
      }],
      // Use noon in the fixture venue so the quiet-hours rule cannot mask the relay.
      { smsEnabled: true, fetchImpl: fetchSpy, nowDate: new Date('2026-12-20T18:00:00Z') },
    );
    expect(res.smsSentCount).toBe(1);
    expect(relay.texts).toHaveLength(1);
    expect(relay.texts[0].to).toBe('+12025550108');
  });

  it('schedule broadcast sends staff schedule SMS via the World Hub relay', async () => {
    const broadcast = mod.broadcast;
    const res = await call(broadcast, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: { venue_id: 12, week_start: '2026-12-19', channel: 'sms' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.data).toMatchObject({ notified_staff: 1, sent_sms: 1, failed: 0 });
    expect(relay.texts).toHaveLength(1);
    expect(relay.texts[0].to).toBe('+12025550108');
  });

  it('settings GET reports twilio_configured=true and POST test_sms sends via relay', async () => {
    const settingsHandler = mod.settings;
    const headers = await staffHeader(MANAGER);
    const getRes = await call(settingsHandler, { method: 'GET', headers });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.body.data.twilio_configured).toBe(true);

    const postRes = await call(settingsHandler, {
      method: 'POST',
      headers,
      body: { action: 'test_sms', phone: '(202) 555-0108' },
    });
    expect(postRes.statusCode).toBe(200);
    expect(postRes.body.data).toMatchObject({ sid: 'SM1', to: '+12025550108' });
    expect(relay.texts).toHaveLength(1);
  });

  it('system-info reports sms_provider healthy and readiness reports texts ok=true with relay config', async () => {
    const sysInfo = mod.systemInfo;
    const readiness = mod.readiness;
    const headers = await staffHeader(MANAGER);

    const sysRes = await call(sysInfo, { method: 'GET', headers });
    expect(sysRes.statusCode).toBe(200);
    expect(sysRes.body.data.health.sms_provider).toMatchObject({ status: 'healthy', detail: 'Twilio Configured' });

    const readyRes = await call(readiness, { method: 'GET', headers, query: { venue_id: '12' } });
    expect(readyRes.statusCode).toBe(200);
    const textsItem = readyRes.body.data.items.find((i) => i.key === 'texts');
    expect(textsItem).toMatchObject({ ok: true });
  });

  it('anti-regression: zero Prelude references and zero direct-only TWILIO_ACCOUNT_SID bypasses anywhere in pages/ or src/', () => {
    const root = path.resolve(__dirname, '../..');
    const files = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(js|jsx|mjs|cjs|ts|tsx)$/.test(entry.name)) files.push(full);
      }
    };
    walk(path.join(root, 'pages'));
    walk(path.join(root, 'src'));

    const preludeHits = [];
    const directOnlyBypassHits = [];
    for (const file of files) {
      const rel = path.relative(root, file);
      const src = fs.readFileSync(file, 'utf8');
      if (/\bPRELUDE_API_KEY\b|\bPRELUDE_WEBHOOK_PUBLIC_KEY\b|api\.prelude\.dev|prelude\.so/i.test(src)) {
        preludeHits.push(rel);
      }
      if (src.includes('TWILIO_ACCOUNT_SID')) {
        const supportsRelay = /\bsmsTransport\b|\bsmsInviteTransport\b|\bisTwilioConfigured\b/.test(src);
        if (!supportsRelay) {
          directOnlyBypassHits.push(rel);
        }
      }
    }
    expect(preludeHits).toEqual([]);
    expect(directOnlyBypassHits).toEqual([]);

    const verifySrc = fs.readFileSync(path.join(root, 'pages/api/verify-sms.js'), 'utf8');
    expect(verifySrc).toContain("'twilio_account_unavailable'");

    const promoteSrc = fs.readFileSync(path.join(root, 'pages/api/tournaments/[id]/entries/[entryId]/promote.js'), 'utf8');
    expect(promoteSrc).toContain('await tellPlayerTheirSeat(');
    const noticeSrc = fs.readFileSync(path.join(root, 'src/lib/commander/playerSeatNotice.js'), 'utf8');
    expect(noticeSrc).toContain('await sendSeatNotification(');
    expect(noticeSrc).not.toMatch(/\(async \(\) => \{[\s\S]*?sendSeatNotification/);

    const twilioSrc = fs.readFileSync(path.join(root, 'vendor/commander-shared/src/lib/commander/twilio.js'), 'utf8');
    expect(twilioSrc).toContain('`${base}/api/webhooks/twilio-status`');
    expect(twilioSrc).not.toContain('`${base}/api/webhooks/twilio/sms-status`');
  });
});
