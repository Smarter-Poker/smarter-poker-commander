/** Phones registered on the public clock are told, once, two minutes before play resumes (2026-12-24). Nothing ever sent it. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { harness } from './helpers/w2cHarness';
import { heldUntil, pushBreakEnding } from '../../src/lib/commander/breakEndingPush';

const NOW = Date.parse('2026-12-24T01:00:00.000Z');
const iso = (seconds) => new Date(NOW + seconds * 1000).toISOString();
let seq = 0;
let tournament;
const phone = (id, extra = {}) => ({ id, is_active: true, endpoint: `https://fcm.googleapis.com/${id}`, subscription_data: { keys: { p256dh: 'p', auth: 'a' }, tournament_id: tournament.id, ...extra } });
const onBreak = (seconds) => ({ on_break: true, isRunning: false, break_started_at: iso(-600), break_ends_at: iso(seconds) });
const push = (clockState, send, extra = {}) => pushBreakEnding(harness.client(), { tournament, clockState, blindRow: null, levelRemainingMs: 0, nowMs: NOW, send, ...extra });
const phones = () => harness.db.tables.commander_push_subscriptions;

beforeEach(() => {
  tournament = { id: `t-${seq += 1}`, name: 'Nightly', status: 'paused', current_level: 2 };
  harness.reset({ commander_push_subscriptions: [phone('a'), phone('b', { locale: 'es' }), { ...phone('other'), subscription_data: { keys: {}, tournament_id: 'elsewhere' } }] });
});

describe('what the room is waiting on', () => {
  it('is a break, a pause with a resume time or a break level, and nothing else', () => {
    const at = (over) => heldUntil({ tournament, clockState: {}, blindRow: null, levelRemainingMs: 90000, nowMs: NOW, ...over })?.endsAt ?? null;
    expect(at({ clockState: onBreak(90) })).toBe(NOW + 90000);
    expect(at({ clockState: { pausedAt: iso(-60), estimated_resume_at: iso(60) } })).toBe(NOW + 60000);
    expect(at({})).toBeNull();
    const running = { ...tournament, status: 'running' };
    const clockState = { isRunning: true, levelStartedAt: iso(-60) };
    expect(at({ tournament: running, clockState, blindRow: { is_break: true } })).toBe(NOW + 90000);
    expect(at({ tournament: running, clockState, blindRow: { small_blind: 100 } })).toBeNull();
  });
});

describe('the push', () => {
  it('goes once to each phone registered for this event, in its language', async () => {
    const send = vi.fn(async () => ({ ok: true }));
    expect(await push(onBreak(110), send)).toBe(2);
    expect(push(onBreak(100), send)).toBeNull();
    expect(send.mock.calls.map(([sub]) => sub.endpoint).sort()).toEqual(['https://fcm.googleapis.com/a', 'https://fcm.googleapis.com/b']);
    expect(send.mock.calls.map(([, payload]) => payload.title).sort()).toEqual(['El Juego Se Reanuda En Unos Dos Minutos', 'Play Resumes In About Two Minutes']);
    expect(send.mock.calls[0][2]).toEqual({ ttl: 110 });
  });

  it('is not sent again by another server to a phone already told', async () => {
    const key = `break:${iso(-600)}`;
    for (const p of phones()) p.subscription_data.last_break_key = key;
    const send = vi.fn(async () => ({ ok: true }));
    expect(await push(onBreak(110), send)).toBe(0);
    expect(send).not.toHaveBeenCalled();
  });

  it('is not sent early, late, or while play is on', () => {
    const send = vi.fn();
    expect(push(onBreak(121), send)).toBeNull();
    expect(push(onBreak(0), send)).toBeNull();
    expect(push({ isRunning: true }, send)).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  it('retires a phone whose subscription is gone', async () => {
    await push(onBreak(60), async (sub) => (sub.endpoint.endsWith('/a') ? { ok: false, expired: true } : { ok: true }));
    expect(phones().find((p) => p.id === 'a').is_active).toBe(false);
    expect(phones().find((p) => p.id === 'b').is_active).toBe(true);
  });

  it('never stops the clock from answering', () => {
    expect(pushBreakEnding(null, { tournament: null, get clockState() { throw new Error('broken'); } })).toBeNull();
  });

  it('is asked for by every clock read, and the phone page makes a subscription to send to', () => {
    expect(readFileSync('pages/api/tournaments/[id]/clock.js', 'utf8')).toMatch(/pushBreakEnding\(getSupabase\(\), \{ tournament, clockState/);
    expect(readFileSync('pages/commander/tournaments/[id]/phone.js', 'utf8')).toContain('browserPushSubscription()');
  });
});
