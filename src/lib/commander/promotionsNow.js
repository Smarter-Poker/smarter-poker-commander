/**
 * Promotions Now: what is running and what needs a person (2026-12-11,
 * lane 3). Pure; the route (pages/api/promotions/now.js) reads the rows and
 * this decides what to show. Each attention item names the action rule in
 * promotionRoles.js that its button needs.
 */

export const PERIOD_WARNING_MINUTES = 10;

function money(n) {
  const v = Number(n) || 0;
  return `$${v.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
}

function nameOf(row, fallback = 'Player') {
  return String(row?.player_name || '').trim() || fallback;
}

/** A drawing is due when its end date has come and nobody has drawn since it started. */
export function drawingDue(promo, drawing, today, now = new Date()) {
  if (!promo || promo.promotion_type !== 'drawing' || promo.status !== 'active') return false;
  const drawAt = promo.settings?.drawing?.draw_at || promo.settings?.draw_at || null;
  const dueByTime = drawAt && new Date(drawAt) <= now;
  const end = promo.end_date ? String(promo.end_date).slice(0, 10) : null;
  const dueByDate = Boolean(end) && end <= today;
  if (!dueByTime && !dueByDate) return false;
  const since = drawAt || (promo.start_date ? `${String(promo.start_date).slice(0, 10)}T00:00:00Z` : null);
  const draws = Array.isArray(drawing?.draws) ? drawing.draws : [];
  const drawnSince = draws.some((d) => !since || new Date(d.drawn_at) >= new Date(since));
  return !drawnSince;
}

export function buildPromotionsNow({
  now = new Date(), today, promotions = [], jackpots = [], hands = [], awards = [], period = null,
  drawingOf = () => ({ draws: [] }), isPaid = () => false,
}) {
  const promoName = new Map(promotions.map((p) => [p.id, p.name]));
  const running = promotions
    .filter((p) => p.running_now)
    .map((p) => ({
      id: p.id,
      name: p.name,
      promotion_type: p.promotion_type,
      prize_value: p.prize_value,
      ends_at: p.window?.endsAt || null,
      has_hours: Boolean(p.window?.has_hours),
    }));
  const laterToday = promotions
    .filter((p) => !p.running_now && p.window?.has_hours && p.window?.startsAt && p.status === 'active')
    .filter((p) => {
      const ms = new Date(p.window.startsAt).getTime() - now.getTime();
      return ms > 0 && ms < 24 * 60 * 60 * 1000;
    })
    .map((p) => ({ id: p.id, name: p.name, promotion_type: p.promotion_type, starts_at: p.window.startsAt }));

  const liveJackpots = jackpots
    .filter((j) => String(j.status || 'active').toLowerCase() === 'active')
    .map((j) => ({ id: j.id, name: j.name, current_amount: Number(j.current_amount) || 0 }));

  const attention = [];

  // High-hand period.
  if (period) {
    if (period.state === 'ready_to_award' && period.winner) {
      attention.push({
        kind: 'ready_to_award',
        action: 'highhand.close_period',
        id: `period:${period.ended_at}`,
        hand_id: period.winner.id,
        player_name: nameOf(period.winner),
        promotion_id: period.promotion_id,
        ended_at: period.ended_at,
        amount: period.prize_pool > 0 ? period.prize_pool : Number(period.winner.prize_amount) || 0,
        title: 'High Hand Period Ended: Ready To Award',
        detail: `${nameOf(period.winner)} Leads. Award ${money(period.prize_pool > 0 ? period.prize_pool : period.winner.prize_amount)} And Start The Next Period.`,
        button: 'Award Winner',
      });
    } else if (period.state === 'ready_to_close') {
      attention.push({
        kind: 'ready_to_close',
        action: 'highhand.close_period',
        id: `period:${period.ended_at}`,
        promotion_id: period.promotion_id,
        ended_at: period.ended_at,
        title: 'High Hand Period Ended',
        detail: `${nameOf(period.winner, 'The Winner')} Was Already Paid. Close The Period To Start The Next One.`,
        button: 'Close Period',
      });
    } else if (period.state === 'ended_no_hand') {
      attention.push({
        kind: 'ended_no_hand',
        action: 'highhand.rollover',
        id: `period:${period.ended_at}`,
        promotion_id: period.promotion_id,
        ended_at: period.ended_at,
        title: 'High Hand Period Ended With No Verified Hand',
        detail: 'Roll The Prize Over To The Next Period, Or Verify A Hand First.',
        button: 'Rollover Prize',
      });
    } else if (period.state === 'running' && period.minutes_left !== null && period.minutes_left <= PERIOD_WARNING_MINUTES) {
      attention.push({
        kind: 'period_ending',
        action: 'highhand.verify',
        id: `period-ending:${period.ends_at}`,
        ends_at: period.ends_at,
        title: `High Hand Period Ends In ${period.minutes_left} ${period.minutes_left === 1 ? 'Minute' : 'Minutes'}`,
        detail: period.winner ? `${nameOf(period.winner)} Leads. Verify Any Waiting Hands Before It Ends.` : 'No Verified Hand Yet. Verify Any Waiting Hands Before It Ends.',
        button: 'Open High Hands',
      });
    }
  }

  // Hands waiting to be verified (recorded today, not voided, not paid).
  for (const h of hands) {
    if (h.verified_at || isPaid(h) || String(h.status || '') === 'rejected') continue;
    attention.push({
      kind: 'verify_hand',
      action: 'highhand.verify',
      id: `verify:${h.id}`,
      hand_id: h.id,
      title: `Verify High Hand: ${nameOf(h)}`,
      detail: [String(h.notes || '').replace(/\s*\[PAID[^\]]*\]/g, '').trim(), h.table_number ? `Table ${h.table_number}` : ''].filter(Boolean).join(' - '),
      button: 'Verify',
    });
  }

  // Verified hands that carry their own prize and are not paid. The period
  // leader is awarded by closing the period, not listed here.
  const leaderId = period?.winner?.id || null;
  for (const h of hands) {
    if (!h.verified_at || isPaid(h) || h.id === leaderId) continue;
    if (!(Number(h.prize_amount) > 0)) continue;
    attention.push({
      kind: 'pay_hand',
      action: 'highhand.pay',
      id: `pay-hand:${h.id}`,
      hand_id: h.id,
      player_name: nameOf(h),
      amount: Number(h.prize_amount),
      title: `Pay High Hand: ${nameOf(h)}`,
      detail: `${money(h.prize_amount)}${h.table_number ? ` - Table ${h.table_number}` : ''}`,
      button: 'Mark Paid',
    });
  }

  // Awards to approve or pay.
  for (const a of awards) {
    const isPending = a.status === 'pending';
    attention.push({
      kind: isPending ? 'approve_award' : 'pay_award',
      action: isPending ? 'award.approve' : 'award.pay',
      id: `award:${a.id}`,
      award_id: a.id,
      player_name: nameOf(a),
      promotion_id: a.promotion_id,
      amount: Number(a.prize_value) || 0,
      title: `${isPending ? 'Approve' : 'Pay'} Award: ${nameOf(a)}`,
      detail: `${money(a.prize_value)} - ${promoName.get(a.promotion_id) || a.prize_description || 'Promotion'}`,
      button: isPending ? 'Approve' : 'Mark Paid',
    });
  }

  // Drawings due.
  for (const p of promotions) {
    if (!drawingDue(p, drawingOf(p), today, now)) continue;
    attention.push({
      kind: 'drawing_due',
      action: 'drawing.draw',
      id: `drawing:${p.id}`,
      promotion_id: p.id,
      title: `Drawing Due: ${p.name}`,
      detail: 'Its Draw Time Has Come And No Winner Has Been Drawn.',
      button: 'Open Drawing',
    });
  }

  // While running: the leader. Once ended: the hand to award (or the paid winner).
  const leader = period?.winner || null;
  return {
    running,
    later_today: laterToday,
    jackpots: liveJackpots,
    high_hand: period ? {
      state: period.state,
      leader: leader ? { id: leader.id, player_name: nameOf(leader), hand: String(leader.notes || '').replace(/\s*\[PAID[^\]]*\]/g, '').trim(), prize_amount: leader.prize_amount } : null,
      ends_at: period.ends_at,
      ended_at: period.ended_at,
      minutes_left: period.minutes_left,
      prize_pool: period.prize_pool,
      interval_minutes: period.interval_minutes,
      promotion_id: period.promotion_id,
    } : null,
    attention,
  };
}

export default buildPromotionsNow;
