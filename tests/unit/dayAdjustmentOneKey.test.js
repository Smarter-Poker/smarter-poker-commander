/**
 * @vitest-environment jsdom
 *
 * A manager adjusting entry is money. Its press keeps one key until the server's
 * answer is known: a retry that is refused says nothing about the first send
 * (2026-12-24). The real form hook, with the network under it faked.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const net = vi.hoisted(() => ({ next: [], keys: [] }));
vi.mock('../../src/lib/commander/commanderFetch', () => ({
  commanderFetch: vi.fn(async (url, opts = {}) => {
    if (opts.method !== 'POST') throw new Error('offline');
    net.keys.push(opts.headers['X-Idempotency-Key']);
    const answer = net.next.shift();
    if (answer === 'lost') throw new Error('connection reset');
    return new Response(JSON.stringify(answer.body), { status: answer.status });
  }),
}));

const { useDayAdjustment } = await import('../../src/components/commander/close-day/useDayAdjustment');

const refused = { status: 403, body: { success: false, error: { code: 'FORBIDDEN', message: 'Manager Access Required' } } };
const posted = { status: 201, body: { success: true, data: {} } };

function form() {
  const { result } = renderHook(() => useDayAdjustment({ venueId: 12, setToast: vi.fn(), attemptUrl: (key) => `/lookup?attempt_key=${key}`, refresh: vi.fn() }));
  const fill = () => act(() => { result.current.setAdjCloseDate('2026-12-23'); result.current.setAdjDelta('-25'); result.current.setAdjReason('Bundle was one bill short'); });
  const post = () => act(async () => { await result.current.handleSubmitAdjustment({ preventDefault() {} }); });
  return { result, fill, post };
}

beforeEach(() => { net.next = []; net.keys = []; });

describe('one key per adjusting entry', () => {
  it('lost, then refused, then accepted: all three are the same entry; the next one is new', async () => {
    const { result, fill, post } = form();
    fill();
    net.next = ['lost', refused, posted, posted];
    await post();
    expect(result.current.lostAdjustment.notice).toBeTruthy();
    expect(result.current.adjDelta).toBe('-25');
    await post();
    expect(result.current.adjustmentError).toBe('Manager Access Required');
    await post();
    expect(result.current.adjDelta).toBe('');
    expect(new Set(net.keys).size).toBe(1);
    fill();
    await post();
    expect(net.keys[3]).not.toBe(net.keys[0]);
  });

  it('refused with nothing owed is over', async () => {
    const { fill, post } = form();
    fill();
    net.next = [refused, posted];
    await post();
    await post();
    expect(net.keys[1]).not.toBe(net.keys[0]);
  });

  it('the close and the handoff mark a send that got no answer, by its own key', () => {
    const read = (file) => readFileSync(join(__dirname, '..', '..', file), 'utf8');
    expect(read('pages/commander/close-day.js')).toContain('attempts.unanswered(sentKey)');
    expect(read('pages/commander/shift-handoff.js')).toContain('attempts.current.unanswered(key)');
    // The same count on another business day is another close.
    expect(read('pages/commander/close-day.js')).toContain('attempts.key([venueId, todayKey,');
  });
});
