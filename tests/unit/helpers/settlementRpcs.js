/**
 * The balance, card-time and settlement functions as PostgreSQL runs them, over
 * the in-memory rows. The SQL itself is proven by
 * scripts/ci/test-session-settlement.sh; this is the same behaviour for route
 * tests, including "a key used before answers with the first result".
 */
const fail = (code, message) => ({ data: null, error: { code, message } });
const cents = (n) => Math.round((Number(n) || 0) * 100) / 100;

export function installSettlementRpcs(db) {
  const table = (name) => (db.tables[name] = db.tables[name] || []);
  const member = (id, venue) => table('commander_members')
    .find((m) => String(m.id) === String(id) && (venue === undefined || String(m.venue_id) === String(venue)));

  db.rpcHandlers.commander_adjust_member_balances = (a) => {
    const m = member(a.p_member_id);
    if (!m) return fail('P0002', 'member not found');
    const comp = cents((Number(m.comp_balance) || 0) + (Number(a.p_comp_delta) || 0));
    const time = (Number(m.time_balance_minutes) || 0) + (Number(a.p_time_delta) || 0);
    if (comp < 0 || time < 0) return fail('P0001', 'would go negative');
    Object.assign(m, {
      comp_balance: comp, time_balance_minutes: time,
      comp_lifetime_redeemed: Math.max(0, cents((Number(m.comp_lifetime_redeemed) || 0) + (Number(a.p_redeemed_delta) || 0))),
    });
    return { data: { ...m }, error: null };
  };

  db.rpcHandlers.commander_txn_award_comp = (a) => {
    const log = table('commander_member_comp_log');
    const prior = a.p_idempotency_key && log.find((r) => r.idempotency_key === a.p_idempotency_key);
    if (prior) {
      if (String(prior.member_id) !== String(a.p_member_id) || prior.type !== a.p_type
        || Math.abs(prior.amount) !== Math.abs(a.p_log_amount) || (prior.comp_category || '') !== (a.p_comp_category || '')) {
        return fail('23505', 'idempotency_key conflict');
      }
      return { data: { replayed: true, member: { ...member(a.p_member_id) }, transaction: { ...prior } }, error: null };
    }
    const moved = db.rpcHandlers.commander_adjust_member_balances(a);
    if (moved.error) return moved;
    const row = {
      id: `comp-log-${log.length + 1}`, venue_id: a.p_venue_id, member_id: a.p_member_id, amount: a.p_log_amount, type: a.p_type,
      reason: a.p_reason, comp_category: a.p_comp_category || null, notes: a.p_notes || null, balance_after: moved.data.comp_balance,
      idempotency_key: a.p_idempotency_key || null,
    };
    log.push(row);
    return { data: { replayed: false, member: moved.data, transaction: { ...row } }, error: null };
  };

  db.rpcHandlers.commander_adjust_card_minutes = (a) => {
    const receipts = table('commander_card_time_receipts');
    const m = member(a.p_member, a.p_venue);
    if (!m) return fail('P0002', 'query returned no rows');
    const prior = receipts.find((r) => r.operation_id === a.p_operation);
    if (prior) {
      if (prior.after_minutes - prior.before_minutes !== a.p_delta || prior.reason !== a.p_reason) return fail('23505', 'Operation already used');
      return { data: { member: { ...m }, receipt: { ...prior }, replayed: true }, error: null };
    }
    const before = Number(m.time_balance_minutes) || 0;
    if (before + a.p_delta < 0) return fail('22023', 'Insufficient card time');
    m.time_balance_minutes = before + a.p_delta;
    const receipt = {
      id: `receipt-${receipts.length + 1}`, venue_id: a.p_venue, member_id: a.p_member, before_minutes: before,
      after_minutes: m.time_balance_minutes, reason: a.p_reason, kind: a.p_kind, operation_id: a.p_operation,
    };
    receipts.push(receipt);
    return { data: { member: { ...m }, receipt, replayed: false }, error: null };
  };

  db.rpcHandlers.commander_add_session_time = (a) => {
    const adds = table('commander_session_time_adds');
    const s = table('commander_table_sessions').find((r) => String(r.id) === String(a.p_session) && String(r.venue_id) === String(a.p_venue));
    if (!s) return fail('P0002', 'Session Not Found');
    const prior = adds.find((r) => r.operation_id === a.p_operation);
    if (prior) {
      if (prior.session_id !== a.p_session || prior.minutes !== a.p_minutes) return fail('23505', 'Operation already used');
      return { data: { session: { ...s }, deducted: prior.deducted, replayed: true }, error: null };
    }
    if (!['active', 'paused', 'meal_break'].includes(s.status)) return fail('22023', 'Session Is Not Active');
    const balance = s.member_id ? Number(member(s.member_id)?.time_balance_minutes) || 0 : 0;
    const deducted = Boolean(s.member_id) && (Boolean(a.p_deduct) || Number(s.time_allocated_minutes) > 0 || balance > 0);
    if (deducted) {
      if (balance < a.p_minutes) return fail('P0001', 'Insufficient Prepaid Time Balance');
      member(s.member_id).time_balance_minutes = balance - a.p_minutes;
    }
    s.time_added_minutes = (Number(s.time_added_minutes) || 0) + a.p_minutes;
    adds.push({ operation_id: a.p_operation, venue_id: a.p_venue, session_id: a.p_session, minutes: a.p_minutes, deducted });
    return { data: { session: { ...s }, deducted, replayed: false }, error: null };
  };

  db.rpcHandlers.commander_adjust_table_session_payment = (a) => {
    const s = table('commander_table_sessions').find((r) => String(r.id) === String(a.p_session_id));
    if (!s) return fail('P0002', 'session not found');
    s.amount_paid = cents((Number(s.amount_paid) || 0) + a.p_delta);
    return { data: { ...s }, error: null };
  };

  db.rpcHandlers.commander_void_session_payment = (a) => {
    const tx = table('commander_cash_transactions').find((r) => String(r.id) === String(a.p_tx) && String(r.venue_id) === String(a.p_venue));
    if (!tx || tx.type !== 'time_purchase' || !tx.session_id || !String(tx.idempotency_key || '').startsWith('tb_pay:')) {
      return fail('22023', 'This Transaction Is Not A Time Billing Payment');
    }
    if (tx.voided_at) return fail('P0409', 'Transaction Already Voided');
    const s = table('commander_table_sessions').find((r) => String(r.id) === String(tx.session_id));
    let compBack = 0;
    let minutes = 0;
    if (tx.payment_method === 'comp') {
      const redeemed = table('commander_member_comp_log').find((r) => r.idempotency_key === `tb_comp:${tx.id}`);
      if (!redeemed) return fail('22023', 'The Comp Redemption For This Payment Was Not Found. Return The Comp On The Comps Page');
      compBack = Math.abs(redeemed.amount);
      db.rpcHandlers.commander_txn_award_comp({
        p_member_id: redeemed.member_id, p_venue_id: a.p_venue, p_log_amount: compBack, p_comp_delta: compBack, p_redeemed_delta: -compBack,
        p_type: 'void', p_comp_category: redeemed.comp_category, p_notes: `VOID-REF:${redeemed.id}`, p_idempotency_key: `void:${redeemed.id}`,
      });
    } else if (String(tx.notes || '').startsWith('[TIME_BALANCE]')) {
      const named = String(tx.notes).match(/^\[TIME_BALANCE\] \| Time Billing Payment \(TIME BALANCE\) ([0-9]{1,7}) Minutes/);
      minutes = named ? Number(named[1]) : Math.ceil((tx.amount / s.rate_per_hour) * 60);
      member(s.member_id).time_balance_minutes += minutes;
    }
    s.amount_paid = Math.max(0, cents(s.amount_paid - tx.amount));
    Object.assign(tx, { voided_at: new Date().toISOString(), voided_by: a.p_actor, void_reason: a.p_reason });
    const m = s.member_id ? member(s.member_id) : null;
    return {
      data: {
        transaction: { ...tx }, member_id: s.member_id || null, comp_restored: compBack, comp_balance: m?.comp_balance ?? null,
        minutes_returned: minutes, time_balance_minutes: m?.time_balance_minutes ?? null, amount_paid: s.amount_paid,
      },
      error: null,
    };
  };
  return db;
}
