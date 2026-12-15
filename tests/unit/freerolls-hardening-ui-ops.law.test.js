/**
 * Club Commander Free Rolls — UI & Ops Hardening Regression Law Suite
 *
 * Covers all 11 permanent root-cause UI/Ops fixes across:
 *  - src/components/commander/FreerollOpsPanel.jsx
 *  - src/components/commander/FreerollPodiumScanner.jsx
 *  - pages/commander/freerolls.js
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import { migrate } from '../../scripts/smarterdesign-palette.mjs';

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

vi.mock('../../src/lib/commander/commanderFetch', () => ({
  commanderFetch: vi.fn(),
}));

vi.mock('../../src/lib/commander/useCardWedgeScanner', () => ({
  useCardWedgeScanner: vi.fn(),
}));

vi.mock('../../src/lib/commander/freerollExports', () => ({
  printFreerollSeatVoucherThermal: vi.fn(),
  openPrintableChipWorksheet: vi.fn(),
  openOfficialHouseRulesSheet: vi.fn(),
  downloadBrandedFreerollFlyer: vi.fn(),
}));

vi.mock('../../src/lib/commander/useCommanderSync', () => ({
  broadcastChange: vi.fn(),
  useCommanderSync: vi.fn(),
}));

import {
  parseFreerollQrPayload,
  extractAssignedSeat,
} from '../../src/components/commander/FreerollPodiumScanner.jsx';

describe('Free Rolls UI & Ops Hardening — All 11 Root-Cause Fixes', () => {
  it('Fix 1: FreerollOpsPanel handleOpenComplianceUrl uses authenticated commanderFetch, reports errors on !res.ok, downloads CSV via Blob+revoke, and opens HTML via Blob URL', () => {
    const opsSrc = read('src/components/commander/FreerollOpsPanel.jsx');
    const handlerMatch = opsSrc.match(
      /const handleOpenComplianceUrl = async \(url, label\) => \{[\s\S]*?finally \{\s*setBusyAction\(null\);\s*\}\s*\};/
    );
    expect(handlerMatch, 'handleOpenComplianceUrl must be an async authenticated helper').toBeTruthy();
    const fn = handlerMatch[0];

    // Authenticated fetch with x-staff-session via commanderFetch
    expect(fn).toContain('await commanderFetch(url)');
    // Never opens raw unauthenticated API URL directly
    expect(fn).not.toMatch(/window\.open\(\s*url\b/);
    // Error handling on !res.ok without false success toast
    expect(fn).toContain('if (!res || !res.ok)');
    expect(fn).toContain("notify('error', extractError(json");
    // CSV Blob download + object URL cleanup
    expect(fn).toContain("new Blob([text], { type: 'text/csv;charset=utf-8' })");
    expect(fn).toContain('URL.createObjectURL(blob)');
    expect(fn).toContain('link.download = filename');
    expect(fn).toContain('URL.revokeObjectURL(blobUrl)');
    // HTML Blob URL opened in new tab
    expect(fn).toContain("new Blob([text], { type: 'text/html;charset=utf-8' })");
    expect(fn).toContain("window.open(blobUrl, '_blank', 'noopener,noreferrer')");

    // All 5 compliance/toke export endpoints stay wired through handleOpenComplianceUrl
    expect(opsSrc).toContain('/closeout-packet?format=html');
    expect(opsSrc).toContain('/closeout-packet?format=iris_csv');
    expect(opsSrc).toContain('/closeout-packet?format=tax_form_html&winner_index=0');
    expect(opsSrc).toContain('/toke-report?format=html');
    expect(opsSrc).toContain('/toke-report?format=csv');
  });

  it('Fix 2: pages/commander/freerolls.js onHardwareScan resolves qualification_id, aborts with error if not on roster, and sends PATCH (never POST)', () => {
    const pageSrc = read('pages/commander/freerolls.js');
    const scanBlock = pageSrc.match(
      /const onHardwareScan = async \(event\) => \{[\s\S]*?window\.addEventListener\(HARDWARE_SCAN_EVENT, onHardwareScan\)/
    );
    expect(scanBlock, 'onHardwareScan listener must exist').toBeTruthy();
    const block = scanBlock[0];

    expect(block).toContain('qualifications[targetFr.id]');
    expect(block).toContain('/api/commander/freerolls/${encodeURIComponent(targetFr.id)}/qualifications');
    expect(block).toContain('member.user_id');
    expect(block).toContain('member.id');
    expect(block).toContain('if (!matchedQual?.id)');
    expect(block).toContain('Is Not On The Roster For');

    const checkInCall = block.match(/const checkRes = await commanderFetch\([\s\S]*?\);/);
    expect(checkInCall, 'checkRes commanderFetch call must exist').toBeTruthy();
    expect(checkInCall[0]).toContain("method: 'PATCH'");
    expect(checkInCall[0]).not.toContain("method: 'POST'");
    expect(checkInCall[0]).toContain("action: 'kiosk_check_in'");
    expect(checkInCall[0]).toContain('qualification_id: matchedQual.id');
  });

  it('Fix 3: pages/commander/freerolls.js auto-expands ?freeroll_id= deep link and fetches qualifications', () => {
    const pageSrc = read('pages/commander/freerolls.js');
    const deepLinkEffect = pageSrc.match(
      /useEffect\(\(\) => \{\s*if \(!router\.isReady\) return;[\s\S]*?\[router\.isReady, router\.query\.freeroll_id, freerolls, fetchQualifications\]\);/
    );
    expect(
      deepLinkEffect,
      'Deep-link useEffect on [router.isReady, router.query.freeroll_id, freerolls, fetchQualifications] must exist'
    ).toBeTruthy();
    expect(deepLinkEffect[0]).toContain('setExpandedId(match.id)');
    expect(deepLinkEffect[0]).toContain('fetchQualifications(match.id)');
  });

  it('Fix 4a: FreerollPodiumScanner exports parseFreerollQrPayload, rejects wrong-event QR passes, and matches playerId', () => {
    // Live unit checks on exported parseFreerollQrPayload
    expect(parseFreerollQrPayload('FREEROLL:fr-001:player-42')).toEqual({
      freerollId: 'fr-001',
      playerId: 'player-42',
      raw: 'FREEROLL:fr-001:player-42',
    });
    expect(parseFreerollQrPayload('freeroll:fr-999')).toEqual({
      freerollId: 'fr-999',
      playerId: null,
      raw: 'freeroll:fr-999',
    });
    expect(parseFreerollQrPayload('  FREEROLL:abc-123:usr-789  ')).toEqual({
      freerollId: 'abc-123',
      playerId: 'usr-789',
      raw: 'FREEROLL:abc-123:usr-789',
    });
    expect(parseFreerollQrPayload('MEMBER-12345')).toBeNull();
    expect(parseFreerollQrPayload('')).toBeNull();

    // Wiring checks in FreerollPodiumScanner.jsx
    const scannerSrc = read('src/components/commander/FreerollPodiumScanner.jsx');
    expect(scannerSrc).toContain('const qrPayload = parseFreerollQrPayload(scannedVal)');
    expect(scannerSrc).toContain('String(qrPayload.freerollId) !== String(freeroll.id)');
    expect(scannerSrc).toContain('QR Pass Is For A Different Free Roll');
    expect(scannerSrc).toContain('String(r.player_id) === String(playerToken)');
    expect(scannerSrc).toContain('String(r.id) === String(playerToken)');
    expect(scannerSrc).toContain('const lookupToken = qrPayload?.playerId || scannedVal');
  });

  it('Fix 4b: FreerollPodiumScanner extractAssignedSeat detects print_job_id to prevent duplicate Star CloudPRNT /print-slip calls', () => {
    expect(
      extractAssignedSeat(
        {
          success: true,
          data: {
            print_job_id: 'cp-job-777',
            seat_assignment: { table_number: 4, seat_number: 2 },
          },
        },
        null
      )
    ).toEqual({ tableNumber: 4, seatNumber: 2, cloudPrntQueued: true });

    expect(extractAssignedSeat({ success: true, print_job_id: 'cp-job-888' }, null).cloudPrntQueued).toBe(true);
    expect(
      extractAssignedSeat({ success: true, data: { seat_assignment: { print_job_id: 'cp-9' } } }, null)
        .cloudPrntQueued
    ).toBe(true);
    expect(
      extractAssignedSeat({ success: true, data: { cloudprnt_queued: true } }, null).cloudPrntQueued
    ).toBe(true);
    expect(
      extractAssignedSeat({ success: true, data: { seat_assignment: { table_number: 1, seat_number: 1 } } }, null)
        .cloudPrntQueued
    ).toBe(false);

    // Confirm handleExpressCheckIn skips /print-slip when cloudPrntQueued is true
    const scannerSrc = read('src/components/commander/FreerollPodiumScanner.jsx');
    expect(scannerSrc).toContain('let cloudSent = cloudPrntQueued;');
    expect(scannerSrc).toContain('if (silentCloudPrnt && !cloudSent)');
  });

  it('Fix 5: FreerollOpsPanel hydrates activeCallup from alternate_call_state and reads alternate_call_state / d.called on call & expire', () => {
    const opsSrc = read('src/components/commander/FreerollOpsPanel.jsx');
    expect(opsSrc).toContain('freeroll?.alternate_call_state?.active ? freeroll.alternate_call_state : null');
    expect(opsSrc).toContain('(d.alternate_call_state?.active ? d.alternate_call_state : null)');

    const callNextMatch = opsSrc.match(/const handleCallNextAlternate = async \(\) => \{[\s\S]*?\n  \};/);
    expect(callNextMatch).toBeTruthy();
    expect(callNextMatch[0]).toContain('d.alternate_call_state?.active ? d.alternate_call_state : null');
    expect(callNextMatch[0]).toContain('d.called');

    const expireMatch = opsSrc.match(/const handleExpireCalledAlternate = async \(\) => \{[\s\S]*?\n  \};/);
    expect(expireMatch).toBeTruthy();
    expect(expireMatch[0]).toContain('d.alternate_call_state?.active ? d.alternate_call_state : null');
    expect(expireMatch[0]).toContain('d.called');
  });

  it('Fix 6: FreerollOpsPanel Dry-Run Simulator reads staffing_forecast.tablesNeeded, dealersRecommended, and payout_breakdown', () => {
    const opsSrc = read('src/components/commander/FreerollOpsPanel.jsx');
    expect(opsSrc).toContain('dryRunResult.staffing_forecast?.tablesNeeded ?? dryRunResult.tables_needed ?? 0');
    expect(opsSrc).toContain('dryRunResult.staffing_forecast?.dealersRecommended');
    expect(opsSrc).toContain('dryRunResult.payout_breakdown || dryRunResult.payout_splits || dryRunResult.payouts');
  });

  it('Fix 7: FreerollOpsPanel Historical Turnout & Threshold Optimizer reads calibration.overall_show_rate_pct and projected_* keys', () => {
    const opsSrc = read('src/components/commander/FreerollOpsPanel.jsx');
    expect(opsSrc).toContain('optimizerData.calibration?.overall_show_rate_pct');
    expect(opsSrc).toContain('sc.projected_tables_needed ?? sc.projected_tables');
    expect(opsSrc).toContain('sc.projected_expected_turnout');
    expect(opsSrc).toContain('sc.projected_roi_ratio ?? sc.roi_ratio');
  });

  it('Fix 8: FreerollOpsPanel Enterprise Network ROI Rollup maps exact enterprise-roi.js keys in totals and per-club rows', () => {
    const opsSrc = read('src/components/commander/FreerollOpsPanel.jsx');
    // Network totals
    expect(opsSrc).toContain('t.total_qualifying_cash_hours');
    expect(opsSrc).toContain('t.net_house_promo_spend');
    expect(opsSrc).toContain('t.dealer_addon_revenue');
    expect(opsSrc).toContain('t.estimated_incremental_room_revenue');
    expect(opsSrc).toContain('t.net_roi_ratio');
    // Per-club rows
    expect(opsSrc).toContain('club.total_qualifying_cash_hours');
    expect(opsSrc).toContain('club.net_house_promo_spend');
    expect(opsSrc).toContain('club.dealer_addon_revenue');
    expect(opsSrc).toContain('club.estimated_incremental_room_revenue');
    expect(opsSrc).toContain('club.net_roi_ratio');
  });

  it('Fix 9: FreerollOpsPanel initializes winnerRecap from freeroll.winner_recap_payload and reads d.winner_recap_payload', () => {
    const opsSrc = read('src/components/commander/FreerollOpsPanel.jsx');
    expect(opsSrc).toContain('useState(() => freeroll?.winner_recap_payload || null)');
    expect(opsSrc).toContain('setWinnerRecap(d.winner_recap_payload || d.recap || d.winner_recap || d)');
  });

  it('Fix 10: FreerollOpsPanel wires SatinButton controls for link_promo_fund and advance_feeder_seats', () => {
    const opsSrc = read('src/components/commander/FreerollOpsPanel.jsx');
    expect(opsSrc).toContain("runOperation('link_promo_fund'");
    expect(opsSrc).toContain("runOperation('advance_feeder_seats'");
    expect(opsSrc).toContain('data-testid="link-promo-fund-btn"');
    expect(opsSrc).toContain('data-testid="advance-feeder-seats-btn"');
    expect(opsSrc).toContain('Link Promo Fund');
    expect(opsSrc).toContain('Advance Feeder Seats');
  });

  it('Design & Safety Law: owned UI files obey #SMARTERDESIGN palette, zero native alerts, and zero em-dashes', () => {
    for (const rel of [
      'src/components/commander/FreerollOpsPanel.jsx',
      'src/components/commander/FreerollPodiumScanner.jsx',
      'pages/commander/freerolls.js',
    ]) {
      const src = read(rel);
      expect(src, `${rel} must pass smarterdesign-palette.mjs`).toBe(migrate(src));
      expect(src).not.toMatch(/\bwindow\.(alert|confirm)\s*\(/);
      expect(src).not.toContain('\u2014');
    }
  });
});
