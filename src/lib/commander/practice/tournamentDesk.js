/** Practice tournaments at the cage: entries, rebuys, add-ons, payouts and satellite vouchers. */
import { rebuyPrice } from '../rebuyPrice';
import { roundMoney } from '../cageReport';
import { extractSatelliteVoucherToken } from '../hardwareWedge';
import { BUY_IN_PAYMENT_TEXT, buyInPaymentMethod, normalizeCashTxPaymentMethod } from '../paymentMethods';
import { entryPayoutStatus, isEntryPaid } from '../payoutPayments';
import { liveTournamentRows } from '../liveTournaments';
import { MEMBER_ID_RE, nameOf, notInPractice, ok, refuseCoded } from './answers';

const LIVE = new Set(['registered', 'seated', 'active', 'bagged']);
const PRE_START = new Set(['scheduled', 'registration', 'registering']);
const OPEN = new Set([...PRE_START, 'running']);

export function tournamentDesk(room) {
  const { ledger, entries, tournaments, vouchers, answered, cashier, at, newEntry: entry, findMember, needsManager, countManager, idStop, write, voidRow, buyInNote, tagged, finish, finishBonus } = room;
  const stopped = ({ refused }) => (refused ? refuseCoded(refused.status, refused.code, refused.message) : null);
  const entryRows = (e) => ledger.filter((r) => (r.type === 'buy_in' || r.type === 'add_on') && !r.voided_at && String(r.notes).includes(`(ID: ${e.id})`));
  const entryFor = (t, memberId) => {
    const mine = entries.filter((e) => e.tournament_id === t.id && e.metadata.member_id === memberId && e.status !== 'cancelled');
    return mine.find((e) => LIVE.has(e.status)) || mine[mine.length - 1] || null;
  };

  function register(t, body, headers) {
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
    const method = buyInPaymentMethod(body.payment_method);
    if (!method) return refuseCoded(400, 'INVALID_PAYMENT_METHOD', BUY_IN_PAYMENT_TEXT);
    const stop = idStop(m, { type: 'buy_in', methods: [method], body, headers });
    if (stop.refused) return stopped(stop);
    const running = t.status === 'running';
    const seat = openSeat(t);
    const e = entry(t, m || player, running && seat ? { status: 'seated', table_number: 7, seat_number: seat, current_chips: t.starting_chips } : { current_chips: t.starting_chips });
    if (body.reentry_of) Object.assign(e.metadata, { is_reentry: true, reentry_of: body.reentry_of });
    entries.push(e);
    const row = write({ player_name: player, type: 'buy_in', amount: t.buyin_amount + t.buyin_fee, payment_method: method, notes: stop.mark(tagged(buyInNote(t, e), m?.id)), tournament_id: t.id });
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
      countManager(headers, body, total);
      refund = { voided_count: rows.length, refunded_amount: total };
    }
    Object.assign(e, { status: 'cancelled', table_number: null, seat_number: null });
    finish('cancel');
    return ok({ message: 'Registration Cancelled', refund, buy_in_kept: keep });
  }

  function payEntry(t, e, body, headers) {
    // A payment already voided from the Transaction Log is no payment.
    const row = ledger.find((r) => r.id === e.metadata.payout_transaction_id && !r.voided_at);
    const receipt = (paid, extra = {}) => ({
      entry_id: e.id, tournament_name: t.name, player_name: e.player_name, position: e.payout_position, amount: Number(paid.amount), payout_amount: e.payout_amount, payment_method: paid.payment_method,
      transaction_id: paid.id, paid_at: paid.created_at, staff_name: cashier.display_name, total_invested: t.buyin_amount + t.buyin_fee, payout_status: entryPayoutStatus(e), ...extra,
    });
    if (body.action === 'receipt') return row ? ok(receipt(row)) : refuseCoded(404, 'PAID_RECEIPT_UNAVAILABLE', 'No Verified Current Payment Receipt Was Found.');
    if (body.action === 'void') {
      if (!row && !isEntryPaid(e)) return refuseCoded(409, 'NOT_PAID', `${e.player_name} Has No Payment To Void.`);
      if (row) {
        voidRow(row, String(body.reason || 'Payment Voided').trim());
        countManager(headers, body, row.amount);
      }
      Object.assign(e, { payout_status: 'voided', paid_at: null });
      delete e.metadata.payout_transaction_id;
      finish('refund');
      return ok({ entry: e, entry_id: e.id, voided_transaction: row ? { id: row.id, amount: Number(row.amount) } : null, message: `${e.player_name} Is Owed Again.` });
    }
    if (!(e.payout_amount > 0)) return refuseCoded(400, 'NO_PAYOUT_AMOUNT', `${e.player_name} Has No Payout Amount Recorded. Record The Payout On The Payouts Screen First, Then Pay.`);
    if (isEntryPaid(e) && !body.force) return refuseCoded(409, 'ALREADY_PAID', `${e.player_name} Was Already Paid ${e.payout_amount}. Void That Payment First, Then Pay Again.`);
    const amount = body.amount === undefined ? e.payout_amount : roundMoney(body.amount);
    if (!(amount > 0)) return refuseCoded(400, 'VALIDATION_ERROR', 'amount Must Be A Positive Number');
    if (amount > e.payout_amount) return refuseCoded(400, 'AMOUNT_EXCEEDS_OWED', `${e.payout_amount} Is Recorded For ${e.player_name} But ${amount} Was Entered. The Most This Entry Can Be Paid Is ${e.payout_amount}.`);
    const method = normalizeCashTxPaymentMethod(body.payment_method);
    const stop = idStop(findMember(e.metadata.member_id), { type: 'cash_out', methods: [method], body, headers });
    if (stop.refused) return stopped(stop);
    if (row) {
      const unapproved = needsManager(headers, body, row.amount, 'Re-Paying A Prize');
      if (unapproved) return refuseCoded(403, 'MANAGER_APPROVAL_REQUIRED', unapproved);
      countManager(headers, body, row.amount);
      voidRow(row, 'Re-Paid');
    }
    const paid = write({ player_name: e.player_name, type: 'cash_out', amount, payment_method: method, notes: stop.mark(tagged(`Tournament Payout: ${e.player_name} (ID: ${e.id}) | Place ${e.payout_position} | Event: ${t.name}`, e.metadata.member_id)), tournament_id: t.id });
    Object.assign(e, { payout_status: 'paid', paid_at: paid.created_at });
    e.metadata.payout_transaction_id = paid.id;
    finishBonus('payout');
    return ok(receipt(paid, { entry: e, variance: roundMoney(amount - e.payout_amount), replayed: false, message: `${e.player_name} Paid ${amount}.` }));
  }

  /** A rebuy or an add-on: the chips and the cash row together, once per key. */
  const openSeat = (t, avoid = null) => {
    const taken = new Set(entries.filter((e) => e.tournament_id === t.id && LIVE.has(e.status)).map((e) => e.seat_number));
    const open = [1, 2, 3, 4, 5, 6, 7, 8, 9].filter((n) => !taken.has(n));
    return open.find((n) => n !== avoid) || open[0];
  };
  const chargeAnswer = (t, e, row) => ({
    entry_id: e.id, player_name: e.player_name, rebuy_number: e.rebuy_count, chips_added: t.starting_chips, total_chips: e.current_chips,
    cost: row.amount, rebuy_fee: row.rebuy_fee || 0, payment_method: row.payment_method, status: e.status, seat_assignment: e.seat_number ? { table_number: e.table_number, seat_number: e.seat_number } : null,
    is_alternate: e.status === 'alternate', receipt_queued: true,
  });

  function chargeEntry(t, e, kind, body, headers) {
    const rebuy = kind === 'rebuy';
    const method = buyInPaymentMethod(body.payment_method);
    if (!method) return refuseCoded(400, 'INVALID_PAYMENT_METHOD', BUY_IN_PAYMENT_TEXT);
    if (['completed', 'cancelled'].includes(t.status)) return refuseCoded(409, 'TOURNAMENT_CLOSED', `Cannot Process ${rebuy ? 'Rebuy' : 'Add-On'} For A Completed Or Cancelled Tournament`);
    if (!(rebuy ? t.allows_rebuys : t.allows_addon)) return rebuy ? refuseCoded(400, 'REBUYS_NOT_ALLOWED', 'Rebuys Not Allowed In This Tournament') : refuseCoded(400, 'ADDONS_NOT_ALLOWED', 'Add-Ons Not Allowed In This Tournament');
    const key = `${kind}:${e.id}:${String(body.idempotency_key || '').trim().slice(0, 200)}`;
    if (body.idempotency_key && answered.has(key)) return ok({ ...chargeAnswer(t, e, answered.get(key).row), replayed: true });
    if (rebuy) {
      if (!['registered', 'seated', 'active', 'eliminated'].includes(e.status)) return refuseCoded(400, 'PLAYER_NOT_ACTIVE', `Cannot Rebuy For A Player With Status ${e.status}`);
      if (Number(e.payout_amount) > 0) return refuseCoded(400, 'PRIZE_RECORDED', 'A Prize Is Recorded For This Player. The Tournament Director Must Clear It Before A Rebuy.');
      if (t.max_rebuys !== null && e.rebuy_count >= t.max_rebuys) return refuseCoded(400, 'MAX_REBUYS_REACHED', `Maximum Rebuys Reached. ${e.player_name} Has Already Taken ${e.rebuy_count} Of ${t.max_rebuys}.`);
    } else {
      if (!['active', 'seated'].includes(e.status)) return refuseCoded(400, 'PLAYER_NOT_ACTIVE', 'Player Must Be Active To Take Add-On');
      if (e.addon_taken) return refuseCoded(400, 'ADDON_ALREADY_TAKEN', 'Player Has Already Taken Their Add-On');
    }
    const stop = idStop(findMember(e.metadata.member_id), { type: 'buy_in', methods: [method], body, headers });
    if (stop.refused) return stopped(stop);
    const row = write({ player_name: e.player_name, type: rebuy ? 'buy_in' : 'add_on', rebuy_fee: rebuy ? t.buyin_fee : 0, amount: rebuy ? rebuyPrice(t) : t.addon_amount, payment_method: method, notes: tagged(`Tournament ${rebuy ? 'Rebuy' : 'Add-On'}: ${e.player_name} (ID: ${e.id})`, e.metadata.member_id), tournament_id: t.id });
    const before = { ...e };
    if (rebuy) {
      // A new stack in another chair, as the real rebuy gives (the practice room has one table).
      const from = e.seat_number;
      e.status = 'active'; e.seat_number = null;
      const seat = openSeat(t, from);
      Object.assign(e, { current_chips: t.starting_chips, rebuy_count: e.rebuy_count + 1, finish_position: null, status: seat ? 'seated' : 'alternate', table_number: seat ? 7 : null, seat_number: seat || null });
    } else { e.current_chips += t.starting_chips; e.addon_taken = true; }
    // Voiding the sale puts the player back as they were, as the real room does.
    (room.undoOf ||= new Map()).set(row.id, () => {
      if (rebuy) { const { status, table_number, seat_number, finish_position, current_chips } = before; Object.assign(e, { status, table_number, seat_number, finish_position, current_chips, rebuy_count: Math.max(0, e.rebuy_count - 1) }); }
      else { e.addon_taken = false; e.current_chips = Math.max(0, e.current_chips - t.starting_chips); }
    });
    answered.set(key, { row });
    finish();
    return ok({ ...chargeAnswer(t, e, row), entry: e, transaction: row });
  }

  /** Look up or redeem a satellite voucher (pages/api/tournaments/satellite-voucher.js). A voucher is the buy-in: no cash row. */
  function workVoucher(method, query, body) {
    const code = extractSatelliteVoucherToken(method === 'GET' ? query.token : body.token);
    if (!code) return refuseCoded(400, 'INVALID_VOUCHER', 'Valid Satellite Voucher QR Or Code Is Required');
    if (code.startsWith('SAT1.')) return refuseCoded(400, 'INVALID_VOUCHER_SIGNATURE', 'Satellite Voucher Signature Is Invalid Or Tampered');
    const ticket = vouchers.find((v) => v.voucher_code === code);
    if (!ticket) return refuseCoded(404, 'VOUCHER_NOT_FOUND', 'Satellite Voucher Not Found At This Club');
    const eligible_tournaments = tournaments.filter((t) => OPEN.has(t.status));
    if (method === 'GET') return ok({ ticket, signature_verified: false, eligible_tournaments });
    if (ticket.status === 'redeemed') return refuseCoded(409, 'VOUCHER_ALREADY_REDEEMED', `Satellite Voucher ${ticket.voucher_code} Has Already Been Redeemed`, { data: { ticket } });
    const targetId = String(body.target_tournament_id || ticket.target_tournament_id || '');
    if (!targetId) return refuseCoded(400, 'TARGET_TOURNAMENT_REQUIRED', 'Select A Target Tournament To Redeem This Satellite Voucher', { data: { ticket, eligible_tournaments } });
    const target = tournaments.find((t) => t.id === targetId);
    if (!target) return refuseCoded(404, 'TARGET_NOT_FOUND', 'Target Tournament Not Found');
    if (!OPEN.has(target.status)) return refuseCoded(409, 'TOURNAMENT_CLOSED', 'Target Tournament Is Not Open For Registration');
    const player = String(body.player_name || ticket.player_name || '').trim();
    if (!player) return refuseCoded(400, 'PLAYER_REQUIRED', 'Player Name Is Required To Redeem Voucher');
    const m = body.member_id ? findMember(body.member_id) : null;
    // A player already in gets the voucher stamped on that entry, never a second seat.
    const held = entries.find((e) => e.tournament_id === target.id && LIVE.has(e.status) && ((m && e.metadata.member_id === m.id) || e.player_name.toLowerCase() === player.toLowerCase()));
    const e = held || entry(target, m || player, { registration_method: 'transfer', current_chips: target.starting_chips });
    if (!held) entries.push(e);
    Object.assign(e.metadata, { satellite_voucher_code: ticket.voucher_code, satellite_ticket_id: ticket.id, redeemed_at: at() });
    Object.assign(ticket, { status: 'redeemed', redeemed_at: at(), redeemed_by: cashier.display_name, target_tournament_id: target.id, target_tournament_name: target.name, target_entry_id: e.id });
    finish('voucher');
    return ok({ ticket, target_tournament: target, entry: e, already_entered: Boolean(held) });
  }

  function tournament(method, parts, query, body, headers) {
    if (parts[0] === 'satellite-voucher' && parts.length === 1 && (method === 'GET' || method === 'POST')) return workVoucher(method, query, body);
    if (method === 'GET' && parts.length === 0) {
      const wanted = !query.status || query.status === 'all' ? null : query.status.split(',');
      return ok({ tournaments: tournaments.filter((t) => !wanted || wanted.includes(t.status)), next_cursor: null, truncated: false });
    }
    if (method === 'GET' && parts[0] === 'live-today') {
      const prizes = new Map(tournaments.map((t) => [t.id, entries.filter((e) => e.tournament_id === t.id && e.payout_amount > 0)]));
      const nowMs = Date.parse(at());
      return ok({ business_date: room.today, tournaments: liveTournamentRows(tournaments.map((t) => {
        const mine = entries.filter((e) => e.tournament_id === t.id && e.status !== 'cancelled');
        return { ...t, current_entries: mine.length, players_remaining: mine.filter((e) => LIVE.has(e.status)).length };
      }), prizes, { dayStart: nowMs - 12 * 3600000, dayEnd: nowMs + 12 * 3600000 }) });
    }
    if (method === 'GET' && parts[0] === 'player-entries') {
      const m = findMember(query.member_id);
      const wanted = query.open === '1' ? null : String(query.tournament_ids || '').split(',');
      const found = {};
      for (const t of tournaments.filter((row) => !wanted || wanted.includes(row.id))) {
        const e = m && entryFor(t, m.id);
        if (e) found[t.id] = { entry_id: e.id, status: e.status, table_number: e.table_number, seat_number: e.seat_number, addon_taken: e.addon_taken, rebuy_count: e.rebuy_count };
      }
      return ok({ entries: found, ...(wanted ? {} : { tournaments: Object.fromEntries(tournaments.map((t) => [t.id, { name: t.name, status: t.status }])) }) });
    }
    const t = tournaments.find((row) => row.id === parts[0]);
    if (!t) return MEMBER_ID_RE.test(parts[0]) ? refuseCoded(404, 'NOT_FOUND', 'Tournament Not Found') : notInPractice();
    const [, what, entryId, action] = parts;
    if (method === 'GET' && !what) return ok({ tournament: t });
    if (method === 'GET' && what === 'entries' && !entryId) return ok({ entries: entries.filter((e) => e.tournament_id === t.id) });
    if (method === 'POST' && what === 'register' && !entryId) return register(t, body, headers);
    if (method === 'DELETE' && what === 'entries' && !entryId) return cancelEntry(t, body, headers);
    if (method === 'POST' && what === 'entries' && (action === 'rebuy' || action === 'addon')) {
      const e = entries.find((x) => x.id === entryId && x.tournament_id === t.id);
      return e ? chargeEntry(t, e, action, body, headers) : refuseCoded(404, 'NOT_FOUND', 'Entry Not Found');
    }
    if (method === 'POST' && what === 'entries' && action === 'pay') {
      const e = entries.find((x) => x.id === entryId && x.tournament_id === t.id);
      return e ? payEntry(t, e, body, headers) : refuseCoded(404, 'NOT_FOUND', 'Entry Not Found In This Tournament');
    }
    return notInPractice();
  }

  return { tournament };
}
