/**
 * The practice room (2026-12-18): an imaginary poker room held in memory, for a
 * new cashier to learn every cage task on. Pure: no network, no storage, no
 * React. createPracticeRoom().answer(request) returns { status, body } in the
 * shape the real route gives, with the refusals a cashier meets at the window.
 *
 * Every player is invented and every id starts with f1c710 ("fiction"), so an
 * id from here names nothing in a real room. Anything the room does not
 * simulate is refused (fail closed); it never falls through to a server.
 * Money is added up by the shared cage functions, never by a copy of them.
 *
 * This file is the door: shared bookkeeping and the list of what is answered.
 * Each cage area is one file in practice/, and only this file imports them.
 */
import { buildCageZReport, classifyCashTxType, roundMoney } from './cageReport';
import { memberTagFor, placeMemberTag } from './cashMemberTag';
import { countsTowardTitle31, decideExpiredIdStop, readIdExpiredOverrideReason, withIdExpiredOverrideMarker } from './expiredIdRules';
import { isIdExpired } from './memberIdExpiry';
import { sanitizeCorporateEventConfig, generateCorporateB2bInvoiceSummary } from './corporateCharityMode';
import { DUAL_CUSTODY, PRACTICE_ROOM_NAME, PRACTICE_VENUE_ID, nameOf, notInPractice, ok, refuseCoded } from './practice/answers';
import { cashDesk } from './practice/cashDesk';
import { chipBoxes } from './practice/chipBoxes';
import { chipTickets } from './practice/chipTickets';
import { drawerDesk } from './practice/drawers';
import { memberDesk } from './practice/memberDesk';
import { recordsDesk } from './practice/recordsDesk';
import { setUpRoom } from './practice/roomSetup';
import { tournamentDesk } from './practice/tournamentDesk';
import { vaultDesk } from './practice/vaultDesk';

export { PRACTICE_PIN, PRACTICE_REFUSAL, PRACTICE_ROOM_NAME, PRACTICE_VENUE_ID } from './practice/answers';

const KEY_RE = /^[A-Za-z0-9_.:-]{8,200}$/;

export function createPracticeRoom({ now = Date.now, onChange = () => {} } = {}) {
  let seq = 0;
  const newId = () => { seq += 1; return `f1c71000-0000-4000-8000-${String(seq).padStart(12, '0')}`; };
  const at = (offsetMs = 0) => new Date(now() + offsetMs).toISOString();
  const opened = new Date(now());
  const today = `${opened.getFullYear()}-${String(opened.getMonth() + 1).padStart(2, '0')}-${String(opened.getDate()).padStart(2, '0')}`;

  let openingBank = 2000;
  const ledger = [];
  const drawers = [];
  const financialHolds = [];
  const done = new Set(); // the tasks PracticeCashier.jsx ticks off
  const bonusDone = new Set(); // and its compliance drills
  const set = setUpRoom({ newId, at });
  const { cashier, members, tournaments, entries } = set;

  const drawerFor = (staff) => drawers.find((d) => d.status === 'open' && d.staff_id === staff.id)?.id || null;
  const write = (row) => {
    const saved = {
      id: newId(), venue_id: PRACTICE_VENUE_ID, session_id: null, member_id: undefined, table_number: null, seat_number: null, payment_method: 'cash', notes: null,
      voided_at: null, voided_by: null, void_reason: null, created_at: at(), processed_by: cashier.id, drawer_id: drawerFor(cashier), void_drawer_id: null, chip_count: row.amount, ...row,
    };
    ledger.unshift(saved);
    return saved;
  };

  const managerSigned = (headers, body) => Boolean(headers['x-staff-override'] || body.override_staff_session);

  /** What every area works with. Areas share this and never import one another. */
  const room = {
    ...set, now, at, today, newId, ledger, drawers, write,
    moves: [],
    sales: [], // membership and time sales, so a void can put the card back
    answered: new Map(), // idempotency key -> { row or entry }
    voidRow: (row, reason) => Object.assign(row, { voided_at: at(), voided_by: cashier.id, void_reason: reason, void_drawer_id: drawerFor(cashier) }),
    present: (row) => ({ ...row, type: classifyCashTxType(row), effective_type: classifyCashTxType(row), staff_name: cashier.display_name, authorized_by: cashier.display_name, previous_dealer_name: row.receipt_previous_dealer?.dealer_name || null }),
    buyInNote: (t, e) => `Tournament: ${t.name} (Buy-In: $${t.buyin_amount}, Fee: $${t.buyin_fee}) (ID: ${e.id})`,
    tagged: (note, memberId) => placeMemberTag(note, memberId ? memberTagFor(memberId) : '') || null,
    findMember: (id) => members.find((m) => m.id === String(id || '').toLowerCase()),
    keyOf: (headers) => { const k = String(headers['x-idempotency-key'] || '').trim(); return KEY_RE.test(k) ? k : null; },
    // The terminal is signed in as a cashier; the PIN pad answers as a manager.
    managerSigned,
    needsManager: (headers, body, amount, what) => (Number(amount) > DUAL_CUSTODY && !managerSigned(headers, body)
      ? `Manager Or Owner PIN Required For ${what} Over ${DUAL_CUSTODY}` : ''),
    /** Ticks the manager drill once work over the threshold went through with the PIN. */
    countManager: (headers, body, amount) => { if (Number(amount) > DUAL_CUSTODY && managerSigned(headers, body)) bonusDone.add('dual_custody'); },
    /**
     * The expired-ID stop for Title 31 cash (expiredIdRules.js, the server's own decision):
     * { status, code, message } to refuse with, or null and `mark` for the row's note.
     */
    idStop: (m, { type, methods, body, headers }) => {
      const verdict = decideExpiredIdStop({
        counts: countsTowardTitle31({ type, paymentMethods: methods }), memberId: m?.id, idExpired: isIdExpired(m?.id_expiry, today),
        approvingStaff: { role: managerSigned(headers, body) ? 'manager' : 'cashier' }, override: readIdExpiredOverrideReason(body),
      });
      const overridden = verdict.action === 'override';
      return { refused: verdict.action === 'refuse' ? verdict : null, mark: (note) => (overridden ? withIdExpiredOverrideMarker(note) : note) };
    },
    summary: () => {
      const z = buildCageZReport(ledger, openingBank);
      return { ...z, net_cash_flow: roundMoney(z.expected_cash_drawer - openingBank) };
    },
    finish: (task) => {
      if (task) done.add(task);
      if (!done.has('title31') && records.reachedTitle31()) done.add('title31');
      onChange();
    },
    finishBonus: (drill) => { bonusDone.add(drill); room.finish(); },
    openingBank: () => openingBank,
    setOpeningBank: (bank) => { openingBank = bank; },
  };
  const records = recordsDesk(room);
  const cash = cashDesk(room);
  const events = tournamentDesk(room);
  const drawer = drawerDesk(room);
  const vault = vaultDesk(room);
  const boxes = chipBoxes(room);
  const chips = chipTickets(room);
  const people = memberDesk(room);

  // What happened earlier today, oldest first.
  const [penny, , rita, winnie] = members;
  const [nightly, turbo] = tournaments;
  write({ player_name: nameOf(winnie), type: 'buy_in', amount: 50, notes: room.tagged(room.buyInNote(turbo, entries[1]), winnie.id), created_at: at(-190 * 60000), tournament_id: turbo.id });
  write({ player_name: nameOf(rita), type: 'buy_in', amount: 100, notes: room.tagged(room.buyInNote(nightly, entries[0]), rita.id), created_at: at(-50 * 60000), tournament_id: nightly.id });
  write({ player_name: 'Walk-Up', type: 'buy_in', amount: 100, payment_method: 'chips', created_at: at(-45 * 60000) });
  write({ player_name: nameOf(penny), type: 'buy_in', amount: 200, notes: room.tagged('', penny.id), created_at: at(-40 * 60000) });

  /** Everything the room answers, by exact method and path. */
  const ANSWERS = {
    'GET settings': () => people.settings(),
    'PUT settings': ({ body }) => people.saveSettings(body),
    'POST activity': () => ok({ logged: true }, {}, 201),
    'GET membership-plans': () => ok({ plans: set.plans }),
    'GET memberships/lifecycle': ({ query }) => cash.quoteMembership(query),
    'GET members': ({ query }) => people.search({ ...query, q: query.q ?? query.search }),
    'GET members/search': ({ query }) => people.search(query),
    'GET members/wallet-pass': ({ query }) => people.walletPass(query),
    'POST members/scan': ({ body }) => people.scan(body),
    'GET staff': () => ok({ staff: [{ ...cashier }] }),
    'GET tables': () => ok({ tables: set.tables }),
    'POST dealer/player-scan-in': ({ body }) => people.seatPlayer(body),
    'GET cashier': ({ query }) => cash.readLedger(query),
    'POST cashier': ({ body, headers }) => cash.sell(body, headers),
    'POST cashier/prepaid': ({ body, headers }) => cash.sellTime(body, headers),
    'POST cashier/membership': ({ body, headers }) => cash.sellMembership(body, headers),
    'PATCH cashier': ({ path, body, headers }) => (body.action === 'set_opening_bank' ? cash.saveOpeningBank(body, headers) : cash.voidSale(path, body, headers)),
    'PATCH cashier/prepaid': ({ path, body, headers }) => cash.voidSale(path, body, headers),
    'PATCH cashier/membership': ({ path, body, headers }) => cash.voidSale(path, body, headers),
    'GET cashier/drawers': () => drawer.readDrawers(),
    'POST cashier/drawers': ({ body, headers }) => drawer.workDrawer(body, headers),
    'GET cashier/vault-markers': () => vault.readVault(),
    'POST cashier/vault-markers': ({ body, headers }) => vault.workVault(body, headers),
    'GET cashier/player-boxes': () => boxes.readBoxes(),
    'POST cashier/player-boxes': ({ body, headers }) => boxes.workBoxes(body, headers),
    'GET cashier/fills': ({ query }) => chips.readFills(query),
    'POST cashier/fills': ({ body }) => chips.workFills(body),
    'POST custody/sign-ticket': ({ body }) => chips.workCustody(body),
    'GET cashier/chip-preorder': ({ query }) => chips.readOrders(query),
    'POST cashier/chip-preorder': ({ body }) => chips.createOrder(body),
    'PATCH cashier/chip-preorder': ({ body }) => chips.moveOrder(body),
    'GET cashier/title31': ({ query }) => records.readTitle31(query),
    'GET reports/loss-prevention': () => ok({
      fincen_title31: { ctr_required_count: 0, structuring_watch_count: 0, ctr_required: [], structuring_watch: [], split_cash_out_flags: [] },
      loss_prevention: { drawer_variance_summary: [] },
      ledger_invariants: { healthy: true },
    }),
    'GET cashier/counterfeit-alerts': () => ok({
      venue_id: Number(PRACTICE_VENUE_ID) || 0,
      sister_venue_ids: [],
      local_alerts_count: 0,
      sister_club_alerts_count: 0,
      active_alerts: [],
      serial_check: null,
    }),
    'GET cashier/safe-lockers': () => ok({
      venue_id: Number(PRACTICE_VENUE_ID) || 0,
      summary: {
        total_lockers: 0,
        available_count: 0,
        assigned_count: 0,
        dormant_over_90d_count: 0,
        billing_due_count: 0,
      },
      lockers: [],
      recent_access_log: [],
    }),
    'GET cashier/financial-holds': ({ query }) => {
      const status = String(query?.status || 'active').trim().toLowerCase();
      const filtered = status && status !== 'all'
        ? financialHolds.filter((h) => h.status === status)
        : financialHolds;
      return ok({
        holds: filtered,
        active_count: financialHolds.filter((h) => h.status === 'active').length,
      });
    },
    'POST cashier/financial-holds': ({ body }) => {
      const created = {
        id: newId(),
        venue_id: Number(PRACTICE_VENUE_ID) || 0,
        member_id: body.member_id || null,
        player_id: body.player_id || null,
        hold_type: String(body.hold_type || 'overdue_marker'),
        amount_cents: body.amount_cents !== undefined
          ? Math.max(0, Math.round(Number(body.amount_cents) || 0))
          : Math.max(0, Math.round((Number(body.amount) || 0) * 100)),
        status: 'active',
        source_ref: body.source_ref || null,
        reason: String(body.reason || 'Practice Financial Hold').slice(0, 500),
        created_at: at(),
        resolved_at: null,
        resolution_notes: null,
      };
      financialHolds.unshift(created);
      return ok({ hold: created, member_payment_hold: Boolean(created.member_id) }, {}, 201);
    },
    'PATCH cashier/financial-holds': ({ body }) => {
      const holdId = String(body.hold_id || body.id || '');
      const found = financialHolds.find((h) => h.id === holdId);
      if (!found) return refuseCoded(404, 'NOT_FOUND', 'Financial Hold Not Found');
      found.status = String(body.status || 'settled');
      found.resolution_notes = body.resolution_notes ? String(body.resolution_notes).slice(0, 1000) : null;
      found.resolved_at = at();
      return ok({
        hold: found,
        remaining_active_holds: financialHolds.filter((h) => h.status === 'active').length,
        member_payment_hold_cleared: true,
      });
    },
    'GET cashier/dispute-evidence-packet': ({ query }) => {
      const txId = String(query?.transaction_id || ledger[0]?.id || 'practice-tx-1');
      const tx = ledger.find((t) => String(t.id) === txId) || ledger[0] || { id: txId, type: 'buy_in', amount: 300, payment_method: 'cash', created_at: at() };
      return ok({
        packet: {
          schema_version: 'commander.dispute_evidence_packet.v1',
          signature_algorithm: 'HMAC-SHA256',
          packet_sha256: 'a'.repeat(64),
          packet_signature: 'b'.repeat(64),
          transaction: tx,
          patron: { id_verified: true, member_number: '10001' },
          e_signature: { tablet_signature_sha256: 'c'.repeat(64) },
          audit_trail: [],
          nvr_bookmark: null,
        },
      });
    },
    'POST cashier/terminal-intent': ({ body }) => {
      const act = String(body.action || '').trim().toLowerCase();
      if (act === 'connection_token') {
        return ok({ secret: 'pst_practice_terminal_secret', venue_id: Number(PRACTICE_VENUE_ID) || 0 });
      }
      const cents = body.amount_cents !== undefined
        ? Math.round(Number(body.amount_cents) || 0)
        : Math.round((Number(body.amount) || 0) * 100);
      if (cents < 50) return refuseCoded(400, 'INVALID_AMOUNT', 'Terminal Payment Amount Must Be Between $0.50 And $50,000.00');
      return ok({
        payment_intent_id: `pi_practice_${newId().slice(-8)}`,
        client_secret: 'pi_practice_secret',
        amount_cents: cents,
        currency: 'usd',
        status: 'requires_payment_method',
        purpose: String(body.purpose || 'cage_sale'),
      }, {}, 201);
    },
    'GET custody/abandoned-chip-bags': () => ok({
      venue_id: Number(PRACTICE_VENUE_ID) || 0,
      summary: {
        total_bags: 0,
        sealed_in_vault_count: 0,
        sealed_total_cents: 0,
        dormant_eligible_count: 0,
        claimed_count: 0,
        escheated_count: 0,
      },
      bags: [],
    }),
    'GET compliance/sar-vault': () => ok({
      venue_id: Number(PRACTICE_VENUE_ID) || 0,
      summary: {
        total_cases: 0,
        open_investigating: 0,
        due_soon_count: 0,
        overdue_count: 0,
        filed_count: 0,
      },
      cases: [],
    }),
    'GET dealers/my-portal': () => ok({ shifts: [], downs: [], toke_settlements: [], ytd_4070: { total_cents: 0, settlement_count: 0 }, swap_offers: [] }),
    'GET venues/corporate-events': () => {
      const config = sanitizeCorporateEventConfig({}).config;
      return ok({
        venue_id: Number(PRACTICE_VENUE_ID) || 0,
        venue_name: PRACTICE_ROOM_NAME,
        config,
        invoice_summary: generateCorporateB2bInvoiceSummary({
          clientCompany: config.organization_name || 'Corporate Sponsor',
          eventName: config.event_name || 'Corporate Poker Night',
          tableCount: config.table_count,
          hoursBooked: config.hours_booked,
          flatTableHourRateCents: config.flat_table_hour_rate_cents,
          flatPackageFeeCents: config.flat_package_fee_cents,
          dealerStaffingFeeCents: config.dealer_staffing_fee_cents,
          avSponsorTakeoverFeeCents: config.av_sponsor_takeover_fee_cents,
          cateringHospitalityCents: config.catering_hospitality_cents,
        }),
      });
    },
    'GET cashier/receipt': ({ query }) => records.readReceipt(query),
    'POST receipts/sign-cashier': ({ body }) => records.signReceipt(body),
    'GET cashier/blind-shift-count': () => ok({
      venue_id: Number(PRACTICE_VENUE_ID) || 0,
      counts: [],
    }),
    'POST cashier/blind-shift-count': ({ body }) => {
      const cashCents = Math.max(0, Math.round((Number(body.counted_cash_usd ?? body.counted_cash_cents / 100) || 0) * 100));
      const chipsCents = Math.max(0, Math.round((Number(body.counted_chips_usd ?? body.counted_chips_cents / 100) || 0) * 100));
      return ok({
        count: {
          id: newId(),
          venue_id: Number(PRACTICE_VENUE_ID) || 0,
          counted_cash_cents: cashCents,
          counted_chips_cents: chipsCents,
          expected_cash_cents: cashCents,
          expected_chips_cents: chipsCents,
          variance_cents: 0,
          status: 'matched',
          attestation_hash: 'practice_blind_shift_count_sha256',
          created_at: at(),
        },
      }, {}, 201);
    },
    'GET cashier/marker-intercept-check': () => ok({
      blocked: false,
      open_markers_count: 0,
      overdue_markers_count: 0,
      outstanding_usd: 0,
      overdue_usd: 0,
      suggested_offset_usd: 0,
      net_payout_after_offset_usd: 0,
      markers: [],
    }),
    'GET cashier/chip-runner': () => ok({
      venue_id: Number(PRACTICE_VENUE_ID) || 0,
      tickets: [],
    }),
    'POST cashier/chip-runner': ({ body }) => ok({
      id: newId(),
      venue_id: Number(PRACTICE_VENUE_ID) || 0,
      table_number: Number(body.table_number) || 1,
      seat_number: Number(body.seat_number) || 1,
      member_id: body.member_id || null,
      player_name: String(body.player_name || 'Practice Player'),
      amount_dollars: Number(body.amount_dollars ?? body.amount) || 0,
      status: 'requested',
      created_at: at(),
      updated_at: at(),
    }, {}, 201),
    'PATCH cashier/chip-runner': ({ body }) => ok({
      id: String(body.ticket_id || body.id || newId()),
      venue_id: Number(PRACTICE_VENUE_ID) || 0,
      status: String(body.next_status || body.status || 'picked_up'),
      updated_at: at(),
    }),
    'GET cashier/front-money': () => ok({
      venue_id: Number(PRACTICE_VENUE_ID) || 0,
      accounts: [],
      ledger: [],
      title31_summary: {
        totalUsd: 0,
        countedEntries: 0,
        requiresDualCustody: false,
        requiresCtr: false,
        thresholdUsd: 10000,
      },
    }),
    'POST cashier/front-money': ({ body }) => {
      const amountUsd = Number(body.source_amount ?? body.native_amount ?? body.amount) || 0;
      const nowIso = at();
      return ok({
        account: {
          id: newId(),
          venue_id: Number(PRACTICE_VENUE_ID) || 0,
          member_id: String(body.member_id || ''),
          balance_usd: amountUsd,
          status: 'active',
        },
        entry: {
          id: newId(),
          venue_id: Number(PRACTICE_VENUE_ID) || 0,
          member_id: String(body.member_id || ''),
          entry_type: String(body.entry_type || 'cash_deposit'),
          source_currency: String(body.source_currency ?? body.currency ?? 'USD').toUpperCase(),
          source_amount: amountUsd,
          fx_rate_to_usd: 1,
          usd_amount: amountUsd,
          balance_after_usd: amountUsd,
          created_at: nowIso,
        },
        title31_flagged: amountUsd >= 10000,
      }, {}, 201);
    },
  };

  function route(method, path, query, body, headers) {
    const what = `${method} ${path}`;
    if (what === 'POST staff/verify-pin') return people.verifyPin(body);
    // Same wall as denyCrossVenue: a request made for a real room is never recorded here.
    const venue = query.venue_id ?? body.venue_id;
    if (venue !== undefined && String(venue) !== PRACTICE_VENUE_ID) return refuseCoded(403, 'WRONG_VENUE', 'That Belongs To A Different Venue');
    if (Object.hasOwn(ANSWERS, what)) return ANSWERS[what]({ path, query, body, headers });
    const [area, ...rest] = path.split('/');
    if (area === 'tournaments') return events.tournament(method, rest, query, body, headers);
    if (area === 'members' && rest.length && rest.length < 3) return people.memberRoute(method, rest, body);
    if (method === 'GET' && area === 'leagues' && (!rest.length || (rest.length === 2 && rest[1] === 'standings'))) return records.readLeagues(rest, query);
    return notInPractice();
  }

  return {
    /** { method, path: 'cashier/drawers', query, body, headers (lower-case names) } -> { status, body } */
    answer({ method = 'GET', path = '', query = {}, body = {}, headers = {} } = {}) {
      const answer = route(String(method).toUpperCase(), path, query, body && typeof body === 'object' ? body : {}, headers);
      // A copy, as from a server: a screen can never hold the room's own rows.
      return { status: answer.status, body: JSON.parse(JSON.stringify(answer.body)) };
    },
    done, bonusDone,
    get openingBank() { return openingBank; },
    ledger, drawers, moves: room.moves, summary: room.summary, members, tournaments, entries, drawerCash: drawer.drawerCash,
    vault: vault.vault, boxes: boxes.boxes, tickets: chips.tickets, vouchers: set.vouchers, sessions: set.sessions,
  };
}
