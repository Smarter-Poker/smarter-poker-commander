/**
 * Guards for the 2026-12-17 cashier defects that had no guard of their own
 * (docs/postmortems/2026-12-17-cashier-repair.md, defects 12, 13, 15, 16, 17
 * and 20). Each test names the defect it holds closed. Where a behavioural
 * check is possible it is used; where the defect is about how a large page is
 * wired, the test reads the source and each pin says what it protects.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { computeDrawerReconciliation } from '../../src/components/commander/cashier/cashierUtils';
import { expectedDrawerCash, expectedDrawerCashFromSummary } from '../../src/lib/commander/expectedDrawerCash';
import { CASHIER_WINDOWS, readCashierWindow } from './helpers/cashierSource.js';

const root = resolve(__dirname, '../..');
const read = (p) => readFileSync(resolve(root, p), 'utf8');
const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
const PAGE = 'pages/commander/cashier.js';

describe('16. one formula for the cash that should be in the drawer', () => {
  it('adds the opening bank to the net cash flow, rounded to cents', () => {
    expect(expectedDrawerCash({ openingBank: 500, netCashFlow: 125.4 })).toBe(625.4);
    expect(expectedDrawerCash({ openingBank: 0.1, netCashFlow: 0.2 })).toBe(0.3);
    expect(expectedDrawerCash({ openingBank: null, netCashFlow: undefined })).toBe(0);
    // expected_cash_drawer from the API is NET FLOW only; the bank is added here.
    expect(expectedDrawerCashFromSummary({ opening_bank: 500, net_cash_flow: 100, expected_cash_drawer: 600 })).toBe(600);
    expect(expectedDrawerCashFromSummary(null)).toBe(0);
  });

  it('the Daily Cage Drawer and the blind count get the same figure from it', () => {
    const summary = { opening_bank: 500, net_cash_flow: 100, expected_cash_drawer: 600 };
    const bar = computeDrawerReconciliation([], summary, 500);
    expect(bar.expectedCashDrawer).toBe(expectedDrawerCashFromSummary(summary));
    const page = stripComments(readCashierWindow('page'));
    expect(page).toContain('expectedBank={expectedDrawerCashFromSummary(summary)}');
  });

  it('no cashier file adds the bank to the net flow by hand (a second formula)', () => {
    const files = [...CASHIER_WINDOWS.page, ...CASHIER_WINDOWS.compliance, 'src/components/commander/cashier/cashierUtils.js', 'src/components/commander/cashier/CageReconciliationBar.jsx'];
    const handRolled = /opening_?[bB]ank[^;\n]{0,80}\+[^;\n]{0,80}(expected_cash_drawer|netCashFlow)|(expected_cash_drawer|netCashFlow)[^;\n]{0,80}\+[^;\n]{0,80}opening_?[bB]ank|bank \+ netCashFlow/;
    for (const file of files) {
      expect(handRolled.test(stripComments(read(file))), file).toBe(false);
    }
    // No cashier client treats expected_cash_drawer as the net flow again: it
    // includes the bank (one meaning across Commander since 2026-12-17).
    for (const file of ['src/components/commander/cashier/cashierUtils.js', 'src/lib/commander/expectedDrawerCash.js', ...CASHIER_WINDOWS.page]) {
      expect(stripComments(read(file)), file).not.toMatch(/netCashFlow:\s*summary\?\.expected_cash_drawer|s\?\.expected_cash_drawer !== undefined/);
    }
    // The detector itself catches the 2026-12-17 code.
    expect(handRolled.test('expectedBank={(Number(summary?.opening_bank) || 0) + (Number(summary?.expected_cash_drawer) || 0)}')).toBe(true);
    expect(handRolled.test('expectedCashDrawer: roundMoney(bank + netCashFlow),')).toBe(true);
  });
});

describe('13. a fresh Add Time never shows the last sale\'s package', () => {
  it('every opening of Add Time clears the package, except the return from a player lookup', () => {
    const lines = stripComments(readCashierWindow('page')).split('\n');
    const opens = [];
    lines.forEach((line, i) => { if (line.includes('setShowAddTime(true)')) opens.push(i); });
    expect(opens.length).toBeGreaterThanOrEqual(3);
    const unreset = opens.filter((i) => !lines.slice(Math.max(0, i - 2), i + 1).join('\n').includes('setSelectedTime(null)'));
    // The one reviewed exception: resuming Add Time after Find Player keeps the
    // package the cashier picked before looking the player up.
    expect(unreset.map((i) => lines[i].trim())).toEqual(["else if (target.surface === 'addtime') setShowAddTime(true);"]);
    // A finished sale clears it too.
    expect(stripComments(readCashierWindow('page'))).toMatch(/setShowAddTime\(false\);\s*setSelectedTime\(null\);/);
  });
});

describe('15. the Title 31 drawer does not refetch on every page render', () => {
  it('its loaders do not depend on the page\'s callback identity', () => {
    const src = stripComments(read('src/components/commander/cashier/CageComplianceDrawer.jsx'));
    const start = src.indexOf('const loadTitle31 = useCallback(');
    expect(start).toBeGreaterThan(-1);
    const deps = src.slice(start).match(/\n\s*\}, \[([^\]]*)\]\);/);
    expect(deps).not.toBeNull();
    expect(deps[1]).not.toMatch(/onTitle31Summary/);
    expect(src).toContain('onTitle31SummaryRef.current = onTitle31Summary;');
  });
});

describe('17. hardware reads are routed with the current state, not the state when the reader was armed', () => {
  it('the NFC reader and the camera call the scan handler through its ref', () => {
    const page = stripComments(readCashierWindow('page'));
    expect(page).toContain('handleScanResultRef.current = handleScanResult;');
    const nfc = page.slice(page.indexOf('m.toggleNfcTap('), page.indexOf('m.toggleNfcTap(') + 400);
    expect(nfc).toMatch(/handleScanResult: \(value\) => handleScanResultRef\.current\?\.\(value\)/);
    const camera = page.slice(page.indexOf('startCardCamera({'), page.indexOf('startCardCamera({') + 300);
    expect(camera).toMatch(/handleScanResult: \(val\) => handleScanResultRef\.current\?\.\(val\)/);
    // A long-lived callback must never capture the handler itself.
    expect(page).not.toMatch(/toggleNfcTap\(\{[^}]*\bhandleScanResult \}/);
    expect(page).not.toMatch(/startCardCamera\(\{[^}]*\bhandleScanResult,/);
  });
});

describe('12. Cash-Out keeps what was typed while a player is looked up', () => {
  it('finding a player does not unmount the cage operation dialog', () => {
    const page = stripComments(readCashierWindow('page'));
    expect(page).toContain('onFindPlayer={() => openPlayerSearch(cageOpMode)}');
    const block = page.slice(page.indexOf('<CageOperationModal'), page.indexOf('<CageOperationModal') + 900);
    expect(block).not.toMatch(/onFindPlayer=\{\(\) => \{[^}]*setCageOpMode\(null\)/);
    // It is hidden, not removed, while the camera is up.
    expect(page).toMatch(/<div hidden=\{scanning \|\| undefined\}>\s*<CageOperationModal/);
  });
});

describe('20. letter shortcuts never open a dialog beneath something already in front', () => {
  it('the shortcut handler stands down for the camera, a void, the drawers and any satin dialog', () => {
    const page = stripComments(readCashierWindow('page'));
    const start = page.indexOf('const anyOpen =');
    const anyOpen = page.slice(start, page.indexOf(';', start));
    for (const surface of ['pinStep', 'showPlayerSearch', 'cageOpMode', 'showBuyIn', 'showAddTime', 'showMembership', 'seatOrTournMode',
      'showTournamentCashOut', 'scanning', 'voidDraft', 'showChipFillsDrawer', 'showVaultMarkersDrawer', 'showComplianceDrawer',
      'receiptPreviewTx', 'showPrintCard', 'showPlayerHistory', "document.querySelector('[data-satin-scrim]')"]) {
      expect(anyOpen, surface).toContain(surface);
    }
    expect(page).toMatch(/if \(anyOpen \|\| isHardwareWedgeBurstActive\(\)\) return;/);
  });
});

describe('C2. members are identified by id in every link and lookup, not by name', () => {
  it('the waitlist desk, league badge and cashier links send the member id only', () => {
    const senders = {
      'pages/commander/members.js': '/commander/waitlist/desk?member_id=${encodeURIComponent(m.id)}',
      'src/components/commander/members/ScanMemberModal.jsx': '/commander/waitlist/desk?member_id=${encodeURIComponent(member.id)}',
      'src/components/commander/members/AddMemberModal.jsx': '/commander/waitlist/desk?addMember=${memberId}',
    };
    for (const [file, link] of Object.entries(senders)) {
      const code = stripComments(read(file));
      expect(code, file).toContain(link);
      expect(code, file).not.toMatch(/waitlist\/desk\?[^`]*(member|name)=\$\{encodeURIComponent\((memberName|name|fullName)\)/);
      expect(code, file).not.toMatch(/&name=\$\{fullName\}/);
    }
    expect(stripComments(read('src/components/commander/kiosk/KioskAccountPanel.jsx'))).toContain("if (!member.id && fullName) qs.set('name', fullName);");
    expect(stripComments(read('src/components/commander/leagues/MemberLeagueBadges.jsx'))).toContain("if (!memberId && name) qs.set('name', name);");
  });

  it('the badge route reads the member\'s name from the member record at the caller\'s venue', () => {
    const route = stripComments(read('pages/api/leagues/player-badges.js'));
    expect(route).toMatch(/\.from\('commander_members'\)\s*\.select\('id, venue_id, first_name, last_name'\)\s*\.eq\('id', mid\)\s*\.eq\('venue_id', venueId\)/);
    // A typed name is used only when there is no member record.
    expect(route).toMatch(/if \(!nameSource && typeof req\.query\.name === 'string'\)/);
  });

  it('the waitlist desk still fills the name and phone from the member id', () => {
    const desk = stripComments(read('pages/commander/waitlist/desk.js'));
    expect(desk).toMatch(/commanderFetch\(`\/api\/commander\/members\/\$\{encodeURIComponent\(memberId\)\}`/);
    expect(desk).toMatch(/name: prev\.name \|\| resolvedName/);
  });
});
