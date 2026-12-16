/**
 * Custom Venue Flyer, F&B Special & Sponsor Ad Slides
 *
 * Pure validation, size-checking (<= 300KB data URLs), and date-range
 * filtering for venue display slides stored in
 * commander_venue_settings.desk_customization.display_slides (or per-TV
 * config.custom_slides).
 */

import { cleanSponsorWeight, cleanSponsorWindows, inSponsorWindows, SPONSOR_WEIGHT_DEFAULT } from './sponsorSchedule';

export const MAX_DISPLAY_SLIDES = 20;
export const MAX_SLIDE_DATA_URL_BYTES = 300 * 1024;
export const MIN_SLIDE_DURATION_SEC = 5;
export const MAX_SLIDE_DURATION_SEC = 120;
export const DEFAULT_SLIDE_DURATION_SEC = 10;

export const SLIDE_CATEGORIES = Object.freeze([
  { value: 'flyer', label: 'Venue Flyer' },
  { value: 'food_beverage', label: 'Food & Drink Special' },
  { value: 'sponsor', label: 'Sponsor Spotlight' },
  { value: 'event', label: 'Upcoming Event' },
]);

export const SLIDE_SCHEDULE_MODES = Object.freeze([
  { value: 'always', label: 'Always Rotate' },
  { value: 'tournament_break', label: 'Tournament Breaks Only' },
  { value: 'idle_only', label: 'Idle Room Only' },
]);

const VALID_CATEGORY_VALUES = new Set(SLIDE_CATEGORIES.map((c) => c.value));
const VALID_SCHEDULE_MODES = new Set(SLIDE_SCHEDULE_MODES.map((m) => m.value));
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SAFE_DATA_IMAGE_RE = /^data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=]+)$/i;

/** Estimate decoded byte size of a base64 data URL. */
export function estimateDataUrlBytes(dataUrl) {
  const m = SAFE_DATA_IMAGE_RE.exec(String(dataUrl || '').trim());
  if (!m) return Infinity;
  return base64Bytes(m[2]);
}

function base64Bytes(b64) {
  const padding = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  return Math.floor((b64.length * 3) / 4) - padding;
}

/**
 * Validate a custom slide image URL (empty, https/http URL, or raster data URL <= 300KB).
 * Rejects javascript:, SVG data URLs, and oversized images.
 */
export function validateSlideImageUrl(raw) {
  if (raw === undefined || raw === null || raw === '') {
    return { ok: true, value: '', error: '' };
  }
  if (typeof raw !== 'string') {
    return { ok: false, value: '', error: 'Image URL Must Be A String' };
  }
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: '', error: '' };

  if (trimmed.toLowerCase().startsWith('data:')) {
    const m = SAFE_DATA_IMAGE_RE.exec(trimmed);
    if (!m) {
      return { ok: false, value: '', error: 'Image Data URL Must Be PNG, JPG, WEBP, Or GIF' };
    }
    const bytes = estimateDataUrlBytes(trimmed);
    if (bytes > MAX_SLIDE_DATA_URL_BYTES) {
      return { ok: false, value: '', error: 'Uploaded Slide Image Must Be 300KB Or Smaller' };
    }
    return { ok: true, value: trimmed, error: '' };
  }

  if (trimmed.length > 2000) {
    return { ok: false, value: '', error: 'Image URL Is Too Long' };
  }
  try {
    const parsed = new URL(trimmed);
    if (!['https:', 'http:'].includes(parsed.protocol)) {
      return { ok: false, value: '', error: 'Image URL Must Use HTTP Or HTTPS' };
    }
    return { ok: true, value: trimmed, error: '' };
  } catch {
    return { ok: false, value: '', error: 'Enter A Valid HTTP/HTTPS Image URL Or Upload An Image' };
  }
}

// Mirror the existing media-src policy; never proxy arbitrary URLs through Commander.
export function safeSlideVideoUrl(value) {
  if (typeof value !== 'string') return '';
  if (value.startsWith('data:')) {
    if (value.length > 4 * Math.ceil(MAX_SLIDE_DATA_URL_BYTES / 3) + 32) return '';
    const match = /^data:video\/(mp4|webm);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
    if (!match || match[2].length < 16 || match[2].length % 4 || base64Bytes(match[2]) > MAX_SLIDE_DATA_URL_BYTES) return '';
    const header = atob(match[2].slice(0, 16));
    const valid = match[1] === 'mp4' ? header.slice(4, 8) === 'ftyp' : header.startsWith('\x1a\x45\xdf\xa3');
    return valid ? value : '';
  }
  if (value.length > 2000) return '';
  try {
    const url = new URL(value);
    if (!['https://smarter.poker', 'https://commander.smarter.poker'].includes(url.origin)
      || url.username || url.password || !/\.(mp4|webm)$/i.test(url.pathname)) return '';
    return url.href;
  } catch { return ''; }
}

function cleanDateField(raw) {
  if (raw === undefined || raw === null || raw === '') return { ok: true, value: '' };
  const s = String(raw).trim();
  if (!s) return { ok: true, value: '' };
  if (!ISO_DATE_RE.test(s) || !Number.isFinite(Date.parse(s)) || new Date(s).getUTCDate() !== Number(s.substring(8))) return { ok: false, value: '', error: 'Dates Must Use YYYY-MM-DD Format' };
  return { ok: true, value: s };
}

function cleanTimestampField(raw) {
  if (raw === undefined || raw === null || raw === '') return { ok: true, value: '' };
  const s = String(raw).trim().slice(0, 40);
  if (!s) return { ok: true, value: '' };
  const ms = Date.parse(s);
  if (!Number.isFinite(ms)) return { ok: false, value: '', error: 'Schedule Timestamp Must Be Valid ISO Format' };
  return { ok: true, value: new Date(ms).toISOString() };
}

/** Validate an optional sponsor coupon/landing URL (HTTP/HTTPS only, <= 500 chars). */
export function validateCouponUrl(raw) {
  if (raw === undefined || raw === null || raw === '') return { ok: true, value: '', error: '' };
  if (typeof raw !== 'string') return { ok: false, value: '', error: 'Coupon URL Must Be A String' };
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: '', error: '' };
  if (trimmed.length > 500) return { ok: false, value: '', error: 'Coupon URL Is Too Long' };
  try {
    const parsed = new URL(trimmed);
    if (!['https:', 'http:'].includes(parsed.protocol)) {
      return { ok: false, value: '', error: 'Coupon URL Must Use HTTP Or HTTPS' };
    }
    return { ok: true, value: trimmed, error: '' };
  } catch {
    return { ok: false, value: '', error: 'Enter A Valid HTTP Or HTTPS Coupon URL' };
  }
}

/** Validate and normalize a single slide object. Returns { ok, slide, error }. */
export function sanitizeDisplaySlide(raw, index = 0) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, slide: null, error: 'Invalid Slide Entry' };
  }
  const title = typeof raw.title === 'string' ? raw.title.replace(/\s+/g, ' ').trim().slice(0, 100) : '';
  if (!title) {
    return { ok: false, slide: null, error: 'Slide Title Is Required' };
  }
  const subtitle = typeof raw.subtitle === 'string'
    ? raw.subtitle.replace(/\s+/g, ' ').trim().slice(0, 240)
    : '';
  const rawCat = String(raw.category || 'flyer').trim().toLowerCase();
  const category = VALID_CATEGORY_VALUES.has(rawCat) ? rawCat : 'flyer';

  const imgCheck = validateSlideImageUrl(raw.image_url);
  if (!imgCheck.ok) return { ok: false, slide: null, error: imgCheck.error };

  const video = safeSlideVideoUrl(raw.video_url);
  if (raw.video_url && !video) return { ok: false, error: 'Upload An MP4 Or WebM Or Use An HTTPS Link On smarter.poker Or commander.smarter.poker' };
  const transition = raw.transition || 'slide';
  if (!['slide', 'fade', 'cut'].includes(transition)) return { ok: false, error: 'Invalid Slide Transition' };

  const startCheck = cleanDateField(raw.start_date);
  if (!startCheck.ok) return { ok: false, slide: null, error: startCheck.error };
  const endCheck = cleanDateField(raw.end_date);
  if (!endCheck.ok) return { ok: false, slide: null, error: endCheck.error };
  if (startCheck.value && endCheck.value && endCheck.value < startCheck.value) {
    return { ok: false, slide: null, error: 'End Date Must Be On Or After Start Date' };
  }

  const startsAtCheck = cleanTimestampField(raw.starts_at);
  if (!startsAtCheck.ok) return { ok: false, slide: null, error: startsAtCheck.error };
  const endsAtCheck = cleanTimestampField(raw.ends_at);
  if (!endsAtCheck.ok) return { ok: false, slide: null, error: endsAtCheck.error };
  if (startsAtCheck.value && endsAtCheck.value && Date.parse(endsAtCheck.value) < Date.parse(startsAtCheck.value)) {
    return { ok: false, slide: null, error: 'End Time Must Be After Start Time' };
  }

  const rawSchedMode = String(raw.schedule_mode || 'always').trim().toLowerCase();
  if (!VALID_SCHEDULE_MODES.has(rawSchedMode)) return { ok: false, error: 'Invalid Slide Schedule' };
  const scheduleMode = rawSchedMode;

  const sponsorName = typeof raw.sponsor_name === 'string'
    ? raw.sponsor_name.replace(/\s+/g, ' ').trim().slice(0, 80)
    : '';

  const couponCheck = validateCouponUrl(raw.coupon_url);
  if (!couponCheck.ok) return { ok: false, slide: null, error: couponCheck.error };

  const rawImpressions = Number(raw.impressions);
  const impressions = Number.isFinite(rawImpressions) && rawImpressions >= 0
    ? Math.min(100_000_000, Math.floor(rawImpressions))
    : 0;

  const rawDur = raw.duration_seconds === undefined || raw.duration_seconds === null || raw.duration_seconds === ''
    ? DEFAULT_SLIDE_DURATION_SEC
    : Number(raw.duration_seconds);
  const durationSeconds = Number.isFinite(rawDur)
    ? Math.min(MAX_SLIDE_DURATION_SEC, Math.max(MIN_SLIDE_DURATION_SEC, Math.round(rawDur)))
    : DEFAULT_SLIDE_DURATION_SEC;

  // Phase 5 sponsor scheduling: share of rotation and daily time windows.
  const windowsCheck = cleanSponsorWindows(raw.time_windows);
  if (!windowsCheck.ok) return { ok: false, slide: null, error: windowsCheck.error };
  const weight = cleanSponsorWeight(raw.weight);

  const rawId = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (rawId && (!SLIDE_ID_RE.test(rawId) || Object.prototype.hasOwnProperty.call(Object.prototype, rawId))) {
    return { ok: false, error: 'Invalid Slide ID' };
  }
  const id = rawId || `slide-${index + 1}-${Date.now().toString(36)}`;

  return {
    ok: true,
    error: '',
    slide: {
      id,
      title,
      subtitle,
      category,
      image_url: imgCheck.value,
      ...(video ? { video_url: video } : {}),
      ...(transition !== 'slide' ? { transition } : {}),
      start_date: startCheck.value,
      end_date: endCheck.value,
      duration_seconds: durationSeconds,
      active: raw.active !== false,
      schedule_mode: scheduleMode,
      ...(sponsorName ? { sponsor_name: sponsorName } : {}),
      ...(couponCheck.value ? { coupon_url: couponCheck.value } : {}),
      ...(startsAtCheck.value ? { starts_at: startsAtCheck.value } : {}),
      ...(endsAtCheck.value ? { ends_at: endsAtCheck.value } : {}),
      ...(raw.impressions !== undefined || impressions > 0 ? { impressions } : {}),
      ...(weight !== SPONSOR_WEIGHT_DEFAULT ? { weight } : {}),
      ...(windowsCheck.windows.length ? { time_windows: windowsCheck.windows } : {}),
    },
  };
}

/** Validate and normalize a venue's slide array. Returns { ok, slides, error }. */
export function sanitizeDisplaySlides(list) {
  if (!Array.isArray(list)) {
    return { ok: false, slides: [], error: 'Slides Must Be A List' };
  }
  if (list.length > MAX_DISPLAY_SLIDES) {
    return { ok: false, slides: [], error: `At Most ${MAX_DISPLAY_SLIDES} Custom Slides Allowed` };
  }
  const slides = [];
  for (let i = 0; i < list.length; i += 1) {
    const res = sanitizeDisplaySlide(list[i], i);
    if (!res.ok) return { ok: false, slides: [], error: res.error };
    if (slides.some(item => item.id === res.slide.id)) return { ok: false, slides: [], error: 'Duplicate Slide ID' };
    slides.push(res.slide);
  }
  return { ok: true, slides, error: '' };
}

/** Format a Date (or ISO date string) as YYYY-MM-DD in local wall time. */
export function localDateKey(nowDate = new Date()) {
  if (typeof nowDate === 'string' && ISO_DATE_RE.test(nowDate.trim().slice(0, 10))) {
    return nowDate.trim().slice(0, 10);
  }
  const d = nowDate instanceof Date ? nowDate : new Date(nowDate);
  if (Number.isNaN(d.getTime())) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** True when slide is active and within its configured start_date..end_date inclusive. */
export function isSlideInDateRange(slide, nowDate = new Date()) {
  if (!slide || typeof slide !== 'object') return false;
  if (slide.active === false) return false;
  const today = localDateKey(nowDate);
  if (!today) return true;
  if (slide.start_date && ISO_DATE_RE.test(slide.start_date) && today < slide.start_date) {
    return false;
  }
  if (slide.end_date && ISO_DATE_RE.test(slide.end_date) && today > slide.end_date) {
    return false;
  }
  return true;
}

/** Return only active, in-date custom slides. */
export function filterActiveSlides(slides, nowDate = new Date()) {
  if (!Array.isArray(slides)) return [];
  return slides.filter((s) => isSlideInDateRange(s, nowDate));
}

/**
 * Filter active slides honoring optional sponsor scheduling windows
 * (`starts_at` / `ends_at`) and break/idle gating (`schedule_mode`).
 */
export function filterEligibleSponsorSlides(
  slides,
  { now = new Date(), isTournamentBreak = false, isIdle = false } = {}
) {
  if (!Array.isArray(slides)) return [];
  const nowDate = now instanceof Date ? now : new Date(now);
  const nowMs = Number.isNaN(nowDate.getTime()) ? Date.now() : nowDate.getTime();
  return slides.filter((slide) => {
    if (!isSlideInDateRange(slide, nowDate)) return false;
    if (slide.starts_at) {
      const sMs = Date.parse(slide.starts_at);
      if (Number.isFinite(sMs) && nowMs < sMs) return false;
    }
    if (slide.ends_at) {
      const eMs = Date.parse(slide.ends_at);
      if (Number.isFinite(eMs) && nowMs > eMs) return false;
    }
    if (!inSponsorWindows(slide, nowDate)) return false;
    const mode = String(slide.schedule_mode || 'always').trim().toLowerCase();
    if (mode === 'tournament_break') return Boolean(isTournamentBreak);
    if (mode === 'idle_only') return Boolean(isIdle);
    return true;
  });
}

// Schedule only the next real change, including during a Wi-Fi outage.
export function nextSlideBoundary(slides, now = new Date()) {
  let next = Infinity;
  const consider = ms => { if (ms > now.getTime()) next = Math.min(next, ms); };
  for (const slide of slides || []) {
    if (!slide || slide.active === false) continue;
    if (slide.starts_at) consider(Date.parse(slide.starts_at));
    if (slide.ends_at) consider(Date.parse(slide.ends_at) + 1);
    if (slide.start_date) consider(Date.parse(slide.start_date + 'T00:00:00'));
    if (slide.end_date) {
      const after = new Date(slide.end_date + 'T00:00:00');
      consider(after.setDate(after.getDate() + 1));
    }
    for (const window of Array.isArray(slide.time_windows) ? slide.time_windows : []) {
      for (const time of [window?.start, window?.end]) {
        if (!/^\d{2}:\d{2}$/.test(time)) continue;
        const boundary = new Date(localDateKey(now) + 'T' + time + ':00');
        if (boundary <= now) boundary.setDate(boundary.getDate() + 1);
        consider(boundary.getTime());
      }
    }
  }
  return next;
}

export function slideCategoryLabel(category) {
  return SLIDE_CATEGORIES.find((c) => c.value === category)?.label || 'Venue Flyer';
}

export function slideScheduleModeLabel(mode) {
  const key = String(mode || 'always').trim().toLowerCase();
  return SLIDE_SCHEDULE_MODES.find((m) => m.value === key)?.label || 'Always Rotate';
}

const SLIDE_ID_RE = /^[a-zA-Z0-9._:-]{1,64}$/;
const MAX_IMPRESSION_KEYS = 40;

/**
 * Sanitize a per-heartbeat sponsor slide impression delta map `{ [slideId]: count }`.
 */
export function sanitizeSlideImpressions(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = {};
  let keys = 0;
  for (const [k, v] of Object.entries(raw)) {
    if (keys >= MAX_IMPRESSION_KEYS) break;
    const id = String(k || '').trim();
    const count = Number(v);
    if (!SLIDE_ID_RE.test(id) || !Number.isInteger(count) || count < 1 || count > 1000) continue;
    out[id] = count;
    keys += 1;
  }
  return keys > 0 ? out : null;
}

/** Merge new slide impression deltas into a display's stored counters (bounded to 40 keys). */
export function mergeSlideImpressions(existing, delta) {
  const base = existing && typeof existing === 'object' && !Array.isArray(existing) ? existing : {};
  const out = {};
  for (const [k, v] of Object.entries(base)) {
    if (!SLIDE_ID_RE.test(k)) continue;
    const n = Number(v);
    if (Number.isFinite(n) && n > 0) out[k] = Math.min(10_000_000, Math.round(n));
  }
  if (delta && typeof delta === 'object') {
    for (const [k, v] of Object.entries(delta)) {
      if (!SLIDE_ID_RE.test(k)) continue;
      const inc = Number(v);
      if (!Number.isInteger(inc) || inc < 1 || inc > 1000) continue;
      out[k] = Math.min(10_000_000, (out[k] || 0) + inc);
    }
  }
  const entries = Object.entries(out).slice(-MAX_IMPRESSION_KEYS);
  return Object.fromEntries(entries);
}

const MAX_DAILY_BUCKETS = 60;
const ZONE_KEY_RE = /^[a-z0-9_-]{1,32}$/;

/** Merge slide impression deltas into a rolling daily map `{ [YYYY-MM-DD]: { [slideId]: count } }`. */
export function mergeDailySlideImpressions(existing, delta, dateKey = localDateKey(new Date()), maxDays = MAX_DAILY_BUCKETS) {
  const base = existing && typeof existing === 'object' && !Array.isArray(existing) ? existing : {};
  const out = {};
  for (const [day, map] of Object.entries(base)) {
    if (!ISO_DATE_RE.test(day) || !map || typeof map !== 'object' || Array.isArray(map)) continue;
    const cleaned = mergeSlideImpressions(map, null);
    if (Object.keys(cleaned).length > 0) out[day] = cleaned;
  }
  const cleanDay = ISO_DATE_RE.test(String(dateKey || '').trim()) ? String(dateKey).trim() : localDateKey(new Date());
  if (cleanDay && delta && typeof delta === 'object') {
    const mergedDay = mergeSlideImpressions(out[cleanDay], delta);
    if (Object.keys(mergedDay).length > 0) out[cleanDay] = mergedDay;
  }
  const sortedDays = Object.keys(out).sort().slice(-Math.max(1, Math.min(MAX_DAILY_BUCKETS, Number(maxDays) || MAX_DAILY_BUCKETS)));
  const bounded = {};
  for (const d of sortedDays) bounded[d] = out[d];
  return bounded;
}

/** Merge slide impression deltas into a per-zone map `{ [zone]: { [slideId]: count } }`. */
export function mergeZoneSlideImpressions(existing, delta, zoneRaw = 'unassigned') {
  const base = existing && typeof existing === 'object' && !Array.isArray(existing) ? existing : {};
  const out = {};
  for (const [z, map] of Object.entries(base)) {
    const cleanZ = String(z || '').trim().toLowerCase();
    if (!ZONE_KEY_RE.test(cleanZ) || !map || typeof map !== 'object' || Array.isArray(map)) continue;
    const cleaned = mergeSlideImpressions(map, null);
    if (Object.keys(cleaned).length > 0) out[cleanZ] = cleaned;
  }
  const zoneKey = String(zoneRaw || 'unassigned').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 32) || 'unassigned';
  if (delta && typeof delta === 'object') {
    const mergedZone = mergeSlideImpressions(out[zoneKey], delta);
    if (Object.keys(mergedZone).length > 0) out[zoneKey] = mergedZone;
  }
  return out;
}

/** Sum impressions per slide across the last `days` calendar days from a daily bucket map. */
export function sumRecentDailyImpressions(dailyMap, days = 7, nowDate = new Date()) {
  const out = {};
  if (!dailyMap || typeof dailyMap !== 'object') return out;
  const now = nowDate instanceof Date ? nowDate : new Date(nowDate);
  const cutoffDate = new Date(now.getTime() - Math.max(0, (Number(days) || 7) - 1) * 86400000);
  const cutoffKey = localDateKey(cutoffDate);
  for (const [day, map] of Object.entries(dailyMap)) {
    if (!ISO_DATE_RE.test(day) || (cutoffKey && day < cutoffKey) || !map || typeof map !== 'object') continue;
    for (const [sid, val] of Object.entries(map)) {
      const n = Number(val);
      if (Number.isFinite(n) && n > 0) {
        out[sid] = (out[sid] || 0) + Math.round(n);
      }
    }
  }
  return out;
}

function escapeCsvCell(raw) {
  const s = String(raw ?? '');
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/**
 * Build a formula-injection-safe Proof-of-Play CSV report for venue flyers and
 * sponsor slides with aggregated TV impressions, optional 7-day totals, and zone splits.
 */
export function buildSlideProofOfPlayCsv(slides = [], impressionsBySlide = {}, analytics = null) {
  const hasAnalytics = Boolean(analytics && typeof analytics === 'object');
  const last7d = hasAnalytics && analytics.last7dBySlide && typeof analytics.last7dBySlide === 'object'
    ? analytics.last7dBySlide
    : null;
  const byZone = hasAnalytics && analytics.impressionsByZone && typeof analytics.impressionsByZone === 'object'
    ? analytics.impressionsByZone
    : null;
  const header = hasAnalytics
    ? ['Slide ID', 'Title', 'Category', 'Active', 'Start Date', 'End Date', 'Duration (Sec)', 'Verified Impressions', 'Last 7 Days', 'Zones']
    : ['Slide ID', 'Title', 'Category', 'Active', 'Start Date', 'End Date', 'Duration (Sec)', 'Verified Impressions'];
  const rows = [header.join(',')];
  const counts = impressionsBySlide && typeof impressionsBySlide === 'object' ? impressionsBySlide : {};
  for (const s of Array.isArray(slides) ? slides : []) {
    const id = String(s?.id || '');
    const count = Math.max(0, Math.round(Number(counts[id]) || 0));
    const cols = [
      escapeCsvCell(id),
      escapeCsvCell(s?.title || ''),
      escapeCsvCell(slideCategoryLabel(s?.category)),
      escapeCsvCell(s?.active === false ? 'Paused' : 'Active'),
      escapeCsvCell(s?.start_date || ''),
      escapeCsvCell(s?.end_date || ''),
      escapeCsvCell(Number(s?.duration_seconds) || DEFAULT_SLIDE_DURATION_SEC),
      escapeCsvCell(count),
    ];
    if (hasAnalytics) {
      const weekCount = Math.max(0, Math.round(Number(last7d?.[id]) || 0));
      const zoneParts = [];
      if (byZone) {
        for (const [z, zMap] of Object.entries(byZone)) {
          const zVal = Math.round(Number(zMap?.[id]) || 0);
          if (zVal > 0) zoneParts.push(`${z}:${zVal}`);
        }
      }
      cols.push(escapeCsvCell(weekCount));
      cols.push(escapeCsvCell(zoneParts.join(' | ')));
    }
    rows.push(cols.join(','));
  }
  return rows.join('\n');
}

export default {
  MAX_DISPLAY_SLIDES,
  MAX_SLIDE_DATA_URL_BYTES,
  MIN_SLIDE_DURATION_SEC,
  MAX_SLIDE_DURATION_SEC,
  DEFAULT_SLIDE_DURATION_SEC,
  SLIDE_CATEGORIES,
  SLIDE_SCHEDULE_MODES,
  estimateDataUrlBytes,
  validateSlideImageUrl,
  validateCouponUrl,
  sanitizeSlideImpressions,
  mergeSlideImpressions,
  mergeDailySlideImpressions,
  mergeZoneSlideImpressions,
  sumRecentDailyImpressions,
  buildSlideProofOfPlayCsv,
  sanitizeDisplaySlide,
  sanitizeDisplaySlides,
  localDateKey,
  isSlideInDateRange,
  filterActiveSlides,
  filterEligibleSponsorSlides,
  slideCategoryLabel,
  slideScheduleModeLabel,
};
