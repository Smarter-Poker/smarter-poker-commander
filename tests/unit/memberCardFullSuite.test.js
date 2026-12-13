/**
 * Full 15-Item Member Card / Brother QL Sticker / QR Ecosystem Test Suite
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  normalizeCardThemePref,
  normalizeCardDensity,
  clampCardCopies,
  resolveEffectiveCardTheme,
  getCardPageSizeMicrons,
  getMemberCardPrintPrefs,
  setMemberCardPrintPrefs,
  buildMemberCardPrintHtml,
  buildTestStickerHtml,
  buildBatchMemberCardsHtml,
} from '../../src/lib/commander/memberCardPrint';
import {
  createMemberPassToken,
  verifyMemberPassToken,
  buildMemberPassUrl,
} from '../../src/lib/commander/memberPassToken';
import {
  saveOfflineQrSnapshot,
  lookupOfflineQr,
  clearOfflineQrCache,
  OFFLINE_QR_CACHE_TTL_MS,
} from '../../src/lib/commander/offlineQrCache';
import { lookupVenueMemberByScan } from '../../src/lib/commander/memberQrLookup';

const ROOT = join(__dirname, '..', '..');

describe('Member Card Theme, Density, Copies, Test Sticker & Batch Print', () => {
  it('resolves by_tier theme automatically: VIP/Yearly/Staff -> dark, Daily/Standard -> light', () => {
    expect(normalizeCardThemePref('by_tier')).toBe('by_tier');
    expect(normalizeCardThemePref('dark')).toBe('dark');
    expect(normalizeCardThemePref('unknown')).toBe('light');

    expect(resolveEffectiveCardTheme({ membership_tier: 'yearly' }, 'by_tier')).toBe('dark');
    expect(resolveEffectiveCardTheme({ membership_tier: 'VIP' }, 'by_tier')).toBe('dark');
    expect(resolveEffectiveCardTheme({ membership_tier: 'platinum' }, 'by_tier')).toBe('dark');
    expect(resolveEffectiveCardTheme({ role: 'dealer' }, 'by_tier')).toBe('dark');
    expect(resolveEffectiveCardTheme({ membership_tier: 'daily' }, 'by_tier')).toBe('light');
    expect(resolveEffectiveCardTheme({ membership_tier: 'monthly' }, 'by_tier')).toBe('light');
    expect(resolveEffectiveCardTheme({ membership_tier: 'standard' }, 'by_tier')).toBe('light');
    expect(resolveEffectiveCardTheme({ membership_tier: 'daily' }, 'dark')).toBe('dark');
    expect(resolveEffectiveCardTheme({ membership_tier: 'yearly' }, 'light')).toBe('light');
  });

  it('applies thermal stroke density compensation on dark stickers and renders multi-copy pages', () => {
    expect(normalizeCardDensity('bold')).toBe('bold');
    expect(normalizeCardDensity('normal')).toBe('normal');
    expect(normalizeCardDensity('anything')).toBe('crisp');
    expect(clampCardCopies(2)).toBe(2);
    expect(clampCardCopies(99)).toBe(5);
    expect(clampCardCopies(0)).toBe(1);

    const boldDarkHtml = buildMemberCardPrintHtml(
      { first_name: 'Dan', last_name: 'Bekavac', member_number: 'STAFF-MM7LKZLF', qr_code: 'CMD-1996-AABBCCDD', membership_tier: 'yearly' },
      { venueName: 'Club JAQK', theme: 'by_tier', density: 'bold', copies: 2 }
    );
    expect(boldDarkHtml).toContain('size: 62mm 48mm');
    expect(boldDarkHtml).toContain('background: #000');
    expect(boldDarkHtml).toContain('-webkit-text-stroke: 0.35px #fff');
    expect(boldDarkHtml).toContain('-webkit-text-stroke: 0.45px #fff');
    expect(boldDarkHtml.match(/<div class="card">/g)?.length).toBe(2);

    const normalDarkHtml = buildMemberCardPrintHtml(
      { first_name: 'Dan', last_name: 'Bekavac', member_number: 'STAFF-MM7LKZLF', qr_code: 'CMD-1996-AABBCCDD', membership_tier: 'yearly' },
      { venueName: 'Club JAQK', theme: 'dark', density: 'normal', copies: 1 }
    );
    expect(normalDarkHtml).not.toContain('-webkit-text-stroke:');
  });

  it('builds 1-click Test Sticker, Staff Badge, and Multi-Page Batch Card HTML with exact micron page sizes', () => {
    expect(getCardPageSizeMicrons('80mm')).toEqual({ width: 62000, height: 48000 });
    expect(getCardPageSizeMicrons('cr80')).toEqual({ width: 86000, height: 54000 });

    const testHtml = buildTestStickerHtml({ venueName: 'Club JAQK', theme: 'dark', density: 'crisp' });
    expect(testHtml).toContain('TEST STICKER');
    expect(testHtml).toContain('TEST-62X48MM');
    expect(testHtml).toContain('62mm 48mm');

    const staffHtml = buildMemberCardPrintHtml(
      { display_name: 'Alex Rivera', qr_code: 'STAFF-1996-99AA', member_number: 'STAFF-1996-99AA', role: 'dealer' },
      { venueName: 'Club JAQK', theme: 'dark', badgeLabel: 'DEALER' }
    );
    expect(staffHtml).toContain('DEALER');
    expect(staffHtml).toContain('ALEX RIVERA'.toLowerCase().length > 0 ? 'Alex Rivera' : '');

    const batchHtml = buildBatchMemberCardsHtml(
      [
        { id: '1', first_name: 'Alice', last_name: 'Smith', qr_code: 'CMD-1996-1111AAAA', member_number: 'M-101', membership_tier: 'yearly' },
        { id: '2', first_name: 'Bob', last_name: 'Jones', qr_code: 'CMD-1996-2222BBBB', member_number: 'M-102', membership_tier: 'daily' },
      ],
      { venueName: 'Club JAQK', theme: 'by_tier' }
    );
    expect(batchHtml).toContain('batch-card-0');
    expect(batchHtml).toContain('batch-card-1');
    expect(batchHtml).toContain('Alice Smith');
    expect(batchHtml).toContain('Bob Jones');
    expect(batchHtml).toContain('background: #000');
    expect(batchHtml).toContain('background: #fff');
  });

  it('persists extended card print preferences (theme, density, copies, autoPrintOnEnroll)', () => {
    const store = new Map();
    const origWindow = globalThis.window;
    globalThis.window = {
      localStorage: {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => store.set(k, String(v)),
        removeItem: (k) => store.delete(k),
      },
    };
    try {
      const saved = setMemberCardPrintPrefs({ theme: 'by_tier', density: 'bold', copies: 2, autoPrintOnEnroll: false });
      expect(saved).toMatchObject({ theme: 'by_tier', density: 'bold', copies: 2, autoPrintOnEnroll: false });
      expect(getMemberCardPrintPrefs()).toMatchObject({ theme: 'by_tier', density: 'bold', copies: 2, autoPrintOnEnroll: false });
    } finally {
      globalThis.window = origWindow;
    }
  });
});

describe('Digital Member Pass Signed Tokens (HMAC-SHA256)', () => {
  const prevSecret = process.env.COMMANDER_STAFF_SESSION_SECRET;
  beforeEach(() => {
    process.env.COMMANDER_STAFF_SESSION_SECRET = 'test-suite-session-secret-0123456789abcdef';
  });

  it('mints and verifies card_version-bound pass tokens and rejects tampering', () => {
    const token = createMemberPassToken({ memberId: 'mem-123', venueId: 1996, cardVersion: 3 });
    expect(token).toBeTruthy();
    expect(buildMemberPassUrl(token, 'https://commander.smarter.poker')).toBe(
      `https://commander.smarter.poker/commander/pass/${encodeURIComponent(token)}`
    );

    const ok = verifyMemberPassToken(token);
    expect(ok).toEqual({ valid: true, memberId: 'mem-123', venueId: 1996, cardVersion: 3 });

    const tampered = `${token.slice(0, -2)}XX`;
    expect(verifyMemberPassToken(tampered).valid).toBe(false);
    expect(verifyMemberPassToken('v1.bad').valid).toBe(false);

    if (prevSecret === undefined) delete process.env.COMMANDER_STAFF_SESSION_SECRET;
    else process.env.COMMANDER_STAFF_SESSION_SECRET = prevSecret;
  });
});

describe('Lost-Card Rotation (409 CARD_REPLACED) & Offline QR Fail-Closed Cache', () => {
  it('returns 409 CARD_REPLACED when scanning a retired QR code in previous_qr_codes', async () => {
    const mockSupabase = {
      from: () => ({
        select: () => ({
          eq: () => ({
            ilike: () => ({ limit: async () => ({ data: [], error: null }) }),
            overlaps: (_col, vals) => ({
              limit: async () => ({
                data: vals.includes('CMD-1996-OLD12345')
                  ? [{ id: 'm1', venue_id: 1996, card_version: 2, previous_qr_codes: ['CMD-1996-OLD12345'] }]
                  : [],
                error: null,
              }),
            }),
          }),
          ilike: () => ({ neq: () => ({ limit: async () => ({ data: [], error: null }) }) }),
        }),
      }),
    };

    const res = await lookupVenueMemberByScan(mockSupabase, {
      venueId: 1996,
      rawInput: 'CMD-1996-OLD12345',
    });
    expect(res.ok).toBe(false);
    expect(res.status).toBe(409);
    expect(res.code).toBe('CARD_REPLACED');
    expect(res.card_version).toBe(2);
  });

  it('enforces venue scope, rotated cards, bans, self-exclusions, and 15m TTL offline', () => {
    clearOfflineQrCache(1996);
    const now = Date.now();
    saveOfflineQrSnapshot(1996, {
      generated_at: new Date(now).toISOString(),
      entries: [
        {
          id: 'm-ok',
          venue_id: 1996,
          first_name: 'Dan',
          last_name: 'Bekavac',
          member_number: 'M-1',
          qr_code: 'CMD-1996-ACTIVE01',
          card_version: 2,
          previous_qr_codes: ['CMD-1996-RETIRED1'],
          membership_status: 'active',
          is_banned: false,
          is_suspended: false,
          is_self_excluded: false,
        },
        {
          id: 'm-ban',
          venue_id: 1996,
          first_name: 'Bad',
          last_name: 'Actor',
          member_number: 'M-2',
          qr_code: 'CMD-1996-BANNED01',
          card_version: 1,
          previous_qr_codes: [],
          membership_status: 'banned',
          is_banned: true,
          is_suspended: false,
          is_self_excluded: false,
        },
        {
          id: 'm-ex',
          venue_id: 1996,
          first_name: 'Self',
          last_name: 'Excluded',
          member_number: 'M-3',
          qr_code: 'CMD-1996-EXCLUD01',
          card_version: 1,
          previous_qr_codes: [],
          membership_status: 'active',
          is_banned: false,
          is_suspended: false,
          is_self_excluded: true,
        },
      ],
    });

    expect(lookupOfflineQr(1996, 'CMD-1996-ACTIVE01', { nowMs: now + 1000 })).toMatchObject({ ok: true, offline: true });
    expect(lookupOfflineQr(1996, 'CMD-9999-OTHERCLB', { nowMs: now + 1000 })).toMatchObject({ ok: false, status: 403, code: 'CARD_OTHER_VENUE' });
    expect(lookupOfflineQr(1996, 'CMD-1996-RETIRED1', { nowMs: now + 1000 })).toMatchObject({ ok: false, status: 409, code: 'CARD_REPLACED' });
    expect(lookupOfflineQr(1996, 'CMD-1996-BANNED01', { nowMs: now + 1000 })).toMatchObject({ ok: false, status: 403, code: 'MEMBER_BANNED' });
    expect(lookupOfflineQr(1996, 'CMD-1996-EXCLUD01', { nowMs: now + 1000 })).toMatchObject({ ok: false, status: 403, code: 'SELF_EXCLUDED' });
    expect(lookupOfflineQr(1996, 'CMD-1996-ACTIVE01', { nowMs: now + OFFLINE_QR_CACHE_TTL_MS + 60_000 })).toMatchObject({
      ok: false,
      status: 503,
      code: 'OFFLINE_CACHE_EXPIRED',
    });
    clearOfflineQrCache(1996);
  });
});

describe('Source Integration Guarantees (Staff Badges, Print Station, Public Pass)', () => {
  it('unifies pages/commander/staff.js onto autoPrintStaffBadge (no legacy 80mm auto badge template)', () => {
    const staffSrc = readFileSync(join(ROOT, 'pages/commander/staff.js'), 'utf8');
    expect(staffSrc).toContain('autoPrintStaffBadge');
    expect(staffSrc).not.toContain('size: 80mm auto');
  });

  it('registers /commander/pass/[token] as a public screen in pages/_app.js', () => {
    const appSrc = readFileSync(join(ROOT, 'pages/_app.js'), 'utf8');
    expect(appSrc).toContain("'/commander/pass/[token]'");
  });
});
