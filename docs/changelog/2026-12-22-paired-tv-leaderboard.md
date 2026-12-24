# A paired TV fills its own Leaderboard

Rotate All sends a TV to every display, so each display was checked for what a paired TV, which has no staff sign-in, may read.

## What was wrong

The Leaderboard display read league standings, hours played and the member roster through staff-only routes. A paired TV was refused all three and kept only custom leaderboards. Club JAQK has no custom leaderboard and no active league, so its TVs could show only "Leaderboard Setup". The display also never counted a refresh as good, so the release rule added earlier the same day could reload a healthy Leaderboard TV once per release. Live Tables was refused each table's house rules in the same way.

It went unseen because the display was built and tested on staff sign-ins, which can read everything.

## What changed

- League list, league standings, hours played and table house rules accept a paired TV of that room, for reading only.
- A TV gets what the wall prints and nothing else (`src/lib/commander/tvLeaderboardRead.js` names every field): first name and initial, photo, tier, counts and ranks. No member number, id, contact, dues or staff field. A TV read never re-scores a league.
- The member roster stays a staff read. The three visit boards come with the hours feed, holding only the members on them.
- The display asks for the staff roster once and stops when refused.

## Checks

- `tests/unit/pairedTvLeaderboard.test.js`: fields, another room refused, writes refused, no credential refused, roster still staff-only.
- `tests/e2e/tv-screens.spec.ts`: a paired TV in a room with no custom board or league shows hours, visits and today's check-ins.
