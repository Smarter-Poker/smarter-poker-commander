/**
 * Comprehensive Unit & Regression Suite for Member Onboarding Enhancements:
 *   1. Automatic Venue Social Page Provisioning (`ensureVenueSocialPage`, `generateVenueSocialSlug`, `create-subscription.js`)
 *   2. CR80 Member Portrait Printing & Saved Toggle (`memberCardPrint.js`, `api/members/card.js`, UI wiring)
 *   3. SMS Invite Link Delivery (`memberInviteSms.js`, `relayTicket.js`)
 *   4. One-Click "Resend Smarter.Poker Invite" API & `LinkedPlayerAccountCard` UI (`api/members/[id]/resend-invite.js`)
 *   5. `POST /api/members/enroll` `send_sms` & `AddMemberModal.jsx` wiring
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { harness, call, staffHeader, staffRow, installPinLimiter } from './helpers/w2cHarness';
import { signPhoneProof } from '../../src/lib/commander/phoneProof';

process.env.COMMANDER_SMS_HMAC_SECRET = process.env.COMMANDER_SMS_HMAC_SECRET || 'enhancements-test-sms-secret';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/signupNetwork', () => ({ signupNetworkRefusal: async () => null }));
vi.mock('../../src/lib/commander/billingRelay', () => ({ callBilling: async () => ({ ok: false, error: 'not in test' }) }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('../../src/lib/commander/writeGuard', () => ({ noteWrite: (r) => r }));
vi.mock('../../src/lib/commander/audit', () => ({
  logAudit: vi.fn(async () => null),
  logAction: vi.fn(async () => null),
  AuditActions: {},
}));

const {
  generateVenueSocialSlug,
  ensureVenueSocialPage,
  HUB_BASE_URL,
} = await import('../../src/lib/commander/clubAccountLink.js');
const {
  CARD_PRINT_PREFS_KEY,
  CARD_CR80_PHOTO_KEY,
  getMemberCardPrintPrefs,
  setMemberCardPrintPrefs,
  getCardCr80PhotoPref,
  setCardCr80PhotoPref,
  resolvePrintableCardPhotoUrl,
  buildMemberCardPrintHtml,
  buildEnrollmentCombinedPrintHtml,
  autoPrintMemberCard,
} = await import('../../src/lib/commander/memberCardPrint.js');
const { buildThermalReceiptHtml } = await import('../../src/components/commander/cashier/cashierUtils.js');
const {
  RELAY_PURPOSE_SMS,
  verifyRelayTicket,
} = await import('../../src/lib/relay/relayTicket.js');
const {
  formatInviteSmsPhoneE164,
  smsInviteTransport,
  buildMemberInviteSmsBody,
  sendMemberInviteSms,
} = await import('../../src/lib/commander/memberInviteSms.js');
const { default: createSubscriptionHandler } = await import('../../pages/api/create-subscription.js');
const { default: cardHandler } = await import('../../pages/api/members/card.js');
const { default: enrollHandler } = await import('../../pages/api/members/enroll.js');
const { default: resendInviteHandler } = await import('../../pages/api/members/[id]/resend-invite.js');
const { _resetStaffSecondFactorPolicyCacheForTests } = await import('../../src/lib/commander/auth.js');

const ROOT = path.resolve(__dirname, '../..');
const readRepo = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const VENUE_ID = 1996;
const OTHER_VENUE_ID = 3710;
const CASHIER = staffRow('cashier-1996', VENUE_ID, 'cashier', { pin: '4321', display_name: 'Alice Cashier' });
const DEALER = staffRow('dealer-1996', VENUE_ID, 'dealer', { pin: '5555', display_name: 'Bob Dealer' });
const OTHER_STAFF = staffRow('cashier-3710', OTHER_VENUE_ID, 'cashier', { pin: '9999', display_name: 'Other Room' });

const PLAN_MONTHLY_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OP_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const USER_EXISTING = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const SOCIAL_PAGE_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const MEM_CARD_ID = '11111111-2222-4333-8444-555555555501';
const MEM_ERASED_ID = '11111111-2222-4333-8444-555555555502';
const MEM_BANNED_ID = '11111111-2222-4333-8444-555555555503';
const MEM_LINKED_ID = '11111111-2222-4333-8444-555555555504';
const MEM_NO_CONTACT_ID = '11111111-2222-4333-8444-555555555505';
const MEM_PHONE_ONLY_ID = '11111111-2222-4333-8444-555555555506';
const MEM_OTHER_ID = '11111111-2222-4333-8444-555555555507';
const MEM_MISSING_ID = '11111111-2222-4333-8444-555555555508';
const MEM_NEW_PLAYER_ID = '11111111-2222-4333-8444-555555555509';
const MEM_LATE_REG_ID = '11111111-2222-4333-8444-555555555510';
const SAFE_PORTRAIT_DATA = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==';
const SAFE_PORTRAIT_HTTPS = 'https://smarter.poker/avatars/custom-player.jpg';

function setupEnhancementsDb(extra = {}) {
  const db = harness.reset({
    poker_venues: [
      {
        id: VENUE_ID,
        name: 'Club JAQK',
        city: 'Louisville',
        state: 'KY',
        country: 'US',
        phone: '(502) 555-0100',
        website: 'https://clubjaqk.example',
        timezone: 'America/Chicago',
        social_hub_page_id: SOCIAL_PAGE_ID,
        social_hub_page_url: '/hub/social-pages/club-jaqk',
        slug: 'club-jaqk',
      },
    ],
    social_pages: [
      {
        id: SOCIAL_PAGE_ID,
        owner_id: 'owner-1',
        name: 'Club JAQK',
        slug: 'club-jaqk',
        is_public: true,
        linked_venue_id: String(VENUE_ID),
        linked_entity_type: 'poker_venue',
        linked_entity_id: String(VENUE_ID),
        follower_count: 12,
        created_at: '2026-01-01T00:00:00.000Z',
      },
    ],
    commander_staff: [CASHIER, DEALER, OTHER_STAFF],
    commander_venue_settings: [{ venue_id: VENUE_ID, room_open: true, desk_customization: {} }],
    commander_membership_plans: [
      {
        id: PLAN_MONTHLY_ID,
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
    commander_activity_log: [],
    staff_second_factor_policy: [],
    commander_venue_followers: [],
    page_followers: [],
    poker_near_me_favorites: [],
    social_page_followers: [],
    profiles: [
      {
        id: USER_EXISTING,
        username: 'riverviper65',
        display_name: 'Daniel B',
        full_name: 'Daniel Bekavac',
        first_name: 'Daniel',
        last_name: 'Bekavac',
        email: 'daniel@example.com',
        avatar_url: SAFE_PORTRAIT_HTTPS,
        birthday: '1983-02-13',
        birth_year: 1983,
        is_horse: false,
      },
    ],
    ...extra,
  });

  installPinLimiter(db);
  db.rpcHandlers.fn_sms_number_is_suppressed = () => ({ data: false, error: null });
  db.rpcHandlers.commander_enroll_member_with_payment = (params) => {
    const created = {
      id: '99999999-9999-4999-8999-999999999999',
      venue_id: params.p_venue,
      ...params.p_member,
      membership_tier: 'monthly',
      membership_status: 'active',
      membership_expires: '2027-01-12T00:00:00.000Z',
      created_at: '2026-12-13T01:40:00.000Z',
    };
    db.tables.commander_members.push(created);
    return {
      data: {
        member: created,
        transaction: {
          id: '88888888-8888-4888-8888-888888888888',
          venue_id: params.p_venue,
          player_name: `${params.p_member.first_name} ${params.p_member.last_name}`,
          type: 'membership',
          amount: params.p_price,
          payment_method: params.p_method,
          created_at: '2026-12-13T01:40:00.000Z',
        },
        member_id: created.id,
        plan_name: 'Monthly Membership',
        expires_at: created.membership_expires,
        replayed: false,
      },
      error: null,
    };
  };
  return db;
}

describe('1. Automatic Venue Social Page Provisioning', () => {
  let origFetch;

  beforeEach(() => {
    origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }));
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
  });

  it('generateVenueSocialSlug produces clean URL-safe slugs and numeric fallbacks', () => {
    expect(generateVenueSocialSlug('The River Card Room & Lounge!', 3709)).toBe('the-river-card-room-lounge');
    expect(generateVenueSocialSlug('Café Royale', 42)).toBe('cafe-royale');
    expect(generateVenueSocialSlug('***', 3710)).toBe('poker-club-3710');
  });

  it('ensureVenueSocialPage provisions a canonical social_pages row and updates poker_venues', async () => {
    const db = setupEnhancementsDb({
      poker_venues: [
        {
          id: 3709,
          name: 'Apex Poker Club',
          city: 'Dallas',
          state: 'TX',
          country: 'US',
          phone: '2143870100',
          website: 'https://apexpoker.example',
          claimed_by: 'owner-3709',
          slug: null,
          social_hub_page_id: null,
          social_hub_page_url: null,
        },
      ],
      social_pages: [],
    });

    const res = await ensureVenueSocialPage(db.client, {
      venueId: 3709,
      venueName: 'Apex Poker Club',
      ownerUserId: 'owner-3709',
      city: 'Dallas',
      state: 'TX',
    });

    expect(res.ok).toBe(true);
    expect(res.action).toBe('created');
    expect(res.socialPage.slug).toBe('apex-poker-club');
    expect(res.socialPage.page_type).toBe('venue');
    expect(res.socialPage.category).toBe('poker_room');
    expect(res.socialPage.is_public).toBe(true);
    expect(res.socialPage.linked_venue_id).toBe('3709');
    expect(res.socialPage.linked_entity_type).toBe('poker_venue');
    expect(res.socialPage.linked_entity_id).toBe('3709');
    expect(res.socialPage.owner_id).toBe('owner-3709');

    const venueRow = db.tables.poker_venues.find((v) => v.id === 3709);
    expect(venueRow.social_hub_page_id).toBe(res.socialPage.id);
    expect(venueRow.social_hub_page_url).toBe('/hub/social-pages/apex-poker-club');
    expect(venueRow.slug).toBe('apex-poker-club');
  });

  it('ensureVenueSocialPage appends -venueId on slug collision and preserves existing linked slugs unchanged', async () => {
    const db = setupEnhancementsDb({
      poker_venues: [
        { id: 3710, name: 'Club JAQK', city: 'Tampa', state: 'FL', slug: null, social_hub_page_id: null, social_hub_page_url: null },
        { id: VENUE_ID, name: 'Club JAQK', city: 'Louisville', state: 'KY', slug: 'custom-jaqk-slug', social_hub_page_id: SOCIAL_PAGE_ID, social_hub_page_url: '/hub/social-pages/custom-jaqk-slug' },
      ],
      social_pages: [
        {
          id: SOCIAL_PAGE_ID,
          slug: 'club-jaqk',
          name: 'Club JAQK',
          linked_venue_id: String(VENUE_ID),
          created_at: '2026-01-01T00:00:00.000Z',
        },
      ],
    });

    // Existing venue stays unchanged (and custom slug preserved)
    const unchanged = await ensureVenueSocialPage(db.client, { venueId: VENUE_ID, venueName: 'Club JAQK Renamed' });
    expect(unchanged.ok).toBe(true);
    expect(unchanged.action).toBe('unchanged');
    expect(unchanged.socialPage.slug).toBe('club-jaqk');

    // Colliding new venue gets -3710 suffix
    const collided = await ensureVenueSocialPage(db.client, { venueId: 3710, venueName: 'Club JAQK' });
    expect(collided.ok).toBe(true);
    expect(collided.action).toBe('created');
    expect(collided.socialPage.slug).toBe('club-jaqk-3710');
    expect(db.tables.poker_venues.find((v) => v.id === 3710).social_hub_page_url).toBe('/hub/social-pages/club-jaqk-3710');

    // Reserved World Hub redirect slugs (club-jaqk / clubjaqk) are avoided even when social_pages is empty
    const emptyDb = setupEnhancementsDb({
      poker_venues: [
        { id: 4001, name: 'Club JAQK', city: 'Louisville', state: 'KY', slug: null, social_hub_page_id: null, social_hub_page_url: null },
      ],
      social_pages: [],
    });
    const reserved = await ensureVenueSocialPage(emptyDb.client, { venueId: 4001, venueName: 'Club JAQK' });
    expect(reserved.ok).toBe(true);
    expect(reserved.action).toBe('created');
    expect(reserved.socialPage.slug).toBe('club-jaqk-4001');
    expect(emptyDb.tables.poker_venues.find((v) => v.id === 4001).social_hub_page_url).toBe('/hub/social-pages/club-jaqk-4001');
  });

  it('create-subscription.js provisions a social page automatically on new venue registration', async () => {
    const db = setupEnhancementsDb({
      poker_venues: [],
      social_pages: [],
      commander_subscriptions: [],
      commander_staff: [],
      commander_tables: [],
    });

    const res = await call(createSubscriptionHandler, {
      method: 'POST',
      headers: { 'x-forwarded-for': '203.0.113.10' },
      body: {
        selectedTier: 'club',
        existingAccount: false,
        clubInfo: {
          name: 'Derby City Poker Lounge',
          address: '400 Bardstown Rd',
          city: 'Louisville',
          state: 'KY',
          tables: '2',
        },
        ownerInfo: {
          name: 'Alice Owner',
          email: 'alice@derbylounge.test',
          phone: '5023870199',
          phone_proof: signPhoneProof('5023870199'),
        },
      },
    });

    expect(res.statusCode).toBe(200);
    const createdVenue = db.tables.poker_venues.find((v) => v.id === res.body.venueId);
    expect(createdVenue.social_hub_page_id).toBeTruthy();
    expect(createdVenue.social_hub_page_url).toBe('/hub/social-pages/derby-city-poker-lounge');
    expect(db.tables.social_pages.some((sp) => sp.linked_venue_id === String(res.body.venueId))).toBe(true);
  });
});

describe('2. CR80 Member Portrait Printing, API Enrichment & Saved Toggle', () => {
  let origWindow;

  beforeEach(() => {
    origWindow = globalThis.window;
    const store = new Map();
    globalThis.window = {
      localStorage: {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => store.set(k, String(v)),
      },
    };
  });

  afterEach(() => {
    globalThis.window = origWindow;
  });

  it('persists CR80 photo preference separately without breaking getMemberCardPrintPrefs() { format, mode, theme }', () => {
    expect(getCardCr80PhotoPref()).toBe(true);
    expect(setCardCr80PhotoPref(false)).toBe(false);
    expect(window.localStorage.getItem(CARD_CR80_PHOTO_KEY)).toBe('false');
    expect(getCardCr80PhotoPref()).toBe(false);
    expect(setCardCr80PhotoPref(true)).toBe(true);
    expect(getCardCr80PhotoPref()).toBe(true);

    const prefs = setMemberCardPrintPrefs({ format: 'cr80', mode: 'print_station' });
    const expectedPrefs = {
      format: 'cr80',
      mode: 'print_station',
      theme: 'light',
      density: 'crisp',
      copies: 1,
      autoPrintOnEnroll: true,
    };
    expect(prefs).toEqual(expectedPrefs);
    expect(getMemberCardPrintPrefs()).toEqual(expectedPrefs);
    expect(JSON.parse(window.localStorage.getItem(CARD_PRINT_PREFS_KEY))).toEqual(expectedPrefs);
  });

  it('resolvePrintableCardPhotoUrl skips Shadow Ninja / defaults and rejects unsafe URLs', () => {
    expect(resolvePrintableCardPhotoUrl({
      effective_photo_url: `${HUB_BASE_URL}/avatars/table/free_ninja.png`,
      photo_url: SAFE_PORTRAIT_DATA,
    })).toBe(SAFE_PORTRAIT_DATA);

    expect(resolvePrintableCardPhotoUrl({
      linked_profile: { avatar_url: '/avatars/table/free_ninja.png' },
      photo_url: null,
    })).toBeNull();

    expect(resolvePrintableCardPhotoUrl({
      linked_profile: { avatar_url: '/avatars/vip-alice.jpg' },
      photo_url: SAFE_PORTRAIT_DATA,
    })).toBe(`${HUB_BASE_URL}/avatars/vip-alice.jpg`);

    for (const bad of [
      'javascript:alert(1)',
      'http://insecure.example/avatar.jpg',
      'data:image/svg+xml;base64,PHN2Zz4=',
      'not-a-url',
    ]) {
      expect(resolvePrintableCardPhotoUrl({ photo_url: bad })).toBeNull();
    }
  });

  it('buildMemberCardPrintHtml renders portrait side-by-side ONLY on CR80 when enabled and safe, keeping plain print CSS', () => {
    const memberWithPhoto = {
      first_name: 'Jane',
      last_name: 'Doe',
      member_number: 'JAQK-00042',
      qr_code: 'CMD-1996-a1b2c3d4',
      membership_tier: 'yearly',
      photo_url: SAFE_PORTRAIT_DATA,
    };

    const cr80WithPhoto = buildMemberCardPrintHtml(memberWithPhoto, {
      venueName: 'Club JAQK',
      format: 'cr80',
      includePhoto: true,
    });
    expect(cr80WithPhoto).toContain('size: 86mm 54mm');
    expect(cr80WithPhoto).toContain('width: 52vh; height: 52vh');
    expect(cr80WithPhoto).toContain('class="flank-right-stack"');
    expect(cr80WithPhoto).toContain(`<img class="member-portrait" src="${SAFE_PORTRAIT_DATA}" alt="" />`);
    expect(cr80WithPhoto).not.toMatch(/box-shadow|text-shadow|linear-gradient|radial-gradient/i);

    const cr80PhotoOff = buildMemberCardPrintHtml(memberWithPhoto, {
      venueName: 'Club JAQK',
      format: 'cr80',
      includePhoto: false,
    });
    expect(cr80PhotoOff).not.toContain('member-portrait');
    expect(cr80PhotoOff).not.toContain('<img');

    const cr80Ninja = buildMemberCardPrintHtml({
      ...memberWithPhoto,
      photo_url: null,
      linked_profile: { avatar_url: `${HUB_BASE_URL}/avatars/table/free_ninja.png` },
    }, { venueName: 'Club JAQK', format: 'cr80', includePhoto: true });
    expect(cr80Ninja).not.toContain('member-portrait');
    expect(cr80Ninja).not.toContain('<img');

    const thermal80 = buildMemberCardPrintHtml(memberWithPhoto, {
      venueName: 'Club JAQK',
      format: '80mm',
      includePhoto: true,
    });
    expect(thermal80).not.toContain('member-portrait');
    expect(thermal80).not.toContain('<img');

    const combined = buildEnrollmentCombinedPrintHtml(
      buildThermalReceiptHtml({ id: 'tx-1', type: 'membership', amount: 25, player_name: 'Jane Doe' }),
      cr80WithPhoto,
      'Jane Doe',
    );
    expect(combined).toContain('.enroll-card-page .flank-right-stack');
    expect(combined).toContain('.enroll-card-page .member-portrait');
    expect(combined).not.toContain('size: 86mm 54mm');
  });

  it('autoPrintMemberCard preserves exact print_station return shape and GET /api/members/card returns effective_photo_url', async () => {
    setMemberCardPrintPrefs({ format: 'cr80', mode: 'print_station' });
    const printRes = await autoPrintMemberCard(
      {
        first_name: 'Jane',
        last_name: 'Doe',
        member_number: 'JAQK-00042',
        qr_code: 'CMD-1996-a1b2c3d4',
        photo_url: SAFE_PORTRAIT_DATA,
      },
      { venueName: 'Club JAQK', includePhoto: true, queueFn: async () => true },
    );
    expect(printRes).toEqual({
      printed: true,
      method: 'print_station',
      format: 'cr80',
      theme: 'light',
      density: 'crisp',
      copies: 1,
    });

    const db = setupEnhancementsDb({
      commander_members: [
        {
          id: MEM_CARD_ID,
          venue_id: VENUE_ID,
          first_name: 'Daniel',
          last_name: 'Bekavac',
          member_number: 'JAQK-00001',
          qr_code: 'CMD-1996-card01',
          user_id: USER_EXISTING,
          photo_url: SAFE_PORTRAIT_DATA,
        },
      ],
    });
    const res = await call(cardHandler, {
      method: 'GET',
      query: { memberId: MEM_CARD_ID },
      headers: await staffHeader(CASHIER),
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.member.effective_photo_url).toBe(SAFE_PORTRAIT_HTTPS);
    expect(db.tables.commander_members).toHaveLength(1);
  });

  it('wires CR80 photo toggles in members/[id].js, PrintMemberCardModal.jsx, and onPrintCard in members.js', () => {
    const detailSrc = readRepo('pages/commander/members/[id].js');
    expect(detailSrc).toContain('getCardCr80PhotoPref');
    expect(detailSrc).toContain('setCardCr80PhotoPref');
    expect(detailSrc).toContain('includePhoto: includeCr80Photo');
    expect(detailSrc).toContain('Include Member Photo');

    const modalSrc = readRepo('src/components/commander/cashier/PrintMemberCardModal.jsx');
    expect(modalSrc).toContain('getCardCr80PhotoPref');
    expect(modalSrc).toContain('setCardCr80PhotoPref');
    expect(modalSrc).toContain('includePhoto: includeCr80Photo');
    expect(modalSrc).toContain('effective_photo_url');
    expect(modalSrc).toContain('photo_url');

    const membersSrc = readRepo('pages/commander/members.js');
    expect(membersSrc).toContain('onPrintCard=');
    expect(membersSrc).toContain('autoPrintMemberCard');
  });
});

describe('3. SMS Invite Link Delivery & Guardrails', () => {
  it('formats phones cleanly, picks direct vs relay vs null transport, and builds <= 320-char TCPA bodies', () => {
    expect(formatInviteSmsPhoneE164('(708) 387-0199')).toBe('+17083870199');
    expect(formatInviteSmsPhoneE164('17083870199')).toBe('+17083870199');
    expect(formatInviteSmsPhoneE164('+447911123456')).toBe('+447911123456');
    expect(formatInviteSmsPhoneE164('123')).toBeNull();

    expect(smsInviteTransport({})).toBeNull();
    expect(smsInviteTransport({ SUPABASE_JWT_SECRET: 'sec' })).toBe('relay');
    expect(smsInviteTransport({
      TWILIO_ACCOUNT_SID: 'AC123',
      TWILIO_AUTH_TOKEN: 'tok',
      TWILIO_PHONE_NUMBER: '+15005550006',
    })).toBe('direct');

    const inviteBody = buildMemberInviteSmsBody({
      venueName: 'Very Long Poker Club Name That Could Exceed Normal Character Budgets Easily',
      mode: 'invite',
      inviteUrl: 'https://smarter.poker/club-invite/abc123token456',
    });
    expect(inviteBody.length).toBeLessThanOrEqual(320);
    expect(inviteBody).toContain('https://smarter.poker/club-invite/abc123token456');
    expect(inviteBody.toLowerCase()).toContain('reply stop to opt out.');

    const connectedBody = buildMemberInviteSmsBody({
      venueName: 'Club JAQK',
      mode: 'connected',
      clubUrl: 'https://smarter.poker/hub/social-pages/club-jaqk',
    });
    expect(connectedBody.length).toBeLessThanOrEqual(320);
    expect(connectedBody).toContain('https://smarter.poker/hub/social-pages/club-jaqk');
    expect(connectedBody.toLowerCase()).toContain('reply stop to opt out.');
  });

  it('enforces suppression fail-closed, preferences opt-out, durable rate limits, StatusCallback & relay tickets without leaking phone/token', async () => {
    const db = setupEnhancementsDb({
      commander_player_preferences: [
        {
          venue_id: VENUE_ID,
          player_id: USER_EXISTING,
          notification_preferences: { sms: false },
        },
      ],
    });
    const fetchMock = vi.fn();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      // Blocked country (Bahamas +1242)
      expect(await sendMemberInviteSms({
        supabase: db.client,
        venueId: VENUE_ID,
        phone: '+12423221234',
        venueName: 'Club JAQK',
        inviteUrl: 'https://smarter.poker/club-invite/secret-tok',
        fetchImpl: fetchMock,
      })).toEqual({ sent: false, reason: 'destination_blocked' });

      // Carrier suppressed -> blocked
      db.rpcHandlers.fn_sms_number_is_suppressed = () => ({ data: true, error: null });
      expect(await sendMemberInviteSms({
        supabase: db.client,
        venueId: VENUE_ID,
        phone: '(708) 387-0199',
        venueName: 'Club JAQK',
        inviteUrl: 'https://smarter.poker/club-invite/secret-tok',
        fetchImpl: fetchMock,
      })).toEqual({ sent: false, suppressed: true, reason: 'sms_suppressed' });

      // Suppression RPC error -> FAIL CLOSED (never bypasses)
      db.rpcHandlers.fn_sms_number_is_suppressed = () => ({ data: null, error: { message: 'rpc offline' } });
      expect(await sendMemberInviteSms({
        supabase: db.client,
        venueId: VENUE_ID,
        phone: '(708) 387-0199',
        venueName: 'Club JAQK',
        inviteUrl: 'https://smarter.poker/club-invite/secret-tok',
        fetchImpl: fetchMock,
      })).toEqual({ sent: false, reason: 'suppression_check_failed' });

      // Preferences opt-out
      db.rpcHandlers.fn_sms_number_is_suppressed = () => ({ data: false, error: null });
      expect(await sendMemberInviteSms({
        supabase: db.client,
        venueId: VENUE_ID,
        phone: '(708) 387-0199',
        userId: USER_EXISTING,
        venueName: 'Club JAQK',
        mode: 'connected',
        clubUrl: 'https://smarter.poker/hub/social-pages/club-jaqk',
        fetchImpl: fetchMock,
      })).toEqual({ sent: false, optedOut: true, reason: 'sms_opted_out' });

      // Unconfigured transport (burns ZERO rate-limit slots!)
      const rlCallsBeforeUnconfigured = db.rpcCalls.filter((c) => c.fn === 'fn_rate_limit_hit').length;
      expect(await sendMemberInviteSms({
        supabase: db.client,
        venueId: VENUE_ID,
        phone: '(708) 387-0199',
        venueName: 'Club JAQK',
        inviteUrl: 'https://smarter.poker/club-invite/secret-tok',
        env: {},
        fetchImpl: fetchMock,
      })).toEqual({ sent: false, reason: 'sms_unconfigured' });
      expect(db.rpcCalls.filter((c) => c.fn === 'fn_rate_limit_hit').length).toBe(rlCallsBeforeUnconfigured);

      // World Hub relay dispatch with RELAY_PURPOSE_SMS + omitted default statusCallback + 422/503 handling
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ ok: true, sid: 'SM_relay_1' }),
      });
      const relaySent = await sendMemberInviteSms({
        supabase: db.client,
        venueId: VENUE_ID,
        phone: '(708) 387-0199',
        venueName: 'Club JAQK',
        inviteUrl: 'https://smarter.poker/club-invite/secret-tok',
        env: { SUPABASE_JWT_SECRET: 'relay-secret-123' },
        fetchImpl: fetchMock,
      });
      expect(relaySent).toEqual({ sent: true, id: 'SM_relay_1', transport: 'relay' });
      const [relayUrl, relayReq] = fetchMock.mock.calls[0];
      expect(relayUrl).toBe('https://smarter.poker/api/internal/commander-sms');
      const relayEnvelope = JSON.parse(relayReq.body);
      const relayData = JSON.parse(relayEnvelope.payload);
      expect(relayData.to).toBe('+17083870199');
      expect(relayData.statusCallback).toBeUndefined();
      expect(verifyRelayTicket(relayReq.headers['x-relay-ticket'], 'relay-secret-123', RELAY_PURPOSE_SMS, relayEnvelope.payload).ok).toBe(true);

      fetchMock.mockResolvedValueOnce({
        ok: false,
        status: 422,
        json: async () => ({ suppressed: true }),
      });
      expect(await sendMemberInviteSms({
        supabase: db.client,
        venueId: VENUE_ID,
        phone: '(708) 387-0199',
        venueName: 'Club JAQK',
        inviteUrl: 'https://smarter.poker/club-invite/secret-tok',
        env: { SUPABASE_JWT_SECRET: 'relay-secret-123' },
        fetchImpl: fetchMock,
      })).toEqual({ sent: false, suppressed: true, reason: 'sms_suppressed', transport: 'relay' });

      fetchMock.mockResolvedValueOnce({
        ok: false,
        status: 503,
        json: async () => ({ reason: 'twilio_unconfigured' }),
      });
      expect(await sendMemberInviteSms({
        supabase: db.client,
        venueId: VENUE_ID,
        phone: '(708) 387-0199',
        venueName: 'Club JAQK',
        inviteUrl: 'https://smarter.poker/club-invite/secret-tok',
        env: { SUPABASE_JWT_SECRET: 'relay-secret-123' },
        fetchImpl: fetchMock,
      })).toEqual({ sent: false, reason: 'sms_unconfigured', transport: 'relay' });

      // Direct Twilio dispatch includes StatusCallback
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: async () => ({ sid: 'SM_direct_1' }),
      });
      const directSent = await sendMemberInviteSms({
        supabase: db.client,
        venueId: VENUE_ID,
        phone: '(708) 387-0199',
        venueName: 'Club JAQK',
        inviteUrl: 'https://smarter.poker/club-invite/secret-tok',
        env: {
          TWILIO_ACCOUNT_SID: 'AC_TEST',
          TWILIO_AUTH_TOKEN: 'auth_tok',
          TWILIO_PHONE_NUMBER: '+15005550006',
        },
        fetchImpl: fetchMock,
      });
      expect(directSent).toEqual({ sent: true, id: 'SM_direct_1', transport: 'direct' });
      const [twUrl, twReq] = fetchMock.mock.calls.at(-1);
      expect(twUrl).toBe('https://api.twilio.com/2010-04-01/Accounts/AC_TEST/Messages.json');
      const twParams = new URLSearchParams(twReq.body);
      expect(twParams.get('To')).toBe('+17083870199');
      expect(twParams.get('StatusCallback')).toBe('https://smarter.poker/api/webhooks/twilio-status');

      // 5th configured call succeeds (since unconfigured call burned 0 rate-limit slots)
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ ok: true, messageId: 'SM_relay_5' }),
      });
      expect(await sendMemberInviteSms({
        supabase: db.client,
        venueId: VENUE_ID,
        phone: '(708) 387-0199',
        venueName: 'Club JAQK',
        inviteUrl: 'https://smarter.poker/club-invite/secret-tok',
        env: { SUPABASE_JWT_SECRET: 'relay-secret-123' },
        fetchImpl: fetchMock,
      })).toEqual({ sent: true, id: 'SM_relay_5', transport: 'relay' });

      // Per-phone 5/hr rate limit enforced cleanly on 6th configured call
      const phoneHash = crypto.createHash('sha256').update('+17083870199').digest('hex');
      const rateRes = await sendMemberInviteSms({
        supabase: db.client,
        venueId: VENUE_ID,
        phone: '(708) 387-0199',
        venueName: 'Club JAQK',
        inviteUrl: 'https://smarter.poker/club-invite/secret-tok',
        env: { SUPABASE_JWT_SECRET: 'relay-secret-123' },
        fetchImpl: fetchMock,
      });
      expect(rateRes).toEqual({ sent: false, reason: 'sms_rate_limited' });
      expect(db.rpcCalls.some((c) => c.fn === 'fn_rate_limit_hit' && c.args.p_identifier === `member-invite-sms|${phoneHash}` && c.args.p_max_requests === 5)).toBe(true);
      expect(db.rpcCalls.some((c) => c.fn === 'fn_rate_limit_hit' && c.args.p_identifier === `member-invite-sms:venue:${VENUE_ID}` && c.args.p_max_requests === 30)).toBe(true);

      // No warning log leaks phone numbers or invite tokens
      const loggedText = warnSpy.mock.calls.flat().join(' ');
      expect(loggedText).not.toContain('7083870199');
      expect(loggedText).not.toContain('secret-tok');
    } finally {
      warnSpy.mockRestore();
    }
  });
});

describe('4 & 5. POST /api/members/[id]/resend-invite, POST /api/members/enroll send_sms & UI', () => {
  let origFetch;
  let origJwtSecret;
  let origResendKey;
  let sentEmails;
  let sentSms;

  beforeEach(() => {
    _resetStaffSecondFactorPolicyCacheForTests();
    origFetch = globalThis.fetch;
    origJwtSecret = process.env.SUPABASE_JWT_SECRET;
    origResendKey = process.env.RESEND_API_KEY;
    sentEmails = [];
    sentSms = [];
    process.env.SUPABASE_JWT_SECRET = 'enhancements-relay-secret';
    delete process.env.RESEND_API_KEY;
    globalThis.fetch = vi.fn(async (url, opts) => {
      if (String(url).includes('/api/internal/commander-email')) {
        const wrapper = JSON.parse(opts.body);
        sentEmails.push(JSON.parse(wrapper.payload));
        return { ok: true, status: 200, json: async () => ({ ok: true, id: 'email_ok' }) };
      }
      if (String(url).includes('/api/internal/commander-sms')) {
        const wrapper = JSON.parse(opts.body);
        sentSms.push(JSON.parse(wrapper.payload));
        return { ok: true, status: 200, json: async () => ({ ok: true, sid: 'sms_ok' }) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    });
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
    if (origJwtSecret === undefined) delete process.env.SUPABASE_JWT_SECRET;
    else process.env.SUPABASE_JWT_SECRET = origJwtSecret;
    if (origResendKey === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = origResendKey;
  });

  it('POST /api/members/[id]/resend-invite enforces auth, role, cross-venue, status, linked, and email checks', async () => {
    setupEnhancementsDb({
      commander_members: [
        { id: MEM_ERASED_ID, venue_id: VENUE_ID, first_name: 'REDACTED', last_name: 'ERASURE', notes: '[LAWFUL-ERASURE-TOMBSTONE:2026-12-01]' },
        { id: MEM_BANNED_ID, venue_id: VENUE_ID, first_name: 'Bad', last_name: 'Actor', email: 'bad@example.com', membership_status: 'banned' },
        { id: MEM_LINKED_ID, venue_id: VENUE_ID, first_name: 'Linked', last_name: 'Player', email: 'daniel@example.com', user_id: USER_EXISTING, membership_status: 'active' },
        { id: MEM_NO_CONTACT_ID, venue_id: VENUE_ID, first_name: 'No', last_name: 'Contact', email: null, phone: null, membership_status: 'active' },
        { id: MEM_PHONE_ONLY_ID, venue_id: VENUE_ID, first_name: 'Phone', last_name: 'Only', email: null, phone: '7083870199', membership_status: 'active' },
        { id: MEM_OTHER_ID, venue_id: OTHER_VENUE_ID, first_name: 'Other', last_name: 'Club', email: 'other@example.com', membership_status: 'active' },
      ],
    });
    const cashierHdr = await staffHeader(CASHIER);

    const r405 = await call(resendInviteHandler, { method: 'GET', query: { id: MEM_LINKED_ID }, headers: cashierHdr });
    expect(r405.statusCode).toBe(405);
    expect(r405.headers.allow).toEqual(['POST']);
    expect(r405.headers['cache-control']).toBe('private, no-store');

    const r401 = await call(resendInviteHandler, { method: 'POST', query: { id: MEM_LINKED_ID } });
    expect(r401.statusCode).toBe(401);

    const rDealer = await call(resendInviteHandler, { method: 'POST', query: { id: MEM_LINKED_ID }, headers: await staffHeader(DEALER) });
    expect(rDealer.statusCode).toBe(403);

    const rInvalidUuid = await call(resendInviteHandler, { method: 'POST', query: { id: 'not-a-uuid' }, headers: cashierHdr });
    expect(rInvalidUuid.statusCode).toBe(400);

    const rCross = await call(resendInviteHandler, { method: 'POST', query: { id: MEM_OTHER_ID }, headers: cashierHdr });
    expect(rCross.statusCode).toBe(403);

    const r404 = await call(resendInviteHandler, { method: 'POST', query: { id: MEM_MISSING_ID }, headers: cashierHdr });
    expect(r404.statusCode).toBe(404);

    const rErased = await call(resendInviteHandler, { method: 'POST', query: { id: MEM_ERASED_ID }, headers: cashierHdr });
    expect(rErased.statusCode).toBe(409);

    const rBanned = await call(resendInviteHandler, { method: 'POST', query: { id: MEM_BANNED_ID }, headers: cashierHdr });
    expect(rBanned.statusCode).toBe(403);

    const rLinked = await call(resendInviteHandler, { method: 'POST', query: { id: MEM_LINKED_ID }, headers: cashierHdr });
    expect(rLinked.statusCode).toBe(409);

    const rNoContact = await call(resendInviteHandler, { method: 'POST', query: { id: MEM_NO_CONTACT_ID }, headers: cashierHdr });
    expect(rNoContact.statusCode).toBe(400);

    const rPhoneOnly = await call(resendInviteHandler, { method: 'POST', query: { id: MEM_PHONE_ONLY_ID }, headers: cashierHdr });
    expect(rPhoneOnly.statusCode).toBe(400);
    expect(rPhoneOnly.body.error.code).toBe('EMAIL_REQUIRED');
  });

  it('POST /api/members/[id]/resend-invite auto-links existing user or dispatches Email + SMS sharing the same invite URL without returning raw token', async () => {
    const db = setupEnhancementsDb({
      commander_members: [
        {
          id: MEM_NEW_PLAYER_ID,
          venue_id: VENUE_ID,
          first_name: 'Jane',
          last_name: 'Roe',
          email: 'jane.roe@example.com',
          phone: '(708) 387-0199',
          user_id: null,
          membership_status: 'active',
        },
        {
          id: MEM_LATE_REG_ID,
          venue_id: VENUE_ID,
          first_name: 'Daniel',
          last_name: 'Bekavac',
          email: 'daniel@example.com',
          phone: '(708) 387-0188',
          user_id: null,
          photo_url: SAFE_PORTRAIT_DATA,
          membership_status: 'active',
        },
      ],
    });
    const cashierHdr = await staffHeader(CASHIER);

    // Case A: Unregistered player -> mints fresh hashed token, sends identical inviteUrl in email & SMS, never leaks token in JSON
    const resNew = await call(resendInviteHandler, {
      method: 'POST',
      query: { id: MEM_NEW_PLAYER_ID },
      headers: cashierHdr,
      body: { send_sms: true },
    });
    expect(resNew.statusCode).toBe(200);
    expect(resNew.headers['cache-control']).toBe('private, no-store');
    expect(resNew.body.data.mode).toBe('invite_sent');
    expect(resNew.body.data.email_sent).toBe(true);
    expect(resNew.body.data.sms_sent).toBe(true);
    expect(JSON.stringify(resNew.body)).not.toContain('/club-invite/');
    expect(resNew.body.data.token).toBeUndefined();
    expect(db.tables.commander_member_invites).toHaveLength(1);
    expect(db.tables.commander_member_invites[0].token_hash).toMatch(/^[a-f0-9]{64}$/);

    const emailLink = sentEmails[0].html.match(/https:\/\/smarter\.poker\/club-invite\/[A-Za-z0-9_-]+/)?.[0];
    const smsLink = sentSms[0].body.match(/https:\/\/smarter\.poker\/club-invite\/[A-Za-z0-9_-]+/)?.[0];
    expect(emailLink).toBeTruthy();
    expect(smsLink).toBe(emailLink);

    // Case B: Existing Smarter.Poker user -> auto-links member, connects club, notifies via Email & SMS
    const resExisting = await call(resendInviteHandler, {
      method: 'POST',
      query: { id: MEM_LATE_REG_ID },
      headers: cashierHdr,
      body: { send_sms: true },
    });
    expect(resExisting.statusCode).toBe(200);
    expect(resExisting.body.data.mode).toBe('linked_existing');
    expect(resExisting.body.data.linked).toBe(true);
    expect(resExisting.body.data.club_connected).toBe(true);
    expect(resExisting.body.data.email_sent).toBe(true);
    expect(resExisting.body.data.sms_sent).toBe(true);
    expect(resExisting.body.data.member.user_id).toBe(USER_EXISTING);
    expect(resExisting.body.data.linked_profile.display_full_name).toBe('Daniel Bekavac');
    expect(db.tables.commander_members.find((m) => m.id === MEM_LATE_REG_ID).user_id).toBe(USER_EXISTING);
  });

  it('POST /api/members/enroll shares inviteUrl across email + SMS, respects send_sms: false, and reports suppression honestly', async () => {
    const db = setupEnhancementsDb();
    const cashierHdr = await staffHeader(CASHIER);

    const enrollBody = (overrides = {}) => ({
      venue_id: VENUE_ID,
      first_name: 'Jane',
      last_name: 'Doe',
      date_of_birth: '1990-05-14',
      id_number: 'D123-4567-8901',
      email: 'jane.doe@example.com',
      phone: '(708) 387-0199',
      plan_id: PLAN_MONTHLY_ID,
      payment_method: 'cash',
      amount_collected: 25,
      waiver_accepted: true,
      staff_pin: '4321',
      operation_id: OP_ID,
      ...overrides,
    });

    // 1. send_sms enabled (default true) -> Email + SMS both sent with same inviteUrl
    const r1 = await call(enrollHandler, {
      method: 'POST',
      headers: cashierHdr,
      body: enrollBody(),
    });
    expect(r1.statusCode).toBe(201);
    expect(r1.body.data.account_link.status).toBe('invite_sent');
    expect(r1.body.data.account_link.email_sent).toBe(true);
    expect(r1.body.data.account_link.sms_sent).toBe(true);
    expect(sentEmails).toHaveLength(1);
    expect(sentSms).toHaveLength(1);
    const eLink = sentEmails[0].html.match(/https:\/\/smarter\.poker\/club-invite\/[A-Za-z0-9_-]+/)?.[0];
    const sLink = sentSms[0].body.match(/https:\/\/smarter\.poker\/club-invite\/[A-Za-z0-9_-]+/)?.[0];
    expect(sLink).toBe(eLink);

    // 2. send_sms: false -> skips SMS cleanly
    sentEmails = [];
    sentSms = [];
    setupEnhancementsDb();
    const r2 = await call(enrollHandler, {
      method: 'POST',
      headers: cashierHdr,
      body: enrollBody({
        email: 'second@example.com',
        operation_id: '11111111-1111-4111-8111-111111111112',
        send_sms: false,
      }),
    });
    expect(r2.statusCode).toBe(201);
    expect(r2.body.data.account_link.sms_sent).toBe(false);
    expect(r2.body.data.account_link.sms_reason).toBe('skipped_by_staff');
    expect(sentSms).toHaveLength(0);
    expect(sentEmails).toHaveLength(1);

    // 3. Suppressed phone -> enrollment still succeeds 201 and reports sms_suppressed honestly
    sentEmails = [];
    sentSms = [];
    const db3 = setupEnhancementsDb();
    db3.rpcHandlers.fn_sms_number_is_suppressed = () => ({ data: true, error: null });
    const r3 = await call(enrollHandler, {
      method: 'POST',
      headers: cashierHdr,
      body: enrollBody({
        email: 'third@example.com',
        operation_id: '11111111-1111-4111-8111-111111111113',
      }),
    });
    expect(r3.statusCode).toBe(201);
    expect(r3.body.data.account_link.sms_sent).toBe(false);
    expect(r3.body.data.account_link.sms_suppressed).toBe(true);
    expect(r3.body.data.account_link.sms_reason).toBe('sms_suppressed');

    // UI wiring assertions for AddMemberModal.jsx & LinkedPlayerAccountCard.jsx
    const addModalSrc = readRepo('src/components/commander/members/AddMemberModal.jsx');
    expect(addModalSrc).toContain('add-member-send-sms-toggle');
    expect(addModalSrc).toContain('send_sms: sendSmsInvite');
    expect(addModalSrc).toContain('Resend Smarter.Poker Invite');
    expect(addModalSrc).toContain('SMS Skipped: Number Opted Out');

    const linkedCardSrc = readRepo('src/components/commander/members/LinkedPlayerAccountCard.jsx');
    expect(linkedCardSrc).toContain('resend-member-invite-button');
    expect(linkedCardSrc).toContain('Also Text Link To Phone');
    expect(linkedCardSrc).toContain('/resend-invite');
  });
});
