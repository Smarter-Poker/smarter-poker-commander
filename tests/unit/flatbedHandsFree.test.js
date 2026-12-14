import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  FLATBED_AUTO_TRIGGER_KEY,
  applyFlatbedAutoTrigger,
  readFlatbedAutoTrigger,
  writeFlatbedAutoTrigger,
} from '../../src/lib/commander/flatbedAutoTrigger';

const memStore = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), m };
};

describe('M280v2 hands-free desk preference', () => {
  it('defaults to on and persists per desk', () => {
    const s = memStore();
    expect(readFlatbedAutoTrigger(s)).toBe(true);
    writeFlatbedAutoTrigger(false, s);
    expect(s.m.get(FLATBED_AUTO_TRIGGER_KEY)).toBe('0');
    expect(readFlatbedAutoTrigger(s)).toBe(false);
    writeFlatbedAutoTrigger(true, s);
    expect(readFlatbedAutoTrigger(s)).toBe(true);
  });

  it('uses the same storage key Desk Station Profiles writes', () => {
    expect(FLATBED_AUTO_TRIGGER_KEY).toBe('commander_flatbed_auto_trigger');
  });

  it('fails safe when storage throws and tolerates sessions without setAutoTrigger', () => {
    const broken = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
    expect(readFlatbedAutoTrigger(broken)).toBe(true);
    expect(() => writeFlatbedAutoTrigger(false, broken)).not.toThrow();
    expect(applyFlatbedAutoTrigger({}, memStore())).toBe(true);
    const calls = [];
    const s = memStore();
    writeFlatbedAutoTrigger(false, s);
    expect(applyFlatbedAutoTrigger({ setAutoTrigger: (v) => calls.push(v) }, s)).toBe(false);
    expect(calls).toEqual([false]);
  });

  it('wires card placement into enrollment and the members page', () => {
    const root = process.cwd();
    const modal = readFileSync(path.join(root, 'src/components/commander/members/AddMemberModal.jsx'), 'utf8');
    const page = readFileSync(path.join(root, 'pages/commander/members.js'), 'utf8');
    expect(modal).toMatch(/onCardDetected:\s*\(\)\s*=>\s*{\s*if \(enrollmentCompleteRef\.current \|\| stepRef\.current !== 1\) return;\s*handleScanFlatbed\(\);/);
    expect(modal).toMatch(/applyFlatbedAutoTrigger\(flatbed\)/);
    expect(modal).toMatch(/data-testid="flatbed-auto-trigger"/);
    expect(page).toMatch(/onCardDetected:\s*\(\)\s*=>\s*{\s*handleFlatbedScanOnPageRef\.current\?\.\(\);/);
    expect(page).toMatch(/applyFlatbedAutoTrigger\(flatbed\)/);
  });
});
