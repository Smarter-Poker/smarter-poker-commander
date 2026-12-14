/**
 * WAVE 3 REGRESSION GUARDS (2026-12-12)
 *
 * 1. API write-time color normalization (`normalizeSdColor` / `normalizeSdDeep`)
 *    replaces every unauthorized baby-blue/cyan hex at any JSON nesting depth
 *    while preserving approved blues (#1054AE, #2563EB) and neutrals.
 * 2. Semantic CSS tokens, tabular-nums, Bright-Room High-Contrast mode,
 *    floor keyboard search shortcut (`/`), offline banner print suppression,
 *    and idempotent Supabase baby-blue normalization migration are wired.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { normalizeSdColor, normalizeSdDeep } from '../../src/lib/commander/sdPaletteRuntime';

const ROOT = join(__dirname, '..', '..');

describe('server/client palette write normalization', () => {
  it('normalizes every unauthorized baby-blue/cyan hex to approved #1054AE', () => {
    const banned = [
      '#22D3EE', '#3A8FC0', '#86DAFF', '#5AA9FF', '#1981EC',
      '#38BDF8', '#60A5FA', '#7DD3FC', '#00D4FF', '#06B6D4',
      '#0EA5E9', '#0EA5C6', '#67E8F9', '#69E7FC', '#B5E8FF', '#9CCBFF',
    ];
    for (const hex of banned) {
      expect(normalizeSdColor(hex), hex).toBe('#1054AE');
    }
  });

  it('preserves approved royal blue, surfaces, and neutrals unchanged', () => {
    for (const hex of ['#1054AE', '#2563EB', '#0A1829', '#040D18', '#F2F7FF', '#FFFFFF']) {
      expect(normalizeSdColor(hex), hex).toBe(hex);
    }
  });

  it('recursively sanitizes nested desk_customization and clock theme objects', () => {
    const cleaned = normalizeSdDeep({
      headerColor: '#3A8FC0',
      accentColor: '#86DAFF',
      cardBgColor: '#040D18',
      tickerMessage: 'Welcome to Club JAQK',
      gameTypes: [
        { name: 'NLH 1/2', color: '#22D3EE' },
        { name: 'PLO 2/5', color: '#1054AE' },
      ],
      theme: { accent: '#69E7FC', background: '#07377E', text: '#FFFFFF' },
    });

    expect(cleaned.headerColor).toBe('#1054AE');
    expect(cleaned.accentColor).toBe('#1054AE');
    expect(cleaned.cardBgColor).toBe('#040D18');
    expect(cleaned.tickerMessage).toBe('Welcome to Club JAQK');
    expect(cleaned.gameTypes[0].color).toBe('#1054AE');
    expect(cleaned.gameTypes[1].color).toBe('#1054AE');
    expect(cleaned.theme.accent).toBe('#1054AE');
    expect(cleaned.theme.background).toBe('#07377E');
    expect(cleaned.theme.text).toBe('#FFFFFF');
  });
});

describe('semantic tokens, high-contrast floor mode, floor shortcuts, and print safety', () => {
  it('defines semantic --sd-* tokens, expanded tabular-nums, and high-contrast floor mode in commander-smarterdesign.css', () => {
    const css = readFileSync(join(ROOT, 'styles/commander-smarterdesign.css'), 'utf8');
    for (const token of ['--sd-surface-inset', '--sd-accent', '--sd-accent-hover', '--sd-ink-muted', '--sd-border', '--sd-border-strong']) {
      expect(css, token).toContain(token);
    }
    expect(css).toContain('html[data-sd-contrast="high"]');
    expect(css).toMatch(/\.cmd-tv-panel[\s\S]{0,60}font-variant-numeric:\s*tabular-nums/);
  });

  it('wires / search shortcut, high-contrast floor toggle, and print-hidden offline banner in CommanderPowerHost', () => {
    const host = readFileSync(join(ROOT, 'src/components/commander/shared/CommanderPowerHost.jsx'), 'utf8');
    const printCss = readFileSync(join(ROOT, 'styles/commander-print.css'), 'utf8');
    expect(host).toContain("e.key === '/'");
    expect(host).toContain('cmd_high_contrast');
    expect(host).toContain('<OfflineDeskBanner');
    expect(readFileSync(join(ROOT, 'src/components/commander/shared/OfflineDeskBanner.jsx'), 'utf8')).toContain('data-offline-banner=""');
    expect(printCss).toContain('[data-offline-banner]');
    expect(printCss).toContain('.cmd-satin-scrim');
  });

  it('includes the idempotent Supabase baby-blue normalization migration', () => {
    const sql = readFileSync(
      join(ROOT, 'supabase/migrations/20261212213000_commander_normalize_baby_blue_colors.sql'),
      'utf8'
    );
    expect(sql).toContain('UPDATE public.commander_game_types');
    expect(sql).toContain('UPDATE public.commander_membership_plans');
    expect(sql).toContain('UPDATE public.commander_clock_presets');
    expect(sql).toContain('UPDATE public.commander_venue_settings');
  });
});
