/**
 * What the dashboard says about the business day.
 *
 * "Room Closed" used to show with three tables running and 21 players seated,
 * because opening a game does not open the day (the day needs a counted
 * opening bank). That state now has its own name so somebody acts on it:
 * money taken before the day is opened lands outside the day's count.
 */
export function roomDayStatus({ roomOpen, openTables, seatedPlayers, activeTournaments }) {
  if (roomOpen === null || roomOpen === undefined) return null;
  if (roomOpen) return { tone: 'is-open', label: 'Room Open', hint: '' };
  const live = (Number(openTables) || 0) + (Number(seatedPlayers) || 0) + (Number(activeTournaments) || 0);
  if (live > 0) {
    return {
      tone: 'is-warning',
      label: 'Day Not Opened',
      hint: 'Games Are Running But The Business Day Has Not Been Opened',
    };
  }
  return { tone: 'is-closed', label: 'Room Closed', hint: '' };
}
