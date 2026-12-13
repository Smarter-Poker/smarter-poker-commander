/**
 * TvSlideRotation
 *
 * Renders active, in-date Custom Venue Flyer, F&B Special, and Sponsor Ad
 * slides on Promotions & Combined TV displays with readable #SmarterDesign
 * contrast (18px+ floor), optional QR coupon badge, break/idle schedule
 * filtering, debounced impression reporting, and zero timer leaks.
 */
import { useState, useEffect, useMemo } from 'react';
import { Sparkles, UtensilsCrossed, Megaphone, Calendar } from 'lucide-react';
import {
  filterEligibleSponsorSlides,
  slideCategoryLabel,
} from '../../../lib/commander/tvSlides';
import { subscribeTvTakeoverStore } from '../../../lib/commander/tvTakeoverStore';
import { asArray } from '../../../lib/commander/apiShape';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { getStaffSession } from '../../../lib/commander/clientAuth';
import { DEVICE_CREDENTIAL_HEADER, tvCredentialHeaders } from '../../../lib/commander/deviceCredentialClient';
import { precacheTvMediaAssets } from '../../../lib/commander/tvOfflineCache';
import WaitlistQr from './WaitlistQr';

const CATEGORY_ICONS = {
  food_beverage: UtensilsCrossed,
  sponsor: Megaphone,
  event: Calendar,
  flyer: Sparkles,
};

const IMPRESSION_COOLDOWN_MS = 60_000;
const MAX_IMPRESSION_ENTRIES = 200;
const recentImpressionMap = new Map();

function recordImpressionKey(key, nowMs) {
  if (recentImpressionMap.size >= MAX_IMPRESSION_ENTRIES) {
    for (const [k, ts] of recentImpressionMap.entries()) {
      if (nowMs - ts >= IMPRESSION_COOLDOWN_MS) recentImpressionMap.delete(k);
    }
    while (recentImpressionMap.size >= MAX_IMPRESSION_ENTRIES) {
      const oldest = recentImpressionMap.keys().next().value;
      if (oldest === undefined) break;
      recentImpressionMap.delete(oldest);
    }
  }
  recentImpressionMap.set(key, nowMs);
}

/**
 * Subscribe to the venue's active eligible custom/sponsor slides via the shared
 * takeover store (zero extra polling requests!) with optional per-device
 * override from deviceConfig.config.custom_slides and break/idle filtering.
 */
export function useVenueDisplaySlides(venueId, deviceConfig = null, scheduleContext = {}) {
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

  const isTournamentBreak = Boolean(scheduleContext?.isTournamentBreak);
  const isIdle = Boolean(scheduleContext?.isIdle);

  const eligibleSlides = useMemo(() => {
    const source = deviceSlides.length > 0 ? deviceSlides : venueSlides;
    return filterEligibleSponsorSlides(source, { isTournamentBreak, isIdle });
  }, [deviceSlides, venueSlides, isTournamentBreak, isIdle]);

  // Pre-cache active remote slide image URLs into bounded CacheStorage for offline Wi-Fi survival
  // (skipped when venue Low-Bandwidth / Cellular Failover Mode is enabled).
  useEffect(() => {
    if (eligibleSlides.length === 0) return;
    if (typeof window !== 'undefined' && window.__commanderLowBandwidth === true) return;
    const urls = eligibleSlides.map((s) => s?.image_url).filter((u) => typeof u === 'string' && /^https:\/\//i.test(u));
    if (urls.length > 0) {
      precacheTvMediaAssets(urls).catch(() => {});
    }
  }, [eligibleSlides]);

  return eligibleSlides;
}

/**
 * Full-screen or panel slide view for a single custom flyer/F&B/sponsor slide.
 */
export default function TvSlideRotation({
  slide,
  compact = false,
  venueId = null,
  isPreview = false,
}) {
  const slideId = slide?.id ? String(slide.id).trim() : '';

  // Record a verified proof-of-play impression each time a slide renders on a live TV.
  useEffect(() => {
    if (isPreview || !slideId || typeof window === 'undefined') return;
    try {
      const bag = window.__commanderSlideImpressions && typeof window.__commanderSlideImpressions === 'object'
        ? window.__commanderSlideImpressions
        : (window.__commanderSlideImpressions = {});
      bag[slideId] = (Number(bag[slideId]) || 0) + 1;
    } catch { /* ignore */ }
  }, [isPreview, slideId]);

  // Debounced lightweight impression beacon for authenticated/paired non-preview TVs
  useEffect(() => {
    if (isPreview || !venueId || !slideId || typeof window === 'undefined') return undefined;
    const credHeaders = tvCredentialHeaders(null, venueId);
    const hasDeviceCred = Boolean(credHeaders[DEVICE_CREDENTIAL_HEADER]);
    const hasStaff = Boolean(getStaffSession());
    if (!hasDeviceCred && !hasStaff) return undefined;
    const key = `${venueId}:${slideId}`;
    const lastMs = recentImpressionMap.get(key) || 0;
    const nowMs = Date.now();
    if (nowMs - lastMs < IMPRESSION_COOLDOWN_MS) return undefined;
    const timer = setTimeout(() => {
      recordImpressionKey(key, Date.now());
      const sendReq = hasDeviceCred && !hasStaff ? fetch : commanderFetch;
      const tvZone = typeof window !== 'undefined' ? (window.__commanderLastTvConfig?.config?.zone || '') : '';
      sendReq('/api/commander/displays/impressions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...credHeaders },
        body: JSON.stringify({
          venue_id: venueId,
          slide_id: slideId,
          count: 1,
          ...(tvZone ? { zone: tvZone } : {}),
        }),
      }).catch(() => {});
    }, 1500);
    return () => clearTimeout(timer);
  }, [isPreview, venueId, slideId]);

  if (!slide) return null;
  const Icon = CATEGORY_ICONS[slide.category] || Sparkles;
  const badgeText = slideCategoryLabel(slide.category);

  const lowBandwidth = typeof window !== 'undefined' && window.__commanderLowBandwidth === true;
  return (
    <div
      data-tv-custom-slide={slide.id || 'custom'}
      className={`${lowBandwidth ? '' : 'slide-in '}w-full cmd-tv-panel cmd-tv-panel--hero rounded-3xl text-center flex flex-col items-center justify-center ${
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

      <div className="flex flex-wrap items-center justify-center gap-2 mb-4">
        <div
          className={`inline-flex items-center gap-2.5 rounded-full ${compact ? 'px-4 py-1.5' : 'px-7 py-2.5'}`}
          style={{ backgroundColor: '#0A1829', border: '2px solid rgba(16, 84, 174, 0.65)' }}
        >
          <Icon className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" />
          <span className="text-lg font-extrabold tracking-[0.22em] uppercase text-[#F2F7FF]">
            {badgeText}
          </span>
        </div>
        {slide.sponsor_name && (
          <span
            data-tv-sponsor-badge="1"
            className="inline-flex items-center px-5 py-2 rounded-full bg-[#132A42] border border-[#445E77] text-base font-extrabold text-[#FFFFFF]"
          >
            Presented By {slide.sponsor_name}
          </span>
        )}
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

      {slide.coupon_url && (
        <div
          data-tv-sponsor-qr="1"
          className="mt-5 inline-flex items-center gap-4 rounded-2xl border-2 border-[#445E77] bg-[#040D18] px-5 py-3"
        >
          <div className="rounded-lg overflow-hidden bg-[#FFFFFF] p-1 shrink-0">
            <WaitlistQr target={slide.coupon_url} />
          </div>
          <div className="text-left">
            <p className="text-lg font-black text-[#FFFFFF]">Scan Offer QR</p>
            <p className="text-sm font-semibold text-[#BDD0E2]">
              {slide.sponsor_name ? `${slide.sponsor_name} Exclusive` : 'Special Room Offer'}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
