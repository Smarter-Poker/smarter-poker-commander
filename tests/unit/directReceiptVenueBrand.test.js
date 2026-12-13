import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/lib/commander/clientAuth', () => ({ getStaffData: vi.fn() }));
vi.mock('../../src/lib/commander/commanderFetch', () => ({ commanderFetch: vi.fn() }));
vi.mock('../../src/lib/commander/receiptTemplates', async (importOriginal) => ({
  ...await importOriginal(),
  autoPrintReceipt: vi.fn(async () => ({ printed: true })),
}));

import { getStaffData } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { autoPrintReceipt } from '../../src/lib/commander/receiptTemplates';
import { readActiveReceiptVenueBrand } from '../../src/lib/commander/receiptVenueBrand';
import { buildCompReceiptPayload, buildRedemptionVoucherPayload } from '../../src/components/commander/comps/tabs/compsPrint';
import { printPromoPayoutSlip } from '../../src/lib/commander/promoPayoutSlip';

const brand = { venueName: 'Fixture Poker Club', venueLogoUrl: '/fixture-club.webp' };
const settings = {
  success: true,
  data: { venue_id: 9001, venue_profile: { name: brand.venueName }, club_logo_url: brand.venueLogoUrl },
};

beforeEach(() => {
  vi.resetAllMocks();
  getStaffData.mockReturnValue({ venue_id: 9001 });
  commanderFetch.mockResolvedValue({ ok: true, json: async () => settings });
});

describe('direct receipt branding', () => {
  it('checks the requested club and the settings response before returning a brand', async () => {
    await expect(readActiveReceiptVenueBrand(9001)).resolves.toEqual(brand);
    await expect(readActiveReceiptVenueBrand(9002)).resolves.toEqual({});
    expect(commanderFetch).toHaveBeenCalledOnce();

    commanderFetch.mockResolvedValueOnce({ ok: true, json: async () => ({
      ...settings, data: { ...settings.data, venue_id: 9002 },
    }) });
    await expect(readActiveReceiptVenueBrand(9001)).resolves.toEqual({});
  });

  it('refuses to reuse a response once the staff session changes clubs', async () => {
    commanderFetch.mockResolvedValueOnce({ ok: true, json: async () => {
      getStaffData.mockReturnValue({ venue_id: 9002 });
      return settings;
    } });
    await expect(readActiveReceiptVenueBrand(9001)).resolves.toEqual({});
  });

  it('passes the same club logo to both promotion payout transports', async () => {
    await printPromoPayoutSlip({
      venueId: 9001, title: 'Jackpot Payout Slip', amount: 250, playerName: 'Sample Winner',
      promotionName: 'Fixture Jackpot', description: 'Sample payout', referenceId: 'receipt-1',
    });
    expect(autoPrintReceipt).toHaveBeenCalledOnce();
    const [{ html, thermalReceipts, openDrawer }] = autoPrintReceipt.mock.calls[0];
    expect(html).toContain('<img src="/fixture-club.webp"');
    expect(html.indexOf('/fixture-club.webp')).toBeLessThan(html.indexOf('Fixture Poker Club', html.indexOf('/fixture-club.webp')));
    expect(thermalReceipts[0]).toMatchObject({
      ...brand,
      title: 'JACKPOT PAYOUT SLIP',
      lines: expect.arrayContaining([{ label: 'Reference', value: 'receipt-1' }]),
    });
    expect(openDrawer).toBe(false);
  });
});

describe('printed attribution and traceability', () => {
  it('prints the PIN authorizer and stable comp ledger reference on branded award and voucher copies', () => {
    const award = buildCompReceiptPayload({
      memberName: 'Sample Player', amount: 30, category: 'Food', reason: 'Sample dinner',
      authorizedBy: 'Morgan Manager', authorizedPin: true, compLogId: 'comp-award-1',
    });
    const voucher = buildRedemptionVoucherPayload({
      member_name: 'Sample Player', amount: 30, reason: 'Sample dinner', comp_log_id: 'comp-redemption-1',
      authorized_by: 'Morgan Manager', authorized_pin: true, voucher_code: 'TEST-VOUCHER',
    });
    for (const [result, reference] of [[award, 'comp-award-1'], [voucher, 'comp-redemption-1']]) {
      expect(result.html).toContain('PIN Authorized By:');
      expect(result.html).toContain('Morgan Manager');
      expect(result.thermalReceipts[0].lines).toEqual(expect.arrayContaining([
        { label: 'Reference', value: reference },
        { label: 'Reason', value: 'Sample dinner' },
        { label: 'PIN Authorized By', value: 'Morgan Manager' },
      ]));
    }
    const selfService = buildRedemptionVoucherPayload({ authorized_by: 'Kiosk Self-Service' });
    expect(selfService.html).not.toContain('PIN Authorized By');
    expect(selfService.thermalReceipts[0].lines).toContainEqual({ label: 'Processed By', value: 'Kiosk Self-Service' });
  });
});
