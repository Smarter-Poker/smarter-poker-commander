/**
 * Quick Jump dock rests as one small button and steps aside from page
 * controls (2026-12-11, Promotions and Displays lane 4).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  rectsIntersect, collapsedRect, findCoveredControl, DOCK_BUTTON_PX, DOCK_LEFT_PX, DOCK_CONTROL_SELECTOR,
} from '../../src/lib/commander/quickJumpDock.js';

const box = (left, top, width, height) => ({ left, top, right: left + width, bottom: top + height, width, height });
const el = (rect, inHost = false) => ({
  getBoundingClientRect: () => rect,
  closest: (sel) => (inHost && sel === '[data-power-host]' ? {} : null),
});
const win = (style = {}) => ({ getComputedStyle: () => ({ visibility: 'visible', display: 'inline-block', pointerEvents: 'auto', ...style }) });

describe('collapsed Quick Jump geometry', () => {
  it('sits in the bottom-left corner at the reserved offset', () => {
    const r = collapsedRect(1000, 16);
    expect(r).toEqual({ left: DOCK_LEFT_PX, right: DOCK_LEFT_PX + DOCK_BUTTON_PX, top: 1000 - 16 - DOCK_BUTTON_PX, bottom: 984 });
  });

  it('treats touching edges as clear and any shared area as overlap', () => {
    const dock = collapsedRect(1000, 16);
    expect(rectsIntersect(box(44, 900, 100, 40), dock)).toBe(false);
    expect(rectsIntersect(box(44, 950, 100, 40), dock)).toBe(false);
    expect(rectsIntersect(box(40, 950, 100, 40), dock)).toBe(true);
    expect(rectsIntersect(box(0, 984, 100, 40), dock)).toBe(false);
  });
});

describe('findCoveredControl', () => {
  const dock = collapsedRect(1000, 16);
  const doc = (nodes) => ({ querySelectorAll: (sel) => { expect(sel).toBe(DOCK_CONTROL_SELECTOR); return nodes; } });

  it('finds a page button under the dock', () => {
    const btn = el(box(20, 960, 80, 30));
    expect(findCoveredControl(doc([el(box(500, 960, 80, 30)), btn]), dock, win())).toBe(btn);
  });

  it('ignores the dock itself, zero-size, hidden and click-through controls', () => {
    expect(findCoveredControl(doc([el(box(8, 948, 36, 36), true)]), dock, win())).toBeNull();
    expect(findCoveredControl(doc([el(box(20, 960, 0, 0))]), dock, win())).toBeNull();
    expect(findCoveredControl(doc([el(box(20, 960, 80, 30))]), dock, win({ visibility: 'hidden' }))).toBeNull();
    expect(findCoveredControl(doc([el(box(20, 960, 80, 30))]), dock, win({ pointerEvents: 'none' }))).toBeNull();
  });

  it('the power host rests collapsed and fades out over a control', () => {
    const src = readFileSync(join(__dirname, '..', '..', 'src/components/commander/shared/CommanderPowerHost.jsx'), 'utf8');
    expect(src).toMatch(/findCoveredControl\(document, rect, window\)/);
    expect(src).toMatch(/data-quick-jump-dock=\{dockOpen \? 'open' : dockYield \? 'yielding' : 'resting'\}/);
    expect(src).toMatch(/dockYield && !dockOpen \? 'opacity-0 pointer-events-none'/);
    // The three tool buttons only exist while the dock is open.
    expect(src).toMatch(/\{dockOpen && \(\s*<>\s*<button[\s\S]*?Open TDA Rulebook Lookup/);
  });
});
