import { expect, it, vi } from 'vitest';
import { getTournamentInvestment } from '../../src/lib/commander/tournamentInvestment.server';
import { buildTournamentPaidReceipt, buildTournamentPayoutDueReceipt } from '../../src/lib/commander/tournamentPayoutReceipts';
import { buildRestrictedW2gWorksheet, normalizeTaxpayerTin, printRestrictedWorksheet } from '../../src/lib/commander/restrictedW2gWorksheet';

const tournament = { id: 'parent', venue_id: 12, settings: {} };
const flight = (id, venue_id = 12) => ({ id, venue_id, parent_tournament_id: 'parent' });
const entries = [
  { id: 'advanced', tournament_id: 'parent', player_id: 'player', status: 'winner', total_invested: 400,
    metadata: { merged_from_flights: ['first'] } },
  { id: 'initial', tournament_id: 'first', player_id: 'player', status: 'bagged', total_invested: 200 },
  { id: 'reentry', tournament_id: 'second', player_id: 'player', status: 'eliminated', total_invested: 325.25 },
  { id: 'refunded', tournament_id: 'second', player_id: 'player', status: 'refunded', total_invested: 400 },
  { id: 'other', tournament_id: 'other', player_id: 'player', status: 'active', total_invested: 1000 },
  { id: 'stranger', tournament_id: 'second', player_id: 'stranger', status: 'active', total_invested: 62 },
  { id: 'foreign', tournament_id: 'foreign', player_id: 'player', status: 'active', total_invested: 1000 },
];

function db(source = entries) {
  const tables = {
    commander_tournaments: [tournament, flight('first'), flight('second'), flight('foreign', 99)],
    commander_tournament_entries: source,
  };
  return {
    from(table) {
      let rows = tables[table];
      const builder = {
        select() { return builder; },
        eq(column, val) { rows = rows.filter(row => row[column] === val); return builder; },
        in(column, values) { rows = rows.filter(row => values.includes(row[column])); return builder; },
        order() { return builder; },
        limit(max) { rows = rows.slice(0, max); return builder; },
        then(resolve) { resolve({ data: rows, error: null }); },
      };
      return builder;
    },
  };
}

it('uses recorded eligible entry totals across only same-venue flights without counting an advancement or a refund', async () => {
  expect(await getTournamentInvestment(db(), tournament, entries[0])).toBe(525.25);
});

it('does not substitute current scheduled prices for incomplete or anonymous participation history', async () => {
  const blank = entries.map(row => row.id === 'reentry' ? { ...row, total_invested: null } : row);
  expect(await getTournamentInvestment(db(blank), tournament, entries[0])).toBeNull();
  expect(await getTournamentInvestment(db(), tournament, { ...entries[0], player_id: null })).toBeNull();
});

it('prints operational totals separately on paid and due payout slips', () => {
  expect(buildTournamentPaidReceipt({ payment: { total_invested: 525.25 } }).lines)
    .toContainEqual({ label: 'Total Invested In Event', value: '$525.25' });
  expect(buildTournamentPayoutDueReceipt({
    position: 2, amount: 800, recordedAt: '2026-12-13', totalInvested: null,
  }).lines).toContainEqual({ label: 'Total Invested In Event', value: 'Complete Record Unavailable' });
});

it('keeps the restricted identifier and DOB exclusively in the payer worksheet and escapes local fields', () => {
  const form = { club_name: 'Sample Club', club_logo_url: '/example-logo.png', winner_name: '<script>bad()</script>',
    tin_status: 'on_file', gross_proceeds: 7000, wager: 325.25, total_invested: 525.25, box1_reportable_winnings: 6674.75 };
  const html = buildRestrictedW2gWorksheet(form, {
    tin: '999887766', dateOfBirth: '1975-09-18', origin: 'https://example.com',
    winnerAddress: '123 Sample Lane', firstIdentification: 'State ID SAMPLE-123',
    secondIdentification: 'Passport SAMPLE-456',
  });
  const [, club, player] = html.split('<article>');
  expect(club).toContain('999-88-7766');
  expect(club).toContain('1975-09-18');
  expect(player).toContain('XXX-XX-7766');
  expect(player).not.toContain('999-88-7766');
  expect(player).not.toContain('1975-09-18');
  expect(club).toContain('State ID SAMPLE-123');
  expect(club).toContain('Passport SAMPLE-456');
  expect(player).not.toContain('SAMPLE-123');
  expect(player).not.toContain('SAMPLE-456');
  expect(club).toContain('123 Sample Lane');
  expect(player).toContain('123 Sample Lane');
  expect(html).not.toContain('<script>bad()');
  expect(html).toContain('https://example.com/example-logo.png');
  expect(html).toContain('$6,674.75');
  expect(html).toContain('$525.25');
  expect(html).toContain('$325.25');
  expect(normalizeTaxpayerTin('<invalid>')).toBe('');
  expect(buildRestrictedW2gWorksheet({ ...form, tin_status: 'refused' }, { tin: '999887766' })).not.toContain('7766');
});

it('keeps the restricted window open through image loading and closes it only after printing', async () => {
  const popup = {
    document: { open: vi.fn(), write: vi.fn(), close: vi.fn(), images: [{ decode: vi.fn(async () => {}) }] },
    focus: vi.fn(), print: vi.fn(), close: vi.fn(),
  };
  await printRestrictedWorksheet(popup, '<article>Fixture</article>');
  expect(popup.print).toHaveBeenCalledOnce();
  expect(popup.close).not.toHaveBeenCalled();
  popup.onafterprint();
  expect(popup.close).toHaveBeenCalledOnce();
});
