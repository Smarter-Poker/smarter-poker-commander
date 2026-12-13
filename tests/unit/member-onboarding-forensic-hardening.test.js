/**
 * Forensic Hardening Anti-Regression Test Suite (Tracks 1-4)
 *
 * Permanent regression coverage for every P0, P1, and P2 fix across:
 *   Track 1 — Venue Social Pages & Provisioning (`clubAccountLink.js`, `distribution/sync.js`,
 *             `webhooks/stripe/events.js`, `create-subscription.js`, migration SQL)
 *   Track 2 — SMS Invite Delivery & Enrollment Hardening (`memberInviteSms.js`, `members/enroll.js`)
 *   Track 3 — Resend Invite API, Rotate QR, UI Concurrency/Guards & Spanish i18n
 *   Track 4 — CR80 Portrait Printing, Brother QL-820NWB Routing, Print Station & Card/Search APIs
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import Stripe from 'stripe';
import { harness, call, staffHeader, staffRow, installPinLimiter } from './helpers/w2cHarness';
import { translateString } from '../../src/lib/commander/staffTranslate.js';
import { missingSpanish } from '../../scripts/staff-spanish-coverage.mjs';

process.env.COMMANDER_SMS_HMAC_SECRET = process.env.COMMANDER_SMS_HMAC_SECRET || 'forensic-test-sms-secret';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/signupNetwork', () => ({ signupNetworkRefusal: async () => null }));
vi.mock('../../src/lib/commander/billingRelay', () => ({ callBilling: async () => ({ ok: false, error: 'not in test' }) }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('../../src/lib/commander/writeGuard', () => ({ noteWrite: (r) => r }));
const logActionMock = vi.fn(async () => null);
vi.mock('../../src/lib/commander/audit', () => ({
  logAudit: vi.fn(async () => null),
  logAction: logActionMock,
  AuditActions: {},
}));

const {
  validateMemberPhotoUrl,
  normalizeHubAvatarUrl,
  buildCanonicalSocialPagePath,
  isReservedOrUnsafeSocialSlug,
  findLinkedSocialPage,
  ensureVenueSocialPage,
  connectUserToClub,
  HUB_BASE_URL,
} = await import('../../src/lib/commander/clubAccountLink.js');
const {
  buildMemberInviteSmsBody,
  sendMemberInviteSms,
} = await import('../../src/lib/commander/memberInviteSms.js');
const {
  getMemberCardPrintPrefs,
  setMemberCardPrintPrefs,
  getCardCr80PhotoPref,
  setCardCr80PhotoPref,
  resolvePrintableCardPhotoUrl,
  buildMemberCardPrintHtml,
  buildEnrollmentCombinedPrintHtml,
  autoPrintMemberCard,
  autoPrintEnrollmentDocs,
} = await import('../../src/lib/commander/memberCardPrint.js');
const {
  printHtmlSilentlyViaDesktop,
} = await import('../../src/lib/commander/escposPrinter.js');
const {
  buildThermalReceiptsForJob,
} = await import('../../src/lib/commander/receiptTemplates.js');
const { default: distributionSyncHandler } = await import('../../pages/api/distribution/sync.js');
const { default: enrollHandler } = await import('../../pages/api/members/enroll.js');
const { default: resendInviteHandler } = await import('../../pages/api/members/[id]/resend-invite.js');
const { default: rotateQrHandler } = await import('../../pages/api/members/[id]/rotate-qr.js');
const { default: cardHandler } = await import('../../pages/api/members/card.js');
const { default: searchHandler } = await import('../../pages/api/members/search.js');
const { default: stripeWebhookHandler } = await import('../../pages/api/webhooks/stripe/events.js');
const { config: printJobsConfig } = await import('../../pages/api/print-jobs/index.js');
const { _resetStaffSecondFactorPolicyCacheForTests } = await import('../../src/lib/commander/auth.js');

const ROOT = path.resolve(__dirname, '../..');
const readRepo = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const VENUE_ID = 3709;
const OWNER_AUTH_UUID = '01010101-1111-4111-8111-111111111111';
const USER_EXISTING = '22222222-2222-4222-8222-222222222222';
const HOME_GAME_PAGE_ID = '33333333-3333-4333-8333-333333333333';
const PLAN_ID = '44444444-4444-4444-8444-444444444444';
const MEM_A = '55555555-5555-4555-8555-555555555551';
const MEM_B = '55555555-5555-4555-8555-555555555552';
const MEM_EXCL = '55555555-5555-4555-8555-555555555553';
const MEM_NOTE_EXCL = '55555555-5555-4555-8555-555555555554';
const OP_REPLAY_ID = '66666666-6666-4666-8666-666666666666';

const MANAGER = staffRow('mgr-3709', VENUE_ID, 'manager', {
  pin: '4321',
  display_name: 'Maria Manager',
  user_id: OWNER_AUTH_UUID,
});
const CASHIER = staffRow('cashier-3709', VENUE_ID, 'cashier', {
  pin: '1234',
  display_name: 'Sam Cashier',
});

const SAFE_JPEG = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==';
const SAFE_HTTPS = 'https://smarter.poker/avatars/member-fresh.jpg';

function setupForensicDb(extra = {}) {
  const db = harness.reset({
    poker_venues: [
      {
        id: VENUE_ID,
        name: 'The Midway Club',
        city: 'Chicago',
        state: 'IL',
        country: 'US',
        claimed_by: OWNER_AUTH_UUID,
        social_hub_page_id: HOME_GAME_PAGE_ID,
        social_hub_page_url: '/hub/social-pages/the-midway-club',
        slug: 'the-midway-club',
      },
    ],
    social_pages: [
      {
        id: HOME_GAME_PAGE_ID,
        owner_id: OWNER_AUTH_UUID,
        name: 'The Midway Club',
        slug: 'the-midway-club',
        page_type: 'home_game',
        is_public: true,
        linked_venue_id: null,
        linked_entity_type: 'poker_venue',
        linked_entity_id: String(VENUE_ID),
        follower_count: 5,
        created_at: '2026-01-01T00:00:00.000Z',
      },
    ],
    commander_staff: [MANAGER, CASHIER],
    commander_venue_settings: [
      {
        venue_id: VENUE_ID,
        room_open: true,
        sms_notifications_enabled: true,
        desk_customization: { tc_config: { member_card_theme: 'dark' } },
      },
    ],
    commander_membership_plans: [
      {
        id: PLAN_ID,
        venue_id: VENUE_ID,
        tier: 'monthly',
        name: 'Monthly Membership',
        price_monthly: 25,
        is_active: true,
      },
    ],
    commander_members: [],
    commander_cash_transactions: [],
    commander_member_invites: [],
    commander_player_preferences: [],
    notification_preferences: [],
    newsletter_subscribers: [],
    commander_self_exclusions: [],
    commander_activity_log: [],
    staff_second_factor_policy: [],
    commander_venue_followers: [],
    page_followers: [],
    poker_near_me_favorites: [],
    social_page_followers: [],
    profiles: [
      {
        id: USER_EXISTING,
        username: 'midwayace',
        display_name: 'Ace Player',
        full_name: 'Ace Player',
        first_name: 'Ace',
        last_name: 'Player',
        email: 'ace@example.com',
        avatar_url: SAFE_HTTPS,
        birthday: '1988-05-10',
        birth_year: 1988,
        is_horse: false,
      },
    ],
    ...extra,
  });

  installPinLimiter(db);
  db.rpcHandlers.fn_sms_number_is_suppressed = () => ({ data: false, error: null });
  return db;
}

describe('Track 1 — Venue Social Pages & Provisioning Hardening', () => {
  beforeEach(() => {
    _resetStaffSecondFactorPolicyCacheForTests();
  });

  it('validateMemberPhotoUrl blocks control chars, URL credentials, and loopback/link-local/RFC1918 hosts', () => {
    const unsafe = [
      'https://user:pass@smarter.poker/avatar.jpg',
      'https://localhost/avatar.jpg',
      'https://127.0.0.1/avatar.jpg',
      'https://169.254.169.254/latest/meta-data/',
      'https://10.0.0.5/avatar.jpg',
      'https://192.168.1.50/avatar.jpg',
      'https://172.16.4.1/avatar.jpg',
      'https://172.31.255.254/avatar.jpg',
      'https://[::1]/avatar.jpg',
      'https://0.0.0.0/avatar.jpg',
      'https://printer.local/avatar.jpg',
      'https://smarter.poker/a.jpg\r\nX-Injected: 1',
      'https://smarter.poker/a\\b.jpg',
    ];
    for (const url of unsafe) {
      expect(validateMemberPhotoUrl(url).ok, url).toBe(false);
    }
    expect(validateMemberPhotoUrl(SAFE_HTTPS)).toEqual({ ok: true, value: SAFE_HTTPS });
    expect(validateMemberPhotoUrl(SAFE_JPEG)).toEqual({ ok: true, value: SAFE_JPEG });
  });

  it('buildCanonicalSocialPagePath & isReservedOrUnsafeSocialSlug enforce canonical home_game paths and reserved slugs', () => {
    expect(buildCanonicalSocialPagePath({ page_type: 'home_game', slug: 'the-midway-club' }))
      .toBe('/hub/home-games/the-midway-club');
    expect(buildCanonicalSocialPagePath({ page_type: 'venue', slug: 'club-jaqk' }))
      .toBe('/hub/social-pages/club-jaqk');

    for (const bad of [
      'club-jaqk',
      'clubjaqk',
      '005cddc8-ecd9-4cd9-aca1-b809609d1239',
      'create',
      'index',
      'manage',
      'admin',
      'settings',
      'api',
      'new',
      'edit',
      'search',
      'discover',
      'following',
      'ab',
      'a'.repeat(61),
      '11111111-2222-4333-8444-555555555555',
    ]) {
      expect(isReservedOrUnsafeSocialSlug(bad), bad).toBe(true);
    }
    expect(isReservedOrUnsafeSocialSlug('the-midway-club')).toBe(false);
  });

  it('P0-3: findLinkedSocialPage skips non-UUID social_hub_page_id and falls through cleanly', async () => {
    const db = setupForensicDb({
      poker_venues: [
        {
          id: VENUE_ID,
          name: 'The Midway Club',
          social_hub_page_id: 'not-a-uuid-legacy-value',
          social_hub_page_url: '/hub/social-pages/the-midway-club',
        },
      ],
    });
    const found = await findLinkedSocialPage(db.client, VENUE_ID, db.tables.poker_venues[0]);
    expect(found.error).toBeNull();
    expect(found.socialPage?.id).toBe(HOME_GAME_PAGE_ID);
    expect(found.socialPage?.page_type).toBe('home_game');
  });

  it('P1-1/P1-2/P1-3/P2-1: ensureVenueSocialPage returns venue_not_found, syncs home_game URL & backfills linked_venue_id, overwrites reserved slug, upserts owner follower', async () => {
    const db = setupForensicDb();

    // Non-existent venue with no venueName -> venue_not_found
    const missingRes = await ensureVenueSocialPage(db.client, { venueId: 999999 });
    expect(missingRes.ok).toBe(false);
    expect(missingRes.action).toBe('venue_not_found');

    // Existing home_game page with drifted /hub/social-pages/ URL and null linked_venue_id -> synced + backfilled!
    const syncRes = await ensureVenueSocialPage(db.client, { venueId: VENUE_ID });
    expect(syncRes.ok).toBe(true);
    expect(db.tables.poker_venues[0].social_hub_page_url).toBe('/hub/home-games/the-midway-club');
    expect(db.tables.social_pages[0].linked_venue_id).toBe(String(VENUE_ID));

    // connectUserToClub returns canonical home_game socialPagePath
    const conn = await connectUserToClub(db.client, {
      userId: USER_EXISTING,
      venueId: VENUE_ID,
      venueName: 'The Midway Club',
    });
    expect(conn.socialPagePath).toBe('/hub/home-games/the-midway-club');

    // New venue with reserved slug 'admin' -> falls back, overwrites poker_venues.slug, upserts owner follower
    db.tables.poker_venues.push({
      id: 4100,
      name: 'Admin',
      city: 'Austin',
      state: 'TX',
      slug: 'admin',
      claimed_by: OWNER_AUTH_UUID,
      social_hub_page_id: null,
      social_hub_page_url: null,
    });
    const createdRes = await ensureVenueSocialPage(db.client, { venueId: 4100 });
    expect(createdRes.ok).toBe(true);
    expect(createdRes.action).toBe('created');
    expect(createdRes.socialPage.slug).toBe('admin-4100');
    expect(db.tables.poker_venues.find((v) => v.id === 4100).slug).toBe('admin-4100');
    expect(db.tables.social_page_followers.some((f) => f.page_id === createdRes.socialPage.id && f.user_id === OWNER_AUTH_UUID && f.role === 'owner')).toBe(true);
  });

  it('P0-2: distribution/sync rejects reserved custom_slug, uses verified auth UUID (never staff.id), and syncs canonical home_game URL', async () => {
    const db = setupForensicDb();
    const hdr = await staffHeader(MANAGER);

    const badSlugRes = await call(distributionSyncHandler, {
      method: 'POST',
      headers: hdr,
      body: { custom_slug: 'admin' },
    });
    expect(badSlugRes.statusCode).toBe(400);

    const okRes = await call(distributionSyncHandler, {
      method: 'POST',
      headers: hdr,
      body: {},
    });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.body.data.social_page_url).toBe('/hub/home-games/the-midway-club');
    expect(okRes.body.data.venue.social_hub_page_url).toBe('/hub/home-games/the-midway-club');
    expect(db.tables.poker_venues[0].social_hub_page_url).toBe('/hub/home-games/the-midway-club');
    expect(db.tables.social_pages[0].owner_id).not.toBe(MANAGER.id);
  });

  it('P1-7 & P2-2: Stripe webhook provisions venue social page on activation, cancels cleanly without ReferenceError, create-subscription removes dead fallback, and migration SQL is committed', async () => {
    const stripeSrc = readRepo('pages/api/webhooks/stripe/events.js');
    expect(stripeSrc).toContain('ensureVenueSocialPage');
    const createSubSrc = readRepo('pages/api/create-subscription.js');
    expect(createSubSrc).not.toContain('/api/create-club-page');
    const migSql = readRepo('supabase/migrations/20261213082433_commander_home_game_social_url_sync.sql');
    expect(migSql).toContain("SET social_hub_page_url = '/hub/home-games/' || sp.slug");
    expect(migSql).toContain("AND sp.page_type = 'home_game'");

    // Execute handleSubscriptionCancelled via real signed customer.subscription.deleted webhook event
    const db = setupForensicDb({
      commander_subscriptions: [
        {
          id: 'sub-row-1',
          venue_id: VENUE_ID,
          stripe_subscription_id: 'sub_cancel_test_1',
          tier: 'home_game',
          status: 'active',
        },
      ],
    });
    db.rpcHandlers.claim_stripe_webhook_event = () => ({ data: { claimed: true, state: 'processing' }, error: null });
    db.rpcHandlers.complete_stripe_webhook_event = () => ({ data: { ok: true }, error: null });

    const origStripeKey = process.env.STRIPE_SECRET_KEY;
    const origWebhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
    const testWebhookSecret = 'synthetic_commander_cancel_webhook_secret';
    process.env.STRIPE_SECRET_KEY = 'synthetic_commander_cancel_api_key';
    process.env.STRIPE_WEBHOOK_SECRET = testWebhookSecret;
    try {
      const payload = JSON.stringify({
        id: 'evt_cancel_forensic_1',
        type: 'customer.subscription.deleted',
        data: {
          object: {
            id: 'sub_cancel_test_1',
            metadata: { venue_id: String(VENUE_ID) },
          },
        },
      });
      const sig = Stripe.webhooks.generateTestHeaderString({ payload, secret: testWebhookSecret });
      const req = new EventEmitter();
      req.method = 'POST';
      req.headers = { 'stripe-signature': sig };
      req.destroy = () => {};
      const res = {
        statusCode: 200,
        headers: {},
        body: null,
        setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
        status(code) { this.statusCode = code; return this; },
        json(obj) { this.body = obj; return this; },
      };
      const donePromise = stripeWebhookHandler(req, res);
      req.emit('data', Buffer.from(payload, 'utf8'));
      req.emit('end');
      await donePromise;

      expect(res.statusCode).toBe(200);
      expect(db.tables.poker_venues[0].commander_enabled).toBe(false);
      expect(db.tables.commander_subscriptions[0].status).toBe('canceled');
    } finally {
      if (origStripeKey === undefined) delete process.env.STRIPE_SECRET_KEY;
      else process.env.STRIPE_SECRET_KEY = origStripeKey;
      if (origWebhookSecret === undefined) delete process.env.STRIPE_WEBHOOK_SECRET;
      else process.env.STRIPE_WEBHOOK_SECRET = origWebhookSecret;
    }
  });

  it('Security review #2: photo URL validators block tab/control-char origin escapes, .internal/single-label, and CGNAT/reserved IPs', () => {
    // Tab/control-char relative-path origin escapes in normalizeHubAvatarUrl
    expect(normalizeHubAvatarUrl('/\t/169.254.169.254/latest/meta-data/')).toBeNull();
    expect(normalizeHubAvatarUrl('/\t/user:pass@127.0.0.1/x.png')).toBeNull();
    expect(normalizeHubAvatarUrl('/\t/evil.com/x.png')).toBeNull();
    expect(normalizeHubAvatarUrl('/avatars/safe-player.jpg')).toBe(`${HUB_BASE_URL}/avatars/safe-player.jpg`);

    // Metadata, single-label, CGNAT, benchmark, multicast, and control-char URLs in validateMemberPhotoUrl
    for (const bad of [
      'https://metadata.google.internal/computeMetadata/v1/',
      'https://intranet/admin.png',
      'https://100.64.0.1/x.png',
      'https://198.18.0.1/x.png',
      'https://224.0.0.1/x.png',
      'https://example.com/\x01a.png',
      'https://example.com/\ta.png',
      'https://example.com/a b.png',
      'https://localhost.localdomain/a.png',
    ]) {
      expect(validateMemberPhotoUrl(bad).ok, bad).toBe(false);
      expect(normalizeHubAvatarUrl(bad), bad).toBeNull();
    }
    expect(validateMemberPhotoUrl(SAFE_HTTPS)).toEqual({ ok: true, value: SAFE_HTTPS });
  });
});

describe('Track 2 — SMS Invite Delivery & Enrollment Hardening', () => {
  let origFetch;
  let origJwt;
  let origResend;

  beforeEach(() => {
    _resetStaffSecondFactorPolicyCacheForTests();
    logActionMock.mockClear();
    origFetch = globalThis.fetch;
    origJwt = process.env.SUPABASE_JWT_SECRET;
    origResend = process.env.RESEND_API_KEY;
    process.env.SUPABASE_JWT_SECRET = 'forensic-relay-secret';
    delete process.env.RESEND_API_KEY;
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
    if (origJwt === undefined) delete process.env.SUPABASE_JWT_SECRET;
    else process.env.SUPABASE_JWT_SECRET = origJwt;
    if (origResend === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = origResend;
  });

  it('P0-1 / P1-9: fail-closed TCPA opt-out across venue settings, newsletter STOP, global player prefs, and Hub notification_preferences', async () => {
    const fetchMock = vi.fn();

    // 1. Venue SMS disabled
    const db1 = setupForensicDb({
      commander_venue_settings: [{ venue_id: VENUE_ID, sms_notifications_enabled: false }],
    });
    expect(await sendMemberInviteSms({
      supabase: db1.client,
      venueId: VENUE_ID,
      phone: '(708) 387-0199',
      venueName: 'The Midway Club',
      inviteUrl: 'https://smarter.poker/club-invite/tok1',
      env: { SUPABASE_JWT_SECRET: 'sec' },
      fetchImpl: fetchMock,
    })).toEqual({ sent: false, reason: 'venue_sms_disabled' });

    // 2. Inbound STOP recorded in newsletter_subscribers
    const db2 = setupForensicDb({
      newsletter_subscribers: [{ id: 'sub-1', email: 'sms:+17083870199', is_active: false }],
    });
    expect(await sendMemberInviteSms({
      supabase: db2.client,
      venueId: VENUE_ID,
      phone: '(708) 387-0199',
      venueName: 'The Midway Club',
      inviteUrl: 'https://smarter.poker/club-invite/tok2',
      env: { SUPABASE_JWT_SECRET: 'sec' },
      fetchImpl: fetchMock,
    })).toEqual({ sent: false, optedOut: true, reason: 'sms_opted_out' });

    // 3. Global commander_player_preferences (venue_id IS NULL) mute_all / sms_enabled: false
    const db3 = setupForensicDb({
      commander_player_preferences: [
        { venue_id: null, player_id: USER_EXISTING, notification_preferences: { mute_all: true } },
      ],
    });
    expect(await sendMemberInviteSms({
      supabase: db3.client,
      venueId: VENUE_ID,
      phone: '(708) 387-0199',
      userId: USER_EXISTING,
      venueName: 'The Midway Club',
      mode: 'connected',
      clubUrl: 'https://smarter.poker/hub/home-games/the-midway-club',
      env: { SUPABASE_JWT_SECRET: 'sec' },
      fetchImpl: fetchMock,
    })).toEqual({ sent: false, optedOut: true, reason: 'sms_opted_out' });

    // 4. World Hub notification_preferences sms_enabled: false
    const db4 = setupForensicDb({
      notification_preferences: [{ user_id: USER_EXISTING, sms_enabled: false, mute_all: false }],
    });
    expect(await sendMemberInviteSms({
      supabase: db4.client,
      venueId: VENUE_ID,
      phone: '(708) 387-0199',
      userId: USER_EXISTING,
      venueName: 'The Midway Club',
      mode: 'connected',
      clubUrl: 'https://smarter.poker/hub/home-games/the-midway-club',
      env: { SUPABASE_JWT_SECRET: 'sec' },
      fetchImpl: fetchMock,
    })).toEqual({ sent: false, optedOut: true, reason: 'sms_opted_out' });

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('P0-2 / P2: checks transport before rate limits, orders venue(30)->phone(5)->global, rejects non-boolean suppression, maps Hub 422/503, and preserves STOP footer', async () => {
    const db = setupForensicDb();
    const fetchMock = vi.fn();

    // Unconfigured transport burns ZERO rate-limit RPC calls
    expect(await sendMemberInviteSms({
      supabase: db.client,
      venueId: VENUE_ID,
      phone: '(708) 387-0199',
      venueName: 'The Midway Club',
      inviteUrl: 'https://smarter.poker/club-invite/tok',
      env: {},
      fetchImpl: fetchMock,
    })).toEqual({ sent: false, reason: 'sms_unconfigured' });
    expect(db.rpcCalls.filter((c) => c.fn === 'fn_rate_limit_hit')).toHaveLength(0);

    // Non-boolean suppression return fails closed
    db.rpcHandlers.fn_sms_number_is_suppressed = () => ({ data: null, error: null });
    expect(await sendMemberInviteSms({
      supabase: db.client,
      venueId: VENUE_ID,
      phone: '(708) 387-0199',
      venueName: 'The Midway Club',
      inviteUrl: 'https://smarter.poker/club-invite/tok',
      env: { SUPABASE_JWT_SECRET: '  trimmed-secret  ' },
      fetchImpl: fetchMock,
    })).toEqual({ sent: false, reason: 'suppression_check_failed' });

    // Restore strict false suppression and verify Hub 422 sms_opted_out & 503 mappings + rate-limit ordering
    db.rpcHandlers.fn_sms_number_is_suppressed = () => ({ data: false, error: null });
    fetchMock
      .mockResolvedValueOnce({ ok: false, status: 422, json: async () => ({ reason: 'sms_opted_out' }) })
      .mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({ reason: 'suppression_check_unavailable' }) })
      .mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({ reason: 'opt_out_check_unavailable' }) })
      .mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({ reason: 'twilio_account_unavailable' }) });

    expect(await sendMemberInviteSms({
      supabase: db.client,
      venueId: VENUE_ID,
      phone: '(708) 387-0199',
      venueName: 'The Midway Club',
      inviteUrl: 'https://smarter.poker/club-invite/tok',
      env: { SUPABASE_JWT_SECRET: '  trimmed-secret  ' },
      fetchImpl: fetchMock,
    })).toEqual({ sent: false, optedOut: true, reason: 'sms_opted_out', transport: 'relay' });

    const rlOrder = db.rpcCalls.filter((c) => c.fn === 'fn_rate_limit_hit').map((c) => c.args.p_identifier_type);
    expect(rlOrder.slice(0, 2)).toEqual(['venue', 'phone']);

    expect((await sendMemberInviteSms({
      supabase: db.client,
      venueId: VENUE_ID,
      phone: '(708) 387-0199',
      venueName: 'The Midway Club',
      inviteUrl: 'https://smarter.poker/club-invite/tok',
      env: { SUPABASE_JWT_SECRET: 'trimmed-secret' },
      fetchImpl: fetchMock,
    })).reason).toBe('suppression_check_failed');

    expect((await sendMemberInviteSms({
      supabase: db.client,
      venueId: VENUE_ID,
      phone: '(708) 387-0199',
      venueName: 'The Midway Club',
      inviteUrl: 'https://smarter.poker/club-invite/tok',
      env: { SUPABASE_JWT_SECRET: 'trimmed-secret' },
      fetchImpl: fetchMock,
    })).reason).toBe('preferences_check_failed');

    expect((await sendMemberInviteSms({
      supabase: db.client,
      venueId: VENUE_ID,
      phone: '(708) 387-0199',
      venueName: 'The Midway Club',
      inviteUrl: 'https://smarter.poker/club-invite/tok',
      env: { SUPABASE_JWT_SECRET: 'trimmed-secret' },
      fetchImpl: fetchMock,
    })).reason).toBe('sms_unconfigured');

    // Control characters stripped and STOP footer preserved even on very long inputs
    const longBody = buildMemberInviteSmsBody({
      venueName: `Club\x00\x07\n ${'X'.repeat(240)}`,
      mode: 'invite',
      inviteUrl: `https://smarter.poker/club-invite/${'a'.repeat(180)}`,
    });
    expect(longBody.length).toBeLessThanOrEqual(320);
    expect(longBody).toMatch(/Reply STOP To Opt Out\.$/);
    expect(/[\x00-\x1f\x7f]/.test(longBody)).toBe(false);
  });

  it('P1-6..P1-11: enroll.js parses send_sms strictly, uses canonical home_game URL, returns member_card_theme, logs audit without raw token, and stays 201 on invite error', async () => {
    const db = setupForensicDb();
    const sentEmails = [];
    globalThis.fetch = vi.fn(async (url, opts) => {
      if (String(url).includes('/api/internal/commander-email')) {
        sentEmails.push(JSON.parse(JSON.parse(opts.body).payload));
        return { ok: true, status: 200, json: async () => ({ ok: true, id: 'em_1' }) };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true, sid: 'sm_1' }) };
    });

    db.rpcHandlers.commander_enroll_member_with_payment = (params) => {
      const created = {
        id: MEM_A,
        venue_id: params.p_venue,
        ...params.p_member,
        user_id: USER_EXISTING,
        membership_tier: 'monthly',
        membership_status: 'active',
        membership_expires: '2027-01-12T00:00:00.000Z',
      };
      db.tables.commander_members.push(created);
      return {
        data: {
          member: created,
          transaction: { id: 'tx-1', venue_id: params.p_venue, type: 'membership', amount: 25 },
          member_id: created.id,
          plan_name: 'Monthly Membership',
          expires_at: created.membership_expires,
          replayed: false,
        },
        error: null,
      };
    };

    const res = await call(enrollHandler, {
      method: 'POST',
      headers: await staffHeader(CASHIER),
      body: {
        venue_id: VENUE_ID,
        first_name: 'Ace',
        last_name: 'Player',
        date_of_birth: '1988-05-10',
        id_number: 'D987-6543-2109',
        email: 'ace@example.com',
        phone: '(708) 387-0199',
        plan_id: PLAN_ID,
        payment_method: 'cash',
        amount_collected: 25,
        waiver_accepted: true,
        staff_pin: '1234',
        operation_id: OP_REPLAY_ID,
        send_sms: 'no',
      },
    });
    expect(res.statusCode).toBe(201);
    expect(res.body.data.member_card_theme).toBe('dark');
    expect(res.body.data.account_link.sms_reason).toBe('skipped_by_staff');
    expect(sentEmails[0].html).toContain('/hub/home-games/the-midway-club');
    expect(logActionMock).toHaveBeenCalled();
    expect(JSON.stringify(logActionMock.mock.calls)).not.toContain('/club-invite/');
  });

  it('Security review #3 & #5: enroll.js fails closed on email lookup error (503), enforces self-exclusion (403/503), sanitizes email_reason, and expires undelivered invites', async () => {
    const hdr = await staffHeader(CASHIER);
    const makeEnrollBody = (overrides = {}) => ({
      venue_id: VENUE_ID,
      first_name: 'Ace',
      last_name: 'Player',
      date_of_birth: '1988-05-10',
      id_number: 'D987-6543-2109',
      email: 'newplayer@example.com',
      phone: '(708) 387-0199',
      plan_id: PLAN_ID,
      payment_method: 'cash',
      amount_collected: 25,
      waiver_accepted: true,
      staff_pin: '1234',
      operation_id: OP_REPLAY_ID,
      send_sms: false,
      ...overrides,
    });

    const injectTableSelectError = (db, tableName, message) => {
      const origFrom = db.client.from;
      db.client.from = (name) => {
        if (name === tableName) {
          const failResult = { data: null, error: { message } };
          const chain = {
            select: () => chain,
            eq: () => chain,
            ilike: () => chain,
            is: () => chain,
            in: () => chain,
            or: () => chain,
            order: () => chain,
            limit: () => chain,
            maybeSingle: () => ({ then: (ok, bad) => Promise.resolve(failResult).then(ok, bad) }),
            single: () => ({ then: (ok, bad) => Promise.resolve(failResult).then(ok, bad) }),
            then: (ok, bad) => Promise.resolve(failResult).then(ok, bad),
          };
          return chain;
        }
        return origFrom(name);
      };
    };

    // 1. Fail closed (503) when email account lookup errors (never invokes enrollment RPC)
    const dbLookupErr = setupForensicDb();
    let rpcCalled = false;
    dbLookupErr.rpcHandlers.commander_enroll_member_with_payment = () => {
      rpcCalled = true;
      return { data: null, error: { message: 'should_not_run' } };
    };
    injectTableSelectError(dbLookupErr, 'profiles', 'db timeout');
    const resLookupErr = await call(enrollHandler, {
      method: 'POST',
      headers: hdr,
      body: makeEnrollBody(),
    });
    expect(resLookupErr.statusCode).toBe(503);
    expect(resLookupErr.body.code).toBe('ACCOUNT_LOOKUP_UNAVAILABLE');
    expect(rpcCalled).toBe(false);

    // 2. Self-excluded player in commander_self_exclusions -> 403 before enrollment RPC
    const dbExcluded = setupForensicDb({
      commander_self_exclusions: [
        {
          id: 'excl-net-1',
          player_id: USER_EXISTING,
          venue_id: null,
          exclusion_type: 'self_exclusion',
          exclusion_status: 'active',
          scope: 'network',
          reason: 'Network Self Exclusion',
          expires_at: null,
          lifted_at: null,
        },
      ],
    });
    rpcCalled = false;
    dbExcluded.rpcHandlers.commander_enroll_member_with_payment = () => {
      rpcCalled = true;
      return { data: null, error: { message: 'should_not_run' } };
    };
    const resExcl = await call(enrollHandler, {
      method: 'POST',
      headers: hdr,
      body: makeEnrollBody({ email: 'ace@example.com' }),
    });
    expect(resExcl.statusCode).toBe(403);
    expect(resExcl.body.code).toBe('MEMBER_RESTRICTED');
    expect(rpcCalled).toBe(false);

    // 3. Active [SELF_EXCLUSION:...] note tag -> 403 before enrollment RPC
    const dbNoteExcl = setupForensicDb();
    rpcCalled = false;
    dbNoteExcl.rpcHandlers.commander_enroll_member_with_payment = () => {
      rpcCalled = true;
      return { data: null, error: { message: 'should_not_run' } };
    };
    const resNoteExcl = await call(enrollHandler, {
      method: 'POST',
      headers: hdr,
      body: makeEnrollBody({ notes: '[SELF_EXCLUSION:type=self_exclusion;until=permanent]' }),
    });
    expect(resNoteExcl.statusCode).toBe(403);
    expect(resNoteExcl.body.code).toBe('MEMBER_RESTRICTED');
    expect(rpcCalled).toBe(false);

    // 4. Exclusion DB lookup failure -> 503 fail closed before enrollment RPC
    const dbRgErr = setupForensicDb();
    rpcCalled = false;
    dbRgErr.rpcHandlers.commander_enroll_member_with_payment = () => {
      rpcCalled = true;
      return { data: null, error: { message: 'should_not_run' } };
    };
    injectTableSelectError(dbRgErr, 'commander_self_exclusions', 'rg lookup down');
    const resRgErr = await call(enrollHandler, {
      method: 'POST',
      headers: hdr,
      body: makeEnrollBody({ email: 'ace@example.com' }),
    });
    expect(resRgErr.statusCode).toBe(503);
    expect(resRgErr.body.code).toBe('EXCLUSION_CHECK_UNAVAILABLE');
    expect(rpcCalled).toBe(false);

    // 5. Raw email error reason sanitized + undelivered invite token immediately expired
    const dbUndel = setupForensicDb({ commander_member_invites: [] });
    dbUndel.rpcHandlers.commander_enroll_member_with_payment = (params) => {
      const created = {
        id: MEM_A,
        venue_id: params.p_venue,
        ...params.p_member,
        user_id: null,
        membership_tier: 'monthly',
        membership_status: 'active',
        membership_expires: '2027-01-12T00:00:00.000Z',
      };
      dbUndel.tables.commander_members.push(created);
      return {
        data: {
          member: created,
          transaction: { id: 'tx-undel', venue_id: params.p_venue, type: 'membership', amount: 25 },
          member_id: created.id,
          plan_name: 'Monthly Membership',
          expires_at: created.membership_expires,
          replayed: false,
        },
        error: null,
      };
    };
    globalThis.fetch = vi.fn(async () => ({
      ok: false,
      status: 500,
      json: async () => ({ error: 'RAW_SENSITIVE_SMTP_TRACE_ENROLL' }),
    }));
    const resUndel = await call(enrollHandler, {
      method: 'POST',
      headers: hdr,
      body: makeEnrollBody({ email: 'brandnew@example.com', send_sms: false }),
    });
    expect(resUndel.statusCode).toBe(201);
    expect(resUndel.body.data.account_link.email_sent).toBe(false);
    expect(resUndel.body.data.account_link.reason).toBe('email_send_failed');
    expect(JSON.stringify(resUndel.body)).not.toContain('RAW_SENSITIVE_SMTP_TRACE_ENROLL');
    expect(resUndel.body.data.account_link.invite_expires_at).toBeNull();
    expect(dbUndel.tables.commander_member_invites).toHaveLength(1);
    expect(new Date(dbUndel.tables.commander_member_invites[0].expires_at).getTime()).toBeLessThanOrEqual(Date.now() + 5000);
  });
});

describe('Track 3 — Resend Invite API, Rotate QR, UI & Spanish i18n Hardening', () => {
  let origFetch;
  let origJwt;
  let origResend;

  beforeEach(() => {
    _resetStaffSecondFactorPolicyCacheForTests();
    origFetch = globalThis.fetch;
    origJwt = process.env.SUPABASE_JWT_SECRET;
    origResend = process.env.RESEND_API_KEY;
    process.env.SUPABASE_JWT_SECRET = 'forensic-relay-secret';
    delete process.env.RESEND_API_KEY;
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
    if (origJwt === undefined) delete process.env.SUPABASE_JWT_SECRET;
    else process.env.SUPABASE_JWT_SECRET = origJwt;
    if (origResend === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = origResend;
  });

  it('P0-1 / P0-2 / P1-1 / P1-2 / P2: resend-invite enforces UUID, self-exclusion fail-closed, 409 on dup link, order-safe token rotation, safe email_reason, invalid_phone', async () => {
    const db = setupForensicDb({
      commander_members: [
        {
          id: MEM_A,
          venue_id: VENUE_ID,
          first_name: 'Ace',
          last_name: 'DupTarget',
          email: 'ace@example.com',
          phone: '555',
          user_id: null,
          membership_status: 'active',
        },
        {
          id: MEM_B,
          venue_id: VENUE_ID,
          first_name: 'Already',
          last_name: 'Holder',
          email: 'holder@example.com',
          user_id: USER_EXISTING,
          membership_status: 'active',
        },
        {
          id: MEM_EXCL,
          venue_id: VENUE_ID,
          first_name: 'Self',
          last_name: 'Excluded',
          email: 'excl@example.com',
          user_id: null,
          membership_status: 'self_excluded',
        },
        {
          id: MEM_NOTE_EXCL,
          venue_id: VENUE_ID,
          first_name: 'Note',
          last_name: 'Excluded',
          email: 'noteexcl@example.com',
          user_id: null,
          membership_status: 'active',
          notes: '[SELF_EXCLUSION:type=self_exclusion;until=permanent]',
        },
      ],
    });
    const hdr = await staffHeader(CASHIER);
    const fetchMock = vi.fn(async () => ({ ok: false, status: 500, json: async () => ({ error: 'RAW_SENSITIVE_SMTP_TRACE' }) }));
    globalThis.fetch = fetchMock;

    // P1-1: Invalid UUID -> 400
    const badId = await call(resendInviteHandler, { method: 'POST', query: { id: 'bad-id' }, headers: hdr });
    expect(badId.statusCode).toBe(400);

    // P0-2: self_excluded status & active [SELF_EXCLUSION:...] note -> 403
    expect((await call(resendInviteHandler, { method: 'POST', query: { id: MEM_EXCL }, headers: hdr })).statusCode).toBe(403);
    expect((await call(resendInviteHandler, { method: 'POST', query: { id: MEM_NOTE_EXCL }, headers: hdr })).statusCode).toBe(403);

    // P0-1: Existing user already linked to another member -> 409 ALREADY_LINKED and ZERO external notifications!
    const dupRes = await call(resendInviteHandler, { method: 'POST', query: { id: MEM_A }, headers: hdr });
    expect(dupRes.statusCode).toBe(409);
    expect(dupRes.body.error.code).toBe('ALREADY_LINKED');
    expect(fetchMock).not.toHaveBeenCalled();

    // P1-2 & P2-1 & P2-3: Unregistered member with prior valid invite + malformed phone + provider failure
    const MEM_ROT = '55555555-5555-4555-8555-555555555559';
    const PRIOR_INVITE_ID = '77777777-7777-4777-8777-777777777771';
    const futureExp = '2027-06-01T00:00:00.000Z';
    db.tables.commander_members.push({
      id: MEM_ROT,
      venue_id: VENUE_ID,
      first_name: 'Fresh',
      last_name: 'Player',
      email: 'fresh.player@example.com',
      phone: '123',
      user_id: null,
      membership_status: 'active',
    });
    db.tables.commander_member_invites.push({
      id: PRIOR_INVITE_ID,
      venue_id: VENUE_ID,
      member_id: MEM_ROT,
      email: 'fresh.player@example.com',
      token_hash: 'a'.repeat(64),
      expires_at: futureExp,
      claimed_at: null,
    });

    const failedDelivery = await call(resendInviteHandler, {
      method: 'POST',
      query: { id: MEM_ROT },
      headers: hdr,
      body: { send_sms: true },
    });
    expect(failedDelivery.statusCode).toBe(200);
    expect(failedDelivery.body.data.mode).toBe('invite_created');
    expect(failedDelivery.body.data.email_reason).toBe('email_send_failed');
    expect(JSON.stringify(failedDelivery.body)).not.toContain('RAW_SENSITIVE_SMTP_TRACE');
    expect(failedDelivery.body.data.sms_reason).toBe('invalid_phone');
    // Prior valid invite was NOT expired because delivery failed, while newly minted token #2 WAS rolled back!
    const priorRow = db.tables.commander_member_invites.find((r) => r.id === PRIOR_INVITE_ID);
    expect(priorRow.expires_at).toBe(futureExp);
    const undeliveredRow = db.tables.commander_member_invites.find((r) => r.id !== PRIOR_INVITE_ID);
    expect(new Date(undeliveredRow.expires_at).getTime()).toBeLessThanOrEqual(Date.now() + 5000);

    // Now succeed delivery -> prior unclaimed invite IS expired cleanly!
    globalThis.fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ ok: true, id: 'ok_email' }) }));
    const okDelivery = await call(resendInviteHandler, {
      method: 'POST',
      query: { id: MEM_ROT },
      headers: hdr,
      body: { send_sms: false },
    });
    expect(okDelivery.statusCode).toBe(200);
    expect(okDelivery.body.data.mode).toBe('invite_sent');
    expect(new Date(priorRow.expires_at).getTime()).toBeLessThanOrEqual(Date.now() + 5000);
  });

  it('P1-8 & Security review #4: rotate-qr validates UUID (400) before DB query and returns effective_photo_url on rotated member', async () => {
    const hdr = await staffHeader(CASHIER);
    setupForensicDb({
      commander_members: [
        {
          id: MEM_A,
          venue_id: VENUE_ID,
          first_name: 'Ace',
          last_name: 'Player',
          member_number: 'MID-100',
          qr_code: 'CMD-3709-old11111',
          user_id: USER_EXISTING,
          photo_url: SAFE_JPEG,
          membership_status: 'active',
        },
      ],
    });
    const badId = await call(rotateQrHandler, {
      method: 'POST',
      query: { id: 'not-a-valid-uuid' },
      headers: hdr,
      body: { reason: 'Lost Card' },
    });
    expect(badId.statusCode).toBe(400);

    const res = await call(rotateQrHandler, {
      method: 'POST',
      query: { id: MEM_A },
      headers: hdr,
      body: { reason: 'Lost Card' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.member.effective_photo_url).toBe(SAFE_HTTPS);
  });

  it('P1-11: fixed Spanish core keys translate cleanly via splitCore and all touched member UI screens have 0 missing entries', () => {
    const dict = JSON.parse(readRepo('src/lib/commander/i18n/staff-es.json'));
    for (const phrase of [
      'Sending Invite...',
      'Existing Account Linked & Notified (Email & SMS)',
      'Signup & Profile Photo Link Sent (Email & SMS)',
      'Invite Created (Pending Delivery)',
      'Invite Token Refreshed, Delivery Unavailable Right Now.',
      'Could Not Print Member Card',
      'SMS Skipped: Club SMS Notifications Disabled',
      'Member Photo Prints On CR80 Plastic Cards Only.',
    ]) {
      const translated = translateString(phrase, dict);
      expect(translated, phrase).toBeTruthy();
      expect(translated, phrase).not.toBe(phrase);
    }

    const missing = missingSpanish(dict, [
      'pages/commander/members.js',
      'pages/commander/members/[id].js',
      'pages/commander/print-station.js',
      'src/components/commander/members/LinkedPlayerAccountCard.jsx',
      'src/components/commander/members/AddMemberModal.jsx',
      'src/components/commander/cashier/PrintMemberCardModal.jsx',
      'vendor/commander-shared/src/components/commander/members/MemberDetailPanel.jsx',
    ]);
    expect(missing).toEqual([]);
  });
});

describe('Track 4 — CR80 Portrait Printing, Brother QL-820NWB Routing, Print Station & Card APIs', () => {
  it('P1-6 / P1-7 / P2: safe localStorage guard, fresh linked avatar preference, CR80 portrait CSS & mm-fixed combined HTML', () => {
    const origWindow = globalThis.window;
    globalThis.window = {};
    Object.defineProperty(globalThis.window, 'localStorage', {
      configurable: true,
      get() { throw new Error('SecurityError'); },
    });
    try {
      expect(getMemberCardPrintPrefs()).toEqual({
        format: '80mm',
        mode: 'auto',
        theme: 'light',
        density: 'crisp',
        copies: 1,
        autoPrintOnEnroll: true,
      });
      expect(setMemberCardPrintPrefs({ format: 'CR80', theme: 'DARK' })).toEqual({
        format: 'cr80',
        mode: 'auto',
        theme: 'dark',
        density: 'crisp',
        copies: 1,
        autoPrintOnEnroll: true,
      });
      expect(getCardCr80PhotoPref()).toBe(true);
      expect(setCardCr80PhotoPref(false)).toBe(false);
    } finally {
      globalThis.window = origWindow;
    }

    // Prefer fresh linked_profile.avatar_url over stale effective_photo_url & normalize relative path
    expect(resolvePrintableCardPhotoUrl({
      effective_photo_url: SAFE_JPEG,
      linked_profile: { avatar_url: '/avatars/new-player.jpg' },
    })).toBe(`${HUB_BASE_URL}/avatars/new-player.jpg`);

    const cr80Html = buildMemberCardPrintHtml(
      {
        first_name: 'Ace',
        last_name: 'Player',
        member_number: 'MID-42',
        qr_code: 'CMD-3709-abcd1234',
        membership_tier: 'yearly',
        photo_url: SAFE_JPEG,
      },
      { venueName: 'The Midway Club', format: 'CR80', includePhoto: true },
    );
    expect(cr80Html).toContain('size: 86mm 54mm');
    expect(cr80Html).toContain('height: 44vh; max-height: 24mm');
    expect(cr80Html).toContain('min-width: 0; overflow: hidden');
    expect(cr80Html).toContain('.flank-right-stack .tier { font-size: 3.1vw; padding: 1mm 0.6mm; }');

    const combined = buildEnrollmentCombinedPrintHtml(
      '<html><head><style>@page{size:80mm auto;}</style></head><body><div>RECEIPT</div></body></html>',
      cr80Html,
      'Ace Player',
    );
    expect(combined).toContain('.enroll-card-page { -webkit-print-color-adjust: exact; print-color-adjust: exact; }');
    expect(combined).toContain('width: 62mm; height: 48mm');
    expect(combined).toContain('width: 25mm; height: 25mm');
    expect(combined).toContain('height: 22mm; max-height: 22mm');
  });

  it('P0-1 / P0-2 / P0-3: Brother QL-820NWB sticker routing, CR80 thermal avoidance, and Print Station CR80/dark HTML preservation', async () => {
    const origWindow = globalThis.window;
    const printSilent = vi.fn(async (_html, deviceName) => ({ ok: true, printed: true, deviceName }));
    const printers = [
      { name: 'Brother QL-820NWB', displayName: 'Brother QL-820NWB', isStarTsp100: false, isThermalReceiptPrinter: false },
      { name: 'Star TSP143III', displayName: 'Star TSP143III', isStarTsp100: true, isThermalReceiptPrinter: true },
    ];
    globalThis.window = {
      clubCommanderLanPrinter: {
        discover: vi.fn(async () => ({ ok: true, printers: [] })),
        probe: vi.fn(async () => ({ ok: true, reachable: false })),
        printRaw: vi.fn(async () => ({ ok: false })),
        listSystemPrinters: vi.fn(async () => ({ ok: true, printers })),
        printSilent,
      },
      localStorage: { getItem: () => null, setItem: () => {} },
    };

    try {
      // 62x48mm sticker with Brother QL present -> selects Brother QL-820NWB
      const qlRes = await printHtmlSilentlyViaDesktop('<html><body>STICKER</body></html>', {
        preferLabelPrinter: true,
        requireLabelPrinter: true,
      });
      expect(qlRes).toEqual({ printed: true, fallback: false, deviceName: 'Brother QL-820NWB' });

      // CR80 plastic card -> avoids BOTH Brother QL AND Star TSP100III!
      printSilent.mockClear();
      const cr80Res = await printHtmlSilentlyViaDesktop('<html><body>CR80</body></html>', {
        preferLabelPrinter: false,
        avoidThermalReceipt: true,
      });
      expect(cr80Res.printed).toBe(false);
      expect(cr80Res.skippedThermalReceipt).toBe(true);
      expect(printSilent).not.toHaveBeenCalled();

      // Without Brother QL installed, requireLabelPrinter returns noLabelPrinter so Star TSP100III fallback runs
      globalThis.window.clubCommanderLanPrinter.listSystemPrinters = vi.fn(async () => ({
        ok: true,
        printers: [printers[1]],
      }));
      const noLabelRes = await printHtmlSilentlyViaDesktop('<html><body>STICKER</body></html>', {
        preferLabelPrinter: true,
        requireLabelPrinter: true,
      });
      expect(noLabelRes.printed).toBe(false);
      expect(noLabelRes.noLabelPrinter).toBe(true);
    } finally {
      globalThis.window = origWindow;
    }

    // Print Station buildThermalReceiptsForJob forces HTML print for CR80 & dark cards, and uses minimal payload for light 80mm
    expect(buildThermalReceiptsForJob({
      payload: { receipts: [{ receipt_kind: 'member_card', qr_code: 'CMD-1-1', card_format: 'cr80' }] },
    })).toEqual([]);
    expect(buildThermalReceiptsForJob({
      payload: { receipts: [{ receipt_kind: 'member_card', qr_code: 'CMD-1-1', card_format: '80mm', card_theme: 'dark' }] },
    })).toEqual([]);
    const light80 = buildThermalReceiptsForJob({
      payload: { receipts: [{ receipt_kind: 'member_card', venue_name: 'The Midway Club', member_name: 'Ace Player', member_number: 'MID-1', qr_code: 'CMD-3709-1', membership_tier: 'yearly', card_format: '80mm', card_theme: 'light' }] },
    });
    expect(light80).toHaveLength(1);
    expect(light80[0].footer).toEqual([]);

    // Print Station HTML honors queued card_format, include_photo & photo_url
    const queued = [];
    const origWin2 = globalThis.window;
    globalThis.window = { localStorage: { getItem: () => null, setItem: () => {} } };
    try {
      await autoPrintMemberCard(
        { id: MEM_A, first_name: 'Ace', last_name: 'Player', member_number: 'MID-1', qr_code: 'CMD-3709-1', photo_url: SAFE_JPEG },
        { venueName: 'The Midway Club', format: 'cr80', mode: 'print_station', theme: 'dark', includePhoto: true, queueFn: async (r) => { queued.push(r); return true; } },
      );
      expect(queued[0]).toMatchObject({
        receipt_kind: 'member_card',
        member_id: MEM_A,
        card_format: 'cr80',
        include_photo: true,
        photo_url: SAFE_JPEG,
        card_theme: 'dark',
      });
      const psHtml = buildMemberCardPrintHtml(queued[0], {
        venueName: queued[0].venue_name,
        format: queued[0].card_format,
        theme: queued[0].card_theme,
        includePhoto: queued[0].include_photo,
      });
      expect(psHtml).toContain('size: 86mm 54mm');
      expect(psHtml).toContain(`src="${SAFE_JPEG}"`);

      const printStationSrc = readRepo('pages/commander/print-station.js');
      expect(printStationSrc).toContain('buildMemberCardBatchHtml');
      expect(printStationSrc).toContain('data.card_format || data.format');
      expect(printStationSrc).toContain('include_photo !== undefined');
      expect(printStationSrc).toContain('avoidThermalReceipt: cardFormat === \'cr80\'');
      expect(printStationSrc).toContain('getCardCr80PhotoPref()');
    } finally {
      globalThis.window = origWin2;
    }
  });

  it('P0-4 / P1-9 / P1-10: print-jobs 4mb limit, card.js UUID + theme, search.js photo_url, and UI wiring contracts', async () => {
    expect(printJobsConfig?.api?.bodyParser?.sizeLimit).toBe('4mb');

    setupForensicDb({
      commander_members: [
        {
          id: MEM_A,
          venue_id: VENUE_ID,
          first_name: 'Ace',
          last_name: 'Player',
          member_number: 'MID-001',
          qr_code: 'CMD-3709-abc12345',
          user_id: USER_EXISTING,
          photo_url: SAFE_JPEG,
          membership_status: 'active',
        },
      ],
    });
    const hdr = await staffHeader(CASHIER);

    const badCard = await call(cardHandler, { method: 'GET', query: { memberId: 'not-a-uuid' }, headers: hdr });
    expect(badCard.statusCode).toBe(400);
    expect(badCard.body.error.code).toBe('VALIDATION_ERROR');

    const okCard = await call(cardHandler, { method: 'GET', query: { memberId: MEM_A }, headers: hdr });
    expect(okCard.statusCode).toBe(200);
    expect(okCard.body.data.member_card_theme).toBe('dark');
    expect(okCard.body.data.member.effective_photo_url).toBe(SAFE_HTTPS);

    const searchRes = await call(searchHandler, { method: 'GET', query: { q: '', venue_id: String(VENUE_ID) }, headers: hdr });
    expect(searchRes.statusCode).toBe(200);
    expect(searchRes.body.data.find((r) => r.id === MEM_A)?.photo_url).toBe(SAFE_JPEG);

    const modalSrc = readRepo('src/components/commander/cashier/PrintMemberCardModal.jsx');
    expect(modalSrc).toContain('hydratedMembersRef');
    expect(modalSrc).toContain('PRINT_QUEUE_ROLES');
    expect(modalSrc).toContain('data-card-theme');

    const kioskSrc = readRepo('src/components/commander/kiosk/KioskSelfSignup.jsx');
    expect(kioskSrc).toContain("format: '80mm'");
  });
});
