/**
 * Industry Tournament Template Library Law Test (2026-12-13)
 *
 * Verifies the 50-template WSOP / WPT / MSPT / RunGood / Club Standard library:
 *  - Every tour, format, and poker game variant is represented
 *  - Every template passes validateBlindStructure with zero errors or warnings
 *  - Multi-day / multi-flight structures include explicit Bag & Tag day breaks
 *  - Dinner-break structures include explicit Dinner Break rows
 *  - Tournament Settings page exposes search, format/game filters,
 *    editable customization, and multi-flight launch presets
 *  - isBountyFormat recognizes bounty, pko, and mystery_bounty
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildPrintableStructureSheetHtml } from '../../src/lib/commander/printStructureSheet';

import {
  TOURNAMENT_TEMPLATES,
  TEMPLATE_TOURS,
  TEMPLATE_CATEGORIES,
  GAME_VARIANTS,
  TOURNAMENT_TYPES,
  filterTournamentTemplates,
  analyzeBlindStructure,
} from '../../vendor/commander-shared/src/components/commander/tournaments/tournamentTemplates.js';
import { validateBlindStructure } from '../../vendor/commander-shared/src/lib/commander/structureValidation.js';
import { library, matchingTemplates, cardFormat, cardTitle, cardArt } from '../../src/components/commander/tournaments/templateCatalog';
import { resizeLevels } from '../../src/components/commander/tournaments/PlayingLevels';
import { isBountyFormat } from '../../src/lib/commander/tournamentFormat.js';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

describe('Club Commander Industry Tournament Template Library (50 Structures)', () => {
  it('covers WSOP, WSOP Circuit, WPT, WPT Prime, MSPT, RunGood, and Club Standard tours', () => {
    expect(TOURNAMENT_TEMPLATES.length).toBeGreaterThanOrEqual(50);
    expect(filterTournamentTemplates(TOURNAMENT_TEMPLATES, { tour: 'wsop' }).length).toBeGreaterThanOrEqual(10);
    expect(filterTournamentTemplates(TOURNAMENT_TEMPLATES, { tour: 'wpt' }).length).toBeGreaterThanOrEqual(5);
    expect(filterTournamentTemplates(TOURNAMENT_TEMPLATES, { tour: 'mspt' }).length).toBeGreaterThanOrEqual(4);
    expect(filterTournamentTemplates(TOURNAMENT_TEMPLATES, { tour: 'rungood' }).length).toBeGreaterThanOrEqual(4);
    expect(filterTournamentTemplates(TOURNAMENT_TEMPLATES, { tour: 'club' }).length).toBeGreaterThanOrEqual(12);
    expect(TEMPLATE_TOURS.map((t) => t.id)).toEqual(['all', 'wsop', 'wpt', 'mspt', 'rungood', 'club']);
  });

  it('covers every major poker game variant and tournament format including multi-flight events', () => {
    const presentVariants = new Set(TOURNAMENT_TEMPLATES.map((t) => t.game_variant));
    for (const v of ['nlh', 'plo', 'plo8', 'big_o', 'mixed_nlh_plo', 'horse', 'lhe', 'short_deck', 'bomb_pot_plo']) {
      expect(presentVariants.has(v), `Missing game variant ${v}`).toBe(true);
    }

    const presentTypes = new Set(TOURNAMENT_TEMPLATES.map((t) => t.tournament_type));
    for (const ty of ['freezeout', 'reentry', 'rebuy', 'deepstack', 'bounty', 'pko', 'mystery_bounty', 'satellite', 'survivor', 'plo', 'mixed', 'high_roller', 'shootout', 'turbo', 'hyper', 'freeroll']) {
      expect(presentTypes.has(ty), `Missing tournament type ${ty}`).toBe(true);
    }

    const multiFlight = TOURNAMENT_TEMPLATES.filter((t) => t.is_multi_day && Array.isArray(t.flights) && t.flights.length >= 2);
    expect(multiFlight.length).toBeGreaterThanOrEqual(10);

    const withDinner = TOURNAMENT_TEMPLATES.filter((t) => Boolean(t.dinner_break));
    expect(withDinner.length).toBeGreaterThanOrEqual(20);
  });

  it('passes validateBlindStructure cleanly with zero errors/warnings and valid break tags on all 50 templates', () => {
    const validTours = new Set(TEMPLATE_TOURS.map((t) => t.id));
    const validCategories = new Set(TEMPLATE_CATEGORIES.map((c) => c.id));
    const validVariants = new Set(GAME_VARIANTS.map((g) => g.value));
    const validTypes = new Set(TOURNAMENT_TYPES.map((t) => t.value));

    for (const tpl of TOURNAMENT_TEMPLATES) {
      expect(validTours.has(tpl.tour), `${tpl.id} invalid tour`).toBe(true);
      expect(validCategories.has(tpl.category), `${tpl.id} invalid category`).toBe(true);
      expect(validVariants.has(tpl.game_variant), `${tpl.id} invalid game_variant`).toBe(true);
      expect(validTypes.has(tpl.tournament_type), `${tpl.id} invalid tournament_type`).toBe(true);

      const validation = validateBlindStructure(tpl.blind_structure);
      expect(validation.errors, `${tpl.id} validation errors/warnings`).toEqual([]);

      const stats = analyzeBlindStructure(tpl.blind_structure, tpl.starting_chips, tpl.late_registration_levels);
      expect(stats.isBba, `${tpl.id} must be BBA`).toBe(true);
      expect(stats.playLevels, `${tpl.id} >= 20 levels`).toBeGreaterThanOrEqual(20);
      expect(stats.colorUpCount, `${tpl.id} >= 2 color-ups`).toBeGreaterThanOrEqual(2);
      if (tpl.dinner_break) {
        expect(stats.dinnerBreakCount, `${tpl.id} missing dinner break row`).toBeGreaterThanOrEqual(1);
      }
      if (tpl.is_multi_day) {
        expect(stats.dayBreakCount, `${tpl.id} missing Bag & Tag day break row`).toBeGreaterThanOrEqual(1);
      }
    }
  });

  it('wires search, format/game filters, editable customization, and mystery_bounty support in Commander', () => {
    expect(isBountyFormat('bounty')).toBe(true);
    expect(isBountyFormat('pko')).toBe(true);
    expect(isBountyFormat('mystery_bounty')).toBe(true);
    expect(isBountyFormat('freezeout')).toBe(false);

    const settingsPage = read('pages/commander/tournament-settings.js');
    const gallery = read('src/components/commander/tournaments/TemplateGallery.jsx');
    expect(settingsPage).toContain('<TemplateGallery templates={library}');
    expect(settingsPage + gallery).not.toMatch(/TEMPLATE_TOURS|Industry Template Library|All Tours|tour_label/);
    expect(gallery).toContain('TEMPLATE_CATEGORIES');
    expect(gallery).toContain('GAME_VARIANTS');
    expect(gallery).toContain('matchingTemplates');
    expect(settingsPage.match(/<PlayingLevels /g)).toHaveLength(2);
    expect(settingsPage).toContain('Quick Flight:');

    const apiCreate = read('pages/api/tournaments/templates.js');
    const apiDetail = read('pages/api/tournaments/templates/[id].js');
    expect(apiCreate).toContain('bag_and_tag_level');
    expect(apiCreate).toContain('game_variant');
    expect(apiDetail).toContain('bag_and_tag_level');
    expect(apiDetail).toContain('game_variant');
  });

  it('gives every starter a unique name and artwork, with no prices, tour branding or caps', () => {
    expect(library.map(t => t.id).sort()).toEqual(TOURNAMENT_TEMPLATES.map(t => t.id).sort());
    expect(new Set(library.map(t => t.name)).size).toBe(library.length);
    expect(new Set(library.map(cardArt)).size).toBe(library.length);
    for (const item of library) {
      const source = TOURNAMENT_TEMPLATES.find(t => t.id === item.id);
      expect(item.blind_structure).toEqual(source.blind_structure);
      expect(item.buyin_amount).toBe(source.buyin_amount);
      expect(item.payout_preset).toBe(source.payout_preset);
      expect(buildPrintableStructureSheetHtml(item)).not.toMatch(/wsop|wpt|mspt|rungood|club standard|all tours/i);
      expect(item.name).not.toEqual(source.name);
      expect([item.name, cardFormat(item), item.structure_notes, item.description].join(' ')).not.toMatch(/wsop|wpt|mspt|rungood|club standard|all tours/i);
      expect(cardTitle(item) + ' ' + cardFormat(item)).not.toMatch(/[$£€]|\d+ levels|(?:^|[ -])[a-z]/);
      const bytes = readFileSync(join(ROOT, 'public/images/commander/template-gallery', cardArt(item) + '.webp'));
      expect(bytes.toString('ascii', 8, 12)).toBe('WEBP');
    }
    expect(cardTitle({name: '$125 evening re-entry 24 Levels'})).toBe('Evening Re-Entry');
    expect(cardTitle({name: 'noon $80 + $15 turbo'})).toBe('Noon Turbo');
    expect(cardTitle({name: 'evening re-entry (Buy-In 80 + 15)'})).toBe('Evening Re-Entry');
    expect(cardTitle({name: '80 evening', buyin_amount: 80})).toBe('NL Hold’em');
    expect(cardFormat(library[1])).toBe('Re-Entry');
    expect(matchingTemplates(library, 'summit', 'nlh', 'all')).toEqual([library[0]]);
    expect(matchingTemplates(library, 'WSOP', 'all', 'all')).toEqual([]);
    expect(matchingTemplates(library, '', 'all', 'multiday')).toEqual(library.filter(t => t.is_multi_day));
    expect(matchingTemplates(library, 'bounty', 'plo', 'bounty').map(t => t.name)).toEqual(['Riptide PLO Bounty Turbo']);
  });

  it('extends every starter to 36 playing levels and trims only the tail without mutating its seed', () => {
    for (const t of library) {
      const seed = structuredClone(t.blind_structure);
      const longer = resizeLevels(t.blind_structure, 36, t.game_variant);
      if (['horse', 'lhe'].includes(t.game_variant)) expect(longer.at(-1).big_bet).toBe(longer.at(-1).big_blind * 2);
      if (t.game_variant === 'horse') expect(longer.at(-1).bring_in).toBeGreaterThan(0);
      expect(longer.slice(0, seed.length)).toEqual(seed);
      const checked = validateBlindStructure(longer);
      expect(checked.valid, t.id).toBe(true);
      expect(checked.summary.playing_levels).toBe(36);
      expect(checked.summary.breaks).toBe(seed.filter(row => row.is_break).length);
      const trimmed = resizeLevels(longer, 12);
      expect(trimmed.at(-1).level).toBe(12);
      expect(trimmed).toEqual(seed.slice(0, trimmed.length));
      expect(seed).toEqual(t.blind_structure);
    }
    for (const n of [0, -1, NaN, Infinity, 2.5, 1e12]) {
      expect(() => resizeLevels(library[0].blind_structure, n)).toThrow();
    }
  });
});
