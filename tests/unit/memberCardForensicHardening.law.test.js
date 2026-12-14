/**
 * MEMBER CARD / BROTHER QL STICKER / QR ECOSYSTEM — FORENSIC HARDENING LAWS
 * (2026-12-13)
 *
 * Permanent regression locks for every root cause uncovered during the full
 * 3-repo forensic audit across Commander web, APIs, print pipeline, and QR
 * security doors. Every assertion corresponds to a real defect that was
 * root-caused and fixed permanently in source so none can silently regress.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

describe('1. Print Pipeline & Brother QL Hardening Laws', () => {
  it('prevents quadratic copies² sticker multiplication on Desktop Silent Print', async () => {
    const src = read('src/lib/commander/memberCardPrint.js');
    // buildMemberCardPrintHtml already repeats <div class="card"> `copies` times inside HTML;
    // autoPrintMemberCard MUST pass `copies: 1` to autoPrintReceipt so Electron webContents.print
    // never multiplies N HTML pages by N into N² physical stickers.
    const autoPrintSlice = src.slice(src.indexOf('export async function autoPrintMemberCard'), src.indexOf('export function buildTestStickerHtml'));
    expect(autoPrintSlice).not.toMatch(/autoPrintReceipt\([\s\S]*?\bcopies\s*,/);
    expect(autoPrintSlice).toMatch(/copies:\s*1/);

    const mod = await import('../../src/lib/commander/memberCardPrint');
    const html2 = mod.buildMemberCardPrintHtml(
      { first_name: 'Dan', last_name: 'Bekavac', member_number: 'STAFF-MM7LKZLF', qr_code: 'STAFF-MM7LKZLF', membership_tier: 'yearly' },
      { venueName: 'Club JAQK', format: '80mm', theme: 'dark', density: 'crisp', copies: 2 }
    );
    const cardDivCount = (html2.match(/<div class="card">/g) || []).length;
    expect(cardDivCount).toBe(2);
    expect(html2).toContain('html, body { width: 100%; height: auto;');
    expect(html2).toMatch(/\.club-word\s*\{[^}]*text-overflow:\s*ellipsis/);
    expect(html2).toMatch(/\.tier\s*\{[^}]*text-overflow:\s*ellipsis/);
  });

  it('probes the localhost print bridge in Brother QL and system-printer helpers and syncs cross-tab keys', () => {
    const src = read('src/lib/commander/escposPrinter.js');
    for (const fnName of ['checkBrotherQlRollStatus', 'printBrotherQlViaDesktop', 'listDesktopSystemPrinters']) {
      const idx = src.indexOf(`export async function ${fnName}`);
      expect(idx, fnName).toBeGreaterThan(-1);
      const body = src.slice(idx, idx + 320);
      expect(body, `${fnName} must call probeLocalPrintBridge()`).toContain('await probeLocalPrintBridge()');
    }
    expect(src).toContain('ev.key === LABEL_PRINTER_STORAGE_KEY');
    expect(src).toContain('ev.key === BROTHER_QL_LAN_STORAGE_KEY');
    expect(src).toContain('brotherQlRaster:');
    expect(src).toContain('brotherRollStatus:');
    expect(src).toContain('silentPrintPageSize:');
  });

  it('routes test stickers, batch cards, enrollment docs, and Print Station card jobs through Brother QL LAN', () => {
    const mcp = read('src/lib/commander/memberCardPrint.js');
    const testSlice = mcp.slice(mcp.indexOf('export async function autoPrintTestSticker'), mcp.indexOf('export function buildBatchMemberCardsHtml'));
    expect(testSlice).toContain('printBrotherQlViaDesktop');

    const batchSlice = mcp.slice(mcp.indexOf('export async function autoPrintBatchMemberCards'), mcp.indexOf('export async function autoPrintStaffBadge'));
    expect(batchSlice).toContain('printBrotherQlViaDesktop');

    const enrollSlice = mcp.slice(mcp.indexOf('export async function autoPrintEnrollmentDocs'));
    expect(enrollSlice).toContain('hasDedicatedStickerPrinter');
    expect(enrollSlice).toContain('Array.from({ length: copies }, () => qrCardThermal)');
    expect(enrollSlice).toContain('pageSizeMicrons: getCardPageSizeMicrons(format)');

    const ps = read('pages/commander/print-station.js');
    expect(ps).toContain('buildBatchMemberCardsHtml');
    expect(ps).toContain('printBrotherQlViaDesktop');
    expect(ps).toContain('pageSizeMicrons: getCardPageSizeMicrons(cardFormat)');
    expect(ps).toContain('(desktopSilentSupported || desktopLanSupported)');
  });

  it('preserves by_tier theme and all 4 venue sticker settings across APIs, modals, and staff badges', async () => {
    const mod = await import('../../src/lib/commander/memberCardPrint');
    for (const role of ['dualrate', 'dual_rate', 'brush', 'cashier', 'security', 'owner', 'manager', 'floor', 'dealer']) {
      expect(mod.resolveEffectiveCardTheme({ role }, 'by_tier'), `role=${role}`).toBe('dark');
    }
    expect(mod.resolveEffectiveCardTheme({ membership_tier: 'standard' }, 'by_tier')).toBe('light');

    for (const apiPath of ['pages/api/members/card.js', 'pages/api/members/enroll.js']) {
      const src = read(apiPath);
      expect(src, apiPath).toContain("'by_tier'");
      expect(src, apiPath).toContain('member_card_density');
      expect(src, apiPath).toContain('member_card_default_copies');
      expect(src, apiPath).toContain('member_card_auto_print_on_enroll');
    }

    const addModal = read('src/components/commander/members/AddMemberModal.jsx');
    expect(addModal).toContain('hydrateMemberCardPrefsFromSettings');
    expect(addModal).toContain("action: 'record_print'");

    const receiptTpl = read('src/lib/commander/receiptTemplates.js');
    expect(receiptTpl).not.toContain('!isReprint &&\n    !isReprint &&');
    expect(receiptTpl).toContain('if (preferLabelPrinter && effectiveHtml && typeof window !== \'undefined\')');
  });

  it('enqueues canonical member_card receipts from members.js batch print and refuses silent reprint of printed rosters', () => {
    const src = read('pages/commander/members.js');
    const qSlice = src.slice(src.indexOf('const handleQueueBatchCardPrintJob'), src.indexOf('// Scan-anywhere hardware wedge listener'));
    expect(qSlice).toContain("receipt_kind: 'member_card'");
    expect(qSlice).toContain('card_density:');
    expect(qSlice).not.toContain('buildMemberCardThermalPayload');

    const bSlice = src.slice(src.indexOf('const handleBatchPrintCards'), src.indexOf('const pendingCardScan'));
    expect(bSlice).toContain('All Visible Members Already Have Printed Cards');
    expect(src).toContain('onOfflineLookup=');
  });
});

describe('2. Unified Lost-Card Revocation, Audit Integrity & Scan Door Laws', () => {
  it('unifies rotate-qr.js and card-actions.js so both update previous_qr_codes, card_version, notes, and valid camelCase logAudit', () => {
    for (const apiPath of ['pages/api/members/[id]/card-actions.js', 'pages/api/members/[id]/rotate-qr.js']) {
      const src = read(apiPath);
      expect(src, `${apiPath} must validate UUID_RE`).toContain('UUID_RE.test');
      expect(src, `${apiPath} must refuse erased members`).toContain('ALREADY_ERASED');
      expect(src, `${apiPath} must check eligibility`).toContain('checkMemberScanEligibility');
      expect(src, `${apiPath} must write previous_qr_codes`).toContain('previous_qr_codes: nextPrev');
      expect(src, `${apiPath} must increment card_version`).toContain('card_version: nextVersion');
      expect(src, `${apiPath} must write [REVOKED_QR:] tag`).toContain('appendRevokedQrTag');
      expect(src, `${apiPath} must use optimistic lock`).toContain(".eq('qr_code', oldQr)");
      expect(src, `${apiPath} must use normalizeAuditCategory`).toContain("normalizeAuditCategory('member')");
      expect(src, `${apiPath} must pass camelCase venueId to logAudit`).toContain('venueId:');
      expect(src, `${apiPath} must NOT pass snake_case action_category to logAudit`).not.toContain("action_category: 'member'");
    }

    const profilePage = read('pages/commander/members/[id].js');
    expect(profilePage).toContain('onClick={handleReplaceLostCard}');
    expect(profilePage).toContain('membership_tier: m.membership_tier || formatTier(m.membership_tier)');

    const membersPage = read('pages/commander/members.js');
    expect(membersPage).toContain('const json = await readJson(res).catch(() => null);');
    expect(membersPage).toContain('if (res.status >= 502 && !json)');
    expect(membersPage).toContain("setToast({ type: 'error', text: extractErrText(json, 'Scan Failed') });");
  });

  it('handles mixed-case previous_qr_codes, CMDV2 UUID validation, and CMDV2 previous_qr_codes revocation', async () => {
    const lookupSrc = read('src/lib/commander/memberQrLookup.js');
    expect(lookupSrc).toContain('if (!UUID_RE.test(String(parsed.memberId || \'\')))');
    expect(lookupSrc).toContain('extractRevokedQrCodesFromMember(mobileMember)');

    const { lookupVenueMemberByScan } = await import('../../src/lib/commander/memberQrLookup');

    // 1. Non-UUID CMDV2 memberId (within active time window) must return clean 400 before touching Postgres (no 22P02 500)
    const sbSpy = { from: vi.fn() };
    const currentWin = Math.floor(Date.now() / 60000);
    const badMobile = await lookupVenueMemberByScan(sbSpy, {
      venueId: 1996,
      rawInput: `CMDV2.1996.not-a-uuid.${currentWin}.abcdef0123456789`,
    });
    expect(badMobile.ok).toBe(false);
    expect(badMobile.status).toBe(400);
    expect(badMobile.code).toBe('INVALID_MOBILE_PASS');
    expect(sbSpy.from).not.toHaveBeenCalled();

    // 2. Uppercase wedge scan of mixed-case retired token `CMD-1996-a1b2c3d4` must pass mixed-case variant to overlaps()
    let capturedVariants = null;
    const mockSb = {
      from: () => {
        const chain = {
          select: () => chain,
          eq: () => chain,
          ilike: () => chain,
          neq: () => chain,
          overlaps: (_col, vals) => {
            capturedVariants = vals;
            return {
              limit: async () => ({
                data: vals.includes('CMD-1996-a1b2c3d4')
                  ? [{ id: 'm-1', venue_id: 1996, card_version: 2, previous_qr_codes: ['CMD-1996-a1b2c3d4'] }]
                  : [],
              }),
            };
          },
          limit: async () => ({ data: [], error: null }),
        };
        return chain;
      },
    };
    const retiredRes = await lookupVenueMemberByScan(mockSb, {
      venueId: 1996,
      rawInput: 'CMD-1996-A1B2C3D4',
    });
    expect(capturedVariants).toContain('CMD-1996-a1b2c3d4');
    expect(retiredRes.ok).toBe(false);
    expect(retiredRes.status).toBe(409);
    expect(retiredRes.code).toBe('CARD_REPLACED');
  });

  it('forwards CARD_REPLACED across all scan doors, alerts, and HUD', () => {
    for (const file of [
      'src/lib/commander/blockedScanAlert.js',
      'pages/api/kiosk/account.js',
      'pages/api/tables/dealer-scan.js',
      'pages/api/time-clock.js',
      'pages/api/members/scan.js',
      'pages/api/dealer/player-scan-in.js',
      'pages/api/tournaments/[id]/register.js',
      'pages/api/members/search.js',
      'src/components/commander/shared/CommanderPowerHost.jsx',
    ]) {
      expect(read(file), `${file} must handle CARD_REPLACED`).toContain('CARD_REPLACED');
    }
    expect(read('pages/api/checkin/self.js')).toContain("overlaps('previous_qr_codes'");
    expect(read('pages/api/checkin/self.js')).toContain(".eq('venue_id', member.venue_id)");
    expect(read('pages/api/dealer/scan-in.js')).toContain('.eq(\'venue_id\', venueId)');
  });
});

describe('3. Digital Member Pass, Self-Exclusion & Offline Cache Security Laws', () => {
  const prevSecret = process.env.COMMANDER_STAFF_SESSION_SECRET;

  beforeEach(() => {
    process.env.COMMANDER_STAFF_SESSION_SECRET = 'test-forensic-hardening-secret-key-32bytes!!';
  });

  afterEach(() => {
    if (prevSecret === undefined) delete process.env.COMMANDER_STAFF_SESSION_SECRET;
    else process.env.COMMANDER_STAFF_SESSION_SECRET = prevSecret;
  });

  it('memberPassToken mints mp1. tokens (zero receipt-scanner prefix collision), verifies legacy v1., and catches missing secret without throwing', async () => {
    const { createMemberPassToken, verifyMemberPassToken } = await import('../../src/lib/commander/memberPassToken');
    const token = createMemberPassToken({ memberId: '11111111-1111-4111-8111-111111111111', venueId: 1996, cardVersion: 2 });
    expect(token).toMatch(/^mp1\./);
    expect(token.startsWith('v1.')).toBe(false);
    const verified = verifyMemberPassToken(token);
    expect(verified.valid).toBe(true);
    expect(verified.cardVersion).toBe(2);

    // Missing secret must NOT throw unhandled 500
    delete process.env.COMMANDER_STAFF_SESSION_SECRET;
    const prevJwt = process.env.JWT_SECRET;
    const prevSupa = process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.JWT_SECRET;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    try {
      const res = verifyMemberPassToken(token);
      expect(res.valid).toBe(false);
      expect(res.reason).toBe('signing_unavailable');
      expect(createMemberPassToken({ memberId: '11111111-1111-4111-8111-111111111111', venueId: 1996 })).toBeNull();
    } finally {
      if (prevJwt !== undefined) process.env.JWT_SECRET = prevJwt;
      if (prevSupa !== undefined) process.env.SUPABASE_SERVICE_ROLE_KEY = prevSupa;
    }
  });

  it('enforces self-exclusion, lawful erasure, role checks, and proxy-safe URLs on public pass, wallet pass, kiosk, search, and erasure APIs', () => {
    // The token/eligibility checks live in the shared lookup that both public
    // pass endpoints (web pass and native wallet pass) call.
    const pubPass = read('pages/api/public/member-pass.js') + read('src/lib/commander/publicMemberPassLookup.js');
    expect(read('pages/api/public/member-pass.js')).toContain('lookupPublicMemberPass');
    expect(read('pages/api/public/member-pass-wallet.js')).toContain('lookupPublicMemberPass');
    expect(pubPass).toContain('checkMemberScanEligibility');
    expect(pubPass).toContain("verified.reason === 'signing_unavailable'");
    expect(pubPass).toContain('mintMobilePassToken');

    const passPage = read('pages/commander/pass/[token].js');
    expect(passPage).toContain('/api/commander/public/member-pass?t=');
    expect(passPage).not.toContain('maximum-scale=1');
    expect(passPage).toContain('Retry Verification');

    const walletPass = read('pages/api/members/wallet-pass.js');
    expect(walletPass).toContain('denyUnlessRole(res, staff, CASHIER_VIEW_ROLES');
    expect(walletPass).toContain('checkMemberScanEligibility');
    expect(walletPass).toContain("String(error.code || '') === '22P02'");

    const kioskAcct = read('pages/api/kiosk/account.js');
    expect(kioskAcct).toContain('checkMemberScanEligibility');
    expect(kioskAcct).toContain('isLawfullyErasedMember');
    expect(kioskAcct).toContain('return res.status(elig.status)');

    const searchApi = read('pages/api/members/search.js');
    const cmdv2Slice = searchApi.slice(searchApi.indexOf('if (isMobilePassTokenFormat(searchQuery))'), searchApi.indexOf('const results = [];'));
    expect(cmdv2Slice).toContain('loadActiveExclusionsById');

    const erasure = read('pages/api/compliance/lawful-erasure.js');
    expect(erasure).toContain('previous_qr_codes: []');
    expect(erasure).toContain('card_version:');

    const settingsApi = read('pages/api/settings.js');
    expect(settingsApi).toContain("typeof updates.member_card_default_copies === 'boolean'");

    const membersApi = read('pages/api/members/index.js');
    expect(membersApi).toContain("String(error.code || '') === '42703' && String(needs_card) === 'true'");
  });

  it('hardens offline-cache API (paginated + venue-scoped exclusions) and offlineQrCache (CMDV2 cross-club, unpaid kiosk, clock skew, logout wipe)', async () => {
    const apiSrc = read('pages/api/members/offline-cache.js');
    expect(apiSrc).toContain('denyUnlessRole(res, staff, CASHIER_VIEW_ROLES');
    expect(apiSrc).toContain('readAllPages');
    expect(apiSrc).toContain('getExcludedPlayerIdsForVenue');
    expect(apiSrc).toContain('isPendingKioskMembership');
    expect(apiSrc).toContain('extractRevokedQrCodesFromMember');

    const logoutSrc = read('src/lib/commanderLogout.js');
    expect(logoutSrc).toContain('clearAllOfflineQrCaches()');

    const { saveOfflineQrSnapshot, lookupOfflineQr, clearAllOfflineQrCaches } = await import('../../src/lib/commander/offlineQrCache');
    const now = Date.now();
    saveOfflineQrSnapshot(1996, {
      generated_at: new Date(now).toISOString(),
      ttl_ms: 15 * 60 * 1000,
      entries: [
        {
          id: 'm-ok',
          venue_id: 1996,
          first_name: 'Dan',
          last_name: 'Bekavac',
          member_number: 'STAFF-1',
          qr_code: 'CMD-1996-AAAABBBB',
          membership_status: 'active',
          card_version: 1,
          previous_qr_codes: [],
        },
        {
          id: 'm-unpaid',
          venue_id: 1996,
          first_name: 'Kiosk',
          last_name: 'Guest',
          member_number: 'MBR-9',
          qr_code: 'CMD-1996-UNPAID01',
          membership_status: 'active',
          is_payment_required: true,
        },
      ],
    });

    // Cross-club CMDV2 pass rejected with 403 CARD_OTHER_VENUE even while offline
    const otherClubMobile = lookupOfflineQr(1996, 'CMDV2.2001.11111111-1111-4111-8111-111111111111.12345.sig', { nowMs: now });
    expect(otherClubMobile.ok).toBe(false);
    expect(otherClubMobile.status).toBe(403);
    expect(otherClubMobile.code).toBe('CARD_OTHER_VENUE');

    // Same-club CMDV2 pass returns explicit 503 network-required (not misleading 404)
    const sameClubMobile = lookupOfflineQr(1996, 'CMDV2.1996.11111111-1111-4111-8111-111111111111.12345.sig', { nowMs: now });
    expect(sameClubMobile.ok).toBe(false);
    expect(sameClubMobile.status).toBe(503);
    expect(sameClubMobile.code).toBe('OFFLINE_MOBILE_PASS_REQUIRES_NETWORK');

    // Unpaid kiosk signup blocked offline
    const unpaid = lookupOfflineQr(1996, 'CMD-1996-UNPAID01', { nowMs: now });
    expect(unpaid.ok).toBe(false);
    expect(unpaid.status).toBe(403);
    expect(unpaid.code).toBe('MEMBERSHIP_PAYMENT_REQUIRED');

    // Small negative NTP clock skew (-2s) does not false-expire cache
    const skewed = lookupOfflineQr(1996, 'CMD-1996-AAAABBBB', { nowMs: now - 2000 });
    expect(skewed.ok).toBe(true);

    // Logout wipe clears cache immediately
    clearAllOfflineQrCaches();
    const afterWipe = lookupOfflineQr(1996, 'CMD-1996-AAAABBBB', { nowMs: now });
    expect(afterWipe.ok).toBe(false);
    expect(afterWipe.code).toBe('OFFLINE_CACHE_UNAVAILABLE');
  });

  it('parses CMDV2 rotating mobile passes in useCardWedgeScanner up to 128 chars', async () => {
    const { parseCardWedgeInput } = await import('../../src/lib/commander/useCardWedgeScanner');
    const token = 'CMDV2.1996.11111111-1111-4111-8111-111111111111.999999.AbCdEfGhIjKlMnOpQrStUvWxYz012345';
    expect(token.length).toBeGreaterThan(80);
    const parsed = parseCardWedgeInput(token);
    expect(parsed.valid).toBe(true);
    expect(parsed.kind).toBe('member_code');
    expect(parsed.value).toBe(token);
  });
});
