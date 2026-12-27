/**
 * A tournament receipt at the cage, the tournament desk and check-in
 * (2026-12-22). It finds its player only for a screen that asks for one. A
 * receipt is thrown away or left on a table, so it is never a player card for
 * cash, comps or the kiosk.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => null), AuditActions: {} }));

const { attachAutoBreakTickets } = await import('../../src/lib/commander/autoBreakTickets.server');
const { signTournamentTicket } = await import('../../src/lib/commander/tournamentTicketToken');
const { buildSeatChangeCardsHtml, buildThermalReceiptsForJob, formatTableMoveSlip } = await import('../../src/lib/commander/receiptTemplates');
const { ticketSummary, ticketRefusal } = await import('../../src/lib/commander/ticketScan');
const { default: scan } = await import('../../pages/api/members/scan.js');

const A = 101;
const EVENT = '11111111-1111-4111-8111-111111111111';
const E = (n) => `22222222-2222-4222-8222-22222222222${n}`;
const M = '33333333-3333-4333-8333-333333333331';
const CASHIER = staffRow('cash-a', A, 'cashier', { display_name: 'Cashier Cam' });
const ticketFor = (n, venueId = A) => signTournamentTicket({ venueId, tournamentId: EVENT, entryId: E(n) });
const read = (rel) => readFileSync(join(process.cwd(), rel), 'utf8');

let headers;
let db;
const post = (body) => call(scan, { method: 'POST', headers, body: { venue_id: A, record_visit: false, ...body } });

beforeAll(() => { process.env.STAFF_SESSION_SECRET ||= 'unit-secret-unit-secret-unit-secret'; });
beforeEach(async () => {
  db = harness.reset({
    poker_venues: [{ id: A, name: 'Club A', is_active: true }],
    commander_staff: [CASHIER],
    commander_venue_settings: [{ venue_id: A, venue_type: 'texas' }],
    commander_tournaments: [{ id: EVENT, venue_id: A, name: 'Noon Turbo', status: 'running' }],
    commander_tournament_entries: [
      { id: E(1), tournament_id: EVENT, player_id: null, player_name: 'Lucas Rivera', table_number: 5, seat_number: 1, status: 'active', metadata: { member_id: M } },
      { id: E(2), tournament_id: EVENT, player_id: null, player_name: 'Walk Up', table_number: 5, seat_number: 2, status: 'active', metadata: {} },
    ],
    commander_members: [{ id: M, venue_id: A, user_id: null, first_name: 'Lucas', last_name: 'Rivera', qr_code: 'CMD-101-L', member_number: 'M-1', membership_status: 'active' }],
    commander_self_exclusions: [], commander_table_sessions: [], commander_cash_transactions: [], commander_audit_logs: [],
  });
  headers = await staffHeader(CASHIER);
});

describe('members/scan with a tournament receipt', () => {
  it('finds the player and the seat for a screen that asks', async () => {
    const res = await post({ qr_code: ticketFor(1), accept_ticket: true });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.member.id).toBe(M);
    expect(res.body.data.ticket).toMatchObject({ entry_id: E(1), tournament_name: 'Noon Turbo', table_number: 5, seat_number: 1 });
    expect(ticketSummary(res.body.data.ticket)).toBe('Lucas Rivera In Noon Turbo: Table 5, Seat 1');
  });

  it('names a walk-up with no player card and returns no member', async () => {
    const res = await post({ qr_code: ticketFor(2), accept_ticket: true });
    expect(res.body.data.member).toBeNull();
    expect(res.body.data.ticket.player_name).toBe('Walk Up');
  });

  it('is refused in plain words anywhere a card is required, and at the kiosk always', async () => {
    for (const body of [{}, { accept_ticket: 'true' }, { accept_ticket: true, source: 'kiosk' }]) {
      const res = await post({ qr_code: ticketFor(1), ...body });
      expect(res.statusCode).toBe(409);
      expect(res.body.code).toBe('TICKET_NOT_A_CARD');
      expect(JSON.stringify(res.body)).not.toContain('Rivera');
    }
  });

  it('refuses a forged ticket and another club', async () => {
    expect((await post({ qr_code: `${ticketFor(1).slice(0, -4)}0000`, accept_ticket: true })).statusCode).toBe(403);
    expect((await post({ qr_code: ticketFor(1, 202), accept_ticket: true })).statusCode).toBe(403);
  });

  it('a banned player is still refused', async () => {
    db.tables.commander_members[0].membership_status = 'banned';
    const res = await post({ qr_code: ticketFor(1), accept_ticket: true });
    expect(res.statusCode).toBe(403);
  });

  it('a player card still scans as before', async () => {
    const res = await post({ qr_code: 'CMD-101-L' });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.ticket).toBeUndefined();
  });
});

it('only the tournament desk, the cage registration and check-in ask for one', () => {
  const asks = ['pages/commander/cashier.js', 'pages/commander/members.js', 'pages/commander/td/[tournamentId]/players.js',
    'pages/commander/td/[tournamentId]/register.js', 'src/components/commander/td/TdQrActionBar.jsx', 'src/components/commander/cashier/CashierSeatAndTournamentModal.jsx'];
  for (const file of asks) expect(read(file), file).toContain('accept_ticket');
  for (const file of ['pages/commander/comps.js', 'pages/commander/kiosk.js', 'src/components/commander/comps/QuickCompSpendModal.jsx', 'src/components/commander/kiosk/KioskCompRedemptionPanel.jsx']) {
    expect(read(file), file).not.toContain('accept_ticket');
  }
  expect(read('pages/commander/cashier.js')).toContain('looksLikeTicket(code) && !anyFlowOpen && !lookupPending()');
  expect(ticketRefusal({ tournament_id: EVENT, tournament_name: 'Noon Turbo' }, 'another')).toBe('This Receipt Is For Noon Turbo, Not This Tournament');
  expect(ticketRefusal({ tournament_id: EVENT }, EVENT)).toBe('');
});

describe('cards printed for a move', () => {
  it('every route that prints one signs the seat QR for that entry', () => {
    for (const file of ['auto-break', 'break-table', 'move-player', 'resume-day', 'seat-conflicts']) {
      expect(read(`pages/api/tournaments/[id]/${file}.js`), file).toMatch(/seat_ticket: issueTournamentTicket\(\{ venueId: tournament\.venue_id, tournamentId/);
    }
  });

  it('signs only the actual live move on a shared automatic break job', async () => {
    const slip = { from_table: 10, from_seat: 2, to_table: 16, to_seat: 8, timestamp: '2026-12-26T22:30:01Z' };
    const job = { job_type: 'table_break', source: 'auto_break', venue_id: A, tournament_id: EVENT,
      payload: { receipts: [slip, { ...slip, from_seat: 3 }, { ...slip, timestamp: '2026-12-25T10:00:00Z' }] } };
    const db = { from() { return this; }, select() { return this; }, eq() { return this; }, in() { return this; },
      data: [{ id: E(1), table_number: 16, seat_number: 8, metadata: { move_reason: 'auto_table_break',
        last_moved_from: { table: 10, seat: 2 }, last_moved_at: '2026-12-26T22:30:00Z' } }] };
    await attachAutoBreakTickets(db, job);
    expect(job.payload.receipts.map(r => r.seat_ticket)).toEqual([ticketFor(1), undefined, undefined]);
  });

  it('puts it on the sole dealer copy of a table-break card and on the move slip', () => {
    const move = { player_name: 'Pat', from_table: 7, from_seat: 4, to_table: 5, to_seat: 1, seat_ticket: ticketFor(1) };
    expect(buildSeatChangeCardsHtml([move]).match(/data-seat-ticket-qr/g)).toHaveLength(1);
    expect(buildThermalReceiptsForJob({ job_type: 'table_break', payload: { receipts: [move] } }).map((c) => c.qrCode)).toEqual([ticketFor(1)]);
    const slip = formatTableMoveSlip(move);
    expect(slip.thermal.qrCode).toBe(ticketFor(1));
    expect(slip.html).toContain('data-seat-ticket-qr');
    expect(formatTableMoveSlip({ ...move, seat_ticket: '' }).html).not.toContain('data-seat-ticket-qr');
  });

  it('the code printed on the card reads back as the same ticket', async () => {
    const html = buildSeatChangeCardsHtml([{ player_name: 'Pat', to_table: 5, to_seat: 1, seat_ticket: ticketFor(1) }]);
    const found = await decodePrintedQr(html);
    expect(found?.text).toBe(ticketFor(1));
  });
});

async function decodePrintedQr(html) {
    const { prepareZXingModule, readBarcodes } = await import('zxing-wasm/reader');
    const wasmBinary = readFileSync(join(process.cwd(), 'node_modules/zxing-wasm/dist/reader/zxing_reader.wasm'));
    prepareZXingModule({ overrides: { wasmBinary: wasmBinary.buffer.slice(wasmBinary.byteOffset, wasmBinary.byteOffset + wasmBinary.byteLength) } });
    const svg = html.match(/<svg[^>]*viewBox="-4 -4 (\d+)[\s\S]*?<path d="([^"]+)"/);
    const size = Number(svg[1]);
    const px = 4;
    const width = size * px;
    const data = new Uint8ClampedArray(width * width * 4).fill(255);
    for (const [, x, y] of svg[2].matchAll(/M(\d+) (\d+)h1v1h-1z/g)) {
      for (let dy = 0; dy < px; dy += 1) {
        for (let dx = 0; dx < px; dx += 1) {
          data.fill(0, (((Number(y) + 4) * px + dy) * width + (Number(x) + 4) * px + dx) * 4, (((Number(y) + 4) * px + dy) * width + (Number(x) + 4) * px + dx) * 4 + 3);
        }
      }
    }
    const [found] = await readBarcodes({ data, width, height: width, colorSpace: 'srgb' }, { formats: ['QRCode'] });
    return found;
}

it('decodes due, paid and reprinted tournament receipts as lookup-only cage scans', async () => {
  const { buildJobHtml } = await import('../../src/lib/commander/receiptTemplates');
  const { buildTournamentPayoutDueReceipt, buildTournamentPaidReceipt } = await import('../../src/lib/commander/tournamentPayoutReceipts');
  const { readPayoutCode } = await import('../../src/lib/commander/payoutScan');
  const { classifyHardwareScan, createHardwareWedgeDetector } = await import('../../src/lib/commander/hardwareWedge');
  const ref = { tournamentId: 'a0000000-0000-4000-8000-000000000001', entryId: 'b0000000-0000-4000-8000-000000000002' };
  const payment = { entry_id: ref.entryId, amount: 300, paid_at: new Date().toISOString() };
  for (const receipt of [
    buildTournamentPayoutDueReceipt({ ...ref, position: 2, recordedAt: payment.paid_at, amount: 300 }),
    buildTournamentPaidReceipt({ tournamentId: ref.tournamentId, payment }),
    buildTournamentPaidReceipt({ ...ref, payment, reprint: true }),
  ]) {
    const job = { job_type: 'payout', payload: { receipts: [receipt] } };
    const found = await decodePrintedQr(buildJobHtml(job));
    const [paper] = buildThermalReceiptsForJob(job);
    expect(paper.qrCode).toBe(found.text);
    expect(classifyHardwareScan(found.text).kind).toBe('payout_lookup');
    const scans = [];
    const detector = createHardwareWedgeDetector({ onScan: scan => scans.push(scan) });
    Array.from(found.text).forEach((key, i) => detector.handleKeyDown({ key }, 100 + i));
    expect(detector.flushIfStructured()).toBe(true);
    expect(scans.map(scan => scan.code)).toEqual([found.text]);
    expect(readPayoutCode(found.text.toLowerCase())).toEqual(ref);
    expect(readPayoutCode(found.text + '0')).toBeNull();
    expect(readPayoutCode(found.text.slice(0, -1))).toBeNull();
  }
});
