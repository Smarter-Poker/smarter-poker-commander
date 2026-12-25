/**
 * A chip count the database refused because it cannot be true (2026-12-25).
 *
 * The rule lives on commander_tournament_entries, as the trigger
 * commander_tournament_entries_count_fits_issued, so every route and tablet that
 * types a stack meets the same one: the players counted so far cannot hold more
 * chips than were issued, and a complete count cannot come up short. Club
 * JAQK's Noon Turbo showed 539,400 chips for 211,400 issued before it existed.
 *
 * Staff may save such a count with a reason. A dealer's tablet and a player's
 * phone may not.
 */
export const CHIP_TOTAL_MISMATCH = 'CHIP_TOTAL_MISMATCH';
export const REASON_MIN = 5;
const REASON_MAX = 300;

/** The refusal behind a failed write, or null when the write failed for any other reason. */
export function chipCountRefusal(error, { mayGiveReason = false } = {}) {
  if (error?.code !== 'PT409') return null;
  let check = null;
  try { check = JSON.parse(error.details); } catch { return null; }
  if (check?.code !== CHIP_TOTAL_MISMATCH) return null;
  const message = mayGiveReason ? error.message
    : String(error.message).replace(/Recount, Or Give A Reason To Save It\.$/, 'Recount, Or Ask The Floor To Check It.');
  return {
    success: false,
    error: { code: CHIP_TOTAL_MISMATCH, message },
    chip_check: { issued: check.issued, counted: check.counted },
    may_give_reason: mayGiveReason,
  };
}

/** What a staff member's reason adds to the entry's metadata for this one write; {} without one. */
export function overrideMarker(reason, by) {
  const text = typeof reason === 'string' ? reason.trim().slice(0, REASON_MAX) : '';
  return text.length < REASON_MIN ? {} : { chip_override: { reason: text, by: by || null, at: new Date().toISOString() } };
}

/** Whether an answer from the server asks for a reason. */
export const asksForReason = (res, json) => res?.status === 409 && json?.error?.code === CHIP_TOTAL_MISMATCH && json?.may_give_reason === true;
