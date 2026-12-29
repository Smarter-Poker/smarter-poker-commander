/** Average stack and "chips in play" are chips issued, never the last typed counts (2026-12-24). */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { chipsIssued, openingStacks, overIssuedText, withChipsIssued } from '../../src/lib/commander/chipsIssued';

const h = (id, entry_id, chips) => ({ id, entry_id, chips, recorded_at: `2026-12-24T12:00:${String(id).padStart(2, '0')}Z` });

describe('chips issued', () => {
  it('an entry opens with its first stack above zero, whatever was typed later', () => {
    const opening = openingStacks([h(3, 'a', 125000), h(1, 'a', 15100), h(2, 'alt', 0), h(4, 'alt', 20000), h(5, 'waiting', 0)]);
    expect([opening.get('a'), opening.get('alt'), opening.get('waiting')]).toEqual([15100, 20000, 0]);
  });

  it('counts busted players, and not refunded or waiting ones', () => {
    const t = { starting_chips: 20000, rebuy_chips: 15000 };
    const entries = [
      { id: 'a', status: 'eliminated', rebuy_count: 1 }, { id: 'b', status: 'seated', addon_taken: true },
      { id: 'c', status: 'cancelled' }, { id: 'd', status: 'alternate' },
    ];
    expect(chipsIssued(t, entries, new Map())).toBe(20000 + 15000 + 20000 + 20000);
  });

  it('says so only when more chips are counted than exist', () => {
    expect(overIssuedText({ issued: 211400, counted: 539400 })).toBe('Stacks Now Add Up To 539,400 Chips, But Only 211,400 Were Issued. Finish Counting, Then Check The Counts.');
    expect(overIssuedText({ issued: 211400, counted: 211400 })).toBe('');
    expect(overIssuedText({ issued: 211400, counted: 100 })).toBe('');
    expect(overIssuedText(null)).toBe('');
  });

  it('a row leaves the server with the true total and average, read again only after an entry changes', async () => {
    const reads = [];
    const tables = {
      commander_tournament_entries: [
        ...Array.from({ length: 13 }, (_, i) => ({ id: `out${i}`, status: 'eliminated', current_chips: 0 })),
        ...Array.from({ length: 7 }, (_, i) => ({ id: `in${i}`, status: 'seated', current_chips: 20000 })),
      ],
      commander_tournament_chip_history: [],
    };
    const sb = { from: (name) => {
      reads.push(name);
      const q = { select: () => q, eq: () => q, neq: () => q, order: () => q, gt: () => q, limit: () => q, range: () => q, then: (ok) => ok({ data: tables[name], error: null }) };
      return q;
    } };
    const stored = { id: 't1', status: 'running', starting_chips: 20000, players_remaining: 7, current_entries: 20, updated_at: 'a', total_chips_in_play: 140000, average_stack: 20000 };
    expect((await withChipsIssued(sb, [stored]))[0]).toMatchObject({ total_chips_in_play: 400000, average_stack: 57143 });
    const first = reads.length;
    await withChipsIssued(sb, [stored]);
    expect(reads.length).toBe(first);
    await withChipsIssued(sb, [{ ...stored, updated_at: 'b' }]);
    expect(reads.length).toBe(first * 2);
  });

  it('leaves events not in play alone, and sends the stored row when the entries cannot be read', async () => {
    const broken = { from: () => { throw new Error('down'); } };
    const done = { id: 't2', status: 'completed', players_remaining: 1, average_stack: 5 };
    const live = { id: 't3', status: 'paused', players_remaining: 2, average_stack: 5 };
    expect(await withChipsIssued(broken, [done, live, null])).toEqual([done, live, null]);
  });

  it('every route that sends the stored columns passes through it', () => {
    const files = execFileSync('git', ['ls-files', 'pages/api'], { encoding: 'utf8' }).split('\n').filter((f) => f.endsWith('.js'));
    // These write or reconcile chip totals directly; they do not show a live average.
    const own = ['pages/api/tournaments/[id]/combine-flights.js', 'pages/api/tournaments/[id]/closeout-pack.js', 'pages/api/tournaments/[id]/dead-stacks.js'];
    const loose = files.filter((f) => !own.includes(f)).filter((f) => {
      const src = readFileSync(f, 'utf8');
      return /total_chips_in_play|\baverage_stack\b/.test(src) && !/withChipsIssued\(/.test(src);
    });
    expect(loose).toEqual([]);
    expect(readFileSync('pages/commander/tournaments/[id]/public.js', 'utf8')).toMatch(/const totalChips = Number\(t\.total_chips_in_play\) \|\| summedChips/);
  });
});
