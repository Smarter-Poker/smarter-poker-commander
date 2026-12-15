import { tabletTournamentTitle } from '../../../lib/commander/tabletTournamentTitle';

export default function TabletFeltIdentity({ venueName, tournament, tournamentName, isTournament, gameName, stakes, children }) {
  return <div className="tt-felt-identity">
    <div className="tt-felt-wordmark" role="img" aria-label="Smarter.Poker"><span className="tt-brand-spade" aria-hidden="true">♠</span><span>Smarter.Poker</span></div>
    <div className="tt-felt-venue">{venueName || 'Poker Room'}</div>
    <div className="tt-felt-event" data-testid="tablet-event-title">
      {isTournament ? tabletTournamentTitle(tournament, tournamentName) : [gameName, stakes].filter(Boolean).join(' · ')}
    </div>
    {children}
  </div>;
}
