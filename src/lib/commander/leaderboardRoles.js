/**
 * Who may change what on the Leaderboard Builder, 2026-12-11.
 *
 * The page lets owner, manager, dual rate and floor create and edit boards
 * (`/api/leaderboards` and `/api/leaderboards/[id]` accept the supervisor
 * roles). Adding, adjusting and removing entries, finalizing a board and
 * deleting a board are refused by the server to anyone but an owner or a
 * manager (`/api/leaderboards/[id]/entries` and the DELETE on
 * `/api/leaderboards/[id]`). The page reads this so those controls are
 * disabled with the reason instead of failing after the click. Pure.
 */

import { rolesFor, reasonFor, canDo } from './promotionRoles';

// Read from the one role table (promotionRoles.js, 2026-12-11).
export const LEADERBOARD_ENTRY_ROLES = [...rolesFor('leaderboard.entries')];

export const LEADERBOARD_ENTRY_ROLE_REASON = reasonFor('leaderboard.entries');

/** True when the server accepts entry changes, finalize and delete from this role. */
export function canChangeLeaderboardEntries(role) {
  return canDo(role, 'leaderboard.entries');
}

const leaderboardRoles = { LEADERBOARD_ENTRY_ROLES, LEADERBOARD_ENTRY_ROLE_REASON, canChangeLeaderboardEntries };
export default leaderboardRoles;
