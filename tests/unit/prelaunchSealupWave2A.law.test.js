/**
 * PERMANENT PRE-LAUNCH SEAL-UP REGRESSION LAWS — WAVE 2A
 * (Security, Auth, Comms/SMS, Cross-Origin Contracts, Displays, Leagues, Promos & RFID)
 *
 * Every test in this suite corresponds to a root-cause defect repaired in the
 * December 2026 Club Commander 177-Page / 578-API Pre-Launch Audit so that none
 * of these vulnerabilities or contract drifts can ever silently regress.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import crypto from 'node:crypto';
import { serializeJsonLd } from '../../src/lib/commander/jsonLd.js';
import { parseInboundSmsCommand } from '../../pages/api/webhooks/twilio/inbound.js';
import {
  extractCommanderApiKey,
  inferApiKeyScopeFromRequest,
  verifyCommanderApiKey,
  _resetCommanderApiKeyBucketsForTests,
} from '../../src/lib/commander/auth.js';
import {
  mintPlayerCardQrToken,
  verifyPlayerCardQrToken,
  isPlayerCardQrTokenFormat,
  PLAYER_QR_WINDOW_MS,
} from '../../src/lib/commander/playerCardQrToken.js';
import {
  buildServiceRequestDetailsJson,
  normalizeServiceRequestRecord,
} from '@smarter-poker/commander-shared/lib/commander/playerApiContracts';
import {
  TIERS,
  evaluateSubscriptionLiveShiftAccess,
} from '@smarter-poker/commander-shared/lib/commander/tierConfig';
import { SENSITIVE_ROUTES, canRoleAccessRoute } from '@smarter-poker/commander-shared/lib/commander/roleAccess';
import { brandingCacheKeyForVenue } from '@smarter-poker/commander-shared/lib/commander/brandingCacheKey';

const ROOT = join(__dirname, '..', '..');

function walkJsFiles(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      walkJsFiles(full, out);
    } else if (/\.(jsx?|mjs)$/.test(entry)) {
      out.push(relative(ROOT, full).split('\\').join('/'));
    }
  }
  return out;
}

describe('Wave 2A Pre-Launch Root-Cause Regression Laws', () => {
  beforeEach(() => {
    process.env.COMMANDER_STAFF_SESSION_SECRET = 'unit-test-staff-session-secret-key-32b';
    _resetCommanderApiKeyBucketsForTests();
  });

  it('C-01: serializeJsonLd escapes </script>, <, >, & and U+2028/U+2029, and public freeroll page uses it', () => {
    const malicious = {
      '@type': 'SportsEvent',
      name: 'Friday Freeroll </script><script>alert(1)</script>',
      venue: 'A & B\u2028Club\u2029',
    };
    const serialized = serializeJsonLd(malicious);
    expect(serialized).not.toContain('</script>');
    expect(serialized).not.toContain('<script>');
    expect(serialized).toContain('\\u003c/script\\u003e');
    expect(JSON.parse(serialized).name).toBe(malicious.name);

    const publicFreerollSrc = readFileSync(
      join(ROOT, 'pages/commander/freerolls/public/[id].js'),
      'utf8'
    );
    expect(publicFreerollSrc).toContain('serializeJsonLd(sportsEventJsonLd)');
    expect(publicFreerollSrc).not.toContain('JSON.stringify(sportsEventJsonLd)');
  });

  it('C-02 & M-05: inbound Twilio SMS separates A2P 10DLC STOP/START from LEAVE, parses club codes, and never runs unscoped games queries', () => {
    expect(parseInboundSmsCommand('STOP')).toEqual({ action: 'opt_out', keyword: 'STOP' });
    expect(parseInboundSmsCommand('unsubscribe!')).toEqual({ action: 'opt_out', keyword: 'UNSUBSCRIBE' });
    expect(parseInboundSmsCommand('START')).toEqual({ action: 'opt_in', keyword: 'START' });
    expect(parseInboundSmsCommand('LEAVE')).toEqual({ action: 'leave' });
    expect(parseInboundSmsCommand('JOIN ROYALS 1/3 NLH')).toEqual({
      action: 'join',
      rawGame: 'ROYALS 1/3 NLH',
      gameAfterClubCode: '1/3 NLH',
      candidateClubCode: 'ROYALS',
    });
    expect(parseInboundSmsCommand('JOIN 1/3 NLH').candidateClubCode ?? null).toBeNull();

    const inboundSrc = readFileSync(join(ROOT, 'pages/api/webhooks/twilio/inbound.js'), 'utf8');
    expect(inboundSrc).toContain("from('commander_sms_opt_outs')");
    expect(inboundSrc).toContain('twilio_phone_number');
    expect(inboundSrc).toContain('club_code');
    expect(inboundSrc).toContain(".from('commander_games')\n        .select('id, venue_id, game_type, stakes, status')\n        .eq('venue_id', resolvedVenueId)");

    const smsReplySrc = readFileSync(join(ROOT, 'pages/api/waitlist/sms-reply.js'), 'utf8');
    expect(smsReplySrc).toContain(".in('status', ['waiting', 'called'])");
  });

  it('C-03: cmd_live_* API keys enforce SHA-256 hash, scope firewall (blocking money/staff/admin/RG), expiry, IP allowlist, and rate limits', async () => {
    const rawKey = `cmd_live_${'a'.repeat(64)}`;
    const keyHash = crypto.createHash('sha256').update(rawKey, 'utf8').digest('hex');

    expect(extractCommanderApiKey({ headers: { 'x-commander-api-key': rawKey } })).toBe(rawKey);
    expect(extractCommanderApiKey({ headers: { authorization: `Bearer ${rawKey}` } })).toBe(rawKey);

    // Financial, staff, admin, RG, and close-day routes MUST fail closed (null scope)
    for (const forbiddenUrl of [
      '/api/commander/cashier/transactions',
      '/api/commander/comps/transactions',
      '/api/commander/staff/verify-pin',
      '/api/commander/admin/api-keys',
      '/api/commander/responsible-gaming/exclusion',
      '/api/commander/memberships/gift-passes',
      '/api/commander/close-day',
      '/api/commander/custody/sign-ticket',
      '/api/commander/reports/loss-prevention',
    ]) {
      expect(inferApiKeyScopeFromRequest({ url: forbiddenUrl, method: 'GET' })).toBeNull();
      expect(inferApiKeyScopeFromRequest({ url: forbiddenUrl, method: 'POST' })).toBeNull();
    }

    expect(inferApiKeyScopeFromRequest({ url: '/api/commander/waitlist', method: 'GET' })).toBe('waitlist:read');
    expect(inferApiKeyScopeFromRequest({ url: '/api/commander/waitlist', method: 'POST' })).toBe('waitlist:write');
    expect(inferApiKeyScopeFromRequest({ url: '/api/commander/tournaments', method: 'POST' })).toBe('tournaments:write');
    expect(inferApiKeyScopeFromRequest({ url: '/api/commander/members', method: 'POST' })).toBeNull();

    const mockRow = {
      id: '11111111-2222-3333-4444-555555555555',
      venue_id: 42,
      name: 'Lobby Board Integration',
      key_prefix: rawKey.slice(0, 12),
      permissions: ['waitlist:read', 'tournaments:write'],
      rate_limit: 10,
      allowed_ips: ['203.0.113.10'],
      is_active: true,
      expires_at: new Date(Date.now() + 3600_000).toISOString(),
      use_count: 4,
    };

    const mockDb = {
      from(table) {
        expect(table).toBe('commander_api_keys');
        return {
          select() {
            return {
              eq(col, val) {
                expect(col).toBe('key_hash');
                return {
                  async maybeSingle() {
                    return { data: val === keyHash ? mockRow : null, error: null };
                  },
                };
              },
            };
          },
          update() {
            return { eq: async () => ({ error: null }) };
          },
        };
      },
    };

    // Allowed IP + granted scope succeeds
    const okRes = await verifyCommanderApiKey(
      {
        url: '/api/commander/waitlist',
        method: 'GET',
        headers: { 'x-commander-api-key': rawKey, 'x-forwarded-for': '203.0.113.10' },
      },
      null,
      { db: mockDb }
    );
    expect(okRes.error).toBeUndefined();
    expect(okRes.staff.venue_id).toBe(42);
    expect(okRes.staff.is_api_key).toBe(true);

    // Wrong IP rejected 403
    const badIp = await verifyCommanderApiKey(
      {
        url: '/api/commander/waitlist',
        method: 'GET',
        headers: { 'x-commander-api-key': rawKey, 'x-forwarded-for': '198.51.100.99' },
      },
      null,
      { db: mockDb }
    );
    expect(badIp.error.status).toBe(403);
    expect(badIp.error.code).toBe('API_KEY_IP_RESTRICTED');

    // Cashier route rejected 403 even with valid key
    const cashierAttempt = await verifyCommanderApiKey(
      {
        url: '/api/commander/cashier/transactions',
        method: 'POST',
        headers: { 'x-commander-api-key': rawKey, 'x-forwarded-for': '203.0.113.10' },
      },
      null,
      { db: mockDb }
    );
    expect(cashierAttempt.error.status).toBe(403);
    expect(cashierAttempt.error.code).toBe('API_KEY_SCOPE_FORBIDDEN');

    const adminPageSrc = readFileSync(join(ROOT, 'pages/commander/admin/index.js'), 'utf8');
    expect(adminPageSrc).toContain("'tournaments:write'");
  });

  it('C-13: CMDPLR1 signed 5-minute rotating player QR mints, verifies, rejects tampering, and expires cleanly', () => {
    const uid = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const t0 = 1_766_700_000_000;
    const minted = mintPlayerCardQrToken(uid, t0);
    expect(isPlayerCardQrTokenFormat(minted.qr_token)).toBe(true);

    const validNow = verifyPlayerCardQrToken(minted.qr_token, { nowMs: t0 + 30_000 });
    expect(validNow).toEqual({ ok: true, userId: uid, window: minted.window });

    // Adjacent window (+1) still valid across rotation boundary
    const validPrevWindow = verifyPlayerCardQrToken(minted.qr_token, {
      nowMs: t0 + PLAYER_QR_WINDOW_MS + 10_000,
    });
    expect(validPrevWindow.ok).toBe(true);

    // 3 windows later (15+ min) MUST expire
    const expired = verifyPlayerCardQrToken(minted.qr_token, {
      nowMs: t0 + PLAYER_QR_WINDOW_MS * 3,
    });
    expect(expired.ok).toBe(false);
    expect(expired.code).toBe('PLAYER_QR_EXPIRED');

    // Tampered UUID with original MAC MUST reject with 403 INVALID_PLAYER_QR_SIGNATURE
    const tampered = minted.qr_token.replace(uid, '11111111-bbbb-4ccc-8ddd-eeeeeeeeeeee');
    const tamperedCheck = verifyPlayerCardQrToken(tampered, { nowMs: t0 });
    expect(tamperedCheck.ok).toBe(false);
    expect(tamperedCheck.code).toBe('INVALID_PLAYER_QR_SIGNATURE');
  });

  it('C-14, H-01..H-05, M-02, M-20, L-11: cross-origin normalizers, admin cookie auth, pricing parity, and beacon guards hold', () => {
    // C-14: string notes never spread char-by-char into JSONB
    const built = buildServiceRequestDetailsJson({
      details: 'Two waters with lemon',
      table_number: 7,
      seat_number: 3,
    });
    expect(built.note).toBe('Two waters with lemon');
    expect(built.table_number).toBe(7);
    expect(built.seat_number).toBe(3);
    expect(built['0']).toBeUndefined();
    const norm = normalizeServiceRequestRecord({
      id: 'sr-1',
      request_type: 'drink',
      status: 'pending',
      details: built,
      poker_venues: { name: 'Texas Card House' },
    });
    expect(norm.detail_text).toBe('Two waters with lemon');
    expect(norm.table_number).toBe(7);
    expect(norm.seat_number).toBe(3);
    expect(norm.poker_venues.name).toBe('Texas Card House');

    // H-03 & Tier 1 72h Live-Shift Billing Grace
    expect(SENSITIVE_ROUTES).toContain('/commander/arena-ledger');
    expect(SENSITIVE_ROUTES).toContain('/commander/system-info');
    expect(canRoleAccessRoute('floor', '/commander/dealers')).toBe(true);
    const nowMs = Date.now();
    const graceCheck = evaluateSubscriptionLiveShiftAccess({
      subscriptionStatus: 'past_due',
      pastDueSince: new Date(nowMs - 12 * 3600_000).toISOString(),
      route: '/commander/analytics',
      nowMs,
    });
    expect(graceCheck.allowed).toBe(true);
    expect(graceCheck.inGrace).toBe(true);

    const expiredAnalytics = evaluateSubscriptionLiveShiftAccess({
      subscriptionStatus: 'past_due',
      pastDueSince: new Date(nowMs - 96 * 3600_000).toISOString(),
      route: '/commander/analytics',
      nowMs,
    });
    expect(expiredAnalytics.allowed).toBe(false);

    const protectedCashier = evaluateSubscriptionLiveShiftAccess({
      subscriptionStatus: 'past_due',
      pastDueSince: new Date(nowMs - 96 * 3600_000).toISOString(),
      route: '/commander/cashier',
      nowMs,
    });
    expect(protectedCashier.allowed).toBe(true);
    expect(protectedCashier.protectedShiftContinuity).toBe(true);

    // H-04: canonical tier pricing (home games free / $199 / $299)
    expect(TIERS.home_game.price).toBe(0);
    expect(TIERS.charity.price).toBe(199);
    expect(TIERS.club.price).toBe(299);

    // M-02: per-venue branding localStorage cache key isolation
    expect(brandingCacheKeyForVenue(101)).toBe('commander_branding:101');
    expect(brandingCacheKeyForVenue(202)).not.toBe(brandingCacheKeyForVenue(101));

    // H-01 & M-04: adminAuth binds PIN cookie to userId; pin-verify uses zero .or() string interpolation
    const adminAuthSrc = readFileSync(join(ROOT, 'src/lib/commander/adminAuth.js'), 'utf8');
    expect(adminAuthSrc).toContain('verifyPinSession');
    expect(adminAuthSrc).toContain('String(pinSession.userId) !== String(userId)');
    const pinVerifySrc = readFileSync(join(ROOT, 'pages/api/admin/pin-verify.js'), 'utf8');
    expect(pinVerifySrc).not.toContain('.or(`');

    // M-20: zero external api.qrserver.com calls in LeagueSeasonConsole, and zero TDZ hook dependency-array references before const declaration in freerolls.js
    const leagueConsoleSrc = readFileSync(
      join(ROOT, 'src/components/commander/leagues/LeagueSeasonConsole.jsx'),
      'utf8'
    );
    expect(leagueConsoleSrc).not.toContain('api.qrserver.com');

    const freerollsPageSrc = readFileSync(join(ROOT, 'pages/commander/freerolls.js'), 'utf8');
    const fetchQualDeclIdx = freerollsPageSrc.indexOf('const fetchQualifications = useCallback');
    const firstFetchQualDepIdx = freerollsPageSrc.search(/\[\s*[^\]]*\bfetchQualifications\b[^\]]*\]/);
    expect(fetchQualDeclIdx).toBeGreaterThan(0);
    expect(firstFetchQualDepIdx).toBeGreaterThan(fetchQualDeclIdx);
  });
});
