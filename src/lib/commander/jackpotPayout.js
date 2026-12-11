/**
 * Bad Beat Jackpot payout split (Promotions page), 2026-12-11.
 *
 * The page sent `Number(pct) || 50` for the loser share and `|| 25` for the
 * other two, so a typed 0 was replaced by the default: a 75 / 0 / 25 split
 * left the screen as 75 / 25 / 25, the server refused it ("Must Total 100%")
 * and the preview had shown a valid payout. The preview and the request now
 * read the same plan, and the plan says why a payout cannot be sent.
 * Mirrors the server arithmetic in pages/api/promotions/index.js. Pure.
 */

function pct(value) {
  if (value === '' || value === null || value === undefined) return NaN;
  return Number(value);
}

export function jackpotPayoutPlan(form = {}, poolAmount = 0) {
  const total = Number(poolAmount) || 0;
  const loserPct = pct(form.loser_pct);
  const winnerPct = pct(form.winner_pct);
  const tablePct = pct(form.table_pct);
  const seats = Math.max(1, parseInt(form.table_seats, 10) || 6);

  let error = null;
  if (!(total > 0)) {
    error = 'This Pool Is Empty. Add A Drop Before Paying It Out.';
  } else if (![loserPct, winnerPct, tablePct].every((n) => Number.isFinite(n) && n >= 0)) {
    error = 'Enter Each Share As A Percentage Of Zero Or More';
  } else if (Math.round(loserPct + winnerPct + tablePct) !== 100) {
    error = `Shares Must Total 100%. They Total ${Math.round((loserPct + winnerPct + tablePct) * 100) / 100}%.`;
  }

  const safe = (n) => (Number.isFinite(n) && n >= 0 ? n : 0);
  const loser = Math.round((total * safe(loserPct)) / 100);
  const winner = Math.round((total * safe(winnerPct)) / 100);
  const tableTotal = Math.max(0, total - loser - winner);
  return {
    total,
    loserPct: safe(loserPct),
    winnerPct: safe(winnerPct),
    tablePct: safe(tablePct),
    seats,
    loser,
    winner,
    tableTotal,
    perSeat: Math.floor(tableTotal / seats),
    error,
  };
}

const jackpotPayout = { jackpotPayoutPlan };
export default jackpotPayout;
