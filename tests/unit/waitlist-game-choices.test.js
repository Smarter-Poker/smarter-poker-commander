import { describe, expect, it } from 'vitest';
import { choiceKey, deskGameAvailability, gameLabelFromParts, parseGameLabel, gameChoiceTitles, waitlistGameKey } from '../../src/lib/commander/waitlistGameChoices';

describe('desk game choices', () => {
  it('keeps separate variant identifiers and normalizes equivalent stakes', () => {
    expect(choiceKey('BIG_O 1/3')).toBe(choiceKey('BIG O 1/3'));
    expect(choiceKey('BIG O::$1 / $3')).toBe(choiceKey('big o 1/3'));
    expect(choiceKey('BIG O::$1 / $3')).not.toBe(choiceKey('BIGO 1/3'));
    expect(parseGameLabel(gameLabelFromParts('MIX 8', 'Spread Limit'))).toEqual({ gameType: 'MIX 8', stakes: 'Spread Limit' });
    expect(choiceKey('PLO5 1/2')).not.toBe(choiceKey('PLO8 1/2'));
  });

  it('uses venue names, keeps existing stakes once, and distinguishes identical preset titles', () => {
    const catalog = [
      { short_code: 'PLO5X', name: 'Five Card Omaha', stakes: '1/3' },
      { short_code: 'PLO5Y', name: 'Five Card Omaha', stakes: '$1/$3' },
      { short_code: 'NLH01', name: "Hold’em $2/$5", stakes: '2/5' },
    ];
    const choices = gameChoiceTitles(['PLO5X 1/3', 'PLO5Y 1/3', 'NLH01 2/5', 'BIG_O::4/8'], catalog);
    expect([...choices.values()]).toEqual(['Five Card Omaha 1/3 (PLO5X)', 'Five Card Omaha 1/3 (PLO5Y)', 'Hold’em $2/$5', 'BIG O 4/8']);
  });

  it('keeps a named straddle without repeating its base blinds or hiding different stakes', () => {
    const options = [
      { short_code: 'PLOA', name: 'PLO 1/2/5', stakes: '1/2' },
      { short_code: 'PLOB', name: 'PLO $2 / $5 / $10', stakes: '$2/$5' },
      { short_code: 'PLOC', name: 'PLO 1/20/40', stakes: '1/2' },
    ];
    const labels = options.map(game => gameLabelFromParts(game.short_code, game.stakes));
    const titles = gameChoiceTitles(labels, options);
    expect([...titles.values()]).toEqual(['PLO 1/2/5', 'PLO $2 / $5 / $10', 'PLO 1/20/40 1/2']);
    expect([...titles.keys()]).toEqual(['PLOA 1/2', 'PLOB $2/$5', 'PLOC 1/2']);
  });

  it('uses the published game and stakes plus room-wide restrictions', () => {
    const games = new Map([[waitlistGameKey('PLO5', '$2/$5'), 'running'], [waitlistGameKey('BIG O', '2/5'), 'interest']]);
    const join = { mode: 'join', reason: 'open', games };
    expect(deskGameAvailability(join, 'plo5', '2/5')).toBe('Running · Join Online');
    expect(deskGameAvailability(join, 'BIG O', '$2 / $5')).toBe('Interest List · Join Online');
    expect(deskGameAvailability(join, 'PLO', '2/5')).toBe('Join At Desk');
    for (const [reason, title] of [['closed', 'Room Closed'], ['full', 'Online List Full'], ['unavailable', 'View Only Online']]) {
      expect(deskGameAvailability({ games, mode: 'view', reason }, 'PLO5', '2/5')).toBe(title);
    }
    expect(deskGameAvailability({ mode: 'desk' }, 'PLO5', '2/5')).toBe('Join At Desk');
  });
});
