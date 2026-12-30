/**
 * Member Onboarding End-To-End Hardening Regression Suite
 *
 * Covers every P0/P1 fix across:
 *   1. Production email delivery via sendCommanderEmail (World Hub Pro Resend relay)
 *   2. Avatar URL normalization & Shadow Ninja default guard (never overwriting scanned ID photos)
 *   3. Existing-account email lookup (auth.users RPC + profiles fallback excluding horses) & club auto-connect
 *   4. Print Station cashier_receipt rendering, CR80 CSS isolation, inline QR SVG,
 *      Desktop Silent OS Print routing, and partial thermal print deduplication
 *   5. API route hardening: enroll.js (PIN-signer 2FA, non-cash changeDue=0, already-linked user
 *      reconnect, qr_code collision retry, ALREADY_LINKED race, replay account_link accuracy),
 *      index.js (strict date coercion, legacy POST tier lockdown, photo_url validation),
 *      [id].js (photo_url validation, time_balance_delta + user_id, DOB fallback),
 *      profiles-search.js (horse exclusion, first_name/last_name multi-word search, avatar normalization)
 *   6. AddMemberModal.jsx & pages/commander/members.js UI & hardware contracts
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { harness, call, staffHeader, staffRow, installPinLimiter } from './helpers/w2cHarness';
import { waiverVersionFor } from '../../src/lib/commander/clubWaiver';

const escposMock = vi.hoisted(() => ({
  isSilentAutoPrintEnabled: vi.fn(() => true),
  printReceiptsDirect: vi.fn(async () => ({ printed: false, fallback: true })),
  isDesktopSilentPrintAvailable: vi.fn(() => false),
  printHtmlSilentlyViaDesktop: vi.fn(async () => ({ printed: false })),
}));

let customSupabaseClient = null;
function activeClient() {
  return customSupabaseClient || harness.client();
}

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => activeClient() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => activeClient() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({
  logAudit: vi.fn(async () => null),
  logAction: vi.fn(async () => null),
  AuditActions: {},
}));
vi.mock('../../src/lib/commander/escposPrinter', () => escposMock);

const { sendMemberClubEmail } = await import('../../src/lib/commander/memberInviteEmail.js');
const { verifyRelayTicket, RELAY_PURPOSE_EMAIL } = await import('../../src/lib/relay/relayTicket.js');
const {
  HUB_BASE_URL,
  normalizeHubAvatarUrl,
  isDefaultHubAvatar,
  resolveEffectiveMemberPhoto,
  validateMemberPhotoUrl,
  findExistingSmarterPokerUserByEmail,
  connectUserToClub,
} = await import('../../src/lib/commander/clubAccountLink.js');
const {
  buildJobHtml,
  buildThermalReceiptsForJob,
  buildCashierReceiptHtml,
} = await import('../../src/lib/commander/receiptTemplates.js');
const {
  buildMemberCardPrintHtml,
  buildEnrollmentCombinedPrintHtml,
  autoPrintMemberCard,
  autoPrintEnrollmentDocs,
} = await import('../../src/lib/commander/memberCardPrint.js');
const { default: enrollHandler } = await import('../../pages/api/members/enroll.js');
const { default: membersIndexHandler } = await import('../../pages/api/members/index.js');
const { default: memberByIdHandler } = await import('../../pages/api/members/[id].js');
const { default: profilesSearchHandler } = await import('../../pages/api/members/profiles-search.js');
const { _resetStaffSecondFactorPolicyCacheForTests } = await import('../../src/lib/commander/auth.js');

const ROOT = path.resolve(__dirname, '../..');
const readRepo = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const VENUE_ID = 1996;
const CASHIER = staffRow('cashier-1996', VENUE_ID, 'cashier', { pin: '4321', display_name: 'Alice Cashier' });
const FLOOR = staffRow('floor-1996', VENUE_ID, 'floor', { pin: '6666', display_name: 'Cara Floor' });
const PLAN_MONTHLY_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OP_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';
const HORSE_USER = '33333333-3333-4333-8333-333333333333';
const SOCIAL_PAGE_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const SCANNED_ID_PHOTO = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==';

function setupBaseDb(extra = {}) {
  const db = harness.reset({
    commander_staff: [CASHIER, FLOOR],
    poker_venues: [{ id: VENUE_ID, name: 'Club JAQK', city: 'Louisville', state: 'KY', timezone: 'America/Chicago', social_hub_page_id: SOCIAL_PAGE_ID }],
    commander_venue_settings: [{ venue_id: VENUE_ID, room_open: true, desk_customization: {} }],
    commander_membership_plans: [
      {
        id: PLAN_MONTHLY_ID,
        venue_id: VENUE_ID,
        tier: 'monthly',
        name: 'Monthly Membership',
        price_daily: null,
        price_weekly: null,
        price_monthly: 25,
        price_yearly: null,
        is_active: true,
      },
    ],
    commander_members: [],
    commander_cash_transactions: [],
    commander_member_invites: [],
    staff_second_factor_policy: [],
    commander_venue_followers: [],
    page_followers: [],
    poker_near_me_favorites: [],
    social_pages: [
      {
        id: SOCIAL_PAGE_ID,
        slug: 'club-jaqk',
        name: 'Club JAQK',
        linked_venue_id: String(VENUE_ID),
        linked_entity_type: 'poker_venue',
        linked_entity_id: String(VENUE_ID),
        created_at: '2026-01-01T00:00:00.000Z',
      },
    ],
    social_page_followers: [],
    profiles: [
      {
        id: USER_A,
        username: 'riverviper65',
        display_name: 'Daniel B',
        full_name: null,
        first_name: 'Daniel',
        last_name: 'Bekavac',
        email: 'daniel@example.com',
        avatar_url: '/avatars/table/free_ninja.png',
        birthday: '1983-02-13',
        birth_year: 1983,
        is_horse: false,
      },
      {
        id: HORSE_USER,
        username: 'horse_bot_1',
        display_name: 'Daniel Horse',
        full_name: 'Daniel Bekavac',
        first_name: 'Daniel',
        last_name: 'Bekavac',
        email: 'horse@example.com',
        avatar_url: 'https://smarter.poker/avatars/horse.jpg',
        birthday: '1990-01-01',
        birth_year: 1990,
        is_horse: true,
      },
    ],
    ...extra,
  });
  installPinLimiter(db);
  return db;
}

/**
 * Wrap memoryDb's profiles queries with PostgreSQL `%`-wildcard ILIKE matching
 * so profiles-search multi-word first_name + last_name tests exercise real SQL patterns.
 */
function buildWildcardProfilesClient(db) {
  const base = db.client;
  const matchLike = (cell, pattern) => {
    if (typeof cell !== 'string') return false;
    const escaped = String(pattern)
      .replace(/[\\%_]/g, (m) => (m === '%' ? '\0PCT\0' : m === '_' ? '\0UND\0' : m))
      .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      .replace(/\0PCT\0/g, '.*')
      .replace(/\0UND\0/g, '.');
    return new RegExp(`^${escaped}$`, 'i').test(cell);
  };

  return {
    ...base,
    from(table) {
      if (table !== 'hub_listed_profiles') return base.from(table);
      const filters = [];
      let limitVal = null;
      const run = () => {
        let rows = (db.tables.profiles || []).filter((row) => filters.every(([k, c, v]) => {
          if (k === 'eq') return String(row[c]) === String(v);
          if (k === 'ilike') return matchLike(row[c], v);
          if (k === 'or') {
            return String(c).split(',').some((part) => {
              const [col, op, ...rest] = part.split('.');
              const val = rest.join('.');
              if (op === 'eq') return String(row[col]) === val;
              if (op === 'is' && val === 'null') return row[col] === null || row[col] === undefined;
              return false;
            });
          }
          return true;
        }));
        if (limitVal !== null) rows = rows.slice(0, limitVal);
        return { data: rows.map((r) => ({ ...r })), error: null };
      };
      const b = {
        select() { return b; },
        eq(c, v) { filters.push(['eq', c, v]); return b; },
        ilike(c, v) { filters.push(['ilike', c, v]); return b; },
        or(expr) { filters.push(['or', expr]); return b; },
        limit(n) { limitVal = n; return b; },
        maybeSingle() { const r = run(); return Promise.resolve({ data: r.data[0] || null, error: null }); },
        then(ok, bad) { return Promise.resolve(run()).then(ok, bad); },
      };
      return b;
    },
  };
}

describe('1. Production Email Delivery via sendCommanderEmail Relay', () => {
  it('routes enrollment invite emails through World Hub relay when RESEND_API_KEY is absent', async () => {
    let seenUrl = null;
    let seenInit = null;
    const fetchImpl = vi.fn(async (url, init) => {
      seenUrl = url;
      seenInit = init;
      return { ok: true, status: 200, json: async () => ({ ok: true, id: 'relay_msg_1' }) };
    });

    const out = await sendMemberClubEmail({
      email: 'newplayer@example.com',
      firstName: '<b>Jane</b>',
      venueName: 'Club JAQK\r\nBcc: evil@attacker.test',
      mode: 'invite',
      inviteUrl: 'https://smarter.poker/club-invite/abc123',
      env: { SUPABASE_JWT_SECRET: 'shared-relay-secret' },
      fetchImpl,
    });

    expect(out).toMatchObject({ sent: true, id: 'relay_msg_1', transport: 'relay' });
    expect(seenUrl).toBe('https://smarter.poker/api/internal/commander-email');
    const body = JSON.parse(seenInit.body);
    expect(
      verifyRelayTicket(seenInit.headers['x-relay-ticket'], 'shared-relay-secret', RELAY_PURPOSE_EMAIL, body.payload).ok
    ).toBe(true);

    const payload = JSON.parse(body.payload);
    expect(payload.to).toEqual(['newplayer@example.com']);
    expect(payload.subject).not.toMatch(/[\r\n]/);
    expect(payload.html).not.toContain('<b>Jane</b>');
    expect(payload.html).toContain('&lt;b&gt;Jane&lt;/b&gt;');
    expect(payload.html).toContain('https://smarter.poker/club-invite/abc123');
    expect(payload.html).not.toContain('#3B82F6');
  });

  it('returns email_unconfigured when neither RESEND_API_KEY nor SUPABASE_JWT_SECRET is set', async () => {
    const out = await sendMemberClubEmail({
      email: 'jane@example.com',
      firstName: 'Jane',
      venueName: 'Club JAQK',
      mode: 'connected',
      env: {},
    });
    expect(out.sent).toBe(false);
    expect(out.reason).toBe('email_unconfigured');
  });

  it('supports sendEmailFn injection and never calls api.resend.com directly in source', async () => {
    const mockSender = vi.fn(async () => ({ ok: true, id: 'inj_1', transport: 'relay' }));
    const out = await sendMemberClubEmail({
      email: 'player@example.com',
      firstName: 'Dan',
      venueName: 'Club JAQK',
      mode: 'connected',
      sendEmailFn: mockSender,
    });
    expect(out).toMatchObject({ sent: true, id: 'inj_1', transport: 'relay' });
    expect(mockSender).toHaveBeenCalledTimes(1);

    const src = readRepo('src/lib/commander/memberInviteEmail.js');
    expect(src).not.toMatch(/api\.resend\.com/);
    expect(src).toMatch(/sendCommanderEmail/);
  });
});

describe('2. Avatar Normalization & Shadow Ninja Default Guard', () => {
  it('normalizes relative Hub paths and rejects unsafe schemes', () => {
    expect(normalizeHubAvatarUrl('/avatars/table/free_ninja.png')).toBe(`${HUB_BASE_URL}/avatars/table/free_ninja.png`);
    expect(normalizeHubAvatarUrl('https://cdn.smarter.poker/u/123.jpg')).toBe('https://cdn.smarter.poker/u/123.jpg');
    expect(normalizeHubAvatarUrl('javascript:alert(1)')).toBeNull();
    expect(normalizeHubAvatarUrl('http://insecure.example/a.png')).toBeNull();
    expect(normalizeHubAvatarUrl('//evil.example/a.png')).toBeNull();
    expect(normalizeHubAvatarUrl('data:image/svg+xml,<svg/>')).toBeNull();
  });

  it('identifies default Shadow Ninja, default-avatar, and SVG monograms', () => {
    expect(isDefaultHubAvatar(null)).toBe(true);
    expect(isDefaultHubAvatar('')).toBe(true);
    expect(isDefaultHubAvatar('/avatars/table/free_ninja.png')).toBe(true);
    expect(isDefaultHubAvatar('https://smarter.poker/avatars/table/free_ninja.png')).toBe(true);
    expect(isDefaultHubAvatar('https://smarter.poker/default-avatar.png')).toBe(true);
    expect(isDefaultHubAvatar('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=')).toBe(true);
    expect(isDefaultHubAvatar('https://smarter.poker/avatars/custom-player.jpg')).toBe(false);
  });

  it('preserves scanned ID photo when linked Hub account uses default Shadow Ninja avatar', () => {
    expect(resolveEffectiveMemberPhoto('/avatars/table/free_ninja.png', SCANNED_ID_PHOTO)).toBe(SCANNED_ID_PHOTO);
    expect(resolveEffectiveMemberPhoto('https://smarter.poker/avatars/custom.jpg', SCANNED_ID_PHOTO)).toBe(
      'https://smarter.poker/avatars/custom.jpg'
    );
    expect(resolveEffectiveMemberPhoto('/avatars/table/free_ninja.png', null)).toBe(
      `${HUB_BASE_URL}/avatars/table/free_ninja.png`
    );
    expect(resolveEffectiveMemberPhoto(null, null)).toBeNull();
  });

  it('validates member photo_url allowlist strictly', () => {
    expect(validateMemberPhotoUrl(SCANNED_ID_PHOTO)).toEqual({ ok: true, value: SCANNED_ID_PHOTO });
    expect(validateMemberPhotoUrl('https://smarter.poker/p.webp')).toEqual({ ok: true, value: 'https://smarter.poker/p.webp' });
    expect(validateMemberPhotoUrl('javascript:alert(1)').ok).toBe(false);
    expect(validateMemberPhotoUrl('data:image/svg+xml,<svg onload=alert(1)/>').ok).toBe(false);
    expect(validateMemberPhotoUrl('http://plain.example/a.jpg').ok).toBe(false);
  });
});

describe('3. Email Lookup (auth.users RPC + Horse Exclusion) & Club Auto-Connect', () => {
  it('uses commander_find_profile_by_email RPC first and excludes AI horses', async () => {
    const db = setupBaseDb();
    db.rpcHandlers.commander_find_profile_by_email = ({ p_email }) => {
      if (p_email === 'authonly@example.com') {
        return {
          data: [{
            id: USER_B,
            username: 'authonly_player',
            display_name: 'Auth Only',
            full_name: 'Auth Only Player',
            avatar_url: '/avatars/custom.jpg',
            birthday: '1988-07-04',
            birth_year: 1988,
            is_horse: false,
          }],
          error: null,
        };
      }
      if (p_email === 'horse@example.com') {
        return { data: [{ id: HORSE_USER, is_horse: true }], error: null };
      }
      return { data: [], error: null };
    };

    const found = await findExistingSmarterPokerUserByEmail(harness.client(), 'AuthOnly@Example.COM');
    expect(found.error).toBeNull();
    expect(found.profile?.id).toBe(USER_B);
    expect(found.profile?.avatar_url).toBe(`${HUB_BASE_URL}/avatars/custom.jpg`);

    const horse = await findExistingSmarterPokerUserByEmail(harness.client(), 'horse@example.com');
    expect(horse.profile).toBeNull();
  });

  it('falls back to profiles query excluding is_horse=true when RPC is unavailable', async () => {
    const db = setupBaseDb();
    db.rpcHandlers.commander_find_profile_by_email = () => ({ data: null, error: { message: 'function does not exist' } });

    const realUser = await findExistingSmarterPokerUserByEmail(harness.client(), 'DANIEL@example.com');
    expect(realUser.error).toBeNull();
    expect(realUser.profile?.id).toBe(USER_A);

    const horse = await findExistingSmarterPokerUserByEmail(harness.client(), 'horse@example.com');
    expect(horse.profile).toBeNull();
  });

  it('connectUserToClub preserves rejected follower, promotes pending, upserts near-me favorite, and backfills only NULL DOB', async () => {
    const db = setupBaseDb({
      profiles: [
        {
          id: USER_A,
          username: 'dan',
          email: 'dan@example.com',
          birthday: null,
          birth_year: null,
          is_horse: false,
        },
        {
          id: USER_B,
          username: 'bob',
          email: 'bob@example.com',
          birthday: '1975-06-15',
          birth_year: 1975,
          is_horse: false,
        },
      ],
      social_page_followers: [
        { id: 'spf-pending', page_id: SOCIAL_PAGE_ID, user_id: USER_A, role: 'follower', status: 'pending' },
        { id: 'spf-rejected', page_id: SOCIAL_PAGE_ID, user_id: USER_B, role: 'follower', status: 'rejected' },
      ],
    });

    // Pending -> promoted to approved + DOB backfilled + near-me favorite created
    const resA = await connectUserToClub(harness.client(), {
      userId: USER_A,
      venueId: VENUE_ID,
      venueName: 'Club JAQK',
      dateOfBirth: '1983-02-13',
    });
    expect(resA.socialPageFollower).toBe(true);
    expect(resA.nearMeFavorite).toBe(true);
    expect(db.tables.social_page_followers.find((r) => r.user_id === USER_A).status).toBe('approved');
    expect(db.tables.poker_near_me_favorites.find((r) => r.user_id === USER_A)).toMatchObject({
      venue_id: String(VENUE_ID),
      venue_name: 'Club JAQK',
      venue_type: 'poker_club',
    });
    expect(db.tables.profiles.find((r) => r.id === USER_A)).toMatchObject({
      birthday: '1983-02-13',
      birth_year: 1983,
    });

    // Rejected -> preserved as rejected; existing DOB untouched; invalid date rejected
    const resB = await connectUserToClub(harness.client(), {
      userId: USER_B,
      venueId: VENUE_ID,
      venueName: 'Club JAQK',
      dateOfBirth: '1999-02-30',
    });
    expect(resB.socialPageFollower).toBe(false);
    expect(resB.nearMeFavorite).toBe(true);
    expect(db.tables.social_page_followers.find((r) => r.user_id === USER_B).status).toBe('rejected');
    expect(db.tables.profiles.find((r) => r.id === USER_B)).toMatchObject({
      birthday: '1975-06-15',
      birth_year: 1975,
    });
  });

  it('connectUserToClub deterministically resolves social_pages via metadata->>linked_venue_id oldest-first when direct link is absent', async () => {
    const db = setupBaseDb({
      poker_venues: [{ id: VENUE_ID, name: 'Club JAQK', social_hub_page_id: null }],
      social_pages: [
        {
          id: 'sp-newer',
          slug: 'club-jaqk-newer',
          name: 'Club JAQK Newer',
          linked_venue_id: null,
          linked_entity_type: null,
          linked_entity_id: null,
          metadata: { linked_venue_id: String(VENUE_ID) },
          created_at: '2026-06-01T00:00:00.000Z',
        },
        {
          id: 'sp-oldest',
          slug: 'club-jaqk-oldest',
          name: 'Club JAQK Oldest',
          linked_venue_id: null,
          linked_entity_type: null,
          linked_entity_id: null,
          metadata: { linked_venue_id: String(VENUE_ID) },
          created_at: '2025-01-01T00:00:00.000Z',
        },
      ],
    });

    const res = await connectUserToClub(harness.client(), {
      userId: USER_A,
      venueId: VENUE_ID,
      venueName: 'Club JAQK',
    });
    expect(res.socialPageFollower).toBe(true);
    expect(res.socialPageSlug).toBe('club-jaqk-oldest');
    expect(db.tables.social_page_followers.find((r) => r.user_id === USER_A)).toMatchObject({
      page_id: 'sp-oldest',
      role: 'follower',
      status: 'approved',
    });
  });
});

describe('4. Print Station, CR80 CSS Isolation, Inline QR SVG, Desktop Silent OS Print & Partial Thermal Dedup', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    escposMock.isSilentAutoPrintEnabled.mockReturnValue(true);
    escposMock.printReceiptsDirect.mockResolvedValue({ printed: false, fallback: true });
    escposMock.isDesktopSilentPrintAvailable.mockReturnValue(false);
    escposMock.printHtmlSilentlyViaDesktop.mockResolvedValue({ printed: false });
  });

  it('renders cashier_receipt in Print Station HTML and thermal builders', () => {
    const job = {
      job_type: 'custom',
      payload: {
        receipts: [
          {
            receipt_kind: 'cashier_receipt',
            venueName: 'Club JAQK',
            subtitle: 'Louisville, KY',
            title: 'MEMBERSHIP PAYMENT RECEIPT',
            lines: [
              { label: 'Member', value: 'Jane Doe' },
              { label: 'Plan', value: 'Monthly Membership' },
            ],
            total: '$25.00',
            footer: ['Paid By Cash', 'Thank You!'],
          },
        ],
      },
    };
    const html = buildJobHtml(job);
    expect(html).toContain('Club JAQK');
    expect(html).toContain('MEMBERSHIP PAYMENT RECEIPT');
    expect(html).toContain('Jane Doe');
    expect(html).toContain('$25.00');
    expect(html).toContain('Paid By Cash');
    expect(html).not.toMatch(/Tournament Seat Change/i);

    const directHtml = buildCashierReceiptHtml(job.payload.receipts);
    expect(directHtml).toContain('<div class="total">$25.00</div>');
    expect(directHtml).toContain('MEMBERSHIP PAYMENT RECEIPT');

    const thermal = buildThermalReceiptsForJob(job);
    expect(thermal).toHaveLength(1);
    expect(thermal[0]).toMatchObject({
      venueName: 'Club JAQK',
      title: 'MEMBERSHIP PAYMENT RECEIPT',
      total: '$25.00',
    });

    const psSrc = readRepo('pages/commander/print-station.js');
    expect(psSrc).toMatch(/buildCashierReceiptHtml/);
    expect(psSrc).toMatch(/cashier_receipt/);
  });

  it('inlines QR <svg> directly inside member card HTML and isolates combined receipt + CR80 card CSS', () => {
    const member = {
      id: 'm1',
      first_name: 'Jane',
      last_name: 'Doe',
      member_number: 'JAQK-0042',
      qr_code: 'CMD-1996-JAQK0042',
      membership_tier: 'monthly',
      created_at: '2026-12-13T00:00:00.000Z',
    };
    const card80 = buildMemberCardPrintHtml(member, { venueName: 'Club JAQK', format: '80mm' });
    const cardCr80 = buildMemberCardPrintHtml(member, { venueName: 'Club JAQK', format: 'cr80' });
    expect(card80).toMatch(/<div class="qr"[^>]*><svg /);
    expect(cardCr80).toMatch(/<div class="qr"[^>]*><svg /);
    expect(cardCr80).not.toMatch(/<img[^>]*src="data:image\/svg\+xml/);

    const receiptHtml = `<!DOCTYPE html><html><head><style>@page{margin:0;size:80mm auto;}body{font-family:'Courier New',monospace;}.divider{border-top:1px dashed #000;}</style></head><body><div class="receipt">PAYMENT RECEIPT $25.00</div></body></html>`;
    const combined = buildEnrollmentCombinedPrintHtml(receiptHtml, cardCr80, 'Jane Doe');
    expect(combined).toContain('.enroll-receipt-page');
    expect(combined).toContain('.enroll-card-page');
    expect(combined).toContain("font-family:'Courier New',monospace");
    expect(combined).toContain('border-top:1px dashed #000');
    expect(combined).not.toMatch(/size:\s*86mm\s+54mm/i);
    expect(combined).not.toMatch(/[^-]height:\s*54mm/i);
  });

  it('routes browser/CR80 member card & enrollment docs through Desktop Silent OS Print', async () => {
    const prevWindow = globalThis.window;
    globalThis.window = {
      localStorage: {
        getItem: () => JSON.stringify({ format: 'cr80', mode: 'browser' }),
        setItem: () => {},
      },
    };
    escposMock.isDesktopSilentPrintAvailable.mockReturnValue(true);
    escposMock.printHtmlSilentlyViaDesktop.mockResolvedValue({ printed: true, deviceName: 'Star TSP143' });

    try {
      const member = { first_name: 'Jane', last_name: 'Doe', member_number: 'JAQK-1', qr_code: 'CMD-1996-1' };
      const cardRes = await autoPrintMemberCard(member, { venueName: 'Club JAQK', format: 'cr80', mode: 'browser' });
      expect(cardRes).toMatchObject({ printed: true, method: 'desktop-silent', format: 'cr80' });
      expect(escposMock.printHtmlSilentlyViaDesktop).toHaveBeenCalledTimes(1);

      escposMock.printHtmlSilentlyViaDesktop.mockClear();
      const enrollRes = await autoPrintEnrollmentDocs({
        receiptHtml: '<html><head><style></style></head><body><div>RECEIPT_UNIQUE_TOKEN</div></body></html>',
        receiptThermal: { venueName: 'Club JAQK', title: 'RECEIPT', lines: [], total: '$25.00' },
        member,
        venueName: 'Club JAQK',
      });
      expect(enrollRes).toMatchObject({ receiptPrinted: true, qrStickerPrinted: true, method: 'desktop-silent' });
      // CR80 enrollment splits the 80mm receipt and 86x54mm CR80 card into two separate print calls
      expect(escposMock.printHtmlSilentlyViaDesktop).toHaveBeenCalledTimes(2);
      expect(escposMock.printHtmlSilentlyViaDesktop.mock.calls[0][1]).toMatchObject({
        preferLabelPrinter: false,
        avoidThermalReceipt: false,
      });
      expect(escposMock.printHtmlSilentlyViaDesktop.mock.calls[1][1]).toMatchObject({
        preferLabelPrinter: false,
        avoidThermalReceipt: true,
      });
    } finally {
      globalThis.window = prevWindow;
    }
  });

  it('on direct thermal partial failure (Receipt succeeds, QR fails), fallback prints ONLY QR Sticker (zero duplicate receipt)', async () => {
    const prevWindow = globalThis.window;
    const prevNavigator = globalThis.navigator;
    globalThis.window = {
      localStorage: {
        getItem: () => JSON.stringify({ format: '80mm', mode: 'auto' }),
        setItem: () => {},
      },
    };
    if (typeof globalThis.navigator === 'undefined') {
      Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true });
    }

    // Slip #1 (Payment Receipt) prints thermally; Slip #2 (QR Sticker) fails thermally
    escposMock.printReceiptsDirect
      .mockResolvedValueOnce({ printed: true, fallback: false, transport: 'usb', protocol: 'star-graphic' })
      .mockResolvedValueOnce({ printed: false, fallback: true, error: 'Paper cover opened' });
    escposMock.isDesktopSilentPrintAvailable.mockReturnValue(true);
    escposMock.printHtmlSilentlyViaDesktop.mockResolvedValue({ printed: true, deviceName: 'Star TSP143' });

    try {
      const res = await autoPrintEnrollmentDocs({
        receiptHtml: '<html><head><style></style></head><body><div>UNIQUE_PAYMENT_RECEIPT_DO_NOT_DUPLICATE</div></body></html>',
        receiptThermal: { venueName: 'Club JAQK', title: 'PAYMENT RECEIPT', lines: [], total: '$25.00' },
        member: { first_name: 'Jane', last_name: 'Doe', member_number: 'JAQK-99', qr_code: 'CMD-1996-99' },
        venueName: 'Club JAQK',
      });

      expect(res.receiptPrinted).toBe(true);
      expect(res.qrStickerPrinted).toBe(true);
      expect(escposMock.printReceiptsDirect).toHaveBeenCalledTimes(2);
      expect(escposMock.printHtmlSilentlyViaDesktop).toHaveBeenCalledTimes(1);
      const fallbackHtmlSent = escposMock.printHtmlSilentlyViaDesktop.mock.calls[0][0];
      expect(fallbackHtmlSent).toContain('JAQK-99');
      expect(fallbackHtmlSent).not.toContain('UNIQUE_PAYMENT_RECEIPT_DO_NOT_DUPLICATE');
    } finally {
      globalThis.window = prevWindow;
      if (prevNavigator === undefined) delete globalThis.navigator;
    }
  });
});

describe('5. Commander API Route Hardening (enroll, index, [id], profiles-search)', () => {
  let origFetch;
  let relayPayloads;

  beforeEach(() => {
    customSupabaseClient = null;
    _resetStaffSecondFactorPolicyCacheForTests();
    origFetch = globalThis.fetch;
    relayPayloads = [];
    process.env.SUPABASE_JWT_SECRET = 'test-relay-secret';
    delete process.env.RESEND_API_KEY;
    globalThis.fetch = vi.fn(async (url, opts) => {
      if (String(url).includes('/api/internal/commander-email')) {
        const wrapper = JSON.parse(opts.body);
        relayPayloads.push(JSON.parse(wrapper.payload));
        return { ok: true, status: 200, json: async () => ({ ok: true, id: 'relay_ok' }) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    });
  });

  afterEach(() => {
    customSupabaseClient = null;
    globalThis.fetch = origFetch;
    delete process.env.SUPABASE_JWT_SECRET;
  });

  it('enroll.js enforces 2FA on the PIN-signing staff member even when caller session is floor', async () => {
    setupBaseDb({
      staff_second_factor_policy: [
        { scope: 'commander_cashier', enforce: true },
      ],
    });

    const res = await call(enrollHandler, {
      method: 'POST',
      headers: await staffHeader(FLOOR),
      body: {
        venue_id: VENUE_ID,
        first_name: 'Jane',
        last_name: 'Doe',
        date_of_birth: '1983-02-13',
        id_number: 'D123-4567-8901',
        email: 'jane@example.com',
        phone: '7085550199',
        plan_id: PLAN_MONTHLY_ID,
        payment_method: 'cash',
        amount_collected: 25,
        waiver_accepted: true,
        staff_pin: '4321', // Alice Cashier's PIN — requires 2FA under commander_cashier!
        operation_id: OP_ID,
      },
    });
    expect(res.statusCode).toBe(403);
    expect(res.body.error.code).toBe('SECOND_FACTOR_REQUIRED');
    expect(res.body.requiresMfa).toBe(true);
  });

  it('enroll.js takes a waiver signed on the phone only from the same person and only for the current waiver', async () => {
    const seed = {
      commander_venue_settings: [{ venue_id: VENUE_ID, room_open: true, desk_customization: { id_security: { waiver_version: 'v3', waiver_text: 'New Terms', require_front_and_back: false } } }],
    };
    const enroll = async (db, extra) => {
      db.rpcHandlers.commander_enroll_member_with_payment = vi.fn(() => ({ data: null, error: { code: 'P0001', message: 'reached the sale' } }));
      const res = await call(enrollHandler, {
        method: 'POST',
        headers: await staffHeader(CASHIER),
        body: {
          venue_id: VENUE_ID, first_name: 'Jane', last_name: 'Doe', date_of_birth: '1983-02-13', id_number: 'D123-4567-8901',
          email: 'jane@example.com', phone: '7085550199', plan_id: PLAN_MONTHLY_ID, payment_method: 'cash', amount_collected: 25,
          staff_pin: '4321', operation_id: OP_ID, waiver_accepted: true, waiver_version: waiverVersionFor('v3', 'New Terms'), waiver_signer_name: 'Jane Doe', ...extra,
        },
      });
      return { res, sold: db.rpcHandlers.commander_enroll_member_with_payment.mock.calls.length };
    };

    const old = await enroll(setupBaseDb(seed), { waiver_presigned: true, waiver_version: 'v2' });
    expect(old.res.statusCode).toBe(409);
    expect(old.res.body).toMatchObject({ success: false, code: 'WAIVER_VERSION_CHANGED', waiver: { current_version: waiverVersionFor('v3', 'New Terms'), current_text: 'New Terms' } });
    expect(old.sold).toBe(0);

    const other = await enroll(setupBaseDb(seed), { waiver_presigned: true, waiver_signer_name: 'John Doe' });
    expect(other.res.statusCode).toBe(409);
    expect(other.res.body.code).toBe('WAIVER_SIGNER_MISMATCH');
    expect(other.sold).toBe(0);

    expect((await enroll(setupBaseDb(seed), { waiver_presigned: true })).sold).toBe(1);

    // A retry of a sale that already went through is a replay, never a refusal.
    const paid = { ...seed, commander_cash_transactions: [{ id: 'tx-1', venue_id: VENUE_ID, idempotency_key: `cashier:${VENUE_ID}:enroll_${OP_ID}` }] };
    expect((await enroll(setupBaseDb(paid), { waiver_presigned: true, waiver_version: 'v2' })).sold).toBe(1);
  });

  it('enroll.js forces change_due = 0 on non-cash payments, retries qr_code 23505, and returns display_full_name + effective_photo_url', async () => {
    const db = setupBaseDb();
    let attempts = 0;
    db.rpcHandlers.commander_enroll_member_with_payment = (params) => {
      attempts += 1;
      if (attempts === 1) {
        return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "commander_members_qr_code_key"' } };
      }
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
          transaction: { id: 'tx-1', amount: 25, payment_method: params.p_method },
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
        first_name: 'Daniel',
        last_name: 'Bekavac',
        email: 'daniel@example.com',
        phone: '7085550199',
        date_of_birth: '1983-02-13',
        id_number: 'D123-4567-8901',
        photo_url: SCANNED_ID_PHOTO,
        plan_id: PLAN_MONTHLY_ID,
        payment_method: 'card',
        amount_collected: 50,
        waiver_accepted: true,
        staff_pin: '4321',
        operation_id: OP_ID,
      },
    });
    expect(res.statusCode).toBe(201);
    expect(attempts).toBe(2);
    expect(res.body.data.change_due).toBe(0);
    // Linked user has Shadow Ninja avatar -> effective_photo_url MUST keep scanned ID photo!
    expect(res.body.data.member.effective_photo_url).toBe(SCANNED_ID_PHOTO);
    expect(res.body.data.linked_profile.display_full_name).toBe('Daniel Bekavac');
    expect(res.body.data.linked_profile.birth_month_year).toBe('Feb 1983');
    expect(res.body.data.linked_profile.avatar_url).toBe(`${HUB_BASE_URL}/avatars/table/free_ninja.png`);
    expect(relayPayloads).toHaveLength(1);
    expect(relayPayloads[0].to).toEqual(['daniel@example.com']);
  });

  it('enroll.js connects existing user already linked to another room card without minting a bogus signup invite', async () => {
    const db = setupBaseDb({
      commander_members: [
        {
          id: 'existing-card-1',
          venue_id: VENUE_ID,
          user_id: USER_A,
          first_name: 'Prior',
          last_name: 'Cardholder',
          email: 'prior.card@example.com',
          member_number: 'JAQK-0001',
        },
      ],
    });
    db.rpcHandlers.commander_enroll_member_with_payment = (params) => {
      expect(params.p_member.user_id).toBeNull();
      const created = {
        id: '99999999-9999-4999-8999-999999999998',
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
          transaction: { id: 'tx-2', amount: 25, payment_method: 'cash' },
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
        first_name: 'Daniel',
        last_name: 'Bekavac',
        date_of_birth: '1983-02-13',
        id_number: 'D123-4567-8901',
        email: 'daniel@example.com',
        phone: '7085550199',
        plan_id: PLAN_MONTHLY_ID,
        payment_method: 'cash',
        amount_collected: 25,
        waiver_accepted: true,
        staff_pin: '4321',
        operation_id: OP_ID,
      },
    });
    expect(res.statusCode).toBe(201);
    expect(res.body.data.account_link.status).toBe('linked_existing');
    expect(res.body.data.account_link.club_connected).toBe(true);
    expect(db.tables.commander_member_invites).toHaveLength(0);
    expect(db.tables.poker_near_me_favorites.some((r) => r.user_id === USER_A)).toBe(true);
    expect(relayPayloads).toHaveLength(1);
    expect(relayPayloads[0].subject).toMatch(/Added To Your Smarter\.Poker Account/);
  });

  it('enroll.js maps uq_commander_members_venue_user_id race to 409 ALREADY_LINKED and reports accurate replay status', async () => {
    const db = setupBaseDb();
    db.rpcHandlers.commander_enroll_member_with_payment = () => ({
      data: null,
      error: { code: '23505', message: 'duplicate key value violates unique constraint "uq_commander_members_venue_user_id"' },
    });

    const raceRes = await call(enrollHandler, {
      method: 'POST',
      headers: await staffHeader(CASHIER),
      body: {
        venue_id: VENUE_ID,
        first_name: 'Daniel',
        last_name: 'Bekavac',
        date_of_birth: '1983-02-13',
        id_number: 'D123-4567-8901',
        email: 'daniel@example.com',
        phone: '7085550199',
        plan_id: PLAN_MONTHLY_ID,
        payment_method: 'cash',
        amount_collected: 25,
        waiver_accepted: true,
        staff_pin: '4321',
        operation_id: OP_ID,
      },
    });
    expect(raceRes.statusCode).toBe(409);
    expect(raceRes.body.code).toBe('ALREADY_LINKED');

    // Replay returns accurate account_link status without re-sending email
    db.rpcHandlers.commander_enroll_member_with_payment = () => ({
      data: {
        member: {
          id: 'rep-1',
          venue_id: VENUE_ID,
          user_id: USER_A,
          first_name: 'Daniel',
          last_name: 'Bekavac',
          photo_url: SCANNED_ID_PHOTO,
        },
        transaction: { id: 'tx-rep', amount: 25, payment_method: 'cash' },
        member_id: 'rep-1',
        plan_name: 'Monthly Membership',
        expires_at: '2027-01-12T00:00:00.000Z',
        replayed: true,
      },
      error: null,
    });

    const replayRes = await call(enrollHandler, {
      method: 'POST',
      headers: await staffHeader(CASHIER),
      body: {
        venue_id: VENUE_ID,
        first_name: 'Daniel',
        last_name: 'Bekavac',
        date_of_birth: '1983-02-13',
        id_number: 'D123-4567-8901',
        email: 'daniel@example.com',
        phone: '7085550199',
        plan_id: PLAN_MONTHLY_ID,
        payment_method: 'cash',
        amount_collected: 25,
        waiver_accepted: true,
        staff_pin: '4321',
        operation_id: OP_ID,
      },
    });
    expect(replayRes.statusCode).toBe(200);
    expect(replayRes.body.replayed).toBe(true);
    expect(replayRes.body.data.account_link.status).toBe('linked_existing');
    expect(replayRes.body.data.account_link.replayed).toBe(true);
    expect(relayPayloads).toHaveLength(0);
  });

  it('index.js rejects invalid partial dates with 400, locks down legacy POST membership tier, and protects scanned ID photo', async () => {
    setupBaseDb();

    const badDate = await call(membersIndexHandler, {
      method: 'POST',
      headers: await staffHeader(CASHIER),
      body: {
        venue_id: VENUE_ID,
        first_name: 'Jane',
        last_name: 'Doe',
        date_of_birth: 'Feb 1983',
      },
    });
    expect(badDate.statusCode).toBe(400);

    const badPhoto = await call(membersIndexHandler, {
      method: 'POST',
      headers: await staffHeader(CASHIER),
      body: {
        venue_id: VENUE_ID,
        first_name: 'Jane',
        last_name: 'Doe',
        photo_url: 'javascript:alert(1)',
      },
    });
    expect(badPhoto.statusCode).toBe(400);
    expect(badPhoto.body.code).toBe('INVALID_PHOTO_URL');

    const created = await call(membersIndexHandler, {
      method: 'POST',
      headers: await staffHeader(CASHIER),
      body: {
        venue_id: VENUE_ID,
        first_name: 'Daniel',
        last_name: 'Bekavac',
        email: 'DANIEL@Example.COM',
        user_id: USER_A,
        photo_url: SCANNED_ID_PHOTO,
        date_of_birth: '1983-02-13T12:00:00Z',
        membership_tier: 'yearly',
        membership_expires: '2030-01-01',
        waiver_accepted: true,
      },
    });
    expect(created.statusCode).toBe(201);
    const m = created.body.data.member;
    expect(m.membership_tier).toBe('standard');
    expect(m.membership_active).toBe(false);
    expect(m.membership_expires).toBeNull();
    expect(m.email).toBe('daniel@example.com');
    expect(m.date_of_birth).toBe('1983-02-13');
    expect(m.effective_photo_url).toBe(SCANNED_ID_PHOTO);
    expect(created.body.data.linked_profile.avatar_url).toBe(`${HUB_BASE_URL}/avatars/table/free_ninja.png`);
  });

  it('[id].js rejects unsafe photo_url, runs connectUserToClub with time_balance_delta + user_id, and preserves scanned ID photo', async () => {
    const db = setupBaseDb({
      commander_members: [
        {
          id: 'mem-100',
          venue_id: VENUE_ID,
          first_name: 'Daniel',
          last_name: 'Bekavac',
          photo_url: SCANNED_ID_PHOTO,
          date_of_birth: '1983-02-13',
          time_balance_minutes: 60,
          user_id: null,
        },
      ],
    });

    const badPhoto = await call(memberByIdHandler, {
      method: 'PUT',
      query: { id: 'mem-100' },
      headers: await staffHeader(CASHIER),
      body: { photo_url: 'data:image/svg+xml,<svg/>' },
    });
    expect(badPhoto.statusCode).toBe(400);
    expect(badPhoto.body.code).toBe('INVALID_PHOTO_URL');

    const badDob = await call(memberByIdHandler, {
      method: 'PUT',
      query: { id: 'mem-100' },
      headers: await staffHeader(CASHIER),
      body: { date_of_birth: '1983' },
    });
    expect(badDob.statusCode).toBe(400);

    // time_balance_delta + user_id together MUST still auto-connect club & return effective_photo_url
    db.rpcHandlers.commander_adjust_card_minutes = (params) => ({
      data: {
        member: {
          ...db.tables.commander_members[0],
          ...(params.p_updates || {}),
          time_balance_minutes: 90,
        },
        receipt: { id: 'rcpt-1', delta: 30 },
      },
      error: null,
    });

    const linked = await call(memberByIdHandler, {
      method: 'PUT',
      query: { id: 'mem-100' },
      headers: await staffHeader(CASHIER),
      body: { user_id: USER_A, time_balance_delta: 30 },
    });
    expect(linked.statusCode).toBe(200);
    expect(linked.body.data.member.effective_photo_url).toBe(SCANNED_ID_PHOTO);
    expect(linked.body.data.linked_profile.avatar_url).toBe(`${HUB_BASE_URL}/avatars/table/free_ninja.png`);
    expect(db.tables.poker_near_me_favorites.some((r) => r.user_id === USER_A)).toBe(true);

    // GET /[id] falls back to commander_members.date_of_birth when profile birthday/birth_year are NULL
    db.tables.profiles[0].birthday = null;
    db.tables.profiles[0].birth_year = null;
    db.tables.commander_members[0].user_id = USER_A;
    const fetched = await call(memberByIdHandler, {
      method: 'GET',
      query: { id: 'mem-100' },
      headers: await staffHeader(CASHIER),
    });
    expect(fetched.statusCode).toBe(200);
    expect(fetched.body.data.linked_profile.birth_month_year).toBe('Feb 1983');
    expect(fetched.body.data.member.effective_photo_url).toBe(SCANNED_ID_PHOTO);
  });

  it('profiles-search.js excludes AI horses, matches multi-word first_name + last_name, and normalizes relative avatar URLs', async () => {
    const db = setupBaseDb();
    customSupabaseClient = buildWildcardProfilesClient(db);

    const res = await call(profilesSearchHandler, {
      method: 'GET',
      query: { q: 'Daniel Bekavac', venue_id: String(VENUE_ID) },
      headers: await staffHeader(CASHIER),
    });
    expect(res.statusCode).toBe(200);
    const profiles = res.body.data.profiles;
    expect(profiles.map((p) => p.id)).toEqual([USER_A]);
    expect(profiles[0].avatar_url).toBe(`${HUB_BASE_URL}/avatars/table/free_ninja.png`);
    expect(profiles[0].display_full_name).toBe('Daniel Bekavac');
  });
});

describe('6. AddMemberModal.jsx & pages/commander/members.js Hardening Contracts', () => {
  const modalSrc = readRepo('src/components/commander/members/AddMemberModal.jsx');
  const membersPageSrc = readRepo('pages/commander/members.js');

  it('AddMemberModal.jsx sends top-level receipts array to print-queue and gates queueFn by PRINT_QUEUE_ROLES', () => {
    expect(modalSrc).toMatch(/PRINT_QUEUE_ROLES/);
    expect(modalSrc).toMatch(/receipts:\s*\[receiptObj\]/);
    expect(modalSrc).not.toMatch(/payload:\s*\{\s*receipts:/);
    expect(modalSrc).toMatch(/canQueuePrintStation\(\)\s*\?\s*queueToPrintStation\s*:\s*undefined/);
  });

  it('AddMemberModal.jsx fixes camera ref mount race, unmount cleanup, thermal reconnect, and deterministic operation_id', () => {
    expect(modalSrc).toMatch(/useEffect\(\(\)\s*=>\s*\{\s*if\s*\(showCamera && videoRef\.current && streamRef\.current\)\s*\{\s*videoRef\.current\.srcObject\s*=\s*streamRef\.current;\s*\}\s*\},\s*\[showCamera\]\)/);
    expect(modalSrc).toMatch(/tryReconnectThermalPrinter\(\)/);
    expect(modalSrc).toMatch(/generateOperationUuid/);
    expect(modalSrc).toMatch(/getRandomValues/);
    expect(modalSrc).toMatch(/requestFingerprint/);
  });

  it('AddMemberModal.jsx preserves pendingIdImagesRef on upload error with retry UI, handles rotated180, authoritative back merge, and glare fallback', () => {
    expect(modalSrc).toMatch(/retry-id-image-upload-button/);
    expect(modalSrc).toMatch(/handleRetryIdImagesUpload/);
    expect(modalSrc).toMatch(/meta\?\.source\s*!==\s*'face'/);
    expect(modalSrc).not.toMatch(/meta\?\.via\s*!==\s*'face'/);
    expect(modalSrc).toMatch(/AUTHORITATIVE_BARCODE_FIELDS/);
    expect(modalSrc).toMatch(/Front ID Photo Captured\. Using Verified Back Barcode Details\./);
    expect(modalSrc).toContain('readFlatbedId(flatbed');
    expect(readRepo('src/lib/commander/flatbedIdScan.js')).toMatch(/rotated && rendered\.rotated180Canvas/);
    expect(modalSrc).toMatch(/if\s*\(enrollmentCompleteRef\.current\s*\|\|\s*stepRef\.current\s*!==\s*1\)\s*return;/);
    expect(modalSrc).toMatch(/useDebounce\(profileQuery,\s*250\)/);
    expect(modalSrc).toMatch(/Phone Number Must Be 15 Digits Or Fewer/);
    expect(modalSrc).toMatch(/Member Enrolled/);
    expect(modalSrc).toMatch(/onMemberSynced\?\.\(/);
    expect(modalSrc).toMatch(/broadcastChange\('members'\)/);
  });

  it('pages/commander/members.js uses rotated180Canvas on flatbed, wires onPrepareIdCapture/onReleaseFaceReader to MemberDetailPanel, and syncs enrolled members immediately', () => {
    expect(membersPageSrc).toContain('readFlatbedId(flatbed');
    expect(membersPageSrc).toMatch(/onPrepareIdCapture=\{handlePrepareIdCapture\}/);
    expect(membersPageSrc).toMatch(/onReleaseFaceReader=\{handleReleaseFaceReader\}/);
    expect(membersPageSrc).toMatch(/onMemberSynced=\{handleMemberSynced\}/);
  });
});
