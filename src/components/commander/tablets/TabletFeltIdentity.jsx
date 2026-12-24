import { tabletTournamentTitle } from '../../../lib/commander/tabletTournamentTitle';

// `gameTitle` is the room's own name for the game (tablet-data table.game_title); the code and stakes print without it.
export default function TabletFeltIdentity({ venueName, tournament, tournamentName, isTournament, gameName, stakes, gameTitle, children }) {
  return <div className="tt-felt-identity">
    <div className="tt-felt-wordmark" role="img" aria-label="Smarter.Poker"><span className="tt-brand-spade" aria-hidden="true">♠</span><span>Smarter.Poker</span></div>
    <div className="tt-felt-venue">{venueName || 'Poker Room'}</div>
    <div className="tt-felt-event" data-testid="tablet-event-title">
      {isTournament ? tabletTournamentTitle(tournament, tournamentName) : (gameTitle || [gameName, stakes].filter(Boolean).join(' · '))}
    </div>
    {children}
  </div>;
}
