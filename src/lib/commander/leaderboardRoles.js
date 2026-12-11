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

export const LEADERBOARD_ENTRY_ROLES = ['owner', 'manager'];

export const LEADERBOARD_ENTRY_ROLE_REASON = 'An Owner Or Manager Adds, Adjusts And Removes Entries, Finalizes And Deletes Boards';

/** True when the server accepts entry changes, finalize and delete from this role. */
export function canChangeLeaderboardEntries(role) {
  return LEADERBOARD_ENTRY_ROLES.includes(String(role || '').trim().toLowerCase());
}

const leaderboardRoles = { LEADERBOARD_ENTRY_ROLES, LEADERBOARD_ENTRY_ROLE_REASON, canChangeLeaderboardEntries };
export default leaderboardRoles;
