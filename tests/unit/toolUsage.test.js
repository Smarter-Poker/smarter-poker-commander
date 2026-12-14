import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import { ACTION_TOOLS, SEEN_TOOLS, recordToolUse, summarizeToolUsage, toolUsageLabel, isSeenTool } from '../../src/lib/commander/toolUsage';
import { TOURNAMENT_TOOLS, TOURNAMENT_TOOL_KEYS } from '../../src/lib/commander/tournamentToolSwitches';
import { translateString } from '../../src/lib/commander/staffTranslate';

const es = JSON.parse(fs.readFileSync('src/lib/commander/i18n/staff-es.json', 'utf8'));

describe('tournament tool usage', () => {
  it('every tool is counted exactly one way', () => {
    expect([...ACTION_TOOLS, ...SEEN_TOOLS].sort()).toEqual([...TOURNAMENT_TOOL_KEYS].sort());
    expect(isSeenTool('finish_eta')).toBe(true);
    expect(isSeenTool('shot_clock_fleet')).toBe(false);
    expect(isSeenTool('anything_else')).toBe(false);
  });

  it('records a successful use with the tool and role only, and never throws', async () => {
    const insert = vi.fn(async () => ({ error: null }));
    await recordToolUse({ from: () => ({ insert }) }, 12, 'restart_gate', 'floor');
    expect(insert).toHaveBeenCalledWith({ venue_id: 12, action: 'tool_use', details: { tool: 'restart_gate', role: 'floor' }, performed_by_name: 'tool' });
    await expect(recordToolUse({ from: () => { throw new Error('down'); } }, 12, 'restart_gate')).resolves.toBeUndefined();
    insert.mockClear();
    await recordToolUse({ from: () => ({ insert }) }, 12, 'finish_eta');
    expect(insert).not.toHaveBeenCalled();
  });

  it('summarises uses and showings per tool, in switch order, ignoring the wrong kind', () => {
    const rows = [
      { action: 'tool_use', details: { tool: 'restart_gate' }, created_at: '2026-12-10T00:00:00Z' },
      { action: 'tool_use', details: { tool: 'restart_gate' }, created_at: '2026-12-12T00:00:00Z' },
      { action: 'tool_seen', details: { tool: 'finish_eta' }, created_at: '2026-12-11T00:00:00Z' },
      { action: 'tool_seen', details: { tool: 'restart_gate' }, created_at: '2026-12-13T00:00:00Z' },
      { action: 'tool_use', details: { tool: 'not_a_tool' } },
    ];
    const out = summarizeToolUsage(rows);
    expect(out.map((r) => r.tool)).toEqual(TOURNAMENT_TOOL_KEYS);
    expect(out.find((r) => r.tool === 'restart_gate')).toEqual({ tool: 'restart_gate', kind: 'used', count: 2, last_at: '2026-12-12T00:00:00Z' });
    expect(out.find((r) => r.tool === 'finish_eta')).toMatchObject({ kind: 'seen', count: 1 });
    expect(out.find((r) => r.tool === 'keep_apart')).toMatchObject({ kind: 'used', count: 0, last_at: null });
  });

  it('says it in plain words, and every phrasing has Spanish', () => {
    const lines = [
      toolUsageLabel({ kind: 'used', count: 0 }, 30), toolUsageLabel({ kind: 'used', count: 1 }, 30), toolUsageLabel({ kind: 'used', count: 7 }, 30),
      toolUsageLabel({ kind: 'seen', count: 0 }, 30), toolUsageLabel({ kind: 'seen', count: 1 }, 30), toolUsageLabel({ kind: 'seen', count: 7 }, 30),
    ];
    expect(lines).toEqual(['Not Used In The Last 30 Days', 'Used Once In The Last 30 Days', 'Used 7 Times In The Last 30 Days',
      'Not Shown In The Last 30 Days', 'Shown Once In The Last 30 Days', 'Shown 7 Times In The Last 30 Days']);
    for (const line of lines) expect(translateString(line, es), line).toBeTruthy();
  });

  it('every tool has a three-step how-to guide, all in Spanish too', () => {
    for (const tool of TOURNAMENT_TOOLS) {
      expect(tool.guide, tool.key).toHaveLength(3);
      for (const step of tool.guide) {
        expect(step).not.toMatch(/[—–]/);
        expect(translateString(step, es), step).toBeTruthy();
      }
    }
    for (const t of ['How To Use', 'Hide How To Use']) expect(translateString(t, es)).toBeTruthy();
  });

  it('the usage API stores no player or staff identity for tools', () => {
    const src = fs.readFileSync('pages/api/usage.js', 'utf8');
    expect(src).toMatch(/details: \{ tool, role: staff\.role \|\| null \}/);
    expect(src).not.toMatch(/staff\.(id|name|email)/);
  });
});
