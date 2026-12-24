/**
 * Who belongs in the push string, break slots, fairness math and "available"
 * counts (owner ruling 2026-12-22: any staff member may scan in and deal).
 *
 * Every staff account gets a `commander_dealers` row so its badge works, so the
 * roster alone no longer says who is dealing today. A roster row is in the pool
 * when any of these holds:
 *   - it is not the row of a staff account (added by hand on the Dealers page);
 *   - that staff account is a dealer or dual rate;
 *   - the person has an open down, or has dealt since the business day began.
 * So a cashier who scans in joins for that day and drops out after it.
 */
import { businessDayStartISO } from './businessDate';
import { fetchVenueBusinessContext } from './venueTimeZone';
import { isDealerRosterRole } from './dealerRosterSync';

/** Pure rule. `workedDealerIds`: dealers with an open down or a down today. */
export function isInDealerPool(dealer, { roleByStaffId, workedDealerIds }) {
  if (!dealer) return false;
  const role = roleByStaffId.get(String(dealer.employee_id || '')) ?? roleByStaffId.get(String(dealer.id));
  if (role === undefined || isDealerRosterRole(role)) return true;
  return workedDealerIds.has(String(dealer.id));
}

/**
 * Ids of roster rows to leave out of the pool. `dealers` needs `id` and
 * `employee_id`. One read when nobody can be left out, two otherwise. If a read
 * fails nobody is left out: a full string is better than an empty one.
 */
export async function idsOutsideDealerPool(sb, venueId, dealers) {
  const rows = Array.isArray(dealers) ? dealers.filter(Boolean) : [];
  if (rows.length === 0) return new Set();
  try {
    const { data: staffRows, error: staffErr } = await sb
      .from('commander_staff')
      .select('id, role')
      .eq('venue_id', venueId)
      .limit(1000);
    if (staffErr) throw staffErr;
    const roleByStaffId = new Map((staffRows || []).map((s) => [String(s.id), s.role]));
    const nobody = new Set();
    const candidates = rows.filter((d) => !isInDealerPool(d, { roleByStaffId, workedDealerIds: nobody }));
    if (candidates.length === 0) return nobody;

    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(sb, venueId);
    const dayStart = businessDayStartISO(new Date(), timeZone, rolloverHour);
    const { data: downs, error: downsErr } = await sb
      .from('commander_dealer_rotations')
      .select('dealer_id')
      .eq('venue_id', venueId)
      .in('dealer_id', candidates.map((d) => d.id))
      .or(`ended_at.is.null,started_at.gte.${dayStart}`)
      .limit(1000);
    if (downsErr) throw downsErr;
    const workedDealerIds = new Set((downs || []).map((r) => String(r.dealer_id)));
    return new Set(
      candidates
        .filter((d) => !isInDealerPool(d, { roleByStaffId, workedDealerIds }))
        .map((d) => String(d.id))
    );
  } catch (err) {
    console.warn('[dealer-pool] pool read failed, keeping the full roster:', err?.message || err);
    return new Set();
  }
}

export async function dealersInPool(sb, venueId, dealers) {
  const outside = await idsOutsideDealerPool(sb, venueId, dealers);
  return outside.size === 0 ? dealers : dealers.filter((d) => !outside.has(String(d?.id)));
}
