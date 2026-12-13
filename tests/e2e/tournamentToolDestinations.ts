// Shared test expectations for both the dashboard and the signed-in calendar
// check. Keep these independent of the application so a broken link fails CI.
export const tournamentTools = [
  ['Tournament Manager', '/commander/tournaments'],
  ['Tournament Templates', '/commander/tournament-settings'],
  ['Tournament Clocks', '/commander/displays?filter=clock'],
  ['Leagues', '/commander/leagues'],
  ['Free Rolls', '/commander/freerolls'],
  ['Tournament Calendar', '/commander/tournament-maintenance'],
  ['Tournament Director', '/commander/tournament-controls'],
] as const;
