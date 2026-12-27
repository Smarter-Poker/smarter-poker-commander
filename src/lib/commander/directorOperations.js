import { isLiveEntry } from './tournamentEntryStatus';

const total = rows => rows.reduce((sum, e) => sum + Math.round(100 * Number(e.payout_amount)), 0) / 100;
const available = n => n !== null && n !== undefined && Number.isFinite(n);

// A completed event has no live stacks to count. Do not compare zero against
// all chips issued. The drawer and recorded finishes take their place.
export function directorOperations(floor, snapshot = {}) {
  const { tournament, stats, entries } = floor;
  const done = directorClosed(tournament.status);
  const seated = entries.filter(e => isLiveEntry(e) && e.status !== 'bagged');
  const occupied = [...new Set(seated.map(e => Number(e.table_number)).filter(n => n > 0))].sort((a,b) => a-b);
  const missingSeats = seated.filter(e => !(e.table_number > 0 && e.seat_number > 0)).length;
  const countsKnown = available(stats.total_chips) && available(stats.issued_chips)
    && stats.players_remaining === entries.filter(isLiveEntry).length && !floor.entries_page?.has_more;
  const delta = !done && countsKnown ? stats.total_chips - stats.issued_chips : null;

  const devices = snapshot.devices?.tournament_id === tournament.id ? snapshot.devices : null;
  const assigned = Array.isArray(devices?.assigned) ? devices.assigned : null;
  const dealerRows = snapshot.dealers?.tournament?.id === tournament.id ? snapshot.dealers.tables : null;
  const dealers = Array.isArray(dealerRows) ? new Map(dealerRows.map(t => [Number(t.table_number), t])) : null;
  const missingDealers = dealers ? occupied.filter(n => !dealers.get(n)?.current_dealer) : null;
  const overdue = dealers ? occupied.filter(n => dealers.get(n)?.current_dealer?.over_limit === true) : null;
  const missingTablets = Array.isArray(devices?.online_tablets)
    ? occupied.filter(n => !devices.online_tablets.includes(n)) : null;
  const unassigned = assigned ? occupied.filter(n => !assigned.includes(n)) : null;

  const payments = directorPayments(floor);
  const report = snapshot.drawer?.tournament?.id === tournament.id ? snapshot.drawer : null;
  const drawer = typeof report?.balanced === 'boolean' && available(report.variance?.over_short)
    && Array.isArray(report.discrepancies) ? {
      balanced: report.balanced, difference: report.variance.over_short, exceptions: report.discrepancies.length,
    } : null;
  return { done, occupied, assigned, missingSeats, delta, devices, missingDealers, overdue, missingTablets, unassigned, payments, drawer };
}

export const directorClosed = status => ['completed', 'cancelled'].includes(status);

function directorPayments(floor) {
  const { entries, stats } = floor;
  const awards = entries.filter(e => !['cancelled','alternate'].includes(e.status) && !e.seat_award && Number(e.payout_amount) > 0);
  const canReview = stats.payment_status_visible === true && !floor.entries_page?.has_more
    && awards.every(e => typeof e.payout_paid === 'boolean');
  const outstanding = awards.filter(e => !e.payout_paid && !e.payout_voided);
  const voids = awards.filter(e => e.payout_voided);
  return canReview ? {
    count: awards.length, awarded: total(awards), paid: awards.filter(e => e.payout_paid && !e.payout_voided).length,
    pending: outstanding.length, pendingAmount: total(outstanding), voided: voids.length,
  } : null;
}

// Planned places include a one-place minimum even on a zero-dollar event.
// At closeout use the same evidence as Prize Collection, including unpaid awards.
export function directorPrizeLabel(floor) {
  const { status, paying_places } = floor.tournament;
  if (!directorClosed(status)) {
    return Number(paying_places) > 0
      ? `${paying_places} Paying Place${Number(paying_places) === 1 ? '' : 's'}`
      : 'Places TBD';
  }
  const payments = directorPayments(floor);
  if (!payments) return 'Cash Prizes Not Verified';
  const count = payments.count - payments.voided;
  return `${count} Cash Prize${count === 1 ? '' : 's'}`;
}
