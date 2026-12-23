/** One player, one name, and one employee, one name (2026-12-22): see entryPlayerName. */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { entryPlayerName } from '../../src/lib/commander/tournamentTicket';

const read = (rel) => readFileSync(join(process.cwd(), rel), 'utf8');

describe('the name a tournament player goes by', () => {
  it('is the registered name, not the profile name', () => {
    const entry = { player_name: 'Lucas Rivera', profiles: { display_name: 'Kayla Griffin' } };
    expect(entryPlayerName(entry)).toBe('Lucas Rivera');
    expect(entryPlayerName({ ...entry, metadata: { ticket_name: 'Luke Rivera' } })).toBe('Luke Rivera');
    expect(entryPlayerName({ profiles: { display_name: 'Kayla Griffin' } })).toBe('Kayla Griffin');
    expect(entryPlayerName({}, undefined, 'Unknown')).toBe('Unknown');
    expect(entryPlayerName(null)).toBe('Player');
  });

  it('no tournament route, desk screen or payout prefers the profile name', () => {
    const files = [
      ...readdirSync('pages/api/tournaments/[id]', { recursive: true }).filter((f) => String(f).endsWith('.js')).map((f) => `pages/api/tournaments/[id]/${f}`),
      ...readdirSync('pages/commander/td/[tournamentId]').filter((f) => f.endsWith('.js')).map((f) => `pages/commander/td/[tournamentId]/${f}`),
      'src/lib/commander/cashierTournamentPayouts.js', 'src/lib/commander/clockExtras.js', 'src/lib/commander/tournamentPayoutReceipt.server.js',
    ];
    for (const file of files) {
      expect(read(file), file).not.toMatch(/display_name\s*(?:\|\||\?\?)\s*\w+\.player_name/);
    }
  });

  it('a staff badge prints the name its scan answers with, not the profile name', () => {
    expect(read('pages/commander/staff.js')).not.toMatch(/profiles\?\.display_name \|\| \w+\.display_name/);
  });
});
