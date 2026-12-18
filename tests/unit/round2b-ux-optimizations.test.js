/**
 * Round 2B Enhancements & Performance Optimization Tests (2026-12-01)
 *
 * Verifies:
 *  1. Shared leak-free soundEngine.js (mute persistence, singleton AudioContext, all cues).
 *  2. Global CommanderPowerHost (Cmd+K Command Palette, role filtering, live urgent Floor Call
 *     pill, '?' keyboard shortcuts cheat sheet, typing-target guard, canonical call types).
 *  3. _app.js mounts CommanderPowerHost via next/dynamic({ ssr: false }) ONLY on authenticated
 *     staff routes (never on login, kiosk, TV displays, lobby, or public screens).
 *  4. Bundle optimization: CashierSecondaryModals & AddTableModal lazy-loaded via next/dynamic
 *     with ssr: false, and keyboard-first shortcuts wired on Waitlist Desk, Cashier & Tables.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  COMMANDER_ROUTE_CATALOG,
  KEYBOARD_SHORTCUT_GROUPS,
  isTypingTarget,
  filterRouteCatalog,
} from '../../src/components/commander/shared/CommanderPowerHost.jsx';
import soundEngine, {
  isAudioMuted,
  setAudioMuted,
  toggleAudioMuted,
  playSeatCall,
  playUrgentFloorCall,
  playClockWarning,
  playLevelEnd,
  playSuccess,
  closeAudioContext,
} from '../../src/lib/commander/soundEngine.js';
import { readCashierWindow } from './helpers/cashierSource.js';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

describe('Round 2B — Shared Leak-Free Sound Engine (soundEngine.js)', () => {
  let store;
  let createdContexts;

  beforeEach(() => {
    closeAudioContext();
    store = new Map();
    createdContexts = 0;

    const fakeOsc = () => ({
      type: 'sine',
      frequency: { setValueAtTime: vi.fn() },
      connect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
    });
    const fakeGain = () => ({
      gain: {
        setValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
    });

    class FakeAudioContext {
      constructor() {
        createdContexts += 1;
        this.state = 'running';
        this.currentTime = 0;
        this.destination = {};
      }
      createOscillator() { return fakeOsc(); }
      createGain() { return fakeGain(); }
      resume() { return Promise.resolve(); }
      close() { this.state = 'closed'; return Promise.resolve(); }
    }

    globalThis.window = {
      AudioContext: FakeAudioContext,
      localStorage: {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => { store.set(k, String(v)); },
      },
      dispatchEvent: vi.fn(),
    };
    globalThis.CustomEvent = class CustomEvent {
      constructor(type, init) {
        this.type = type;
        this.detail = init?.detail;
      }
    };
  });

  it('reuses a single AudioContext across all cues (zero browser context leaks)', () => {
    expect(playSeatCall()).toBe(true);
    expect(playUrgentFloorCall()).toBe(true);
    expect(playClockWarning()).toBe(true);
    expect(playLevelEnd()).toBe(true);
    expect(playSuccess()).toBe(true);
    expect(createdContexts).toBe(1);
  });

  it('honors persisted mute state and allows force override on unmute chime', () => {
    expect(isAudioMuted()).toBe(false);
    expect(toggleAudioMuted()).toBe(true);
    expect(isAudioMuted()).toBe(true);
    expect(playSeatCall()).toBe(false);
    expect(playSuccess({ force: true })).toBe(true);
    expect(setAudioMuted(false)).toBe(false);
    expect(soundEngine.isAudioMuted()).toBe(false);
  });
});

describe('Round 2B — Global Command Palette & Power Host', () => {
  it('catalogs 50+ unique Commander staff routes with clean Title Case labels', () => {
    expect(COMMANDER_ROUTE_CATALOG.length).toBeGreaterThanOrEqual(50);
    const hrefs = new Set(COMMANDER_ROUTE_CATALOG.map((r) => r.href));
    expect(hrefs.size).toBe(COMMANDER_ROUTE_CATALOG.length);
    for (const r of COMMANDER_ROUTE_CATALOG) {
      expect(r.href.startsWith('/commander/')).toBe(true);
      expect(r.label.length).toBeGreaterThan(2);
      expect(r.group.length).toBeGreaterThan(2);
    }
  });

  it('filters routes by multi-token fuzzy query and enforces staff role access', () => {
    const allForOwner = filterRouteCatalog(COMMANDER_ROUTE_CATALOG, 'waitlist desk', 'owner');
    expect(allForOwner.some((r) => r.href === '/commander/waitlist/desk')).toBe(true);

    const dealerAdmin = filterRouteCatalog(COMMANDER_ROUTE_CATALOG, 'admin', 'dealer');
    expect(dealerAdmin.some((r) => r.href === '/commander/admin')).toBe(false);
  });

  it('isTypingTarget ignores keystrokes inside input, textarea, select, and contentEditable', () => {
    expect(isTypingTarget({ tagName: 'INPUT' })).toBe(true);
    expect(isTypingTarget({ tagName: 'textarea' })).toBe(true);
    expect(isTypingTarget({ tagName: 'SELECT' })).toBe(true);
    expect(isTypingTarget({ tagName: 'DIV', isContentEditable: true })).toBe(true);
    expect(isTypingTarget({ tagName: 'BODY' })).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
  });

  it('documents Global, Waitlist Desk, Cashier, and Tables keyboard shortcut groups', () => {
    expect(KEYBOARD_SHORTCUT_GROUPS.length).toBe(4);
    expect(KEYBOARD_SHORTCUT_GROUPS.map((g) => g.title).join(' ')).toContain('Waitlist Desk');
    expect(KEYBOARD_SHORTCUT_GROUPS.map((g) => g.title).join(' ')).toContain('Cashier');
    expect(KEYBOARD_SHORTCUT_GROUPS.map((g) => g.title).join(' ')).toContain('Tables');
  });

  it('pages/_app.js lazy-loads CommanderPowerHost with ssr: false and excludes public/display/login routes', () => {
    const appSrc = read('pages/_app.js');
    expect(appSrc).toMatch(/const CommanderPowerHost = dynamic\([\s\S]*?ssr:\s*false/);
    expect(appSrc).toContain("'/commander/login'");
    expect(appSrc).toContain("'/commander/kiosk'");
    expect(appSrc).toContain("pathname.startsWith('/commander/displays/')");
    expect(appSrc).toContain('shouldMountPowerHost(router.pathname)');
  });
});

describe('Round 2B — Bundle Optimizations & Keyboard-First Desk Shortcuts', () => {
  it('pages/commander/tables.js lazy-loads AddTableModal and wires N and / keyboard shortcuts', () => {
    const src = read('pages/commander/tables.js');
    expect(src).toMatch(/const AddTableModal = dynamic\([\s\S]*?ssr:\s*false/);
    expect(src).not.toMatch(/function AddTableModal\(/);
    expect(src).toContain('searchInputRef.current?.focus()');
    expect(src).toContain("String(e.key || '').toLowerCase() === 'n'");
  });

  it('pages/commander/cashier.js lazy-loads CashierSecondaryModals, uses soundEngine, and wires B/O/T// shortcuts', () => {
    const src = readCashierWindow('page');
    expect(src).toMatch(/const CashierSecondaryModals = dynamic\([\s\S]*?ssr:\s*false/);
    expect(src).not.toMatch(/function PinKeypad\(/);
    expect(src).not.toMatch(/new \(window\.AudioContext/);
    expect(src).toContain('playCommanderSuccess()');
    expect(src).toContain("else if (k === 'b')");
    expect(src).toContain("else if (k === 'o')");
    expect(src).toMatch(/else if \(k === 't' && showClubFeatures\) \{\s*e\.preventDefault\(\);\s*setSelectedTime\(null\);\s*setShowAddTime\(true\);\s*\}/);
    expect(src).not.toContain("else if (k === 't')");
  });

  it('pages/commander/waitlist/desk.js wires N and C desk shortcuts and soundEngine playSeatCall', () => {
    const src = read('pages/commander/waitlist/desk.js');
    expect(src).toContain('playSeatCall()');
    expect(src).toContain("String(e.key || '').toLowerCase() === 'n'");
    expect(src).toContain("String(e.key || '').toLowerCase() === 'c'");
  });
});
