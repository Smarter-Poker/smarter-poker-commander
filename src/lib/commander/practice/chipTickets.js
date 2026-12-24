/**
 * Chips on the move in the practice room: fill, credit and runner tickets, the
 * custody scan, and the chip pre-order queue. A ticket sends chips; the cash
 * ledger moves only when the cashier records the fill or the sale itself.
 */
import { roundMoney } from '../cageReport';
import { evaluateMemberStatusOrNotes } from '../cashier/cashierSaleRules';
import { ledgerNameKey, memberNamesToMatch } from '../cageTitle31';
import {
  DUAL_SIGNOFF_THRESHOLD, MAX_STORED_TICKETS, MAX_TICKET_AMOUNT, MIN_TICKET_AMOUNT, VALID_TICKET_TYPES, advanceFillTicket, sanitizeBreakdown,
} from '../chipFillRules';
import { MAX_PREORDER_TOTAL, computeDenominationTotal, normalizeDenominations, normalizePreorderMemberId, summarizePreorders, validateChipPreorderTransition } from '../chipPreorderRules';
import { MEMBER_ID_RE, PRACTICE_MANAGER, PRACTICE_PIN, PRACTICE_VENUE_ID, nameOf, ok, refuse, refuseCoded, text } from './answers';

const CUSTODY_TYPES = ['table_fill', 'table_credit', 'chip_runner', 'drop_box'];
const BADGE_RE = /^(?:(?:STAFF|DLR|EMP)-[A-Za-z0-9-]{2,64}|GUEST-DEALER\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/i;
const SEAL = 'practice-seal-not-real';
const STATUS = { requested: 'pending', racked: 'acknowledged', delivered: 'resolved', cancelled: 'cancelled' };

export function chipTickets(room) {
  const { members, cashier, dealers, now, at, newId, findMember, finish } = room;
  const actor = cashier.display_name;
  const state = { tickets: [], orders: [] };
  const newest = (rows) => [...rows].sort((a, b) => b.created_at.localeCompare(a.created_at));

  // ── Fill, credit and runner tickets ──
  const newTicket = (ticket_type, table_number, amount, extra = {}) => {
    const { requested_by = actor, requested_by_id = cashier.id, created_at = at(), note = '', ...rest } = extra;
    return {
      id: newId(), ticket_number: `${{ table_credit: 'CRED', chip_runner: 'RUN', table_fill: 'FILL' }[ticket_type]}-P${String(state.tickets.length + 1).padStart(3, '0')}`, venue_id: PRACTICE_VENUE_ID,
      ticket_type, table_number, seat_number: null, player_name: null, runner_name: null, amount, chips_breakdown: null, note, status: 'requested', requires_co_sign: amount >= DUAL_SIGNOFF_THRESHOLD,
      co_sign_verified: false, co_sign_actor: null, requested_by, requested_by_id, created_at, updated_at: created_at, updated_by: requested_by,
      history: [{ at: created_at, from: null, to: 'requested', actor: requested_by, ...(note ? { note } : {}) }], ...rest,
    };
  };
  state.tickets.push(newTicket('table_fill', 2, 1200, { requested_by: 'Dana Dealer-Example', requested_by_id: newId(), created_at: at(-12 * 60000) }));

  function readFills(query) {
    const only = (key, value) => !query[key] || query[key] === 'all' || String(value) === String(query[key]).toLowerCase();
    const tickets = state.tickets.filter((t) => only('status', t.status) && only('ticket_type', t.ticket_type) && only('table_number', t.table_number));
    return ok({ tickets: newest(tickets), all_count: state.tickets.length, dual_signoff_threshold: DUAL_SIGNOFF_THRESHOLD });
  }

  function advance(body) {
    const target = text(body.next_status, 40).toLowerCase();
    const id = String(body.ticket_id || '').trim();
    if (!id || !target) return refuse(400, 'Ticket ID And Next Status Are Required');
    const index = state.tickets.findIndex((t) => t.id === id);
    if (index < 0) return refuse(404, 'Fill Ticket Not Found');
    const ticket = state.tickets[index];
    const pin = target === 'verified_signed' && ticket.requires_co_sign ? String(body.co_sign_pin || '').trim() : '';
    if (pin && pin !== PRACTICE_PIN) return refuse(403, 'Invalid Manager PIN');
    const moved = advanceFillTicket(ticket, target, { actorName: actor, coSignPinVerified: Boolean(pin), coSignActor: pin ? PRACTICE_MANAGER : '', note: text(body.note, 300) });
    if (!moved.ok) return refuse(400, moved.error);
    const saved = { ...moved.ticket, ...(text(body.runner_name, 120) ? { runner_name: text(body.runner_name, 120) } : {}), ...(target === 'verified_signed' ? { authorized_by: pin ? PRACTICE_MANAGER : actor } : {}) };
    state.tickets[index] = saved;
    return saved;
  }

  function create(body) {
    const type = String(body.ticket_type || 'table_fill').trim().toLowerCase();
    if (!VALID_TICKET_TYPES.includes(type)) return refuse(400, 'Invalid Ticket Type');
    const table = Number.parseInt(body.table_number, 10);
    if (!(table > 0 && table <= 500)) return refuse(400, 'Valid Table Number Required');
    const amount = roundMoney(body.amount);
    if (amount < MIN_TICKET_AMOUNT || amount > MAX_TICKET_AMOUNT) return refuse(400, 'Amount Must Be Between $0.01 And $500,000');
    if (type === 'table_credit' && !dealers.get(table)) return refuse(409, 'Record The Previous Dealer Rotation For This Table Before Creating A Table Credit', 'PREVIOUS_DEALER_UNCONFIRMED');
    const seat = Number.parseInt(body.seat_number, 10);
    const saved = newTicket(type, table, amount, {
      seat_number: seat > 0 ? seat : null, player_name: text(body.player_name, 120) || null, runner_name: text(body.runner_name, 120) || null, chips_breakdown: sanitizeBreakdown(body.chips_breakdown), note: text(body.note, 300),
      ...(type === 'table_credit' ? { receipt_previous_dealer: { dealer_name: dealers.get(table) } } : {}),
    });
    state.tickets = [saved, ...state.tickets].slice(0, MAX_STORED_TICKETS);
    return saved;
  }

  function workFills(body) {
    const saved = body.action === 'advance' || body.ticket_id ? advance(body) : create(body);
    if (saved.body) return saved; // refused
    finish(saved.status === 'verified_signed' ? 'fill' : null);
    return ok({ ticket: saved, tickets: newest(state.tickets), dual_signoff_threshold: DUAL_SIGNOFF_THRESHOLD });
  }

  // ── The two-scan custody handoff (pages/api/custody/sign-ticket.js) ──
  function readSeal(token) {
    const [version, payload, seal, ...rest] = String(token).split('.');
    if (version !== 'CUST1' || seal !== SEAL || rest.length) return null;
    try { return JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))); } catch { return null; }
  }

  function workCustody(body) {
    const action = String(body.action || 'sign').trim().toLowerCase();
    if (action === 'sign') {
      const id = String(body.ticket_id || body.fill_id || body.seal_id || '').trim();
      const type = String(body.ticket_type || body.type || '').trim().toLowerCase();
      if (!id) return refuse(400, 'Ticket ID Is Required');
      if (!CUSTODY_TYPES.includes(type)) return refuse(400, 'Valid Custody Ticket Type Is Required');
      const payload = { id, t: type, v: PRACTICE_VENUE_ID, tb: Number(body.table_number) || 0, a: Math.round(Number(body.amount || 0) * 100) };
      // Not a signature: the real server refuses this token, and so it should.
      const token = `CUST1.${btoa(JSON.stringify(payload)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}.${SEAL}`;
      return ok({ token, qr_data_url: '', ticket_id: id, ticket_type: type, venue_id: PRACTICE_VENUE_ID });
    }
    if (action !== 'verify_handoff') return refuse(400, 'Unsupported Custody Action');
    const badge = String(body.badge_code || '').trim();
    if (!String(body.token || '').trim()) return refuse(400, 'Custody Ticket Token Is Required');
    if (!BADGE_RE.test(badge)) return refuse(400, 'Valid Staff Or Dealer Badge QR Is Required For Custody Handoff');
    const ticket = readSeal(body.token);
    if (!ticket) return refuse(400, 'Invalid Or Tampered Custody Ticket QR', 'INVALID_TOKEN_FORMAT');
    return ok({ verified: true, kid: 'practice', ticket, badge_code: badge, stage: text(body.stage, 40) || 'handoff', logged_at: at() });
  }

  // ── Chip pre-orders ──
  const newOrder = (player_name, member, denominations, extra = {}) => ({
    id: newId(), venue_id: PRACTICE_VENUE_ID, call_type: 'chip_runner', table_number: 0, seat_number: null, waitlist_id: null, player_name, member_id: member?.id || null, denominations,
    total_amount: computeDenominationTotal(denominations), notes: '', stage: 'requested', status: STATUS.requested, priority: 'high', called_by: actor, responded_by: null, responded_at: null, resolution: null, created_at: at(), ...extra,
  });
  const [, chip, rita] = members;
  state.orders.push(
    newOrder(nameOf(rita), rita, { 5: 20, 25: 8, 100: 0 }, { table_number: 1, seat_number: 6, created_at: at(-8 * 60000) }),
    newOrder(nameOf(chip), null, { 5: 20, 25: 4, 100: 1 }, { created_at: at(-4 * 60000) }),
  );

  function readOrders(query) {
    const wanted = newest(state.orders).filter((o) => query.include_history === '1' || ['requested', 'racked'].includes(o.stage));
    let orders = wanted;
    if (query.member_id !== undefined) {
      if (!normalizePreorderMemberId(query.member_id)) return refuseCoded(400, 'VALIDATION_ERROR', 'Valid Member ID Is Required');
      const m = findMember(query.member_id);
      if (!m) return refuseCoded(404, 'MEMBER_NOT_FOUND', 'Member Not Found For This Room');
      const names = memberNamesToMatch(m).keys;
      orders = wanted.filter((o) => o.member_id === m.id).map((o) => ({ ...o, matched_by: 'member' }));
      // An order with no member that carries this name is only a possibility, and is marked as one.
      if (query.include_name_matches === '1') orders = orders.concat(wanted.filter((o) => !o.member_id && names.has(ledgerNameKey(o.player_name))).map((o) => ({ ...o, matched_by: 'name' })));
    }
    return ok({ orders, summary: summarizePreorders(orders) });
  }

  function createOrder(body) {
    const player = String(body.player_name || '').trim().slice(0, 80);
    if (!player) return refuseCoded(400, 'VALIDATION_ERROR', 'Player Name Is Required');
    const member = body.member_id ? findMember(body.member_id) : null;
    if (body.member_id && !normalizePreorderMemberId(body.member_id)) return refuseCoded(400, 'VALIDATION_ERROR', 'Valid Member ID Is Required');
    if (body.member_id && !member) return refuseCoded(404, 'MEMBER_NOT_FOUND', 'Member Not Found For This Room');
    const denominations = normalizeDenominations(body.denominations);
    const total = computeDenominationTotal(denominations) || Number(body.total_amount) || 0;
    if (!(total > 0 && total <= MAX_PREORDER_TOTAL)) return refuseCoded(400, 'VALIDATION_ERROR', 'Valid Chip Denomination Breakdown Or Positive Amount Is Required');
    const barred = evaluateMemberStatusOrNotes(member, now());
    if (barred) return barred;
    const table = Number.parseInt(body.table_number, 10);
    const seat = Number.parseInt(body.seat_number, 10);
    const order = newOrder(player, member, denominations, { total_amount: total, table_number: table > 0 ? table : 0, seat_number: seat > 0 ? seat : null, notes: text(body.notes, 180), priority: total >= 1000 ? 'urgent' : 'high' });
    state.orders.push(order);
    finish();
    return ok({ order }, { message: 'Chip Pre-Order Queued For Cage Rack' }, 201);
  }

  function moveOrder(body) {
    const id = String(body.id || body.order_id || '').trim();
    if (!MEMBER_ID_RE.test(id)) return refuseCoded(400, 'VALIDATION_ERROR', 'Valid Chip Pre-Order ID Is Required');
    const order = state.orders.find((o) => o.id === id);
    if (!order) return refuseCoded(404, 'NOT_FOUND', 'Chip Pre-Order Not Found');
    const stage = String(body.stage || '').trim().toLowerCase();
    const check = validateChipPreorderTransition(order.stage, stage);
    if (!check.ok) return refuseCoded(409, 'INVALID_TRANSITION', check.error);
    const over = stage === 'delivered' || stage === 'cancelled';
    Object.assign(order, { stage, status: STATUS[stage], responded_by: cashier.id, responded_at: at(), ...(over ? { resolution: text(body.resolution, 500) || (stage === 'delivered' ? 'Chips Delivered To Player' : 'Pre-Order Cancelled') } : {}) });
    finish(stage === 'delivered' ? 'preorder' : null);
    return ok({ order });
  }

  return { readFills, workFills, workCustody, readOrders, createOrder, moveOrder, tickets: state };
}
