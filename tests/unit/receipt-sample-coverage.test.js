import { describe, expect, it } from 'vitest';
import { buildCompleteReceiptSamples } from '../../src/lib/commander/receiptSamples';
import {
  buildCashierReceiptHtml, buildReconciliationHtml, buildResultsHtml, buildThermalPayloadFallbackHtml,
  buildThermalReceiptsForJob,
} from '../../src/lib/commander/receiptTemplates';
import { buildThermalReceiptHtml } from '../../src/components/commander/cashier/cashierUtils';

const venueLogoUrl = '/fixture-club-logo.png';
const venueName = 'Sample Club';
const brand = { venueLogoUrl, venueName };

describe('receipt masthead and sample pack', () => {
  it('renders the logo as the first element on report receipts and financial reprints', () => {
    const receipts = [
      buildResultsHtml({ ...brand, results: [] }),
      buildReconciliationHtml(brand),
      buildCashierReceiptHtml({ ...brand, isReprint: true }),
      buildThermalPayloadFallbackHtml({ ...brand, isReprint: true }),
      buildThermalReceiptHtml({ type: 'cash_out', amount: 40 }, { ...brand, isReprint: true }),
    ];
    for (const html of receipts) {
      expect(html).toMatch(/<body[^>]*>\s*<div[^>]*>\s*<div class="logo-wrap"[^>]*><img src="\/fixture-club-logo\.png"/);
    }
  });

  it('retains the logo on native seat-transfer payloads', () => {
    const [receipt] = buildThermalReceiptsForJob({
      job_type: 'custom', payload: { receipts: [{ ...brand, receipt_kind: 'seat_transfer' }] },
    });
    expect(receipt.venueLogoUrl).toBe(venueLogoUrl);
  });

  it('includes branded, invalid-for-use samples for the active receipt families', () => {
    const all = buildCompleteReceiptSamples(brand);
    for (const item of all) {
      expect(item).toMatchObject(brand);
      expect(item.footer).toContain('SAMPLE ONLY - NO CASH VALUE');
    }
    expect(all.map(({ title }) => title)).toEqual(expect.arrayContaining([
      'TIME BILLING PAYMENT RECEIPT', 'COMP AWARD RECEIPT', 'COMP REDEMPTION VOUCHER',
      'TOURNAMENT PAYOUT RECEIPT', 'CAGE Z-REPORT DROP TAPE', 'OFFICIAL FINAL RESULTS', 'CHIP BAG TAG',
    ]));
    expect(all.some((receipt) => receipt.lines?.some((line) => line.label === 'Plan' && line.value === '30 Days'))).toBe(true);
    expect(all.map(({ subtitle }) => subtitle)).toHaveLength(new Set(all.map(({ subtitle }) => subtitle)).size);
  });
});

it('puts only the local monochrome imprint first on JAQK paper, including stale jobs', async () => {
  const { JAQK_INK } = await import('../../src/lib/commander/jaqkReceiptInk');
  const { receiptArtwork } = await import('../../src/lib/commander/receiptBrand');
  const png = Buffer.from(JAQK_INK.split(',')[1], 'base64');
  expect(png[24]).toBe(1);
  const start = png.indexOf('PLTE');
  expect(start).toBeGreaterThan(0);
  expect([...png.subarray(start + 4, start + 10)].sort()).toEqual([0, 0, 0, 255, 255, 255]);
  expect(receiptArtwork('/other.jpg', 'Club JAQK', 123)).toBe('/other.jpg');
  for (const sample of buildCompleteReceiptSamples({ venueName: 'Club JAQK', venueLogoUrl: '/stale.jpg' })) {
    const html = buildThermalPayloadFallbackHtml(sample);
    expect(html.split('<img src="')[1].split('"')[0]).toBe(JAQK_INK);
  }
  for (const job_type of ['payout','buyin','rebuy','addon','table_break','seat_change']) {
    const copies = buildThermalReceiptsForJob({ job_type, venue_id: 1996, payload: { receipts: [{
      venue_name: 'Club JAQK', venue_logo_url: '/stale.jpg', player_name: 'Player',
      ...(job_type === 'payout' ? { receipt_kind: 'cashier_receipt' } : {}),
    }] } });
    expect(copies.length).toBeGreaterThan(0);
    for (const copy of copies) expect(copy.venueLogoUrl).toBe(JAQK_INK);
  }
});
