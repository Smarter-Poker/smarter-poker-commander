/**
 * The same game under another spelling (2026-12-22, Club JAQK).
 * T4 ran "PLO2510 2/5" while its waiting players sat on a hand-typed
 * "PL 2/5/10" column. likelySameGame names the match before Add Game makes a
 * second column; mergeSuggestions names the pairs already on the board.
 */
import { describe, it, expect } from 'vitest';
import { likelySameGame, mergeSuggestions, stakesParts, catalogTitle } from '../../src/lib/commander/waitlistGameMatch';

const catalog = [
  { short_code: 'NLH12', name: "NL Hold'em 1/2", stakes: '1/2', is_active: true },
  { short_code: 'NLH25', name: "NL Hold'em 2/5", stakes: '2/5', is_active: true },
  { short_code: 'PLO125', name: 'PLO 1/2/5', stakes: '1/2', is_active: true },
  { short_code: 'PLO2510', name: 'PLO 2/5/10', stakes: '2/5', is_active: true },
];
const board = [
  { label: 'NLH12 1/2', title: "NL Hold'em 1/2", tables: [1], waiting: 0 },
  { label: 'NLH25 2/5', title: "NL Hold'em 2/5", tables: [2], waiting: 0 },
  { label: 'PLO125 1/2', title: 'PLO 1/2/5', tables: [3], waiting: 0 },
  { label: 'PLO2510 2/5', title: 'PLO 2/5/10', tables: [4], waiting: 0 },
];

describe('likelySameGame', () => {
  it.each([
    // typed type, typed stakes, board, catalog, expected label (null: no warning)
    ['PL', '2/5/10', board, catalog, 'PLO2510 2/5'],
    ['pl', '$2/$5/$10', board, catalog, 'PLO2510 2/5'],
    ['PLO', '1/2/5', board, catalog, 'PLO125 1/2'],
    ['PLO', '2/5', board, catalog, 'PLO2510 2/5'],
    ['Omaha', '2/5/10', board, catalog, 'PLO2510 2/5'],
    ['NL', '1/2', board, catalog, 'NLH12 1/2'],
    ['NLH', '2/5', board, catalog, 'NLH25 2/5'],
    ['Holdem', '1/2', board, catalog, 'NLH12 1/2'],
    // The incident pair with no game list at all: the code and the blinds are enough.
    ['PL', '2/5/10', board, [], 'PLO2510 2/5'],
    ['PLO', '1/2/5', board, undefined, 'PLO125 1/2'],
    // Different blinds or a different family is a different game.
    ['NLH', '5/10', board, catalog, null],
    ['PLO', '5/10', board, catalog, null],
    ['PLO', '1/2/10', board, catalog, null],
    ['PLO', '1/2/10', board, [], null],
    ['NLH', '1/2/3', board, catalog, null],
    ['PLO5', '2/5', board, catalog, null],
    ['PLO5', '2/5/10', board, catalog, null],
    ['BIG O', '2/5', board, catalog, null],
    ['MIXED', '1/2', board, catalog, null],
    // Incomplete entries say nothing.
    ['PLO', '', board, catalog, null],
    ['', '2/5', board, catalog, null],
    // The very same key is not another spelling (a second table of a running game is added this way).
    ['PLO2510', '2/5', board, catalog, null],
    ['plo2510', '$2/$5', board, catalog, null],
    ['NLH12', '1/2', board, catalog, null],
  ])('%s %s -> %s', (type, stakes, columns, games, expected) => {
    const match = likelySameGame(type, stakes, columns, games);
    expect(match ? match.label : null).toBe(expected);
  });

  it('never confuses NLH 1/2 with NLH 2/5, or PLO 1/2 with NLH 1/2', () => {
    const typed = [{ label: 'NLH 2/5', tables: [2], waiting: 0 }, { label: 'NLH 1/2', tables: [1], waiting: 0 }];
    expect(likelySameGame('NLH', '1/2', [typed[0]], [])).toBeNull();
    expect(likelySameGame('NLH', '2/5', [typed[1]], [])).toBeNull();
    expect(likelySameGame('PLO', '1/2', [typed[1]], [])).toBeNull();
    expect(likelySameGame('NLH', '1/2', [{ label: 'PLO 1/2', tables: [3], waiting: 0 }], [])).toBeNull();
  });

  it('reads PL 2/5/10 against PLO2510 2/5 and PLO 1/2/5 against PLO125 1/2 as the same blinds', () => {
    expect(likelySameGame('PL', '2/5/10', board, catalog)).toMatchObject({
      where: 'board', label: 'PLO2510 2/5', title: 'PLO 2/5/10', gameType: 'PLO2510', stakes: '2/5', tables: [4], sameStakes: true,
      message: 'This Looks Like PLO 2/5/10, Already On The Board At T4',
    });
    expect(likelySameGame('PLO', '1/2/5', board, catalog)).toMatchObject({ label: 'PLO125 1/2', tables: [3], sameStakes: true });
    // Opening blinds only: alike, but not the same written blinds.
    expect(likelySameGame('PLO', '2/5', board, catalog)).toMatchObject({ label: 'PLO2510 2/5', sameStakes: false });
  });

  it('names every table of a game that runs on more than one', () => {
    const columns = [{ label: 'PLO2510 2/5', title: 'PLO 2/5/10', tables: [4, 6, 7], waiting: 3 }];
    expect(likelySameGame('PL', '2/5/10', columns, catalog).message).toBe('This Looks Like PLO 2/5/10, Already On The Board At T4 And T6 And T7');
  });

  it('prefers a running column to an interest list, and the board to the game list', () => {
    const columns = [{ label: 'PLO 2/5/10', tables: [], waiting: 2 }, ...board];
    expect(likelySameGame('PL', '2/5/10', columns, catalog)).toMatchObject({ where: 'board', label: 'PLO2510 2/5' });
    const interestOnly = [{ label: 'PLO 2/5/10', tables: [], waiting: 2 }];
    expect(likelySameGame('PL', '2/5/10', interestOnly, catalog)).toMatchObject({
      where: 'board', label: 'PLO 2/5/10', tables: [], message: 'This Looks Like PLO 2/5/10, Already On The Board As An Interest List',
    });
    expect(likelySameGame('PL', '2/5/10', [], catalog)).toMatchObject({
      where: 'catalog', gameType: 'PLO2510', stakes: '2/5', title: 'PLO 2/5/10', message: "This Looks Like PLO 2/5/10 In The Room's Game List",
    });
  });

  it('matches a typed room name to its catalog code', () => {
    expect(likelySameGame("NL Hold'em", '2/5', [], catalog)).toMatchObject({ where: 'catalog', gameType: 'NLH25', stakes: '2/5' });
    const named = [{ short_code: 'PLO_Y', name: 'Five Card Omaha', stakes: '5/10', is_active: true }];
    expect(likelySameGame('PLO5', '5/10', [], named)).toMatchObject({ where: 'catalog', gameType: 'PLO_Y', title: 'Five Card Omaha 5/10' });
    expect(likelySameGame('PLO', '5/10', [], named)).toBeNull();
  });

  it('lets a game picked from the room list be contradicted only by the board', () => {
    const twins = [...catalog, { short_code: 'PLOBIG', name: 'PLO 2/5/10', stakes: '2/5', is_active: true }];
    expect(likelySameGame('PLO2510', '2/5', [], twins)).toBeNull();
    const handTyped = [{ label: 'PL 2/5/10', tables: [], waiting: 3 }];
    expect(likelySameGame('PLO2510', '2/5', handTyped, catalog)).toMatchObject({ where: 'board', label: 'PL 2/5/10', sameStakes: true });
  });

  it('ignores inactive catalog games and malformed input', () => {
    const retired = [{ short_code: 'PLO2510', name: 'PLO 2/5/10', stakes: '2/5', is_active: false }];
    expect(likelySameGame('PL', '2/5/10', [], retired)).toBeNull();
    expect(likelySameGame('PL', '2/5/10', null, null)).toBeNull();
    expect(likelySameGame('PL', '2/5/10', [null, {}, { label: '' }], [null, {}])).toBeNull();
    expect(likelySameGame(undefined, undefined, board, catalog)).toBeNull();
  });

  it('writes its messages in Title Case with no dashes', () => {
    for (const [type, stakes, columns] of [['PL', '2/5/10', board], ['PL', '2/5/10', []], ['PLO', '2/5/10', [{ label: 'PL 2/5/10', tables: [], waiting: 1 }]]]) {
      const { message } = likelySameGame(type, stakes, columns, catalog);
      expect(message).not.toMatch(/[\u2012-\u2015]/);
      for (const word of message.split(/\s+/)) expect(word[0], message).toBe(word[0].toUpperCase());
    }
  });
});

describe('mergeSuggestions', () => {
  const incident = [
    ...board,
    { label: 'PLO 1/2/5', tables: [], waiting: 3 },
    { label: 'PL 2/5/10', tables: [], waiting: 3 },
  ];

  it('pairs each hand-typed interest list with the running game it is', () => {
    const found = mergeSuggestions(incident, catalog);
    expect(found.map(item => [item.from.label, item.into.label])).toEqual([['PLO 1/2/5', 'PLO125 1/2'], ['PL 2/5/10', 'PLO2510 2/5']]);
    expect(found[1].from).toBe(incident[5]);
    expect(found[1].into).toBe(incident[3]);
    expect(found[1].reason).toBe('PL 2/5/10 Looks Like PLO 2/5/10, Running At T4');
    expect(found[0].reason).toBe('PLO 1/2/5 Looks Like PLO 1/2/5, Running At T3');
  });

  it('finds the incident pair with no game list', () => {
    expect(mergeSuggestions(incident, []).map(item => [item.from.label, item.into.label]))
      .toEqual([['PLO 1/2/5', 'PLO125 1/2'], ['PL 2/5/10', 'PLO2510 2/5']]);
  });

  it('suggests nothing for different games, two running games or two interest lists', () => {
    expect(mergeSuggestions(board, catalog)).toEqual([]);
    expect(mergeSuggestions([...board, { label: 'NLH 5/10', tables: [], waiting: 2 }, { label: 'PLO5 2/5', tables: [], waiting: 1 }], catalog)).toEqual([]);
    expect(mergeSuggestions([{ label: 'PL 2/5/10', tables: [], waiting: 1 }, { label: 'PLO 2/5/10', tables: [], waiting: 1 }], catalog)).toEqual([]);
    expect(mergeSuggestions([{ label: 'PLO 2/5', tables: [4], waiting: 0 }, { label: 'PL 2/5', tables: [6], waiting: 0 }], [])).toEqual([]);
    expect(mergeSuggestions(null, null)).toEqual([]);
  });

  it('takes the running game with the same blinds over one that only opens alike', () => {
    const columns = [
      { label: 'PLO 2/5', tables: [8], waiting: 0 },
      { label: 'PLO 2/5/10', tables: [9], waiting: 0 },
      { label: 'PL 2/5/10', tables: [], waiting: 2 },
    ];
    expect(mergeSuggestions(columns, []).map(item => item.into.label)).toEqual(['PLO 2/5/10']);
  });
});

describe('stakesParts and catalogTitle', () => {
  it('normalises money signs, spaces and decimals', () => {
    expect(stakesParts('$2 / $5 / $10')).toEqual(['2', '5', '10']);
    expect(stakesParts('.50/1')).toEqual(['0.5', '1']);
    expect(stakesParts('1,000/2,000')).toEqual(['1000', '2000']);
    expect(stakesParts('Spread Limit')).toEqual(['spreadlimit']);
    expect(stakesParts('')).toEqual([]);
  });
  it('adds the stakes only when the room name lacks them', () => {
    expect(catalogTitle({ short_code: 'PLO2510', name: 'PLO 2/5/10', stakes: '2/5' })).toBe('PLO 2/5/10');
    expect(catalogTitle({ short_code: 'PLO_Y', name: 'Five Card Omaha', stakes: '5/10' })).toBe('Five Card Omaha 5/10');
    expect(catalogTitle({ short_code: 'MIX', stakes: '4/8' })).toBe('MIX 4/8');
  });
});
