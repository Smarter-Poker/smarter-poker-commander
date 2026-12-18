# Cashier: the large files are split by job

**Seen.** `pages/commander/cashier.js` was 2,498 lines, the registration window
1,928, the Cage Vault drawer 1,570 and the Cage Compliance drawer 1,543. In
files that long a handler holding an old value of the state, and one message
raised twice, got past review; both were real cashier defects this month.

**Why.** Every new cashier job was added to the file that was already open.

**Fix.** Code moved, not rewritten. No wording, request, key, dependency list or
effect changed. State stays where it was unless one file owns all of it.

| Was in | Now in (`src/components/commander/cashier/`) |
|---|---|
| `pages/commander/cashier.js` (2,498 to 1,494) | `cashierPageBasics.js` shared helpers |
| | `useCustomerDisplayMirror.js` customer display |
| | `useCashierPricing.js` venue mode, time rates, membership plans |
| | `useMembershipQuote.js` membership quote and promo |
| | `usePlayerHistory.js` Player History |
| | `useCashierShortcuts.js` Escape and letter keys |
| | `useCashierMoneyAttempts.js` retry key and the unconfirmed notice |
| | `useThermalPrinterLink.js` direct thermal printer connection |
| | `cashierChipActions.js` Buy-In, Cash-Out, Chip Fill, Table Credit, no-sale drawer |
| | `cashierMemberSales.js` Add Time, Update Membership |
| | `cashierVoidAction.js` Void and Refund |
| | `CashierVoidReasonDialog.jsx`, `CashierMessages.jsx`, `CashierCameraView.jsx` |
| `CashierSeatAndTournamentModal.jsx` (1,928 to 1,281) | `CashierPlayerLookup.jsx`, `CashierTournamentCard.jsx`, `CashierTitle31Notices.jsx`, `CashierWalkUpFields.jsx`, `CashierVoucherBanner.jsx`, `CashierCashSeatPicker.jsx`, `cashierRegistrationRules.js`, `cashierScanSignal.js`, `useTitle31Watch.js`, `useSatelliteVoucher.js` |
| `CageVaultMarkersDrawer.jsx` (1,570 to 656) | `CageMainVaultTab.jsx`, `CageDropReconciliationTab.jsx`, `CagePlayerMarkersTab.jsx`, `cageVaultDisplay.js` |
| `CageComplianceDrawer.jsx` (1,543 to 760) | `CageTitle31Tab.jsx`, `CageDenominationCounterTab.jsx`, `CagePlayerChipVaultTab.jsx`, `cageComplianceRules.js` |

The money actions are plain functions with one explicit inputs object, filled in
when the cashier presses, so each press still works with the values of the
render it was made in. Hooks are called where their effects stood.

**First load.** Passing inputs by name costs bytes: the split alone put the page
at 165.97 kB against its 164.85 kB limit (164.20 before). The void reason
dialog and the void action now load on first use, as the other cashier windows
do. The action is fetched when the dialog opens, before a reason can be typed.
One new outcome: if that file cannot be fetched, nothing is sent and the
cashier sees "Transaction Failed, Please Try Again".

**Left in the page on purpose.** The PIN step, player search and card scan read
and reset each other's state; a hook for any of them would need most of the
page as its inputs.

**Proof of no change.** The old and new files were compared by parser: every
text literal is still there, no line of code lost, and the same effects in the same
order with the same dependency lists in all four windows.

**Guard.** `tests/unit/cashierFileSize.law.test.js`: no cashier file may pass
1,500 lines, and that ceiling only goes down. `tests/unit/helpers/cashierSource.js`
lists the files of each window; source laws read the whole window, and the same
test fails when a window imports a cashier file that is not listed. The
registration window's earlier pieces were missing from the satin, Spanish,
palette and money-column laws; they are covered now.
