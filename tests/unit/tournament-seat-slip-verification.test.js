import { beforeEach, describe, expect, it, vi } from 'vitest';
import handler from '../../pages/api/tournaments/verify-seat-slip';
import { createSeatSlipReference, readSeatSlipReference } from '../../src/lib/commander/seatSlipReference';
import { buildSeatChangeCardsHtml, buildThermalReceiptsForJob, formatTableMoveSlip } from '../../src/lib/commander/receiptTemplates';

const api = vi.hoisted(() => ({ from: vi.fn(), guard: vi.fn() }));
vi.mock('../../src/lib/commander/auth', () => ({
  guardStaff: api.guard,
  deriveSessionSubkey: () => 'isolated-seat-slip-test',
}));
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => ({ from: api.from }) }));
vi.mock('../../src/lib/apiRateLimit', () => ({ LIMITS: { read: {} }, applyRateLimit: () => true }));
vi.mock('../../src/lib/commander/serviceRoleKey', () => ({ requireServiceRoleKey: () => 'fixture' }));

const move = {
  venueId: 7,
  tournamentId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  entryId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  toTable: 12,
  toSeat: 3,
  movedAt: '2026-12-13T15:00:00.000Z',
};
const reference = createSeatSlipReference(move);
const current = {
  commander_tournaments: { venue_id: 7, status: 'running' },
  last_moved_at: move.movedAt,
  status: 'active',
  table_number: 12,
  seat_number: 3,
};
let query;
async function post(body = { reference }, method = 'POST') {
  const res = { setHeader: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn() };
  await handler({ method, body }, res);
  return res;
}
function output(res) {
  return res.json.mock.calls[0][0].data;
}

describe('Tournament seat slip verification', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    query = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data: current }),
    };
    api.from.mockReturnValue(query);
    api.guard.mockResolvedValue({ venue_id: 7, role: 'manager' });
  });

  it('checks a matching assignment only inside the verified venue and returns no player identifiers', async () => {
    expect(readSeatSlipReference(reference)).toEqual({
      venueId: move.venueId, tournamentId: move.tournamentId, entryId: move.entryId,
      table: move.toTable, seat: move.toSeat, movedAtMs: Date.parse(move.movedAt),
    });
    const res = await post();
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'private, no-store');
    expect(res.status).toHaveBeenCalledWith(200);
    expect(query.eq.mock.calls).toEqual([
      ['id', move.entryId], ['tournament_id', move.tournamentId], ['commander_tournaments.venue_id', move.venueId],
    ]);
    expect(output(res)).toEqual({ status: 'current', printed: { table: 12, seat: 3 }, current: { table: 12, seat: 3 } });
    expect(query.select.mock.calls[0][0]).not.toMatch(/player_(id|name|email|phone)/);
  });

  it('shows a superseded destination, including a later move back to the same seat', async () => {
    query.maybeSingle.mockResolvedValueOnce({ data: { ...current, table_number: 5, seat_number: 8 } });
    expect(output(await post())).toEqual({ status: 'superseded', printed: { table: 12, seat: 3 }, current: { table: 5, seat: 8 } });
    query.maybeSingle.mockResolvedValueOnce({ data: { ...current, last_moved_at: '2026-12-13T15:20:00.000Z' } });
    expect(output(await post()).status).toBe('superseded');
  });

  it('returns no active seat for a closed tournament, missing row, or eliminated entry', async () => {
    for (const entry of [null, { ...current, status: 'eliminated' }, {
      ...current, commander_tournaments: { ...current.commander_tournaments, status: 'completed' },
    }]) {
      query.maybeSingle.mockResolvedValueOnce({ data: entry });
      expect(output(await post())).toEqual({ status: 'unassigned', printed: { table: 12, seat: 3 }, current: null });
    }
  });

  it('fails closed on a missing or forged reference, unauthorized role or venue, and storage failure', async () => {
    expect((await post({}, 'GET')).status).toHaveBeenCalledWith(405);
    expect((await post({})).status).toHaveBeenCalledWith(404);
    expect((await post({ reference: reference.replace(/s1\../, 's1.x') })).status).toHaveBeenCalledWith(404);
    api.guard.mockResolvedValueOnce({ venue_id: 7, role: 'cashier' });
    expect((await post()).status).toHaveBeenCalledWith(403);
    api.guard.mockResolvedValueOnce({ venue_id: 8, role: 'manager' });
    expect((await post()).status).toHaveBeenCalledWith(404);
    api.guard.mockImplementationOnce((_req, res) => { res.status(401).json({ success: false }); return null; });
    expect((await post()).status).toHaveBeenCalledWith(401);
    expect(api.from).not.toHaveBeenCalled();
    query.maybeSingle.mockResolvedValueOnce({ error: { code: '57P01' } });
    expect((await post()).status).toHaveBeenCalledWith(503);
  });

  it('prints the same verification reference on the dealer table-break copy and single-move slips', () => {
    const receipt = { player_name: 'Test Player', from_table: 7, from_seat: 4, to_table: 12, to_seat: 3, seat_slip_reference: reference };
    const html = buildSeatChangeCardsHtml([receipt]);
    expect(html.match(/Staff: Scan To Check Current Seat/g)).toHaveLength(1);
    expect(html.match(/<svg/g)).toHaveLength(1);
    const copies = buildThermalReceiptsForJob({ job_type: 'table_break', payload: { receipts: [receipt] } });
    expect(copies).toHaveLength(2);
    expect(copies.map(({ qrCode }) => qrCode)).toEqual([
      `https://commander.smarter.poker/commander/verify-receipt#seat-slip=${reference}`,
      undefined,
    ]);
    expect(formatTableMoveSlip(receipt).thermal.qrCode).toBe(copies[0].qrCode);
    expect(formatTableMoveSlip({ ...receipt, seat_slip_reference: 'invalid' }).thermal.qrCode).toBeUndefined();
  });
});
