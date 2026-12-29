// @vitest-environment jsdom
/**
 * PERMANENT REGRESSION & BEHAVIORAL LAW SUITE - Phase 8 Lane B
 * Floor/System Mounts, Single-Number Twilio Freeroll RSVP Routing,
 * Offline Mutation Queue Expansion (`// @ts-check` + KDS), and Go-Live Readiness
 *
 * Covers P8-06 through P8-09 end-to-end.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: vi.fn(() => true),
  LIMITS: { read: { kind: 'read' }, write: { kind: 'write' } },
}));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { default: launchInterestHandler } = await import('../../pages/api/waitlist/launch-interest-list.js');
const { default: adminWebhooksHandler } = await import('../../pages/api/admin/webhooks.js');
const { default: replayWebhookHandler } = await import('../../pages/api/admin/webhooks/[id]/replay.js');
const { default: twilioInboundHandler } = await import('../../pages/api/webhooks/twilio/inbound.js');
const { default: freerollSmsReplyHandler } = await import('../../pages/api/freerolls/sms-reply.js');
const { default: kdsHandler } = await import('../../pages/api/services/kds.js');

const {
  classifyInboundFreerollSms,
  processFreerollSmsReply,
} = await import('../../src/lib/commander/freerollSmsReplyProcessor.js');
const { parseFreerollSmsReply } = await import('../../src/lib/commander/freerollPhase5Engine.js');
const { evaluateGoLiveChecklist } = await import('../../src/components/commander/system/GoLiveReadinessChecklist.jsx');

const ROOT = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const BANNED_BABY_BLUE_HEXES = ['#1981EC', '#00D4FF', '#38BDF8', '#60A5FA', '#3B82F6'];

const VENUE_ID = 8102;
const STAFF_OWNER = staffRow('88880000-0000-4000-8000-000000000001', VENUE_ID, 'owner', { display_name: 'Owner LaneB' });
const STAFF_FLOOR = staffRow('88880000-0000-4000-8000-000000000002', VENUE_ID, 'floor', { display_name: 'Floor LaneB' });

const PLAYER_1_ID = '88881111-1111-4111-8111-111111111111';
const PLAYER_2_ID = '88882222-2222-4222-8222-222222222222';
const FREEROLL_1_ID = '88883333-3333-4333-8333-333333333333';
const QUAL_1_ID = '88884444-4444-4444-8444-444444444441';
const QUAL_ALT_ID = '88884444-4444-4444-8444-444444444442';

const TWILIO_TOKEN = 'p8-lane-b-twilio-hmac-token';
const INBOUND_URL = 'https://smarter.poker/api/commander/webhooks/twilio/inbound';

function signTwilio(authToken, url, params) {
  const sortedKeys = Object.keys(params || {}).sort();
  const paramString = sortedKeys.reduce((acc, k) => acc + k + String(params[k] ?? ''), '');
  return crypto
    .createHmac('sha1', authToken)
    .update(Buffer.from(url + paramString, 'utf8'))
    .digest('base64');
}

const ORIG_ENV = { ...process.env };

beforeEach(() => {
  process.env.TWILIO_AUTH_TOKEN = TWILIO_TOKEN;
  process.env.ACCOUNTING_TOKEN_KEY = Buffer.alloc(32, 7).toString('base64');
  window.localStorage.clear();
  window.localStorage.setItem(
    'commander_staff',
    JSON.stringify({ venue_id: VENUE_ID, id: STAFF_FLOOR.id, user_id: 'u-floor-b', role: 'floor' }),
  );

  harness.reset({
    poker_venues: [
      { id: VENUE_ID, name: 'Cobalt Palace Poker', phone: '+15125550100', is_active: true, is_suppressed: false },
    ],
    commander_venue_settings: [
      { venue_id: VENUE_ID, club_code: 'PALACE', twilio_phone_number: '+15125550100', desk_customization: {} },
    ],
    commander_staff: [STAFF_OWNER, STAFF_FLOOR],
    commander_tables: [
      { id: 'tbl-1', venue_id: VENUE_ID, table_number: 1, max_seats: 9, status: 'available', mode: 'cash' },
    ],
    commander_games: [],
    commander_waitlist: [],
    commander_members: [
      {
        id: 'mem-1',
        venue_id: VENUE_ID,
        user_id: PLAYER_1_ID,
        first_name: 'Carlos',
        last_name: 'Vega',
        phone: '(512) 555-0199',
        preferred_locale: 'es',
        membership_status: 'active',
        notes: '',
      },
      {
        id: 'mem-2',
        venue_id: VENUE_ID,
        user_id: PLAYER_2_ID,
        first_name: 'Dana',
        last_name: 'Alt',
        phone: '(512) 555-0188',
        preferred_locale: 'en',
        membership_status: 'active',
        notes: '',
      },
    ],
    commander_freerolls: [
      {
        id: FREEROLL_1_ID,
        venue_id: VENUE_ID,
        name: 'Saturday $10K Championship Freeroll',
        status: 'qualifying',
        scheduled_date: '2026-12-30T19:00:00.000Z',
        settings: {},
      },
    ],
    commander_freeroll_qualifications: [
      {
        id: QUAL_1_ID,
        freeroll_id: FREEROLL_1_ID,
        player_id: PLAYER_1_ID,
        player_name: 'Carlos Vega',
        is_qualified: true,
        is_alternate: false,
        rsvp_status: 'pending',
        seat_priority: 1,
      },
      {
        id: QUAL_ALT_ID,
        freeroll_id: FREEROLL_1_ID,
        player_id: PLAYER_2_ID,
        player_name: 'Dana Alt',
        is_qualified: true,
        is_alternate: true,
        rsvp_status: 'pending',
        seat_priority: 1,
        points_earned: 250,
        hours_logged: 30,
      },
    ],
    commander_self_exclusions: [],
    commander_sms_opt_outs: [],
    commander_notifications: [],
    commander_partner_webhooks: [],
    commander_webhook_deliveries: [],
    commander_service_requests: [],
    commander_activity_log: [],
    commander_audit_logs: [],
  });

  harness.db.rpcHandlers.commander_lookup_phone_last10 = ({ p_phone_last10, p_venue_id }) => {
    const wl = harness.db.tables.commander_waitlist.filter((r) => {
      if (!['waiting', 'called'].includes(r.status)) return false;
      if (p_venue_id != null && Number(r.venue_id) !== Number(p_venue_id)) return false;
      return String(r.player_phone || '').replace(/\D/g, '').slice(-10) === p_phone_last10;
    });
    const mem = harness.db.tables.commander_members.filter((m) => {
      if (p_venue_id != null && Number(m.venue_id) !== Number(p_venue_id)) return false;
      return String(m.phone || '').replace(/\D/g, '').slice(-10) === p_phone_last10;
    });
    return { data: { waitlist: wl, members: mem }, error: null };
  };
});

afterEach(() => {
  process.env = { ...ORIG_ENV };
  vi.restoreAllMocks();
});

// ============================================================================
// P8-06: Floor/System Dynamic Mounts, Waitlist .wl-toolbar 4-Button Invariant & APIs
// ============================================================================
describe('P8-06 - Dynamic Floor/System Mounts, .wl-toolbar 4-Button Law, Webhooks Replay & Orphan Media Sweep', () => {
  it('preserves exact 4 top-level buttons in desk.js .wl-toolbar while mounting FloorPaController and launch-interest-list inside #wl-tools', () => {
    const deskSrc = read('pages/commander/waitlist/desk.js');

    // Extract .wl-toolbar block up to its closing </div>
    const toolbarMatch = deskSrc.match(/<div className="wl-toolbar"[\s\S]*?<\/div>/);
    expect(toolbarMatch).toBeTruthy();
    const toolbarHtml = toolbarMatch[0];
    const toolbarButtons = [...toolbarHtml.matchAll(/<button\b(?:\{[^}]*\}|"[^"]*"|'[^']*'|[^>"'{])*>([\s\S]*?)<\/button>/g)].map((m) =>
      m[1].replace(/<[^>]+>/g, '').trim(),
    );
    expect(toolbarButtons).toEqual(['Add Game', 'Add Player', 'Table Change', 'More']);

    // Dynamic FloorPaController + launch-interest-list inside #wl-tools
    expect(deskSrc).toMatch(/FloorPaController\s*=\s*dynamic\(/);
    expect(deskSrc).toContain("ssr: false");
    expect(deskSrc).toContain("['Floor PA Announcer'");
    expect(deskSrc).toContain("['Launch Interest List Table'");
    expect(deskSrc).toContain("'/api/commander/waitlist/launch-interest-list'");
  });

  it('mounts FloorPaController, EmergencyPaperSheet, ChipRunnerPanel, HardwareFleetWidget, OutboundWebhooksPanel, and OrphanMediaSweepPanel strictly via next/dynamic({ ssr: false })', () => {
    const floorSrc = read('pages/commander/floor.js');
    expect(floorSrc).toMatch(/FloorPaController\s*=\s*dynamic\(/);
    expect(floorSrc).toMatch(/EmergencyPaperSheet\s*=\s*dynamic\(/);
    expect(floorSrc).toMatch(/ChipRunnerPanel\s*=\s*dynamic\(/);

    const openGameSrc = read('pages/commander/open-game.js');
    expect(openGameSrc).toContain("'/api/commander/waitlist/launch-interest-list'");
    expect(openGameSrc).toContain('1-Tap Launch From Interest List');
    expect(openGameSrc).toMatch(/<SatinButton[\s\S]{0,300}onClick=\{\(\) => quickPickInterestList\(item\)\}[\s\S]{0,500}\{item\.type\} \{item\.stakes\}[\s\S]{0,300}\{item\.count\} Waiting[\s\S]{0,120}<\/SatinButton>/);

    const tabletsSrc = read('pages/commander/table-tablets.js');
    expect(tabletsSrc).toMatch(/HardwareFleetWidget\s*=\s*dynamic\(/);

    const settingsSrc = read('pages/commander/settings.js');
    expect(settingsSrc).toMatch(/OutboundWebhooksPanel\s*=\s*dynamic\(/);

    const sysDetailsSrc = read('src/components/commander/system/SystemInfoDetails.jsx');
    expect(sysDetailsSrc).toMatch(/HardwareFleetWidget\s*=\s*dynamic\(/);
    expect(sysDetailsSrc).toMatch(/OutboundWebhooksPanel\s*=\s*dynamic\(/);
    expect(sysDetailsSrc).toMatch(/OrphanMediaSweepPanel\s*=\s*dynamic\(/);
    expect(sysDetailsSrc).toMatch(/GoLiveReadinessChecklist\s*=\s*dynamic\(/);

    // OutboundWebhooksPanel & OrphanMediaSweepPanel contracts
    const webhooksPanelSrc = read('src/components/commander/system/OutboundWebhooksPanel.jsx');
    expect(webhooksPanelSrc).toContain('/api/commander/admin/webhooks');
    expect(webhooksPanelSrc).toContain('/replay');
    expect(webhooksPanelSrc).not.toContain('node:crypto');

    const orphanPanelSrc = read('src/components/commander/system/OrphanMediaSweepPanel.jsx');
    expect(orphanPanelSrc).toContain('/api/commander/compliance/orphan-media-sweep');
    expect(orphanPanelSrc).toContain('commander-member-ids');
    expect(orphanPanelSrc).toContain('dry_run: true');
    expect(orphanPanelSrc).toContain('confirm_delete: true');
  });

  it('launches a live game from an eligible interest list (min_players met -> calls top seats with 15m hold) and replays dead-letter partner webhooks', async () => {
    for (let i = 1; i <= 7; i += 1) {
      harness.db.tables.commander_waitlist.push({
        id: `wl-int-${i}`,
        venue_id: VENUE_ID,
        player_name: `Interest Patron ${i}`,
        game_type: 'PLO',
        stakes: '$2/$5',
        status: 'interested',
        position: i,
        created_at: new Date(Date.now() - (10 - i) * 60_000).toISOString(),
      });
    }

    const launchRes = await call(launchInterestHandler, {
      method: 'POST',
      headers: await staffHeader(STAFF_FLOOR),
      body: {
        venue_id: VENUE_ID,
        game_type: 'PLO',
        stakes: '$2/$5',
        min_players: 6,
        max_seats: 6,
        table_number: 1,
      },
    });
    expect(launchRes.statusCode).toBe(200);
    expect(launchRes.body.data.called_count).toBe(6);
    expect(launchRes.body.data.overflow_waiting_count).toBe(1);
    expect(launchRes.body.data.hold_minutes).toBe(15);

    // Register webhook & replay dead-letter delivery
    const ownerHdrs = await staffHeader(STAFF_OWNER);
    const createdHook = await call(adminWebhooksHandler, {
      method: 'POST',
      headers: ownerHdrs,
      body: {
        venue_id: VENUE_ID,
        name: 'Partner Live Feed',
        endpoint_url: 'https://hooks.partner-poker.example.com/v1/commander',
        subscribed_events: ['waitlist.seated', 'table.opened'],
      },
    });
    expect(createdHook.statusCode).toBe(201);
    const hookId = createdHook.body.data.webhook.id;

    harness.db.tables.commander_webhook_deliveries.push({
      id: 'dl-p8-1',
      venue_id: VENUE_ID,
      webhook_id: hookId,
      event_type: 'table.opened',
      status: 'dead_letter',
      attempt_count: 5,
    });

    const replayRes = await call(replayWebhookHandler, {
      method: 'POST',
      headers: ownerHdrs,
      query: { id: hookId },
      body: { venue_id: VENUE_ID },
    });
    expect(replayRes.statusCode).toBe(200);
    expect(replayRes.body.data.replayed_count).toBe(1);
  });
});

// ============================================================================
// P8-07: Single-Number Twilio Inbound SMS -> Freeroll RSVP Dispatch
// ============================================================================
describe('P8-07 - Single-Number Twilio Inbound SMS Routing (Waitlist Precedence + Freeroll RSVP Dispatch)', () => {
  async function postTwilioInbound(bodyParams) {
    const params = {
      To: '+15125550100',
      ...bodyParams,
    };
    const sig = signTwilio(TWILIO_TOKEN, INBOUND_URL, params);
    return call(twilioInboundHandler, {
      method: 'POST',
      url: '/api/commander/webhooks/twilio/inbound',
      headers: {
        host: 'smarter.poker',
        'x-forwarded-proto': 'https',
        'content-type': 'application/x-www-form-urlencoded',
        'x-twilio-signature': sig,
      },
      body: params,
    });
  }

  it('classifies explicit Freeroll RSVP keywords vs generic confirm/decline fallbacks accurately', () => {
    expect(classifyInboundFreerollSms('RSVP')).toMatchObject({ isExplicitFreeroll: true, freerollCommand: 'confirmed' });
    expect(classifyInboundFreerollSms('FREEROLL')).toMatchObject({ isExplicitFreeroll: true, freerollCommand: 'confirmed' });
    expect(classifyInboundFreerollSms('CONFIRM FREEROLL')).toMatchObject({ isExplicitFreeroll: true, freerollCommand: 'confirmed' });
    expect(classifyInboundFreerollSms('DECLINE FREEROLL')).toMatchObject({ isExplicitFreeroll: true, freerollCommand: 'declined' });
    expect(classifyInboundFreerollSms('CANCEL RSVP')).toMatchObject({ isExplicitFreeroll: true, freerollCommand: 'declined' });
    expect(classifyInboundFreerollSms('YES')).toMatchObject({ isExplicitFreeroll: false, isGenericFallback: true, freerollCommand: 'confirmed' });
    expect(classifyInboundFreerollSms('NO')).toMatchObject({ isExplicitFreeroll: false, isGenericFallback: true, freerollCommand: 'declined' });
    expect(parseFreerollSmsReply('CANCEL RSVP').command).toBe('declined');
    expect(parseFreerollSmsReply('CONFIRM FREEROLL').command).toBe('confirmed');
  });

  it('preserves 100% Waitlist precedence on generic YES / PASS when an active waitlist row exists, while explicit CONFIRM FREEROLL routes directly to Freeroll RSVP', async () => {
    // Player 1 IS on active cash waitlist AND has pending Freeroll qualification
    harness.db.tables.commander_waitlist.push({
      id: 'wl-active-1',
      venue_id: VENUE_ID,
      player_id: PLAYER_1_ID,
      player_name: 'Carlos Vega',
      player_phone: '+15125550199',
      game_type: 'NLH',
      stakes: '$1/$3',
      status: 'called',
      position: 1,
      pass_count: 0,
      notes: '',
      created_at: new Date().toISOString(),
    });

    // 1. Generic YES -> confirms WAITLIST seat hold (Waitlist precedence!), leaving freeroll qualification 'pending'
    const wlYesRes = await postTwilioInbound({
      From: '+15125550199',
      Body: 'YES',
      MessageSid: 'SM_P8_WL_YES',
    });
    expect(wlYesRes.statusCode).toBe(200);
    expect(String(wlYesRes.body)).toContain('Seat Confirmed For $1/$3 NLH!');
    expect(harness.db.tables.commander_waitlist[0].notes).toContain('[SMS CONFIRMED]');
    expect(harness.db.tables.commander_freeroll_qualifications[0].rsvp_status).toBe('pending');

    // 2. Explicit CONFIRM FREEROLL -> routes directly to Freeroll RSVP even while on waitlist!
    const explicitFrRes = await postTwilioInbound({
      From: '+15125550199',
      Body: 'CONFIRM FREEROLL',
      MessageSid: 'SM_P8_FR_EXPLICIT',
    });
    expect(explicitFrRes.statusCode).toBe(200);
    expect(String(explicitFrRes.body)).toContain('Seat Confirmed For Saturday $10K Championship Freeroll!');
    // Member preferred_locale is 'es' -> localized Spanish confirmation included in TwiML!
    expect(String(explicitFrRes.body)).toContain('Asiento Confirmado Para Saturday $10K Championship Freeroll');
    expect(harness.db.tables.commander_freeroll_qualifications[0].rsvp_status).toBe('confirmed');
  });

  it('routes generic YES / Y and NO / DECLINE / PASS to Freeroll RSVP (with automatic alternate promotion) when sender has NO active waitlist row, and preserves STOP/HELP', async () => {
    // No waitlist rows for Carlos (+15125550199)
    expect(harness.db.tables.commander_waitlist).toHaveLength(0);

    // 1. Generic 'Y' -> confirms Freeroll RSVP via single inbound number
    const yesRes = await postTwilioInbound({
      From: '+15125550199',
      Body: 'Y',
      MessageSid: 'SM_P8_GEN_Y',
    });
    expect(yesRes.statusCode).toBe(200);
    expect(String(yesRes.body)).toContain('Seat Confirmed For Saturday $10K Championship Freeroll!');
    expect(harness.db.tables.commander_freeroll_qualifications[0].rsvp_status).toBe('confirmed');

    // 2. Generic 'DECLINE' -> declines Freeroll RSVP AND promotes top alternate Dana Alt!
    const decRes = await postTwilioInbound({
      From: '+15125550199',
      Body: 'DECLINE',
      MessageSid: 'SM_P8_GEN_DECLINE',
    });
    expect(decRes.statusCode).toBe(200);
    expect(String(decRes.body)).toContain('Your Seat For Saturday $10K Championship Freeroll Has Been Released');
    expect(harness.db.tables.commander_freeroll_qualifications[0].rsvp_status).toBe('declined');
    expect(harness.db.tables.commander_freeroll_qualifications[1].is_alternate).toBe(false);

    // 3. HELP and STOP compliance keywords remain 100% intact
    const helpRes = await postTwilioInbound({
      From: '+15125550199',
      Body: 'HELP',
      MessageSid: 'SM_P8_HELP',
    });
    expect(helpRes.statusCode).toBe(200);
    expect(String(helpRes.body)).toContain('Club Commander Waitlist SMS:');

    const stopRes = await postTwilioInbound({
      From: '+15125550199',
      Body: 'STOP',
      MessageSid: 'SM_P8_STOP',
    });
    expect(stopRes.statusCode).toBe(200);
    expect(String(stopRes.body)).toContain('Opted Out Of Club Commander Waitlist SMS Alerts');

    // 4. Standalone /api/freerolls/sms-reply shares exact processor
    const directUrl = 'https://smarter.poker/api/commander/freerolls/sms-reply';
    const altConfirmParams = { From: '+15125550188', Body: 'YES', MessageSid: 'SM_P8_ALT_YES' };
    const standaloneRes = await call(freerollSmsReplyHandler, {
      method: 'POST',
      url: '/api/commander/freerolls/sms-reply',
      headers: {
        host: 'smarter.poker',
        'content-type': 'application/x-www-form-urlencoded',
        'x-twilio-signature': signTwilio(TWILIO_TOKEN, directUrl, altConfirmParams),
      },
      body: altConfirmParams,
    });
    expect(standaloneRes.statusCode).toBe(200);
    expect(harness.db.tables.commander_freeroll_qualifications[1].rsvp_status).toBe('confirmed');
    expect(typeof processFreerollSmsReply).toBe('function');
  });
});

// ============================================================================
// P8-08: Offline Mutation Queue (`// @ts-check` + KDS Ticket Bump Enqueue & Replay)
// ============================================================================
describe('P8-08 - Offline Mutation Queue Expansion (// @ts-check + kds_ticket_bump, waitlist_ack_call, dealer_rotation_push)', () => {
  it('enforces // @ts-check with zero @ts-ignore and registers kds_ticket_bump, waitlist_ack_call, and dealer_rotation_push', async () => {
    const oqSrc = read('src/lib/commander/offlineQueue.js');
    expect(oqSrc.startsWith('// @ts-check')).toBe(true);
    expect(oqSrc).not.toContain('@ts-ignore');
    expect(oqSrc).not.toContain('@ts-expect-error');

    const oq = await import('../../src/lib/commander/offlineQueue.js');
    expect(oq.ADDITIVE_OFFLINE_ACTIONS).toContain('kds_ticket_bump');
    expect(oq.ADDITIVE_OFFLINE_ACTIONS).toContain('waitlist_ack_call');
    expect(oq.ADDITIVE_OFFLINE_ACTIONS).toContain('dealer_rotation_push');

    expect(oq.OFFLINE_ACTION_ROUTE_MAP.kds_ticket_bump).toBe('/api/commander/services/kds');
    expect(oq.OFFLINE_ACTION_ROUTE_MAP.waitlist_ack_call).toBe('/api/commander/waitlist/ack-call');
    expect(oq.OFFLINE_ACTION_ROUTE_MAP.dealer_rotation_push).toBe('/api/commander/dealers/push-string');

    const kdsPageSrc = read('pages/commander/kds.js');
    expect(kdsPageSrc).toContain('enqueueOfflineWrite');
    expect(kdsPageSrc).toContain('replayOfflineQueue');
    expect(kdsPageSrc).toContain('Queued Offline (Will Sync)');
    expect(kdsPageSrc).toContain("window.addEventListener('online'");
  });

  it('enqueues kds_ticket_bump via enqueueOfflineWrite with deterministic attempt_key and replays PATCH { request_id, status, attempt_key } cleanly against /api/services/kds', async () => {
    const oq = await import('../../src/lib/commander/offlineQueue.js');
    oq.clearOfflineQueue();

    harness.db.tables.commander_service_requests.push({
      id: 'kds-req-101',
      venue_id: VENUE_ID,
      request_type: 'food',
      status: 'pending',
      kds_status: 'queued',
      table_number: 4,
      seat_number: 2,
      notes: '1x Wagyu Sliders',
      created_at: new Date().toISOString(),
    });

    const attemptKey = 'kds_bump:kds-req-101:queued:preparing';
    const queued = await oq.enqueueOfflineWrite({
      id: attemptKey,
      attempt_key: attemptKey,
      action_type: 'kds_ticket_bump',
      method: 'PATCH',
      body: {
        request_id: 'kds-req-101',
        status: 'in_progress',
        attempt_key: attemptKey,
      },
    });
    expect(queued).toBeTruthy();
    expect(queued.url).toBe('/api/commander/services/kds');
    expect(queued.method).toBe('PATCH');
    expect(queued.idempotency_key).toBe(attemptKey);

    const floorHdrs = await staffHeader(STAFF_FLOOR);
    const replayFetcher = vi.fn(async (url, init) => {
      expect(url).toBe('/api/commander/services/kds');
      expect(init.method).toBe('PATCH');
      expect(init.headers['X-Idempotency-Key']).toBe(attemptKey);
      expect(init.headers['Content-Type']).toBe('application/json');
      const apiRes = await call(kdsHandler, {
        method: init.method,
        headers: { ...floorHdrs, ...init.headers },
        body: JSON.parse(init.body),
      });
      return {
        ok: apiRes.statusCode >= 200 && apiRes.statusCode < 300,
        status: apiRes.statusCode,
        json: async () => apiRes.body,
      };
    });

    const replayResult = await oq.replayOfflineQueue(replayFetcher);
    expect(replayResult).toMatchObject({ flushed: 1, failed: 0, remaining: 0 });
    expect(replayFetcher).toHaveBeenCalledTimes(1);
    expect(harness.db.tables.commander_service_requests[0].kds_status).toBe('preparing');
    expect(harness.db.tables.commander_service_requests[0].status).toBe('in_progress');
  });
});

// ============================================================================
// P8-09: /api/health Boolean Capabilities (Zero Secrets) & GoLiveReadinessChecklist
// ============================================================================
describe('P8-09 - /api/health Boolean Capabilities & Operator GoLiveReadinessChecklist', () => {
  it('exposes strictly boolean capabilities on GET /api/health without leaking any secret value, prefix, or length', async () => {
    vi.resetModules();
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'super-secret-srv-role-999';
    process.env.ACCOUNTING_TOKEN_KEY = 'super-secret-tin-key-888';
    process.env.TWILIO_ACCOUNT_SID = 'AC_super_secret_sid_777';
    process.env.TWILIO_AUTH_TOKEN = 'twilio_super_secret_tok_666';
    process.env.VAPID_PRIVATE_KEY = 'vapid_super_secret_priv_555';
    process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = 'vapid_pub_444';
    process.env.STRIPE_SECRET_KEY = 'sk_live_super_secret_333';

    const { default: healthHandler } = await import('../../pages/api/health.js');
    const resFull = await call(healthHandler, { method: 'GET' });
    expect(resFull.statusCode).toBe(200);
    expect(resFull.body.capabilities).toEqual({
      tin_crypto_configured: true,
      twilio_configured: true,
      webpush_configured: true,
      stripe_configured: true,
    });
    for (const val of Object.values(resFull.body.capabilities)) {
      expect(typeof val).toBe('boolean');
    }

    const serialized = JSON.stringify(resFull.body);
    for (const secretFragment of [
      'super-secret-srv-role-999',
      'super-secret-tin-key-888',
      'AC_super_secret_sid_777',
      'twilio_super_secret_tok_666',
      'vapid_super_secret_priv_555',
      'sk_live_super_secret_333',
      'sk_live',
    ]) {
      expect(serialized).not.toContain(secretFragment);
    }

    // Clear integration keys -> all 4 booleans flip cleanly to false
    delete process.env.ACCOUNTING_TOKEN_KEY;
    delete process.env.TWILIO_ACCOUNT_SID;
    delete process.env.TWILIO_AUTH_TOKEN;
    delete process.env.VAPID_PRIVATE_KEY;
    delete process.env.STRIPE_SECRET_KEY;

    const resEmpty = await call(healthHandler, { method: 'GET' });
    expect(resEmpty.statusCode).toBe(200);
    expect(resEmpty.body.capabilities).toEqual({
      tin_crypto_configured: false,
      twilio_configured: false,
      webpush_configured: false,
      stripe_configured: false,
    });
  });

  it('evaluates GoLiveReadinessChecklist across all 5 pre-opening categories and dynamically mounts on dashboard.js & SystemInfoDetails.jsx', () => {
    const dashSrc = read('pages/commander/dashboard.js');
    expect(dashSrc).toMatch(/GoLiveReadinessChecklist\s*=\s*dynamic\(/);

    const unready = evaluateGoLiveChecklist({
      healthPayload: { capabilities: { tin_crypto_configured: false, twilio_configured: false, webpush_configured: false, stripe_configured: false } },
      tablesPayload: { tables: [] },
      gamesPayload: { games: [] },
      staffPayload: { staff: [] },
      settingsPayload: {},
    });
    expect(unready.allReady).toBe(false);
    expect(unready.readyCount).toBe(0);
    expect(unready.items.map((i) => i.href)).toEqual([
      '/commander/tables',
      '/commander/staff',
      '/commander/reports/tax-compliance',
      '/commander/settings#notifications',
      '/commander/displays',
    ]);

    const ready = evaluateGoLiveChecklist({
      healthPayload: { capabilities: { tin_crypto_configured: true, twilio_configured: true, webpush_configured: true, stripe_configured: true } },
      tablesPayload: { tables: [{ id: 't1', table_number: 1 }] },
      gamesPayload: { games: [{ id: 'g1', game_type: 'NLH' }] },
      staffPayload: { staff: [{ id: 's1', role: 'owner', is_active: true, has_pin: true }] },
      settingsPayload: {
        venue_profile: { name: 'Cobalt Palace Poker' },
        desk_customization: { tc_config: { payer_ein: '74-1234567' } },
      },
    });
    expect(ready.allReady).toBe(true);
    expect(ready.readyCount).toBe(5);
  });

  it('enforces #SMARTERDESIGN Cobalt hygiene, zero banned baby-blue hexes, zero U+2013/U+2014 dashes, zero window.open, and valid docs/phase8-es-lane-b.json', () => {
    const laneBFiles = [
      'src/components/commander/system/OutboundWebhooksPanel.jsx',
      'src/components/commander/system/OrphanMediaSweepPanel.jsx',
      'src/components/commander/system/GoLiveReadinessChecklist.jsx',
      'src/lib/commander/freerollSmsReplyProcessor.js',
      'src/lib/commander/offlineQueue.js',
      'pages/api/health.js',
    ];

    for (const rel of laneBFiles) {
      const src = read(rel);
      expect(src.includes('\u2013'), `En-dash U+2013 found in ${rel}`).toBe(false);
      expect(src.includes('\u2014'), `Em-dash U+2014 found in ${rel}`).toBe(false);
      expect(src.includes('window.open('), `window.open found in ${rel}`).toBe(false);
      const upper = src.toUpperCase();
      for (const banned of BANNED_BABY_BLUE_HEXES) {
        expect(upper.includes(banned), `Banned baby-blue ${banned} found in ${rel}`).toBe(false);
      }
    }

    // Validate integrated staff-es.json structure & placeholder parity
    const esDict = JSON.parse(read('src/lib/commander/i18n/staff-es.json'));
    const entries = Object.entries(esDict);
    expect(entries.length).toBeGreaterThan(25);
    for (const [en, es] of entries) {
      expect(typeof es).toBe('string');
      expect(es, `Forbidden < or > in Spanish value for "${en}"`).not.toMatch(/[<>]/);
      const enPlaceholders = (en.match(/\{\{[^}]+\}\}/g) || []).sort();
      const esPlaceholders = (es.match(/\{\{[^}]+\}\}/g) || []).sort();
      expect(esPlaceholders, `Placeholder mismatch for "${en}"`).toEqual(enPlaceholders);
    }
  });
});
