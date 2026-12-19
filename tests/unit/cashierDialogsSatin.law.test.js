/**
 * CASHIER DIALOGS ARE BUILT FROM THE SATIN PRIMITIVES (2026-12-17)
 *
 * Add Time, Cash Game Buy-In, Update Membership, Cash-Out / Chip Fill / Table
 * Credit, Find Player, the PIN keypad, Transaction History and Tournament
 * Registration / Seat In Cash Game were flat full-screen panels of ad-hoc hex
 * classes. They are satin sheets now. This pins the two halves that can rot:
 * no private palette or raw key comes back, and the legacy dialogs keep the
 * layer the cashier page's stacking and Escape order rely on.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readCashierWindow } from './helpers/cashierSource.js';

const ROOT = join(__dirname, '..', '..');
const read = (file) => readFileSync(join(ROOT, file), 'utf8');
const DIR = 'src/components/commander/cashier/';
const CSS = read(`${DIR}CashierDialogs.module.css`);

/** A component's source from its declaration to the next top-level export. */
function component(src, name) {
  const at = src.indexOf(`function ${name}(`);
  expect(at, name).toBeGreaterThan(-1);
  const next = src.indexOf('\nexport ', at + 1);
  return src.slice(at, next === -1 ? undefined : next);
}

describe('cashier dialogs use the satin primitives', () => {
  const secondary = read(`${DIR}CashierSecondaryModals.jsx`);
  const dialogs = {
    CashierPinSubmitButton: component(secondary, 'CashierPinSubmitButton'),
    CashierSuccessOverlay: component(secondary, 'CashierSuccessOverlay'),
    CashierAddTimeModal: component(secondary, 'CashierAddTimeModal'),
    CashierPinKeypad: component(secondary, 'CashierPinKeypad'),
    CashierPlayerSearchModal: component(secondary, 'CashierPlayerSearchModal'),
    CashierBuyInModal: component(secondary, 'CashierBuyInModal'),
    CashierMembershipModal: component(secondary, 'CashierMembershipModal'),
    CageOperationModal: read(`${DIR}CageOperationModal.jsx`),
    PlayerHistoryModal: read(`${DIR}PlayerHistoryModal.jsx`),
    CashierSeatAndTournamentModal: readCashierWindow('registration'),
  };

  it('no dialog writes a raw button, a raw field or a private hex face', () => {
    for (const [name, src] of Object.entries(dialogs)) {
      expect(src, `${name}: raw <button>`).not.toMatch(/<button[\s>]/);
      expect(src, `${name}: raw <input>`).not.toMatch(/<input[\s>]/);
      expect(src, `${name}: hex face or rim class`).not.toMatch(/\b(?:bg|border)-\[#/);
      // The one inline colour allowed is a membership plan's own category dot.
      expect(src.replace('style={{ backgroundColor: t.color }}', ''), `${name}: inline background`).not.toMatch(/background(?:Color)?:/);
    }
  });

  it('every full sheet is a registered SatinDialog, and the scrim is never the painted face', () => {
    const dialogIds = {
      CashierAddTimeModal: 'cashier-add-time',
      CashierPinKeypad: 'cashier-pin-keypad',
      CashierPlayerSearchModal: 'cashier-player-search',
      CashierBuyInModal: 'cashier-buy-in',
      CashierMembershipModal: 'cashier-membership',
      CageOperationModal: 'cashier-cage-operation',
      PlayerHistoryModal: 'cashier-player-history',
    };
    for (const [name, id] of Object.entries(dialogIds)) {
      expect(dialogs[name], `${name} SatinDialog id`).toMatch(new RegExp(`<SatinDialog[\\s\\S]*?\\bid="${id}"`));
      expect(dialogs[name], `${name} fixed inset-0 scrim`).toMatch(/className=\{`fixed inset-0 \$\{dlg\.scrim\}/);
      expect(dialogs[name], `${name} sheetClassName`).toMatch(/sheetClassName=\{`\$\{dlg\.sheet\}/);
    }
    expect(dialogs.CashierSuccessOverlay).toMatch(/className=\{`cmd-satin-sheet \$\{dlg\.sheet\}/);
    expect(dialogs.CashierSuccessOverlay).toMatch(/className=\{`cmd-satin-scrim fixed inset-0 z-\[99999\] \$\{dlg\.scrim\}/);
    expect(dialogs.CashierSeatAndTournamentModal).toMatch(/<SatinDialog\s+id="cashier-seat-and-tournament"[\s\S]*?sheetClassName=\{`\$\{dlg\.sheet\} \$\{dlg\.sheetWide\}`\}/);
    expect(read(`${DIR}PrintMemberCardModal.jsx`)).toMatch(/<SatinDialog[\s\S]*?\bid="cashier-print-member-card"[\s\S]*?className=\{`fixed inset-0 \$\{dlg\.scrim\} \$\{dlg\.scrimCover\}`\}/);
    expect(read(`${DIR}ThermalReceiptModal.jsx`)).toMatch(/<SatinDialog[\s\S]*?\bid="cashier-receipt-preview"[\s\S]*?sheetClassName=\{`\$\{dlg\.sheet\} \$\{dlg\.sheetNarrow\}`\}/);
    expect(read(`${DIR}CageComplianceDrawer.jsx`)).toMatch(/<SatinDialog[\s\S]*?\bid="cashier-cage-compliance-drawer"[\s\S]*?disableEscape[\s\S]*?className=\{`fixed inset-0 \$\{dlg\.scrim\} \$\{dlg\.scrimDrawer\}`\}[\s\S]*?sheetClassName=\{dlg\.sheetDrawer\}/);
    expect(read(`${DIR}CageVaultMarkersDrawer.jsx`)).toMatch(/<SatinDialog[\s\S]*?\bid="cashier-cage-vault-markers-drawer"[\s\S]*?className=\{`fixed inset-0 \$\{dlg\.scrim\} \$\{dlg\.scrimDrawer\}`\}[\s\S]*?sheetClassName=\{dlg\.sheetDrawer\}/);
    expect(read(`${DIR}ChipFillRunnerDrawer.jsx`)).toMatch(/<SatinDialog[\s\S]*?\bid="cashier-chip-fill-runner-drawer"[\s\S]*?className=\{`fixed inset-0 \$\{dlg\.scrim\} \$\{dlg\.scrimDrawer\}`\}[\s\S]*?sheetClassName=\{`\$\{dlg\.sheetDrawer\} \$\{dlg\.sheetDrawerNarrow\}`\}/);
  });

  it('keeps the layer and focus contracts the cashier page relies on: fixed inset-0 scrims, focusSheet on keypad, lookups covering what they open over, and success overlay rendered after keypad', () => {
    for (const name of ['CashierAddTimeModal', 'CashierBuyInModal', 'CashierMembershipModal', 'CageOperationModal']) {
      expect(dialogs[name], name).toContain('className={`fixed inset-0 ${dlg.scrim}`}');
      expect(dialogs[name], `${name} disableEscape`).toMatch(/<SatinDialog[\s\S]*?\bdisableEscape\b/);
    }
    expect(dialogs.CashierPinKeypad).toMatch(/<SatinDialog[\s\S]*?\bid="cashier-pin-keypad"[\s\S]*?\bdisableEscape\b[\s\S]*?\bfocusSheet\b/);
    expect(dialogs.CashierPinKeypad).toContain('className={`fixed inset-0 ${dlg.scrim} ${dlg.scrimKeypad}`}');
    // Find Player opens over a still-mounted Cash-Out; History over Update Membership.
    expect(dialogs.CashierPlayerSearchModal).toContain('className={`fixed inset-0 ${dlg.scrim} ${dlg.scrimCover}`}');
    expect(dialogs.PlayerHistoryModal).toContain('className={`fixed inset-0 ${dlg.scrim} ${dlg.scrimCover}`}');
    expect(CSS).toMatch(/\.scrimCover \{ background: var\(--sd-ink, #040d18\);/);
    expect(CSS).toMatch(/\.scrimCover\.scrimCover \{ background: var\(--sd-ink, #040d18\);/);
    // Success overlay renders AFTER CashierPinKeypad so voiding inside an open modal displays above it.
    const host = component(secondary, 'CashierSecondaryModals');
    expect(host.indexOf('<CashierSuccessOverlay')).toBeGreaterThan(host.indexOf('<CashierPinKeypad'));
  });

  it('exposes Transaction Log filters and formula-safe Shift CSV export while preserving the divide-y row contract', () => {
    const logPanel = component(secondary, 'CashierTransactionLogPanel');
    expect(logPanel).toContain('data-cashier-part="transaction-log"');
    expect(logPanel).toContain('aria-label="Filter By Transaction Type"');
    expect(logPanel).toContain('aria-label="Filter By Payment Method"');
    expect(logPanel).toContain('aria-label="Filter Transactions"');
    expect(logPanel).toContain('placeholder="Filter By Player, Table, Or Note"');
    expect(logPanel).toContain('Export Shift CSV');
    expect(logPanel).toContain('report=daily');
    expect(logPanel).toContain('cashier-shift-ledger-');
    expect(secondary).toContain('[=+\\-@]');
    expect(logPanel).toContain('divide-y');
    expect(logPanel).toContain('data-testid="cashier-log-load-more"');
  });
});

describe('cashier dialog stylesheet', () => {
  it('defines no gradient of its own and takes every key face from the shared tokens', () => {
    expect(CSS).not.toMatch(/(linear|radial)-gradient\(/);
    expect(CSS).not.toMatch(/#(1981ec|0c55c0|22d3ee|5aa9ff|3b82f6)/i);
    for (const token of ['--sd-cobalt', '--sd-control', '--sd-key-depth', '--sd-row-depth', '--sd-field-depth']) {
      expect(CSS, token).toContain(`var(${token})`);
    }
  });

  it('every choice a cashier taps is at least 44px tall and the payment chips have room', () => {
    const rule = (selector) => {
      const at = CSS.indexOf(`${selector} {`);
      expect(at, selector).toBeGreaterThan(-1);
      return CSS.slice(at, CSS.indexOf('}', at));
    };
    for (const selector of ['.method', '.toggle', '.chip', '.touch', '.tile', '.pinKey', '.submit', '.eventPrimary', '.eventSecondary', '.disclosure']) {
      const height = Number(rule(selector).match(/min-height: (\d+)px/)?.[1]);
      expect(height, selector).toBeGreaterThanOrEqual(44);
    }
    expect(rule('.close')).toMatch(/width: 44px;[\s\S]*height: 44px/);
    expect(rule('.iconKey')).toMatch(/width: 44px;[\s\S]*height: 44px/);
    expect(rule('.methods')).toMatch(/grid-template-columns: repeat\(4, minmax\(0, 1fr\)\); gap: 8px/);
  });

  it('the toast is a satin panel and only its dismiss key takes the pointer', () => {
    const page = readCashierWindow('page');
    expect(page).toMatch(/<SatinPanel\s+key=\{item\.id\}\s+className=\{cashierStyles\.toast\}/);
    expect(page).not.toContain('toastClassesFor');
    expect(read(`${DIR}CobaltCashier.module.css`)).toMatch(/\.toastDismiss \{[^}]*min-height: 44px/);
  });
});
