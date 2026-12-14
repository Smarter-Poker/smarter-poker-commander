# 2026-12-13 — Poker Leagues: the player's own season

- `/api/commander/leagues/[id]/my-season` (signed-in player): rank after every
  event, "what do I need" (the worst finish next week that moves them inside
  the cut, or their cushion), head-to-head records against the players they
  meet most, a repeatable season simulation (chance to make the Final and to
  win the season), badges (first cash, first win, hat trick, regular, three
  final tables in a row, headhunter, perfect attendance, champion), titles
  and alerts. Feeds the smarter.poker "My Season" tab (World Hub #4093).
- League alerts: when a finished tournament changes a league, players with an
  app account get an in-app notification (and a push if they allow push) for
  clinching, moving inside the cut, dropping out, being one good week away,
  and season dues owed. Sent once per player per event (once a season for
  clinched and dues), respecting notification preferences. Failures never
  affect the tournament.
- League badges at the desk: a member's profile and the check-in screen show
  "#4 Of 36 · Thursday League · Clinched" and "3x Champion"
  (`/api/commander/leagues/player-badges`).

Tests: `tests/unit/leaguesPlayerSeason.test.js`.
