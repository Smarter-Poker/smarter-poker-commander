# One h1 per page, CI browser evidence, census failures file the incident

2026-12-11. Lane A.

## One h1 per Commander page

Every route in `PAGE_HEADERS` draws the shared masthead, whose page name is
the page's h1. Settings also rendered its panel title as an h1, and ten more
masthead pages carried a second, visually hidden h1 that PageBar already
drops under the masthead. Changes:

- `pages/commander/settings.js`: the panel title is an h2 with the same
  `panelTitle` class (no visual change).
- `pages/commander/install.js`: "Install Club Commander" is an h2, same classes.
- Removed the hidden duplicate page-name h1 from admin/leads, admin/pilots,
  promotions, floor, floor-calls, must-move, tournaments/index and
  tournaments/[id]/settings.
- print-station and td/[tournamentId] keep their hidden station/tournament
  name, now as an h2 (it is extra information, not the page name).
- `DirectorSeatingRecovery` (rendered inside CommanderLayout): h1 -> h2,
  its table headings h2 -> h3.

`tests/unit/singlePageH1.law.test.js` parses every masthead page and the local
components it imports with espree and fails on any JSX `<h1>`. Print
templates are template strings and are not JSX. Exceptions, each re-checked:
the dashboard (suppresses the masthead and draws its own header) and the
qr-code fullscreen screen (returns without CommanderLayout).

## CI browser evidence

The post-merge browser pass once failed on an admin-metric timeout and kept
nothing. `ci.yml` now runs the Playwright steps with `--reporter=line,html`
and, in each job that runs Playwright (`verify` and every `browser` shard), on
failure uploads `playwright-report/` and `test-results/` (traces, screenshots
and videos that `playwright.config.ts` retains on failure, plus the
`next start` log) as `ci-browser-evidence-verify-<attempt>` or
`ci-browser-evidence-shard<N>-<attempt>`, with the same pinned upload-artifact
used by login-bridge-probe.yml.

## Census failures file the incident

The staff header census was red on every Login Bridge Probe run for over two
hours with no issue, because only the probe job wrote the
`login-bridge-probe` issue. The browser job now exports the census
`visited`/`FAILURES` lines and, on every non-cancelled run, calls
`scripts/ci/login-bridge-incident.mjs` to add, refresh or clear its own
section in that same issue (opening it if none is open). The probe job keeps
the section when it rewrites the body and does not close the issue while the
section is present. GitHub issues only; the dispatcher SMS path is unchanged.
Pinned by `tests/unit/loginBridgeBrowserIncident.law.test.js`.

Not done here: the player waitlist header on `/commander/waitlist/[venue]` is
served by the World Hub repository, not by Commander.
