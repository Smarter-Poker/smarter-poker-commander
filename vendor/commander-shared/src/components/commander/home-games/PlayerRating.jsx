/**
 * PlayerRating Component - Rate and review home game experiences
 * Reference: SCOPE_LOCK.md - Phase 4 Components
 * UI: Dark industrial sci-fi gaming theme, no emojis, Inter font
 */
import { useRef, useState } from 'react';
import { Star, Send, User } from 'lucide-react';

function StarRating({ value, onChange, size = 24, readonly = false }) {
  const [hovered, setHovered] = useState(0);

  return (
    <div className="flex gap-1">
      {[1, 2, 3, 4, 5].map(star => (
        <button
          key={star}
          type="button"
          aria-label={`${star} ${star === 1 ? 'Star' : 'Stars'}`}
          disabled={readonly}
          onClick={() => !readonly && onChange?.(star)}
          onMouseEnter={() => !readonly && setHovered(star)}
          onMouseLeave={() => !readonly && setHovered(0)}
          className={`transition-colors ${readonly ? 'cursor-default' : 'cursor-pointer'}`}
        >
          <Star
            size={size}
            fill={(hovered || value) >= star ? '#1054AE' : 'transparent'}
            className={(hovered || value) >= star ? 'text-[#F2F7FF]' : 'text-[#8FA6BE]'}
          />
        </button>
      ))}
    </div>
  );
}

/**
 * PlayerRating - Submit a review form for a home game
 *
 * `onSubmit(review)` saves the review. Thanks is shown only after it settles
 * without refusing: a rejected promise or a `false` result keeps the form,
 * and what the player wrote, with an error. Before 2026-12-22 any settled
 * call read as saved, so a refused review still said thank you.
 *
 * Only an overall rating and a written review are asked for, because those
 * are the only two values commander_home_game_reviews stores. The Game
 * Quality, Host and Location stars were collected and thrown away.
 */
export default function PlayerRating({
  event,
  onSubmit,
  isLoading = false,
  existingReview = null
}) {
  const [rating, setRating] = useState(existingReview?.rating || 0);
  const [reviewText, setReviewText] = useState(existingReview?.review_text || '');
  const [submitted, setSubmitted] = useState(!!existingReview);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const savingRef = useRef(false);

  const handleSubmit = async () => {
    if (rating === 0 || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setError('');
    try {
      const saved = await onSubmit?.({ rating, review_text: reviewText.trim() || undefined });
      if (saved === false) throw new Error();
      setSubmitted(true);
    } catch (failure) {
      setError(failure?.message || 'Your Review Was Not Saved. Try Again.');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  if (submitted && !existingReview) {
    return (
      <div className="cmd-panel p-6 text-center">
        <Star size={36} className="mx-auto text-[#F2F7FF] mb-2" fill="#1054AE" />
        <h3 className="text-lg font-medium text-white">Thanks For Your Review</h3>
        <p className="text-sm text-[#9FB3C8] mt-1">Your Feedback Helps The Community</p>
      </div>
    );
  }

  return (
    <div className="cmd-panel p-5 space-y-5">
      <div>
        <h3 className="text-lg font-semibold text-white">
          {existingReview ? 'Your Review' : 'Rate This Game'}
        </h3>
        {event && (
          <p className="text-sm text-[#9FB3C8] mt-1">{event.title}</p>
        )}
      </div>

      {/* Overall Rating */}
      <div>
        <label className="block text-sm font-medium text-[#A9BDD1] mb-2">
          Overall Rating <span className="text-[#EF4444]">*</span>
        </label>
        <StarRating
          value={rating}
          onChange={existingReview ? undefined : setRating}
          size={32}
          readonly={!!existingReview}
        />
      </div>

      {/* Review Text */}
      <div>
        <label className="block text-sm font-medium text-[#A9BDD1] mb-1.5">
          Review (Optional)
        </label>
        {existingReview ? (
          <p className="text-sm text-white">{existingReview.review_text || 'No Written Review'}</p>
        ) : (
          <textarea
            value={reviewText}
            onChange={(e) => setReviewText(e.target.value)}
            placeholder="How Was The Game?"
            className="w-full cmd-input min-h-[80px] resize-none"
            maxLength={500}
          />
        )}
        {!existingReview && (
          <p className="text-xs text-[#8FA6BE] mt-1 text-right">{reviewText.length}/500</p>
        )}
      </div>

      {error && <p role="alert" className="text-sm text-[#EF4444]">{error}</p>}

      {/* Submit */}
      {!existingReview && (
        <button
          type="button"
          onClick={handleSubmit}
          disabled={rating === 0 || isLoading || saving}
          className="w-full cmd-btn cmd-btn-primary h-11 rounded-lg font-medium flex items-center justify-center gap-2 disabled:opacity-50"
        >
          <Send size={16} />
          {isLoading || saving ? 'Submitting...' : 'Submit Review'}
        </button>
      )}
    </div>
  );
}

/**
 * ReviewCard - Display a single review (read-only)
 */
export function ReviewCard({ review }) {
  const playerName = review.player_name || review.profiles?.display_name || 'Anonymous';

  return (
    <div className="cmd-panel p-4">
      <div className="flex items-start gap-3">
        <div className="w-10 h-10 rounded-full bg-[#0D192E] flex items-center justify-center flex-shrink-0">
          {review.profiles?.avatar_url ? (
            <img
              src={review.profiles.avatar_url}
              alt=""
              className="w-10 h-10 rounded-full object-cover"
            />
          ) : (
            <User size={18} className="text-[#9FB3C8]" />
          )}
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center justify-between">
            <span className="font-medium text-white">{playerName}</span>
            {review.created_at && (
              <span className="text-xs text-[#8FA6BE]">
                {new Date(review.created_at).toLocaleDateString()}
              </span>
            )}
          </div>
          <div className="mt-1">
            <StarRating value={review.rating} readonly size={16} />
          </div>
          {review.review_text && (
            <p className="text-sm text-[#A9BDD1] mt-2">{review.review_text}</p>
          )}
        </div>
      </div>
    </div>
  );
}
