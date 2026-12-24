/**
 * Regression & law guards for Club Commander strictly safe surgical fixes
 * (Tiers A, B, and C — secondary deep-dive sweep).
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { summarizeTableTimeAlerts } from '../../src/lib/commander/timeAlertEngine';
import { DISPLAY_SCREENS } from '../../src/lib/commander/displayRegistration';
import { readCashierWindow } from './helpers/cashierSource.js';

const ROOT = path.resolve(__dirname, '../..');
const readSrc = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('Tier A — Isolated crashes and broken wiring regressions', () => {
  it('SeatActionDrawer invokes all React hooks BEFORE any early return (no React #310 crash)', () => {
    const src = readSrc('src/components/commander/tables/SeatActionDrawer.jsx');
    const earlyReturnIdx = src.indexOf('if (!open || !table || !seatNumber) return null;');
    expect(earlyReturnIdx).toBeGreaterThan(-1);
    const afterReturn = src.slice(earlyReturnIdx);
    expect(afterReturn).not.toMatch(/\buse(?:State|Effect|LayoutEffect|Callback|Memo|Ref)\s*\(/);
  });

  it('Manager Admin Guide computes currentIndex against filteredSections (not GUIDE_SECTIONS)', () => {
    const src = readSrc('pages/commander/docs/manager-guide.js');
    expect(src).toContain('filteredSections.findIndex((s) => s.id === displayedSection.id)');
    expect(src).not.toContain('GUIDE_SECTIONS.findIndex(');
  });

  it('TableRuleTagsDrawer and KioskTournamentPanel safely extract error strings and catch network errors', () => {
    const tagsSrc = readSrc('src/components/commander/tables/TableRuleTagsDrawer.jsx');
    expect(tagsSrc).toContain('extractDrawerError');
    expect(tagsSrc).toContain("broadcastChange('tables')");
    expect(tagsSrc).not.toContain("setStatusMsg(json?.error ||");
    expect((tagsSrc.match(/\}\s*catch\s*\{/g) || []).length).toBeGreaterThanOrEqual(2);

    const kioskSrc = readSrc('src/components/commander/kiosk/KioskTournamentPanel.jsx');
    expect(kioskSrc).toContain('extractKioskError');
    expect(kioskSrc).not.toContain("setError(json?.error ||");
    expect((kioskSrc.match(/\}\s*catch\s*\{/g) || []).length).toBeGreaterThanOrEqual(2);
  });

  it('Cashier keyboard shortcut O sets valid mode cash_out (not cashout)', () => {
    const src = readCashierWindow('page');
    expect(src).toContain("setCageOpMode('cash_out')");
    expect(src).not.toContain("setCageOpMode('cashout')");
  });

  it('timeAlertEngine and TabletFloorToolsBar support tablet-data session_id rows', () => {
    const now = Date.now();
    const res = summarizeTableTimeAlerts(
      [{
        session_id: 'sess-abc-123',
        seat_number: 4,
        player_name: 'Alice',
        started_at: new Date(now - 57 * 60000).toISOString(),
        time_allocated_minutes: 60,
      }],
      now
    );
    expect(res.total_attention).toBe(1);
    expect(res.alerts[0].session_id).toBe('sess-abc-123');

    const barSrc = readSrc('src/components/commander/tablet/TabletFloorToolsBar.jsx');
    expect(barSrc).toContain('s?.session_id || s?.id');
    expect(barSrc).not.toContain("String(s.id || '')");
  });

  it('floor-wallboard is registered in DISPLAY_SCREENS and useDisplayHeartbeat SCREEN_TO_PATH', () => {
    expect(DISPLAY_SCREENS).toContain('floor-wallboard');
    const hbSrc = readSrc('src/hooks/useDisplayHeartbeat.js');
    expect(hbSrc).toContain("'floor-wallboard': '/commander/displays/floor-wallboard'");
  });

  it('CommanderPowerHost Cmd+K catalog does not point to 404 /commander/tournament-templates', () => {
    const src = readSrc('src/components/commander/shared/CommanderPowerHost.jsx');
    expect(src).not.toContain("'/commander/tournament-templates'");
    expect(src).toContain("'/commander/tournament-maintenance'");
    expect(src).toContain("'/commander/tournament-settings'");
  });

  it('tables.js and floor.js match missingFeeds case-insensitively', () => {
    const tablesSrc = readSrc('pages/commander/tables.js');
    expect(tablesSrc).not.toContain("missingFeeds.includes('seat sessions')");
    expect(tablesSrc).not.toContain("missingFeeds.includes('dealer assignments')");
    expect(tablesSrc).toContain("toLowerCase() === 'seat sessions'");
    expect(tablesSrc).toContain("toLowerCase() === 'dealer assignments'");

    const floorSrc = readSrc('pages/commander/floor.js');
    expect(floorSrc).not.toContain("missingFeeds.includes('seat sessions')");
    expect(floorSrc).not.toContain("missingFeeds.includes('dealers')");
    expect(floorSrc).toContain("toLowerCase() === 'seat sessions'");
    expect(floorSrc).toContain("toLowerCase() === 'dealers'");
  });

  it('displays/tables.js checks actual staff properties instead of truthy empty object {}', () => {
    const src = readSrc('pages/commander/displays/tables.js');
    expect(src).not.toContain('setHasStaffSession(Boolean(staff))');
    expect(src).toContain('staff.id || staff.venue_id || staff.role');
  });

  it('dealer-rotation.js executeSwapRelief checks push success and passes post-push expected state', () => {
    const src = readSrc('pages/commander/dealer-rotation.js');
    expect(src).toContain("const pushed = await callAction('push', relief.dealer_id, tableObj.id);");
    expect(src).toContain('if (!pushed) return;');
    expect(src).toContain("expected_status: 'available'");
  });
});

describe('Tier B — Contrast, Satin props, stuck spinners, deep links, and print fallback', () => {
  it('CashierPinSubmitButton uses dark cobalt #0C55C0 (not near-white #F2F7FF) under white text', () => {
    const src = readSrc('src/components/commander/cashier/CashierSecondaryModals.jsx');
    expect(src).not.toMatch(/color\s*=\s*['"]#F2F7FF['"]/);
    expect(src).toContain("color = '#0C55C0'");
  });

  it('install.js iPad tab uses primary variant with white text when active', () => {
    const src = readSrc('pages/commander/install.js');
    expect(src).toContain("variant={tab === 'ipad' ? 'primary' : 'secondary'}");
    expect(src).not.toContain("tab === 'ipad'\n                  ? 'text-black shadow-lg'");
  });

  it('schedule.js and members/[id].js use valid SatinButton/SatinChip/SatinDialog props', () => {
    const schedSrc = readSrc('pages/commander/schedule.js');
    expect(schedSrc).not.toMatch(/<SatinButton[^>]*\btone=/);
    expect(schedSrc).not.toMatch(/<SatinChip[^>]*\bactive=/);
    expect(schedSrc).not.toMatch(/<SatinDialog[^>]*\bmaxWidth=/);

    const memberSrc = readSrc('pages/commander/members/[id].js');
    expect(memberSrc).not.toMatch(/<SatinChip[^>]*\bactive=/);
    expect(memberSrc).not.toMatch(/<SatinButton[^>]*\btone="secondary"/);
  });

  it('staff-activity.js and analytics-daily.js clear loading on empty/reversed custom dates', () => {
    const staffSrc = readSrc('pages/commander/reports/staff-activity.js');
    expect(staffSrc).toContain('if (!venueId || !isDateKey(shiftStart) || !isDateKey(shiftEnd)) {\n      setShiftLoading(false);');
    expect(staffSrc).toContain("setShiftError('Start Date Must Be On Or Before End Date');\n      setShiftLoading(false);");

    const dailySrc = readSrc('pages/commander/reports/analytics-daily.js');
    expect(dailySrc).toContain('if (!isDateKey(startDate) || !isDateKey(endDate)) {\n      setLoading(false);');
    expect(dailySrc).toContain('if (startDate > endDate)');
  });

  it('settings.js honors ?tab=subscription and #plan-billing deep links', () => {
    const src = readSrc('pages/commander/settings.js');
    expect(src).toContain("v === 'plan-billing' || v === 'subscription'");
    expect(src).toContain("params.get('tab')");
  });

  it('open-game.js initializes parentGameId when deep-linked with must_move=1', () => {
    const src = readSrc('pages/commander/open-game.js');
    expect(src).toContain('if (defaultParent?.id) setParentGameId(defaultParent.id);');
  });

  it('ChipFillRunnerDrawer prints complete cage slips through the thermal receipt renderer', () => {
    const src = readSrc('src/components/commander/cashier/ChipFillRunnerDrawer.jsx');
    expect(src).toContain('html: buildCashierReceiptHtml(receiptConfig)');
    expect(src).toContain('thermalReceipts: [receiptConfig]');
    expect(src).toContain('...buildFillReceiptConfig(');
    const payload = readSrc('src/components/commander/cashier/chipFillReceipt.js');
    expect(payload).toContain("label: 'Ticket'");
    expect(payload).toContain('total: formatCurrency(ticket.amount || 0)');
    expect(payload).toContain('Cage Sig:');
    expect(payload).toContain('Floor / Dealer Sig:');
    expect(src).not.toContain('openPrintReport(');
  });

  it('register.js Privacy Policy links point to https://smarter.poker/privacy (not /terms)', () => {
    const src = readSrc('pages/commander/register.js');
    expect(src).not.toMatch(/href="https:\/\/smarter\.poker\/terms"[^>]*>\s*Privacy Policy/);
    expect((src.match(/href="https:\/\/smarter\.poker\/privacy"/g) || []).length).toBeGreaterThanOrEqual(2);
  });
});

describe('Tier C — Safe AbortError and premature empty-state flash guards', () => {
  const abortGuardedFiles = [
    'pages/commander/members/[id].js',
    'pages/commander/membership-plans.js',
    'pages/commander/incidents.js',
    'pages/commander/announcements.js',
    'src/components/commander/members/PlayerAiInsightsCard.jsx',
    'src/components/commander/members/LoyaltyWalletPassCard.jsx',
    'pages/commander/td/[tournamentId]/chips.js',
    'pages/commander/td/[tournamentId]/color-up.js',
    'pages/commander/td/[tournamentId]/dealers.js',
    'pages/commander/td/[tournamentId]/index.js',
    'pages/commander/td/[tournamentId]/payouts.js',
    'pages/commander/td/[tournamentId]/register.js',
    'pages/commander/td/[tournamentId]/results.js',
    'pages/commander/tournaments/[id]/public.js',
    'pages/commander/clock-setup.js',
    'pages/commander/leaderboard-builder.js',
    'pages/commander/displays/combined.js',
    'pages/commander/displays/dealers.js',
    'pages/commander/displays/embed.js',
    'pages/commander/displays/leaderboard.js',
    'pages/commander/displays/promotions.js',
  ];

  it('guards finally loading clears against signal.aborted across all 21 affected files', () => {
    for (const rel of abortGuardedFiles) {
      const src = readSrc(rel);
      expect(src, `${rel} must guard loading clear with !signal?.aborted`).toContain('!signal?.aborted');
    }
    const promoSrc = readSrc('pages/commander/displays/promotions.js');
    expect(promoSrc).toContain('if (signal?.aborted) return;');
  });

  it('comps.js, time-clock.js, and StreamHealthPanel.jsx avoid premature zero/empty/lock flashes', () => {
    const compsSrc = readSrc('pages/commander/comps.js');
    expect(compsSrc).toContain('useIsomorphicLayoutEffect');
    expect(compsSrc).toContain('const [loading, setLoading] = useState(true);');

    const tcSrc = readSrc('pages/commander/time-clock.js');
    expect(tcSrc).toContain("loading && entries.length === 0 ? '--'");

    const streamSrc = readSrc('src/components/commander/streaming/StreamHealthPanel.jsx');
    expect(streamSrc).toContain('useState(Boolean(venueId))');
    expect(streamSrc).toContain("loading && !health ? 'Checking...'");
  });
});
