/**
 * TvSlideRotation
 *
 * Renders active, in-date Custom Venue Flyer, F&B Special, and Sponsor Ad
 * slides on Promotions & Combined TV displays with readable #SmarterDesign
 * contrast (18px+ floor) and zero timer leaks.
 */
import { useState, useEffect, useMemo } from 'react';
import { Award, Sparkles, UtensilsCrossed, Megaphone, Calendar } from 'lucide-react';
import { filterActiveSlides, slideCategoryLabel } from '../../../lib/commander/tvSlides';
import { subscribeTvTakeoverStore } from '../../../lib/commander/tvTakeoverStore';
import { asArray } from '../../../lib/commander/apiShape';
import { qrSymbol } from '../../../lib/commander/qrSymbol';

const CATEGORY_ICONS = {
  food_beverage: UtensilsCrossed,
  sponsor: Megaphone,
  event: Calendar,
  flyer: Sparkles,
};

/**
 * Subscribe to the venue's active in-date custom slides via the shared
 * takeover store (zero extra polling requests!) with optional per-device
 * override from deviceConfig.config.custom_slides.
 */
export function useVenueDisplaySlides(venueId, deviceConfig = null) {
  const [venueSlides, setVenueSlides] = useState([]);

  useEffect(() => {
    if (!venueId) {
      setVenueSlides([]);
      return undefined;
    }
    const unsubscribe = subscribeTvTakeoverStore(venueId, (snap) => {
      setVenueSlides(asArray(snap.displaySlides));
    });
    return () => unsubscribe();
  }, [venueId]);

  const deviceSlides = useMemo(
    () => (Array.isArray(deviceConfig?.config?.custom_slides) ? deviceConfig.config.custom_slides : []),
    [deviceConfig]
  );

  return useMemo(() => {
    const source = deviceSlides.length > 0 ? deviceSlides : venueSlides;
    return filterActiveSlides(source);
  }, [deviceSlides, venueSlides]);
}

/**
 * Subscribe to the venue's active Earned Venue Rewards ladder via the shared
 * takeover store (returns null whenever Earned Rewards is unconfigured or disabled).
 */
export function useVenueRewardsLadder(venueId) {
  const [ladder, setLadder] = useState(null);

  useEffect(() => {
    if (!venueId) {
      setLadder(null);
      return undefined;
    }
    const unsubscribe = subscribeTvTakeoverStore(venueId, (snap) => {
      setLadder(snap.rewardsLadder || null);
    });
    return () => unsubscribe();
  }, [venueId]);

  return ladder;
}

const CADENCE_TEXT = {
  lifetime: 'Lifetime Points',
  annual: 'Annual Season',
  quarterly: 'Quarterly Season',
  monthly: 'Monthly Season',
};

/**
 * Full-screen or combined-panel TV slide presenting the venue's Earned Rewards
 * ladder + live scannable "Check My Rewards" QR code.
 */
export function TvRewardsLadderSlide({ ladder, compact = false }) {
  const lookupUrl = useMemo(() => {
    if (!ladder?.venue_id) return '';
    const origin = typeof window !== 'undefined' ? window.location.origin : 'https://commander.smarter.poker';
    return `${origin}/commander/rewards/${encodeURIComponent(String(ladder.venue_id))}`;
  }, [ladder?.venue_id]);

  const qr = useMemo(() => {
    if (!lookupUrl) return null;
    try {
      return qrSymbol(lookupUrl, { quietZone: 2 });
    } catch {
      return null;
    }
  }, [lookupUrl]);

  if (!ladder || !Array.isArray(ladder.tiers) || ladder.tiers.length === 0) return null;

  const gridCols = compact
    ? 'grid-cols-2'
    : ladder.tiers.length >= 5
      ? 'grid-cols-2 lg:grid-cols-5'
      : ladder.tiers.length === 3
        ? 'grid-cols-1 sm:grid-cols-3'
        : 'grid-cols-2 lg:grid-cols-4';

  return (
    <div
      data-tv-rewards-ladder-slide="true"
      className={`slide-in w-full cmd-tv-panel cmd-tv-panel--hero rounded-3xl text-center flex flex-col items-center justify-center ${
        compact ? 'p-4' : 'px-8 py-8'
      }`}
      style={{ maxWidth: '100%' }}
    >
      <div
        className={`inline-flex items-center gap-2.5 rounded-full ${compact ? 'px-4 py-1 mb-2' : 'px-6 py-2 mb-4'}`}
        style={{ backgroundColor: '#0A1829', border: '2px solid rgba(16, 84, 174, 0.7)' }}
      >
        <Award className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" />
        <span className={`${compact ? 'text-sm' : 'text-lg'} font-extrabold tracking-[0.2em] uppercase text-[#F2F7FF]`}>
          Earned Venue Rewards
        </span>
      </div>

      <h2
        className="font-black text-[#FFFFFF] leading-tight mb-2 max-w-4xl break-words"
        style={{ fontSize: compact ? 'clamp(22px, 2.6vw, 34px)' : 'clamp(32px, 4.4vw, 60px)' }}
      >
        {ladder.program_name || 'Earned Venue Rewards'}
      </h2>

      <p
        className={`text-[#BDD0E2] font-semibold ${compact ? 'text-sm mb-3' : 'text-xl mb-6'}`}
      >
        Earn {Number(ladder.points_per_hour || 10)} Points Per Hour
        {Number(ladder.points_per_tournament || 0) > 0
          ? ` · +${Number(ladder.points_per_tournament)} Pts Per Tournament`
          : ''}
        {Number(ladder.promo_multiplier || 1) > 1
          ? ` · ${Number(ladder.promo_multiplier)}x ${ladder.promo_multiplier_label || 'Bonus Points'}`
          : ''}
        {` · ${CADENCE_TEXT[ladder.reset_cadence] || 'Lifetime Points'}`}
      </p>

      <div className={`grid ${gridCols} gap-3 w-full max-w-6xl ${compact ? 'mb-3' : 'mb-6'}`}>
        {ladder.tiers.map((tier, idx) => (
          <div
            key={tier.tier || idx}
            className={`rounded-2xl border-2 bg-[#0A1829]/90 flex flex-col justify-between text-left ${
              compact ? 'p-3' : 'p-4'
            }`}
            style={{ borderColor: tier.color || '#1054AE' }}
          >
            <div>
              <div className="flex items-center justify-between gap-2 mb-1">
                <span
                  className={`${compact ? 'text-base' : 'text-2xl'} font-black uppercase tracking-wide text-[#FFFFFF] truncate`}
                >
                  {tier.label || tier.tier}
                </span>
                <span
                  className="inline-block w-3 h-3 rounded-full shrink-0"
                  style={{ backgroundColor: tier.color || '#1054AE' }}
                  aria-hidden="true"
                />
              </div>
              <p className={`${compact ? 'text-xs' : 'text-lg'} font-bold text-[#BDD0E2]`}>
                {idx === 0 ? 'Starting Tier' : `${Number(tier.points || 0).toLocaleString()} Points`}
              </p>
            </div>
            {tier.perk && (
              <p className={`${compact ? 'text-xs mt-1.5' : 'text-lg mt-2'} text-[#DCE8F5] leading-snug line-clamp-2`}>
                {tier.perk}
              </p>
            )}
          </div>
        ))}
      </div>

      {!compact && qr && (
        <div className="inline-flex items-center gap-4 px-5 py-3 rounded-2xl bg-[#0A1829] border border-[#445E77]">
          <div className="p-1.5 bg-white rounded-lg shrink-0">
            <svg
              width="72"
              height="72"
              viewBox={`${-qr.quietZone} ${-qr.quietZone} ${qr.width} ${qr.width}`}
              shapeRendering="crispEdges"
              role="img"
              aria-label="Scan To Check My Rewards"
            >
              <rect x={-qr.quietZone} y={-qr.quietZone} width={qr.width} height={qr.width} fill="#FFFFFF" />
              <path d={qr.path} fill="#040D18" />
            </svg>
          </div>
          <div className="text-left">
            <p className="text-xl font-bold text-[#FFFFFF]">Scan To Check Your Points &amp; Tier</p>
            <p className="text-lg text-[#BDD0E2]">Use Your Club Member Card QR Anytime</p>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Full-screen or panel slide view for a single custom flyer/F&B/sponsor slide.
 */
export default function TvSlideRotation({ slide, compact = false }) {
  const slideId = slide?.id ? String(slide.id).trim() : '';

  // Record a verified proof-of-play impression each time a slide renders on a TV.
  useEffect(() => {
    if (!slideId || typeof window === 'undefined') return;
    try {
      const bag = window.__commanderSlideImpressions && typeof window.__commanderSlideImpressions === 'object'
        ? window.__commanderSlideImpressions
        : (window.__commanderSlideImpressions = {});
      bag[slideId] = (Number(bag[slideId]) || 0) + 1;
    } catch { /* ignore */ }
  }, [slideId]);

  if (!slide) return null;
  const Icon = CATEGORY_ICONS[slide.category] || Sparkles;
  const badgeText = slideCategoryLabel(slide.category);

  return (
    <div
      data-tv-custom-slide={slide.id || 'custom'}
      className={`slide-in w-full cmd-tv-panel cmd-tv-panel--hero rounded-3xl text-center flex flex-col items-center justify-center ${
        compact ? 'p-5' : 'px-10 py-10'
      }`}
      style={{ maxWidth: '100%' }}
    >
      {slide.image_url && (
        <div
          className={`${compact ? 'mb-3 max-h-40' : 'mb-6 max-h-[34vh]'} rounded-2xl overflow-hidden mx-auto border border-[#445E77] bg-[#040D18]`}
          style={{ maxWidth: compact ? 420 : 960 }}
        >
          <img
            src={slide.image_url}
            alt={slide.title || 'Venue Promotion'}
            className="w-full h-full object-contain"
            onError={(e) => { e.currentTarget.style.display = 'none'; }}
          />
        </div>
      )}

      <div
        className={`inline-flex items-center gap-2.5 rounded-full ${compact ? 'px-4 py-1.5 mb-3' : 'px-7 py-2.5 mb-5'}`}
        style={{ backgroundColor: '#0A1829', border: '2px solid rgba(16, 84, 174, 0.65)' }}
      >
        <Icon className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" />
        <span className="text-lg font-extrabold tracking-[0.22em] uppercase text-[#F2F7FF]">
          {badgeText}
        </span>
      </div>

      <h2
        className="font-black text-[#FFFFFF] leading-tight mb-3 max-w-4xl break-words"
        style={{ fontSize: compact ? 'clamp(24px, 3vw, 40px)' : 'clamp(36px, 5vw, 72px)' }}
      >
        {slide.title}
      </h2>

      {slide.subtitle && (
        <p
          className="text-[#DCE8F5] font-semibold max-w-3xl leading-relaxed break-words"
          style={{ fontSize: compact ? 'clamp(18px, 1.8vw, 24px)' : 'clamp(20px, 2.5vw, 32px)' }}
        >
          {slide.subtitle}
        </p>
      )}
    </div>
  );
}
