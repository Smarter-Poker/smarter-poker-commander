# Member Detail panel synced; member ID types come from one list

Date: 2026-12-18

## What was blocked and why
The vendored Member Detail panel was behind upstream commander-shared (#212
links were already in; upstream had since added a "Temporary Paper ID
(30-Day)" choice and an optional lost-card button). The sync was held because
no Commander route accepted `temporary_paper_id`: saving that choice would
have answered "Invalid ID Type". Root cause: the accepted ID types were three
private copies (`pages/api/members/index.js`, `enroll.js`, `[id].js`) that
nothing kept in step with the panel.

## Fix
- `src/lib/commander/memberIdTypes.js` is the one list
  (`MEMBER_ID_TYPES`, `normalizeMemberIdType`) and adds
  `temporary_paper_id`. The three routes import it; their copies are gone.
- A temporary paper ID is good only until its printed expiry, so it is
  accepted only with one (`ID_EXPIRY_REQUIRED`). The edit route judges the
  values the member will have after the edit, so clearing the expiry of a
  paper ID is refused too.
- The panel is synced from upstream e359e2b
  (`scripts/sync-vendor-from-upstream.sh`). The lost-card button renders only
  when a handler is passed; Commander passes none, so it stays hidden.
- Spanish entries for the two new panel strings and the new error.

## Guards
- `tests/unit/memberIdTypes.law.test.js`: no route keeps its own list; every
  type the panel offers is accepted; paper ID needs an expiry.
- `tests/unit/member-id-security-backend.test.js`: the edit route refuses a
  paper ID without an expiry and a cleared expiry, accepts one with it.
