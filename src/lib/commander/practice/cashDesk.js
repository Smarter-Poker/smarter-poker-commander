/** The cash ledger of the practice room: sales, voids, time and memberships. */
import { classifyCashTxType, roundMoney } from '../cageReport';
import { memberTagOf, stripMemberTags } from '../cashMemberTag';
import { isCashTxPaymentMethod, normalizeCashTxPaymentMethod } from '../paymentMethods';
import { DAY_MS, MAX_AMOUNT, amountOf, nameOf, ok, refuse } from './answers';

const MONEY_IN = ['buy_in', 'cash_out', 'add_on', 'time_purchase', 'membership', 'chip_fill', 'table_credit', 'void'];
const TERMS = { daily: 1, monthly: 30, yearly: 365 };

export function cashDesk(room) {
  const { ledger, sales, answered, plans, now, today, newId, summary, present, dealers, findMember, keyOf, needsManager, write, voidRow, tagged, finish } = room;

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
    return ok(list.slice(offset, offset + limit).map(present), { total_count: list.length, business_date: today, business_today: today, summary: summary() });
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
    if (type === 'table_credit' && !dealers.get(table)) return refuse(409, 'Record The Previous Dealer Rotation For This Table Before Posting A Table Credit', 'PREVIOUS_DEALER_UNCONFIRMED');
    let notes = stripMemberTags(body.notes) || '';
    if (tableOp) {
      const prefix = type === 'chip_fill' ? '[CHIP FILL]' : '[TABLE CREDIT]';
      notes = `${prefix} Table #${table}${notes ? ` - ${notes}` : ''}`;
    } else notes = tagged(notes, body.member_id);
    const row = write({
      player_name: player, type, amount: roundMoney(amount), payment_method: normalizeCashTxPaymentMethod(body.payment_method, tableOp ? 'chips' : 'cash'), notes: notes || null,
      table_number: table > 0 ? table : null, ...(type === 'table_credit' ? { receipt_previous_dealer: { dealer_name: dealers.get(table) } } : {}),
    });
    answered.set(key, { row });
    finish(type === 'buy_in' || type === 'cash_out' ? type : null);
    return ok(present(row), {}, 201);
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
    if (sale?.kind === 'time' && sale.member.time_balance_minutes < sale.minutes) return refuse(409, 'Insufficient Card Time'); // already played
    voidRow(row, reason);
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
    finish();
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
    finish();
    return answer(row, { membership_sale_kind: quote.kind, membership_upgrade_credit: quote.upgrade_credit, membership_promo_discount: 0 }, 201);
  }

  return { readLedger, sell, voidSale, sellTime, quoteMembership, sellMembership };
}
