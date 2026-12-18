/**
 * The league Championship Final seats its field in one database transaction
 * (2026-12-18). It used to insert 200 rows at a time without looking for a
 * qualifier's own registration: a registered qualifier got two seats, and a
 * failure part way left a half seated final the "already seeded" check then
 * refused to finish. The database half is proven on real PostgreSQL by
 * scripts/ci/test-seeding-adopts-live-entry.sh.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { seatLeagueQualifiers } from '../../pages/api/leagues/[id]/season';

const ask = async (answer, opts = {}) => {
  const calls = [];
  const sent = {};
  const res = { status(c) { sent.status = c; return this; }, json(b) { sent.body = b; return this; } };
  const sb = { rpc: async (fn, args) => { calls.push({ fn, args }); return answer; } };
  const out = await seatLeagueQualifiers(sb, res, { tournamentId: 't', leagueId: 'l', rows: [{ player_name: 'A' }], ...opts });
  return { out, sent, calls };
};

describe('seatLeagueQualifiers', () => {
  it('makes one call carrying every row and the released seat, and returns the entries', async () => {
    const { out, calls, sent } = await ask({ data: { status: 'ok', entries: [{ entry_id: 'e' }] } }, { releaseEntryId: 'gone' });
    expect(out).toEqual([{ entry_id: 'e' }]);
    expect(sent).toEqual({});
    expect(calls).toEqual([{ fn: 'commander_seat_league_qualifiers', args: { p_tournament_id: 't', p_league_id: 'l', p_rows: [{ player_name: 'A' }], p_release_entry_id: 'gone' } }]);
  });

  it.each([
    ['already_seeded', 409, 'ALREADY_SEEDED'], ['event_started', 409, 'EVENT_STARTED'], ['event_over', 409, 'EVENT_OVER'],
    ['not_active', 404, 'NOT_FOUND'], ['tournament_not_found', 404, 'NOT_FOUND'],
  ])('answers %s as a clean refusal', async (status, code, name) => {
    const { out, sent } = await ask({ data: { status } });
    expect(out).toBeNull();
    expect(sent.status).toBe(code);
    expect(JSON.stringify(sent.body)).toContain(name);
  });

  it('names a taken seat, and never reports a partial or unreadable answer as seated', async () => {
    const taken = await ask({ error: { code: '23505', message: 'duplicate key value violates unique constraint "uq_commander_entries_live_seat"' } });
    expect(taken.out).toBeNull();
    expect(taken.sent.status).toBe(409);
    await expect(ask({ error: { code: '57014', message: 'timeout' } })).rejects.toBeTruthy();
    await expect(ask({ data: { status: 'ok', entries: [] } })).rejects.toThrow();
    await expect(ask({ data: null })).rejects.toThrow();
  });
});

describe('law: season.js has no blind seeding insert', () => {
  it('inserts entries directly only for the brand new TOC finale it just created', () => {
    const src = readFileSync(join(__dirname, '../../pages/api/leagues/[id]/season.js'), 'utf8');
    const inserts = src.match(/commander_tournament_entries'\)\s*\.insert\(([^)]*)\)/g) || [];
    expect(inserts).toHaveLength(1);
    expect(inserts[0]).toContain('entryRows');
    expect(src).not.toMatch(/league_qualifier_of:/);
  });
});
