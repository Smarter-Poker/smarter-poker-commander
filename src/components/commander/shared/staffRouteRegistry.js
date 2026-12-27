/**
 * Staff route and popup registry (Lane B, 2026-12-11): the single source of
 * truth for every Club Commander page under pages/commander/** and every
 * dialog/popup surface, and for what the signed-in staff census
 * (tests/e2e/staff-headers.spec.ts) must visit.
 *
 * Why it exists: the owner kept finding pages and popups the satin depth
 * (#347, #356) had missed. The census iterated PAGE_HEADERS, so a page that
 * was never given a header entry was also never visited, and nothing said so
 * (/commander/table/[id], a CommanderLayout staff page, was one of them).
 * tests/unit/staffRouteRegistry.law.test.js now fails when:
 *   - a page file exists whose route is not registered here, or a registered
 *     route has no page file;
 *   - a route is neither census-covered nor excluded with a reason;
 *   - the census stops iterating this registry;
 *   - a file grows a raw role="dialog" / <dialog> popup that is not listed
 *     below, or a listed one changes count without updating its entry;
 *   - a SatinDialog id is used that is not registered, or a registered id is
 *     no longer used.
 *
 * Census coverage kinds:
 *   header   - in PAGE_HEADERS: the census asserts the masthead, the one
 *              painted "?", the help sheet, the menu and the raised edges.
 *   headless - a staff page inside CommanderLayout with no page image
 *              header: the census visits it signed in and asserts the global
 *              header, no application error and no uncaught page error.
 *   excluded - not a signed-in staff page (TV displays, kiosks, table
 *              tablets, public player screens, sign-in and marketing flows).
 *              Each carries its reason.
 */
import { PAGE_HEADERS } from './pageHeaders.js';

/** Staff pages without a page image header that the census still visits. */
export const HEADLESS_STAFF_ROUTES = {
  '/commander/table/[id]': 'Table Seating View, Opened From Tables, Inside CommanderLayout With No Page Image Header',
  '/commander/cashier/practice': 'Practice Cashier: The Cashier Page On An Imaginary Room, Under Its Own Practice Bar Instead Of A Page Image Header',
  '/commander/cashier/cage-down': 'Enter Cage Down Slips: Manager Entry Of Paper Cage Rows, Opened From Cashier More Tools, Inside CommanderLayout With No Page Image Header (The Header Art Library Has No Free Image)',
  '/commander/enterprise': 'Multi-Club Chain And Enterprise HQ Roll-Up Console Inside CommanderLayout With No Page Image Header',
  '/commander/reports/loss-prevention': 'FinCEN Title 31 CTR Structuring And Cashier Loss-Prevention Radar Inside CommanderLayout With No Page Image Header',
  '/commander/dealer-portal': 'Mobile Dealer Self-Service Schedule, Downs, Nightly Tokes, IRS Form 4070 YTD & Shift-Swap Portal Inside CommanderLayout With No Page Image Header',
  '/commander/sar-vault': 'Confidential FinCEN SAR Form 111 30-Day Case Vault & OFAC Screening Console Inside CommanderLayout With No Page Image Header',
  '/commander/switchover': '1-Click Competitor Full-Room Switchover & Self-Exclusion Migration Wizard Inside CommanderLayout With No Page Image Header',
  '/commander/corporate-events': 'Turnkey Corporate & 501(c)(3) Charity Event Mode And Sponsor TV Takeover Console Inside CommanderLayout With No Page Image Header',
  '/commander/corporate-wallboard': 'Multi-Property Regional Director Command Wallboard Inside CommanderLayout With No Page Image Header',
};

/** Routes the signed-in staff census deliberately does not visit, with why. */
export const EXCLUDED_ROUTES = {
  '/commander': 'Marketing Landing Page, Redirected For Signed-In Staff',
  '/commander/login': 'Sign-In Flow, Covered By The Login Bridge Probe',
  '/commander/register': 'Public Self-Serve Registration Wizard',
  '/commander/onboarding': 'First-Run Venue Onboarding Wizard',
  '/commander/choose-club': 'Club Picker That Redirects To The Dashboard',
  '/commander/admin/pin-entry': 'The Admin PIN Gate, Asserted As The Gate Of Every Admin Route',
  '/commander/check-in/[code]': 'Public Player Check-In By QR Code',
  '/commander/my-promos': 'Authenticated Player Promos, Comps & Rewards Portal, Not A Staff Page',
  '/commander/rewards/[venueId]': 'Public Self-Service Member Rewards Lookup Page, Not A Staff Page',
  '/commander/verify-receipt': 'Public Player And Regulator Receipt Verification Page, Not A Staff Page',
  '/commander/pass/[token]': 'Public Signed Digital Member Pass On Player Phone, Not A Staff Page',
  '/commander/prefill': 'Public Player Mobile Lobby Counter Pre-Fill Page, Not A Staff Page',
  '/commander/waitlist/status/[id]': 'Public Player Waitlist Status On The Player Phone',
  '/commander/freerolls/public/[id]': 'Public Shareable Free Roll Standings And Website Embed Page, Not A Staff Page',
  '/commander/kiosk': 'Lobby Kiosk Device With Its Own Device Materials',
  '/commander/desk-display': 'Customer-Facing Counter iPad Paired To One Staff Desk, Not A Staff Page',
  '/commander/lobby': 'Full-Screen Lobby TV Display',
  '/commander/tv': 'Zero-Touch TV Pairing Screen Alias (Re-Exports /tv)',
  '/commander/dealer/[tableNumber]': 'Dealer Table Tablet Device',
  '/commander/player/[tableNumber]': 'Player-Facing Table Tablet Display',
  '/commander/tablet/[tableNumber]': 'Table Tablet Device',
  '/commander/displays/announcements': 'Room TV Wall Display, Not A Staff Page',
  '/commander/displays/cashier-customer': 'Customer-Facing Cashier Display',
  '/commander/displays/combined': 'Room TV Wall Display, Not A Staff Page',
  '/commander/displays/dealers': 'Room TV Wall Display, Not A Staff Page',
  '/commander/displays/embed': 'Embeddable Broadcast Display On Chroma',
  '/commander/displays/league-embed': 'Embeddable League Standings Widget For The Room Website, Not A Staff Page',
  '/commander/leagues/print': 'Printable League Rules Poster And Standings Sheet Opened In Its Own Tab',
  '/commander/cashier/cage-down-slip': 'Printable Cage Down Slip, Black On White Paper For The Cage While The Internet Is Down',
  '/commander/displays/floor-wallboard': 'Room Pit Boss Command Wallboard, Not A Staff Page',
  '/commander/displays/freerolls': 'Room TV Wall Display, Not A Staff Page',
  '/commander/displays/l-bar': 'Sports And Live-TV L-Bar Overlay Display, Not A Staff Page',
  '/commander/displays/leaderboard': 'Room TV Wall Display, Not A Staff Page',
  '/commander/displays/live-clock': 'Auto-Following Live Tournament Clock TV Display, Not A Staff Page',
  '/commander/displays/pair': 'Room TV Pairing Receiver Display, Not A Staff Page',
  '/commander/displays/promotions': 'Room TV Wall Display, Not A Staff Page',
  '/commander/displays/service-queue': 'Room Bar, Kitchen And Runner F&B Service Queue KDS Display, Not A Staff Page',
  '/commander/displays/stream-overlay': 'Broadcast Stream Overlay On Chroma',
  '/commander/displays/stream-overlay/[tableId]': 'Zero-Install 1920x1080 OBS And vMix Transparent RFID Table Broadcast Overlay',
  '/commander/streaming/[tableId]/obs-gfx': 'Zero-Chrome 60fps Transparent 1920x1080 OBS And vMix Broadcast GFX Scene Locked To Delayed Stream Buffer',
  '/commander/streaming/[tableId]/commentator': 'Delay-Locked Broadcast Commentator Booth Console Reading Only Released Stream Hand Buffer',
  '/commander/displays/tables': 'Room TV Wall Display, Not A Staff Page',
  '/commander/displays/waitlist': 'Room TV Wall Display, Not A Staff Page',
  '/commander/tournaments/[id]/clock-display': 'Tournament Clock TV Display',
  '/commander/tournaments/[id]/public': 'Public Tournament Page',
  '/commander/tournaments/[id]/phone': 'Player Phone View Of The Tournament Clock, Opened From The Clock QR',
  '/commander/tournaments/[id]/seating-display': 'Tournament Seating TV Display',
  '/commander/tournaments/[id]/structure-display': 'Tournament Structure TV Display',
};

/** Every route the signed-in staff census visits, in visiting order. */
export const CENSUS_ROUTES = [...Object.keys(PAGE_HEADERS), ...Object.keys(HEADLESS_STAFF_ROUTES)];

/** Every registered Commander page route. */
export const STAFF_ROUTE_REGISTRY = [
  ...Object.keys(PAGE_HEADERS).map((route) => ({ route, census: 'header' })),
  ...Object.entries(HEADLESS_STAFF_ROUTES).map(([route, reason]) => ({ route, census: 'headless', reason })),
  ...Object.entries(EXCLUDED_ROUTES).map(([route, reason]) => ({ route, census: 'excluded', reason })),
];

/** pages/commander/x/index.js -> /commander/x (the registry key form). */
export function routeForPageFile(file) {
  return `/${file.replace(/\\/g, '/').replace(/^.*?pages\//, '').replace(/\.(jsx?|tsx?)$/, '').replace(/\/index$/, '')}`;
}

/**
 * Popups built on SatinDialog (src/components/commander/shared/Satin.jsx).
 * The id is the SatinDialog `id` prop, rendered as data-satin-dialog.
 */
export const SATIN_DIALOG_IDS = {
  'tournament-manager-details': 'pages/commander/tournaments/index.js',
  'league-season-console': 'src/components/commander/leagues/LeagueSeasonConsole.jsx',
  'confirm-action': 'src/components/commander/shared/ConfirmSheet.jsx',
  'chip-count-reason': 'src/components/commander/td/ChipReasonDialog.jsx',
  'staff-pin-verify': 'src/components/commander/shared/StaffPinModal.jsx',
  'accounting-account-map': 'src/components/commander/exports/AccountingConnections.jsx',
  'report-kpi-drilldown': 'src/components/commander/reports/KpiDrillDownDialog.jsx',
  'dealer-end-cash-game': 'pages/commander/dealer/[tableNumber].js',
  'dealer-tablet-ping': 'pages/commander/dealer/[tableNumber].js',
  'dealer-tablet-revoked': 'pages/commander/dealer/[tableNumber].js',
  'dealer-shot-clock': 'pages/commander/dealer/[tableNumber].js',
  'dealer-color-up-raceoff': 'pages/commander/dealer/[tableNumber].js',
  'dealer-bag-photo-proof': 'src/components/commander/tablets/DealerSecondaryModals.jsx',
  'wave6-chip-race-wizard': 'src/components/commander/tablets/TabletWave5Drawer.jsx',
  'fullscreen-bag-photo-proof': 'src/components/commander/tablets/TabletWave5Drawer.jsx',
  'tournament-template-diff': 'pages/commander/tournament-settings.js',
  'tournament-pro-forma-simulator': 'pages/commander/tournament-settings.js',
  'tournament-structure-importer': 'pages/commander/tournament-settings.js',
  'tournament-template-analytics': 'pages/commander/tournament-settings.js',
  'tournament-jurisdiction-presets': 'src/components/commander/tournaments/Wave4FestivalComplianceModals.jsx',
  'tournament-cross-venue-voucher': 'src/components/commander/tournaments/Wave4FestivalComplianceModals.jsx',
  'tournament-chip-vault-audit': 'src/components/commander/tournaments/Wave5GovernanceModals.jsx',
  'tournament-master-tour-governance': 'src/components/commander/tournaments/Wave5GovernanceModals.jsx',
  'tournament-pots-last-call': 'src/components/commander/tournaments/Wave5GovernanceModals.jsx',
  'tournament-wave6-series-tools': 'src/components/commander/tournaments/Wave6SeriesToolsModal.jsx',
  'td-tax-forms-5754': 'src/components/commander/td/Wave4TdOperationsPanels.jsx',
  'td-bust-cash-bridge': 'src/components/commander/td/Wave4TdOperationsPanels.jsx',
  'td-wave2-operations-drawer': 'src/components/commander/td/TdWave2OperationsDrawer.jsx',
  'print-station-tournament-slip': 'pages/commander/print-station.js',
  'floor-audit-panel': 'src/components/commander/floor/FloorAuditPanel.jsx',
  'floor-quick-jump': 'src/components/commander/floor/FloorQuickJumpBar.jsx',
  'waitlist-priority': 'src/components/commander/waitlist/WaitlistPriorityDialog.jsx',
  'waitlist-close-game': 'src/components/commander/waitlist/CloseGameDialog.jsx',
  'waitlist-merge-game': 'src/components/commander/waitlist/MergeGameDialog.jsx',
  'waitlist-running-game': 'src/components/commander/waitlist/RunningGameSheet.jsx',
  'waitlist-split-table': 'src/components/commander/waitlist/SplitTableDialog.jsx',
  'waitlist-break-feeder': 'src/components/commander/waitlist/BreakFeederDialog.jsx',
  'seat-waitlist-bridge': 'src/components/commander/tables/SeatWaitlistBridgeModal.jsx',
  'bulk-time-credit': 'src/components/commander/tables/BulkTimeCreditModal.jsx',
  'table-directive-modal': 'src/components/commander/tablets/TableDirectiveModal.jsx',
  'tablet-qr-seat': 'src/components/commander/tablets/TabletQrSeatModal.jsx',
  'tablet-batch-verify': 'src/components/commander/tablets/TabletBatchVerifyModal.jsx',
  'tablet-audit-drawer': 'src/components/commander/tablets/TabletAuditDrawer.jsx',
  'tablet-decision': 'src/components/commander/tablets/DealerTools.jsx',
  'mystery-chest-draw': 'src/components/commander/MysteryChestOverlay.jsx',
  'tablet-player-actions': 'src/components/commander/tablets/TableTabletModals.jsx',
  'tablet-clock': 'src/components/commander/tablets/DealerTools.jsx',
  'clock-rehearsal': 'src/components/commander/displays/ClockRehearsal.jsx',
  'dealer-chip-count': 'src/components/commander/tablets/DealerChipCountModal.jsx',
  'fleet-pairing-qr-sheet': 'src/components/commander/tablets/FleetPairingQrSheetModal.jsx',
  'quick-comp-spend-dialog': 'src/components/commander/comps/QuickCompSpendModal.jsx',
  'signed-promo-pass-dialog': 'src/components/commander/promotions/SignedPromoPassModal.jsx',
  'tablet-quick-pair-modal': 'src/components/commander/tablets/TabletQuickPairModal.jsx',
  'tablet-kiosk-enhancements-modal': 'src/components/commander/tablets/TabletKioskEnhancementsModal.jsx',
  'stream-configure': 'src/components/commander/streaming/StreamConfigureModal.jsx',
  'churn-winback-offer': 'src/components/commander/churn/WinBackOfferDialog.jsx',
  'add-member-modal': 'src/components/commander/members/AddMemberModal.jsx',
  'member-card-preview': 'pages/commander/members/[id].js',
  'member-id-scanner-entry': 'src/components/commander/members/MemberIdScannerModal.jsx',
  'id-match-chooser': 'src/components/commander/members/IdMatchChooserDialog.jsx',
  'members-prefill-qr': 'pages/commander/members.js',
  'promo-dual-custody': 'src/components/commander/promotions/PromoDualCustodyModal.jsx',
  'promo-felt-photo-lightbox': 'src/components/commander/promotions/FeltPhotoLightboxModal.jsx',
  'promo-compliance-settings': 'src/components/commander/promotions/PromotionComplianceSettingsModal.jsx',
  'promo-record-high-hand': 'src/components/commander/promotions/RecordHighHandModal.jsx',
  'tv-diagnostics-drawer': 'src/components/commander/displays/TvDiagnosticsDrawer.jsx',
  'tv-bulk-remove-modal': 'src/components/commander/displays/TvBulkRemoveOfflineModal.jsx',
  'promo-jackpot-payout': 'src/components/commander/promotions/JackpotPayoutModal.jsx',
  'promo-awards-modal': 'src/components/commander/promotions/PromotionAwardsModal.jsx',
  'promo-splash-pot': 'src/components/commander/promotions/PromoQuickModals.jsx',
  'promo-edit-code': 'src/components/commander/promotions/PromoQuickModals.jsx',
  'tax-manual-event': 'pages/commander/reports/tax-compliance.js',
  'export-options': 'pages/commander/exports.js',
  'reputation-review': 'pages/commander/reputation.js',
  'rg-extend-exclusion': 'pages/commander/responsible-gaming.js',
  'rg-lift-exclusion': 'pages/commander/responsible-gaming.js',
  'marketplace-rent-equipment': 'pages/commander/marketplace.js',
  'marketplace-book-dealer': 'pages/commander/marketplace.js',
  'marketplace-list-equipment': 'pages/commander/marketplace.js',
  'room-economics-winback-confirm': 'src/components/commander/analytics/RoomEconomicsWinBackPanel.jsx',
  'close-day-reopen-pin': 'src/components/commander/close-day/ReopenDayDialog.jsx',
  'admin-api-keys': 'pages/commander/admin/index.js',
  'admin-venue-settings': 'pages/commander/admin/index.js',
  'admin-venue-detail': 'pages/commander/admin/index.js',
  'admin-lead-detail': 'pages/commander/admin/leads.js',
  'admin-add-pilot': 'pages/commander/admin/pilots.js',
  'admin-pilot-detail': 'pages/commander/admin/pilots.js',
  'shift-handoff-pin': 'pages/commander/shift-handoff.js',
  'staff-reset-pin': 'pages/commander/staff.js',
  'staff-edit-member': 'pages/commander/staff.js',
  'staff-change-own-pin': 'pages/commander/staff.js',
  'staff-rotate-badge-qr': 'pages/commander/staff.js',
  'staff-page-settings': 'pages/commander/staff.js',
  'incident-form': 'pages/commander/incidents.js',
  'incident-detail': 'pages/commander/incidents.js',
  'membership-create-plan': 'pages/commander/membership-plans.js',
  'membership-auto-renew': 'pages/commander/membership-plans.js',
  'rewards-lobby-poster': 'src/components/commander/members/VenueRewardsModals.jsx',
  'rewards-impact-preview': 'src/components/commander/members/VenueRewardsModals.jsx',
  'member-reward-adjustment': 'src/components/commander/members/VenueRewardsModals.jsx',
  'rewards-rule-history': 'src/components/commander/members/RewardRuleHistoryDrawer.jsx',
  'members-bulk-bonus': 'src/components/commander/members/BulkBonusDialog.jsx',
  'schedule-copy-week': 'pages/commander/schedule.js',
  'schedule-shift-form': 'pages/commander/schedule.js',
  'schedule-broadcast': 'pages/commander/schedule.js',
  'cashier-void-reason': 'src/components/commander/cashier/CashierVoidReasonDialog.jsx',
  'cashier-tournament-cash-out': 'src/components/commander/cashier/CashierTournamentCashOutModal.jsx',
  'cashier-station-check': 'src/components/commander/cashier/CashierStationCheckModal.jsx',
  'cashier-drawers': 'src/components/commander/cashier/CashierDrawersModal.jsx',
  'cashier-cancel-registration': 'src/components/commander/cashier/CashierCancelRegistrationModal.jsx',
  'tournament-payout-payment': 'src/components/commander/tournaments/PayoutPaySheet.jsx',
  'cashier-seat-and-tournament': 'src/components/commander/cashier/CashierSeatAndTournamentModal.jsx',
  'cashier-cage-operation': 'src/components/commander/cashier/CageOperationModal.jsx',
  'cashier-add-time': 'src/components/commander/cashier/CashierAddTimeModal.jsx',
  'cashier-pin-keypad': 'src/components/commander/cashier/CashierSecondaryModals.jsx',
  'cashier-player-search': 'src/components/commander/cashier/CashierSecondaryModals.jsx',
  'cashier-buy-in': 'src/components/commander/cashier/CashierBuyInModal.jsx',
  'cashier-membership': 'src/components/commander/cashier/CashierMembershipModal.jsx',
  'cashier-player-history': 'src/components/commander/cashier/PlayerHistoryModal.jsx',
  'cashier-print-member-card': 'src/components/commander/cashier/PrintMemberCardModal.jsx',
  'cashier-receipt-preview': 'src/components/commander/cashier/ThermalReceiptModal.jsx',
  'cashier-cage-compliance-drawer': 'src/components/commander/cashier/CageComplianceDrawer.jsx',
  'cashier-cage-vault-markers-drawer': 'src/components/commander/cashier/CageVaultMarkersDrawer.jsx',
  'cashier-chip-fill-runner-drawer': 'src/components/commander/cashier/ChipFillRunnerDrawer.jsx',
  'cashier-id-expired-stop': 'src/components/commander/cashier/CashierIdExpiredStopDialog.jsx',
  'promo-id-expired': 'src/components/commander/promotions/PromoIdExpiredModal.jsx',
  'tablet-seat-scan-modal': 'src/components/commander/tablets/TabletSeatScanModal.jsx',
  'dealer-test-scan-modal': 'pages/commander/dealers.js',
  'tv-distance-simulator': 'src/components/commander/displays/TvDistanceSimulatorModal.jsx',
  'tv-wall-templates': 'src/components/commander/displays/TvWallTemplatesModal.jsx',
  'tv-commissioning-wizard': 'src/components/commander/displays/TvCommissioningWizard.jsx',
  'floor-tv-remote-drawer': 'src/components/commander/floor/FloorTvRemoteDrawer.jsx',
  'print-queue-alert-drawer': 'src/components/commander/shared/PrintQueueAlertDrawer.jsx',
  'emergency-floor-packet-dialog': 'src/components/commander/shared/EmergencyFloorPacketModal.jsx',
  'staff-flight-simulator-dialog': 'src/components/commander/staff/StaffFlightSimulatorPanel.jsx',
  'comps-pin-authorize': 'src/components/commander/comps/tabs/CompsModals.jsx',
  'comps-rate-editor': 'src/components/commander/comps/tabs/CompsModals.jsx',
  'high-hands-record-modal': 'src/components/commander/high-hands/HighHandsPayoutModal.jsx',
  'leaderboard-board-form': 'pages/commander/leaderboard-builder.js',
  'calendar-dialog': 'src/components/commander/tournaments/CalendarDialog.jsx',
  'tournament-template-editor': 'pages/commander/tournament-settings.js',
  'tournament-maint-reschedule': 'pages/commander/tournament-maintenance.js',
  'tournament-maint-clone': 'pages/commander/tournament-maintenance.js',
  'td-color-up-apply-confirm': 'pages/commander/td/[tournamentId]/color-up.js',
  'td-dealer-break-confirm': 'pages/commander/td/[tournamentId]/dealers.js',
  'td-payouts-deal-calculator': 'pages/commander/td/[tournamentId]/payouts.js',
  'td-results-export-sheet': 'pages/commander/td/[tournamentId]/results.js',
  'td-table-detail': 'pages/commander/td/[tournamentId]/tables.js',
  'td-balance-moves': 'pages/commander/td/[tournamentId]/tables.js',
  'td-seat-conflict-repair': 'pages/commander/td/[tournamentId]/tables.js',
  'td-seat-draw-results': 'pages/commander/td/[tournamentId]/tables.js',
  'td-break-receipts-summary': 'pages/commander/td/[tournamentId]/tables.js',
  'td-table-confirm-action': 'pages/commander/td/[tournamentId]/tables.js',
  'td-clock-broadcast-message': 'pages/commander/td/[tournamentId]/clock.js',
  'td-clock-end-tournament': 'pages/commander/td/[tournamentId]/clock.js',
  'td-control-activity-log': 'pages/commander/td/[tournamentId]/index.js',
  'td-control-multi-day': 'pages/commander/td/[tournamentId]/index.js',
  'td-control-assign-tables': 'pages/commander/td/[tournamentId]/index.js',
  'td-control-broadcast-message': 'pages/commander/td/[tournamentId]/index.js',
  'td-control-push-alert': 'pages/commander/td/[tournamentId]/index.js',
  'td-control-final-table': 'pages/commander/td/[tournamentId]/index.js',
};

/**
 * Popups that still author their own role="dialog" / <dialog> markup, one
 * entry per file with the number of dialog roots in it. This list may only
 * shrink: migrate a file to SatinDialog, then lower or delete its entry.
 */
export const LEGACY_POPUPS = [
  { id: 'page-dealer-table-number', file: 'pages/commander/dealer/[tableNumber].js', count: 5 },
  { id: 'tablets-dealer-secondary-modals', file: 'src/components/commander/tablets/DealerSecondaryModals.jsx', count: 6 },
  { id: 'page-dealers', file: 'pages/commander/dealers.js', count: 2 },
  { id: 'page-displays-announcements', file: 'pages/commander/displays/announcements.js', count: 1 },
  { id: 'page-floor-calls', file: 'pages/commander/floor-calls.js', count: 2 },
  { id: 'page-index', file: 'pages/commander/index.js', count: 1 },
  { id: 'page-kiosk', file: 'pages/commander/kiosk.js', count: 1 },
  { id: 'page-notifications', file: 'pages/commander/notifications.js', count: 2 },
  { id: 'page-player-table-number', file: 'pages/commander/player/[tableNumber].js', count: 3 },
  { id: 'page-poker-room', file: 'pages/commander/poker-room.js', count: 1 },
  { id: 'page-print-station', file: 'pages/commander/print-station.js', count: 3 },
  { id: 'page-register', file: 'pages/commander/register.js', count: 1 },
  { id: 'page-table-assignments', file: 'pages/commander/table-assignments.js', count: 1 },
  { id: 'page-tablet-table-number', file: 'pages/commander/tablet/[tableNumber].js', count: 1 },
  { id: 'page-time-billing', file: 'pages/commander/time-billing.js', count: 1 },
  { id: 'page-time-clock', file: 'pages/commander/time-clock.js', count: 1 },
  { id: 'page-tournament-settings', file: 'pages/commander/tournament-settings.js', count: 1 },
  { id: 'page-waitlist-desk', file: 'pages/commander/waitlist/desk.js', count: 1 },
  { id: 'conflict-resolution-drawer', file: 'src/components/commander/ConflictResolutionDrawer.jsx', count: 1 },
  { id: 'sandbox-preview-modal', file: 'src/components/commander/SandboxPreviewModal.jsx', count: 1 },
  { id: 'auth-login-auth-modals', file: 'src/components/commander/auth/LoginAuthModals.jsx', count: 1 },
  { id: 'dashboard-dashboard-tools-dialog', file: 'src/components/commander/dashboard/DashboardToolsDialog.jsx', count: 1 },
  { id: 'dashboard-dashboard-upgrade-modal', file: 'src/components/commander/dashboard/DashboardUpgradeModal.jsx', count: 1 },
  { id: 'dealers-toke-pool-modal', file: 'src/components/commander/dealers/TokePoolModal.jsx', count: 1 },
  { id: 'ops-open-room-wizard-modal', file: 'src/components/commander/ops/OpenRoomWizardModal.jsx', count: 1 },
  { id: 'ops-rulebook-lookup-modal', file: 'src/components/commander/ops/RulebookLookupModal.jsx', count: 1 },
  { id: 'promotions-drawing-record-modal', file: 'src/components/commander/promotions/DrawingRecordModal.jsx', count: 1 },
  { id: 'security-second-factor-dialog', file: 'src/components/commander/security/SecondFactorDialog.jsx', count: 1 },
  { id: 'shared-commander-power-host', file: 'src/components/commander/shared/CommanderPowerHost.jsx', count: 2 },
  { id: 'shared-page-help', file: 'src/components/commander/shared/PageHelp.jsx', count: 2 },
  { id: 'tables-add-table-modal', file: 'src/components/commander/tables/AddTableModal.jsx', count: 1 },
  { id: 'tables-private-table-booking-modal', file: 'src/components/commander/tables/PrivateTableBookingModal.jsx', count: 1 },
  { id: 'tables-seat-action-drawer', file: 'src/components/commander/tables/SeatActionDrawer.jsx', count: 1 },
  { id: 'tables-table-rule-tags-drawer', file: 'src/components/commander/tables/TableRuleTagsDrawer.jsx', count: 1 },
  { id: 'tablet-tablet-floor-tools-bar', file: 'src/components/commander/tablet/TabletFloorToolsBar.jsx', count: 1 },
  { id: 'td-flight-merge-modal', file: 'src/components/commander/td/FlightMergeModal.jsx', count: 1 },
  { id: 'tournaments-copy-day-modal', file: 'src/components/commander/tournaments/CopyDayModal.jsx', count: 1 },
  { id: 'tournaments-director-action-sheet', file: 'src/components/commander/tournaments/DirectorActionSheet.jsx', count: 1 },
  { id: 'tournaments-tournament-pro-math-drawer', file: 'src/components/commander/tournaments/TournamentProMathDrawer.jsx', count: 1 },
  { id: 'tournaments-tournament-readiness', file: 'src/components/commander/tournaments/TournamentReadiness.jsx', count: 1 },
  { id: 'tournaments-tournament-schedule-dialog', file: 'src/components/commander/tournaments/TournamentScheduleDialog.jsx', count: 1 },
  { id: 'waitlist-add-player-modal', file: 'src/components/commander/waitlist/AddPlayerModal.jsx', count: 1 },
  { id: 'waitlist-table-change-drawer', file: 'src/components/commander/waitlist/TableChangeDrawer.jsx', count: 1 },
  { id: 'waitlist-waitlist-fairness-drawer', file: 'src/components/commander/waitlist/WaitlistFairnessDrawer.jsx', count: 1 },
  { id: 'waitlist-waitlist-history-drawer', file: 'src/components/commander/waitlist/WaitlistHistoryDrawer.jsx', count: 1 },
  { id: 'waitlist-waitlist-seat-picker', file: 'src/components/commander/waitlist/WaitlistSeatPicker.jsx', count: 1 },
];
