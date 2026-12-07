import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { storedWaitlistStatus } from '../../pages/api/waitlist/[id].js';

// QA sweep 2026-12-07: PATCH { status: 'no_show' } returned 500 because the
// commander_waitlist status CHECK admits only these values.
const DB_ALLOWED = new Set(['waiting', 'called', 'seated', 'passed', 'removed']);

describe('waitlist PATCH writes only statuses the database accepts', () => {
  it('maps no_show and cancelled onto allowed statuses', () => {
    expect(storedWaitlistStatus('no_show')).toBe('passed');
    expect(storedWaitlistStatus('cancelled')).toBe('removed');
    expect(storedWaitlistStatus('waiting')).toBe('waiting');
    expect(storedWaitlistStatus('called')).toBe('called');
  });

  it('every status the PATCH route accepts is storable', () => {
    const src = readFileSync(join(process.cwd(), 'pages/api/waitlist/[id].js'), 'utf8');
    const m = src.match(/VALID_PATCH_STATUSES = new Set\(\[([^\]]+)\]\)/);
    const accepted = m[1].split(',').map((x) => x.trim().replace(/'/g, ''));
    for (const st of accepted) expect(DB_ALLOWED.has(storedWaitlistStatus(st))).toBe(true);
  });
});

// QA sweep 2026-12-07: the player status page read the estimate frozen at
// join time ("~60 Min" at #2 after moving up from #4).
describe('waitlist status GET re-estimates the wait from the live place in line', () => {
  it('overrides the stored estimate with estimateWaitMinutes(queuePosition, pace)', () => {
    const src = readFileSync(join(process.cwd(), 'pages/api/waitlist/[id].js'), 'utf8');
    expect(src).toContain('estimateWaitMinutes(queuePosition, pace)');
    expect(src).toContain('data.estimated_wait_minutes = liveEstimate');
  });
});
