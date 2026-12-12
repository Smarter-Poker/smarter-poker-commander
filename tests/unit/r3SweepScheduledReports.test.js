/**
 * r3 sweep (2026-12-11, after #375): the scheduled owner report email read
 * cash, comps and tax events with one .limit(5000) request each. PostgREST
 * returns at most 1,000 rows, so a busy day's emailed Daily Summary showed
 * part of the day's money.
 */
import { describe, expect, it } from 'vitest';
import { createMaxRowsSupabase } from '../helpers/maxRowsSupabaseFake';
import { readScheduledSections, scheduledPeriod } from '../../src/lib/commander/scheduledReports';

describe('scheduled Daily Summary email', () => {
  it('totals all 1,500 buy-ins and 1,200 comps of the day', async () => {
    const cash = [];
    for (let i = 1; i <= 1500; i += 1) cash.push({ id: i, venue_id: 7, type: 'buy_in', amount: 10, voided_at: null, created_at: '2026-12-10T18:00:00.000Z' });
    const comps = [];
    for (let i = 1; i <= 1200; i += 1) comps.push({ id: i, venue_id: 7, type: 'award', amount: 1, created_at: '2026-12-10T18:00:00.000Z' });
    const sb = createMaxRowsSupabase({ commander_cash_transactions: cash, commander_member_comp_log: comps });
    const sections = await readScheduledSections(sb, 7, ['daily_summary'], scheduledPeriod('daily', { closedKey: '2026-12-10' }), 'America/Chicago', 0);
    const figures = sections[0].figures;
    expect(figures.find((f) => f.label === 'Buy-Ins And Add-Ons').current).toBe(15000);
    expect(figures.find((f) => f.label === 'Comps Issued (Net)').current).toBe(1200);
  });
});
