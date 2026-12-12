/**
 * W-2G thresholds and backup withholding (2026-12-11), checked against the
 * IRS Instructions for Forms W-2G and 5754 (Rev. January 2026) and Treasury
 * REG-113229-25. src/lib/commander/w2gRules.js explains each rule.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import {
  POKER_TOURNAMENT_NET_THRESHOLD, BACKUP_WITHHOLDING_RATE, minimumReportingAmount, reportingThreshold,
  isReportable, backupWithholdingBase, backupWithholdingAmount,
} from '../../src/lib/commander/w2gRules';
import { assessW2G, W2G_NET_THRESHOLD } from '../../src/lib/commander/taxEvents';
import { evaluateW2GTournamentPayout, W2G_NET_WIN_THRESHOLD } from '../../src/lib/commander/complianceGuard';
import { buildTaxPacketSummary, W2G_NET_WIN_THRESHOLD as PACKET_THRESHOLD } from '../../pages/api/reports/tax-packet';

describe('poker tournaments', () => {
  it('report a net of $5,000 or more, the same in every module', () => {
    expect(POKER_TOURNAMENT_NET_THRESHOLD).toBe(5000);
    expect(W2G_NET_THRESHOLD).toBe(5000);
    expect(W2G_NET_WIN_THRESHOLD).toBe(5000);
    expect(PACKET_THRESHOLD).toBe(5000);
    expect(isReportable('tournament_win', 5000, '2026-06-01')).toBe(true);
    expect(isReportable('tournament_win', 4999.99, '2026-06-01')).toBe(false);
    expect(assessW2G({ grossPayout: 5500, totalInvested: 500 }).reportable).toBe(true);
    expect(evaluateW2GTournamentPayout({ grossPayout: 5500, buyIn: 500 }).w2g_required).toBe(true);
  });

  it('keep $5,000 in 2026 and later: the $2,000 minimum is not the poker threshold', () => {
    expect(reportingThreshold('tournament_win', '2026-03-01').amount).toBe(5000);
    expect(reportingThreshold('tournament_win', '2027-03-01').amount).toBe(5000);
    expect(isReportable('tournament_win', 2500, '2026-03-01')).toBe(false);
  });

  it('take backup withholding on the full winnings, not the net', () => {
    expect(BACKUP_WITHHOLDING_RATE).toBe(0.24);
    expect(backupWithholdingBase('tournament_win', 25000, 24450)).toBe(25000);
    expect(backupWithholdingAmount('tournament_win', 25000, 24450)).toBe(6000);
    expect(evaluateW2GTournamentPayout({ grossPayout: 25000, buyIn: 550, tinStatus: 'refused' }).backup_withholding_usd).toBe(6000);
  });

  // r3 sweep 2026-12-11: the payout evaluator assumed "no TIN" when nothing was
  // recorded, so the regulatory packet stated 24% withheld for every winner.
  it('withhold nothing on an unrecorded or furnished TIN, and show what a refusal would take', () => {
    const unrecorded = evaluateW2GTournamentPayout({ grossPayout: 25000, buyIn: 550 });
    expect(unrecorded.tin_status).toBe('unrecorded');
    expect(unrecorded.backup_withholding_usd).toBe(0);
    expect(unrecorded.backup_withholding_rate).toBe(0);
    expect(unrecorded.backup_withholding_if_refused_usd).toBe(6000);
    const onFile = evaluateW2GTournamentPayout({ grossPayout: 25000, buyIn: 550, tinStatus: 'on_file' });
    expect(onFile.tin_status).toBe('on_file');
    expect(onFile.backup_withholding_usd).toBe(0);
    const refused = evaluateW2GTournamentPayout({ grossPayout: 25000, buyIn: 550, tinStatus: 'refused' });
    expect(refused.backup_withholding_rate).toBe(0.24);
    expect(refused.backup_withholding_usd).toBe(6000);
    const belowThreshold = evaluateW2GTournamentPayout({ grossPayout: 3000, buyIn: 100, tinStatus: 'refused' });
    expect(belowThreshold.backup_withholding_usd).toBe(0);
    expect(belowThreshold.backup_withholding_if_refused_usd).toBe(0);
  });
});

describe('room promotions', () => {
  it('use $600 through 2025 and $2,000 for 2026', () => {
    expect(minimumReportingAmount('2025-12-31')).toEqual({ amount: 600, year: 2025, confirmed: true });
    expect(minimumReportingAmount('2026-01-01')).toEqual({ amount: 2000, year: 2026, confirmed: true });
    expect(isReportable('high_hand', 1500, '2025-11-01')).toBe(true);
    expect(isReportable('high_hand', 1500, '2026-11-01')).toBe(false);
    expect(isReportable('bad_beat_jackpot', 2000, '2026-11-01')).toBe(true);
  });

  it('say when a later year has no published figure yet', () => {
    expect(minimumReportingAmount('2027-02-01')).toEqual({ amount: 2000, year: 2027, confirmed: false });
  });

  it('take backup withholding on the net', () => {
    expect(backupWithholdingAmount('high_hand', 2500, 2500)).toBe(600);
  });
});

describe('the tax packet', () => {
  it('flags a 2026 high hand at the 2026 minimum and a tournament at $5,000 net', () => {
    const summary = buildTaxPacketSummary({
      year: 2026,
      taxEvents: [
        { id: 'a', event_type: 'high_hand', event_date: '2026-05-01', gross_amount: 2500, buy_in: 0, net_amount: 2500 },
        { id: 'b', event_type: 'high_hand', event_date: '2026-05-02', gross_amount: 1500, buy_in: 0, net_amount: 1500 },
        { id: 'c', event_type: 'tournament_win', event_date: '2026-05-03', gross_amount: 5500, buy_in: 500, net_amount: 5000 },
        { id: 'd', event_type: 'tournament_win', event_date: '2026-05-04', gross_amount: 4000, buy_in: 0, net_amount: 4000 },
      ],
    });
    expect(summary.w2g_events.map((e) => e.id).sort()).toEqual(['a', 'c']);
    expect(summary.promotion_threshold).toEqual({ amount: 2000, year: 2026, confirmed: true });
  });
});

describe('wiring', () => {
  const w2g = fs.readFileSync('pages/api/tax/w2g.js', 'utf8');
  const highHands = fs.readFileSync('pages/commander/high-hands.js', 'utf8');
  it('the W-2G route takes backup withholding through the shared rule and reads the event type', () => {
    expect(w2g).not.toMatch(/net \* FEDERAL_WITHHOLDING_RATE/);
    expect(w2g).toContain("backupWithholdingAmount(safeType, gross, net)");
    expect(w2g).toContain("select('id, venue_id, player_id, event_type, gross_amount");
  });
  it('the high-hand screen no longer hard-codes $600', () => {
    expect(highHands).not.toMatch(/W2G_THRESHOLD = 600|\(\$600\+\)/);
    expect(highHands).toContain('minimumReportingAmount');
  });
});
