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
 */
import { buildCageZReport, classifyCashTxType, roundMoney } from './cageReport';
import { memberTagFor, memberTagOf, placeMemberTag, stripMemberTags } from './cashMemberTag';
import { drawerExpectedCash, drawerMovesTotal } from './cashierDrawers';
import { isCashTxPaymentMethod, normalizeCashTxPaymentMethod } from './paymentMethods';
import { entryPayoutStatus, isEntryPaid } from './payoutPayments';

export const PRACTICE_VENUE_ID = 'practice';
export const PRACTICE_ROOM_NAME = 'Practice Room';
export const PRACTICE_PIN = '1234';
export const PRACTICE_REFUSAL = 'Not Available In Practice';

const DAY_MS = 86400000;
const DUAL_CUSTODY = 500;
const MAX_AMOUNT = 1000000;
const KEY_RE = /^[A-Za-z0-9_.:-]{8,200}$/;
const LIVE = new Set(['registered', 'seated', 'active', 'bagged']);
const PRE_START = new Set(['scheduled', 'registration', 'registering']);
const MONEY_IN = ['buy_in', 'cash_out', 'add_on', 'time_purchase', 'membership', 'chip_fill', 'table_credit', 'void'];
const TERMS = { daily: 1, monthly: 30, yearly: 365 };

const ok = (data, extra = {}, status = 200) => ({ status, body: { success: true, data, ...extra } });
const refuse = (status, error, code) => ({ status, body: { success: false, ...(code ? { code } : {}), error } });
// The tournament and drawer routes answer with { error: { code, message } }.
const refuseCoded = (status, code, message, extra = {}) => ({ status, body: { success: false, error: { code, message }, ...extra } });
const notInPractice = () => refuseCoded(403, 'PRACTICE_ONLY', PRACTICE_REFUSAL);
const amountOf = (value) => (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '') ? Number(value) : NaN);
const nameOf = (m) => `${m.first_name} ${m.last_name}`;

export function createPracticeRoom({ now = Date.now, onChange = () => {} } = {}) {
  let seq = 0;
  const newId = () => { seq += 1; return `f1c71000-0000-4000-8000-${String(seq).padStart(12, '0')}`; };
  const at = (offsetMs = 0) => new Date(now() + offsetMs).toISOString();
  const dayKey = () => { const d = new Date(now()); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const today = dayKey();

  const cashier = { id: newId(), role: 'manager', venue_id: PRACTICE_VENUE_ID, user_id: null, display_name: 'Practice Cashier', auth_type: 'pin', pin_verified: true, venue_name: PRACTICE_ROOM_NAME, sig: 'practice' };
  const plans = [['daily', 'Day Pass', 10], ['monthly', 'Monthly Club', 40], ['yearly', 'Yearly Club', 360]]
    .map(([tier, name, price], i) => ({ id: newId(), venue_id: PRACTICE_VENUE_ID, tier, name, [`price_${tier}`]: price, is_active: true, sort_order: i, color: '#1054AE' }));
  const member = (first_name, last_name, number, extra = {}) => ({
    id: newId(), venue_id: PRACTICE_VENUE_ID, user_id: null, first_name, last_name, member_number: number, qr_code: `PRACTICE-${number}`,
    phone: '(555) 555-0100', membership_tier: null, membership_status: 'none', membership_expires: null, time_balance_minutes: 0,
    comp_balance: 0, comp_lifetime_earned: 0, id_expiry: '2099-12-31', id_expired: false, is_banned: false, ...extra,
  });
  const members = [
    member('Penny', 'Practice', 'PR-1001', { membership_tier: 'monthly', membership_status: 'active', membership_expires: at(12 * DAY_MS), time_balance_minutes: 120, comp_balance: 15, comp_lifetime_earned: 60 }),
    member('Chip', 'Stackwell', 'PR-1002'),
    member('Rita', 'Rehearsal', 'PR-1003', { membership_tier: 'monthly', membership_status: 'expired', membership_expires: at(-9 * DAY_MS), time_balance_minutes: 30 }),
    member('Winnie', 'Testwinner', 'PR-1004', { membership_tier: 'yearly', membership_status: 'active', membership_expires: at(200 * DAY_MS), time_balance_minutes: 300, comp_balance: 40, comp_lifetime_earned: 250 }),
    member('Oldie', 'Expired-Card', 'PR-1005', { id_expiry: '2020-01-31', id_expired: true }),
    member('Barry', 'Banned-Example', 'PR-1006', { membership_status: 'banned', is_banned: true }),
  ];
  const [penny, , rita, winnie] = members;
  const tables = [1, 2, 3, 7].map((n) => ({
    id: newId(), venue_id: PRACTICE_VENUE_ID, table_number: n, table_name: `Table ${n}`, max_seats: 9, status: n === 3 ? 'available' : 'in_use', game_type: 'nlh', stakes: '1/2',
  }));
  const event = (name, status, buyin_amount, buyin_fee, startMs) => ({
    id: newId(), venue_id: PRACTICE_VENUE_ID, name, status, buyin_amount, buyin_fee, scheduled_start: at(startMs), starting_chips: 20000, max_entries: 50,
    allows_reentry: true, rebuy_amount: 0, addon_amount: 0, settings: {},
  });
  const nightly = event('Practice Nightly', 'registration', 80, 20, 2 * 3600000);
  const turbo = event('Practice Turbo', 'running', 40, 10, -3 * 3600000);
  const tournaments = [nightly, turbo];
  const entry = (tournament, m, extra = {}) => ({
    id: newId(), tournament_id: tournament.id, player_id: null, player_name: typeof m === 'string' ? m : nameOf(m), status: 'registered', table_number: null, seat_number: null,
    registered_at: at(), addon_taken: false, payout_amount: null, payout_status: null, paid_at: null, metadata: typeof m === 'string' ? {} : { member_id: m.id }, ...extra,
  });
  const ritaEntry = entry(nightly, rita, { registered_at: at(-50 * 60000) });
  const winnieEntry = entry(turbo, winnie, { status: 'eliminated', finish_position: 3, payout_position: 3, payout_amount: 150, registered_at: at(-190 * 60000) });
  const entries = [ritaEntry, winnieEntry, entry(turbo, 'Sam Seatfiller', { status: 'seated', table_number: 7, seat_number: 2, registered_at: at(-185 * 60000) })];

  let openingBank = 2000;
  const ledger = [];
  const drawers = [];
  const moves = [];
  const sales = []; // membership and time sales, so a void can put the card back
  const answered = new Map(); // idempotency key -> { row or id, intent }
  const done = new Set(); // the tasks PracticeCashier.jsx ticks off
  const bonusDone = new Set(); // advanced compliance drills

  const drawerFor = (staff) => drawers.find((d) => d.status === 'open' && d.staff_id === staff.id)?.id || null;
  const write = (row) => {
    const saved = {
      id: newId(), venue_id: PRACTICE_VENUE_ID, session_id: null, member_id: undefined, table_number: null, seat_number: null, payment_method: 'cash', notes: null,
      voided_at: null, voided_by: null, void_reason: null, created_at: at(), processed_by: cashier.id, drawer_id: drawerFor(cashier), void_drawer_id: null, chip_count: row.amount, ...row,
    };
    ledger.unshift(saved);
    return saved;
  };
  const voidRow = (row, reason) => Object.assign(row, { voided_at: at(), voided_by: cashier.id, void_reason: reason, void_drawer_id: drawerFor(cashier) });
  const present = (row) => ({ ...row, type: classifyCashTxType(row), effective_type: classifyCashTxType(row), staff_name: cashier.display_name, authorized_by: cashier.display_name, previous_dealer_name: row.receipt_previous_dealer?.dealer_name || null });
  const changed = () => onChange();
  const finish = (task) => { if (task) done.add(task); changed(); };
  const finishBonus = (drill) => { if (drill) bonusDone.add(drill); changed(); };
  const buyInNote = (t, e) => `Tournament: ${t.name} (Buy-In: $${t.buyin_amount}, Fee: $${t.buyin_fee}) (ID: ${e.id})`;
  const tagged = (note, memberId) => placeMemberTag(note, memberId ? memberTagFor(memberId) : '') || null;

  // What happened earlier today, oldest first.
  write({ player_name: nameOf(winnie), type: 'buy_in', amount: 50, notes: tagged(buyInNote(turbo, winnieEntry), winnie.id), created_at: at(-190 * 60000), tournament_id: turbo.id });
  write({ player_name: nameOf(rita), type: 'buy_in', amount: 100, notes: tagged(buyInNote(nightly, ritaEntry), rita.id), created_at: at(-50 * 60000), tournament_id: nightly.id });
  write({ player_name: 'Walk-Up', type: 'buy_in', amount: 100, payment_method: 'card', created_at: at(-45 * 60000) });
  write({ player_name: nameOf(penny), type: 'buy_in', amount: 200, notes: tagged('', penny.id), created_at: at(-40 * 60000) });

  const findMember = (id) => members.find((m) => m.id === String(id || '').toLowerCase());
  const keyOf = (headers) => { const k = String(headers['x-idempotency-key'] || '').trim(); return KEY_RE.test(k) ? k : null; };
  // The terminal is signed in as a cashier; the PIN pad answers as a manager.
  const isManager = (headers, body) => Boolean(headers['x-staff-override'] || body.override_staff_session);
  const needsManager = (headers, body, amount, what) => (Number(amount) > DUAL_CUSTODY && !isManager(headers, body)
    ? `Manager Or Owner PIN Required For ${what} Over ${DUAL_CUSTODY}` : '');

  function summary() {
    const z = buildCageZReport(ledger, openingBank);
    return { ...z, net_cash_flow: roundMoney(z.expected_cash_drawer - openingBank) };
  }

  function readLedger(query) {
    if (query.attempt_key !== undefined) {
      const row = answered.get(query.attempt_key)?.row || null;
      return ok({ recorded: Boolean(row), transaction: row && present(row) });
    }
    const rows = [...ledger].sort((a, b) => b.created_at.localeCompare(a.created_at));
    if (query.member_id !== undefined) {
      const m = findMember(query.member_id);
      if (!m) return refuse(404, 'Member Not Found For This Room');
      return ok(rows.filter((r) => memberTagOf(r.notes) === m.id).map((r) => ({ ...present(r), matched_by: 'member' })));
    }
    const list = query.player_name ? rows.filter((r) => r.player_name === query.player_name) : rows;
    const offset = Number(query.offset) || 0;
    const limit = Number(query.limit) || 100;
    return ok(list.slice(offset, offset + limit).map(present), {
      total_count: list.length, business_date: today, business_today: today, day_closed: false, room_open: true, summary: summary(),
    });
  }

  function sell(body, headers) {
    const { type } = body;
    const amount = amountOf(body.amount);
    const tableOp = type === 'chip_fill' || type === 'table_credit';
    const table = Number.parseInt(body.table_number, 10);
    const player = String(body.player_name || '').trim() || (tableOp && table ? `Table ${table}` : '');
    if (!player || !type) return refuse(400, 'Venue ID, Player Name, And Type Required');
    if (type === 'membership') return refuse(409, 'Refresh The Cashier To Process A Membership Sale');
    if (!MONEY_IN.includes(type)) return refuse(400, 'Invalid Transaction Type');
    if (tableOp && !(table > 0)) return refuse(400, 'Valid Table Number Required');
    const key = keyOf(headers);
    if (!key) return refuse(400, 'Idempotency Key Is Required', 'IDEMPOTENCY_KEY_REQUIRED');
    if (!Number.isFinite(amount) || amount < 0 || amount > MAX_AMOUNT) return refuse(400, 'Invalid Transaction Amount');
    if (['buy_in', 'cash_out', 'chip_fill', 'table_credit'].includes(type) && amount <= 0) return refuse(400, 'Amount Must Be Greater Than Zero');
    const unapproved = tableOp && needsManager(headers, body, amount, type === 'chip_fill' ? 'A Chip Fill' : 'A Table Credit');
    if (unapproved) return refuse(403, unapproved, 'MANAGER_APPROVAL_REQUIRED');
    if (body.member_id && !findMember(body.member_id)) return refuse(404, 'Member Not Found For This Room', 'MEMBER_NOT_FOUND');
    const before = answered.get(key)?.row;
    if (before) {
      if (classifyCashTxType(before) !== type || Number(before.amount) !== roundMoney(amount) || before.player_name !== player) {
        return refuse(409, 'Idempotency Key Was Already Used For A Different Transaction', 'IDEMPOTENCY_KEY_REUSED');
      }
      return ok(present(before), { replayed: true });
    }
    let notes = stripMemberTags(body.notes) || '';
    if (tableOp) {
      const prefix = type === 'chip_fill' ? '[CHIP FILL]' : '[TABLE CREDIT]';
      notes = `${prefix} Table #${table}${notes ? ` - ${notes}` : ''}`;
    } else notes = tagged(notes, body.member_id);
    const row = write({
      player_name: player, type, amount: roundMoney(amount), payment_method: normalizeCashTxPaymentMethod(body.payment_method, tableOp ? 'chips' : 'cash'), notes: notes || null,
      table_number: table > 0 ? table : null, ...(type === 'table_credit' ? { receipt_previous_dealer: { dealer_name: 'Dee Dealer-Example' } } : {}),
    });
    answered.set(key, { row });
    if (amount > DUAL_CUSTODY && isManager(headers, body)) bonusDone.add('dual_custody');
    finish(type === 'buy_in' || type === 'cash_out' ? type : null);
    return ok(present(row), {}, 201);
  }

  function setOpeningBank(body, headers) {
    if (!isManager(headers, body)) return refuse(403, 'Manager Or Owner PIN Required For Opening Bank', 'MANAGER_APPROVAL_REQUIRED');
    const bank = cashOf(body.opening_bank);
    if (bank === null) return refuse(400, 'Opening Bank Must Be Between $0 And $10,000,000', 'INVALID_OPENING_BANK');
    if (body.business_date !== undefined && body.business_date !== null && body.business_date !== ''
      && String(body.business_date).trim() !== today) {
      return refuse(409, 'Business Day Changed, Refresh Before Saving Opening Bank', 'BUSINESS_DATE_CHANGED');
    }
    openingBank = bank;
    finishBonus('dual_custody');
    return ok({ business_date: today, opening_bank: openingBank });
  }

  /** The reversal a database settlement writes beside a voided card sale. */
  const reversal = (row) => write({ player_name: row.player_name, type: 'void', amount: row.amount, payment_method: row.payment_method, notes: `VOID - TX #${row.id}: ${row.notes}` });

  function voidSale(path, body, headers) {
    const row = ledger.find((r) => r.id === body.transaction_id);
    if (!body.transaction_id) return refuse(400, 'Transaction ID Required');
    if (!row) return refuse(404, 'Transaction Not Found');
    if (row.type === 'void') return refuse(400, 'Cannot Void A Void Audit Record');
    const sale = sales.find((s) => s.row === row);
    const kind = path.endsWith('/membership') ? 'membership' : path.endsWith('/prepaid') ? 'time' : undefined;
    if (sale?.kind !== kind) return refuse(409, 'Refresh The Cashier Before Voiding This Sale');
    if (row.voided_at) return refuse(400, 'Transaction Already Voided');
    const unapproved = needsManager(headers, body, row.amount, 'A Void');
    if (unapproved) return refuse(403, unapproved, 'MANAGER_APPROVAL_REQUIRED');
    const reason = String(body.void_reason || '').trim();
    if (!reason) return refuse(400, 'Enter A Reason For The Void Or Refund', 'VOID_REASON_REQUIRED');
    if (sale?.kind === 'membership' && sale.member.membership_expires !== sale.expires) return refuse(409, 'The Membership Changed After This Sale. No Refund Was Posted.', 'MEMBERSHIP_NOT_POSTED');
    voidRow(row, reason);
    if (Number(row.amount) > DUAL_CUSTODY && isManager(headers, body)) bonusDone.add('dual_custody');
    let extra = {};
    if (sale) {
      const data = { ...present(row), void_transaction_id: reversal(row).id };
      const m = sale.member;
      if (sale.kind === 'time') {
        m.time_balance_minutes -= sale.minutes;
        extra = { prepaid_settled: true, prepaid_balance: m.time_balance_minutes, prepaid_member_id: m.id };
      } else {
        Object.assign(m, sale.before);
        extra = { membership_settled: true, membership_member_id: m.id, membership: { ...sale.before } };
      }
      finish('refund');
      return ok(data, extra);
    }
    finish('refund');
    return ok(present(row), extra);
  }

  function sellTime(body, headers) {
    const { member_id, minutes, operation_id } = body.prepaid_card || {};
    const amount = amountOf(body.amount);
    const key = keyOf(headers);
    const m = findMember(member_id);
    if (body.type !== 'time_purchase' || !m || key !== `prepaid_${operation_id}` || !Number.isInteger(minutes) || minutes < 1 || !(amount > 0)) return refuse(400, 'Invalid Prepaid Card Purchase');
    const settled = { prepaid_settled: true, prepaid_member_id: m.id };
    const before = answered.get(key)?.row;
    if (before) return ok(present(before), { ...settled, prepaid_balance: m.time_balance_minutes, replayed: true });
    const row = write({ player_name: nameOf(m), type: 'time_purchase', amount: roundMoney(amount), payment_method: normalizeCashTxPaymentMethod(body.payment_method), notes: tagged(`Time Purchase: ${minutes} Minutes`, m.id), prepaid_receipt_id: newId() });
    m.time_balance_minutes += minutes;
    sales.push({ kind: 'time', row, member: m, minutes });
    answered.set(key, { row });
    finishBonus('add_time');
    return ok(present(row), { ...settled, prepaid_balance: m.time_balance_minutes }, 201);
  }

  const card = (m) => ({ membership_tier: m.membership_tier, membership_status: m.membership_status, membership_expires: m.membership_expires });

  /** commander_membership_price, without promo codes: renewals add on, a change credits the unused days of the sale that set the date. */
  function priceMembership(m, plan) {
    const price = plan[`price_${plan.tier}`];
    const days = TERMS[plan.tier];
    const active = m.membership_status === 'active' && Date.parse(m.membership_expires) > now();
    let kind = 'new';
    let starts = now();
    let credit = 0;
    if (active && m.membership_tier === plan.tier) { kind = 'renewal'; starts = Date.parse(m.membership_expires); } else if (active) {
      kind = 'change';
      const sale = sales.find((s) => s.kind === 'membership' && s.member === m && !s.row.voided_at && s.expires === m.membership_expires);
      if (sale) {
        const term = TERMS[sale.plan.tier] * DAY_MS;
        kind = 'upgrade';
        credit = Math.min(price, roundMoney((sale.row.amount * Math.min(term, Math.max(0, Date.parse(m.membership_expires) - now()))) / term));
      }
    }
    return {
      kind, plan_id: plan.id, plan_name: plan.name, tier: plan.tier, term_days: days, list_price: price, upgrade_credit: credit, promo_discount: 0,
      final_price: roundMoney(price - credit), promo_code_id: null, promo_code: null, promo_label: null, starts_at: new Date(starts).toISOString(),
      expires_at: new Date(starts + days * DAY_MS).toISOString(), current_tier: m.membership_tier, current_expires: m.membership_expires,
    };
  }

  function quoteMembership(query) {
    const m = findMember(query.member_id);
    const plan = plans.find((p) => p.id === query.plan_id);
    if (!m) return refuse(404, 'Member Not Found');
    if (query.promo_code) return ok({ member_id: m.id, quote: null, quote_error: 'Promo Code Not Found' });
    return ok({ member_id: m.id, quote: plan ? priceMembership(m, plan) : null, quote_error: plan ? null : 'Membership Plan Is Unavailable At This Club' });
  }

  function sellMembership(body, headers) {
    const key = keyOf(headers);
    const m = findMember(body.member_id);
    const plan = plans.find((p) => p.id === body.plan_id);
    if (body.type !== 'membership' || !m || !plan || key !== `membership_${body.operation_id}` || !isCashTxPaymentMethod(body.payment_method)) return refuse(400, 'Invalid Membership Purchase');
    const answer = (row, extra, status) => ok(present(row), { membership_settled: true, membership_member_id: m.id, membership: card(m), membership_plan_name: plan.name, membership_expires_at: m.membership_expires, ...extra }, status);
    const before = answered.get(key)?.row;
    if (before) return answer(before, { replayed: true }, 200);
    if (body.promo_code) return refuse(409, 'Promo Code Not Found', 'MEMBERSHIP_NOT_POSTED');
    const quote = priceMembership(m, plan);
    if (Math.abs(amountOf(body.amount) - quote.final_price) > 0.01) return refuse(409, 'Membership Price Changed Or Is Unavailable. Refresh Pricing.', 'MEMBERSHIP_NOT_POSTED');
    const prior = card(m);
    const row = write({ player_name: nameOf(m), type: 'membership', amount: quote.final_price, payment_method: body.payment_method, notes: tagged(`Membership: ${plan.name}`, m.id) });
    Object.assign(m, { membership_tier: plan.tier, membership_status: 'active', membership_expires: quote.expires_at });
    sales.push({ kind: 'membership', row, member: m, before: prior, plan, expires: quote.expires_at });
    answered.set(key, { row });
    finishBonus('membership');
    return answer(row, { membership_sale_kind: quote.kind, membership_upgrade_credit: quote.upgrade_credit, membership_promo_discount: 0 }, 201);
  }

  // ── Tournaments ──
  const entryRows = (e) => ledger.filter((r) => r.type === 'buy_in' && !r.voided_at && String(r.notes).includes(`(ID: ${e.id})`));
  const entryFor = (t, memberId) => {
    const mine = entries.filter((e) => e.tournament_id === t.id && e.metadata.member_id === memberId && e.status !== 'cancelled');
    return mine.find((e) => LIVE.has(e.status)) || mine[mine.length - 1] || null;
  };

  function register(t, body) {
    const key = String(body.idempotency_key || '');
    const seated = (e) => (e.table_number ? { table_number: e.table_number, seat_number: e.seat_number } : undefined);
    const before = key && answered.get(`register:${t.id}:${key}`)?.entry;
    if (before) return ok({ entry: before, replayed: true, seat_assignment: seated(before), message: 'Registered.' });
    const m = body.member_id ? findMember(body.member_id) : null;
    if (body.member_id && !m) return refuseCoded(404, 'MEMBER_NOT_FOUND', 'Member Not Found');
    if (m?.is_banned) return refuseCoded(403, 'MEMBER_BANNED', 'Member Is Banned From This Venue');
    const player = m ? nameOf(m) : String(body.player_name || '').trim();
    if (!player) return refuseCoded(400, 'VALIDATION_ERROR', 'Player Name Is Required');
    const held = m ? entryFor(t, m.id) : null;
    if (held && LIVE.has(held.status)) return refuseCoded(400, 'ALREADY_REGISTERED', 'Already Registered');
    if (body.reentry_of && held?.id !== body.reentry_of) return refuseCoded(400, 'INVALID_REENTRY', 'That Entry Cannot Be Re-Entered');
    const running = t.status === 'running';
    const taken = new Set(entries.filter((e) => e.tournament_id === t.id && LIVE.has(e.status)).map((e) => e.seat_number));
    const seat = [1, 2, 3, 4, 5, 6, 7, 8, 9].find((n) => !taken.has(n));
    const e = entry(t, m || player, running && seat ? { status: 'seated', table_number: 7, seat_number: seat, current_chips: t.starting_chips } : {});
    if (body.reentry_of) Object.assign(e.metadata, { is_reentry: true, reentry_of: body.reentry_of });
    entries.push(e);
    const row = write({ player_name: player, type: 'buy_in', amount: t.buyin_amount + t.buyin_fee, payment_method: normalizeCashTxPaymentMethod(body.payment_method), notes: tagged(buyInNote(t, e), m?.id), tournament_id: t.id });
    if (key) answered.set(`register:${t.id}:${key}`, { row, entry: e });
    finish('register');
    return ok({ entry: e, seat_assignment: seated(e), is_reentry: Boolean(body.reentry_of) || undefined, message: 'Registered.' }, {}, 201);
  }

  function cancelEntry(t, body, headers) {
    const e = entries.find((x) => x.id === body.entry_id && x.tournament_id === t.id);
    if (!e) return refuseCoded(404, 'NOT_FOUND', 'Entry Not Found');
    if (e.status === 'cancelled') return ok({ message: 'Registration Was Already Cancelled', already_cancelled: true, refund: null });
    if (!LIVE.has(e.status)) return refuseCoded(409, 'ENTRY_NOT_LIVE', 'This Entry Already Has A Result. Only A Live Registration Can Be Cancelled');
    const keep = body.keep_buy_in === true;
    let refund = null;
    if (PRE_START.has(t.status) && !keep) {
      const rows = entryRows(e);
      const total = roundMoney(rows.reduce((sum, r) => sum + Number(r.amount), 0));
      const unapproved = needsManager(headers, body, total, 'Refunding A Buy-In');
      if (unapproved) return refuseCoded(403, 'MANAGER_APPROVAL_REQUIRED', unapproved);
      rows.forEach((r) => voidRow(r, `Registration Cancelled: ${String(body.reason || '').trim()}`));
      if (total > DUAL_CUSTODY && isManager(headers, body)) bonusDone.add('dual_custody');
      refund = { voided_count: rows.length, refunded_amount: total };
    }
    Object.assign(e, { status: 'cancelled', table_number: null, seat_number: null });
    finish('cancel');
    return ok({ message: 'Registration Cancelled', refund, buy_in_kept: keep, promoted_alternate: null });
  }

  function payEntry(t, e, body, headers) {
    const row = e.metadata.payout_transaction_id && ledger.find((r) => r.id === e.metadata.payout_transaction_id);
    const receipt = (paid, extra = {}) => ({
      entry_id: e.id, tournament_name: t.name, player_name: e.player_name, position: e.payout_position, amount: Number(paid.amount), payout_amount: e.payout_amount, payment_method: paid.payment_method,
      transaction_id: paid.id, paid_at: paid.created_at, staff_name: cashier.display_name, total_invested: t.buyin_amount + t.buyin_fee, payout_status: entryPayoutStatus(e), ...extra,
    });
    if (body.action === 'receipt') return row ? ok(receipt(row)) : refuseCoded(404, 'PAID_RECEIPT_UNAVAILABLE', 'No Verified Current Payment Receipt Was Found.');
    if (body.action === 'void') {
      if (!row) return refuseCoded(409, 'NOT_PAID', `${e.player_name} Has No Payment To Void.`);
      voidRow(row, String(body.reason || 'Payment Voided').trim());
      if (Number(row.amount) > DUAL_CUSTODY && isManager(headers, body)) bonusDone.add('dual_custody');
      Object.assign(e, { payout_status: 'voided', paid_at: null });
      delete e.metadata.payout_transaction_id;
      finish('refund');
      return ok({ entry: e, entry_id: e.id, voided_transaction: { id: row.id, amount: Number(row.amount) }, message: `${e.player_name} Is Owed Again.` });
    }
    if (!(e.payout_amount > 0)) return refuseCoded(400, 'NO_PAYOUT_AMOUNT', `${e.player_name} Has No Payout Amount Recorded. Record The Payout On The Payouts Screen First, Then Pay.`);
    if (isEntryPaid(e) && !body.force) return refuseCoded(409, 'ALREADY_PAID', `${e.player_name} Was Already Paid ${e.payout_amount}. Void That Payment First, Then Pay Again.`);
    const amount = body.amount === undefined ? e.payout_amount : roundMoney(body.amount);
    if (!(amount > 0)) return refuseCoded(400, 'VALIDATION_ERROR', 'amount Must Be A Positive Number');
    if (amount > e.payout_amount) return refuseCoded(400, 'AMOUNT_EXCEEDS_OWED', `${e.payout_amount} Is Recorded For ${e.player_name} But ${amount} Was Entered. The Most This Entry Can Be Paid Is ${e.payout_amount}.`);
    if (row) {
      const unapproved = needsManager(headers, body, row.amount, 'Re-Paying A Prize');
      if (unapproved) return refuseCoded(403, 'MANAGER_APPROVAL_REQUIRED', unapproved);
      if (Number(row.amount) > DUAL_CUSTODY && isManager(headers, body)) bonusDone.add('dual_custody');
      voidRow(row, 'Re-Paid');
    }
    const paid = write({ player_name: e.player_name, type: 'cash_out', amount, payment_method: normalizeCashTxPaymentMethod(body.payment_method), notes: tagged(`Tournament Payout: ${e.player_name} (ID: ${e.id}) | Place ${e.payout_position} | Event: ${t.name}`, e.metadata.member_id), tournament_id: t.id });
    Object.assign(e, { payout_status: 'paid', paid_at: paid.created_at });
    e.metadata.payout_transaction_id = paid.id;
    finishBonus('payout');
    return ok(receipt(paid, { entry: e, variance: roundMoney(amount - e.payout_amount), replayed: false, message: `${e.player_name} Paid ${amount}.` }));
  }

  function tournament(method, parts, query, body, headers) {
    if (method === 'GET' && parts.length === 0) {
      const wanted = !query.status || query.status === 'all' ? null : query.status.split(',');
      return ok({ tournaments: tournaments.filter((t) => !wanted || wanted.includes(t.status)), next_cursor: null, truncated: false });
    }
    if (method === 'GET' && parts[0] === 'player-entries') {
      const m = findMember(query.member_id);
      const wanted = query.open === '1' ? null : String(query.tournament_ids || '').split(',');
      const found = {};
      for (const t of tournaments.filter((row) => !wanted || wanted.includes(row.id))) {
        const e = m && entryFor(t, m.id);
        if (e) found[t.id] = { entry_id: e.id, status: e.status, table_number: e.table_number, seat_number: e.seat_number, addon_taken: false };
      }
      return ok({ entries: found, ...(wanted ? {} : { tournaments: Object.fromEntries(tournaments.map((t) => [t.id, { name: t.name, status: t.status }])) }) });
    }
    const t = tournaments.find((row) => row.id === parts[0]);
    if (!t) return /^[0-9a-f-]{36}$/i.test(parts[0]) ? refuseCoded(404, 'NOT_FOUND', 'Tournament Not Found') : notInPractice();
    const [, what, entryId, action] = parts;
    if (method === 'GET' && !what) return ok({ tournament: t });
    if (method === 'GET' && what === 'entries' && !entryId) return ok({ entries: entries.filter((e) => e.tournament_id === t.id) });
    if (method === 'POST' && what === 'register' && !entryId) return register(t, body);
    if (method === 'DELETE' && what === 'entries' && !entryId) return cancelEntry(t, body, headers);
    if (method === 'POST' && what === 'entries' && action === 'pay') {
      const e = entries.find((x) => x.id === entryId && x.tournament_id === t.id);
      return e ? payEntry(t, e, body, headers) : refuseCoded(404, 'NOT_FOUND', 'Entry Not Found In This Tournament');
    }
    return notInPractice();
  }

  // ── Cashier drawers ──
  const drawerMoves = (d) => moves.filter((m) => m.drawer_id === d.id);
  const drawerCash = (d) => drawerExpectedCash(d, ledger, drawerMoves(d));
  const cashOf = (value) => { const n = amountOf(value); return Number.isFinite(n) && n >= 0 && n <= 10000000 ? roundMoney(n) : null; };

  function readDrawers() {
    return ok({
      // The terminal is a cashier, so the count is blind: expected cash only after closing.
      business_date: today, can_manage: false, room: null,
      drawers: drawers.map((d) => ({
        id: d.id, staff_id: d.staff_id, staff_name: d.staff_name, status: d.status, mine: true, business_date: today, opened_at: d.opened_at, closed_at: d.closed_at,
        opening_cash: d.opening_cash, moves: d.status === 'closed' ? null : drawerMovesTotal(drawerMoves(d)), expected_cash: d.expected_cash, counted_cash: d.counted_cash, variance: d.variance, variance_note: d.variance_note,
      })),
    });
  }

  function workDrawer(body, headers) {
    const key = keyOf(headers);
    const { action } = body;
    if (action === 'open') {
      const opening = cashOf(body.opening_cash);
      if (opening === null) return refuseCoded(400, 'INVALID_AMOUNT', 'Enter The Opening Cash In The Drawer');
      if (!key) return refuseCoded(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency Key Is Required');
      const held = drawers.find((d) => d.status !== 'closed');
      if (held) return held.key === key ? ok({ drawer_id: held.id }, { replayed: true }) : refuseCoded(409, 'DRAWER_ALREADY_OPEN', 'This Cashier Already Has A Drawer Open. Close It First');
      const d = { id: newId(), key, staff_id: cashier.id, staff_name: cashier.display_name, status: 'open', opening_cash: opening, opened_at: at(), closed_at: null, expected_cash: null, counted_cash: null, variance: null, variance_note: null };
      drawers.push(d);
      finish();
      return ok({ drawer_id: d.id }, {}, 201);
    }
    if (!['move', 'close', 'reopen'].includes(action)) return refuseCoded(400, 'VALIDATION_ERROR', 'Unknown Drawer Action');
    const d = drawers.find((x) => x.id === body.drawer_id);
    if (!d) return refuseCoded(404, 'NOT_FOUND', 'Drawer Not Found In This Room');
    if (action === 'move') {
      const amount = cashOf(body.amount);
      if (!amount || !['add', 'drop'].includes(body.direction)) return refuseCoded(400, 'INVALID_AMOUNT', 'Enter An Amount Above Zero');
      if (!key) return refuseCoded(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency Key Is Required');
      const signed = body.direction === 'add' ? amount : -amount;
      const before = moves.find((m) => m.key === key);
      if (before) return before.drawer_id === d.id && before.amount === signed ? ok({ drawer_id: d.id }, { replayed: true }) : refuseCoded(409, 'IDEMPOTENCY_KEY_REUSED', 'Idempotency Key Was Already Used For A Different Move');
      if (d.status !== 'open') return refuseCoded(409, 'DRAWER_NOT_OPEN', 'This Drawer Is Not Open');
      moves.push({ key, drawer_id: d.id, amount: signed });
      finish();
      return ok({ drawer_id: d.id }, {}, 201);
    }
    if (action === 'reopen') {
      if (d.status !== 'counting') return refuseCoded(409, 'DRAWER_CHANGED', 'Only A Drawer Being Counted Can Go Back To Open');
      d.status = 'open';
      return ok({ drawer_id: d.id });
    }
    const counted = cashOf(body.counted_cash);
    if (counted === null) return refuseCoded(400, 'INVALID_AMOUNT', 'Enter The Cash Counted In The Drawer');
    const closed = (extra) => ok({ drawer_id: d.id, staff_name: d.staff_name, expected_cash: d.expected_cash, counted_cash: d.counted_cash, variance: d.variance }, extra);
    if (d.status === 'closed') return d.counted_cash === counted ? closed({ replayed: true }) : refuseCoded(409, 'DRAWER_CLOSED', 'This Drawer Is Already Closed');
    d.status = 'counting';
    const expected = drawerCash(d);
    const note = String(body.note || '').trim();
    if (counted !== expected && !note) return refuseCoded(409, 'VARIANCE_NOTE_REQUIRED', 'The Count Does Not Match. Count Again, Or Add A Note To Close It');
    Object.assign(d, { status: 'closed', closed_at: at(), expected_cash: expected, counted_cash: counted, variance: roundMoney(counted - expected), variance_note: note || null });
    finish('drawer');
    return closed();
  }

  // ── Players and room ──
  function scan(body) {
    const code = String(body.qr_code || body.code || '').trim().toLowerCase();
    if (!code) return refuse(400, 'QR Code Is Required');
    const m = members.find((x) => [x.qr_code, x.member_number, x.id].some((v) => v.toLowerCase() === code));
    if (!m) return refuse(404, 'Member Not Found', 'NOT_FOUND');
    if (m.is_banned) return refuse(403, 'Member Is Banned From This Venue', 'MEMBER_BANNED');
    return ok({ member: { ...m }, active_table_number: null, active_seat_number: null });
  }

  function search(query) {
    const q = String(query.q || '').trim().toLowerCase();
    return ok(members.filter((m) => !q || nameOf(m).toLowerCase().includes(q) || m.member_number.toLowerCase().includes(q)).slice(0, Number(query.limit) || 10).map((m) => ({ ...m, name: nameOf(m) })));
  }

  const settings = () => ok({
    venue_id: PRACTICE_VENUE_ID, venue_name: PRACTICE_ROOM_NAME, venue_type: 'club', room_open: true, club_logo_url: null, time_billing_rate: 12,
    bulk_time_packages: [{ name: '5 Hour Package', hours: 5, price: 50 }, { name: '20 Hour Package', hours: 20, price: 180 }],
    dual_custody_threshold: DUAL_CUSTODY, desk_customization: {}, venue_profile: { id: PRACTICE_VENUE_ID, name: PRACTICE_ROOM_NAME, venue_type: 'club' },
  });

  function route(method, path, query, body, headers) {
    const [area, ...rest] = path.split('/');
    const what = `${method} ${path}`;
    if (what === 'POST staff/verify-pin') {
      const valid = String(body.pin_code) === PRACTICE_PIN;
      return ok({ valid, staff: valid ? { ...cashier } : null, permissions: null });
    }
    // Same wall as denyCrossVenue: a request made for a real room is never recorded here.
    const venue = query.venue_id ?? body.venue_id;
    if (venue !== undefined && String(venue) !== PRACTICE_VENUE_ID) return refuseCoded(403, 'WRONG_VENUE', 'That Belongs To A Different Venue');
    if (area === 'tournaments') return tournament(method, rest, query, body, headers);
    if (method === 'GET' && area === 'members' && rest.length === 1 && rest[0] !== 'search') {
      const m = findMember(rest[0]);
      if (m) return ok({ member: { ...m } });
      return /^[0-9a-f-]{36}$/i.test(rest[0]) ? refuse(404, 'Member Not Found') : notInPractice();
    }
    switch (what) {
      case 'GET settings': return settings();
      case 'GET membership-plans': return ok({ plans: plans.map((p) => ({ ...p })) });
      case 'GET memberships/lifecycle': return quoteMembership(query);
      case 'GET members/search': return search(query);
      case 'POST members/scan': return scan(body);
      case 'GET tables': return ok({ tables: tables.map((t) => ({ ...t })) });
      case 'GET cashier': return readLedger(query);
      case 'POST cashier': return sell(body, headers);
      case 'POST cashier/prepaid': return sellTime(body, headers);
      case 'POST cashier/membership': return sellMembership(body, headers);
      case 'PATCH cashier': return body.action === 'set_opening_bank' ? setOpeningBank(body, headers) : voidSale(path, body, headers);
      case 'PATCH cashier/prepaid': case 'PATCH cashier/membership': return voidSale(path, body, headers);
      case 'GET cashier/drawers': return readDrawers();
      case 'POST cashier/drawers': return workDrawer(body, headers);
      case 'GET cashier/chip-preorder': return ok({ orders: [], summary: { requested_count: 0, racked_count: 0, total_value: 0 } });
      case 'GET cashier/receipt': {
        const row = ledger.find((r) => r.id === query.transaction_id);
        return row ? ok({ type: 'single', venue_name: PRACTICE_ROOM_NAME, transaction: { ...present(row), timestamp: row.created_at } }) : refuse(404, 'Transaction Not Found');
      }
      default: return notInPractice();
    }
  }

  return {
    /** { method, path: 'cashier/drawers', query, body, headers (lower-case names) } -> { status, body } */
    answer({ method = 'GET', path = '', query = {}, body = {}, headers = {} } = {}) {
      const answer = route(String(method).toUpperCase(), path, query, body && typeof body === 'object' ? body : {}, headers);
      // A copy, as from a server: a screen can never hold the room's own rows.
      return { status: answer.status, body: JSON.parse(JSON.stringify(answer.body)) };
    },
    done,
    bonusDone,
    ledger, drawers, moves,
    get openingBank() { return openingBank; },
    summary, members, tournaments, entries, drawerCash,
  };
}
