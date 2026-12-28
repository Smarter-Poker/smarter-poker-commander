/**
 * Commander Phase-4 Lane A Verification Suite:
 *   - P4-01: X-Probe-Ticket Auth & cron_execution_log Telemetry on telemetry-retention & credential-expiry-watch
 *   - P4-02: 100% API Supabase Server Client Migration (641/641 routes, zero direct @supabase/supabase-js in pages/api/**)
 *   - P4-03: 100% Public API Rate-Limit Closure (pages/api/checkin/self.js & pages/api/webhooks/twilio/status.js)
 *   - P4-05: Server-Side fireServerVenuePulse Across 6 External/Player/RFID Routes & Adaptive Poll Backoff
 *   - P4-07: Real .js Strict Null/Type Enforcement (allowJs: true, checkJs: true in tsconfig.strict.json >= 16 modules)
 *   - P4-08: Monolith Dynamic-Split Wave on td/[tournamentId]/clock.js, tournaments/[id]/clock-display.js, and kiosk.js
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..', '..');
const readRepo = (rel) => readFileSync(join(ROOT, rel), 'utf8');

const pulseSpies = {
  calls: [],
  allowRateLimit: true,
};

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => harness.client(),
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => harness.client(),
}));

vi.mock('../../src/lib/apiErrorHandler', () => ({
  reportApiError: vi.fn(),
}));

vi.mock('../../src/lib/commander/venueRealtimePulse', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    fireServerVenuePulse: vi.fn((venueId, entities, opts) => {
      pulseSpies.calls.push({
        venueId,
        entities: Array.isArray(entities) ? [...entities] : [entities],
        opts: opts || {},
      });
      return Promise.resolve({ ok: true, count: Array.isArray(entities) ? entities.length : 1 });
    }),
  };
});

vi.mock('../../src/lib/apiRateLimit', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    applyRateLimit: (req, res, opts = {}, rateLimitFn) => {
      if (!pulseSpies.allowRateLimit) {
        res.setHeader('Retry-After', '60');
        res.status(429).json({
          success: false,
          error: 'Too Many Requests',
          message: 'Rate Limit Exceeded. Please Try Again Later.',
          retryAfter: 60,
        });
        return false;
      }
      return actual.applyRateLimit(req, res, opts, rateLimitFn);
    },
  };
});

import { mintProbeTicket } from '../../src/lib/probe/ticket.js';
import { computeAdaptivePollIntervalMs } from '../../src/lib/commander/pulsePollBackoff.js';
import telemetryRetentionHandler, {
  CRON_JOB_NAME as RETENTION_JOB_NAME,
  verifyInternalBearer,
  verifyTelemetryRetentionAuth,
} from '../../pages/api/internal/telemetry-retention.js';
import credentialExpiryWatchHandler, {
  CRON_JOB_NAME as WATCHDOG_JOB_NAME,
  checkInternalBearer,
} from '../../pages/api/internal/credential-expiry-watch.js';
import ssoExchangeHandler from '../../pages/api/auth/sso-exchange.js';
import selfCheckinHandler from '../../pages/api/checkin/self.js';
import twilioStatusHandler from '../../pages/api/webhooks/twilio/status.js';
import waitlistCheckinHandler from '../../pages/api/waitlist/checkin.js';
import waitlistSelfActionHandler from '../../pages/api/waitlist/[id]/self-action.js';
import rfidHandIngestHandler from '../../pages/api/public/rfid-hand-ingest.js';
import dinnerPreordersHandler from '../../pages/api/tournaments/[id]/dinner-preorders.js';
import { signWaitlistSelfToken } from '../../src/lib/commander/auth.js';
import TdClockFinalHandsPanel from '../../src/components/commander/td/TdClockFinalHandsPanel.jsx';
import ClockDisplaySecondaryViews from '../../src/components/commander/displays/ClockDisplaySecondaryViews.jsx';
import KioskSecondaryFlowPanels from '../../src/components/commander/kiosk/KioskSecondaryFlowPanels.jsx';

function walkFiles(dir, extRe = /\.(js|jsx|ts|tsx|mjs)$/, out = []) {
  if (!existsSync(dir)) return out;
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === 'node_modules' || ent.name === '.next' || ent.name.startsWith('.')) continue;
    const full = join(dir, ent.name);
    if (ent.isDirectory()) walkFiles(full, extRe, out);
    else if (extRe.test(ent.name)) out.push(full);
  }
  return out;
}

function signTwilioWebhook(authToken, url, params) {
  const sortedKeys = Object.keys(params || {}).sort();
  const paramString = sortedKeys.reduce((acc, k) => acc + k + String(params[k] ?? ''), '');
  return crypto
    .createHmac('sha1', authToken)
    .update(Buffer.from(url + paramString, 'utf8'))
    .digest('base64');
}

beforeEach(() => {
  pulseSpies.calls.length = 0;
  pulseSpies.allowRateLimit = true;
  harness.reset({});
});

describe('1. P4-01: X-Probe-Ticket Auth & cron_execution_log Telemetry', () => {
  it('authorizes telemetry-retention via X-Probe-Ticket or Bearer CRON_SECRET, rejects invalid tickets, and logs cron_execution_log rows', async () => {
    const prevJwt = process.env.SUPABASE_JWT_SECRET;
    const prevCron = process.env.CRON_SECRET;
    const prevInternal = process.env.INTERNAL_API_KEY;

    try {
      delete process.env.SUPABASE_JWT_SECRET;
      delete process.env.CRON_SECRET;
      delete process.env.INTERNAL_API_KEY;

      // 503 when neither secret is configured
      const unconf = await call(telemetryRetentionHandler, { method: 'POST' });
      expect(unconf.statusCode).toBe(503);
      expect(verifyInternalBearer({ headers: {} }, {}).status).toBe(503);

      // Configure SUPABASE_JWT_SECRET only (matches Vercel Commander hub-relay deployment)
      const jwtSecret = 'test-supabase-jwt-secret-for-probe-ticket-p4';
      process.env.SUPABASE_JWT_SECRET = jwtSecret;

      // Missing ticket with SUPABASE_JWT_SECRET configured -> 401 (never 503 or open)
      const missingTicket = await call(telemetryRetentionHandler, { method: 'GET' });
      expect(missingTicket.statusCode).toBe(401);

      // Expired ticket -> 401
      const expiredTicket = mintProbeTicket(jwtSecret, Date.now() - 10 * 60 * 1000);
      const expiredRes = await call(telemetryRetentionHandler, {
        method: 'POST',
        headers: { 'x-probe-ticket': expiredTicket },
      });
      expect(expiredRes.statusCode).toBe(401);

      // Valid X-Probe-Ticket -> 200 + writes cron_execution_log row
      harness.reset({ cron_execution_log: [] });
      harness.db.rpcHandlers.commander_prune_ephemeral_telemetry = () => ({
        data: {
          system_health_deleted: 42,
          print_jobs_deleted: 18,
          rate_limits_deleted: 95,
          audit_logs_archived: 7,
        },
        error: null,
      });

      const validTicket = mintProbeTicket(jwtSecret);
      expect(verifyTelemetryRetentionAuth({ headers: { 'x-probe-ticket': validTicket } }, process.env)).toEqual({
        ok: true,
        via: 'hub-ticket',
      });

      const okTicketRes = await call(telemetryRetentionHandler, {
        method: 'POST',
        headers: { 'x-probe-ticket': validTicket },
      });
      expect(okTicketRes.statusCode).toBe(200);
      expect(okTicketRes.body.job_name).toBe(RETENTION_JOB_NAME);
      expect(okTicketRes.body.data.system_health_deleted).toBe(42);
      expect(okTicketRes.body.data.auth).toBe('hub-ticket');

      expect(harness.db.tables.cron_execution_log).toHaveLength(1);
      expect(harness.db.tables.cron_execution_log[0]).toMatchObject({
        job_name: '/commander/internal/telemetry-retention',
        status: 'success',
        error: null,
      });
      expect(typeof harness.db.tables.cron_execution_log[0].duration_ms).toBe('number');

      // RPC failure writes status: 'error' row to cron_execution_log
      harness.db.rpcHandlers.commander_prune_ephemeral_telemetry = () => ({
        data: null,
        error: { message: 'simulated retention rpc error' },
      });
      const errRes = await call(telemetryRetentionHandler, {
        method: 'GET',
        headers: { 'x-probe-ticket': validTicket },
      });
      expect(errRes.statusCode).toBe(500);
      expect(harness.db.tables.cron_execution_log).toHaveLength(2);
      expect(harness.db.tables.cron_execution_log[1]).toMatchObject({
        job_name: '/commander/internal/telemetry-retention',
        status: 'error',
      });
      expect(harness.db.tables.cron_execution_log[1].error).toContain('simulated retention rpc error');
    } finally {
      if (prevJwt === undefined) delete process.env.SUPABASE_JWT_SECRET;
      else process.env.SUPABASE_JWT_SECRET = prevJwt;
      if (prevCron === undefined) delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET = prevCron;
      if (prevInternal === undefined) delete process.env.INTERNAL_API_KEY;
      else process.env.INTERNAL_API_KEY = prevInternal;
    }
  });

  it('authorizes credential-expiry-watch via X-Probe-Ticket, Bearer CRON_SECRET, or Owner Staff Session and logs cron_execution_log on probe/bearer runs', async () => {
    const prevJwt = process.env.SUPABASE_JWT_SECRET;
    const prevCron = process.env.CRON_SECRET;
    const prevInternal = process.env.INTERNAL_API_KEY;

    try {
      delete process.env.SUPABASE_JWT_SECRET;
      delete process.env.CRON_SECRET;
      delete process.env.INTERNAL_API_KEY;

      // Unconfigured without staff header -> 503
      const unconf = await call(credentialExpiryWatchHandler, { method: 'GET' });
      expect(unconf.statusCode).toBe(503);

      const jwtSecret = 'test-jwt-secret-credential-watchdog-p4';
      process.env.SUPABASE_JWT_SECRET = jwtSecret;
      process.env.CRON_SECRET = 'test-cron-secret-credential-watchdog';

      const owner = staffRow('00000000-0000-4000-8000-000000000077', 77, 'owner');
      const soonIso = new Date(Date.now() + 7 * 86_400_000).toISOString();
      harness.reset({
        commander_staff: [owner],
        commander_accounting_connections: [
          { venue_id: 77, provider: 'quickbooks', org_name: 'Card Room', disconnected_at: null, token_expires_at: soonIso },
        ],
        cron_execution_log: [],
      });

      // Bad ticket + no bearer -> 401
      const badTicketRes = await call(credentialExpiryWatchHandler, {
        method: 'GET',
        headers: { 'x-probe-ticket': 'v1.12345.bad' },
      });
      expect(badTicketRes.statusCode).toBe(401);

      // 1) Valid X-Probe-Ticket -> 200 + writes cron_execution_log
      const ticketRes = await call(credentialExpiryWatchHandler, {
        method: 'GET',
        headers: { 'x-probe-ticket': mintProbeTicket(jwtSecret) },
      });
      expect(ticketRes.statusCode).toBe(200);
      expect(ticketRes.body.job_name).toBe(WATCHDOG_JOB_NAME);
      expect(ticketRes.body.auth_mode).toBe('hub-ticket');
      expect(harness.db.tables.cron_execution_log).toHaveLength(1);
      expect(harness.db.tables.cron_execution_log[0]).toMatchObject({
        job_name: '/commander/internal/credential-expiry-watch',
        status: 'success',
        error: null,
      });

      // 2) Valid Bearer CRON_SECRET -> 200 + writes cron_execution_log
      expect(checkInternalBearer({ headers: { authorization: 'Bearer test-cron-secret-credential-watchdog' } }, process.env).matched).toBe(true);
      const bearerRes = await call(credentialExpiryWatchHandler, {
        method: 'GET',
        headers: { authorization: 'Bearer test-cron-secret-credential-watchdog' },
      });
      expect(bearerRes.statusCode).toBe(200);
      expect(bearerRes.body.auth_mode).toBe('internal');
      expect(harness.db.tables.cron_execution_log).toHaveLength(2);

      // 3) Owner staff session -> 200 (interactive UI read, does not pollute cron_execution_log)
      const ownerRes = await call(credentialExpiryWatchHandler, {
        method: 'GET',
        headers: await staffHeader(owner),
      });
      expect(ownerRes.statusCode).toBe(200);
      expect(ownerRes.body.auth_mode).toBe('owner_staff');
      expect(harness.db.tables.cron_execution_log).toHaveLength(2);
    } finally {
      if (prevJwt === undefined) delete process.env.SUPABASE_JWT_SECRET;
      else process.env.SUPABASE_JWT_SECRET = prevJwt;
      if (prevCron === undefined) delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET = prevCron;
      if (prevInternal === undefined) delete process.env.INTERNAL_API_KEY;
      else process.env.INTERNAL_API_KEY = prevInternal;
    }
  });
});

describe('2. P4-02: Zero Direct @supabase/supabase-js Imports Across All pages/api/** Routes', () => {
  it('proves 100% of pages/api/** routes use src/lib/supabaseServerClient (0 direct @supabase/supabase-js imports)', () => {
    const apiFiles = walkFiles(join(ROOT, 'pages', 'api'));
    expect(apiFiles.length).toBeGreaterThanOrEqual(640);

    const directImports = [];
    for (const abs of apiFiles) {
      const src = readFileSync(abs, 'utf8');
      if (/from\s+['"]@supabase\/supabase-js['"]|require\(\s*['"]@supabase\/supabase-js['"]\s*\)/.test(src)) {
        directImports.push(relative(ROOT, abs));
      }
    }
    expect(directImports).toEqual([]);
    expect(readRepo('pages/api/auth/sso-exchange.js')).toContain("from '../../../src/lib/supabaseServerClient'");
  });

  it('executes pages/api/auth/sso-exchange.js atomically via supabaseServerClient and prevents replay', async () => {
    const rawToken = 'a'.repeat(64);
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const uid = '00000000-0000-4000-8000-000000000501';

    harness.reset({
      sso_bridge_tokens: [
        {
          id: 'bridge-1',
          user_id: uid,
          token_hash: tokenHash,
          expires_at: new Date(Date.now() + 60_000).toISOString(),
          used: false,
        },
      ],
    });
    harness.db.client.auth.admin = {
      getUserById: async (id) => ({
        data: { user: { id, email: 'patron@smarter.poker' } },
        error: null,
      }),
      generateLink: async () => ({
        data: {
          properties: {
            action_link: 'https://smarter.poker/auth/confirm?token=otp_hashed_magic_123&type=magiclink',
          },
        },
        error: null,
      }),
    };

    const first = await call(ssoExchangeHandler, {
      method: 'POST',
      body: { token: rawToken, uid },
    });
    expect(first.statusCode).toBe(200);
    expect(first.body).toEqual({
      method: 'otp',
      email: 'patron@smarter.poker',
      token: 'otp_hashed_magic_123',
      type: 'magiclink',
    });

    const replay = await call(ssoExchangeHandler, {
      method: 'POST',
      body: { token: rawToken, uid },
    });
    expect(replay.statusCode).toBe(401);
  });
});

describe('3. P4-03: 100% Public API Rate-Limit Closure (checkin/self & webhooks/twilio/status)', () => {
  it('enforces applyRateLimit (429 when exceeded) on both pages/api/checkin/self.js and pages/api/webhooks/twilio/status.js', async () => {
    expect(readRepo('pages/api/checkin/self.js')).toMatch(/\bapplyRateLimit\s*\(/);
    expect(readRepo('pages/api/webhooks/twilio/status.js')).toMatch(/\bapplyRateLimit\s*\(\s*req\s*,\s*res\s*,\s*LIMITS\.WEBHOOK\s*\|\|\s*LIMITS\.WRITE\s*\)/);

    pulseSpies.allowRateLimit = false;

    const blockedCheckin = await call(selfCheckinHandler, {
      method: 'POST',
      headers: { 'x-real-ip': '198.51.100.44' },
      body: { code: 'CMD-12-ABCDEF12' },
    });
    expect(blockedCheckin.statusCode).toBe(429);

    const blockedTwilio = await call(twilioStatusHandler, {
      method: 'POST',
      headers: { 'x-real-ip': '198.51.100.45' },
      body: { MessageSid: 'SM123', MessageStatus: 'delivered' },
    });
    expect(blockedTwilio.statusCode).toBe(429);

    // When allowed and properly signed, twilio/status processes normally (200)
    pulseSpies.allowRateLimit = true;
    const prevTwilio = process.env.TWILIO_AUTH_TOKEN;
    process.env.TWILIO_AUTH_TOKEN = 'twilio_test_secret_p4';
    try {
      const url = 'https://commander.smarter.poker/api/commander/webhooks/twilio/status';
      const body = { MessageSid: 'SM999', MessageStatus: 'delivered' };
      harness.reset({
        commander_notifications: [
          { id: 'notif-1', channel: 'sms', status: 'sent', metadata: { message_sid: 'SM999', venue_tag: 'keep' } },
        ],
      });
      const okTwilio = await call(twilioStatusHandler, {
        method: 'POST',
        headers: {
          host: 'commander.smarter.poker',
          'x-forwarded-proto': 'https',
          'x-twilio-signature': signTwilioWebhook(process.env.TWILIO_AUTH_TOKEN, url, body),
        },
        body,
      });
      expect(okTwilio.statusCode).toBe(200);
      expect(okTwilio.body).toEqual({ received: true });
      expect(harness.db.tables.commander_notifications[0].metadata.venue_tag).toBe('keep');
      expect(harness.db.tables.commander_notifications[0].status).toBe('delivered');
    } finally {
      if (prevTwilio === undefined) delete process.env.TWILIO_AUTH_TOKEN;
      else process.env.TWILIO_AUTH_TOKEN = prevTwilio;
    }
  });
});

describe('4. P4-05: Adaptive Poll Backoff & Server-Side fireServerVenuePulse Wiring', () => {
  it('computes 4x connected backoff, 6x hidden backoff, and immediate 1x snap-back on disconnect', () => {
    expect(computeAdaptivePollIntervalMs({ baseMs: 15000, realtimeConnected: false, hidden: false })).toBe(15000);
    expect(computeAdaptivePollIntervalMs({ baseMs: 15000, realtimeConnected: false, hidden: true })).toBe(15000);
    expect(computeAdaptivePollIntervalMs({ baseMs: 15000, realtimeConnected: true, hidden: false })).toBe(60000);
    expect(computeAdaptivePollIntervalMs({ baseMs: 15000, realtimeConnected: true, hidden: true })).toBe(90000);
    expect(computeAdaptivePollIntervalMs({ baseMs: 30000, realtimeConnected: true, hidden: false })).toBe(120000);
    expect(computeAdaptivePollIntervalMs({ baseMs: 30000, realtimeConnected: true, hidden: true })).toBe(180000);
    expect(computeAdaptivePollIntervalMs({ baseMs: 500, realtimeConnected: false, minMs: 2000 })).toBe(2000);

    expect(readRepo('pages/commander/tournaments/[id]/clock-display.js')).toContain('computeAdaptivePollIntervalMs');
    expect(readRepo('pages/commander/kiosk.js')).toContain('computeAdaptivePollIntervalMs');
  });

  it('wires fireServerVenuePulse across all 6 external/player/RFID mutation routes and dispatches pulses on success', async () => {
    const expectedRouteWiring = [
      ['pages/api/waitlist/public-join.js', /\bfireServerVenuePulse\s*\(\s*venue_id\s*,\s*\[\s*'waitlist'\s*,\s*'tv'\s*\]\s*\)/],
      ['pages/api/waitlist/checkin.js', /\bfireServerVenuePulse\s*\(\s*venueId\s*,\s*\[\s*'waitlist'\s*,\s*'tv'\s*\]\s*\)/],
      ['pages/api/waitlist/[id]/self-action.js', /\bfireServerVenuePulse\s*\(\s*venueId\s*,\s*\[\s*'waitlist'\s*,\s*'tv'\s*\]\s*\)/],
      ['pages/api/checkin/self.js', /\bfireServerVenuePulse\s*\(\s*member\.venue_id\s*,\s*\[\s*'members'\s*,\s*'waitlist'\s*\]\s*\)/],
      ['pages/api/public/rfid-hand-ingest.js', /\bfireServerVenuePulse\s*\(\s*venueId\s*,\s*\[\s*'tables'\s*,\s*'streaming'\s*\]\s*\)/],
      ['pages/api/tournaments/[id]/dinner-preorders.js', /\bfireServerVenuePulse\s*\(\s*venueId\s*,\s*\[\s*'tournaments'\s*,\s*'services'\s*\]\s*\)/],
    ];
    for (const [rel, pattern] of expectedRouteWiring) {
      expect(readRepo(rel), `${rel} missing fireServerVenuePulse`).toMatch(pattern);
    }

    // Exercise live handler pulses:
    // (a) waitlist/checkin (QR floor check-in)
    const wlId = '00000000-0000-4000-8000-000000000801';
    harness.reset({
      poker_venues: [{ id: 88, name: 'Pulse Room', lat: 30.2672, lng: -97.7431 }],
      commander_venue_settings: [{ venue_id: 88, desk_customization: {} }],
      commander_self_exclusions: [],
      commander_financial_holds: [],
      commander_waitlist: [
        {
          id: wlId,
          venue_id: 88,
          player_id: null,
          player_name: 'Alex',
          status: 'waiting',
          signup_method: 'web',
          checked_in_at: null,
          arrival_extension_used: false,
          notes: '',
        },
      ],
    });
    const checkinRes = await call(waitlistCheckinHandler, {
      method: 'POST',
      body: {
        waitlist_id: wlId,
        venue_id: 88,
        action: 'checkin',
        qr_token: 'SMARTER-CHECKIN-88',
        k: signWaitlistSelfToken(wlId),
      },
    });
    expect(checkinRes.statusCode).toBe(200);
    expect(pulseSpies.calls.at(-1)).toMatchObject({ venueId: 88, entities: ['waitlist', 'tv'] });

    // (b) waitlist/[id]/self-action (pass)
    const passId = '00000000-0000-4000-8000-000000000802';
    harness.reset({
      commander_waitlist: [
        {
          id: passId,
          venue_id: 88,
          status: 'called',
          call_count: 1,
          notes: '',
          call_expires_at: new Date(Date.now() + 300_000).toISOString(),
        },
      ],
    });
    const passRes = await call(waitlistSelfActionHandler, {
      method: 'POST',
      query: { id: passId },
      body: {
        venue_id: 88,
        action: 'pass',
        k: signWaitlistSelfToken(passId),
      },
    });
    expect(passRes.statusCode).toBe(200);
    expect(pulseSpies.calls.at(-1)).toMatchObject({ venueId: 88, entities: ['waitlist', 'tv'] });

    // (c) public/rfid-hand-ingest
    const rfidKey = 'rfid_live_secret_key_p4';
    const rfidHash = crypto.createHash('sha256').update(rfidKey, 'utf8').digest('hex');
    harness.reset({
      commander_venue_settings: [{ venue_id: 88, rfid_ingest_key_hash: rfidHash, rfid_delay_minutes: 15 }],
      commander_hand_history: [],
    });
    const rfidRes = await call(rfidHandIngestHandler, {
      method: 'POST',
      headers: { 'x-rfid-ingest-key': rfidKey },
      body: { venue_id: 88, hand_number: 12, pot_size: 450, board: ['As', 'Kd', 'Qh'] },
    });
    expect(rfidRes.statusCode).toBe(201);
    expect(pulseSpies.calls.at(-1)).toMatchObject({ venueId: 88, entities: ['tables', 'streaming'] });

    // (d) tournaments/[id]/dinner-preorders
    const tourneyId = '00000000-0000-4000-8000-000000000803';
    const floorStaff = staffRow('00000000-0000-4000-8000-000000000804', 88, 'floor');
    harness.reset({
      commander_staff: [floorStaff],
      commander_tournaments: [{ id: tourneyId, venue_id: 88, name: 'Main Event', status: 'running' }],
      commander_dinner_preorders: [],
    });
    const dinnerRes = await call(dinnerPreordersHandler, {
      method: 'POST',
      query: { id: tourneyId },
      headers: await staffHeader(floorStaff),
      body: {
        player_name: 'Jordan',
        payment_method: 'cash_at_counter',
        pickup_wave: 2,
        items: [{ name: 'Brisket Plate', quantity: 1, price_cents: 1800 }],
      },
    });
    expect(dinnerRes.statusCode).toBe(201);
    expect(pulseSpies.calls.at(-1)).toMatchObject({ venueId: 88, entities: ['tournaments', 'services'] });
  });
});

describe('5. P4-07: Strict .js Type Checking Enforcement in tsconfig.strict.json', () => {
  it('enables allowJs: true and checkJs: true and includes >= 16 real production .js/.ts modules', () => {
    const strictCfg = JSON.parse(readRepo('tsconfig.strict.json'));
    expect(strictCfg.compilerOptions.strict).toBe(true);
    expect(strictCfg.compilerOptions.strictNullChecks).toBe(true);
    expect(strictCfg.compilerOptions.noImplicitAny).toBe(true);
    expect(strictCfg.compilerOptions.allowJs).toBe(true);
    expect(strictCfg.compilerOptions.checkJs).toBe(true);

    const includes = Array.isArray(strictCfg.include) ? strictCfg.include : [];
    const concreteJsOrTs = includes.filter(
      (entry) => !entry.includes('*') && !entry.endsWith('.d.ts') && /\.(js|ts)$/.test(entry)
    );
    // Plus 2 .ts files matched by src/lib/commander/**/*.ts
    const commanderTsFiles = walkFiles(join(ROOT, 'src', 'lib', 'commander'), /(?<!\.d)\.ts$/);
    const totalProductionModules = concreteJsOrTs.length + commanderTsFiles.length;

    expect(totalProductionModules).toBeGreaterThanOrEqual(16);
    for (const rel of concreteJsOrTs) {
      expect(existsSync(join(ROOT, rel)), `tsconfig.strict.json included file missing: ${rel}`).toBe(true);
    }
  });
});

describe('6. P4-08: Monolith Dynamic-Split Wave on TD Clock, TV Clock Display, and Kiosk', () => {
  it('splits heavy receipt/printer modules and non-frame-0 secondary panels via next/dynamic({ ssr: false })', () => {
    const tdClockSrc = readRepo('pages/commander/td/[tournamentId]/clock.js');
    expect(tdClockSrc).not.toMatch(/^\s*import\s+[^;]*from\s+['"][^'"]*receiptTemplates['"]/m);
    expect(tdClockSrc).toContain("await import('../../../../src/lib/commander/receiptTemplates')");
    expect(tdClockSrc).toMatch(/const\s+LoadError\s*=\s*dynamic\([\s\S]*?ssr:\s*false/);
    expect(tdClockSrc).toMatch(/const\s+TdClockFinalHandsPanel\s*=\s*dynamic\([\s\S]*?ssr:\s*false/);

    const clockDisplaySrc = readRepo('pages/commander/tournaments/[id]/clock-display.js');
    expect(clockDisplaySrc).toMatch(/const\s+FloorStatusStrip\s*=\s*dynamic\([\s\S]*?ssr:\s*false/);
    expect(clockDisplaySrc).toMatch(/const\s+ClockDisplaySecondaryViews\s*=\s*dynamic\([\s\S]*?ssr:\s*false/);

    const kioskSrc = readRepo('pages/commander/kiosk.js');
    expect(kioskSrc).not.toMatch(/^\s*import\s+[^;]*from\s+['"][^'"]*escposPrinter['"]/m);
    expect(kioskSrc).not.toMatch(/^\s*import\s+[^;]*from\s+['"][^'"]*receiptTemplates['"]/m);
    expect(kioskSrc).toContain("import('../../src/lib/commander/escposPrinter')");
    expect(kioskSrc).toContain("await import('../../src/lib/commander/receiptTemplates')");
    expect(kioskSrc).toMatch(/const\s+KioskSecondaryFlowPanels\s*=\s*dynamic\([\s\S]*?ssr:\s*false/);

    // Render extracted components to verify test IDs, labels, and zero prohibited characters/colors
    const finalHandsHtml = renderToStaticMarkup(
      React.createElement(TdClockFinalHandsPanel, {
        finalHands: { active: true, total: 5, current: 2, drawn_randomly: true, completed: false },
        actionLoading: false,
        announcing: false,
        isRunning: true,
        clockAction: vi.fn(),
        broadcastRoomPaClip: vi.fn(),
        onGoToBagAndTag: vi.fn(),
      })
    );
    expect(finalHandsHtml).toContain('data-testid="td-final-hands-card"');
    expect(finalHandsHtml).toContain('data-testid="td-draw-final-hands"');
    expect(finalHandsHtml).toContain('data-testid="td-advance-final-hand"');

    const secondaryClockHtml = renderToStaticMarkup(
      React.createElement(ClockDisplaySecondaryViews, {
        mode: 'leaders',
        chipLeaders: [{ name: 'Jordan Lee', chips: 245000 }],
        avgStack: 120000,
        playersIn: 18,
        formatChipCount: (n) => Number(n || 0).toLocaleString(),
      })
    );
    expect(secondaryClockHtml).toContain('Top Chip Leaders');
    expect(secondaryClockHtml).toContain('Jordan Lee');

    const kioskTicketHtml = renderToStaticMarkup(
      React.createElement(KioskSecondaryFlowPanels, {
        panel: 'waitlist_ticket',
        lang: 'en',
        successMeta: { position: 3, estimatedWait: 15, smsSent: true },
        successMsg: 'Added To 1/3 NLH',
        onDone: vi.fn(),
      })
    );
    expect(kioskTicketHtml).toContain('kiosk-waitlist-outcome');
    expect(kioskTicketHtml).toContain('#3');

    for (const rel of [
      'src/lib/commander/pulsePollBackoff.js',
      'src/components/commander/td/TdClockFinalHandsPanel.jsx',
      'src/components/commander/displays/ClockDisplaySecondaryViews.jsx',
      'src/components/commander/kiosk/KioskSecondaryFlowPanels.jsx',
    ]) {
      const src = readRepo(rel);
      expect(src, `${rel} em/en-dash check`).not.toMatch(/[\u2013\u2014]/);
      expect(src, `${rel} banned hex check`).not.toMatch(/#(22D3EE|F59E0B)\b/i);
    }
  });
});
