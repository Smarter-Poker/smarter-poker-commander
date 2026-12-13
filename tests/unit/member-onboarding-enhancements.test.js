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
import { preludeDelivery } from '../../src/lib/commander/preludeWebhook';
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
  formatInviteSmsPhoneE164,
  smsInviteTransport,
  buildMemberInviteSmsBody,
  sendMemberInviteSms,
  reserveMemberInviteSms,
} = await import('../../src/lib/commander/memberInviteSms.js');
const { default: createSubscriptionHandler } = await import('../../pages/api/create-subscription.js');
const { default: cardHandler } = await import('../../pages/api/members/card.js');
const { default: enrollHandler } = await import('../../pages/api/members/enroll.js');
const { memberInviteSmsNote } = await import('../../src/components/commander/members/LinkedPlayerAccountCard.jsx');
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

  db.uniqueKeys = {...db.uniqueKeys,commander_notifications:['id']};
  db.rpcHandlers.fn_sms_number_is_suppressed = () => ({data:false,error:null});
  installPinLimiter(db);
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
          id: 'mem-card-1',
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
      query: { memberId: 'mem-card-1' },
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

const PRELUDE_ENV = {PRELUDE_API_KEY:'test-key',PRELUDE_NOTIFY_TEMPLATE_ID:'approved-template',PRELUDE_WEBHOOK_PUBLIC_KEY:'test-public-key'};
const inviteArgs = db => ({supabase:db.client,venueId:VENUE_ID,phone:'(708) 387-0199',venueName:'Club JAQK',
  inviteUrl:'https://smarter.poker/club-invite/secret-tok',env:PRELUDE_ENV});
describe('3. SMS Invite Link Delivery & Guardrails', () => {
  it('formats phones, requires the common Prelude sender, and preserves concise link bodies', () => {
    expect(formatInviteSmsPhoneE164('(708) 387-0199')).toBe('+17083870199');
    expect(formatInviteSmsPhoneE164('17083870199')).toBe('+17083870199');
    expect(formatInviteSmsPhoneE164('+447911123456')).toBe('+447911123456');
    expect(formatInviteSmsPhoneE164('123')).toBeNull();
    expect(smsInviteTransport({})).toBeNull();
    expect(smsInviteTransport({SUPABASE_JWT_SECRET:'unrelated'})).toBeNull();
    expect(smsInviteTransport(PRELUDE_ENV)).toBe('prelude');
    for(const mode of ['invite','connected']) {
      const body=buildMemberInviteSmsBody({venueName:'Long Club Name '.repeat(10),mode,
        inviteUrl:'https://smarter.poker/club-invite/token',clubUrl:'https://smarter.poker/hub/social-pages/club'});
      expect(body.length).toBeLessThanOrEqual(320);expect(body).toContain('https://smarter.poker/');
      expect(body.toLowerCase()).toContain('reply stop to opt out.');
    }
  });
  it('retains destination, suppression failure, preference and durable rate-limit safeguards', async () => {
    const db=setupEnhancementsDb({commander_player_preferences:[{venue_id:VENUE_ID,player_id:USER_EXISTING,notification_preferences:{sms:false}}]});
    const fetchImpl=vi.fn();const args={...inviteArgs(db),fetchImpl};
    expect(await sendMemberInviteSms({...args,phone:'+12423221234'})).toEqual({sent:false,reason:'destination_blocked'});
    db.rpcHandlers.fn_sms_number_is_suppressed=()=>({data:true,error:null});
    expect(await sendMemberInviteSms(args)).toEqual({sent:false,suppressed:true,reason:'sms_suppressed'});
    db.rpcHandlers.fn_sms_number_is_suppressed=()=>({data:null,error:{message:'offline'}});
    expect(await sendMemberInviteSms(args)).toEqual({sent:false,reason:'suppression_check_failed'});
    db.rpcHandlers.fn_sms_number_is_suppressed=()=>({data:false,error:null});
    expect(await sendMemberInviteSms({...args,userId:USER_EXISTING})).toEqual({sent:false,reason:'sms_opted_out'});
    expect(await sendMemberInviteSms({...args,env:{}})).toEqual({sent:false,reason:'sms_unconfigured'});
    for(let i=0;i<4;i++) await sendMemberInviteSms({...args,env:{}});
    expect(await sendMemberInviteSms(args)).toEqual({sent:false,reason:'sms_rate_limited'});
    const phoneHash=crypto.createHash('sha256').update('+17083870199').digest('hex');
    expect(db.rpcCalls.some(c=>c.fn==='fn_rate_limit_hit' && c.args.p_identifier===`member-invite-sms|${phoneHash}` && c.args.p_max_requests===5)).toBe(true);
    expect(db.rpcCalls.some(c=>c.fn==='fn_rate_limit_hit' && c.args.p_identifier===`member-invite-sms:venue:${VENUE_ID}` && c.args.p_max_requests===60)).toBe(true);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it('owns a canonical per-attempt notice and uses the common signed delivery callback', async () => {
    const db=setupEnhancementsDb();const fetchImpl=vi.fn(async()=>({ok:true,status:200,json:async()=>({id:'tx-invite'})}));
    expect(await sendMemberInviteSms({...inviteArgs(db),fetchImpl})).toEqual({sent:true,id:'tx-invite',transport:'prelude'});
    const [url,request]=fetchImpl.mock.calls[0];const payload=JSON.parse(request.body);
    expect(url).toBe('https://api.prelude.dev/v2/notify');
    expect(payload.callback_url).toBe('https://commander.smarter.poker/api/webhooks/prelude/notify');
    expect(payload.variables.message).toContain('/club-invite/secret-tok');
    expect(db.tables.commander_notifications[0]).toMatchObject({status:'sent',metadata:{attempt:payload.correlation_id,message_sid:'tx-invite'}});
  });
  it('preserves unknown attempts and does not resend the original invite payload', async () => {
    const db=setupEnhancementsDb();const fetchImpl=vi.fn(async()=>{throw new Error('response lost');});
    const args={...inviteArgs(db),fetchImpl};
    expect(await sendMemberInviteSms(args)).toMatchObject({sent:false,reason:'sms_outcome_unknown'});
    expect(await sendMemberInviteSms(args)).toMatchObject({sent:false,reason:'sms_outcome_unknown'});
    expect(fetchImpl).toHaveBeenCalledTimes(1);expect(db.tables.commander_notifications).toHaveLength(1);
  });
  it('concurrent identical invitations have one provider attempt and never log destinations or tokens', async () => {
    const db=setupEnhancementsDb();
    const fetchImpl=vi.fn(async()=>({ok:true,status:200,json:async()=>({id:'tx-concurrent'})}));
    const warning=vi.spyOn(console,'warn').mockImplementation(()=>{});
    try {
      const results=await Promise.all([sendMemberInviteSms({...inviteArgs(db),fetchImpl}),sendMemberInviteSms({...inviteArgs(db),fetchImpl})]);
      expect(fetchImpl).toHaveBeenCalledTimes(1);expect(db.tables.commander_notifications).toHaveLength(1);
      expect(results.some(result=>result.sent)).toBe(true);
      const logged=warning.mock.calls.flat().join(' ');
      expect(logged).not.toContain('7083870199');expect(logged).not.toContain('secret-tok');
    } finally {warning.mockRestore();}
  });
  it('an unconfirmed preparation refusal retains its original unknown ownership', async () => {
    const db=setupEnhancementsDb();
    const reservation=await reserveMemberInviteSms({supabase:db.client,venueId:VENUE_ID,memberId:'member-preparation',phone:'7083870199'});
    expect(reservation.ok).toBe(true);
    const original=JSON.stringify(db.tables.commander_notifications[0]);
    db.failTables.commander_notifications=true;
    const fetchImpl=vi.fn();
    expect(await sendMemberInviteSms({...inviteArgs(db),reservation,phone:'bad',fetchImpl})).toMatchObject({sent:false,reason:'sms_notice_unconfirmed'});
    expect(JSON.stringify(db.tables.commander_notifications[0])).toBe(original);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it('never overwrites an early delivered callback and shows actual template-variable rejection', async () => {
    const db=setupEnhancementsDb();let finish;
    const fetchImpl=vi.fn(()=>new Promise(resolve=>{finish=resolve;}));
    const pending=sendMemberInviteSms({...inviteArgs(db),fetchImpl});
    await vi.waitFor(()=>expect(fetchImpl).toHaveBeenCalledTimes(1));
    Object.assign(db.tables.commander_notifications[0],{status:'delivered',metadata:{...db.tables.commander_notifications[0].metadata,
      prelude_event_id:'early-invite-event',message_sid:'tx-invite',sms_unknown:false,sms_outcome:'delivered'}});
    finish({ok:true,status:200,json:async()=>({id:'tx-invite'})});
    expect(await pending).toMatchObject({sent:true,id:'tx-invite'});
    expect(db.tables.commander_notifications[0]).toMatchObject({status:'delivered',metadata:{prelude_event_id:'early-invite-event'}});
    const rejected=setupEnhancementsDb();
    const result=await sendMemberInviteSms({...inviteArgs(rejected),fetchImpl:vi.fn(async()=>({ok:false,status:400,json:async()=>({code:'invalid_template_variables'})}))});
    expect(result.sent).toBe(false);expect(result.reason).toContain('invalid_template_variables');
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
    for(const [key,value] of Object.entries(PRELUDE_ENV)) vi.stubEnv(key,value);
    globalThis.fetch = vi.fn(async (url, opts) => {
      if (String(url).includes('/api/internal/commander-email')) {
        const wrapper = JSON.parse(opts.body);
        sentEmails.push(JSON.parse(wrapper.payload));
        return { ok: true, status: 200, json: async () => ({ ok: true, id: 'email_ok' }) };
      }
      if (String(url)==='https://api.prelude.dev/v2/notify') {
        const payload=JSON.parse(opts.body);
        sentSms.push({to:payload.to,body:payload.variables.message});
        return {ok:true,status:200,json:async()=>({id:'tx-member-invite'})};
      }
      return { ok: true, status: 200, json: async () => ({}) };
    });
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
    vi.unstubAllEnvs();
    if (origJwtSecret === undefined) delete process.env.SUPABASE_JWT_SECRET;
    else process.env.SUPABASE_JWT_SECRET = origJwtSecret;
    if (origResendKey === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = origResendKey;
  });

  it('POST /api/members/[id]/resend-invite enforces auth, role, cross-venue, status, linked, and email checks', async () => {
    setupEnhancementsDb({
      commander_members: [
        { id: 'mem-erased', venue_id: VENUE_ID, first_name: 'REDACTED', last_name: 'ERASURE', notes: '[LAWFUL-ERASURE-TOMBSTONE:2026-12-01]' },
        { id: 'mem-banned', venue_id: VENUE_ID, first_name: 'Bad', last_name: 'Actor', email: 'bad@example.com', membership_status: 'banned' },
        { id: 'mem-linked', venue_id: VENUE_ID, first_name: 'Linked', last_name: 'Player', email: 'daniel@example.com', user_id: USER_EXISTING, membership_status: 'active' },
        { id: 'mem-no-contact', venue_id: VENUE_ID, first_name: 'No', last_name: 'Contact', email: null, phone: null, membership_status: 'active' },
        { id: 'mem-phone-only', venue_id: VENUE_ID, first_name: 'Phone', last_name: 'Only', email: null, phone: '7083870199', membership_status: 'active' },
        { id: 'mem-other', venue_id: OTHER_VENUE_ID, first_name: 'Other', last_name: 'Club', email: 'other@example.com', membership_status: 'active' },
      ],
    });
    const cashierHdr = await staffHeader(CASHIER);

    const r405 = await call(resendInviteHandler, { method: 'GET', query: { id: 'mem-linked' }, headers: cashierHdr });
    expect(r405.statusCode).toBe(405);
    expect(r405.headers.allow).toEqual(['POST']);
    expect(r405.headers['cache-control']).toBe('private, no-store');

    const r401 = await call(resendInviteHandler, { method: 'POST', query: { id: 'mem-linked' } });
    expect(r401.statusCode).toBe(401);

    const rDealer = await call(resendInviteHandler, { method: 'POST', query: { id: 'mem-linked' }, headers: await staffHeader(DEALER) });
    expect(rDealer.statusCode).toBe(403);

    const rCross = await call(resendInviteHandler, { method: 'POST', query: { id: 'mem-other' }, headers: cashierHdr });
    expect(rCross.statusCode).toBe(403);

    const r404 = await call(resendInviteHandler, { method: 'POST', query: { id: 'missing-id' }, headers: cashierHdr });
    expect(r404.statusCode).toBe(404);

    const rErased = await call(resendInviteHandler, { method: 'POST', query: { id: 'mem-erased' }, headers: cashierHdr });
    expect(rErased.statusCode).toBe(409);

    const rBanned = await call(resendInviteHandler, { method: 'POST', query: { id: 'mem-banned' }, headers: cashierHdr });
    expect(rBanned.statusCode).toBe(403);

    const rLinked = await call(resendInviteHandler, { method: 'POST', query: { id: 'mem-linked' }, headers: cashierHdr });
    expect(rLinked.statusCode).toBe(409);

    const rNoContact = await call(resendInviteHandler, { method: 'POST', query: { id: 'mem-no-contact' }, headers: cashierHdr });
    expect(rNoContact.statusCode).toBe(400);

    const rPhoneOnly = await call(resendInviteHandler, { method: 'POST', query: { id: 'mem-phone-only' }, headers: cashierHdr });
    expect(rPhoneOnly.statusCode).toBe(400);
    expect(rPhoneOnly.body.error.code).toBe('EMAIL_REQUIRED');
  });

  it('an unresolved resend owns the member operation before any replacement token or email is issued', async () => {
    const db=setupEnhancementsDb({commander_members:[{id:'mem-unknown',venue_id:VENUE_ID,first_name:'Jane',last_name:'Doe',
      email:'brand-new@example.com',phone:'7083870199',membership_status:'active',user_id:null}]});
    const priorFetch=globalThis.fetch;
    globalThis.fetch=vi.fn((url,options)=>String(url)==='https://api.prelude.dev/v2/notify'
      ? Promise.reject(new Error('acknowledgment lost')) : priorFetch(url,options));
    const request=async send_sms=>call(resendInviteHandler,{method:'POST',query:{id:'mem-unknown'},headers:await staffHeader(CASHIER),body:{send_sms}});
    const first=await request(true);
    expect(first.statusCode).toBe(200);expect(first.body.data.sms_sent).toBe(false);
    expect(first.body.data.sms_reason).toBe('sms_outcome_unknown');expect(sentEmails).toHaveLength(1);
    const originalInvites=JSON.stringify(db.tables.commander_member_invites);
    const originalLink=sentEmails[0].html.match(/https:\/\/smarter\.poker\/club-invite\/[A-Za-z0-9_-]+/)[0];
    const privateToken=originalLink.split('/').at(-1);
    expect(JSON.stringify(db.tables.commander_notifications)).not.toContain(privateToken);
    expect(JSON.stringify(db.tables.commander_notifications)).not.toContain('/club-invite/');
    for(const send_sms of [true,false]) {
      const duplicate=await request(send_sms);
      expect(duplicate.statusCode).toBe(409);
      expect(duplicate.body.error.code).toBe('SMS_OUTCOME_UNRESOLVED');
      expect(JSON.stringify(db.tables.commander_member_invites)).toBe(originalInvites);
    }
    const notice=db.tables.commander_notifications[0];
    Object.assign(notice,preludeDelivery({id:'scheduled-provider-retry',type:'transactional.message.failed',created_at:new Date().toISOString(),
      payload:{reason:'network',next_retry_at:new Date(Date.now()+60000).toISOString()}},notice.metadata));
    expect(notice.status).toBe('sent');
    const retryOwned=JSON.stringify(notice);
    const scheduled=await request(true);
    expect(scheduled.statusCode).toBe(409);
    expect(JSON.stringify(notice)).toBe(retryOwned);
    expect(JSON.stringify(db.tables.commander_member_invites)).toBe(originalInvites);
    expect(sentEmails).toHaveLength(1);
    expect(globalThis.fetch.mock.calls.filter(([url])=>String(url)==='https://api.prelude.dev/v2/notify')).toHaveLength(1);
  });

  it('staff invitation feedback shows safe fixed reasons even when email succeeds', () => {
    expect(memberInviteSmsNote({email_sent:true,sms_reason:'sms_outcome_unknown'})).toContain('Unresolved');
    expect(memberInviteSmsNote({email_sent:true,sms_reason:'Prelude Rejected Message: invalid_template_variables raw-secret'})).toContain('Template');
    expect(memberInviteSmsNote({sms_reason:'arbitrary-private-token'})).not.toContain('arbitrary-private-token');
    expect(memberInviteSmsNote({sms_reason:'sms_unconfigured'})).toContain('Not Connected');
  });

  it('POST /api/members/[id]/resend-invite auto-links existing user or dispatches Email + SMS sharing the same invite URL without returning raw token', async () => {
    const db = setupEnhancementsDb({
      commander_members: [
        {
          id: 'mem-new-player',
          venue_id: VENUE_ID,
          first_name: 'Jane',
          last_name: 'Roe',
          email: 'jane.roe@example.com',
          phone: '(708) 387-0199',
          user_id: null,
          membership_status: 'active',
        },
        {
          id: 'mem-late-register',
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
      query: { id: 'mem-new-player' },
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
      query: { id: 'mem-late-register' },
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
    expect(db.tables.commander_members.find((m) => m.id === 'mem-late-register').user_id).toBe(USER_EXISTING);
  });

  it('POST /api/members/enroll shares inviteUrl across email + SMS, respects send_sms: false, and reports suppression honestly', async () => {
    const db = setupEnhancementsDb();
    const cashierHdr = await staffHeader(CASHIER);

    const enrollBody = (overrides = {}) => ({
      venue_id: VENUE_ID,
      first_name: 'Jane',
      last_name: 'Doe',
      email: 'jane.doe@example.com',
      phone: '(708) 387-0199',
      plan_id: PLAN_MONTHLY_ID,
      payment_method: 'cash',
      amount_collected: 25,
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
