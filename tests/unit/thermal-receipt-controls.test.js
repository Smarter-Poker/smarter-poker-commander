import { describe, expect, it } from 'vitest';
import { solidReceiptLogo } from '../../src/lib/commander/receiptInk';
import { capitalizeReceiptLine, capitalizeReceiptText } from '../../src/lib/commander/receiptText';
import { isManualCashSeatJob } from '../../src/lib/commander/printDeliveryReview';
import { buildThermalReceiptsForJob, buildVoidReceiptHtml, buildVoidThermalPayload } from '../../src/lib/commander/receiptTemplates';

const rgba = (color, alpha = 255) => [...color, alpha];
const empty = rgba([0, 0, 0], 0);
function logoGrid(background, center) {
  return new Uint8ClampedArray([background, background, background, background, center, background, background, background, background].flat());
}

describe('thermal receipt controls', () => {
  it.each([
    ['white artwork on transparent stock', empty, rgba([255, 255, 255])],
    ['pale yellow artwork on white stock', rgba([255, 255, 255]), rgba([246, 240, 110])],
    ['light artwork on a dark badge', rgba([11, 12, 13]), rgba([240, 240, 240])],
  ])('renders %s as solid black', (_label, background, center) => {
    const logo = solidReceiptLogo(logoGrid(background, center), 3, 3);
    expect([...logo.slice(16, 20)]).toEqual([0, 0, 0, 255]);
    expect([...logo.slice(0, 4)]).toEqual([0, 0, 0, 0]);
  });

  it('capitalizes display text while retaining literal transaction references', () => {
    expect(capitalizeReceiptText('chip shortage at table 7')).toBe('Chip Shortage At Table 7');
    expect(capitalizeReceiptLine({ label: 'transaction #', value: 'a5c651c8-113f-4307-b972-f102498325a1' }))
      .toEqual({ label: 'Transaction #', value: 'a5c651c8-113f-4307-b972-f102498325a1' });
  });

  it('requires an explicit print action only for cash seating and moves', () => {
    const seat = { job_type: 'custom', payload: { receipts: [{ receipt_kind: 'cash_seat' }] } };
    const transfer = { job_type: 'custom', payload: { receipts: [{ receipt_kind: 'seat_transfer' }] } };
    const tournament = { job_type: 'table_break', tournament_id: 'fixture', payload: { receipts: [{}] } };
    expect(isManualCashSeatJob(seat)).toBe(true);
    expect(isManualCashSeatJob(transfer)).toBe(true);
    expect(isManualCashSeatJob(tournament)).toBe(false);
  });

  it('prints the actual void reason, employee, authorizer and original and reversal references in both formats', () => {
    const originalReceiptNumber = 'original-001';
    const receipt = { originalReceiptNumber, transactionNumber: 'reversal-001', reason: 'Duplicate Buy-In', authorizerName: 'Approved Staff', staffName: 'Cage Clerk' };
    const rendered = [buildVoidReceiptHtml(receipt), JSON.stringify(buildVoidThermalPayload(receipt))];
    for (const value of rendered) {
      for (const expected of [originalReceiptNumber, 'reversal-001', 'Duplicate Buy-In', 'Approved Staff', 'Cage Clerk', 'Authorized By']) {
        expect(value).toContain(expected);
      }
    }
  });

  it('prints two payment summaries without copying confidential worksheet fields onto thermal receipts', () => {
    const [club, player] = buildThermalReceiptsForJob({ payload: { receipts: [{
      receipt_kind: 'w2g', winner_name: 'Sample Player', dob: '1900-01-01', ssn: '900-00-0000',
    }] } });
    expect(club.copyLabel).toBe('CLUB / CASINO COPY');
    expect(player.copyLabel).toBe('PLAYER COPY');
    expect(JSON.stringify([club, player])).not.toMatch(/900-00-0000|1900-01-01/);
  });
});
