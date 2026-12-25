// @vitest-environment jsdom
/**
 * A chip count that cannot be true is refused, in words the room can act on
 * (2026-12-25). Club JAQK's Noon Turbo showed 539,400 chips for 211,400 issued.
 * The rule itself is a database trigger, proven in Club Arena by
 * scripts/ci/test-commander-chip-count-postgres.py; this pins what the routes
 * and screens do with its answer.
 */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { asksForReason, chipCountRefusal, overrideMarker } from '../../src/lib/commander/chipCountRefusal';

globalThis.React = React;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const { default: ChipReasonDialog } = await import('../../src/components/commander/td/ChipReasonDialog.jsx');

const SENTENCE = 'The Players Counted So Far Hold 260,700 Chips, But Only 211,400 Were Issued. Recount, Or Give A Reason To Save It.';
const REFUSED = { code: 'PT409', message: SENTENCE, details: '{"code":"CHIP_TOTAL_MISMATCH","issued":211400,"counted":260700,"players_counted":3,"players_left":14}' };

describe('the answer to a count that cannot be true', () => {
  it('gives staff the sentence, both totals and the way to save it', () => {
    const body = chipCountRefusal(REFUSED, { mayGiveReason: true });
    expect(body).toEqual({ success: false, error: { code: 'CHIP_TOTAL_MISMATCH', message: SENTENCE }, chip_check: { issued: 211400, counted: 260700 }, may_give_reason: true });
    expect(asksForReason({ status: 409 }, body)).toBe(true);
  });

  it('sends a tablet or a player to the floor instead', () => {
    const body = chipCountRefusal(REFUSED);
    expect(body.error.message).toBe('The Players Counted So Far Hold 260,700 Chips, But Only 211,400 Were Issued. Recount, Or Ask The Floor To Check It.');
    expect(asksForReason({ status: 409 }, body)).toBe(false);
  });

  it('leaves every other failure alone', () => {
    for (const e of [null, { code: '23514' }, { code: 'PT409', details: null }, { code: 'PT409', details: '{"code":"OTHER"}' }]) expect(chipCountRefusal(e)).toBeNull();
    expect(asksForReason({ status: 409 }, { error: { code: 'ENTRY_CHANGED' } })).toBe(false);
  });

  it('takes a reason only when there is one', () => {
    for (const r of [undefined, null, 7, '', '   ', 'ok']) expect(overrideMarker(r, 's1')).toEqual({});
    expect(overrideMarker(' Two rebuys were not entered ', 's1').chip_override).toMatchObject({ reason: 'Two rebuys were not entered', by: 's1' });
  });
});

describe('every route that types a stack', () => {
  it('answers the refusal, never a bare failure', () => {
    const files = execFileSync('git', ['ls-files', 'pages/api'], { encoding: 'utf8' }).split('\n').filter((f) => f.endsWith('.js'));
    const typed = files.filter((f) => /chip_updated_at:|last_self_reported:/.test(readFileSync(f, 'utf8')));
    expect(typed.sort()).toEqual([
      'pages/api/dealer/session-action.js',
      'pages/api/tournaments/[id]/bag-and-tag.js',
      'pages/api/tournaments/[id]/entries/[entryId]/chips.js',
      'pages/api/tournaments/[id]/my-chips.js',
    ]);
    for (const f of typed) expect(readFileSync(f, 'utf8'), f).toMatch(/if \(refusal\) return res\.status\(409\)\.json\(refusal\)/);
  });

  it('takes a reason from staff only', () => {
    expect(readFileSync('pages/api/tournaments/[id]/entries/[entryId]/chips.js', 'utf8')).toMatch(/caller\.access === 'staff' \? overrideMarker\(/);
    expect(readFileSync('pages/api/tournaments/[id]/bag-and-tag.js', 'utf8')).toMatch(/caller\.access === 'staff' \? overrideMarker\(/);
    expect(readFileSync('pages/api/tournaments/[id]/my-chips.js', 'utf8')).not.toMatch(/overrideMarker/);
  });

  it('the director screens open the reason window', () => {
    for (const f of ['pages/commander/td/[tournamentId]/chips.js', 'pages/commander/td/[tournamentId]/players.js']) {
      const src = readFileSync(f, 'utf8');
      expect(src, f).toMatch(/asksForReason\(res, json\)/);
      expect(src, f).toMatch(/<ChipReasonDialog /);
      expect(src, f).toMatch(/override_reason: reason/);
    }
  });
});

describe('the reason window', () => {
  let root;
  afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ''; });
  const open = async (props) => {
    root = createRoot(document.body.appendChild(document.createElement('div')));
    await act(async () => root.render(React.createElement(ChipReasonDialog, props)));
    return (text) => [...document.querySelectorAll('button')].find((b) => b.textContent === text);
  };

  it('says what is wrong and saves only with a reason', async () => {
    const onSave = vi.fn(); const onRecount = vi.fn();
    const button = await open({ message: SENTENCE, onSave, onRecount });
    expect(document.querySelector('[role="alert"]').textContent).toBe(SENTENCE);
    expect(button('Save With Reason').disabled).toBe(true);
    const box = document.querySelector('textarea');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, 'Two rebuys were not entered');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => button('Save With Reason').click());
    expect(onSave).toHaveBeenCalledWith('Two rebuys were not entered');
    await act(async () => button('Recount').click());
    expect(onRecount).toHaveBeenCalledTimes(1);
  });

  it('is not there when nothing was refused', async () => {
    await open({ message: '', onSave: vi.fn(), onRecount: vi.fn() });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
});
