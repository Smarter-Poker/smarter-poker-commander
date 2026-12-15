// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SatinDialog } from '../../src/components/commander/shared/Satin';
import MysteryChestStage, { chestArtwork, chestScene } from '../../src/components/commander/MysteryChestStage';

afterEach(cleanup);

const view = props => createElement(MysteryChestStage, { playerName: 'Alex R.', tableNumber: 4, ...props });
const chest = n => screen.getByTestId('mystery-chest-' + n);

describe('Mystery chest stage', () => {
  it('keeps the front-facing chests floating independently through the reveal', () => {
    const { rerender } = render(view({ canPick: true, onPick: vi.fn() }));
    expect(chestArtwork()).toMatch(/\/images\/mystery-bounty\/cobalt-motion-v1\.webp$/);
    const phases = () => [1, 2, 3].map(n => chest(n).style.getPropertyValue('--phase'));
    const start = phases();
    expect(new Set(start).size).toBe(3);
    expect(start.every(phase => parseFloat(phase) < 0)).toBe(true);
    rerender(view({ selected: 1, prizes: [100, 300, 200] }));
    expect(phases()).toEqual(start);
  });

  it.each(['cobalt', 'emerald', 'platinum', 'ruby', 'arctic', 'noir'])('uses the %s scene, three fixed platforms and matching motion sheet', theme => {
    render(view({ theme }));
    expect(screen.getByTestId('mystery-chest-stage').dataset.theme).toBe(theme);
    expect(chestArtwork(theme)).toBe('/images/mystery-bounty/' + theme + '-motion-v1.webp');
    expect(chestScene(theme)).toBe('/images/mystery-bounty/' + theme + '-scene-v1.webp');
    for (const n of [1, 2, 3]) {
      const touch = chest(n);
      const base = touch.querySelector('[data-platform]');
      expect(base).toBeTruthy();
      expect(base.closest('[data-chest-art]')).toBeNull();
      expect(touch.getAttribute('aria-label')).toBe('Chest ' + n);
    }
  });

  it('falls back safely without turning settings into URLs', () => {
    for (const value of [null, 'other', 'toString', '../../images', {}, 1]) {
      expect(chestArtwork(value)).toBe(chestArtwork('cobalt'));
      expect(chestScene(value)).toBe(chestScene('cobalt'));
    }
  });

  it('focuses the sheet rather than preselecting a chest for a scanner Enter', () => {
    const onPick = vi.fn();
    render(createElement(SatinDialog, { id: 'mystery-chest-draw', label: 'Mystery Bounty' },
      view({ canPick: true, onPick })));
    expect(document.activeElement).toBe(screen.getByRole('dialog'));
    expect(chest(1).disabled).toBe(false);
    expect(onPick).not.toHaveBeenCalled();
  });

  it('keeps all choices hidden before the result and blocks passive or paused screens', () => {
    const onPick = vi.fn();
    const { rerender } = render(view({ onPick, canPick: false }));
    for (const state of [{ canPick: false }, { paused: true }, { picking: true }, { selected: 0 }]) {
      rerender(view({ onPick, canPick: true, ...state }));
      for (const n of [1, 2, 3]) {
        expect(chest(n).disabled).toBe(true);
        fireEvent.click(chest(n));
      }
    }
    expect(onPick).not.toHaveBeenCalled();
    expect(screen.getByRole('region').textContent).not.toMatch(/\$|Potential/);
  });

  it('dispatches the zero-based choice once for overlapping taps, and re-enables after a failed request settles', async () => {
    let settle;
    const request = new Promise(resolve => { settle = resolve; });
    const onPick = vi.fn().mockReturnValue(request);
    render(view({ onPick, canPick: true }));
    fireEvent.click(chest(3));
    fireEvent.click(chest(2));
    expect(onPick.mock.calls).toEqual([[2]]);
    settle();
    await request;
    fireEvent.click(chest(1));
    expect(onPick.mock.calls).toEqual([[2], [0]]);
  });

  it('reveals only the confirmed choice as won and preserves repeated values and cents', () => {
    const { rerender } = render(view({ canPick: true, onPick: vi.fn(), selected: 0, prizes: [1000, 1000, 42.5] }));
    expect(screen.getByRole('status').textContent).toContain('Won $1,000');
    expect(chest(1).getAttribute('aria-label')).toBe('Chest 1, Won $1,000');
    expect(chest(2).getAttribute('aria-label')).toBe('Chest 2, Potential $1,000');
    expect(chest(3).getAttribute('aria-label')).toBe('Chest 3, Potential $42.50');
    expect(screen.getAllByRole('button').every(button => button.disabled)).toBe(true);
    rerender(view({ selected: 2, prizes: [null, null, 200] }));
    expect(chest(1).textContent).not.toMatch(/\$|Potential/);
    expect(chest(3).getAttribute('aria-label')).toBe('Chest 3, Won $200');
  });

  it.each([
    [0, [700, 1840, 2320]],
    [1, [1840, 700, 2320]],
    [2, [1840, 2320, 700]],
  ])('opens choice %i on the first downbeat, then the other two from left to right', (selected, starts) => {
    render(view({ selected, prizes: [250, 5000, 1000] }));
    for (const n of [1, 2, 3]) {
      expect(chest(n).style.getPropertyValue('--open')).toBe(starts[n - 1] + 'ms');
      expect(chest(n).dataset.outcome).toBe(n === selected + 1 ? 'won' : 'other');
    }
  });
});
