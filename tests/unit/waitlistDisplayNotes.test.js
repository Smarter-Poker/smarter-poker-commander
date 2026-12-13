import { expect, it } from 'vitest';
import { cleanDisplayNotes } from '../../src/lib/commander/waitlistDisplayNotes';

it.each([
  [null, ''],
  ['commander-test-week-20261210', ''],
  ['[TC:T1 S3] [SOURCE:walk_in] COMMANDER-TEST-WEEK-20271201', ''],
  ['Call [commander-test-week-2026-12-01] Alex commander-test-week-20300101', 'Call Alex'],
  ['Call next week [On My Way]', 'Call next week'],
  ['[Table Break] Table 1', 'Table Break: Table 1'],
])('returns only readable waitlist notes for %s', (raw, expected) => {
  expect(cleanDisplayNotes(raw)).toBe(expected);
});
