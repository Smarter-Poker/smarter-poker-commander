/**
 * The QR on a tournament receipt seats the player (owner ruling 2026-12-22):
 * scan the receipt at the table instead of showing the ID or player card.
 *
 * Real route handlers and real signing against the in-memory database.
 * What is pinned:
 *  1. The code is signed, names one entry, holds no player data, and reads in
 *     upper case from a Caps Lock scanner.
 *  2. A ticket runs the same tournament path as a card, for a member and for a
 *     walk-up with no card, and never registers anyone.
 *  3. Every refusal says why, and a repeat scan writes nothing.
 *  4. Every printed tournament receipt carries the code, on the dealer's copy.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => null), AuditActions: {} }));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueTimeZone: async () => 'America/Chicago',
  fetchVenueRolloverHour: async () => 0,
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }),
  clearVenueRolloverCache: () => {},
  clearVenueTimeZoneCache: () => {},
}));

const dc = await import('../../src/lib/commander/deviceCredential');
const { signTournamentTicket, issueTournamentTicket, verifyTournamentTicket, isTournamentTicketToken } =
  await import('../../src/lib/commander/tournamentTicketToken');
const { classifyHardwareScan, isMemberCardScan, isStaffBadgeScan, isTournamentTicketScan, isSeatTransferScan } =
  await import('../../src/lib/commander/hardwareWedge');
const { parseCardPayload } = await import('../../src/lib/commander/nfcReader');
const {
  buildBuyinReceiptHtml, buildBuyinThermalPayload, buildSampleTournamentReceipt, buildThermalReceiptsForJob,
  buildSeatChangeCardsHtml, formatSeatAssignmentSlip, SEAT_TICKET_CAPTION, TOURNAMENT_RECEIPT_TEMPLATES,
} = await import('../../src/lib/commander/receiptTemplates');
const { default: playerScanIn } = await import('../../pages/api/dealer/player-scan-in.js');
const { default: registerTournament } = await import('../../pages/api/tournaments/[id]/register.js');
const { default: receiptApi } = await import('../../pages/api/tournaments/[id]/entries/[entryId]/receipt.js');
const { default: seatTicketApi } = await import('../../pages/api/tournaments/[id]/entries/[entryId]/seat-ticket.js');

const A = 101;
const B = 202;
const EVENT = '11111111-1111-4111-8111-111111111111';
const EVENT_2 = '11111111-1111-4111-8111-111111111112';
const E = (n) => `22222222-2222-4222-8222-2222222222${String(n).padStart(2, '0')}`;
const M = (n) => `33333333-3333-4333-8333-3333333333${String(n).padStart(2, '0')}`;
const MANAGER = staffRow('mgr-a', A, 'manager', { display_name: 'Manager Morgan' });
const DEALER = staffRow('dealer-a', A, 'dealer', { display_name: 'Dealer Dana' });

const entry = (n, over = {}) => ({
  id: E(n), tournament_id: EVENT, player_id: null, player_name: `Player ${n}`, table_number: null, seat_number: null,
  current_chips: 0, status: 'registered', rebuy_count: 0, addon_taken: false, metadata: {}, payment_method: 'cash', ...over,
});
const member = (n, over = {}) => ({
  id: M(n), venue_id: A, user_id: null, first_name: 'Member', last_name: `${n}`, qr_code: `CMD-101-M${n}`,
  member_number: `M-${n}`, membership_status: 'active', time_balance_minutes: 60, ...over,
});

function seed(entries, { members = [], event = {}, exclusions = [] } = {}) {
  const tables = [
    { id: 't1', venue_id: A, table_number: 1, max_seats: 9, mode: 'cash', table_purpose: 'cash_game', tournament_id: null },
    { id: 't3', venue_id: A, table_number: 3, max_seats: 9, mode: 'tournament', table_purpose: 'tournament', tournament_id: EVENT },
    { id: 't4', venue_id: A, table_number: 4, max_seats: 9, mode: 'tournament', table_purpose: 'tournament', tournament_id: EVENT },
    { id: 't8', venue_id: A, table_number: 8, max_seats: 9, mode: 'tournament', table_purpose: 'tournament', tournament_id: EVENT_2 },
  ].map((t) => ({ status: 'in_use', ...t }));
  const base = {
    venue_id: A, status: 'registration', tournament_type: 'freezeout', buyin_amount: 150, buyin_fee: 30,
    starting_chips: 25000, max_entries: 50, late_reg_open: true, late_registration_levels: 6, current_level: 0,
    blind_structure: [{ small_blind: 100, big_blind: 200, duration: 20 }], settings: {},
  };
  return harness.reset({
    poker_venues: [{ id: A, name: 'Club A', is_active: true }, { id: B, name: 'Club B', is_active: true }],
    commander_staff: [MANAGER, DEALER],
    commander_venue_settings: [{ venue_id: A, venue_type: 'texas', desk_customization: { tc_config: { device_credential_version: 1 } } }],
    commander_tables: tables,
    commander_tournaments: [
      { ...base, id: EVENT, name: 'Saturday Deepstack', ...event },
      { ...base, id: EVENT_2, name: 'Night Turbo' },
    ],
    commander_tournament_entries: entries,
    commander_members: members,
    commander_self_exclusions: exclusions,
    commander_table_sessions: [], commander_table_seats: [], commander_games: [], commander_seats: [],
    commander_audit_logs: [], commander_cash_transactions: [], commander_spending_limits: [], commander_waitlist: [],
    commander_checkins: [], commander_player_sessions: [], profiles: [],
  });
}

const ticketFor = (n, over = {}) => signTournamentTicket({ venueId: A, tournamentId: EVENT, entryId: E(n), ...over });
const device = (table) => ({
  'x-device-credential': dc.signDeviceCredential({ kind: 'tablet', venue_id: A, table_number: table, version: 1, pairing_id: null }),
});
const scan = async (code, table, { seat, headers } = {}) => call(playerScanIn, {
  method: 'POST',
  headers: headers || device(table),
  body: { qr_code: code, table_number: table, ...(seat ? { seat_number: seat } : {}) },
});
const messageOf = (res) => res.body?.error?.message || res.body?.error;
const codeOf = (res) => res.body?.code || res.body?.error?.code;

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 202 })));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('the ticket code', () => {
  const env = { COMMANDER_PIN_SESSION_SECRET: 'ticket-secret' };
  const mint = () => signTournamentTicket({ venueId: A, tournamentId: EVENT, entryId: E(1), env });

  it('verifies as printed, in any case, and with scanner noise around it', () => {
    const code = mint();
    for (const raw of [code, code.toLowerCase(), `]${code}`, ` ${code}\r\n`]) {
      const res = verifyTournamentTicket(raw, { expectedVenueId: A, env });
      expect(res.ok, raw).toBe(true);
      expect(res.ticket).toMatchObject({ venueId: A, tournamentId: EVENT, entryId: E(1) });
    }
  });

  it('fits the scan limits, prints in upper case and holds nothing but ids and a signature', () => {
    const code = mint();
    expect(code.length).toBeLessThanOrEqual(128);
    expect(code).toMatch(/^TKT-V1\.101\.[0-9A-F]{32}\.[0-9A-F]{32}\.[0-9A-F]{32}$/);
  });

  it('refuses a changed entry, event, club or signature, another secret and another club', () => {
    const [head, , event, id, sig] = mint().split('.');
    const swapped = id.replace(/.$/, (c) => (c === '0' ? '1' : '0'));
    const badSig = sig.replace(/^./, (c) => (c === '0' ? '1' : '0'));
    for (const raw of [
      [head, A, event, swapped, sig], [head, A, swapped, id, sig], [head, B, event, id, sig], [head, A, event, id, badSig],
    ]) {
      expect(verifyTournamentTicket(raw.join('.'), { env }), raw.join('.')).toMatchObject({ ok: false, status: 403, code: 'INVALID_TICKET_SIGNATURE' });
    }
    expect(verifyTournamentTicket(mint(), { env: { COMMANDER_PIN_SESSION_SECRET: 'other' } }).ok).toBe(false);
    expect(verifyTournamentTicket(mint(), { expectedVenueId: B, env })).toMatchObject({ ok: false, status: 403, code: 'CARD_OTHER_VENUE' });
    expect(verifyTournamentTicket('TKT-V1.101.short', { env })).toMatchObject({ ok: false, status: 400 });
  });

  it('fails closed with no signing secret', () => {
    expect(() => signTournamentTicket({ venueId: A, tournamentId: EVENT, entryId: E(1), env: {} })).toThrow();
    expect(verifyTournamentTicket(mint(), { env: {} })).toMatchObject({ ok: false, status: 503 });
    expect(issueTournamentTicket({ venueId: A, tournamentId: 'not-an-id', entryId: E(1) })).toBeNull();
  });

  it('is a player scan on every tablet, never a staff badge or a seat transfer', () => {
    for (const raw of [mint(), mint().toLowerCase(), `?${mint()}`]) {
      const parsed = classifyHardwareScan(raw);
      expect(parsed).toMatchObject({ kind: 'member_card', ticket: true, code: mint() });
      expect(isMemberCardScan(parsed)).toBe(true);
      expect(isTournamentTicketScan(parsed)).toBe(true);
      expect(isStaffBadgeScan(parsed)).toBe(false);
      expect(isSeatTransferScan(parsed)).toBe(false);
    }
    expect(parseCardPayload(mint())).toBe(mint());
    expect(isTournamentTicketToken('CMD-101-ABC')).toBe(false);
    expect(isTournamentTicketScan(classifyHardwareScan('CMD-101-ABC123'))).toBe(false);
    expect(classifyHardwareScan('STAFF-101-ABC123').kind).toBe('staff_badge');
  });
});

describe('scanning a ticket at the table', () => {
  it('never gives a chair: a paid player with no seat is sent to the Tournament Director', async () => {
    const db = seed([entry(1, { player_name: 'Uma Unseated', metadata: { member_id: M(1) } })], { members: [member(1)] });
    const before = JSON.stringify(db.tables);
    for (const options of [{ seat: 6 }, {}, { headers: await staffHeader(MANAGER) }]) {
      const res = await scan(ticketFor(1).toLowerCase(), 3, options);
      expect([res.statusCode, codeOf(res)]).toEqual([409, 'SEAT_NOT_ASSIGNED']);
      expect(messageOf(res)).toBe('Uma Unseated Has No Seat Yet. Send Them To The Tournament Director.');
    }
    expect(JSON.stringify(db.tables)).toBe(before);
    expect(db.tables.commander_table_sessions).toHaveLength(0);
  });

  it('checks in a walk-up with no club card at the seat on the receipt, from a staff session', async () => {
    const db = seed([entry(2, { player_name: 'Walter Walkup', table_number: 3, seat_number: 4, status: 'seated', current_chips: 25000 })]);
    const res = await scan(ticketFor(2), 3, { headers: await staffHeader(DEALER) });
    expect(res.statusCode).toBe(200);
    expect(res.body.data).toMatchObject({ action: 'verified_and_seated', player_name: 'Walter Walkup', seat_number: 4, verified: true });
    expect(db.tables.commander_tournament_entries).toHaveLength(1);
    expect(db.tables.commander_tournament_entries[0].metadata.member_id).toBeUndefined();
  });

  it('answers already seated on a repeat scan and writes nothing', async () => {
    const db = seed([entry(1, { player_name: 'Rita Repeat', table_number: 3, seat_number: 2, status: 'seated' })]);
    expect((await scan(ticketFor(1), 3)).statusCode).toBe(200);
    const before = JSON.stringify(db.tables);
    const again = await scan(ticketFor(1), 3);
    expect(again.statusCode).toBe(200);
    expect(again.body.data).toMatchObject({ action: 'already_seated', already_seated: true, table_number: 3, seat_number: 2 });
    expect(JSON.stringify(db.tables)).toBe(before);
  });

  it('still checks the player in after a table break, from the original receipt', async () => {
    seed([entry(1, { table_number: 4, seat_number: 7, status: 'active', metadata: { verified_at: '2026-12-22T00:00:00Z', incoming_move: { from_table: 3 } } })]);
    const res = await scan(ticketFor(1), 4);
    expect(res.body.data).toMatchObject({ action: 'verified_and_seated', table_number: 4, seat_number: 7 });
  });

  it('verifies the entry on the paper when the player has two', async () => {
    const db = seed([
      entry(1, { player_name: 'Dee Double', status: 'eliminated', metadata: { member_id: M(1) } }),
      entry(2, { player_name: 'Dee Double', table_number: 3, seat_number: 5, status: 'seated', metadata: { member_id: M(1) } }),
    ], { members: [member(1)] });
    const old = await scan(ticketFor(1), 3);
    expect(old.statusCode).toBe(409);
    expect(codeOf(old)).toBe('ENTRY_ELIMINATED');
    expect((await scan(ticketFor(2), 3)).statusCode).toBe(200);
    expect(db.tables.commander_tournament_entries.map((e) => e.status)).toEqual(['eliminated', 'active']);
  });

  it('sends the player to the right table, for the same event, a cash table and another event', async () => {
    const db = seed([entry(1, { player_name: 'Lost Lou', table_number: 4, seat_number: 5, status: 'seated' }), entry(2)]);
    const before = JSON.stringify(db.tables.commander_tournament_entries);
    const other = await scan(ticketFor(1), 3);
    expect(other.statusCode).toBe(409);
    expect(codeOf(other)).toBe('ALREADY_SEATED_OTHER_TABLE');
    expect(messageOf(other)).toBe('Lost Lou Is Assigned To Table 4, Seat 5. Go To That Table To Be Seated.');
    for (const table of [1, 8]) {
      const res = await scan(ticketFor(1), table);
      expect(res.statusCode, `table ${table}`).toBe(409);
      expect(codeOf(res)).toBe('TICKET_OTHER_TOURNAMENT');
      expect(messageOf(res)).toBe('This Ticket Is For Saturday Deepstack. Go To Table 4, Seat 5.');
    }
    expect(messageOf(await scan(ticketFor(2), 1))).toBe('This Ticket Is For Saturday Deepstack. Ask The Tournament Desk For The Table.');
    expect(JSON.stringify(db.tables.commander_tournament_entries)).toBe(before);
    expect(db.tables.commander_table_sessions).toHaveLength(0);
  });

  it('refuses an alternate, a bagged stack, a cancelled entry and a closed event', async () => {
    for (const [status, code] of [
      ['alternate', 'ALTERNATE_REQUIRES_STAFF_PROMOTE'], ['bagged', 'BAGGED_REQUIRES_DAY_RESUME'],
      ['eliminated', 'ENTRY_ELIMINATED'], ['cancelled', 'ENTRY_NOT_LIVE'],
    ]) {
      const db = seed([entry(1, { status })]);
      // A staff session could register a walk-up from a card. A ticket never does.
      const res = await scan(ticketFor(1), 3, { headers: await staffHeader(MANAGER) });
      expect([res.statusCode, codeOf(res)], status).toEqual([409, code]);
      expect(db.tables.commander_tournament_entries).toHaveLength(1);
    }
    for (const status of ['completed', 'cancelled']) {
      seed([entry(1)], { event: { status } });
      const res = await scan(ticketFor(1), 3);
      expect([res.statusCode, codeOf(res)], status).toEqual([409, 'TOURNAMENT_CLOSED']);
    }
  });

  it('keeps bans and self-exclusion, for the member behind the entry', async () => {
    seed([entry(1, { metadata: { member_id: M(1) } })], { members: [member(1, { membership_status: 'banned' })] });
    expect(codeOf(await scan(ticketFor(1), 3))).toBe('MEMBER_BANNED');
    const db = seed([entry(1, { metadata: { member_id: M(1) } })], {
      members: [member(1)],
      exclusions: [{ id: 'x', member_id: M(1), player_id: null, venue_id: A, exclusion_type: 'permanent', exclusion_status: 'active', scope: 'venue', expires_at: null, lifted_at: null }],
    });
    expect(codeOf(await scan(ticketFor(1), 3))).toBe('SELF_EXCLUDED');
    expect(db.tables.commander_tournament_entries[0].status).toBe('registered');
  });

  it('refuses a forged ticket, another club and an entry that is gone, before any member lookup', async () => {
    seed([], { members: [member(1, { member_number: 'TKT-V1.1' })] });
    const forged = await scan(ticketFor(1).replace(/.$/, (c) => (c === '0' ? '1' : '0')), 3);
    expect([forged.statusCode, codeOf(forged)]).toEqual([403, 'INVALID_TICKET_SIGNATURE']);
    expect(codeOf(await scan('TKT-V1.1', 3))).not.toBe('ALREADY_SEATED');
    expect(codeOf(await scan('TKT-V1.1.x', 3))).toBe('INVALID_TICKET');
    expect(codeOf(await scan(ticketFor(1, { venueId: B }), 3))).toBe('CARD_OTHER_VENUE');
    expect([(await scan(ticketFor(1), 3)).statusCode]).toEqual([404]);
  });

  it('leaves the player card working as before', async () => {
    seed([entry(1, { table_number: 3, seat_number: 3, status: 'seated', metadata: { member_id: M(1) } })], { members: [member(1)] });
    const res = await scan('CMD-101-M1', 3, { seat: 3 });
    expect(res.body.data).toMatchObject({ action: 'verified_and_seated', seat_number: 3 });
  });
});

describe('every tournament receipt carries the ticket', () => {
  it('registration, its replay, the reprint and the seat card all answer the same signed code', async () => {
    const db = seed([], { members: [member(1)] });
    const headers = await staffHeader(MANAGER);
    const body = { idempotency_key: 'reg_ticket_1', member_id: M(1), player_name: 'Member 1', payment_method: 'cash' };
    const first = await call(registerTournament, { method: 'POST', query: { id: EVENT }, headers, body });
    expect(first.statusCode).toBe(201);
    const id = first.body.data.entry.id;
    const code = signTournamentTicket({ venueId: A, tournamentId: EVENT, entryId: id });
    expect(first.body.data.seat_ticket).toBe(code);

    const replay = await call(registerTournament, { method: 'POST', query: { id: EVENT }, headers, body });
    expect(replay.body.data).toMatchObject({ replayed: true, seat_ticket: code });

    const card = await call(seatTicketApi, { query: { id: EVENT, entryId: id }, headers });
    expect(card.body.data.seat_ticket).toBe(code);

    db.tables.commander_cash_transactions = [{
      venue_id: A, tournament_id: EVENT, type: 'buy_in', amount: 180, payment_method: 'cash', player_name: 'Member 1',
      notes: `Member 1 (Buy-In: $150, Fee: $30) (ID: ${id})`, created_at: '2026-12-22T18:00:00.000Z', voided_at: null,
    }];
    const reprint = await call(receiptApi, { query: { id: EVENT, entryId: id }, headers });
    expect(reprint.statusCode).toBe(200);
    expect(reprint.body.data.seat_ticket).toBe(code);

    const row = db.tables.commander_tournament_entries.find((e) => e.id === id);
    // The Tournament Director gives the seat; the same paper then checks the player in.
    if (row.table_number == null) Object.assign(row, { table_number: 3, seat_number: 1, status: 'seated' });
    const seated = await scan(code, row.table_number);
    expect(seated.statusCode).toBe(200);
  });

  it('issues a seat card code to directors only, for a live entry', async () => {
    seed([entry(1), entry(2, { status: 'eliminated' })]);
    expect((await call(seatTicketApi, { query: { id: EVENT, entryId: E(1) } })).statusCode).toBe(401);
    expect((await call(seatTicketApi, { query: { id: EVENT, entryId: E(1) }, headers: await staffHeader(DEALER) })).statusCode).toBe(403);
    expect((await call(seatTicketApi, { query: { id: EVENT, entryId: E(2) }, headers: await staffHeader(MANAGER) })).statusCode).toBe(409);
  });

  it('prints it on the dealer copy in all three layouts, thermal and browser, and not on house paper', () => {
    const receipt = { ...buildSampleTournamentReceipt(), seat_ticket: ticketFor(1) };
    for (const { id: templateId } of TOURNAMENT_RECEIPT_TEMPLATES) {
      expect(buildBuyinReceiptHtml(receipt, 'DEALER COPY', { templateId }), templateId).toContain('data-seat-ticket-qr');
      expect(buildBuyinReceiptHtml(receipt, 'DEALER COPY', { templateId })).toContain(SEAT_TICKET_CAPTION);
      expect(buildBuyinThermalPayload(receipt, 'DEALER COPY', { templateId })).toMatchObject({ qrCode: ticketFor(1), qrCaption: SEAT_TICKET_CAPTION });
      for (const copy of ['PLAYER COPY', 'CUSTOMER COPY', 'CASHIER / CASINO COPY', 'CASINO COPY', 'HOUSE COPY', 'COPIA DE CAJA / CASINO']) {
        expect(buildBuyinReceiptHtml(receipt, copy, { templateId })).not.toContain('data-seat-ticket-qr');
        expect(buildBuyinThermalPayload(receipt, copy, { templateId }).qrCode).toBeUndefined();
      }
    }
    const [queued] = buildThermalReceiptsForJob({ job_type: 'buyin', payload: { receipts: [{ ...receipt, copyLabel: 'DEALER COPY' }] } });
    expect(queued.qrCode).toBe(ticketFor(1));
  });

  it('prints it on the seat card and the queued seat change card, with a caption and not the raw code', () => {
    const slip = formatSeatAssignmentSlip({ playerName: 'Pat', tableNumber: 3, seatNumber: 2, qrCode: 'CMD-101-M1', seatTicket: ticketFor(1) });
    expect(slip.thermal).toMatchObject({ qrCode: ticketFor(1), qrCaption: SEAT_TICKET_CAPTION });
    expect(slip.html).toContain(SEAT_TICKET_CAPTION);
    expect(slip.html).not.toContain(ticketFor(1));
    expect(formatSeatAssignmentSlip({ playerName: 'Pat', qrCode: 'CMD-101-M1' }).thermal.qrCode).toBe('CMD-101-M1');
    const change = { player_name: 'Pat', to_table: 3, to_seat: 2, seat_ticket: ticketFor(1) };
    expect(buildSeatChangeCardsHtml([change]).match(/data-seat-ticket-qr/g)).toHaveLength(1);
    const cards = buildThermalReceiptsForJob({ job_type: 'seat_change', payload: { receipts: [change] } });
    expect(cards.map((c) => c.qrCode)).toEqual([ticketFor(1), undefined]);
  });

  it('source law: each screen that prints one passes the server code on, and none signs its own', () => {
    const read = (rel) => readFileSync(join(process.cwd(), rel), 'utf8');
    const td = read('pages/commander/td/[tournamentId]/register.js');
    expect(td).toContain("seatTicket: resData.seat_ticket || ''");
    expect(td).toContain("seatTicket: c.seat_ticket || ''");
    expect(td).toContain("seat_ticket: seatTicket || ''");
    const players = read('pages/commander/td/[tournamentId]/players.js');
    expect(players).toContain('printRebuyReceipt(');
    expect(read('src/lib/commander/rebuyReceipt.js')).toContain("seatTicket: saved?.seat_ticket || ''");
    expect(players).toContain('/seat-ticket`');
    const cage = read('src/components/commander/cashier/CashierSeatAndTournamentModal.jsx');
    expect(cage).toContain("seatTicket: entryData?.seat_ticket || ''");
    expect(cage).toContain("seatTicket: d?.seat_ticket || ''");
    expect(read('src/components/commander/td/TdQrActionBar.jsx')).toContain('/seat-ticket`');
    expect(read('pages/api/tournaments/[id]/convert-waitlist.js')).toContain('seat_ticket:');
    for (const src of [td, players, cage]) expect(src).not.toContain('tournamentTicketToken');
  });
});
