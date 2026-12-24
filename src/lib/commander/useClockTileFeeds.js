/**
 * Room records the optional tournament clock tiles read (Clock Builder Phase 2).
 *
 * Nothing is fetched until a saved layout places a tile that needs it:
 *  - extras: the clock feed's own `extras` block, only the tiles placed.
 *  - slides: the room's existing display slides (Sponsor Logos, Custom Image).
 *  - announcements: the room's existing announcements (Announcements Ticker).
 * Every read goes through the room's existing endpoints with the screen's own
 * credential. A read that is refused or fails leaves its value absent, so the
 * tile hides; after three misses in a row a value already shown is dropped
 * rather than left on a TV as if it were current.
 */
import { useEffect, useMemo, useState } from 'react';
import { commanderFetch } from './commanderFetch';
import { apiData, asArray } from './apiShape';
import { clockLayoutFeeds } from './clockLayout';
import { filterEligibleSponsorSlides } from './tvSlides';
import { weightedSponsorOrder } from './sponsorSchedule';

export const CLOCK_EXTRAS_POLL_MS = 20000;
export const CLOCK_SLIDES_POLL_MS = 120000;
export const CLOCK_ANNOUNCEMENTS_POLL_MS = 30000;

/**
 * Sponsor rows for the tile from the room's slides, in rotation order: only
 * sponsors inside their dates and time windows, each repeated by its share of
 * the rotation (Phase 5 weight) and spread evenly. Pure.
 */
export function clockSponsorsFromSlides(slides, { onBreak = false, now = new Date() } = {}) {
  return weightedSponsorOrder(filterEligibleSponsorSlides(asArray(slides).filter(slide => slide && (slide.category === 'sponsor' || slide.sponsor_name)),
    { now, isTournamentBreak: onBreak, isIdle: false })
    .map(slide => ({ id: slide.id, name: slide.sponsor_name || slide.title || '', image: slide.image_url || null, seconds: slide.duration_seconds, weight: slide.weight }))
    .filter(sponsor => sponsor.name || sponsor.image));
}

/** Slide id to image address, for the Custom Image tile. Pure. */
export function clockSlideImages(slides) {
  return Object.fromEntries(asArray(slides).filter(slide => slide?.id && typeof slide.image_url === 'string' && slide.image_url)
    .map(slide => [slide.id, slide.image_url]));
}

/** The lines the ticker scrolls, expired notices left out. Pure. */
export function clockAnnouncementLines(list, nowMs = Date.now()) {
  return asArray(list).filter(item => item && (!item.expires_at || Date.parse(item.expires_at) > nowMs))
    .map(item => String(item.message || item.title || item.content || '').replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 20);
}

function usePolled(url, intervalMs, read) {
  const [value, setValue] = useState(null);
  useEffect(() => {
    if (!url) { setValue(null); return undefined; }
    let live = true, misses = 0;
    const controller = new AbortController();
    const load = async () => {
      try {
        const res = await commanderFetch(url, { signal: controller.signal });
        const json = await res.json().catch(() => null);
        if (!live) return;
        if (!res.ok || !json?.success) throw new Error(`HTTP ${res.status}`);
        misses = 0;
        setValue(read(json));
      } catch (err) {
        if (!live || err?.name === 'AbortError') return;
        if (++misses >= 3) setValue(null);
      }
    };
    load();
    const timer = setInterval(load, intervalMs);
    return () => { live = false; controller.abort(); clearInterval(timer); };
    // `read` is a stable module function at every call site.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, intervalMs]);
  return value;
}

const readExtras = json => { const extras = apiData(json).extras; return extras && typeof extras === 'object' ? extras : null; };
const readSlides = json => asArray(apiData(json).slides);
const readAnnouncements = json => asArray(json.data);

// `screens` (Clock Builder Phase 4): a multi-screen preset's other layouts, so a
// screen's records are already read when the clock switches to it.
export function useClockTileFeeds({ tournamentId, venueId, layout, screens = null, onBreak = false, refreshKey = '' }) {
  const layoutKey = JSON.stringify([layout || null, screens || null]);
  const need = useMemo(() => {
    const all = [layout, ...(Array.isArray(screens?.list) ? screens.list.map(screen => screen?.layout) : [])].map(clockLayoutFeeds);
    return Object.fromEntries(['extras', 'slides', 'announcements'].map(key => [key, [...new Set(all.flatMap(feed => feed[key]))]]));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layoutKey]);
  const venue = venueId === null || venueId === undefined || venueId === '' ? '' : encodeURIComponent(venueId);
  // refreshKey (players left) re-reads the entry records as soon as the field changes.
  const extras = usePolled(tournamentId && need.extras.length
    ? `/api/commander/tournaments/${encodeURIComponent(tournamentId)}/clock?include=extras&tiles=${need.extras.join(',')}&k=${encodeURIComponent(refreshKey)}` : '',
  CLOCK_EXTRAS_POLL_MS, readExtras);
  const slides = usePolled(venue && need.slides.length ? `/api/commander/displays/slides?venue_id=${venue}` : '', CLOCK_SLIDES_POLL_MS, readSlides);
  const notices = usePolled(venue && need.announcements.length ? `/api/commander/announcements?venue_id=${venue}` : '', CLOCK_ANNOUNCEMENTS_POLL_MS, readAnnouncements);
  return useMemo(() => ({
    extras,
    feeds: {
      sponsors: slides ? clockSponsorsFromSlides(slides, { onBreak }) : null,
      slideImages: slides ? clockSlideImages(slides) : null,
      announcements: notices ? clockAnnouncementLines(notices) : null,
    },
  }), [extras, slides, notices, onBreak]);
}
