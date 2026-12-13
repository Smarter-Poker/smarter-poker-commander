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
import { missingSpanish } from '../../scripts/staff-spanish-coverage.mjs';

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
    expect(src).toContain('decoded.detectedSide');
    expect(src).toContain('That Looked Like The Front Again - Flip Card Over To Barcode Side');
    expect(src).toContain('That Looked Like The Back Again - Flip Card Over To Front Photo Side');
    expect(src).toContain('compareFrontAndBackId');
    expect(src).toContain('frontOcrFieldsRef');
    expect(src).toContain('backBarcodeFieldsRef');
    expect(src).toContain('ID Mismatch Detected - Inspect Card Physically');
  });

  it('shows auto-cropped portrait preview with quality warning and 1-tap Retake Live Photo', () => {
    expect(src).toContain('assessPortraitImageQuality');
    expect(src).toContain('data-testid="step1-portrait-preview"');
    expect(src).toContain('data-testid="portrait-quality-warning"');
    expect(src).toContain('Retake Live Photo');
  });

  it('runs debounced 350ms Step 1 pre-check with monotonic guard, RG exclusion block, and returning member fast-path', () => {
    expect(src).toContain('useDebounce(preCheckTriggerKey, 350)');
    expect(src).toContain('preCheckSeqRef');
    expect(src).toContain('Player Is Banned Or Self-Excluded - Cannot Enroll');
    expect(src).toContain('Open Existing Member &amp; Renew Membership');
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
    expect(src).toContain('/commander/cashier?memberId=');
    expect(src).toContain('/commander/tournaments?memberId=');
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

  it('pages/commander/prefill.js is public, noindex, uses Satin Dark palette, typo catcher, and QR code', () => {
    expect(prefillSrc).not.toContain('CommanderLayout');
    expect(prefillSrc).toContain('content="noindex,nofollow"');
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
    expect(settingsSrc).toContain('currentTab.id === \'security\' && canManageSettings');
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
  it('has 0 missing Spanish entries across all touched member and settings UI files', () => {
    const dict = JSON.parse(readRepo('src/lib/commander/i18n/staff-es.json'));
    const touchedFiles = [
      'src/components/commander/members/AddMemberModal.jsx',
      'pages/commander/members.js',
      'pages/commander/members/[id].js',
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
    expect(detailSrc).toContain('next.has_id_front = Boolean(metaSource.has_front);');
    expect(panelSrc).toContain('!sanitizeOptionalText(current.id_number_masked)');
    expect(panelSrc).toContain('const deadlineMs = Date.now() + initialSeconds * 1000;');
    expect(panelSrc).toContain('merged.has_id_front = Boolean(metaSource.has_front);');
  });

  it('M8 + L5: members.js awaits export-audit before downloading CSV and hardens Print Counter Sign escaping + data:image validation', () => {
    expect(membersSrc).toContain("const auditRes = await commanderFetch('/api/commander/members/export-audit'");
    expect(membersSrc).toContain('Could Not Record Compliance Export Audit. Export Cancelled.');
    expect(membersSrc).toContain(".replace(/'/g, '&#39;')");
    expect(membersSrc).toContain('/^data:image\\/(png|svg\\+xml|jpeg|webp);base64,/i.test(prefillQrDataUrl)');
  });
});
