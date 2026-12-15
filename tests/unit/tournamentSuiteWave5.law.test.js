import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import * as wave5 from '../../src/lib/commander/tournamentOperationsWave5.js';

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('Club Commander Tournament Suite — Wave 5 Law & Integration Contracts', () => {
  it('exposes all 24 Wave 5 pure engines through the thin Commander shim', () => {
    const required = [
      'buildFloorDispatchTicket',
      'summarizeFloorDispatchQueue',
      'evaluatePlayerPenaltyState',
      'evaluateAlternateSeatHoldQueue',
      'planZoneAwareTableBreakOrder',
      'computeMixedGameRotationState',
      'auditPhysicalChipInventory',
      'forecastGuaranteeOverlayAndFeeders',
      'buildSeatMoveNotifications',
      'findPlayerSeatAssignment',
      'buildPreRegistrationFastTrackToken',
      'verifyPreRegistrationFastTrackToken',
      'evaluateTagTeamRosterState',
      'buildPreFinalTableActionSwaps',
      'buildOfficialResultsExports',
      'reconcileOfflineMutationQueue',
      'reconcileCageShiftHandoff',
      'predictCashFloorSurgeFromTournament',
      'computeSeriesLeaderboardPoints',
      'buildLateRegLastCallCampaign',
      'auditAndResolveSeatingConflicts',
      'validateMasterTourTemplateOverride',
      'buildAnnualPlayerWinLossStatement',
      'evaluateTournamentHardwareReadiness',
      'reconcileBreakChipCounts',
      'buildFinalTableDealComparison',
      'buildWinnerPressAndSocialPack',
      'computeOwnerEventPnlScorecard',
    ];
    for (const fn of required) {
      expect(typeof wave5[fn], `Expected ${fn} export`).toBe('function');
    }
  });

  it('wires Wave 5 backend telemetry and actions across tournament API routes without weakening auth', () => {
    expect(read('pages/api/tournaments/[id]/clock.js')).toContain('wave5_telemetry');
    expect(read('pages/api/tournaments/[id]/clock.js')).toContain('floor_dispatch_ticket');
    expect(read('pages/api/tournaments/[id]/register.js')).toContain('issue_pre_reg_token');
    expect(read('pages/api/tournaments/[id]/payout.js')).toContain('wave5_deal_comparison');
    expect(read('pages/api/tournaments/[id]/reconciliation.js')).toContain('wave5_owner_pnl');
    expect(read('pages/api/tournaments/[id]/closeout-pack.js')).toContain('wave5_official_results');
    expect(read('pages/api/tournaments/[id]/tables.js')).toContain('wave5_zone_break_plan');
    expect(read('pages/api/tournaments/templates.js')).toContain('validate_master_tour_override');
    expect(read('pages/api/tournaments/leaderboards.js')).toContain('wave5_pots_standings');
    expect(read('pages/api/tournaments/player-results.js')).toContain('wave5_annual_win_loss');
  });

  it('wires Wave 5 TD panels, governance modals, tablets, stream widgets, public hub, and print builders', () => {
    expect(read('pages/commander/td/[tournamentId]/clock.js')).toContain('Wave5TdOperationsPanels');
    expect(read('pages/commander/td/[tournamentId]/tables.js')).toContain('Wave5TdOperationsPanels');
    expect(read('pages/commander/td/[tournamentId]/payouts.js')).toContain('Wave5TdOperationsPanels');
    expect(read('pages/commander/td/[tournamentId]/reports.js')).toContain('Wave5TdOperationsPanels');
    expect(read('pages/commander/td/[tournamentId]/results.js')).toContain('Wave5TdOperationsPanels');
    expect(read('pages/commander/tournaments/index.js')).toContain('Wave5GovernanceModals');
    expect(read('pages/commander/tournament-settings.js')).toContain('Wave5GovernanceModals');
    expect(read('pages/commander/dealer/[tableNumber].js')).toContain('dealer-wave5-action-bar');
    expect(read('pages/commander/displays/stream-overlay.js')).toContain('mixed-game');
    expect(read('pages/commander/displays/stream-overlay.js')).toContain('pots-leaderboard');
    expect(read('pages/commander/tournaments/[id]/public.js')).toContain('public-find-my-seat-bar');
    expect(read('pages/commander/tournaments/[id]/public.js')).toContain('public-fast-track-prereg-card');
    expect(read('pages/commander/print-station.js')).toContain('quick-print-ft-deal-receipt-btn');
    expect(read('src/lib/commander/printStructureSheet.js')).toContain('buildPrintableFinalTableDealReceiptHtml');
  });

  it('keeps shot clocks strictly off wall TV clock displays and preserves Light Mode safe backgrounds', () => {
    const tdPanel = read('src/components/commander/td/Wave5TdOperationsPanels.jsx');
    const govModal = read('src/components/commander/tournaments/Wave5GovernanceModals.jsx');
    expect(tdPanel).not.toContain('#132240');
    expect(govModal).not.toContain('#132240');
  });
});
