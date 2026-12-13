/**
 * Visual card pill shared by High Hands Live Board, History Panel, and Record Modal.
 */
import { Spade, Heart, Diamond, Club, X } from 'lucide-react';
import { getSuitColor, parseCard } from './highHandsShared';

export const CARD_SUITS = [
  { code: 's', label: 'Spades', Icon: Spade },
  { code: 'h', label: 'Hearts', Icon: Heart },
  { code: 'd', label: 'Diamonds', Icon: Diamond },
  { code: 'c', label: 'Clubs', Icon: Club },
];

export default function CardPill({ code, fourColor = true, onRemove }) {
  const parsed = parseCard(code);
  if (!parsed) return null;
  const suitMeta = CARD_SUITS.find(s => s.code === parsed.suit);
  const SuitIcon = suitMeta?.Icon || Spade;
  const color = getSuitColor(parsed.suit, fourColor);
  const displayRank = parsed.rank === 'T' ? '10' : parsed.rank;

  return (
    <span
      className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-md bg-[#040D18] border border-[#445E77] text-xs font-bold font-mono"
      style={{ color }}
    >
      <span>{displayRank}</span>
      <SuitIcon className="w-3 h-3" style={{ color }} />
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          className="ml-0.5 text-[#9FB3C8] hover:text-white"
          aria-label={`Remove ${displayRank} ${suitMeta?.label || ''}`}
        >
          <X className="w-3 h-3" />
        </button>
      )}
    </span>
  );
}
