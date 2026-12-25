/**
 * A DAY LEFT OPEN REACHES THE MANAGER (2026-12-25).
 *
 * Club JAQK's December 22 business day was never closed and its Noon Turbo was
 * left paused with 14 players. For three days only the owner's morning email
 * said so; nothing in the room's own app did.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  EVENT_IDLE_HOURS,
  ROOM_LEFT_OPEN_HOURS,
  eventNeedsResultRows,
  roomLeftOpenRows,
} from '../../src/lib/commander/roomOpening';

const now = Date.parse('2026-12-25T16:00:00Z');
const room = (opened_at, extra = {}) => ({
  room_open: true,
  desk_customization: { tc_config: { last_open_day: { opened_at, business_date: opened_at.slice(0, 10), opening_bank: 1000 } } },
  ...extra,
});
const ago = (hours) => new Date(now - hours * 3600000).toISOString();

describe('a day left open', () => {
  it('names the real December 22 day and leads to Close Day', () => {
    const [row] = roomLeftOpenRows(room('2026-12-22T16:33:39.038Z'), now);
    expect(row).toMatchObject({ href: '/commander/close-day', severity: 'critical', category: 'room_left_open' });
    expect(row.detail).toContain('2026-12-22');
    expect(row.detail).toContain('71 Hours');
  });
  it('stays quiet for a normal long day, a closed room and a room with no record', () => {
    expect(roomLeftOpenRows(room(ago(ROOM_LEFT_OPEN_HOURS - 1)), now)).toEqual([]);
    expect(roomLeftOpenRows(room(ago(80), { room_open: false }), now)).toEqual([]);
    expect(roomLeftOpenRows({ room_open: true }, now)).toEqual([]);
    expect(roomLeftOpenRows(null, now)).toEqual([]);
  });
  it('comes back the next day after it was dismissed', () => {
    const settings = room('2026-12-22T16:33:39.038Z');
    expect(roomLeftOpenRows(settings, now)[0].id).not.toBe(roomLeftOpenRows(settings, now + 86400000)[0].id);
  });
});

describe('an event nobody finished', () => {
  const event = (hours) => ({ id: 'e1', name: 'Noon Turbo NLH', settings: { clock_state: { pausedAt: ago(hours) } }, scheduled_start: ago(200) });
  it('is named after twelve still hours, by its last clock movement', () => {
    expect(eventNeedsResultRows([event(EVENT_IDLE_HOURS + 1)], now)[0].detail).toContain('Noon Turbo NLH');
    expect(eventNeedsResultRows([event(EVENT_IDLE_HOURS - 1)], now)).toEqual([]);
    expect(eventNeedsResultRows([{ id: 'x' }], now)).toEqual([]);
    expect(eventNeedsResultRows(undefined, now)).toEqual([]);
  });
});

it('the manager feed carries both, and neither read writes', () => {
  const server = readFileSync(join(process.cwd(), 'src/lib/commander/floorAttentionServer.js'), 'utf8');
  expect(server).toContain('includeExecutiveAlerts ? readSystemAlerts(sb, venueId, now)');
  const block = server.slice(server.indexOf('async function readUnclosedWork'), server.indexOf('async function readSystemAlerts'));
  expect(block).toContain('roomLeftOpenRows');
  expect(block).toContain('eventNeedsResultRows');
  expect(block).not.toMatch(/\.(update|insert|upsert|delete|rpc)\(/);
});
