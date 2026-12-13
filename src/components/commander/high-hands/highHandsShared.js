/**
 * Shared constants, pure poker hand evaluator, and formatting helpers for High Hands.
 */
import { minimumReportingAmount } from '../../../lib/commander/w2gRules';
import { reasonFor } from '../../../lib/commander/promotionRoles';

export const HAND_RANKS = [
  'Royal Flush', 'Straight Flush', 'Four of a Kind', 'Full House',
  'Flush', 'Straight', 'Three of a Kind', 'Two Pair', 'One Pair',
];

export const RANK_SCORES = {
  'Royal Flush': 10, 'Straight Flush': 9, 'Four of a Kind': 8, 'Four Of A Kind': 8,
  'Full House': 7, 'Flush': 6, 'Straight': 5,
  'Three of a Kind': 4, 'Three Of A Kind': 4, 'Two Pair': 3, 'One Pair': 2, 'High Card': 1,
};

export function toDbHandRank(rankName) {
  if (rankName === 'Four Of A Kind') return 'Four of a Kind';
  if (rankName === 'Three Of A Kind') return 'Three of a Kind';
  return rankName || '';
}

export function displayHandRank(rankName) {
  if (rankName === 'Four of a Kind') return 'Four Of A Kind';
  if (rankName === 'Three of a Kind') return 'Three Of A Kind';
  return rankName || '';
}

export const CARD_RANKS = [
  { code: 'A', val: 14, name: 'Ace', plural: 'Aces' },
  { code: 'K', val: 13, name: 'King', plural: 'Kings' },
  { code: 'Q', val: 12, name: 'Queen', plural: 'Queens' },
  { code: 'J', val: 11, name: 'Jack', plural: 'Jacks' },
  { code: 'T', val: 10, name: 'Ten', plural: 'Tens' },
  { code: '9', val: 9, name: 'Nine', plural: 'Nines' },
  { code: '8', val: 8, name: 'Eight', plural: 'Eights' },
  { code: '7', val: 7, name: 'Seven', plural: 'Sevens' },
  { code: '6', val: 6, name: 'Six', plural: 'Sixes' },
  { code: '5', val: 5, name: 'Five', plural: 'Fives' },
  { code: '4', val: 4, name: 'Four', plural: 'Fours' },
  { code: '3', val: 3, name: 'Three', plural: 'Threes' },
  { code: '2', val: 2, name: 'Two', plural: 'Twos' },
];

export const VAL_TO_PLURAL = Object.fromEntries(CARD_RANKS.map(r => [r.val, r.plural]));
export const VAL_TO_NAME = Object.fromEntries(CARD_RANKS.map(r => [r.val, r.name]));
export const CODE_TO_VAL = Object.fromEntries(CARD_RANKS.map(r => [r.code, r.val]));

export function extractError(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error;
  if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) return json.error.message;
  if (typeof json.message === 'string' && json.message.trim()) return json.message;
  return fallback;
}

export function parseCard(code) {
  if (!code || typeof code !== 'string') return null;
  const trimmed = code.trim();
  if (trimmed.length < 2) return null;
  const suit = trimmed.slice(-1).toLowerCase();
  const rankStr = trimmed.slice(0, -1).toUpperCase().replace('10', 'T');
  const val = CODE_TO_VAL[rankStr];
  if (!val || !['s', 'h', 'd', 'c'].includes(suit)) return null;
  return { code: `${rankStr}${suit}`, rank: rankStr, val, suit };
}

export function evaluateFiveCards(cards) {
  const vals = cards.map(c => c.val).sort((a, b) => b - a);
  const suits = cards.map(c => c.suit);
  const isFlush = suits.every(s => s === suits[0]);

  const counts = {};
  vals.forEach(v => { counts[v] = (counts[v] || 0) + 1; });
  const groups = Object.entries(counts)
    .map(([v, cnt]) => ({ val: Number(v), cnt }))
    .sort((a, b) => (b.cnt - a.cnt) || (b.val - a.val));

  const uniqueVals = [...new Set(vals)].sort((a, b) => b - a);
  let straightHigh = 0;
  if (uniqueVals.length === 5) {
    if (uniqueVals[0] - uniqueVals[4] === 4) {
      straightHigh = uniqueVals[0];
    } else if (uniqueVals[0] === 14 && uniqueVals[1] === 5 && uniqueVals[4] === 2) {
      straightHigh = 5;
    }
  }
  const isStraight = straightHigh > 0;

  let category = 1;
  let tiebreakers = vals;
  let rankName = 'High Card';
  let detail = `${VAL_TO_NAME[vals[0]]} High`;

  if (isFlush && isStraight && straightHigh === 14) {
    category = 10;
    tiebreakers = [14];
    rankName = 'Royal Flush';
    detail = 'Royal Flush';
  } else if (isFlush && isStraight) {
    category = 9;
    tiebreakers = [straightHigh];
    rankName = 'Straight Flush';
    detail = `Straight Flush, ${VAL_TO_NAME[straightHigh]} High`;
  } else if (groups[0].cnt === 4) {
    category = 8;
    tiebreakers = [groups[0].val, groups[1].val];
    rankName = 'Four of a Kind';
    detail = `Quad ${VAL_TO_PLURAL[groups[0].val]}, ${VAL_TO_NAME[groups[1].val]} Kicker`;
  } else if (groups[0].cnt === 3 && groups[1].cnt === 2) {
    category = 7;
    tiebreakers = [groups[0].val, groups[1].val];
    rankName = 'Full House';
    detail = `${VAL_TO_PLURAL[groups[0].val]} Full Of ${VAL_TO_PLURAL[groups[1].val]}`;
  } else if (isFlush) {
    category = 6;
    tiebreakers = vals;
    rankName = 'Flush';
    detail = `${VAL_TO_NAME[vals[0]]}-High Flush`;
  } else if (isStraight) {
    category = 5;
    tiebreakers = [straightHigh];
    rankName = 'Straight';
    detail = `${VAL_TO_NAME[straightHigh]}-High Straight`;
  } else if (groups[0].cnt === 3) {
    category = 4;
    tiebreakers = [groups[0].val, groups[1].val, groups[2].val];
    rankName = 'Three of a Kind';
    detail = `Trip ${VAL_TO_PLURAL[groups[0].val]}`;
  } else if (groups[0].cnt === 2 && groups[1].cnt === 2) {
    category = 3;
    tiebreakers = [groups[0].val, groups[1].val, groups[2].val];
    rankName = 'Two Pair';
    detail = `${VAL_TO_PLURAL[groups[0].val]} And ${VAL_TO_PLURAL[groups[1].val]}`;
  } else if (groups[0].cnt === 2) {
    category = 2;
    tiebreakers = [groups[0].val, groups[1].val, groups[2].val, groups[3].val];
    rankName = 'One Pair';
    detail = `Pair Of ${VAL_TO_PLURAL[groups[0].val]}`;
  }

  let tie = 0;
  for (let i = 0; i < 5; i++) {
    tie = tie * 15 + (tiebreakers[i] || 0);
  }
  const exactScore = category * 1000000 + tie;

  return {
    categoryScore: category,
    exactScore,
    rankName,
    description: detail,
    bestFive: cards.map(c => c.code),
  };
}

export function getCombinations(arr, k) {
  const result = [];
  function backtrack(start, combo) {
    if (combo.length === k) {
      result.push([...combo]);
      return;
    }
    for (let i = start; i < arr.length; i++) {
      combo.push(arr[i]);
      backtrack(i + 1, combo);
      combo.pop();
    }
  }
  backtrack(0, []);
  return result;
}

export function evaluatePokerHand(holeCardCodes = [], boardCardCodes = [], requireBothHoleCards = true) {
  const hole = (holeCardCodes || []).map(parseCard).filter(Boolean);
  const board = (boardCardCodes || []).map(parseCard).filter(Boolean);
  const all = [...hole, ...board];
  if (all.length < 5) return null;

  let candidates = [];
  if (requireBothHoleCards && hole.length >= 2 && board.length >= 3) {
    const holePairs = getCombinations(hole, 2);
    const boardTriples = getCombinations(board, 3);
    for (const hp of holePairs) {
      for (const bt of boardTriples) {
        candidates.push([...hp, ...bt]);
      }
    }
  } else {
    candidates = getCombinations(all, 5);
  }

  let best = null;
  for (const combo of candidates) {
    const evaluated = evaluateFiveCards(combo);
    if (!best || evaluated.exactScore > best.exactScore) {
      best = evaluated;
    }
  }
  return best;
}

export function getSuitColor(suit, fourColor) {
  if (suit === 'h') return '#EF4444';
  if (suit === 'd') return fourColor ? '#1054AE' : '#EF4444';
  if (suit === 'c') return fourColor ? '#1054AE' : '#F2F7FF';
  return '#F2F7FF';
}

export function normalizeCardsList(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.filter(Boolean).map(String);
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        return Array.isArray(parsed) ? parsed.filter(Boolean).map(String) : [];
      } catch { /* fall through */ }
    }
    return trimmed.split(/[\s,]+/).filter(Boolean);
  }
  return [];
}

export function formatRankBadge(handRank) {
  const n = Number(handRank);
  if (!Number.isFinite(n) || n <= 0) return '';
  const cat = n > 10 ? Math.floor(n / 1000000) : n;
  const entry = Object.entries(RANK_SCORES).find(([, score]) => score === cat);
  return entry ? displayHandRank(entry[0]) : '';
}

export function w2gThresholdFor(when) {
  return minimumReportingAmount(when || new Date()).amount;
}

export const PAYOUT_ROLE_REASON = reasonFor('highhand.pay');
