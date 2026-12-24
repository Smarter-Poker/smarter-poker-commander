/**
 * Whose marker, whose box (2026-12-17).
 *
 * Vault markers and safe-deposit boxes carry a `member_id` when they were
 * opened for a selected member, and a name only when they were not (legacy
 * rows, walk-ups). The cage drawers used to treat an equal name as the same
 * person: a member's credit exposure was summed by typed name, the member id
 * sent with a new marker was decided by comparing names, and a scanned member
 * was handed the box of whoever shared their name.
 *
 * The rule here, the same one the chip pre-order match uses
 * (cashierDialogRules.matchChipPreorder): a record belongs to a member only by id. A
 * record with no member that carries the same name is reported apart, as
 * unconfirmed, and nothing is done with it until the cashier confirms identity.
 * A record tied to ANOTHER member is never offered, whatever its name.
 */
import { realMemberId } from '../../../lib/commander/cashierFlow';

/** The label every name-only match is shown with. */
export const UNCONFIRMED_SAME_NAME = 'Unconfirmed: Same Name';

const CLOSED_MARKER_STATUSES = new Set(['paid', 'settled', 'void', 'cancelled']);
const idKey = (value) => (value === undefined || value === null ? '' : String(value).trim().toLowerCase());
const spokenName = (value) => String(value || '').trim().replace(/\s+/g, ' ').toLowerCase();
const cents = (value) => Math.round(((Number(value) || 0) + Number.EPSILON) * 100) / 100;

/** The member card id of the selected player, or '' (walk-up, waitlist-only). */
export function cageMemberId(player) {
  return realMemberId(player);
}

/** True when a marker or box is tied to no member: it carries a name only. */
export function isNameOnlyRecord(record) {
  return !idKey(record?.member_id);
}

/**
 * Open marker exposure for the player in the marker form.
 *  - confirmedUsd: markers tied to `memberId`.
 *  - unconfirmedUsd: markers that match by name only. With a member selected
 *    these are the markers tied to NO member that carry the typed name; with
 *    no member selected, every marker under the typed name.
 *  - totalUsd: both, which is what the server holds against the credit limit
 *    (it fails closed on a shared name). A namesake's own linked markers are
 *    never in a selected member's figures.
 */
export function markerExposure(markers, { memberId = '', playerName = '' } = {}) {
  const wantedId = idKey(memberId);
  const wantedName = spokenName(playerName);
  let confirmed = 0;
  let unconfirmed = 0;
  for (const marker of Array.isArray(markers) ? markers : []) {
    if (!marker || typeof marker !== 'object') continue;
    if (CLOSED_MARKER_STATUSES.has(String(marker.status || 'active').trim().toLowerCase())) continue;
    const remaining = cents(marker.remaining_usd);
    if (remaining <= 0) continue;
    const markerMember = idKey(marker.member_id);
    if (wantedId && markerMember === wantedId) { confirmed += remaining; continue; }
    const namedAlike = Boolean(wantedName) && spokenName(marker.player_name) === wantedName;
    if (namedAlike && (!wantedId || !markerMember)) unconfirmed += remaining;
  }
  return { confirmedUsd: cents(confirmed), unconfirmedUsd: cents(unconfirmed), totalUsd: cents(confirmed + unconfirmed) };
}

/**
 * The active box of a scanned member: `{ box, confirmed: true }` by member id,
 * else `{ box, confirmed: false }` for a box tied to no member under the same
 * name, else null. An unconfirmed box is shown, never selected for the cashier.
 */
export function boxForMember(boxes, { memberId = '', playerName = '' } = {}) {
  const wantedId = idKey(memberId);
  const active = (Array.isArray(boxes) ? boxes : []).filter((box) => box && box.status === 'active');
  if (wantedId) {
    const own = active.find((box) => idKey(box.member_id) === wantedId);
    if (own) return { box: own, confirmed: true };
  }
  const wantedName = spokenName(playerName);
  if (!wantedName) return null;
  const named = active.find((box) => isNameOnlyRecord(box) && spokenName(box.player_name) === wantedName);
  return named ? { box: named, confirmed: false } : null;
}
