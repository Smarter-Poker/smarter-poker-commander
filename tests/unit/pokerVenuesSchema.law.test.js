/**
 * POKER_VENUES SCHEMA CONTRACT LAW (2026-12-02)
 *
 * Incident 62d6926b-59c3-4dda-abe1-45414a53a7a5 (OpenClawOperationalAlert on
 * /api/internal/login-bridge-probe, Commander issue #194):
 *
 *   1. PR #192 added `hours_of_operation` to pages/api/settings.js's
 *      `.from('poker_venues').select(...)` and `ALLOWED_VENUE_PROFILE_FIELDS`,
 *      and `created_at` to pages/api/system-info.js's `.from('poker_venues').select(...)`.
 *      Neither column exists on production `poker_venues` (the real hours
 *      columns are `hours`, `hours_weekday`, `hours_weekend`; activation
 *      timestamps are `commander_activated_at`, `registration_completed_at`).
 *   2. PR #192 hid the settings failure by discarding `venueErr` on GET. When
 *      PR #193 fixed error checking (`if (settingsErr || venueErr)`), every
 *      `GET /api/commander/settings` immediately returned HTTP 500, breaking
 *      the settings page and both signed-in guarded-API checks in the login
 *      bridge probe.
 *
 * This law scans every `.from('poker_venues')` query and embedded
 * `poker_venues(...)` projection across pages/ and src/, and checks the
 * exported settings route column constants against the installed production
 * column set. If a future PR guesses a nonexistent column, CI refuses it
 * before merge.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import {
  VENUE_PROFILE_SELECT,
  ALLOWED_VENUE_PROFILE_FIELDS,
} from '../../pages/api/settings.js';

const ROOT = join(__dirname, '..', '..');

// Authoritative installed columns on public.poker_venues (verified against live
// production schema on 2026-12-02). When a migration adds a column to
// public.poker_venues and is installed, add it here in the same PR.
export const POKER_VENUES_COLUMNS = new Set([
  'about',
  'accepts_home_games',
  'active_games',
  'address',
  'auto_text_enabled',
  'canonical_venue_id',
  'captain_activated_at',
  'captain_enabled',
  'captain_tier',
  'city',
  'claimed_at',
  'claimed_by',
  'commander_activated_at',
  'commander_enabled',
  'commander_home_table_id',
  'commander_tier',
  'commission_type',
  'country',
  'cover_photo_url',
  'data_quality',
  'email',
  'follower_count',
  'games_offered',
  'has_tournaments',
  'home_group_id',
  'hours',
  'hours_weekday',
  'hours_weekend',
  'id',
  'is_active',
  'is_claimed',
  'is_featured',
  'is_suppressed',
  'last_scraped',
  'last_scraped_at',
  'last_verified_at',
  'lat',
  'latitude',
  'lng',
  'location_integrity_revision',
  'logo_url',
  'longitude',
  'name',
  'onboarding_step',
  'phone',
  'poker_atlas_url',
  'poker_tables',
  'pokeratlas_slug',
  'pokeratlas_url',
  'primary_contact_id',
  'profile_photo_url',
  'rating',
  'registration_completed_at',
  'retired_at',
  'retired_by',
  'retired_reason',
  'schedule_last_scraped_at',
  'schedule_scrape_url',
  'scrape_batch_id',
  'scrape_confidence',
  'scrape_html_hash',
  'scrape_source',
  'scrape_status',
  'scrape_timestamp',
  'scrape_url',
  'search_vector',
  'slug',
  'social_hub_page_id',
  'social_hub_page_url',
  'social_links',
  'source',
  'source_priority',
  'staff_pin_required',
  'stakes_cash',
  'stakes_spread',
  'state',
  'tagline',
  'timezone',
  'tournament_schedule',
  'tournament_settings',
  'trust_score',
  'venue_type',
  'waitlist_count',
  'waitlist_settings',
  'website',
  'zip',
]);

// Columns known to have been mistakenly guessed in historical incidents.
const KNOWN_PHANTOM_COLUMNS = ['hours_of_operation', 'created_at', 'is_24_hours'];

function walkSourceFiles(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === '.next') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkSourceFiles(full, out);
    } else if (/\.(js|jsx|ts|tsx|mjs)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function parseTopLevelSelectColumns(selectStr) {
  const normalized = selectStr.replace(/\s+/g, ' ').trim();
  if (!normalized || normalized === '*') return [];
  const parts = [];
  let depth = 0;
  let current = '';
  for (const ch of normalized) {
    if (ch === '(') depth += 1;
    else if (ch === ')') depth -= 1;
    if (ch === ',' && depth === 0) {
      parts.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) parts.push(current.trim());

  const cols = [];
  for (const part of parts) {
    if (!part || part === '*' || part.includes('(')) continue;
    // Strip alias syntax `alias:column` or PostgREST cast `column::text`
    const col = part.includes(':') ? part.split(':').pop().trim() : part.trim();
    const bare = col.replace(/::.*$/, '').trim();
    if (bare) cols.push(bare);
  }
  return cols;
}

describe('poker_venues schema contract law', () => {
  it('known phantom columns are excluded from the installed column allowlist', () => {
    for (const phantom of KNOWN_PHANTOM_COLUMNS) {
      expect(POKER_VENUES_COLUMNS.has(phantom), `${phantom} does not exist on poker_venues`).toBe(false);
    }
  });

  it('pages/api/settings.js exports only installed poker_venues columns', () => {
    const selectCols = parseTopLevelSelectColumns(VENUE_PROFILE_SELECT);
    expect(selectCols.length).toBeGreaterThan(0);
    for (const col of selectCols) {
      expect(POKER_VENUES_COLUMNS.has(col), `VENUE_PROFILE_SELECT contains unknown column "${col}"`).toBe(true);
    }
    for (const field of ALLOWED_VENUE_PROFILE_FIELDS) {
      expect(POKER_VENUES_COLUMNS.has(field), `ALLOWED_VENUE_PROFILE_FIELDS contains unknown column "${field}"`).toBe(true);
    }
  });

  it('every .from("poker_venues").select(...) and embedded poker_venues(...) across pages/ and src/ uses only installed columns', () => {
    const files = [
      ...walkSourceFiles(join(ROOT, 'pages')),
      ...walkSourceFiles(join(ROOT, 'src')),
    ];
    const violations = [];

    for (const file of files) {
      const src = readFileSync(file, 'utf8');
      const rel = relative(ROOT, file);

      // Direct .from('poker_venues') ... .select('...')
      const directRe = /\.from\(\s*['"]poker_venues['"]\s*\)[\s\S]{0,240}?\.select\(\s*['"`]([^'"`]+)['"`]/g;
      let m;
      while ((m = directRe.exec(src))) {
        for (const col of parseTopLevelSelectColumns(m[1])) {
          if (!POKER_VENUES_COLUMNS.has(col)) {
            violations.push(`${rel}: direct select references unknown poker_venues column "${col}" in "${m[1].trim()}"`);
          }
        }
      }

      // Embedded relation projection: poker_venues (...) or poker_venues:venue_id (...)
      const embedRe = /\bpoker_venues(?::[a-zA-Z0-9_]+)?\s*\(([^)]+)\)/g;
      while ((m = embedRe.exec(src))) {
        for (const col of parseTopLevelSelectColumns(m[1])) {
          if (!POKER_VENUES_COLUMNS.has(col)) {
            violations.push(`${rel}: embedded select references unknown poker_venues column "${col}" in "${m[0].trim()}"`);
          }
        }
      }
    }

    expect(violations, `Unknown poker_venues columns found:\n${violations.join('\n')}`).toEqual([]);
  });
});
