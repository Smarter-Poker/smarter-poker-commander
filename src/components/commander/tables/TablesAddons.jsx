import FloorSuggestions from '../floor/FloorSuggestions';
import TablesDeepLink from './TablesDeepLink';

/**
 * Everything Tables loads after first paint, behind ONE next/dynamic import
 * (each separate dynamic import adds its own loader to the page's first load,
 * and /commander/tables has no budget left): waitlist and must-move
 * suggestions, and the Needs Attention deep links (open a seat, focus its
 * clearing control).
 */
export default function TablesAddons({ venueId, games, onMoveGames, tables, openSeat, selectTable }) {
  return (
    <>
      <FloorSuggestions venueId={venueId} games={games} onMoveGames={onMoveGames} />
      <TablesDeepLink tables={tables} openSeat={openSeat} selectTable={selectTable} />
    </>
  );
}
