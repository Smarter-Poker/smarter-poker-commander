/**
 * LAW: the Streaming page says what it does (2026-12-11, Promotions and
 * Displays lane 4). Commander never carries video; its buttons only record
 * which feature tables are on air. The route, the masthead title "Streaming"
 * and the OBS / vMix overlay URL generator stay.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PAGE_HEADERS } from '../../src/components/commander/shared/pageHeaders.js';

const root = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(root, p), 'utf8');
const src = read('pages/commander/streaming.js');

describe('streaming page copy', () => {
  it('names its actions after what they record', () => {
    expect(src).toMatch(/Mark Table Live\n/);
    expect(src).toMatch(/Mark Table Off Air\n/);
    expect(src).not.toMatch(/>\s*Start Stream\s*</);
    expect(src).not.toMatch(/Start Stream\n|Stop Stream\n|'Stop Stream'/);
    expect(src).not.toMatch(/End The Live Broadcast Feed For All Viewers/);
  });

  it('keeps the masthead and route, with a tracker subtitle', () => {
    expect(PAGE_HEADERS['/commander/streaming'].title).toBe('Streaming');
    expect(src).toMatch(/<CommanderLayout title="Streaming"/);
    expect(src).toMatch(/title="Feature Table Tracker"/);
    expect(src).toMatch(/<h2 className="text-lg font-bold text-white">Feature Table Tracker<\/h2>/);
  });

  it('says in one plain line that the stream runs in OBS or vMix', () => {
    expect(src).toMatch(/data-stream-honesty[^>]*>\s*The Actual Stream Runs In OBS Or vMix\./);
    expect(src).toMatch(/title: 'The Stream Runs In OBS Or vMix'/);
  });

  it('keeps the OBS / vMix overlay URL generator', () => {
    expect(src).toMatch(/OBS \/ vMix Broadcast Overlay URL Generator/);
    expect(src).toMatch(/Copy OBS Overlay URL/);
  });

  it('the API answers in the same words', () => {
    const start = read('pages/api/streaming/[tableId]/start.js');
    const stop = read('pages/api/streaming/[tableId]/stop.js');
    expect(start).toMatch(/'Table Is Already Marked Live'/);
    expect(start).toMatch(/'Failed To Mark Table Live'/);
    expect(stop).toMatch(/'Table Is Not Marked Live'/);
    expect(stop).toMatch(/'Failed To Mark Table Off Air'/);
    for (const s of [start, stop]) expect(s).not.toMatch(/Start Stream'|Stop Stream'|Streaming'/);
  });
});

it('routes room cameras to the venue on Smarter.Poker separately from OBS controls', () => {
  expect(src).toContain("['owner', 'manager', 'admin'].includes(staff.role)");
  expect(src).toContain('https://smarter.poker/room-live?venue=${encodeURIComponent(venueId)}');
  expect(src).toContain('Open Room Camera');
});
