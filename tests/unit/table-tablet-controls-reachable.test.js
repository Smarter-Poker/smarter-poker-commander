import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { TABLE_HOUSE_RULE_OPTIONS } from '../../pages/api/tables/house-rules.js';

// QA wave 2 (2026-12-07): the table tablet's Straddle / Bomb Pots / QR
// Concierge / Service controls were drawn under the app header and under the
// floor tools bar, so a real tap never reached them; and every house-rule
// chip tap answered 400 because the chip keys were not accepted.
const tablet = fs.readFileSync('pages/commander/tablet/[tableNumber].js', 'utf8');

describe('table tablet controls are reachable', () => {
  it('starts below the app header', () => {
    expect(tablet).toMatch(/useAppHeaderOffset\(\)/);
    expect(tablet).toMatch(/\{ \.\.\.fullScreenStyle, top: headerOffset \}/);
    expect(tablet).not.toMatch(/<div style=\{fullScreenStyle\}>/);
  });
  it('table rules and action controls render in normal flow below the tools bar without overlapping seats', () => {
    const toolsEnd = tablet.indexOf('<TabletFloorToolsBar');
    const toolbarRow = tablet.indexOf('className="cmd-tablet-toolbar-row"');
    const ruleTools = tablet.indexOf('className="cmd-tablet-rule-tools"');
    const actionTools = tablet.indexOf('className="cmd-tablet-action-tools"');
    expect(toolsEnd).toBeGreaterThan(-1);
    expect(toolbarRow).toBeGreaterThan(toolsEnd);
    expect(ruleTools).toBeGreaterThan(toolbarRow);
    expect(actionTools).toBeGreaterThan(ruleTools);
  });
  it('Escape closes the tablet dialogs', () => {
    expect(tablet).toMatch(/useEscapeToClose\(\[/);
  });
});

describe('house-rule chips are valid rule keys', () => {
  it('accepts every tablet chip key', () => {
    for (const k of ['straddle', 'bomb_pots', 'run_it_twice', 'kill_pot', 'no_chop']) {
      expect(TABLE_HOUSE_RULE_OPTIONS[k]).toBeTruthy();
    }
  });
  it('accepts the chip map the tablets send', () => {
    const api = fs.readFileSync('pages/api/tables/house-rules.js', 'utf8');
    expect(api).toMatch(/filter\(\(\[, on\]\) => on === true\)/);
  });
});
