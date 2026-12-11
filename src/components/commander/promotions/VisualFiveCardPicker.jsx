/**
 * Visual 5-Card High-Hand Picker & Pure Poker Hand Evaluator
 * Renders a 52-card visual deck (ranks A..2 x 4 SVG suits — zero unicode emoji glyphs),
 * enforces unique card selection (up to 5 cards), and previews the exact poker hand rank live.
 */
import { useState, useMemo } from 'react';
import { X, RotateCcw, ShieldCheck } from 'lucide-react';
import { legibleText } from '../../../lib/commander/sdBlue';

export const PICKER_RANKS = [
  { code: 'A', val: 14, display: 'A', name: 'Ace', plural: 'Aces' },
  { code: 'K', val: 13, display: 'K', name: 'King', plural: 'Kings' },
  { code: 'Q', val: 12, display: 'Q', name: 'Queen', plural: 'Queens' },
  { code: 'J', val: 11, display: 'J', name: 'Jack', plural: 'Jacks' },
  { code: 'T', val: 10, display: '10', name: 'Ten', plural: 'Tens' },
  { code: '9', val: 9, display: '9', name: 'Nine', plural: 'Nines' },
  { code: '8', val: 8, display: '8', name: 'Eight', plural: 'Eights' },
  { code: '7', val: 7, display: '7', name: 'Seven', plural: 'Sevens' },
  { code: '6', val: 6, display: '6', name: 'Six', plural: 'Sixes' },
  { code: '5', val: 5, display: '5', name: 'Five', plural: 'Fives' },
  { code: '4', val: 4, display: '4', name: 'Four', plural: 'Fours' },
  { code: '3', val: 3, display: '3', name: 'Three', plural: 'Threes' },
  { code: '2', val: 2, display: '2', name: 'Two', plural: 'Twos' },
];

export const PICKER_SUITS = [
  { code: 'S', label: 'Spades' },
  { code: 'H', label: 'Hearts' },
  { code: 'D', label: 'Diamonds' },
  { code: 'C', label: 'Clubs' },
];

const RANK_BY_CODE = Object.fromEntries(PICKER_RANKS.map((r) => [r.code, r]));
const RANK_BY_VAL = Object.fromEntries(PICKER_RANKS.map((r) => [r.val, r]));
const VALID_SUITS = new Set(['S', 'H', 'D', 'C']);

/**
 * Parse a card code such as 'AS', '10h', 'kd', 'TC' into a normalized descriptor.
 */
export function normalizeCardCode(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const cleaned = raw.trim().toUpperCase();
  if (cleaned.length < 2) return null;
  const suit = cleaned.slice(-1);
  if (!VALID_SUITS.has(suit)) return null;
  const rankStr = cleaned.slice(0, -1).replace(/^10$/, 'T');
  const rankMeta = RANK_BY_CODE[rankStr];
  if (!rankMeta) return null;
  return {
    code: `${rankMeta.code}${suit}`,
    rank: rankMeta.code,
    display: rankMeta.display,
    val: rankMeta.val,
    name: rankMeta.name,
    plural: rankMeta.plural,
    suit,
  };
}

/**
 * Pure helper: evaluate an exact 5-card poker hand and return full details
 * including rankName, description, categoryScore, and exactScore.
 * Returns null if fewer or more than 5 valid unique cards are supplied.
 */
export function evaluateFiveCardHandDetails(cards) {
  if (!Array.isArray(cards) || cards.length !== 5) return null;

  const parsed = [];
  const seen = new Set();
  for (const raw of cards) {
    const card = normalizeCardCode(raw);
    if (!card || seen.has(card.code)) return null;
    seen.add(card.code);
    parsed.push(card);
  }

  const vals = parsed.map((c) => c.val).sort((a, b) => b - a);
  const isFlush = parsed.every((c) => c.suit === parsed[0].suit);

  const freq = {};
  for (const v of vals) {
    freq[v] = (freq[v] || 0) + 1;
  }
  const groups = Object.entries(freq)
    .map(([v, count]) => ({ val: Number(v), count }))
    .sort((a, b) => (b.count - a.count) || (b.val - a.val));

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
  let description = `${RANK_BY_VAL[vals[0]].name} High`;

  if (isFlush && isStraight && straightHigh === 14) {
    category = 10;
    tiebreakers = [14];
    rankName = 'Royal Flush';
    description = 'Royal Flush';
  } else if (isFlush && isStraight) {
    category = 9;
    tiebreakers = [straightHigh];
    rankName = 'Straight Flush';
    description = `Straight Flush, ${RANK_BY_VAL[straightHigh].name} High`;
  } else if (groups[0].count === 4) {
    category = 8;
    tiebreakers = [groups[0].val, groups[1].val];
    rankName = 'Four Of A Kind';
    description = `Quad ${RANK_BY_VAL[groups[0].val].plural}, ${RANK_BY_VAL[groups[1].val].name} Kicker`;
  } else if (groups[0].count === 3 && groups[1].count === 2) {
    category = 7;
    tiebreakers = [groups[0].val, groups[1].val];
    rankName = 'Full House';
    description = `${RANK_BY_VAL[groups[0].val].plural} Full Of ${RANK_BY_VAL[groups[1].val].plural}`;
  } else if (isFlush) {
    category = 6;
    tiebreakers = vals;
    rankName = 'Flush';
    description = `${RANK_BY_VAL[vals[0]].name}-High Flush`;
  } else if (isStraight) {
    category = 5;
    tiebreakers = [straightHigh];
    rankName = 'Straight';
    description = `${RANK_BY_VAL[straightHigh].name}-High Straight`;
  } else if (groups[0].count === 3) {
    category = 4;
    tiebreakers = [groups[0].val, groups[1].val, groups[2].val];
    rankName = 'Three Of A Kind';
    description = `Trip ${RANK_BY_VAL[groups[0].val].plural}`;
  } else if (groups[0].count === 2 && groups[1].count === 2) {
    category = 3;
    tiebreakers = [groups[0].val, groups[1].val, groups[2].val];
    rankName = 'Two Pair';
    description = `${RANK_BY_VAL[groups[0].val].plural} And ${RANK_BY_VAL[groups[1].val].plural}`;
  } else if (groups[0].count === 2) {
    category = 2;
    tiebreakers = [groups[0].val, groups[1].val, groups[2].val, groups[3].val];
    rankName = 'One Pair';
    description = `Pair Of ${RANK_BY_VAL[groups[0].val].plural}`;
  }

  let tieScore = 0;
  for (let i = 0; i < 5; i++) {
    tieScore = tieScore * 15 + (tiebreakers[i] || 0);
  }
  const exactScore = category * 1000000 + tieScore;

  return {
    rankName,
    description,
    categoryScore: category,
    exactScore,
    cards: parsed.map((c) => c.code),
  };
}

/**
 * Pure helper: evaluate 5 playing cards (e.g. ['AS','AH','AD','KS','KH'])
 * and return the exact poker hand rank name in strict Title Case:
 * 'Royal Flush' | 'Straight Flush' | 'Four Of A Kind' | 'Full House' |
 * 'Flush' | 'Straight' | 'Three Of A Kind' | 'Two Pair' | 'One Pair' | 'High Card'
 * Returns null if input does not contain 5 valid unique cards.
 */
export function evaluateFiveCardHand(cards) {
  const details = evaluateFiveCardHandDetails(cards);
  return details ? details.rankName : null;
}

function getSuitColor(suitCode, fourColor) {
  if (suitCode === 'H') return '#EF4444';
  if (suitCode === 'D') return fourColor ? '#3B71E5' : '#EF4444';
  if (suitCode === 'C') return fourColor ? '#F2F7FF' : '#F2F7FF';
  return '#F2F7FF';
}

/**
 * Clean vector SVG suit shapes (zero unicode emoji suit glyphs).
 */
export function SuitSvg({ suit, className = 'w-3.5 h-3.5', style }) {
  const s = String(suit || 'S').toUpperCase();
  if (s === 'H') {
    return (
      <svg viewBox="0 0 24 24" fill="currentColor" className={className} style={style} aria-hidden="true">
        <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z" />
      </svg>
    );
  }
  if (s === 'D') {
    return (
      <svg viewBox="0 0 24 24" fill="currentColor" className={className} style={style} aria-hidden="true">
        <path d="M12 2L20 12L12 22L4 12Z" />
      </svg>
    );
  }
  if (s === 'C') {
    return (
      <svg viewBox="0 0 24 24" fill="currentColor" className={className} style={style} aria-hidden="true">
        <circle cx="12" cy="7.2" r="4.1" />
        <circle cx="7.4" cy="13.2" r="4.1" />
        <circle cx="16.6" cy="13.2" r="4.1" />
        <path d="M10.4 15.2h3.2L15 21H9l1.4-5.8z" />
      </svg>
    );
  }
  // Spades default
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} style={style} aria-hidden="true">
      <path d="M12 2C9 6.5 3.5 10.2 3.5 14.3c0 2.7 2.1 4.7 4.7 4.7 1.5 0 2.8-.7 3.8-1.9 1 1.2 2.3 1.9 3.8 1.9 2.6 0 4.7-2 4.7-4.7C20.5 10.2 15 6.5 12 2zm-1.6 15.5h3.2L15 22H9l1.4-4.5z" />
    </svg>
  );
}

export default function VisualFiveCardPicker({
  value,
  onChange,
  fourColor = true,
  onToggleFourColor,
  disabled = false,
}) {
  const [internalCards, setInternalCards] = useState([]);
  const [localFourColor, setLocalFourColor] = useState(fourColor);

  const isControlled = Array.isArray(value);
  const selectedCards = isControlled ? value : internalCards;
  const activeFourColor = typeof onToggleFourColor === 'function' ? fourColor : localFourColor;

  const normalizedSelected = useMemo(() => {
    const out = [];
    const seen = new Set();
    for (const raw of selectedCards) {
      const parsed = normalizeCardCode(raw);
      if (parsed && !seen.has(parsed.code) && out.length < 5) {
        seen.add(parsed.code);
        out.push(parsed);
      }
    }
    return out;
  }, [selectedCards]);

  const selectedSet = useMemo(
    () => new Set(normalizedSelected.map((c) => c.code)),
    [normalizedSelected]
  );

  const evaluation = useMemo(
    () => evaluateFiveCardHandDetails(normalizedSelected.map((c) => c.code)),
    [normalizedSelected]
  );

  const emitChange = (nextCodes) => {
    if (!isControlled) {
      setInternalCards(nextCodes);
    }
    if (typeof onChange === 'function') {
      onChange(nextCodes, evaluateFiveCardHandDetails(nextCodes));
    }
  };

  const handleSelectCard = (cardCode) => {
    if (disabled) return;
    if (selectedSet.has(cardCode)) return;
    if (normalizedSelected.length >= 5) return;
    const next = [...normalizedSelected.map((c) => c.code), cardCode];
    emitChange(next);
  };

  const handleRemoveCard = (cardCode) => {
    if (disabled) return;
    const next = normalizedSelected.map((c) => c.code).filter((c) => c !== cardCode);
    emitChange(next);
  };

  const handleClearAll = () => {
    if (disabled) return;
    emitChange([]);
  };

  const handleFourColorToggle = (checked) => {
    if (typeof onToggleFourColor === 'function') {
      onToggleFourColor(checked);
    } else {
      setLocalFourColor(checked);
    }
  };

  return (
    <div className="bg-[#040D18] border border-[#2A4560] rounded-xl p-3.5 space-y-3">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
            Visual 5-Card Hand Verification
          </p>
          <p className="text-xs text-[#9FB3C8]">
            Select 5 Unique Playing Cards ({normalizedSelected.length}/5)
          </p>
        </div>
        <div className="flex items-center gap-3 text-xs text-[#BDD0E2]">
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={activeFourColor}
              onChange={(e) => handleFourColorToggle(e.target.checked)}
              className="w-4 h-4 rounded"
            />
            4-Color Deck
          </label>
          {normalizedSelected.length > 0 && (
            <button
              type="button"
              onClick={handleClearAll}
              disabled={disabled}
              className="inline-flex items-center gap-1 text-xs text-[#EF4444] font-semibold disabled:opacity-50"
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              Clear Cards
            </button>
          )}
        </div>
      </div>

      {/* 5-Slot Selected Cards Strip */}
      <div className="grid grid-cols-5 gap-2">
        {[0, 1, 2, 3, 4].map((slotIdx) => {
          const card = normalizedSelected[slotIdx];
          if (!card) {
            return (
              <div
                key={slotIdx}
                className="h-16 rounded-xl border border-dashed border-[#445E77] bg-[#0A1829] flex flex-col items-center justify-center text-xs text-[#93A9C0] font-semibold"
              >
                <span>Card {slotIdx + 1}</span>
              </div>
            );
          }
          const suitColor = getSuitColor(card.suit, activeFourColor);
          const suitMeta = PICKER_SUITS.find((s) => s.code === card.suit);
          return (
            <div
              key={card.code}
              className="relative h-16 rounded-xl border-2 border-[#2D53D3]/60 bg-[#0A1829] flex flex-col items-center justify-center gap-0.5"
              style={{ color: legibleText(suitColor) }}
            >
              <button
                type="button"
                onClick={() => handleRemoveCard(card.code)}
                disabled={disabled}
                aria-label={`Remove ${card.name} Of ${suitMeta?.label || ''}`}
                className="absolute top-1 right-1 w-4 h-4 rounded-full bg-[#132A42] text-[#BDD0E2] hover:text-white flex items-center justify-center"
              >
                <X className="w-2.5 h-2.5" aria-hidden="true" />
              </button>
              <span className="text-base font-black font-mono leading-none">{card.display}</span>
              <SuitSvg suit={card.suit} className="w-4 h-4" style={{ color: legibleText(suitColor) }} />
            </div>
          );
        })}
      </div>

      {/* Live Hand-Rank Preview */}
      {evaluation ? (
        <div
          role="status"
          className="px-3.5 py-2.5 rounded-xl bg-[#0C55C0]/15 border border-[#2D53D3]/45 flex flex-wrap items-center justify-between gap-2"
        >
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-5 h-5 text-[#F2F7FF] shrink-0" aria-hidden="true" />
            <div>
              <p className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
                Verified 5-Card Hand Rank
              </p>
              <p className="text-sm font-extrabold text-[#F2F7FF]">
                {evaluation.rankName} - {evaluation.description}
              </p>
            </div>
          </div>
          <span className="px-2.5 py-1 rounded-lg bg-[#040D18] border border-[#2D53D3]/40 text-xs font-mono font-bold text-[#F2F7FF]">
            {evaluation.rankName}
          </span>
        </div>
      ) : (
        <div className="px-3.5 py-2 rounded-xl bg-[#0A1829] border border-[#2A4560] text-xs text-[#BDD0E2] font-semibold">
          {normalizedSelected.length === 0
            ? 'Tap 5 Cards Below To Verify Exact Poker Hand Rank'
            : `Select ${5 - normalizedSelected.length} More Card${5 - normalizedSelected.length === 1 ? '' : 's'} To Complete 5-Card Hand`}
        </div>
      )}

      {/* Visual 52-Card Matrix (4 SVG Suits x 13 Ranks) */}
      <div className="space-y-1.5 overflow-x-auto">
        {PICKER_SUITS.map(({ code: suitCode, label: suitLabel }) => {
          const suitColor = getSuitColor(suitCode, activeFourColor);
          return (
            <div
              key={suitCode}
              className="min-w-[460px]"
              style={{ display: 'grid', gridTemplateColumns: 'repeat(13, minmax(0, 1fr))', gap: 4 }}
            >
              {PICKER_RANKS.map((rankObj) => {
                const cardCode = `${rankObj.code}${suitCode}`;
                const isPicked = selectedSet.has(cardCode);
                const isFull = normalizedSelected.length >= 5 && !isPicked;
                return (
                  <button
                    key={cardCode}
                    type="button"
                    disabled={disabled || isPicked || isFull}
                    onClick={() => handleSelectCard(cardCode)}
                    aria-label={`${rankObj.name} Of ${suitLabel}`}
                    aria-pressed={isPicked}
                    className={`h-10 rounded-md border text-xs font-bold font-mono flex flex-col items-center justify-center leading-none transition-colors ${
                      isPicked
                        ? 'bg-[#0C55C0]/30 border-[#2D53D3] opacity-35 cursor-not-allowed'
                        : isFull
                          ? 'bg-[#0A1829] border-[#2A4560] opacity-40 cursor-not-allowed'
                          : 'bg-[#132A42] border-[#445E77] hover:border-[#2D53D3] active:bg-[#1B3753]'
                    }`}
                    style={{ color: legibleText(suitColor) }}
                  >
                    <span>{rankObj.display}</span>
                    <SuitSvg suit={suitCode} className="w-3 h-3 mt-0.5" style={{ color: legibleText(suitColor) }} />
                  </button>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}
