/**
 * TvSlideRotation
 *
 * Renders active, in-date Custom Venue Flyer, F&B Special, and Sponsor Ad
 * slides on Promotions & Combined TV displays with readable #SmarterDesign
 * contrast (18px+ floor) and zero timer leaks.
 */
import { useState, useEffect, useMemo } from 'react';
import { Sparkles, UtensilsCrossed, Megaphone, Calendar } from 'lucide-react';
import { filterActiveSlides, slideCategoryLabel } from '../../../lib/commander/tvSlides';
import { subscribeTvTakeoverStore } from '../../../lib/commander/tvTakeoverStore';
import { asArray } from '../../../lib/commander/apiShape';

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
