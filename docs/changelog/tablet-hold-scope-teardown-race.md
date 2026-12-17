# Tablet Hold: Table-Change Teardown No Longer Cancels A Press On The New Table

## What Failed

The required `build` check failed once on
`tests/unit/tablet-player-action-entry.test.js > Full-card player action PIN handoff > requires successful staff PIN before passing a paired-device player identity to dealer controls`
(`Unable to find an element by: [data-testid="tablet-pin-modal"]`) and passed on rerun with no code change.

## Cause

`src/hooks/useTabletPlayerPress.js` cancelled the hold in progress from the cleanup of a passive effect keyed on the table scope.
React runs passive cleanup after the commit, as a separately scheduled task.
The tablet page's scope includes `data.access`, so the commit that first shows the seats also changes the scope from `public` to `device`.
A press landing between that commit and the deferred cleanup was treated as belonging to the old table: its 500 ms timer was cleared and the Staff PIN dialog never opened.
The test presses the seat as soon as it is in the DOM, so a stall of a few milliseconds at that point produced the failure.
The test was already waiting correctly with `findByTestId`; no longer timeout could have passed.

## Reproduction

A 3 ms busy-wait placed right after Testing Library arms its zero-delay timer reproduced the exact failure every run.
The timer clear was traced to the hook's effect cleanup, about 10 ms after the press.
Plain CPU contention (six busy loops, three copies of the file, 108 holds) did not reproduce it.

## Fix

The table-change and unmount teardown now runs as a layout effect, inside the commit that changes the scope.
It can only reach a gesture that began under the old scope. A hold in progress is still cancelled on table change and on unmount.
The scroll listener keeps its own passive effect.

## Tests

- `tests/unit/tablet-countdown-and-press.test.js`: new case pressing inside the commit of a new scope; fails on the old hook, passes on the new one. The existing table-change and unmount cancellation cases are unchanged and pass.
- `tests/unit/tablet-player-action-entry.test.js`: unchanged, still strict; 15 consecutive runs pass, and the forced-stall reproduction passes with the fix.
