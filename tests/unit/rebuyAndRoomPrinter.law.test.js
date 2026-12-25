// @vitest-environment jsdom
/**
 * Owner, 2026-12-24: a rebuy finds the player a new seat and always prints;
 * receipts print two or three copies, never one; add-ons are taken at the table
 * only and their receipt comes out of the Table Break printer.
 */
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const auto = vi.fn();
vi.mock('../../src/lib/commander/receiptTemplates', async (real) => ({ ...await real(), autoPrintReceipt: (...a) => auto(...a) }));

const { FINANCIAL_RECEIPT_COPIES, normalizeReceiptCopyCount, resolveConfiguredReceiptCopies } = await import('../../src/lib/commander/receiptCopyPolicy');
const { printRebuyReceipt, rebuyReceiptFields, rebuySeatText, tournamentReceiptBase } = await import('../../src/lib/commander/rebuyReceipt');
const { stationJobTypes, stationPrintsJobType } = await import('../../src/lib/commander/roomPrinter');
const { getPrintJobRole } = await import('../../src/lib/commander/printDeliveryReview');
const { buildJobHtml, buildThermalReceiptsForJob } = await import('../../src/lib/commander/receiptTemplates');
const { enqueueAddonReceipt } = await import('../../src/lib/commander/printQueue');

const read = (rel) => readFileSync(`${process.cwd()}/${rel}`, 'utf8');
const SAVED = { entry_id: 'aaaa-12345', player_name: 'Ada', rebuy_number: 2, chips_added: 20000, cost: 40, payment_method: 'chips', seat_assignment: { table_number: 6, seat_number: 2 }, seat_ticket: 'TICKET' };
const EVENT = { id: 't1', name: 'Turbo', buyin_amount: 100, buyin_fee: 20, starting_chips: 15000 };
const fields = () => rebuyReceiptFields(SAVED, tournamentReceiptBase({ tournament: EVENT, venueName: 'Club', playerName: 'Ada' }), EVENT);
const setCount = (n) => localStorage.setItem('commander_pos_print_settings', JSON.stringify({ receiptCopyCount: { tournament: n, cashier: n } }));

beforeEach(() => { localStorage.clear(); auto.mockReset(); auto.mockResolvedValue({ printed: true, method: 'thermal' }); });

describe('receipt copies', () => {
  it('are the player, the dealer, then the cashier / casino, and never fewer than two', () => {
    expect(FINANCIAL_RECEIPT_COPIES).toEqual(['PLAYER COPY', 'DEALER COPY', 'CASHIER / CASINO COPY']);
    expect([undefined, 0, 1, 2, 3, 4].map(normalizeReceiptCopyCount)).toEqual([null, null, 2, 2, 3, null]);
    for (const [saved, printed] of [[undefined, 2], [1, 2], [2, 2], [3, 3]]) {
      setCount(saved);
      for (const kind of ['tournament', 'cashier']) expect(resolveConfiguredReceiptCopies(kind)).toEqual(FINANCIAL_RECEIPT_COPIES.slice(0, printed));
    }
  });
  it('the choice sits in the cashier\'s own settings and offers no single copy', () => {
    const panel = read('src/components/commander/cashier/CashierToolsPanel.jsx');
    expect(panel).toContain('cashier-receipt-copies');
    // One choice for the room, saved with it: never a setting of the computer it was pressed on.
    for (const file of ['src/components/commander/cashier/CashierToolsPanel.jsx', 'src/components/commander/print/PrintStationPosControls.jsx']) {
      expect(read(file), file).toContain('useRoomReceiptCopies()');
      expect(read(file), file).not.toMatch(/<option value="1">1 ·|receiptCopyCount: \{/);
    }
    for (const desk of ['pages/commander/td/[tournamentId]/players.js', 'pages/commander/td/[tournamentId]/register.js', 'src/components/commander/td/TdQrActionBar.jsx']) {
      expect(read(desk), desk).toContain('useRoomReceiptCopies();');
    }
  });
});

describe('the rebuy receipt', () => {
  it('prints every configured copy with the new seat, the price, the tender and the seat code', async () => {
    setCount(3);
    expect(await printRebuyReceipt(fields(), { fetchImpl: vi.fn() })).toMatchObject({ where: 'here' });
    const sent = auto.mock.calls[0][0];
    expect(sent.thermalReceipts.map((r) => r.copyLabel)).toEqual(FINANCIAL_RECEIPT_COPIES);
    expect(sent.html.match(/TOURNAMENT REBUY RECEIPT/g)).toHaveLength(3);
    for (const text of ['ADA', 'Turbo', '40.00', 'Total Rebuy Amount', 'CHIPS', '20,000']) expect(sent.html).toContain(text);
    expect(sent.thermalReceipts[0]).toMatchObject({ title: 'TOURNAMENT REBUY RECEIPT', qrCode: 'TICKET' });
    expect(sent.thermalReceipts[0].highlightBoxes).toEqual([{ label: expect.any(String), value: 6 }, { label: expect.any(String), value: 2 }]);
    expect(sent.thermalReceipts[1].qrCode).toBeFalsy(); // only the player's copy seats anyone
  });
  it('goes to the room printer when this desk did not print it, and says so when neither did', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ success: true, data: {} }), { status: 201 }));
    for (const fail of [() => auto.mockResolvedValue({ printed: false }), () => auto.mockRejectedValue(new Error('offline'))]) {
      fail();
      expect((await printRebuyReceipt(fields(), { fetchImpl, tournamentId: 't1' })).where).toBe('room');
    }
    const body = JSON.parse(fetchImpl.mock.calls[0][1].body);
    expect(body).toMatchObject({ job_type: 'rebuy', tournament_id: 't1' });
    expect(body.receipts).toHaveLength(2);
    // The station prints that job as the same receipt, seat and all.
    const job = { job_type: 'rebuy', payload: { receipts: body.receipts } };
    expect(buildJobHtml(job)).toContain('TOURNAMENT REBUY RECEIPT');
    expect(buildThermalReceiptsForJob(job).map((r) => r.copyLabel)).toEqual(['PLAYER COPY', 'DEALER COPY']);
    expect((await printRebuyReceipt(fields(), { fetchImpl: vi.fn(async () => { throw new Error('offline'); }) })).where).toBe('none');
  });
  it('a new entry at the full price reads the same way, and a full room says the player is waiting', () => {
    const entry = { id: 'bbbb-67890', table_number: 3, seat_number: 9, current_chips: 15000 };
    expect(rebuyReceiptFields({ entry }, {}, EVENT)).toMatchObject({ receipt_kind: 'tournament_rebuy', buyinAmount: 100, buyinFee: 20, startingChips: 15000, tableNumber: 3, seatNumber: 9, entryNumber: '67890' });
    expect(rebuySeatText({ is_alternate: true })).toContain('Alternates List');
    expect(rebuyReceiptFields({ ...SAVED, seat_assignment: null, is_alternate: true }, {}, EVENT)).toMatchObject({ isAlternate: true, tableNumber: '' });
  });
  it('a second print is a marked reprint wherever a key can press it, and a full-price return asks how it was paid', () => {
    expect(read('src/components/commander/cashier/CashierSeatAndTournamentModal.jsx')).toContain('{ isReprint: rebuyReceipt.printed }');
    const desk = read('pages/commander/td/[tournamentId]/players.js');
    expect(desk).toContain('payment_method: paidWith,');
    expect(desk).not.toMatch(/onClick=\{\(\) => performQuickReentry\(|onQuickReentry=\{performQuickReentry\}/);
  });
  it('every desk that rebuys uses the one receipt, and the server always reseats', () => {
    for (const desk of ['src/components/commander/cashier/CashierSeatAndTournamentModal.jsx', 'src/components/commander/td/TdQrActionBar.jsx', 'pages/commander/td/[tournamentId]/players.js']) {
      expect(read(desk), desk).toContain('printRebuyReceipt(');
    }
    expect(read('pages/api/tournaments/[id]/entries/[entryId]/rebuy.js')).toContain('p_reseat: true');
    for (const tablet of ['pages/commander/dealer/[tableNumber].js', 'pages/commander/table-tablets.js']) expect(read(tablet), tablet).not.toMatch(/\/rebuy`/);
  });
});

describe('add-ons', () => {
  it('are taken at the table and nowhere else', () => {
    for (const desk of ['src/components/commander/cashier/CashierSeatAndTournamentModal.jsx', 'src/components/commander/cashier/CashierTournamentCard.jsx', 'src/components/commander/td/TdQrActionBar.jsx', 'pages/commander/td/[tournamentId]/players.js']) {
      expect(read(desk), desk).not.toMatch(/\/addon`|'addon'/);
    }
    for (const tablet of ['pages/commander/dealer/[tableNumber].js', 'pages/commander/table-tablets.js']) {
      expect(read(tablet), tablet).toMatch(/\/addon`/);
      expect(read(tablet), tablet).toContain('addonReceiptNotice(d)');
    }
  });
  it('print wherever Table Break prints, and nowhere that Table Break does not', () => {
    expect(stationPrintsJobType(['table_break'], 'addon')).toBe(true);
    expect(stationPrintsJobType(['addon', 'buyin'], 'addon')).toBe(false);
    expect(stationPrintsJobType([], 'addon')).toBe(true);
    expect(stationJobTypes(['table_break'], ['buyin', 'addon', 'table_break'])).toEqual(['addon', 'table_break']);
    expect(stationJobTypes([], ['buyin'])).toEqual([]);
    expect(getPrintJobRole({ job_type: 'addon' })).toBe(getPrintJobRole({ job_type: 'table_break' }));
    expect(read('pages/commander/print-station.js')).toContain('stationPrintsJobType(station.jobTypes, job.job_type)');
    expect(read('pages/api/print-jobs/index.js')).toContain('stationJobTypes(');
  });
  it('queue one receipt with the table, seat, price and chips, however often it is sent', async () => {
    const jobs = [];
    const from = () => {
      const q = { filters: {}, select: () => q, eq: (k, v) => { q.filters[k] = v; return q; }, limit: () => q, insert: (row) => { q.row = row; return q; },
        maybeSingle: async () => {
          if (q.row) { jobs.push({ id: jobs.length + 1, ...q.row }); return { data: jobs.at(-1), error: null }; }
          return { data: jobs.find((j) => j.payload.entry_id === q.filters['payload->>entry_id']) || null, error: null };
        } };
      return q;
    };
    const args = { tournament: { id: 't1', venue_id: 12, name: 'Turbo' }, entry: { id: 'e1', player_name: 'Ada', table_number: 4, seat_number: 7 }, chips: 10000, amount: 50, paymentMethod: 'chips', staff: { id: 's1', display_name: 'Dee' } };
    await enqueueAddonReceipt({ from }, args);
    await enqueueAddonReceipt({ from }, args);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ job_type: 'addon', table_number: 4, venue_id: 12, payload: { entry_id: 'e1' } });
    const html = buildJobHtml(jobs[0]);
    for (const text of ['ADA', 'Turbo', '50.00', '10,000', 'Chips', 'Table 4 Seat 7']) expect(html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')).toContain(text);
  });
});
