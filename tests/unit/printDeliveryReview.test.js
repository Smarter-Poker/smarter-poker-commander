import { describe, expect, it } from 'vitest';
import { getRecoverablePrintCopy, makePrintDeliveryReview, PREPARED_PRINT_COPY } from '../../src/lib/commander/printDeliveryReview';
import { buildJobHtml, buildSeatChangeCardsHtml, buildThermalReceiptsForJob } from '../../src/lib/commander/receiptTemplates';

describe('durable print delivery review', () => {
  const copies = ['CUSTOMER COPY', 'DEALER COPY', 'CASINO COPY'].map((copyLabel) => ({
    title: 'Buy-In',
    copyLabel,
    total: '$205.00',
    venueName: 'Sample Club',
    venueLogoUrl: '/club-logo.png',
    lines: [{ label: 'Transaction', value: 'source-id' }],
  }));

  it('preserves the exact ordered source and never recovers a copy already sent', () => {
    const review = makePrintDeliveryReview(copies, 1, true, 'cage');
    expect(review.copies.map(({ state }) => state)).toEqual(['sent', 'unknown', 'unsent']);
    expect(getRecoverablePrintCopy(review, 0, true)).toBeNull();
    expect(getRecoverablePrintCopy(review, 1, false)).toBeNull();
    expect(getRecoverablePrintCopy(review, 1, true)).toEqual({
      ...copies[1], receipt_kind: PREPARED_PRINT_COPY, isReprint: true,
    });
    expect(getRecoverablePrintCopy(review, 2, false)).toEqual({
      ...copies[2], receipt_kind: PREPARED_PRINT_COPY, isReprint: false,
    });
  });

  it('renders only the chosen recovery copy and keeps the original amount, logo, and reference', () => {
    const review = makePrintDeliveryReview(copies, 1, true, 'cage');
    const selected = getRecoverablePrintCopy(review, 1, true);
    const job = { job_type: 'custom', payload: { receipts: [selected] } };
    expect(buildThermalReceiptsForJob(job)).toEqual([selected]);
    const html = buildJobHtml(job);
    for (const text of ['DEALER COPY', '$205.00', 'source-id', '/club-logo.png', '*** REPRINT ***']) {
      expect(html).toContain(text);
    }
    expect(html).not.toContain('CUSTOMER COPY');
    expect(html).not.toContain('CASINO COPY');
  });

  it('keeps both destination boxes on the single dealer copy on 58 mm table-break paper', () => {
    const html = buildSeatChangeCardsHtml([{
      venue_name: 'A Long Club Name For Narrow Paper',
      player_name: 'Sample Player',
      from_table: 4, from_seat: 5, to_table: 12, to_seat: 3,
    }], { paperWidth: '58mm' });
    expect(html).toContain('size: 58mm auto');
    expect(html).toContain('width: 52mm');
    expect(html.match(/class="box-num">12</g)).toHaveLength(1);
    expect(html.match(/class="box-num">3</g)).toHaveLength(1);
    expect(html).toContain('Moved From Table 4');
    expect(html).toContain('Dealer&#39;s Copy');
    expect(html).not.toContain('Player&#39;s Copy');
    for (const job_type of ['table_break', 'seat_change']) {
      const receipts = [3, 4].map(to_seat => ({ to_table: 12, to_seat }));
      const slips = buildThermalReceiptsForJob({ job_type, payload: { receipts } }, { copies: ["Player's Copy", "Dealer's Copy"] });
      expect(slips.map(s => s.footer[0])).toEqual(["Dealer's Copy", "Dealer's Copy"]);
    }
  });

  it('rejects out-of-range, successful or incomplete review submissions', () => {
    expect(makePrintDeliveryReview(copies, 3, false, '')).toBeNull();
    expect(makePrintDeliveryReview(copies, 0, false, '')).toBeNull();
    expect(makePrintDeliveryReview([{ title: 'Incomplete' }], 0, true, '')).toBeNull();
    expect(getRecoverablePrintCopy({ copies }, '2', true)).toBeNull();
  });
});
