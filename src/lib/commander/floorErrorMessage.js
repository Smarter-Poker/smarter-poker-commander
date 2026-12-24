/**
 * Staff wording for the messages the floor transactions raise.
 *
 * The SQL floor functions (commander_floor_*) raise sentence-case messages
 * such as "Open a table before advancing the string." Every floor API route
 * passes them through floorErrorMessage() before a staff screen shows them,
 * so the room sees Title Case ("Open A Table Before Advancing The String.")
 * and never raw database text: a message this list does not know becomes
 * FLOOR_ERROR_FALLBACK. Names inside a message (players, games, tables) are
 * kept exactly as the database wrote them.
 */

export const FLOOR_ERROR_FALLBACK = 'This Floor Action Could Not Be Completed. Refresh And Try Again.';

// Fixed messages, keyed as the SQL functions raise them, with the staff wording.
export const FLOOR_ERROR_TEXT = {
  // 20261211000100_commander_floor_operations
  'Request changed. Review the operation again.': 'Request Changed. Review The Operation Again.',
  'Choose a game from this room’s catalog.': "Choose A Game From This Room's Catalog.",
  'Commander is unavailable at this venue.': 'Commander Is Unavailable At This Venue.',
  'Table not found in this room.': 'Table Not Found In This Room.',
  'This table is assigned to a tournament.': 'This Table Is Assigned To A Tournament.',
  'This table is already in use. Refresh and choose another table.': 'This Table Is Already In Use. Refresh And Choose Another Table.',
  'The feeder needs a live parent with matching game and stakes.': 'The Feeder Needs A Live Parent With Matching Game And Stakes.',
  'Open a table before advancing the string.': 'Open A Table Before Advancing The String.',
  'Each table must appear once in the rotation.': 'Each Table Must Appear Once In The Rotation.',
  'The active tables changed. Review the rotation again.': 'The Active Tables Changed. Review The Rotation Again.',
  'The incoming dealer changed. Review the rotation again.': 'The Incoming Dealer Changed. Review The Rotation Again.',
  'A table changed. Review the rotation again.': 'A Table Changed. Review The Rotation Again.',
  'A dealer assignment changed. Review the rotation again.': 'A Dealer Assignment Changed. Review The Rotation Again.',
  'An available or seated dealer is required.': 'An Available Or Seated Dealer Is Required.',
  'Game is outside this room.': 'Game Is Outside This Room.',
  'The feeder chain changed. Review the tables again.': 'The Feeder Chain Changed. Review The Tables Again.',
  'A New Name For A Running Game Needs A Manager PIN.': 'A New Name For A Running Game Needs A Manager PIN.',
  'Keep A New Name For A Running Game To 12 Characters.': 'Keep A New Name For A Running Game To 12 Characters.',
  'Breaking A Feeder Into Its Main Game Is Not Ready Yet. Move The Players One At A Time.': 'Breaking A Feeder Into Its Main Game Is Not Ready Yet. Move The Players One At A Time.',
  'The selected player changed. Refresh and review the move.': 'The Selected Player Changed. Refresh And Review The Move.',
  'The source seat is held. Review the physical table.': 'The Source Seat Is Held. Review The Physical Table.',
  'The physical seat occupant changed.': 'The Physical Seat Occupant Changed.',
  'Multiple sessions are assigned to the source seat.': 'Multiple Sessions Are Assigned To The Source Seat.',
  'The source session belongs to a different or unverified player.': 'The Source Session Belongs To A Different Or Unverified Player.',
  'Choose an open target seat.': 'Choose An Open Target Seat.',
  'The target seat is no longer open.': 'The Target Seat Is No Longer Open.',
  'The physical target seat is no longer open.': 'The Physical Target Seat Is No Longer Open.',
  'The target seat already has a live session.': 'The Target Seat Already Has A Live Session.',
  'The player count does not match the seat records. Review the tables before moving.': 'The Player Count Does Not Match The Seat Records. Review The Tables Before Moving.',
  'Unknown assignment.': 'Unknown Assignment.',
  'The tournament is no longer available in this room.': 'The Tournament Is No Longer Available In This Room.',
  // 20261211022000_commander_floor_staff_transitions
  'Unknown dealer action.': 'Unknown Dealer Action.',
  'Choose a table for the assignment.': 'Choose A Table For The Assignment.',
  'Dealer not found in this room.': 'Dealer Not Found In This Room.',
  'The dealer assignment changed. Refresh the roster.': 'The Dealer Assignment Changed. Refresh The Roster.',
  'The dealer is at a table. Refresh the roster.': 'The Dealer Is At A Table. Refresh The Roster.',
  'The destination dealer changed. Review the table.': 'The Destination Dealer Changed. Review The Table.',
  'The feeder chain changed. Refresh before promoting.': 'The Feeder Chain Changed. Refresh Before Promoting.',
  'Choose a feeder from this chain.': 'Choose A Feeder From This Chain.',
  // 20261211022100_commander_safe_cash_close
  'Game Not Found': 'Game Not Found',
  'The Table Assignment Changed. Refresh Before Closing The Game.': 'The Table Assignment Changed. Refresh Before Closing The Game.',
  'The Game Still Has Players Or Live Sessions. Review The Table Break Before Closing.': 'The Game Still Has Players Or Live Sessions. Review The Table Break Before Closing.',
  // 20261211033000_commander_atomic_table_break
  'Review the table break before confirming.': 'Review The Table Break Before Confirming.',
  'Game not found in this room.': 'Game Not Found In This Room.',
  'The source table changed. Refresh before breaking it.': 'The Source Table Changed. Refresh Before Breaking It.',
  'The source count exceeds its seat records. Review the table.': 'The Source Count Exceeds Its Seat Records. Review The Table.',
  'The reviewed players or open seats changed. Review the break again.': 'The Reviewed Players Or Open Seats Changed. Review The Break Again.',
  'A destination has a live session. Review the break again.': 'A Destination Has A Live Session. Review The Break Again.',
  'A target game seat changed.': 'A Target Game Seat Changed.',
  'A target physical seat changed.': 'A Target Physical Seat Changed.',
  'The timed player changed. Review the break again.': 'The Timed Player Changed. Review The Break Again.',
  'Settle unused time on the tablet first.': 'Settle Unused Time On The Tablet First.',
  // 20261212160626_commander_floor_wave3_atomic_rpcs
  'Two valid table IDs are required.': 'Two Valid Table IDs Are Required.',
  'Choose two different tables to swap.': 'Choose Two Different Tables To Swap.',
  'One or both tables were not found in this room.': 'One Or Both Tables Were Not Found In This Room.',
  'Both tables must have an active dealer assigned before swapping.': 'Both Tables Must Have An Active Dealer Assigned Before Swapping.',
  'Active dealer assignments changed. Refresh and review the swap.': 'Active Dealer Assignments Changed. Refresh And Review The Swap.',
  'Both tables must have valid assigned dealers.': 'Both Tables Must Have Valid Assigned Dealers.',
  'Both tables already have the same dealer assigned.': 'Both Tables Already Have The Same Dealer Assigned.',
  'One or both assigned dealers are no longer active in this room.': 'One Or Both Assigned Dealers Are No Longer Active In This Room.',
  'Push timestamp is required.': 'Push Timestamp Is Required.',
  'Push timestamp cannot be in the future.': 'Push Timestamp Cannot Be In The Future.',
  'Undo window expired. Only pushes within the last 5 minutes can be undone.': 'Undo Window Expired. Only Pushes Within The Last 5 Minutes Can Be Undone.',
  'At least one prior dealer assignment is required to undo.': 'At Least One Prior Dealer Assignment Is Required To Undo.',
  'Each restored assignment requires a table and dealer.': 'Each Restored Assignment Requires A Table And Dealer.',
  'Duplicate table in undo plan.': 'Duplicate Table In Undo Plan.',
  'Duplicate dealer in undo plan.': 'Duplicate Dealer In Undo Plan.',
  'Dealer assignments changed after the push. Refresh before undoing.': 'Dealer Assignments Changed After The Push. Refresh Before Undoing.',
  'A table or dealer was reassigned after the push. Refresh before undoing.': 'A Table Or Dealer Was Reassigned After The Push. Refresh Before Undoing.',
  'A dealer in the prior push is no longer active.': 'A Dealer In The Prior Push Is No Longer Active.',
  'Source and target games are required.': 'Source And Target Games Are Required.',
  'Choose a different destination table.': 'Choose A Different Destination Table.',
  'One or both games are no longer active.': 'One Or Both Games Are No Longer Active.',
  'One or both games are not assigned to an active table.': 'One Or Both Games Are Not Assigned To An Active Table.',
  'Table assignment changed. Refresh and review the transfer.': 'Table Assignment Changed. Refresh And Review The Transfer.',
  'One or both tables are unavailable for a table change.': 'One Or Both Tables Are Unavailable For A Table Change.',
  'The selected player changed. Refresh and review the transfer.': 'The Selected Player Changed. Refresh And Review The Transfer.',
  'Choose an open destination seat.': 'Choose An Open Destination Seat.',
  'The destination seat is no longer open.': 'The Destination Seat Is No Longer Open.',
  'The physical destination seat is no longer open.': 'The Physical Destination Seat Is No Longer Open.',
  'The destination seat already has a live session.': 'The Destination Seat Already Has A Live Session.',
  'End the running game on the dealer tablet before closing this waitlist.': 'End The Running Game On The Dealer Tablet Before Closing This Waitlist.',
  'This waitlist is already closed or unavailable.': 'This Waitlist Is Already Closed Or Unavailable.',
  'An active staff signer is required.': 'An Active Staff Signer Is Required.',
  'Game is being changed. Retry this operation.': 'Game Is Being Changed. Retry This Operation.',
  'The Interest List Supports Up To 60 Games': 'The Interest List Supports Up To 60 Games.',
  'This Room Has Reached Its Table Limit': 'This Room Has Reached Its Table Limit.',
  'Staff Access Required': 'Staff Access Required.',
  'Choose a waitlist game.': 'Choose A Waitlist Game.',
  // 20261223023747_commander_waitlist_merge_games
  'Choose two waitlist games.': 'Choose Two Waitlist Games.',
  'Choose a different game to merge into.': 'Choose A Different Game To Merge Into.',
  'That game is no longer on the board. Refresh and try again.': 'That Game Is No Longer On The Board. Refresh And Try Again.',
  'That table is no longer running this game. Refresh and choose the main game again.': 'That Table Is No Longer Running This Game. Refresh And Choose The Main Game Again.',
  // 20261223053130_commander_waitlist_name_lock_and_merge_undo
  'This game is running. Its name cannot change while it is in play.': 'This Game Is Running. Its Name Cannot Change While It Is In Play.',
  'This player is waiting for a running game with a different name. Refresh and try again.': 'This Player Is Waiting For A Running Game With A Different Name. Refresh And Try Again.',
  'Choose the merge to undo.': 'Choose The Merge To Undo.',
  'That merge was not found. Refresh and try again.': 'That Merge Was Not Found. Refresh And Try Again.',
  'This merge was already undone.': 'This Merge Was Already Undone.',
  'The time to undo this merge has passed.': 'The Time To Undo This Merge Has Passed.',
  'The lists changed after the merge. It can no longer be undone.': 'The Lists Changed After The Merge. It Can No Longer Be Undone.',
  // 20261223054312_commander_waitlist_rename_and_split
  'Enter a name for the game.': 'Enter A Name For The Game.',
  'That game is already on the board. Merge the two games instead.': 'That Game Is Already On The Board. Merge The Two Games Instead.',
  'Choose a table to split out.': 'Choose A Table To Split Out.',
  'That table is no longer running a game. Refresh and try again.': 'That Table Is No Longer Running A Game. Refresh And Try Again.',
  'Enter a different name for the split table.': 'Enter A Different Name For The Split Table.',
  'This game runs on one table. Rename the game instead.': 'This Game Runs On One Table. Rename The Game Instead.',
  'Seat or release the players called to this table before splitting it.': 'Seat Or Release The Players Called To This Table Before Splitting It.',
  // Raised by the API layer itself.
  'Invalid Operation ID.': 'Invalid Operation ID.',
};

export const FLOOR_ERROR_MESSAGES = Object.keys(FLOOR_ERROR_TEXT);
const normalize = text => String(text ?? '').replace(/\u2019/g, "'").trim().toLowerCase();
const FIXED = new Map(Object.entries(FLOOR_ERROR_TEXT).map(([raw, text]) => [normalize(raw), text]));

// Messages with names or numbers in them. Captured values are kept as written.
const PATTERNS = [
  [/^Table (\S+) changed\. Review the assignment again\.$/i, m => `Table ${m[1]} Changed. Review The Assignment Again.`],
  [/^Table (\S+) still has tournament players\. Break it from the tournament console\.$/i,
    m => `Table ${m[1]} Still Has Tournament Players. Break It From The Tournament Console.`],
  [/^Table (\S+) is unavailable for reassignment\.$/i, m => `Table ${m[1]} Is Unavailable For Reassignment.`],
  [/^Table (\S+) has players or live sessions\. Close them before bulk allocation\.$/i,
    m => `Table ${m[1]} Has Players Or Live Sessions. Close Them Before Bulk Allocation.`],
  [/^Review the held seat or conflicting session at Table (\S+) seat (\S+)\.$/i,
    m => `Review The Held Seat Or Conflicting Session At Table ${m[1]} Seat ${m[2]}.`],
  [/^Confirm the occupant of Table (\S+) seat (\S+) before breaking\.$/i,
    m => `Confirm The Occupant Of Table ${m[1]} Seat ${m[2]} Before Breaking.`],
  [/^No open seat for timed player\(s\) (.+)\. Settle unused time on the tablet first\.$/i,
    m => `No Open Seat For Timed Player(s) ${m[1]}. Settle Unused Time On The Tablet First.`],
  [/^(.+) has a recorded buy-in and no destination\. Open a (\S+) (.+) table with available seats, then review this break again\.$/i,
    m => `${m[1]} Has A Recorded Buy-In And No Destination. Open A ${m[2].toUpperCase()} ${m[3]} Table With Available Seats, Then Review This Break Again.`],
  [/^Review the existing waitlist entry for (.+) before breaking\.$/i,
    m => `Review The Existing Waitlist Entry For ${m[1]} Before Breaking.`],
];

/** Title Case staff wording for a floor transaction message; never raw SQL text. */
export function floorErrorMessage(message, fallback = FLOOR_ERROR_FALLBACK) {
  const text = String(message ?? '').replace(/’/g, "'").trim();
  if (!text) return fallback;
  const fixed = FIXED.get(text.toLowerCase());
  if (fixed) return fixed;
  for (const [pattern, render] of PATTERNS) {
    const match = text.match(pattern);
    if (match) return render(match);
  }
  return fallback;
}
