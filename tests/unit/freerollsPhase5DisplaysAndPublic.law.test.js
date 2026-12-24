/**
 * Club Commander Free Rolls Phase 5 - Room TV Realtime, Public Standings Theme/OG/JSON-LD,
 * Bilingual EN/ES, Waitlist 2x Badges, Dealer Cutoff Alerts & Floor Cmd+K Law Suite
 */
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, it, expect } from 'vitest';
import { migrate } from '../../scripts/smarterdesign-palette.mjs';
import {
  FREEROLL_I18N,
  normalizeFreerollLang,
  tFreeroll,
  computeCutoffCountdownAlert,
} from '../../src/lib/commander/freerollBilingual';
import { isWithinOffPeakWindow } from '../../src/lib/commander/freerollOperations';

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function extractPureFunction(relPath, startMarker, endMarker, fnName, bindings = {}) {
  const src = read(relPath);
  const start = src.indexOf(startMarker);
  const end = src.indexOf(endMarker, start);
  if (start === -1 || end === -1 || end <= start) {
    throw new Error(`Could not locate ${fnName} in ${relPath}`);
  }
  const slice = src.slice(start, end).replace(/^export\s+/, '');
  const transpiled = ts.transpileModule(`${slice}\nreturn ${fnName};`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const keys = Object.keys(bindings);
  const values = keys.map((k) => bindings[k]);
  return new Function(...keys, transpiled)(...values);
}

const resolveWaitlistFreerollBadge = extractPureFunction(
  'pages/commander/displays/waitlist.js',
  'function resolveWaitlistFreerollBadge',
  'function queuePages',
  'resolveWaitlistFreerollBadge',
  { isWithinOffPeakWindow }
);

const formatFreerollQuickLookupStatus = extractPureFunction(
  'src/components/commander/shared/CommanderPowerHost.jsx',
  'export function formatFreerollQuickLookupStatus',
  'function formatAgeShort',
  'formatFreerollQuickLookupStatus'
);

describe('Free Rolls Phase 5 - Bilingual EN/ES Dictionary & Cutoff Countdown Helper', () => {
  it('provides EN and ES translations for Room TV, Public Standings, Call-Up, Live Prize Pool, Cutoff, Kiosk & Rules headings', () => {
    const requiredKeys = [
      'Guaranteed Prize Pool',
      'Live Prize Pool',
      'Qualified',
      'Bubble Watch',
      'Alternate Call-Up',
      'Minutes Left To Claim Seat',
      'Qualifying Cutoff In',
      'Check-In Closes In',
      'Official Rules',
      'Standings',
      'Kiosk Progress',
      'Official House Rules',
    ];
    for (const key of requiredKeys) {
      expect(FREEROLL_I18N.en[key], `en.${key}`).toBeTruthy();
      expect(FREEROLL_I18N.es[key], `es.${key}`).toBeTruthy();
      expect(tFreeroll('en', key)).toBe(FREEROLL_I18N.en[key]);
      expect(tFreeroll('es', key)).toBe(FREEROLL_I18N.es[key]);
    }
    expect(normalizeFreerollLang('es-MX')).toBe('es');
    expect(normalizeFreerollLang('en-US')).toBe('en');
    expect(tFreeroll('es', 'Unknown Key', 'Custom Fallback')).toBe('Custom Fallback');
  });

  it('computes synchronized 30m, 5m qualification cutoff and 15m check-in alerts in EN and ES', () => {
    const baseMs = Date.parse('2026-12-20T18:00:00Z');

    const alert30m = computeCutoffCountdownAlert({
      freeroll: {
        status: 'qualifying',
        qualification_end: new Date(baseMs + 22 * 60 * 1000).toISOString(),
      },
      nowMs: baseMs,
      lang: 'en',
    });
    expect(alert30m).toMatchObject({
      level: 'cutoff_30m',
      minutesRemaining: 22,
    });
    expect(alert30m.headline).toContain('22 Min');

    const alert5m = computeCutoffCountdownAlert({
      freeroll: {
        status: 'qualifying',
        qualification_end: new Date(baseMs + 4 * 60 * 1000).toISOString(),
      },
      nowMs: baseMs,
      lang: 'es',
    });
    expect(alert5m).toMatchObject({
      level: 'cutoff_5m',
      minutesRemaining: 4,
    });
    expect(alert5m.headline).toContain('Cierre De Clasificacion En 4 Min');

    const alertCheckIn = computeCutoffCountdownAlert({
      freeroll: {
        status: 'qualifying',
        scheduled_date: new Date(baseMs + 12 * 60 * 1000).toISOString(),
      },
      nowMs: baseMs,
      lang: 'en',
    });
    expect(alertCheckIn).toMatchObject({
      level: 'checkin_15m',
      minutesRemaining: 12,
    });
    expect(alertCheckIn.headline).toContain('12 Min Until Freeroll Check-In Closes');

    // Outside windows or completed -> null
    expect(
      computeCutoffCountdownAlert({
        freeroll: {
          status: 'qualifying',
          qualification_end: new Date(baseMs + 45 * 60 * 1000).toISOString(),
          scheduled_date: new Date(baseMs + 60 * 60 * 1000).toISOString(),
        },
        nowMs: baseMs,
      })
    ).toBeNull();

    expect(
      computeCutoffCountdownAlert({
        freeroll: {
          status: 'completed',
          scheduled_date: new Date(baseMs + 5 * 60 * 1000).toISOString(),
        },
        nowMs: baseMs,
      })
    ).toBeNull();
  });
});

describe('Free Rolls Phase 5 - Waitlist 2x Badges & Floor Cmd+K Formatting', () => {
  it('resolves Earn Faster waitlist multiplier badges from off_peak_multiplier and stake_multipliers', () => {
    const offPeakFreerolls = [
      {
        status: 'qualifying',
        qualification_type: 'cash_hours',
        qualification_game_types: ['nlh', 'plo'],
        venue_time_zone: 'America/New_York',
        settings: { off_peak_multiplier: 2, off_peak_schedule: 'Mon-Thu 10:00-14:00' },
      },
    ];
    const inWindowIso = '2026-12-14T16:30:00Z'; // 11:30 AM in New York
    expect(resolveWaitlistFreerollBadge('NLH $1/$2', offPeakFreerolls, inWindowIso)).toBe('2x Freeroll Hours Active');
    expect(resolveWaitlistFreerollBadge('LHE $4/$8', offPeakFreerolls, inWindowIso)).toBe('');

    const stakeFreerolls = [
      {
        status: 'qualifying',
        qualification_type: 'tournament_points',
        settings: { stake_multipliers: { '$2/$5': 1.5 } },
      },
    ];
    expect(resolveWaitlistFreerollBadge('PLO $2/$5', stakeFreerolls)).toBe('1.5x Freeroll Points');
    expect(resolveWaitlistFreerollBadge('NLH $1/$2', stakeFreerolls)).toBe('');
  });

  it('formats Floor Cmd+K player freeroll lookup rows cleanly for qualifying and qualified players', () => {
    expect(
      formatFreerollQuickLookupStatus({
        is_qualified: false,
        hours_logged: 18.5,
        live_session_hours: 1.2,
        threshold: 20,
        remaining: 1.5,
      })
    ).toBe('18.5/20 hrs (+1.2h live) · 1.5h To Qualify');

    expect(
      formatFreerollQuickLookupStatus({
        is_qualified: true,
        seat_draw_table: 1,
        seat_draw_seat: 4,
      })
    ).toBe('Qualified · T1-S4');
  });
});

describe('Free Rolls Phase 5 - Source Wiring & #SMARTERDESIGN Laws', () => {
  it('wires Room TV Realtime, Alternate Call-Up, Live Prize Pool, Cutoff Alert & EN/ES Toggle', () => {
    const src = read('pages/commander/displays/freerolls.js');
    expect(src).toContain("table: 'commander_freerolls'");
    expect(src).toContain("table: 'commander_freeroll_qualifications'");
    expect(src).toContain('postgres_changes');
    expect(src).toContain('tv-alternate-callup-banner');
    expect(src).toContain('SEAT OPEN · ALTERNATE CALLED:');
    expect(src).toContain('tv-live-prize-ticker');
    expect(src).toContain('tv-cutoff-alert-banner');
    expect(src).toContain('cutoff_chime_enabled');
    expect(src).toContain('tv-lang-toggle');
    expect(src).toContain('default_language');
  });

  it('wires Public Standings ?theme=light, OG Card, SportsEvent JSON-LD, Sponsor Beacon, Recap & Realtime', () => {
    const src = read('pages/commander/freerolls/public/[id].js');
    expect(src).toContain('router.query.theme');
    expect(src).toContain('data-theme={resolvedTheme}');
    expect(src).toContain('/api/og/freeroll-card/');
    expect(src).toContain('summary_large_image');
    expect(src).toContain('application/ld+json');
    expect(src).toContain("'@type': 'SportsEvent'");
    expect(src).toContain('/sponsor-metric');
    expect(src).toContain("metric: 'impression'");
    expect(src).toContain("metric: 'click'");
    expect(src).toContain('public-live-prize-ticker');
    expect(src).toContain('public-alternate-callup-banner');
    expect(src).toContain('public-winner-recap-banner');
    expect(src).toContain('public-lang-toggle');
    expect(src).toContain('postgres_changes');
  });

  it('wires Waitlist 2x badges, Dealer Cutoff Alert strip, and Cmd+K Quick-Lookup', () => {
    const waitlistSrc = read('pages/commander/displays/waitlist.js');
    expect(waitlistSrc).toContain('waitlist-freeroll-multiplier-badge');
    expect(waitlistSrc).toContain('resolveWaitlistFreerollBadge');

    const dealerSrc = read('pages/commander/dealer/[tableNumber].js');
    expect(dealerSrc).toContain('computeCutoffCountdownAlert');
    expect(dealerSrc).toContain('dealer-freeroll-cutoff-banner');
    expect(dealerSrc).toContain('useMemo');

    const hostSrc = read('src/components/commander/shared/CommanderPowerHost.jsx');
    expect(hostSrc).toContain('/api/commander/freerolls/quick-lookup');
    expect(hostSrc).toContain('cmdk-freeroll-progress-item');
    expect(hostSrc).toContain('Freeroll Progress');
  });

  it('enforces #SMARTERDESIGN palette, zero baby blue, zero prohibited hues, zero native alerts & zero UTC date slicing', () => {
    const forbiddenHues = /\b(emerald|green|amber|yellow|purple|violet|teal|cyan)-(50|100|200|300|400|500|600|700|800|900|950)\b/;
    const strictFiles = [
      'src/lib/commander/freerollBilingual.js',
      'pages/commander/displays/freerolls.js',
      'pages/commander/freerolls/public/[id].js',
    ];
    for (const rel of strictFiles) {
      const src = read(rel);
      expect(src, `${rel} must pass smarterdesign-palette.mjs`).toBe(migrate(src));
      expect(src.toLowerCase(), `${rel} must not contain baby blue`).not.toContain('#0ea5e9');
      expect(src, `${rel} must not contain prohibited Tailwind hues`).not.toMatch(forbiddenHues);
      expect(src, `${rel} must not contain em-dashes`).not.toContain('—');
      expect(src, `${rel} must not call native alert/confirm`).not.toMatch(/\bwindow\.(alert|confirm)\s*\(/);
      expect(src, `${rel} must not slice UTC toISOString`).not.toContain('.toISOString().slice(');
    }
  });
});
