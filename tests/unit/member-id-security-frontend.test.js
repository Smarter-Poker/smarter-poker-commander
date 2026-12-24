/**
 * Member ID Security & Onboarding Suite — Frontend Anti-Regression Tests
 *
 * Verifies all frontend UI contracts, role boundaries, privacy/RAM-only rules,
 * lazy-loading discipline, route registry wiring, and Spanish i18n coverage across:
 *   1. src/components/commander/members/AddMemberModal.jsx
 *   2. pages/commander/members.js
 *   3. pages/commander/members/[id].js
 *   4. pages/commander/prefill.js + pages/_app.js + staffRouteRegistry.js
 *   5. src/components/commander/settings/IdSecuritySettingsPanel.jsx + pages/commander/settings.js
 *   6. src/lib/commander/i18n/staff-es.json (0 missing across all touched files)
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { SPANISH_COVERED_FILES, missingSpanish } from '../../scripts/staff-spanish-coverage.mjs';
import { qrImageUrl } from '../../vendor/commander-shared/src/lib/commander/qrSymbol.js';
import { flowSurface } from '../../src/lib/commander/cashierFlow';
import { parseCashierDeepLink } from '../../src/lib/commander/cashierFlowDeferred';
import { readCashierWindow } from './helpers/cashierSource.js';

const ROOT = path.resolve(__dirname, '../..');
const readRepo = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('1. AddMemberModal.jsx — Steps 1-4 ID Security, Cross-Check, Waiver & Handoffs', () => {
  const src = readRepo('src/components/commander/members/AddMemberModal.jsx');

  it('enforces hard Front+Back ID gate, Passport front-only MRZ allowance, and Supervisor PIN exception', () => {
    expect(src).toContain('/api/commander/members/pre-check');
    expect(src).toContain('normalizeIdSecurityConfig');
    expect(src).toContain("const isPassport = form.id_type === 'passport'");
    expect(src).toContain('isPassport\n    ? idImagesAttached.front\n    : (idImagesAttached.front && idImagesAttached.back)');
    expect(src).toContain('idType={form.id_type}');
    expect(src).toContain('Passport MRZ: Captured');
    expect(src).toContain('Front ID: Captured');
    expect(src).toContain('Back ID: Captured');
    expect(src).toContain('Supervisor Exception (Damaged / Unreadable ID)');
    expect(src).toContain('id_exception_reason');
    expect(src).toContain('id_exception_pin');
  });

  it('implements M280v2 audio chimes, duplicate same-side alerts, and Front-vs-Back tamper cross-check', () => {
    expect(src).toContain('playToneSequence');
    expect(src).toContain('playFrontCaptureChime');
    expect(src).toContain('playBackCaptureChime');
    // The one flatbed reader decides the side (2026-12-22).
    expect(readRepo('src/lib/commander/flatbedIdScan.js')).toContain('decoded?.detectedSide');
    expect(src).toContain('readFlatbedId(flatbed');
    expect(src).toContain('That Looked Like The Front Again - Flip Card Over To Barcode Side');
    expect(src).toContain('That Looked Like The Back Again - Flip Card Over To Front Photo Side');
    expect(src).toContain('compareFrontAndBackId');
    expect(src).toContain('frontOcrFieldsRef');
    expect(src).toContain('backBarcodeFieldsRef');
    expect(src).toContain('ID Mismatch Detected - Inspect Card Physically');
  });

  it('shows auto-cropped portrait preview with quality warning and 1-tap Retake Live Photo', () => {
    expect(readRepo('src/lib/commander/flatbedIdScan.js')).toContain('assessPortraitImageQuality');
    expect(src).toContain('data-testid="step1-portrait-preview"');
    expect(src).toContain('data-testid="portrait-quality-warning"');
    expect(src).toContain('Retake Live Photo');
  });

  it('runs debounced 350ms Step 1 pre-check with monotonic guard, RG exclusion block, and returning member fast-path', () => {
    expect(src).toContain('useDebounce(preCheckTriggerKey, 350)');
    expect(src).toContain('preCheckSeqRef');
    expect(src).toContain('Player Is Banned Or Self-Excluded - Cannot Enroll');
    expect(src).toContain('Renew Membership');
    expect(src).toContain('View Member Profile');
    // Roadmap item 3 (2026-12-13): renewal is inline (QuickRenewPanel), not a Cashier handoff.
    expect(src).toContain('setQuickRenewMember(existing)');
    // 2026-12-17: cashier links carry the member id only, never a name.
    expect(src).toContain('/commander/cashier?action=membership&member_id=');
    expect(src).toContain('onOpenExistingMember');
  });

  it('enforces hard under-minimum-age block and expired-ID Supervisor PIN override', () => {
    expect(src).toContain('computeAgeYears');
    expect(src).toContain('isIsoDateInPast');
    expect(src).toContain('data-testid="under-minimum-age-banner"');
    expect(src).toContain('!isUnderMinimumAge');
    expect(src).toContain('ID Is Expired - Owner Or Supervisor PIN Required To Override');
    expect(src).toContain('expired_id_override_pin');
    expect(src).toContain('expiredOverrideValid');
  });

  it('provides Step 2 email typo catcher and Lobby Pre-Fill code lookup', () => {
    expect(src).toContain('suggestEmailCorrection');
    expect(src).toContain('Did You Mean {emailSuggestion.suggestedEmail}?');
    expect(src).toContain('Player Pre-Fill Code');
    expect(src).toContain('Enter 6-Char Code Or Scan Player Pre-Fill QR');
    expect(src).toContain('/api/commander/members/prefill');
  });

  it('captures RAM-only Step 3 club waiver signature and wipes it on close/unmount/upload', () => {
    expect(src).toContain('encodeWaiverSignatureCanvas');
    expect(src).toContain('pendingWaiverSigRef');
    expect(src).toContain('Member Agrees To Club Rules &amp; Membership Terms');
    expect(src).toContain('Sign Here With Finger Or Stylus');
    expect(src).toContain('Clear Signature');
    expect(src).toContain('waiver_accepted');
    expect(src).toContain('waiver_version');
    expect(src).toContain('waiver_signer_name');
    expect(src).toContain('waiver: pendingWaiver');
    expect(src).toContain('pendingWaiverSigRef.current = null');
  });

  it('performs 2-step RAM-only auto-retry on 5xx/network only, renders Digital Pass QR, and shows 3 desk handoff buttons', () => {
    expect(src).toContain('ID_UPLOAD_RETRY_DELAYS_MS = Object.freeze([1500, 4000])');
    expect(src).toContain('if (imgRes.status >= 400 && imgRes.status < 500)');
    expect(src).toContain('qrImageUrl');
    expect(src).toContain('Player: Scan To Save Digital Member Card On Phone');
    expect(src).toContain('Add To Cash Waitlist');
    expect(src).toContain('Buy Table Time');
    expect(src).toContain('Register For Tournament');
    expect(src).toContain('/commander/waitlist/desk?addMember=');
    expect(src).toContain('/commander/cashier?action=addtime&member_id=');
    expect(src).toContain('/commander/cashier?action=register_tournament&member_id=');
  });
});

describe('2. pages/commander/members.js — Hardware Bar, Compliance Filters, Role Gating & Pre-Fill QR', () => {
  const src = readRepo('pages/commander/members.js');

  it('renders unified Desk Hardware Ready bar with Test All Desk Hardware probes', () => {
    expect(src).toContain('data-testid="desk-hardware-ready-bar"');
    expect(src).toContain('data-testid="hw-pill-id-scanner"');
    expect(src).toContain('data-testid="hw-pill-receipt-printer"');
    expect(src).toContain('data-testid="hw-pill-sticker-printer"');
    expect(src).toContain('data-testid="hw-pill-cr80-printer"');
    expect(src).toContain('Test All Desk Hardware');
    expect(src).toContain('pingESeek');
    expect(src).toContain('probeLocalPrintBridge');
    expect(src).toContain('checkBrotherQlRollStatus');
  });

  it('wires Missing ID (ID_DOCUMENT_VIEW_ROLES only) and Pending Invite chips to server filters', () => {
    expect(src).toContain('ID_DOCUMENT_VIEW_ROLES');
    expect(src).toContain('canViewIdDocuments = hasRole(staff, ID_DOCUMENT_VIEW_ROLES)');
    expect(src).toContain("params.set('filter', 'missing_id')");
    expect(src).toContain("params.set('filter', 'unlinked')");
    expect(src).toContain('data-testid="filter-chip-missing-id"');
    expect(src).toContain('data-testid="filter-chip-pending-invite"');
  });

  it('locks Export CSV to MANAGER_ROLES with compliance audit and passes role-gated props to MemberDetailPanel & AddMemberModal', () => {
    expect(src).toContain('canManageMembers = hasRole(staff, MANAGER_ROLES)');
    expect(src).toContain('/api/commander/members/export-audit');
    expect(src).toContain('canViewIdImages={canViewIdDocuments}');
    expect(src).toContain('canCaptureIdImages={canCreateMember}');
    expect(src).toContain('viewerName={staff?.display_name || staff?.name || \'\'}');
    expect(src).toContain('onOpenExistingMember=');
  });

  it('provides Counter Pre-Fill QR modal using registered SatinDialog', () => {
    expect(src).toContain('Counter Pre-Fill QR');
    expect(src).toContain('id="members-prefill-qr"');
    expect(src).toContain('/commander/prefill?venue=');
    expect(src).toContain('Print Counter Sign');
  });
});

describe('3. pages/commander/members/[id].js — PIN-Gated Watermarked ID Viewer & Compliance Banner', () => {
  const src = readRepo('pages/commander/members/[id].js');

  it('gates ID viewing strictly to ID_DOCUMENT_VIEW_ROLES and masks IDs for non-supervisors', () => {
    expect(src).toContain('const canViewClubIdImages = hasRole(staffSession, ID_DOCUMENT_VIEW_ROLES)');
    expect(src).toContain('Stored Privately (Owner &amp; Supervisor Access Only)');
    expect(src).toContain('m?.id_number_masked');
  });

  it('requires PIN authorize_view, sends X-Id-View-Token, draws diagonal watermark, and auto-blanks on 60s/visibilitychange/blur', () => {
    expect(src).toContain("action: 'authorize_view'");
    expect(src).toContain("'X-Id-View-Token': viewToken");
    expect(src).toContain('drawIdImageWatermark');
    expect(src).toContain('const ID_VIEW_AUTO_HIDE_SECONDS = 60');
    expect(src).toContain("addEventListener('visibilitychange', handleVisibilityChange)");
    expect(src).toContain("addEventListener('blur', handleWindowBlur)");
    expect(src).toContain('Auto-Hiding In {idViewSecondsLeft}s');
  });

  it('confirms before replacing existing ID images, shows expired/missing ID banner, and displays waiver signed badge', () => {
    expect(src).toContain('Replace Existing Stored ID Images?');
    expect(src).toContain('data-testid="member-id-compliance-banner"');
    expect(src).toContain('isIsoDateInPast');
    expect(src).toContain('data-testid="waiver-signed-badge"');
    expect(src).toContain('Club Rules &amp; Waiver Signed');
    expect(src).toContain('idType={m?.id_type || \'drivers_license\'}');
  });
});

describe('4. Mobile Lobby Pre-Fill Page & Public Route Exclusions', () => {
  const prefillSrc = readRepo('pages/commander/prefill.js');
  const registrySrc = readRepo('src/components/commander/shared/staffRouteRegistry.js');

  it('pages/commander/prefill.js is public, noindex via SEOHead (WCAG pinch-zoom), uses Satin Dark palette, typo catcher, and QR code', () => {
    expect(prefillSrc).not.toContain('CommanderLayout');
    expect(prefillSrc).toContain('<SEOHead');
    expect(prefillSrc).toContain('noindex={true}');
    expect(prefillSrc).not.toContain('maximum-scale=1');
    expect(prefillSrc).toContain('/api/commander/public/member-prefill');
    expect(prefillSrc).toContain('suggestEmailCorrection');
    expect(prefillSrc).toContain('qrImageUrl');
    expect(prefillSrc).toContain('Show This Code Or QR To The Front Desk (Valid 15 Minutes)');
  });

  it('excludes /commander/prefill from staff language bridge and registers route + members-prefill-qr dialog', () => {
    const appSrc = readRepo('pages/_app.js');
    expect(appSrc.slice(appSrc.indexOf('VENUE_PUSH_EXCLUDED_ROUTES'), appSrc.indexOf('function shouldMountVenuePush'))).toContain("'/commander/prefill'");
    expect(appSrc.slice(appSrc.indexOf('STAFF_LANGUAGE_EXCLUDED_ROUTES'), appSrc.indexOf('export function shouldMountStaffLanguage'))).toContain("'/commander/prefill'");
    expect(appSrc.slice(appSrc.indexOf('PUBLIC_SCREEN_ROUTES'), appSrc.indexOf('export function isPublicScreenRoute'))).toContain("'/commander/prefill'");
    expect(registrySrc).toContain("'/commander/prefill':");
    expect(registrySrc).toContain("'members-prefill-qr': 'pages/commander/members.js'");
  });
});

describe('5. Lazy-Loaded IdSecuritySettingsPanel.jsx & Settings Integration', () => {
  const settingsSrc = readRepo('pages/commander/settings.js');
  const panelSrc = readRepo('src/components/commander/settings/IdSecuritySettingsPanel.jsx');

  it('lazy-loads IdSecuritySettingsPanel via next/dynamic (ssr: false) in pages/commander/settings.js', () => {
    expect(settingsSrc).toMatch(/const IdSecuritySettingsPanel = dynamic\(\s*\(\) => import\('\.\.\/\.\.\/src\/components\/commander\/settings\/IdSecuritySettingsPanel'\),\s*\{\s*ssr:\s*false\s*\}\s*\)/s);
    expect(settingsSrc).not.toMatch(/^import\s+IdSecuritySettingsPanel\b/m);
    expect(settingsSrc).toContain("<RetainedSettingsPanel active={currentTab.id === 'security'}>");
    expect(readRepo('src/components/commander/settings/SettingsSecondarySections.jsx')).toMatch(/\{canManageSettings && \(\s*<IdSecuritySettingsPanel/);
  });

  it('saves desk_customization.id_security, executes PIN-verified retention purge, and renders ID Access Audit Trail', () => {
    expect(panelSrc).toContain('desk_customization');
    expect(panelSrc).toContain('id_security: normalizedPayload');
    expect(panelSrc).toContain('/api/commander/compliance/id-retention-purge');
    expect(panelSrc).toContain('Owner Bulk ID Retention Purge');
    expect(panelSrc).toContain('ID Access Audit Trail');
    expect(panelSrc).toContain('Keep While Active');
    expect(panelSrc).toContain('Require Front &amp; Back ID Scan');
    expect(panelSrc).toContain('Require Digital Waiver Signature On Enrollment');
  });
});

describe('6. Spanish Dictionary Coverage Across All Touched Staff Files', () => {
  it('includes vendor IdCaptureModal.jsx in SPANISH_COVERED_FILES and has 0 missing Spanish entries across all touched files', () => {
    expect(SPANISH_COVERED_FILES).toContain('vendor/commander-shared/src/components/commander/members/IdCaptureModal.jsx');
    const dict = JSON.parse(readRepo('src/lib/commander/i18n/staff-es.json'));
    const touchedFiles = [
      'vendor/commander-shared/src/components/commander/members/IdCaptureModal.jsx',
      'src/components/commander/members/AddMemberModal.jsx',
      'pages/commander/members.js',
      'pages/commander/members/[id].js',
      'pages/commander/prefill.js',
      'src/components/commander/settings/IdSecuritySettingsPanel.jsx',
      'pages/commander/settings.js',
    ];
    const missing = missingSpanish(dict, touchedFiles);
    expect(missing.map((m) => `${m.file}:${m.line} ${m.text}`)).toEqual([]);
  });
});

describe('7. Security Review Frontend Hardening Contracts (H7, M2, M3, M5, M6, M8, L4, L5)', () => {
  const modalSrc = readRepo('src/components/commander/members/AddMemberModal.jsx');
  const membersSrc = readRepo('pages/commander/members.js');
  const detailSrc = readRepo('pages/commander/members/[id].js');
  const panelSrc = readRepo('vendor/commander-shared/src/components/commander/members/MemberDetailPanel.jsx');

  it('H7 + L4 + M3 + M6: AddMemberModal supports id_card, uses venue minAgeYearsRef, wipes waiver/PINs on close, re-encodes dirty canvas, and gates/renders preCheckState.error', () => {
    expect(modalSrc).toContain("{ value: 'id_card', label: 'Passport Card / Travel ID' }");
    expect(modalSrc).toContain('age < minAgeYearsRef.current');
    expect(modalSrc).not.toContain('age < 21');
    expect(modalSrc).toContain('clearWaiverSignature();');
    expect(modalSrc).toContain('waiverCanvasDirtyRef.current = true;');
    expect(modalSrc).toContain('!preCheckState.error');
    expect(modalSrc).toContain('data-testid="precheck-error-banner"');
    expect(modalSrc).toContain('data-testid="retry-precheck-button"');
    expect(modalSrc).toContain('mergedMeta.has_id_front = Boolean(metaSource.has_front);');
  });

  it('M2 + M3 + M5: members/[id].js and MemberDetailPanel guard cross-member auth, wipe token on tab change, use deadline countdown outside setState, and sync cashier has_id_front/back', () => {
    expect(detailSrc).toContain('activeMemberIdRef.current !== targetMemberId');
    expect(detailSrc).toContain("(!canViewClubIdImages || tab !== 'overview')");
    expect(detailSrc).toContain('const deadlineMs = Date.now() + initialSeconds * 1000;');
    expect(detailSrc).toContain('m?.id_front_storage_path || m?.has_id_front');
    expect(detailSrc).toContain('const imageMetaPatch = idImageMemberPatch(metaSource);');
    expect(readRepo('src/lib/commander/memberIdSave.js')).toContain('patch.has_id_front = Boolean(src.has_front);');
    expect(panelSrc).toContain('!sanitizeOptionalText(current.id_number_masked)');
    expect(panelSrc).toContain('const deadlineMs = Date.now() + initialSeconds * 1000;');
    expect(panelSrc).toContain('merged.has_id_front = Boolean(metaSource.has_front);');
  });

  it('M8 + L5 + C2: members.js awaits export-audit before downloading CSV and Print Counter Sign accepts real qrImageUrl SVG output + base64 while rejecting unsafe URLs', () => {
    expect(membersSrc).toContain("const auditRes = await commanderFetch('/api/commander/members/export-audit'");
    expect(membersSrc).toContain('Could Not Record Compliance Export Audit. Export Cancelled.');
    expect(membersSrc).toContain(".replace(/'/g, '&#39;')");

    const regexMatch = membersSrc.match(/const validQrDataUrl = (\/.*\/[gimsuy]*);/);
    expect(regexMatch).not.toBeNull();
    const validQrDataUrl = eval(regexMatch[1]);
    const realSvgQr = qrImageUrl('https://commander.smarter.poker/commander/prefill?venue=42', { quietZone: 2 });
    expect(realSvgQr.startsWith('data:image/svg+xml;charset=utf-8,%3Csvg')).toBe(true);
    expect(validQrDataUrl.test(realSvgQr)).toBe(true);
    expect(validQrDataUrl.test('data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==')).toBe(true);
    expect(validQrDataUrl.test('javascript:alert(1)')).toBe(false);
    expect(validQrDataUrl.test('https://evil.example/qr.svg')).toBe(false);
    expect(membersSrc).toContain("setToast({ type: 'error', text: 'Could Not Prepare Counter Pre-Fill Sign For Printing' })");
  });
});

describe('8. Forensic Hardening Contracts (C1-C3, H1-H6, M1-M4, L1)', () => {
  const modalSrc = readRepo('src/components/commander/members/AddMemberModal.jsx');
  const membersSrc = readRepo('pages/commander/members.js');
  const detailSrc = readRepo('pages/commander/members/[id].js');
  const cashierSrc = readCashierWindow('page');
  const deskSrc = readRepo('pages/commander/waitlist/desk.js');
  const addPlayerSrc = readRepo('src/components/commander/waitlist/AddPlayerModal.jsx');
  const prefillSrc = readRepo('pages/commander/prefill.js');
  const idSecPanelSrc = readRepo('src/components/commander/settings/IdSecuritySettingsPanel.jsx');
  const settingsSrc = readRepo('pages/commander/settings.js');

  it('C1: wires all 3 Step-4 handoff routes end-to-end across AddMemberModal, cashier.js, waitlist/desk.js, and AddPlayerModal', () => {
    // 2026-12-17: id only. The name stayed in browser history and server logs.
    expect(modalSrc).toContain('`/commander/cashier?action=addtime&member_id=${memberId}`');
    expect(modalSrc).toContain('`/commander/cashier?action=register_tournament&member_id=${memberId}`');
    expect(modalSrc).toContain('`/commander/waitlist/desk?addMember=${memberId}`');
    expect(modalSrc).not.toContain('&name=${fullName}');
    const handoffBlock = modalSrc.slice(
      modalSrc.indexOf('const handleHandoffNavigation ='),
      modalSrc.indexOf('const handleClose =')
    );
    expect(handoffBlock).not.toContain('onSubmit?.(');

    // 2026-12-17: the receiver parses the link in src/lib/commander/cashierFlow.js
    // (parseCashierDeepLink) instead of open-coding it; the mapping is asserted
    // against the module itself so it cannot drift from what the page runs.
    expect(cashierSrc).toContain('const intent = parseCashierDeepLink(router.query);');
    expect(cashierSrc).toContain('const resolvedMemberId = intent.memberId;');
    expect(cashierSrc).toContain("if (intent.flow === 'addtime') setSelectedTime(null);");
    expect(cashierSrc).toContain('if (intent.flow) openCashierFlow(intent.flow);');
    expect(parseCashierDeepLink({ action: 'addtime', member_id: 'm-1' })).toMatchObject({ memberId: 'm-1', flow: 'addtime' });
    expect(parseCashierDeepLink({ action: 'buy_time', memberId: ['m-2'] })).toMatchObject({ memberId: 'm-2', flow: 'addtime' });
    expect(parseCashierDeepLink({ action: 'register_tournament', member_id: 'm-1' })).toMatchObject({ flow: 'register_tournament' });
    expect(flowSurface('register_tournament')).toEqual({ surface: 'seat_or_tournament', value: 'register_tournament' });

    expect(deskSrc).toContain('const rawMemberId = router.query?.addMember ?? router.query?.member_id;');
    expect(deskSrc).toContain('const rawName = router.query?.name ?? router.query?.member;');
    expect(deskSrc).toContain("router.replace('/commander/waitlist/desk', undefined, { shallow: true })");
    expect(deskSrc).toContain('initialName={addPlayerPrefill.name}');
    expect(deskSrc).toContain('initialPhone={addPlayerPrefill.phone}');

    expect(addPlayerSrc).toContain("initialName = ''");
    expect(addPlayerSrc).toContain("initialPhone = ''");
    expect(addPlayerSrc).toContain('nameEditedRef');
    expect(addPlayerSrc).toContain('phoneEditedRef');
  });

  it('C3: supports two-sided TD1 Passport Card (id_card) back-side MRZ without treating id_card as single-sided passport', () => {
    expect(modalSrc).toContain("const isPassport = form.id_type === 'passport';");
    // Side detection has one owner; its behaviour is pinned in flatbed-id-scan.law.test.js.
    for (const src of [modalSrc, membersSrc]) {
      expect(src).toContain('readFlatbedId(flatbed');
      expect(src).not.toContain('decodeM280FlatbedFrame');
    }
    expect(readRepo('src/lib/commander/flatbedIdScan.js')).toContain("decoded?.fields?.id_type === 'id_card'");
  });

  it('H1: members/[id].js persists renewed id_expiry & missing metadata via PUT, uses modal requestConfirm, and evaluates require_front_and_back for both supervisors and cashiers', () => {
    expect(detailSrc).toMatch(/requestConfirm\(\s*'Replace Existing Stored ID Images\?',/);
    expect(detailSrc).not.toContain('showRescanConfirm');
    expect(detailSrc).toContain('!currentExpiry || isIsoDateInPast(currentExpiry) || nextExpiry > currentExpiry');
    expect(detailSrc).toContain('const hasMaskedField = member.id_number_masked !== undefined;');
    expect(detailSrc).toContain('!cleanText(member.id_number) && !cleanText(member.id_number_masked)');
    expect(detailSrc).toContain('!cleanText(member.id_number) && !member.has_id_on_file');
    expect(detailSrc).toContain('waiverIdCanvasRef');
    expect(detailSrc).toContain("if (side === 'waiver') {");
    expect(detailSrc).toContain('Signed Club Waiver');
    expect(detailSrc).toContain('data-testid="profile-waiver-canvas"');
    expect(detailSrc).toContain("method: 'PUT'");
    expect(detailSrc).toContain('require_front_and_back');
    expect(detailSrc).toMatch(/const isMissingRequiredIdImages = Boolean\(\s*m\s*&&\s*requireFrontAndBack\s*&&\s*\(canCaptureClubIdImages \|\| canViewClubIdImages\)/);
  });

  it('H2 + H3 + H4: closes Step 1 pre-check debounce race, fixes supervisor exception deadlock/stale leak, and wires 1-tap Renewal CTA', () => {
    // H2
    expect(modalSrc).toContain("resolvedKey: ''");
    expect(modalSrc).toContain('const preCheckPending = Boolean(preCheckTriggerKey) && !preCheckHasCurrentError && (');
    expect(modalSrc).toContain('preCheckState.resolvedKey !== preCheckTriggerKey');
    expect(modalSrc).toContain('!preCheckPending');
    expect(modalSrc).toContain("setError('Checking Member Eligibility...');");
    expect(modalSrc).toContain('data-testid="precheck-loading-indicator"');

    // H3 + Step 1 server-contract parity (DOB required + normalized ID >= 4 chars)
    expect(modalSrc).toContain('const dobReady = computedAgeYears !== null;');
    expect(modalSrc).toContain("setError('Valid Date Of Birth Is Required');");
    expect(modalSrc).toContain('const idNum = normalizeIdNumberToken(form.id_number);');
    expect(modalSrc).toContain('const normalIdCaptureComplete = normalizeIdNumberToken(form.id_number).length >= 4 && hasRequiredIdImages;');
    expect(modalSrc).toContain('{requireFrontAndBack && !normalIdCaptureComplete && (');
    expect(modalSrc).toContain('...(requireFrontAndBack && !normalIdCaptureComplete && idExceptionValid ? {');
    expect(modalSrc).toContain('id_exception_reason: idExceptionReason.trim(),');
    expect(modalSrc).toContain('id_exception_pin: idExceptionPin.trim(),');

    // H4
    expect(modalSrc).toContain('function isDuplicateMemberExpiredOrInactive(existing)');
    expect(modalSrc).toContain('data-testid="open-existing-member-button"');
    expect(modalSrc).toContain('data-testid="view-existing-member-profile-button"');
    expect(modalSrc).toContain('<QuickRenewPanel');
  });

  it('H5: hardens Step 3 waiver signature canvas with dynamic DPR sizing, >= 24px stroke threshold, pointer capture, and O(1) incremental drawing', () => {
    expect(modalSrc).toContain('const MIN_WAIVER_STROKE_PX = 24;');
    expect(modalSrc).toContain("const dpr = Math.min(2, (typeof window !== 'undefined' && window.devicePixelRatio) || 1);");
    expect(modalSrc).toContain('Math.round(cssW * dpr)');
    expect(modalSrc).toContain('Math.round(cssH * dpr)');
    expect(modalSrc).toContain('waiverStrokeLengthRef.current >= MIN_WAIVER_STROKE_PX');
    expect(modalSrc).toContain('waiverLastPointRef.current');
    expect(modalSrc).toContain('releasePointerCapture');
    expect(modalSrc).not.toContain('onPointerLeave={handleWaiverPointerEnd}');
  });

  it('H6: hardens /commander/prefill with SEOHead noindex, 16px inputs, live countdown, expired state + 1-tap regenerate, and transient venue retry', () => {
    expect(prefillSrc).toContain('<SEOHead');
    expect(prefillSrc).toContain('noindex={true}');
    expect(prefillSrc).not.toContain('maximum-scale=1');
    const inputTags = prefillSrc.match(/<input[\s\S]*?\/>/g) || [];
    expect(inputTags.length).toBeGreaterThanOrEqual(4);
    for (const tag of inputTags) {
      expect(tag).toContain('text-base');
      expect(tag).not.toContain('text-sm');
    }
    expect(prefillSrc).toContain('data-testid="prefill-countdown"');
    expect(prefillSrc).toContain('Expires In {formatCountdownMMSS(secondsLeft)}');
    expect(prefillSrc).toContain('data-testid="prefill-expired-card"');
    expect(prefillSrc).toContain('data-testid="prefill-generate-new-code-button"');
    expect(prefillSrc).toContain('Generate New Code');
    expect(prefillSrc).toContain('data-testid="prefill-venue-retry-button"');
    expect(prefillSrc).toContain('canRetry');
  });

  it('M1: sequences local print bridge probe before Brother QL check, enforces bridge availability, and surfaces honest failure toasts', () => {
    const testAllBlock = membersSrc.slice(
      membersSrc.indexOf('const handleTestAllDeskHardware ='),
      membersSrc.indexOf('const prefillShareUrl =')
    );
    const bridgePos = testAllBlock.indexOf('mod.probeLocalPrintBridge?.({ force: true })');
    const brotherPos = testAllBlock.indexOf('await mod.checkBrotherQlRollStatus({ host: brotherHost })');
    expect(bridgePos).toBeGreaterThan(-1);
    expect(brotherPos).toBeGreaterThan(bridgePos);
    expect(testAllBlock).toContain('bridgeAvailable && brotherHost');
    expect(testAllBlock).toContain('stickerReady = false;');
    expect(testAllBlock).toContain("type: stickerWarning ? 'error' : (hardwareFailed ? 'warning' : 'success')");
  });

  it('M2: IdSecuritySettingsPanel blocks purge on unsaved retention edits, requires two-step inline confirmation, supports multi-batch continuation; settings.js wires #id-security & beforeunload', () => {
    expect(idSecPanelSrc).toContain('const hasUnsavedRetentionEdit = isDirty && config.id_retention_days !== savedConfig.id_retention_days;');
    expect(idSecPanelSrc).toContain('data-testid="id-retention-unsaved-warning"');
    expect(idSecPanelSrc).toContain('data-testid="id-retention-purge-confirm"');
    expect(idSecPanelSrc).toContain('Confirm Permanent Purge');
    expect(idSecPanelSrc).toContain('serverRetentionDays');
    expect(idSecPanelSrc).toContain('data-testid="id-retention-purge-progress"');
    expect(idSecPanelSrc).toContain('data-testid="id-retention-purge-continue-button"');
    expect(idSecPanelSrc).toContain('Already Purged');
    expect(idSecPanelSrc).toContain('retentionTruncated');
    expect(idSecPanelSrc).toContain('data-testid="id-retention-truncated-notice"');
    expect(idSecPanelSrc).toContain('skipped_count');
    expect(idSecPanelSrc).toContain('skippedTotal');

    expect(settingsSrc).toContain("'id-security': 'security'");
    expect(settingsSrc).toContain('!isDirtyRef.current && !idSecurityDirtyRef.current');
  });

  it('M3 + M4 + L1: enforces prefill double-submit lock, forwards portraitQuality, renders 3-letter ICAO country option, resolves filter conflict, and uses waiver-only retry copy', () => {
    expect(modalSrc).toContain('const prefillLoadingRef = useRef(false);');
    expect(modalSrc).toContain('if (!mountedRef.current) return;');
    expect(modalSrc).toContain('!US_STATES.includes(form.id_state)');
    expect(modalSrc).toContain('Retry Waiver Upload');
    expect(modalSrc).toContain('Retrying Waiver Upload...');
    expect(modalSrc).toContain('Waiver Signature Saved To Club Database.');
    expect(modalSrc).toContain('Member Created, But Waiver Signature Could Not Be Saved');

    expect(membersSrc).toContain('portraitQuality: scan.portraitQuality');
    expect(modalSrc).toContain('portraitQuality: initialIdData.portraitQuality || null');
    expect(membersSrc).toContain("if (next === 'unlinked') setLinkedFilter('all');");
    expect(membersSrc).toContain("if (complianceFilter === 'unlinked') setComplianceFilter('');");
  });
});

describe('9. Cashier links carry the member id only (2026-12-17)', () => {
  const ROOT = path.resolve(__dirname, '..', '..');
  function walk(dir, out = []) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full, out);
      else if (/\.(js|jsx|ts|tsx)$/.test(entry.name)) out.push(full);
    }
    return out;
  }
  const files = [...walk(path.join(ROOT, 'pages')), ...walk(path.join(ROOT, 'src'))];
  // Any string or template that builds a /commander/cashier URL, up to its closing quote.
  // Page links only: /api/commander/cashier is the transactions API, not a navigation.
  const CASHIER_URL = /(?<!\/api)\/commander\/cashier\?[^'"`\n]*/g;

  it('no sender in pages/ or src/ puts a name on a cashier URL', () => {
    const offenders = [];
    let senders = 0;
    for (const file of files) {
      const source = fs.readFileSync(file, 'utf8');
      for (const match of source.match(CASHIER_URL) || []) {
        senders += 1;
        if (/[?&](member|name|player_name|member_name)=/.test(match)) offenders.push(`${path.relative(ROOT, file)}: ${match}`);
      }
    }
    expect(offenders).toEqual([]);
    // The scan is looking at real senders (members, enrollment, scan, time desk, global search).
    expect(senders).toBeGreaterThanOrEqual(8);
    expect('/commander/cashier?action=addtime&member=Ada%20Lovelace&member_id=1'.match(CASHIER_URL)).toHaveLength(1);
  });

  it('the receiver does not read a name from the link', () => {
    const cashier = readCashierWindow('page');
    expect(cashier).not.toMatch(/router\.query\.member\b(?!_id|Id)/);
    expect(cashier).not.toContain('resolvedMember ');
    expect(cashier).not.toContain('resolvedMember;');
    expect(cashier).toContain("const name = `${m.first_name || ''} ${m.last_name || ''}`.trim() || 'Member';");
    expect(parseCashierDeepLink({ action: 'addtime', member_id: 'm-1', member: 'Ada Lovelace' })).toEqual({
      memberId: 'm-1', action: 'addtime', flow: 'addtime', needsClubFeatures: true,
    });
  });
});
