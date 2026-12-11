/**
 * HighHandDisplay Component - Display and track current high hand promotions
 * Reference: SCOPE_LOCK.md - Phase 5 Components
 * UI: Dark industrial sci-fi gaming theme, no emojis, Inter font
 */
import { useState, useEffect } from 'react';
import { Star, Clock, DollarSign, Trophy, User, Table2, AlertCircle } from 'lucide-react';

const HAND_RANKS = [
  { value: 10, label: 'Royal Flush' },
  { value: 9, label: 'Straight Flush' },
  { value: 8, label: 'Four Of A Kind' },
  { value: 7, label: 'Full House' },
  { value: 6, label: 'Flush' },
  { value: 5, label: 'Straight' },
  { value: 4, label: 'Three Of A Kind' },
  { value: 3, label: 'Two Pair' },
  { value: 2, label: 'One Pair' },
  { value: 1, label: 'High Card' },
];

function formatHandRank(rank) {
  if (rank === null || rank === undefined || rank === '') return '';
  const numeric = Number(rank);
  if (Number.isFinite(numeric) && numeric > 0) {
    const exact = HAND_RANKS.find(r => r.value === numeric);
    if (exact) return exact.label;
    return `Rank ${numeric}`;
  }
  const text = String(rank).trim();
  const byName = HAND_RANKS.find(r => r.label.toLowerCase() === text.toLowerCase());
  return byName ? byName.label : text;
}

function getHandDescription(hand) {
  if (!hand) return '';
  return hand.hand_description || hand.notes || '';
}

function getPromotionPrize(promotion) {
  const val = promotion?.prize_value ?? promotion?.prize_amount ?? 0;
  const num = Number(val);
  return Number.isFinite(num) && num > 0 ? num : 0;
}

function getHandPayout(hand) {
  const val = hand?.prize_amount ?? hand?.payout_amount ?? 0;
  const num = Number(val);
  return Number.isFinite(num) && num > 0 ? num : 0;
}

function getQualifyingHandLabel(promotion) {
  const raw = promotion?.qualifying_hands || promotion?.qualifying_hand;
  if (!raw) return '';
  if (Array.isArray(raw)) return raw.filter(Boolean).join(', ');
  return String(raw);
}

function parseEndTime(endTime, now) {
  if (!endTime || !now) return null;
  if (typeof endTime === 'string') {
    const hhmm = endTime.trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
    if (hhmm) {
      const target = new Date(now.getTime());
      target.setHours(Number(hhmm[1]), Number(hhmm[2]), Number(hhmm[3] || 0), 0);
      return target;
    }
  }
  const parsed = new Date(endTime);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function TimeRemaining({ endTime }) {
  const [now, setNow] = useState(null);

  useEffect(() => {
    setNow(new Date());
    const id = setInterval(() => setNow(new Date()), 30000);
    return () => clearInterval(id);
  }, []);

  if (!endTime) return null;
  if (!now) return <span className="text-[#F2F7FF] font-mono">--</span>;

  const end = parseEndTime(endTime, now);
  if (!end) return null;

  const diffMs = end.getTime() - now.getTime();
  if (!Number.isFinite(diffMs)) return null;
  if (diffMs <= 0) return <span className="text-[#EF4444]">Ended</span>;

  const hours = Math.floor(diffMs / 3600000);
  const minutes = Math.floor((diffMs % 3600000) / 60000);

  return (
    <span className="text-[#F2F7FF] font-mono">
      {hours}h {String(minutes).padStart(2, '0')}m
    </span>
  );
}

/**
 * HighHandDisplay - Main display component for high hand promotions
 */
export default function HighHandDisplay({
  promotion,
  currentHighHand,
  recentHighHands = [],
  onSubmitHand,
  isStaff = false,
  isLoading = false
}) {
  const [showSubmitForm, setShowSubmitForm] = useState(false);
  const [submitData, setSubmitData] = useState({
    player_name: '',
    hand_description: '',
    hand_rank: '',
    table_number: '',
    game_type: 'nlhe'
  });
  const [submitLoading, setSubmitLoading] = useState(false);
  const [submitError, setSubmitError] = useState('');

  const promoPrize = getPromotionPrize(promotion);
  const qualifyingHand = getQualifyingHandLabel(promotion);
  const currentPrize = getHandPayout(currentHighHand) || promoPrize;
  const currentDescription = getHandDescription(currentHighHand);
  const currentRankLabel = formatHandRank(currentHighHand?.hand_rank);

  const handleSubmit = async () => {
    if (!submitData.player_name.trim() || !submitData.hand_description.trim()) return;
    setSubmitLoading(true);
    setSubmitError('');
    try {
      const parsedRank = submitData.hand_rank ? Number(submitData.hand_rank) : null;
      const numericRank = Number.isFinite(parsedRank) && parsedRank > 0 ? parsedRank : null;
      const trimmedTable = submitData.table_number.trim();
      const parsedTable = trimmedTable ? Number(trimmedTable) : null;
      const result = await onSubmitHand?.({
        ...submitData,
        player_name: submitData.player_name.trim(),
        hand_description: submitData.hand_description.trim(),
        hand_rank: numericRank,
        table_number: Number.isFinite(parsedTable) && parsedTable > 0 ? parsedTable : (trimmedTable || null),
      });
      if (result === false) {
        setSubmitError('Failed To Submit High Hand. Please Try Again.');
        return;
      }
      setSubmitData({
        player_name: '',
        hand_description: '',
        hand_rank: '',
        table_number: '',
        game_type: 'nlhe'
      });
      setShowSubmitForm(false);
    } catch (err) {
      setSubmitError(err?.message || 'Failed To Submit High Hand. Please Try Again.');
    } finally {
      setSubmitLoading(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Current High Hand Banner */}
      <div className="cmd-panel cmd-corner-lights p-5">
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-lg font-semibold text-white flex items-center gap-2">
            <Star size={20} className="text-[#F2F7FF]" />
            Current High Hand
          </h3>
          {promotion?.end_time && (
            <div className="flex items-center gap-2 text-sm">
              <Clock size={14} className="text-[#9FB3C8]" />
              <TimeRemaining endTime={promotion.end_time} />
            </div>
          )}
        </div>

        {currentHighHand ? (
          <div className="bg-[#0B1426] rounded-lg p-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-4">
                {/* Player Avatar */}
                <div className="w-14 h-14 rounded-full bg-[#132240] flex items-center justify-center">
                  {currentHighHand.profiles?.avatar_url ? (
                    <img
                      src={currentHighHand.profiles.avatar_url}
                      alt=""
                      className="w-14 h-14 rounded-full object-cover"
                    />
                  ) : (
                    <User size={24} className="text-[#9FB3C8]" />
                  )}
                </div>
                <div>
                  <p className="text-xl font-bold text-white">
                    {currentHighHand.player_name || currentHighHand.profiles?.display_name || 'Unknown'}
                  </p>
                  {currentDescription && (
                    <p className="text-lg font-medium text-[#F2F7FF]">
                      {currentDescription}
                    </p>
                  )}
                  {currentRankLabel && (
                    <p className="text-sm text-[#9FB3C8]">{currentRankLabel}</p>
                  )}
                </div>
              </div>

              {/* Prize */}
              {currentPrize > 0 && (
                <div className="text-right">
                  <p className="text-sm text-[#9FB3C8]">Prize</p>
                  <p className="text-2xl font-bold text-[#F2F7FF]">
                    ${currentPrize.toLocaleString()}
                  </p>
                </div>
              )}
            </div>

            {/* Details */}
            <div className="flex items-center gap-4 mt-3 text-sm text-[#9FB3C8]">
              {currentHighHand.table_number && (
                <span className="flex items-center gap-1">
                  <Table2 size={14} />
                  Table {currentHighHand.table_number}
                </span>
              )}
              {currentHighHand.game_type && (
                <span>{currentHighHand.game_type.toUpperCase()}</span>
              )}
              {currentHighHand.created_at && (
                <span className="flex items-center gap-1">
                  <Clock size={14} />
                  {new Date(currentHighHand.created_at).toLocaleTimeString([], {
                    hour: 'numeric',
                    minute: '2-digit'
                  })}
                </span>
              )}
            </div>
          </div>
        ) : (
          <div className="bg-[#0B1426] rounded-lg p-8 text-center">
            <Trophy size={48} className="mx-auto text-[#8FA6BE] mb-2" />
            <p className="text-[#9FB3C8]">No Qualifying Hand Yet This Period</p>
            {qualifyingHand && (
              <p className="text-xs text-[#8FA6BE] mt-1">
                Minimum: {qualifyingHand}
              </p>
            )}
          </div>
        )}

        {/* Submit New Hand (Staff) */}
        {isStaff && (
          <div className="mt-3">
            {showSubmitForm ? (
              <div className="bg-[#0B1426] rounded-lg p-4 space-y-3">
                <h4 className="font-medium text-white">Submit New High Hand</h4>
                {submitError && (
                  <div className="p-2.5 rounded-lg bg-[#EF4444]/10 border border-[#EF4444]/30 flex items-center gap-2 text-xs text-[#EF4444]">
                    <AlertCircle size={14} className="flex-shrink-0" />
                    <span>{submitError}</span>
                  </div>
                )}
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-[#9FB3C8] mb-1">
                      Player Name *
                    </label>
                    <input
                      type="text"
                      value={submitData.player_name}
                      onChange={(e) => setSubmitData(prev => ({ ...prev, player_name: e.target.value }))}
                      placeholder="Player Name"
                      className="w-full cmd-input text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-[#9FB3C8] mb-1">
                      Table Number
                    </label>
                    <input
                      type="text"
                      value={submitData.table_number}
                      onChange={(e) => setSubmitData(prev => ({ ...prev, table_number: e.target.value }))}
                      placeholder="e.g., 5"
                      className="w-full cmd-input text-sm"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#9FB3C8] mb-1">
                    Hand *
                  </label>
                  <input
                    type="text"
                    value={submitData.hand_description}
                    onChange={(e) => setSubmitData(prev => ({ ...prev, hand_description: e.target.value }))}
                    placeholder="e.g., Aces Full Of Kings"
                    className="w-full cmd-input text-sm"
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-[#9FB3C8] mb-1">
                      Hand Rank
                    </label>
                    <select
                      value={submitData.hand_rank}
                      onChange={(e) => setSubmitData(prev => ({ ...prev, hand_rank: e.target.value }))}
                      className="w-full cmd-input text-sm"
                    >
                      <option value="">Select Rank...</option>
                      {HAND_RANKS.map(rank => (
                        <option key={rank.value} value={rank.value}>{rank.label}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-[#9FB3C8] mb-1">
                      Game Type
                    </label>
                    <select
                      value={submitData.game_type}
                      onChange={(e) => setSubmitData(prev => ({ ...prev, game_type: e.target.value }))}
                      className="w-full cmd-input text-sm"
                    >
                      <option value="nlhe">NLHE</option>
                      <option value="plo">PLO</option>
                      <option value="limit">Limit</option>
                      <option value="mixed">Mixed</option>
                    </select>
                  </div>
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => { setShowSubmitForm(false); setSubmitError(''); }}
                    className="cmd-btn cmd-btn-secondary text-sm"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={handleSubmit}
                    disabled={!submitData.player_name.trim() || !submitData.hand_description.trim() || submitLoading}
                    className="cmd-btn cmd-btn-primary text-sm disabled:opacity-50"
                  >
                    {submitLoading ? 'Submitting...' : 'Submit Hand'}
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => { setSubmitError(''); setShowSubmitForm(true); }}
                className="cmd-btn cmd-btn-primary text-sm w-full"
              >
                Submit New High Hand
              </button>
            )}
          </div>
        )}
      </div>

      {/* Promotion Info */}
      {promotion && (
        <div className="cmd-panel p-4">
          <h4 className="font-medium text-white mb-3">{promotion.name || 'High Hand Promotion'}</h4>
          <div className="grid grid-cols-2 gap-3 text-sm">
            {promoPrize > 0 && (
              <div className="flex items-center gap-2">
                <DollarSign size={14} className="text-[#F2F7FF]" />
                <span className="text-[#9FB3C8]">Prize:</span>
                <span className="text-white font-medium">${promoPrize.toLocaleString()}</span>
              </div>
            )}
            {qualifyingHand && (
              <div className="flex items-center gap-2">
                <Star size={14} className="text-[#F2F7FF]" />
                <span className="text-[#9FB3C8]">Min Hand:</span>
                <span className="text-white font-medium">{qualifyingHand}</span>
              </div>
            )}
            {promotion.min_stakes && (
              <div className="flex items-center gap-2">
                <Table2 size={14} className="text-[#F2F7FF]" />
                <span className="text-[#9FB3C8]">Min Stakes:</span>
                <span className="text-white font-medium">{promotion.min_stakes}</span>
              </div>
            )}
            {promotion.description && (
              <div className="col-span-2 text-[#A9BDD1]">{promotion.description}</div>
            )}
          </div>
        </div>
      )}

      {/* Recent High Hands */}
      {recentHighHands.length > 0 && (
        <div className="cmd-panel p-4">
          <h4 className="font-medium text-white mb-3">Recent High Hands</h4>
          <div className="space-y-2">
            {recentHighHands.map((hand, index) => {
              const desc = getHandDescription(hand);
              const rankText = formatHandRank(hand?.hand_rank);
              const payout = getHandPayout(hand);
              return (
                <div
                  key={hand.id || index}
                  className="flex items-center gap-3 p-3 rounded-lg bg-[#0B1426]"
                >
                  <div
                    className="w-8 h-8 rounded-full flex items-center justify-center text-sm font-bold text-white"
                    style={{
                      backgroundColor: index === 0 ? '#2D53D3' :
                        index === 1 ? '#9CA3AF' :
                        index === 2 ? '#0E7490' : '#445E77'
                    }}
                  >
                    {index + 1}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-white truncate">
                        {hand.player_name || hand.profiles?.display_name || 'Unknown'}
                      </span>
                      {rankText && (
                        <span className="text-xs text-[#9FB3C8] flex-shrink-0">{rankText}</span>
                      )}
                    </div>
                    {desc && (
                      <p className="text-sm text-[#F2F7FF]">{desc}</p>
                    )}
                  </div>
                  <div className="text-right text-sm flex-shrink-0">
                    {hand.table_number && (
                      <p className="text-[#9FB3C8]">Table {hand.table_number}</p>
                    )}
                    {hand.created_at && (
                      <p className="text-[#8FA6BE] text-xs">
                        {new Date(hand.created_at).toLocaleTimeString([], {
                          hour: 'numeric',
                          minute: '2-digit'
                        })}
                      </p>
                    )}
                  </div>
                  {payout > 0 && (
                    <span className="text-[#F2F7FF] font-medium text-sm flex-shrink-0">
                      ${payout.toLocaleString()}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
