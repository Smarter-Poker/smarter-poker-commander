import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

// QA sweep 2026-12-07 (Table Captain "waitlist history restore"):
// removing a name hard-deleted the row, so the desk Undo re-added the player
// as a NEW entry at the back of the list with a fresh join time, and there
// was no way to restore a name after the 15 second Undo window.
const read = (p) => readFileSync(join(process.cwd(), p), 'utf8');

describe('a removed waitlist name can be restored to its place', () => {
  it('DELETE is a soft remove, never a row delete', () => {
    const src = read('pages/api/waitlist/[id].js');
    const del = src.slice(src.indexOf("if (req.method === 'DELETE')"), src.indexOf('PATCH and other write methods'));
    expect(del).toMatch(/\.update\(\{ status: 'removed' \}\)/);
    expect(del).not.toMatch(/\.delete\(\)/);
  });

  it('the desk Undo restores the same row instead of re-adding the player', () => {
    const src = read('pages/commander/waitlist/desk.js');
    const undo = src.slice(src.indexOf('onUndo: async () => {'), src.indexOf('if (restore.ok)'));
    expect(undo).toContain('/api/commander/waitlist/${entry.id}');
    expect(undo).toContain("status: 'waiting'");
    expect(undo).not.toContain("'/api/commander/waitlist',");
  });

  it('the waitlist API lists the last 24 hours of removed names for the History drawer', () => {
    const src = read('pages/api/waitlist/index.js');
    expect(src).toMatch(/req\.query\.history/);
    expect(src).toContain("['removed', 'passed']");
    const drawer = read('src/components/commander/waitlist/WaitlistHistoryDrawer.jsx');
    expect(drawer).toContain('&history=1');
    expect(drawer).toContain("JSON.stringify({ status: 'waiting', expected_status: row.status })");
    expect(read('pages/commander/waitlist/desk.js')).toContain('<WaitlistHistoryDrawer');
  });

  it('the game-start radar never suggests opening a list that already has a game', () => {
    const src = read('src/components/commander/waitlist/DeskPowerPanel.jsx');
    expect(src).toContain('!openGameKeys.keys.has(g.key)');
  });
});
