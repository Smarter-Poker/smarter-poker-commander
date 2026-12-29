#!/usr/bin/env node
/**
 * SPANISH COVERAGE FOR STAFF SCREENS (2026-12-11)
 *
 * Staff screens are translated in place (src/lib/commander/staffTranslate.js):
 * a visible string turns Spanish only if the dictionary
 * (src/lib/commander/i18n/staff-es.json) has an entry for it. A string added
 * to a page without an entry silently stays English on a Spanish device.
 *
 * This reads the source of the listed screens with the same parser and the
 * same "is this on screen?" rules as the Title Case scanner
 * (scripts/title-case-scan.mjs) and lists every visible string the translator
 * would leave in English. tests/unit/staffSpanishCoverage.law.test.js fails
 * on any such string for the files in SPANISH_COVERED_FILES.
 *
 * How the translator sees a string decides how it is checked:
 *  - JSX text with values inside ("Showing {n} Of {total}") is separate text
 *    nodes in the page, so each piece is checked on its own.
 *  - A template string (`Download ${name}`) reaches the page as one string,
 *    so it needs a template entry ("Download {{1}}") in the dictionary.
 *
 * Usage:
 *   node scripts/staff-spanish-coverage.mjs            list missing entries
 *   node scripts/staff-spanish-coverage.mjs --json     the same, as JSON
 *   node scripts/staff-spanish-coverage.mjs [files...] other files
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT, astUnits, looksLikeCode, wordCount } from './title-case-scan.mjs';
import { translateString, splitCore } from '../src/lib/commander/staffTranslate.js';

/**
 * Whole folders, so a new window cannot be left off a list (2026-12-18: the
 * list below missed Cashier Drawers and seven older cashier windows).
 */
const everyFileIn = (dir) => readdirSync(join(ROOT, dir), { recursive: true }).map((name) => `${dir}/${name}`.replaceAll('\\', '/'))
  .filter((file) => /\.jsx?$/.test(file)).sort();

/** The screens (and the components only they render) whose every visible string must have Spanish. */
export const SPANISH_COVERED_FILES = [
  'pages/commander/cashier.js',
  ...everyFileIn('pages/commander/cashier'),
  ...everyFileIn('src/components/commander/cashier'),
  'src/lib/commander/stationCheck.js',
  'src/components/commander/displays/DisplayWorkflowTabs.jsx',
  'src/components/commander/displays/CobaltDisplayPreviewTools.jsx',
  'src/components/commander/shared/CobaltWorkspace.jsx',
  'src/components/commander/shared/CobaltToolPalette.jsx',
  'src/components/commander/shared/CobaltToolLink.jsx',
  'src/lib/commander/cobaltWorkspaceNavigation.js',
  'src/lib/commander/cobaltWorkspaceTools.js',
  'src/components/commander/reports/ReportToolCatalog.jsx',
  'src/components/commander/reports/reportTools.js',
  'pages/commander/settings.js',
  'pages/commander/exports.js',
  'pages/commander/downloads.js',
  'pages/commander/reputation.js',
  'pages/commander/reports/index.js',
  'pages/commander/reports/tournament-results.js',
  'pages/commander/reports/daily-summary.js',
  'pages/commander/reports/revenue.js',
  'pages/commander/reports/staff-activity.js',
  'pages/commander/reports/player-activity.js',
  'pages/commander/analytics.js',
  'src/components/commander/analytics/AnalyticsVisuals.jsx',
  'pages/commander/reports/table-utilization.js',
  'pages/commander/reports/waitlist-metrics.js',
  'pages/commander/reports/tax-compliance.js',
  'pages/commander/activity.js',
  'pages/commander/churn-prediction.js',
  'pages/commander/system-info.js',
  'pages/commander/close-day.js',
  'pages/commander/responsible-gaming.js',
  'pages/commander/marketplace.js',
  'src/components/commander/settings/PlanBillingPanel.jsx',
  'src/components/commander/settings/SettingsSecondarySections.jsx',
  'src/components/commander/settings/RetainedSettingsPanel.jsx',
  'src/components/commander/settings/DeskStationsPanel.jsx',
  'src/components/commander/members/VenueRewards.jsx',
  'src/components/commander/members/RewardProgramCustomizer.jsx',
  'src/components/commander/members/QuickRenewPanel.jsx',
  'src/components/commander/members/MemberBundleAddon.jsx',
  'src/components/commander/members/DuplicateMembersPanel.jsx',
  'src/components/commander/security/StaffTwoFactorPanel.jsx',
  'src/components/commander/system/SystemHealthOpsPanel.jsx',
  'src/components/commander/system/SystemDiagnosticsPanels.jsx',
  'src/components/commander/system/SystemInfoDetails.jsx',
  'src/components/commander/reports/ReportFreshnessBar.jsx',
  'src/components/commander/reports/KpiDrillDownDialog.jsx',
  'src/components/commander/reports/ReportPresetsBar.jsx',
  'src/components/commander/reports/GroupComparisonPanel.jsx',
  'src/components/commander/reports/GroupScopeToggle.jsx',
  'src/components/commander/reports/AnomalyRadarPanel.jsx',
  'src/components/commander/reports/ReportEmptyState.jsx',
  'pages/commander/dashboard.js',
  'pages/commander/members.js',
  'pages/commander/incidents.js',
  'pages/commander/staff.js',
  'pages/commander/announcements.js',
  'pages/commander/shift-handoff.js',
  ...everyFileIn('src/components/commander/shift-handoff'),
  'pages/commander/comps.js',
  'pages/commander/waitlist/desk.js',
  'pages/commander/promotions.js',
  'pages/commander/high-hands.js',
  'pages/commander/reports/analytics-daily.js',
  // Promoted from SPANISH_COVERED_WHEN_PRESENT (now present on main)
  'src/components/commander/settings/ScheduledReportsPanel.jsx',
  'src/components/commander/exports/AccountingConnections.jsx',
  'src/components/commander/reports/CurrencyReportsPanel.jsx',
  // Cage Exceptions (2026-12-22): manager section inside Daily Summary.
  'src/components/commander/reports/CageExceptionsSection.jsx',
  // Round 6 (R6-5): 35 operational signed-in staff pages
  'pages/commander/docs/index.js',
  'pages/commander/table-vibes.js',
  'pages/commander/qr-code.js',
  'pages/commander/table/[id].js',
  'pages/commander/arena-ledger.js',
  'pages/commander/tournament-leaderboards.js',
  'pages/commander/docs/troubleshooting.js',
  'pages/commander/tournament-controls.js',
  'pages/commander/tournament-maintenance.js',
  'pages/commander/docs/staff-guide.js',
  'pages/commander/admin/index.js',
  'pages/commander/install.js',
  'pages/commander/admin/leads.js',
  'pages/commander/time-clock.js',
  'pages/commander/docs/manager-guide.js',
  'pages/commander/schedule.js',
  'pages/commander/poker-room.js',
  'pages/commander/admin/pilots.js',
  'pages/commander/member-import.js',
  // Member Import wave 2 (2026-12-28): review, history, safety and launchpad panels.
  ...everyFileIn('src/components/commander/memberImport'),
  'pages/commander/print-station.js',
  'pages/commander/leagues.js',
  'pages/commander/clock-setup.js',
  'pages/commander/game-types.js',
  'pages/commander/membership-plans.js',
  'pages/commander/tournaments/index.js',
  'pages/commander/notifications.js',
  'pages/commander/time-billing.js',
  'pages/commander/dealers.js',
  'pages/commander/dealer-rotation.js',
  'src/components/commander/dealers/PushStringPanel.jsx',
  'src/components/commander/dealers/DealerRotationModals.jsx',
  'pages/commander/streaming.js',
  'pages/commander/room-presets.js',
  'pages/commander/leaderboard-builder.js',
  'pages/commander/tournament-settings.js',
  'pages/commander/tournaments/[id]/settings.js',
  'pages/commander/table-tablets.js',
  'pages/commander/displays/index.js',
  'src/components/commander/displays/LiveTvHome.jsx',
  // Round 6 (R6-5): child panels rendered inside covered staff screens
  'src/components/commander/tablets/FloorReadinessDiagnosticModal.jsx',
  'src/components/commander/promotions/PromotionsLedgerTab.jsx',
  'src/components/commander/promotions/PromotionsNowPanel.jsx',
  'src/components/commander/promotions/DrawingPanel.jsx',
  'src/components/commander/promotions/PromotionComplianceSettingsModal.jsx',
  'src/components/commander/ops/OpenRoomWizardModal.jsx',
  'src/components/commander/analytics/RoomEconomicsWinBackPanel.jsx',
  'src/components/commander/churn/WinBackOfferDialog.jsx',
  'src/components/commander/reports/CloseDayTokePoolCard.jsx',
  'src/components/commander/ops/SystemSecurityOpsPanel.jsx',
  'src/components/commander/DistributionHealthCard.jsx',
  'src/components/commander/reports/FloorShiftReport.jsx',
  'src/components/commander/analytics/MultiVenueRollupPanel.jsx',
  'src/components/commander/analytics/RoomIntelligencePanel.jsx',
  'src/components/commander/system/DeviceActions.jsx',
  'src/components/commander/system/GoLiveReadinessCard.jsx',
  'src/components/commander/system/TestBatchReview.jsx',
  'src/components/commander/ops/CloseoutChecklist.jsx',
  'src/components/commander/SandboxPreviewModal.jsx',
  'src/components/commander/settings/SettingsBillingPanel.jsx',
  'src/components/commander/settings/SettingsMorePanel.jsx',
  'src/components/commander/displays/FireTvProControls.jsx',
  'src/components/commander/displays/ClockDisplayThemes.jsx',
  'src/components/commander/displays/ClockPresetTools.jsx',
  'src/components/commander/displays/ClockRehearsal.jsx',
  'src/components/commander/displays/ClockSchedulePanel.jsx',
  'src/components/commander/displays/ClockScreensStrip.jsx',
  // Clock Builder Phase 6: Build It For Me, accessibility and the builder itself.
  'src/components/commander/displays/ClockBuildForMe.jsx',
  'src/components/commander/displays/ClockAccessibilityFields.jsx',
  'src/components/commander/displays/ClockElementsBuilder.jsx',
  // Moment animations and per-TV clock layouts (2026-12-14).
  'src/components/commander/displays/ClockMomentsFields.jsx',
  'src/components/commander/displays/TvClockLayoutEditor.jsx',
  'vendor/commander-shared/src/components/commander/members/IdCaptureModal.jsx',
  // Phase 5 operational panels & lazy monolith modals (2026-12-27).
  'src/components/commander/system/VenueSnapshotsPanel.jsx',
  'src/components/commander/system/CredentialExpiryRadarCard.jsx',
  'src/components/commander/ops/CloseDayPreflightCard.jsx',
  'src/components/commander/members/MemberWalletAndSeatPrefsModal.jsx',
  'src/components/commander/tables/BatchProvisionTablesModal.jsx',
  'src/components/commander/print/PrintStationSecondaryPanels.jsx',
  'src/components/commander/tablets/DealerTabletSecondaryModals.jsx',
  'src/components/commander/tablets/TableTabletsSecondaryModals.jsx',
  'src/components/commander/tournaments/CombineFlightsModal.jsx',
  'src/components/commander/tournaments/TdClockSecondaryModals.jsx',
  // Phase 6 operational panels and compliance surfaces (2026-12-28).
  'src/components/commander/modals/LawfulErasureModal.jsx',
  'src/components/commander/tournaments/MultiFlightSeriesModal.jsx',
  'src/components/commander/td/ResumeDayModal.jsx',
  'src/components/commander/tables/TableBalanceAdvisorDrawer.jsx',
  'src/components/commander/streaming/RfidIngestConsolePanel.jsx',
  'src/components/commander/system/OfflineOutboxAndPrintBridgePanel.jsx',
  'src/components/commander/tax/Promo1099MiscPanel.jsx',
  'src/components/commander/compliance/RegulatorVerificationPanel.jsx',
  'src/components/commander/shared/NvrCameraBookmarkLink.jsx',
  // Phase 7 full staff page and component directory coverage (2026-12-28).
  'pages/commander/members/[id].js',
  'pages/commander/reports/loss-prevention.js',
  'pages/commander/sar-vault.js',
  'pages/commander/dealer/[tableNumber].js',
  'pages/commander/must-move.js',
  'pages/commander/tablet/[tableNumber].js',
  'pages/commander/dealer-portal.js',
  'pages/commander/switchover.js',
  'pages/commander/floor-calls.js',
  'pages/commander/open-game.js',
  'pages/commander/floor.js',
  'pages/commander/table-assignments.js',
  'pages/commander/kds.js',
  'pages/commander/tables.js',
  'pages/commander/freerolls.js',
  'pages/commander/leagues/print.js',
  // Phase 8 root components and remaining staff/kiosk/enterprise pages (2026-12-28).
  'src/components/commander/HardwareFleetWidget.jsx',
  'src/components/commander/EmergencyPaperSheet.jsx',
  'src/components/commander/FloorPaController.jsx',
  'src/components/commander/ProbeHealthStrip.jsx',
  'src/components/commander/TrainingSimulatorView.jsx',
  'src/components/commander/shared/CommanderRootErrorBoundary.jsx',
  'pages/commander/training-simulator.js',
  'pages/commander/kiosk.js',
  'pages/commander/choose-club.js',
  'pages/commander/enterprise.js',
  'pages/commander/corporate-events.js',
  'pages/commander/corporate-wallboard.js',
  'pages/commander/desk-display.js',
  ...everyFileIn('pages/commander/td/[tournamentId]'),
  ...everyFileIn('src/components/commander/admin'),
  ...everyFileIn('src/components/commander/close-day'),
  ...everyFileIn('src/components/commander/closeday'),
  ...everyFileIn('src/components/commander/compliance'),
  ...everyFileIn('src/components/commander/comps'),
  ...everyFileIn('src/components/commander/dealers'),
  ...everyFileIn('src/components/commander/displays'),
  ...everyFileIn('src/components/commander/exports'),
  ...everyFileIn('src/components/commander/floor'),
  ...everyFileIn('src/components/commander/freerolls'),
  ...everyFileIn('src/components/commander/games'),
  ...everyFileIn('src/components/commander/high-hands'),
  ...everyFileIn('src/components/commander/incidents'),
  ...everyFileIn('src/components/commander/kiosk'),
  ...everyFileIn('src/components/commander/leagues'),
  ...everyFileIn('src/components/commander/members'),
  ...everyFileIn('src/components/commander/modals'),
  ...everyFileIn('src/components/commander/mustmove'),
  ...everyFileIn('src/components/commander/notifications'),
  ...everyFileIn('src/components/commander/ops'),
  ...everyFileIn('src/components/commander/print'),
  ...everyFileIn('src/components/commander/promotions'),
  ...everyFileIn('src/components/commander/qr'),
  ...everyFileIn('src/components/commander/reports'),
  ...everyFileIn('src/components/commander/security'),
  ...everyFileIn('src/components/commander/settings'),
  ...everyFileIn('src/components/commander/staff'),
  ...everyFileIn('src/components/commander/streaming'),
  ...everyFileIn('src/components/commander/system'),
  ...everyFileIn('src/components/commander/system-info'),
  ...everyFileIn('src/components/commander/tables'),
  ...everyFileIn('src/components/commander/tablet'),
  ...everyFileIn('src/components/commander/tablets'),
  ...everyFileIn('src/components/commander/tax'),
  ...everyFileIn('src/components/commander/td'),
  ...everyFileIn('src/components/commander/time'),
  ...everyFileIn('src/components/commander/tournaments'),
  ...everyFileIn('src/components/commander/waitlist'),
  'src/components/commander/FloorRequestsPanel.jsx',
  'src/components/commander/FreerollOpsPanel.jsx',
  'src/components/commander/FreerollEditorModal.jsx',
  'src/components/commander/FreerollPodiumScanner.jsx',
  'src/components/commander/FreerollRoster.jsx',
];

/**
 * Panels other round 3 lanes add to these pages and to Close Day / Daily
 * Summary. Each is checked as soon as it exists on the branch; until then it
 * is skipped. Their Spanish entries are already in the dictionary.
 */
export const SPANISH_COVERED_WHEN_PRESENT = [
  'src/components/commander/settings/ScheduledReportsPanel.jsx',
  'src/components/commander/exports/AccountingConnections.jsx',
  'src/components/commander/reports/CurrencyReportsPanel.jsx',
  'src/components/commander/members/DeskDisplayPairControl.jsx',
  // Tournament Clock Builder Phase 5 (2026-12-13): the clock tiles overlay link builder.
  'src/components/commander/streaming/ClockOverlayLinkPanel.jsx',
  // Tournament Clock Builder Phase 5 (2026-12-13): sponsor scheduling and the Sponsor Report.
  'src/components/commander/displays/TvSponsorManagerPanel.jsx',
  'src/components/commander/displays/SponsorReportPanel.jsx',
];

/**
 * Visible text that is the same in Spanish and so has no entry: product and
 * brand names, file formats and units. Keep this short; a sentence never
 * belongs here.
 */
export const SAME_IN_SPANISH = new Set([
  // Device and browser names on a station's saved check.
  'Mac', 'Edge', 'Chrome', 'Firefox', 'Safari',
  'Club Commander', 'Smarter.Poker', 'Club Arena', 'commander.smarter.poker/tv', 'CSV', 'JSON', 'PDF', 'QuickBooks', 'QuickBooks Online', 'Xero',
  'Hendon Mob', 'macOS', 'Windows', 'Linux', 'iPad', 'iPhone', 'Android', 'Twilio', 'Stripe',
  'NLH', 'PLO', 'PIN', 'SMS', 'URL', 'ID', 'OK', 'Email', 'Logo', 'Online', 'Total', 'Plan', 'Error',
  'Premium', 'Club', 'Pro', 'Enterprise', 'Starter', 'Venmo', 'Zelle', 'Apple', 'Google',
  'Commander', "No Limit Hold'em", 'Pot Limit Omaha', 'Omaha Hi-Lo', "Limit Hold'em",
  'Stud', 'Razz', 'Omaha', 'SHA-256', 'ms',
  'Color', 'Turbo', 'Texas', 'California', 'Nevada', 'Florida', 'Austin', 'Dallas',
  'Jordan', 'Taylor', 'Morgan', 'Reed', 'Sam P',
]);

const TW_CLASS_TOKEN = /^(?:(?:hover|focus|active|disabled|dark|sm|md|lg|xl|2xl):)*(?:bg|text|border|ring|outline|shadow|from|to|via|fill|stroke|divide|accent|decoration|placeholder|caret|p|px|py|pt|pb|pl|pr|m|mx|my|mt|mb|ml|mr|w|h|min-w|max-w|min-h|max-h|gap|space-x|space-y|rounded|font|tracking|leading|opacity|z|grid|flex|col|row|items|justify|self|order|inset|top|right|bottom|left)-(?:[a-z0-9./-]+|\[[^\]]+\](?:\/\d+)?)$/;

const ENTITIES = { '&amp;': '&', '&apos;': "'", '&quot;': '"', '&lt;': '<', '&gt;': '>', '&nbsp;': ' ', '&middot;': '·', '&rsquo;': '’', '&hellip;': '…', '&mdash;': '—', '&ndash;': '–' };
const decode = (s) => String(s).replace(/&[a-z]+;|&#(\d+);/g, (m, n) => (n ? String.fromCharCode(Number(n)) : (ENTITIES[m] ?? m)));
const unescapeJs = (s) => String(s).replace(/\\(u\{?[0-9a-fA-F]+\}?|.)/g, (m, c) => {
  if (c[0] === 'u') return String.fromCodePoint(parseInt(c.replace(/[u{}]/g, ''), 16));
  return { n: '\n', t: '\t', r: '' }[c] ?? c;
});
const tidy = (s) => s.replace(/\s+/g, ' ').trim();

/** True when the translator has nothing to do with this text (no words, a value, a code). */
export function needsNoEntry(text) {
  const t = tidy(text);
  if (!/[A-Za-z]{2}/.test(t)) return true;
  if (SAME_IN_SPANISH.has(t) || SAME_IN_SPANISH.has(splitCore(t).core)) return true;
  if (/^https?:\/\/|^\/[\w/[\]-]*$|^[\w.+-]+@[\w-]+\.[\w.]+$/.test(t)) return true; // url, path, email
  if (/^[a-z0-9_-]+\.(?:png|jpe?g|webp|svg|gif|ico)$/i.test(t)) return true; // static image filename
  if (/^[A-Z0-9_]+$/.test(t) && t.length <= 6) return true; // acronym
  if (/^[A-Z0-9_]{2,6}(?:,\s*[A-Z0-9_]{2,6})+$/.test(t)) return true; // acronym list (e.g. "NLH, PLO")
  if (/^#[0-9a-fA-F]{3,8}$/.test(t)) return true; // hex color literal
  if (t.split(' ').every((tok) => TW_CLASS_TOKEN.test(tok))) return true; // Tailwind utility class list
  if (t.includes('/') && t.split(/\s*\/\s*/).every((p) => SAME_IN_SPANISH.has(p))) return true; // brand list (e.g. "iPad / iPhone")
  return false;
}

/** The template key for a template string: `Download ${name}` -> "Download {{1}}". */
export function templateKey(pieces) {
  let i = 0;
  return tidy(pieces.map((p, n) => (n === 0 ? p : `{{${(i += 1)}}}${p}`)).join(''));
}

/** A value that is a count or an amount: the translator carries a number at either end of a phrase. */
const NUMERIC_EXPR = /(\.length|count|total|num|size|rows|qty|pct|percent|toFixed|toLocaleString|Number\(|formatCurrency|formatMoney|fmt|minutes|hours|days|\bn\b|\bi \+ 1\b|rank|position|version)/i;
/** An element id, a CSS state or a stored value: never shown as words. */
const ID_LIKE = /^[a-z][a-z0-9]*(?:[-_][a-z0-9{}]+)*$|^[a-z][a-z0-9]*-[\w{}-]*$|^-(?:webkit|moz|ms|o)-[a-z0-9-]+$/;

/** Visible strings of one file: [{ file, line, text, template, numeric }] */
export function visibleStrings(rel) {
  const code = readFileSync(join(ROOT, rel), 'utf8');
  const out = [];
  for (const u of astUnits(code, false)) {
    if (u.ctx === 'machine' || u.ctx === 'log') continue;
    const joined = tidy(u.pieces.join(' '));
    if (u.ctx === 'other') {
      // a plain variable or a return: only text shaped like a Title Case label counts
      if (!/^[^A-Za-z]*[A-Z]/.test(joined) || (wordCount(joined) < 2 && !/^[A-Z][a-z]{2,}$/.test(joined)) || looksLikeCode(joined)) continue;
      if (!/^(?:[^a-z\s]\S*|of|or|and|a|an|to|in|on|for|the|at|by)(?:\s+(?:[^a-z\s]\S*|of|or|and|a|an|to|in|on|for|the|at|by))*$/.test(joined)) continue;
    }
    if (looksLikeCode(joined) && u.ctx !== 'ui') continue;
    const isTemplateLiteral = u.pieces.length > 1 && !u.visibleCopy;
    if (isTemplateLiteral) {
      const exprs = u.ranges.slice(0, -1).map((r, i) => code.slice(r[1], u.ranges[i + 1][0]));
      const text = templateKey(u.pieces.map(unescapeJs));
      if (ID_LIKE.test(text)) continue;
      if (/[A-Za-z]{2}/.test(text.replace(/\{\{\d+\}\}/g, ''))) {
        out.push({ file: rel, line: u.line, text, template: true, numeric: exprs.every((e) => NUMERIC_EXPR.test(e)) });
      }
      continue;
    }
    for (const piece of u.pieces) {
      const raw = u.value !== undefined && u.pieces.length === 1 ? u.value : (u.visibleCopy ? decode(piece) : unescapeJs(piece));
      const text = tidy(raw);
      if (text && !ID_LIKE.test(text)) out.push({ file: rel, line: u.line, text, template: false });
    }
  }
  return out;
}

/** True when the translator turns this template's string into Spanish. */
export function templateCovered(s, dict) {
  if (/^https?:\/\/|^\/[\w/[\]-]+(?:\?[^\s]*)?$/.test(s.text)) return true; // route/url template
  const { core } = splitCore(s.text);
  if (typeof dict[core] === 'string' && dict[core]) return true;
  if (/^Bearer \{\{\d+\}\}$/.test(core)) return true; // HTTP Authorization header
  if (/^[a-z0-9_{}-]+\.(?:csv|json|pdf|txt|html|zip)$/i.test(core)) return true; // export filename template
  if (!/[A-Za-z]{2}/.test(core.replace(/\{\{\d+\}\}/g, ''))) return true;
  // a count at the start or end ("{{1}} Rows", "Table {{1}}") is carried by the translator
  if (s.numeric && /^(?:\$?\{\{\d+\}\}[\s:]*)?[^{}]+?(?:[\s:(#-]*\{\{\d+\}\}\)?)?$/.test(core)) {
    return translateString(core.replace(/\{\{\d+\}\}/g, '7'), dict) != null;
  }
  return false;
}

/** Strings the translator would leave English: [{ file, line, text, template }] */
export function missingSpanish(dict, files = [...new Set([...SPANISH_COVERED_FILES, ...SPANISH_COVERED_WHEN_PRESENT.filter((f) => existsSync(join(ROOT, f)))])]) {
  const missing = [];
  const seen = new Set();
  for (const rel of files) {
    for (const s of visibleStrings(rel)) {
      if (s.template) {
        if (templateCovered(s, dict)) continue;
      } else if (needsNoEntry(s.text) || translateString(s.text, dict) != null) {
        continue;
      }
      const key = `${s.text}`;
      if (seen.has(key)) continue;
      seen.add(key);
      missing.push(s);
    }
  }
  return missing;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const args = process.argv.slice(2);
  const json = args.includes('--json');
  const files = args.filter((a) => !a.startsWith('--'));
  const dict = JSON.parse(readFileSync(join(ROOT, 'src/lib/commander/i18n/staff-es.json'), 'utf8'));
  const missing = files.length ? missingSpanish(dict, files) : missingSpanish(dict);
  if (json) console.log(JSON.stringify(missing, null, 2));
  else {
    for (const m of missing) console.log(`${m.file}:${m.line}  ${m.template ? '[template] ' : ''}${m.text}`);
    console.log(`\n${missing.length} visible string(s) with no Spanish entry.`);
  }
  process.exit(missing.length ? 1 : 0);
}
