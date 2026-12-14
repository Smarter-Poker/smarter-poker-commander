# Leagues server hardening (2026-12-13)

Every defect the leagues audit found on the Commander server, why it broke,
and the guard that now stops it. Guards: `tests/unit/leaguesHardening.law.test.js`.

| Fix | Why it broke |
|---|---|
| One prize plan (`payoutPlan`) feeds the payouts view, the cage payment and the Hall of Fame | The view read the live ladder while the cage paid the finalized snapshot: two sources of truth, so the button named one player and the cage paid another |
| Finalization freezes amounts as well as names | Amounts came from the live pool at pay time, so a later pool edit changed what reviewed places paid |
| A place whose player left the board after finalization is withheld | The cage paid straight from the snapshot without checking exclusions |
| Points-moving actions are refused while standings are published | Adjustments, merges and overrides were accepted after publication, so the board drifted from what players reviewed |
| Archive requires finalization and records the reviewed order | The Hall of Fame used the live board and could name a different champion than the one paid |
| Payout ladders over 100% are scaled to the funded pool | Each row was capped at 100% but the total never was |
| Cut line, counts and prize ladder use the whole board | The board was sliced to `limit` before they were worked out |
| `leagueHomeVenue` for every league write | Writes used `venue_id` alone; list-only leagues (3 of 4 live) were written as venue 0 |
| Rules edits carry the stored season state (`rulesWithSeasonState`), copies get rules only (`rulesOnly`) | The builder's stale copy reverted cancelled weeks and moves; Duplicate inherited merges, moves and the lock |
| Stale event rows deleted by id | A filter string built from player keys broke on quotes and backslashes and deleted the player's own row |
| Division moves use a `carryover` type tagged with their source; moving back clears the flag and carries only what was earned away | Carried points were typed `import` (wiped by Replace import); moving back left the player hidden and would double count |
| Disputes only from players in the league; never on practice leagues | Any signed-in account could hold every season payout |
| Public routes strip season state, keys and ids at any depth; visitors get shortened names; practice leagues are never public | Rules JSON (merges hold account ids) and podium keys were sent to anonymous callers |
| League list filters by room in the query | It took the newest 100 across all rooms, then filtered |
| My Leagues, check-in badges and platform rankings read the one ranked board | Each re-ranked raw rows its own way (no rank, everyone "Clinched", excluded players listed) |
| Join enrolls a player who already has points and re-scores opt-in leagues | Join refused anyone with a standings row and never counted earlier finishes |
| My Season exists for an enrolled member with no events; skipped weeks are marked; a finished season is not called a simulation | Empty members got `me: null`; skipped weeks showed as "+0" results |
| Upcoming league events on the league page | The route returned a stub `events: []` |
| Pay and dues finish an interrupted write against the existing cage row; tax events are idempotent | A failure after the cage row left the place unpaid on screen and every retry refused |
| Preview scores with the roster, the league's merges and every season event | It scored everyone, ignored merges and only re-scored events already scored |
| Merge folds every duplicate roster row | The loop stopped after the first |
| No-show only on a league-seated qualifier; recap record needs a supervisor | Any Final seat could be cancelled; any role could tick the checklist |
| Season re-sync bounded on both ends, never deletes on a truncated read; TV can read with `sync=0` | Unbounded read capped at 5,000 rows in id order; every 30 s TV poll re-scored |
| League alerts deduplicated per league and player with no time window | A 200-day, 50,000-row window could miss earlier season-once alerts |

Database (not yet applied, needs owner approval):
`supabase/migrations/20261214040500_commander_leagues_close_raw_public_reads.sql`
drops the public read policies and anon/authenticated SELECT on
`commander_leagues` and `commander_league_standings`, which let anyone with the
public key read account ids, earnings and merge data straight from the tables.
