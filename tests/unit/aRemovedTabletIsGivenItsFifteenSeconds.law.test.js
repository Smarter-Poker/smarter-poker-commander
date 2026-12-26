/**
 * LAW: A REMOVED TABLET STOPS WORKING INSIDE THE CACHE TIME (2026-12-26).
 *
 * Each production server remembers a venue's removed tablets for 15 seconds, so a
 * server that did not handle the removal may honour the old credential until then.
 * The hourly sandbox check asked the instant after the removal and raised eight
 * false alarms in three days. It now holds the system to the promise it makes: no
 * device access once the cache time has passed, and nothing else is waited out.
 */
import { describe, it, expect } from 'vitest';
import { runFloorSandbox, REVOKED_DEVICE_GRACE_MS } from '../../src/lib/probe/floorSandboxWorkflow.mjs';
import { DEVICE_REVOCATION_CACHE_TTL_MS } from '../../src/lib/commander/deviceRevocationCache.js';
import { createSandboxRoom } from './helpers/floorSandboxRoom.js';

const VENUE = 4242;

/** A server whose answer to the old credential depends on the seconds since removal. */
async function run(answerAfter) {
  const room = createSandboxRoom({ venueId: VENUE });
  let now = 1_000_000;
  let removedAt = null;
  let asked = 0;
  const clock = { now: () => now, sleep: async (ms) => { now += ms; } };
  const page = (table, access) => ({ status: 200, body: { success: true, data: { access, table: { table_number: table }, players: [], tablet_ops: {} } } });
  const publicApi = async (_method, path, _body, extra = {}) => {
    const table = Number(new URL(path, 'http://room.invalid').searchParams.get('table'));
    const token = extra?.headers?.['x-device-credential'];
    if (!token) return page(table, 'public');
    if (!room.state.deviceTokens.find((d) => d.token === token)?.revoked) return page(table, 'device');
    removedAt ??= now;
    asked += 1;
    const answer = answerAfter(now - removedAt);
    return typeof answer === 'string' ? page(table, answer) : answer;
  };
  const outcome = await runFloorSandbox({ api: room.api, publicApi, venueId: VENUE, runTag: 'law', clock }).then(() => 'passed', (error) => error.message);
  return { outcome, asked, waited: now - removedAt };
}

describe('a removed tablet is given its fifteen seconds', () => {
  it('waits only as long as the cache lives, plus the time to ask', () => {
    expect(REVOKED_DEVICE_GRACE_MS).toBeGreaterThan(DEVICE_REVOCATION_CACHE_TTL_MS);
    expect(REVOKED_DEVICE_GRACE_MS).toBeLessThanOrEqual(DEVICE_REVOCATION_CACHE_TTL_MS + 5_000);
  });

  it('passes when another server still remembers the tablet for up to the cache time', async () => {
    for (const access of ['public', 401]) {
      const refused = access === 'public' ? 'public' : { status: 401, body: { success: false } };
      const result = await run((ms) => (ms < DEVICE_REVOCATION_CACHE_TTL_MS ? 'device' : refused));
      expect(result.outcome).toBe('passed');
      expect(result.waited).toBe(DEVICE_REVOCATION_CACHE_TTL_MS);
    }
  });

  it('asks once when the first answer already refuses', async () => {
    expect(await run(() => 'public')).toMatchObject({ outcome: 'passed', asked: 1, waited: 0 });
  });

  it('fails when the tablet still works after the cache time', async () => {
    const result = await run(() => 'device');
    expect(result.outcome).toMatch(/Revoked device credential was not rejected .*access=device, 20s after removal/);
    expect(result.waited).toBeLessThanOrEqual(REVOKED_DEVICE_GRACE_MS + 1_000);
  });

  it('never waits out an error or an unknown answer', async () => {
    for (const answer of [{ status: 500, body: null }, { status: 200, body: { data: {} } }]) {
      const result = await run(() => answer);
      expect(result.outcome).toMatch(/was not rejected/);
      expect(result.asked).toBe(1);
    }
  });
});
