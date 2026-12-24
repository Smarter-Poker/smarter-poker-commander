import { afterEach, describe, expect, it, vi } from 'vitest';
import { autoPrintReceipt, buildThermalPayloadFallbackHtml } from '../../src/lib/commander/receiptTemplates';
import {
  autoPrintThermalReceipt, buildCashierThermalPayload, buildThermalReceiptHtml,
} from '../../src/components/commander/cashier/cashierUtils';
import { buildEscPosReceipt } from '../../src/lib/commander/escposPrinter';

vi.mock('../../src/lib/commander/receiptTemplates', async (importOriginal) => ({
  ...await importOriginal(),
  autoPrintReceipt: vi.fn(async () => ({ printed: true })),
}));

const allCopies = ['PLAYER COPY', 'DEALER COPY', 'CASHIER / CASINO COPY'];

function setStationSettings(settings) {
  vi.stubGlobal('window', {
    localStorage: {
      getItem: (key) => key === 'commander_pos_print_settings' ? JSON.stringify(settings) : null,
    },
  });
}

function expectPrintCopies(copies) {
  expect(autoPrintReceipt).toHaveBeenCalledOnce();
  const { html, thermalReceipts, disableDualCopy } = vi.mocked(autoPrintReceipt).mock.calls[0][0];
  expect(thermalReceipts.map(({ copyLabel }) => copyLabel)).toEqual(copies);
  expect([...html.matchAll(/class="sm center bold copy-label">([^<]+)<\/div>/g)].map((match) => match[1])).toEqual(copies);
  expect(disableDualCopy).toBe(true);
}

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('cashier receipt copies', () => {
  it.each([
    ['buy_in', 1], ['buy_in', 2], ['buy_in', 3],
    ['cash_out', 1], ['cash_out', 2], ['cash_out', 3],
  ])('prints the same %s copy set on both transports with %i selected', async (type, count) => {
    setStationSettings({ dualCopyCashier: true, receiptCopyCount: { cashier: count, tournament: 3 } });
    await expect(autoPrintThermalReceipt({ id: 'txn-fixture', type, amount: 150 })).resolves.toBe(true);
    expectPrintCopies(allCopies.slice(0, Math.max(2, count)));
  });

  it('reprints only the specified Casino copy of the original cash-out', async () => {
    setStationSettings({ receiptCopyCount: { cashier: 3 } });
    await autoPrintThermalReceipt({ id: 'f64deadbeef', type: 'cash_out', amount: 243.50, payment_method: 'cash' }, {
      copies: ['CASHIER / CASINO COPY'],
      isReprint: true,
    });
    expectPrintCopies(['CASHIER / CASINO COPY']);
    const { html, thermalReceipts, isReprint } = vi.mocked(autoPrintReceipt).mock.calls[0][0];
    expect(html).toContain('*** REPRINT ***');
    expect(thermalReceipts[0]).toMatchObject({ isReprint: true, total: '$243.50' });
    expect(thermalReceipts[0].lines).toContainEqual({ label: 'Receipt #', value: 'f64deadbeef' });
    expect(isReprint).toBe(true);
  });

  it('keeps the full reference and recorded zero change readable on narrow-roll receipts', () => {
    const tx = {
      id: 'ded98043-b882-4a36-9d06-910b46b1aa10',
      type: 'membership',
      amount: 25,
      amount_collected: 25,
      change_due: 0,
    };
    const html = buildThermalReceiptHtml(tx, { paperWidth: '58mm' });
    expect(html).toContain(tx.id);
    expect(html).toMatch(/Change Due:[^]*?\$0<\/span>/);
    const thermal = buildCashierThermalPayload(tx, { paperWidth: '58mm' });
    const encoded = Buffer.from(buildEscPosReceipt(thermal)).toString('ascii').replace(/\s/g, '');
    expect(encoded).toContain(tx.id);
    expect(encoded).toContain('AmountTendered$25');
    expect(encoded).toContain('ChangeDue$0');
    expect(buildCashierThermalPayload({ id: tx.id, type: 'buy_in', amount: 25 }).lines)
      .not.toContainEqual(expect.objectContaining({ label: 'Amount Tendered' }));
  });

  it('prints the recovery copy stamp once after the receipt details in browser fallback', () => {
    const receipt = buildCashierThermalPayload({ id: 'txn-fixture', type: 'cash_out', amount: 49 }, {
      copyLabel: 'CASHIER / CASINO COPY',
    });
    const html = buildThermalPayloadFallbackHtml([{
      ...receipt,
      copyLabel: 'CASHIER / CASINO COPY',
      lines: [...receipt.lines, 'Collection confirmed', 'Cashier verified'],
    }]);
    expect(html.match(/class="copy">CASHIER \/ CASINO COPY<\/div>/g)).toHaveLength(1);
    expect(html.indexOf('class="copy">CASHIER / CASINO COPY')).toBeGreaterThan(html.indexOf('Cashier verified'));
  });

  it('prints the player and the dealer copy until a count is chosen, whatever an older setting said', async () => {
    setStationSettings({ dualCopyCashier: true });
    await autoPrintThermalReceipt({ id: 'legacy-fixture', type: 'buy_in', amount: 150 });
    expectPrintCopies(['PLAYER COPY', 'DEALER COPY']);
  });
});
