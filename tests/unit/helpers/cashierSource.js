/**
 * The large cashier windows and the files each was split into (2026-12-18).
 *
 * A source law written against one of these windows means the whole window, so
 * it reads every file here: a rule against something ("never sends a name")
 * must not stop at the file the code moved out of. cashierFileSize.law.test.js
 * fails when a window imports a cashier file that is not listed.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..', '..');
const DIR = 'src/components/commander/cashier/';
const own = (...names) => names.map((name) => DIR + name);

export const CASHIER_WINDOWS = {
  page: ['pages/commander/cashier.js', ...own(
    'cashierPageBasics.js', 'cashierChipActions.js', 'cashierMemberSales.js', 'cashierVoidAction.js',
    'useCashierPricing.js', 'useCashierLedger.js', 'cashierLedgerBadges.js', 'useCashierDeepLinks.js', 'useCashierPlayerSearch.js',
    'usePlayerHistory.js', 'useCustomerDisplayMirror.js', 'useCashierShortcuts.js',
    'useCashierMoneyAttempts.js', 'cashierMoneyRequest.js', 'useMembershipQuote.js', 'useThermalPrinterLink.js', 'CashierRuntimeEffects.jsx',
    'CashierMessages.jsx', 'CashierVoidReasonDialog.jsx', 'CashierStationShell.jsx', 'CashierRecoveryBanners.jsx',
    'CashierSelectedPlayerCard.jsx', 'CageDrawerLoadingShell.jsx', 'CashierPlayerEntries.jsx', 'CashierUnconfirmed.jsx',
    'CashierLiveTournaments.jsx', 'CashierTableCash.jsx', 'CashierClosingCheck.jsx', 'useLiveTournaments.js', 'useTournamentWindows.js',
    'CashierToolsPanel.jsx', 'CashierPreorderPickupBanner.jsx', 'expiredIdStopClient.js', 'useCashierIdExpiredStop.jsx',
  )],
  secondary: own(
    'CashierSecondaryModals.jsx', 'CashierDialogParts.jsx', 'CashierTransactionLogPanel.jsx',
    'CashierAddTimeModal.jsx', 'CashierBuyInModal.jsx', 'CashierMembershipModal.jsx',
  ),
  registration: own(
    'CashierSeatAndTournamentModal.jsx', 'CashierPlayerLookup.jsx', 'CashierTournamentCard.jsx',
    'CashierTitle31Notices.jsx', 'CashierWalkUpFields.jsx', 'CashierVoucherBanner.jsx', 'CashierEventRoster.jsx',
    'CashierRegistrationSelectedBanner.jsx', 'useRegistrationCatalogAndSearch.js',
    'cashierRegistrationRules.js', 'cashierScanSignal.js', 'useTitle31Watch.js', 'useSatelliteVoucher.js',
    'expiredIdStopClient.js',
  ),
  vault: own(
    'CageVaultMarkersDrawer.jsx', 'CageMainVaultTab.jsx', 'CageDropReconciliationTab.jsx',
    'CagePlayerMarkersTab.jsx', 'cageVaultDisplay.js', 'cashierPageBasics.js',
  ),
  compliance: own(
    'CageComplianceDrawer.jsx', 'CageTitle31Tab.jsx', 'CageDenominationCounterTab.jsx',
    'CagePlayerChipVaultTab.jsx', 'cageComplianceRules.js', 'cashierPageBasics.js',
  ),
};

/** The whole source of one window, its own file first. */
export const readCashierWindow = (name) => CASHIER_WINDOWS[name].map((file) => readFileSync(join(ROOT, file), 'utf8')).join('\n');
