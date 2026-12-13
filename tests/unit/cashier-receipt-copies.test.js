import { afterEach, describe, expect, it, vi } from 'vitest';
import { autoPrintReceipt } from '../../src/lib/commander/receiptTemplates';
import { autoPrintThermalReceipt } from '../../src/components/commander/cashier/cashierUtils';

vi.mock('../../src/lib/commander/receiptTemplates', async (importOriginal) => ({
  ...await importOriginal(),
  autoPrintReceipt: vi.fn(async () => ({ printed: true })),
}));

const allCopies = ['CUSTOMER COPY', 'DEALER COPY', 'CASINO COPY'];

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
    expectPrintCopies(allCopies.slice(0, count));
  });

  it('reprints only the specified Casino copy of the original cash-out', async () => {
    setStationSettings({ receiptCopyCount: { cashier: 3 } });
    await autoPrintThermalReceipt({ id: 'f64deadbeef', type: 'cash_out', amount: 243.50, payment_method: 'cash' }, {
      copies: ['CASINO COPY'],
      isReprint: true,
    });
    expectPrintCopies(['CASINO COPY']);
    const { html, thermalReceipts, isReprint } = vi.mocked(autoPrintReceipt).mock.calls[0][0];
    expect(html).toContain('*** REPRINT ***');
    expect(thermalReceipts[0]).toMatchObject({ isReprint: true, total: '$243.50' });
    expect(thermalReceipts[0].lines).toContainEqual({ label: 'Receipt #', value: 'F64DEADB' });
    expect(isReprint).toBe(true);
  });

  it('preserves the legacy cashier dual-copy preference until the station saves a new count', async () => {
    setStationSettings({ dualCopyCashier: true });
    await autoPrintThermalReceipt({ id: 'legacy-fixture', type: 'buy_in', amount: 150 });
    expectPrintCopies(['CUSTOMER COPY', 'HOUSE COPY']);
  });
});
