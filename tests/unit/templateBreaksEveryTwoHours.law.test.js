import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { TOURNAMENT_TEMPLATES } from '../../src/components/commander/tournaments/tournamentTemplates';
import { JAQK_TDA_BLIND_STRUCTURE } from '../../src/lib/commander/clubJaqkDemo24x7';

const longestPlay = (rows) => {
  let run = 0;
  return rows.reduce((max, row) => {
    run = row.is_break ? 0 : run + Number(row.duration ?? row.duration_minutes);
    return Math.max(max, run);
  }, 0);
};

// The starter structures are private to their screens, so read the literals.
const literal = (file, name, close) => {
  const source = fs.readFileSync(file, 'utf8');
  const start = source.indexOf(`const ${name} = `) + `const ${name} = `.length;
  return new Function(`return ${source.slice(start, source.indexOf(`\n${close};`, start) + 2)}`)();
};

describe('every tournament template breaks at least every two hours', () => {
  it.each(TOURNAMENT_TEMPLATES.map((t) => [t.id, t.blind_structure]))('%s', (_id, rows) => {
    expect(longestPlay(rows)).toBeLessThanOrEqual(120);
  });

  it('starter structures', () => {
    const settings = literal('pages/commander/tournaments/[id]/settings.js', 'STRUCTURE_TEMPLATES', '}');
    for (const template of Object.values(settings)) expect(longestPlay(template.levels)).toBeLessThanOrEqual(120);
    expect(longestPlay(literal('pages/commander/tournament-settings.js', 'DEFAULT_CUSTOM_BLINDS', ']'))).toBeLessThanOrEqual(120);
    expect(longestPlay(literal('src/components/commander/tournaments/MultiFlightSeriesModal.jsx', 'DEFAULT_BLIND_LADDER', ']'))).toBeLessThanOrEqual(120);
  });

  it('the sample events break after level 8, and always have a next break until they roll over', () => {
    expect(longestPlay(JAQK_TDA_BLIND_STRUCTURE)).toBe(120);
    expect(JAQK_TDA_BLIND_STRUCTURE.findIndex((row) => row.is_break)).toBe(8);
    expect(JAQK_TDA_BLIND_STRUCTURE.every((row) => row.duration === 15)).toBe(true);
    // An event rolls over once row 15 ends.
    expect(JAQK_TDA_BLIND_STRUCTURE.findLastIndex((row) => row.is_break)).toBeGreaterThan(14);
  });
});
