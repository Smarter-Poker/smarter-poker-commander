/**
 * Shared Club Commander & World Hub Appearance Theme Engine (Dark / Light / Auto).
 *
 * Keeps Dark Mode as the untouched default while enabling instant Light Mode
 * toggling across hamburger menus, sign-up, room settings, Command Palette,
 * Quick-Jump, kiosks, TVs, and player-facing screens with cross-subdomain
 * (.smarter.poker) cookie + localStorage + BroadcastChannel sync, per-TV
 * hardware overrides, High Contrast, overnight Low-Glare Night Shift dimming,
 * ?theme=reset recovery, and zero-FOUC boot.
 */

export const THEME_STORAGE_KEY = 'smarter-poker-theme';
export const THEME_COOKIE_NAME = 'sp_theme';
export const VENUE_THEME_CACHE_KEY = 'commander_venue_theme';
export const HIGH_CONTRAST_STORAGE_KEY = 'cmd_high_contrast';
export const NIGHT_DIM_STORAGE_KEY = 'cmd_night_dim';
export const TV_THEME_OVERRIDE_KEY = 'commander_tv_theme_override';
export const THEME_CHANGE_EVENT = 'commander:theme-change';
export const THEME_BROADCAST_CHANNEL = 'sp-commander-theme';
export const THEME_MODES = Object.freeze(['dark', 'light', 'auto']);

export const THEME_META_COLORS = Object.freeze({
  dark: '#040D18',
  light: '#E6EDF5',
});

const HH_MM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
let transitionTimerId = null;

export function normalizeThemeMode(raw) {
  const v = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (v === 'light' || v === 'dark' || v === 'auto') return v;
  return 'dark';
}

export function normalizeThemeChoice(raw) {
  const v = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return v === 'light' ? 'light' : 'dark';
}

export function normalizeOverrideTheme(raw, fallback = 'follow') {
  const v = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (v === 'light' || v === 'dark' || v === 'follow') return v;
  return fallback;
}

export function normalizeAutoSchedule(raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  return {
    enabled: s.enabled === true,
    light_start: HH_MM_RE.test(String(s.light_start || '')) ? String(s.light_start) : '07:00',
    dark_start: HH_MM_RE.test(String(s.dark_start || '')) ? String(s.dark_start) : '18:00',
  };
}

export function normalizeVenueThemeConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const out = {
    default_theme: normalizeThemeChoice(src.default_theme),
    kiosk_theme: normalizeOverrideTheme(src.kiosk_theme, 'follow'),
    display_theme: normalizeOverrideTheme(src.display_theme, 'dark'),
    auto_schedule: normalizeAutoSchedule(src.auto_schedule),
  };
  if (src.night_dim === true) {
    out.night_dim = true;
  }
  return out;
}

function parseMinutes(hhmm) {
  const [h, m] = String(hhmm).split(':').map(Number);
  return (h * 60) + m;
}

function currentMinutesInZone(nowDate, timeZone) {
  const d = nowDate instanceof Date ? nowDate : new Date();
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      ...(timeZone ? { timeZone } : {}),
    }).formatToParts(d);
    const h = Number(parts.find((p) => p.type === 'hour')?.value ?? d.getHours());
    const m = Number(parts.find((p) => p.type === 'minute')?.value ?? d.getMinutes());
    return ((h % 24) * 60) + (m % 60);
  } catch {
    return (d.getHours() * 60) + d.getMinutes();
  }
}

export function isWithinLightSchedule(schedule, nowDate = new Date(), timeZone = null) {
  const norm = normalizeAutoSchedule(schedule);
  if (!norm.enabled) return false;
  const start = parseMinutes(norm.light_start);
  const end = parseMinutes(norm.dark_start);
  const now = currentMinutesInZone(nowDate, timeZone);
  if (start === end) return false;
  if (start < end) return now >= start && now < end;
  return now >= start || now < end;
}

export function describeAutoScheduleStatus(venueConfig, nowDate = new Date(), timeZone = null) {
  const venue = normalizeVenueThemeConfig(venueConfig);
  const tz = normalizeTimeZone(timeZone) || normalizeTimeZone(venueConfig?.time_zone) || 'America/Chicago';
  const sched = venue.auto_schedule;
  if (!sched.enabled) {
    return {
      enabled: false,
      effectiveNow: venue.default_theme,
      timeZone: tz,
      lightStart: sched.light_start,
      darkStart: sched.dark_start,
      nextSwitchTheme: null,
      nextSwitchTime: null,
    };
  }
  const isLightNow = isWithinLightSchedule(sched, nowDate, tz);
  return {
    enabled: true,
    effectiveNow: isLightNow ? 'light' : 'dark',
    timeZone: tz,
    lightStart: sched.light_start,
    darkStart: sched.dark_start,
    nextSwitchTheme: isLightNow ? 'dark' : 'light',
    nextSwitchTime: isLightNow ? sched.dark_start : sched.light_start,
  };
}

export const THEME_COOKIE_RESET_VALUE = 'reset';
export const THEME_COOKIE_RESET_MAX_AGE = 86400;

export function classifyThemeRoute(pathname) {
  const p = String(pathname || '');
  if (
    p.startsWith('/commander/displays/')
    || p === '/commander/tournaments/[id]/clock-display'
    || p === '/commander/tournaments/[id]/seating-display'
    || p === '/commander/tournaments/[id]/structure-display'
    || /^\/commander\/tournaments\/[^/]+\/(?:clock|seating|structure)-display$/.test(p)
  ) {
    return 'tv';
  }
  if (p === '/commander/kiosk' || p === '/commander/desk-display') return 'kiosk';
  if (
    p === '/commander/lobby'
    || p === '/commander/my-promos'
    || p === '/commander/verify-receipt'
    || p === '/commander/prefill'
    || p.startsWith('/commander/check-in/')
    || p.startsWith('/commander/waitlist/status/')
    || p === '/commander/tournaments/[id]/public'
    || /^\/commander\/tournaments\/[^/]+\/public$/.test(p)
  ) {
    return 'public';
  }
  return 'staff';
}

export function resolveEffectiveTheme({
  mode = null,
  venueConfig = null,
  osPrefersLight = false,
  routeKind = 'staff',
  urlThemeOverride = null,
  tvDeviceOverride = null,
  nowDate = new Date(),
  timeZone = null,
} = {}) {
  if (urlThemeOverride === 'light' || urlThemeOverride === 'dark') {
    return urlThemeOverride;
  }

  const venue = venueConfig ? normalizeVenueThemeConfig(venueConfig) : null;

  if (routeKind === 'tv') {
    if (tvDeviceOverride === 'light' || tvDeviceOverride === 'dark') {
      return tvDeviceOverride;
    }
    if (venue?.display_theme === 'light') return 'light';
    if (venue?.display_theme === 'dark' || !venue) return 'dark';
    // display_theme === 'follow' falls through to room/mode logic below
  }

  if (routeKind === 'kiosk') {
    if (venue?.kiosk_theme === 'light' || venue?.kiosk_theme === 'dark') {
      return venue.kiosk_theme;
    }
  }

  if (routeKind === 'public') {
    if (mode === 'light' || mode === 'dark') return mode;
    if (osPrefersLight === true) return 'light';
    return venue?.default_theme || 'dark';
  }

  if (mode === 'light' || mode === 'dark') {
    return mode;
  }

  if (mode === 'auto') {
    if (venue?.auto_schedule?.enabled) {
      return isWithinLightSchedule(venue.auto_schedule, nowDate, timeZone) ? 'light' : 'dark';
    }
    return osPrefersLight === true ? 'light' : 'dark';
  }

  // No explicit user/device mode saved yet: follow venue schedule or venue default.
  if (venue?.auto_schedule?.enabled) {
    return isWithinLightSchedule(venue.auto_schedule, nowDate, timeZone) ? 'light' : 'dark';
  }
  return venue?.default_theme || 'dark';
}

function postThemeBroadcast(detail) {
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const bc = new BroadcastChannel(THEME_BROADCAST_CHANNEL);
      bc.postMessage({ type: 'theme-updated', ...detail, ts: Date.now() });
      bc.close();
    }
  } catch { /* BroadcastChannel unavailable */ }
}

function readRawThemeCookie() {
  if (typeof document === 'undefined' || typeof document.cookie !== 'string') return null;
  const parts = document.cookie.split(';');
  let found = null;
  for (const rawPart of parts) {
    const idx = rawPart.indexOf('=');
    if (idx < 0) continue;
    const key = rawPart.slice(0, idx).trim();
    if (key === THEME_COOKIE_NAME) {
      let val = '';
      try {
        val = decodeURIComponent(rawPart.slice(idx + 1).trim()).toLowerCase();
      } catch {
        continue;
      }
      if (val === 'dark' || val === 'light' || val === 'auto' || val === THEME_COOKIE_RESET_VALUE) {
        found = val;
        if (val !== THEME_COOKIE_RESET_VALUE) return val;
      }
    }
  }
  return found;
}

export function readThemeCookie() {
  const raw = readRawThemeCookie();
  if (raw === 'dark' || raw === 'light' || raw === 'auto') return raw;
  return null;
}

export function writeThemeCookie(mode) {
  if (typeof document === 'undefined') return;
  const normalized = normalizeThemeMode(mode);
  const host = typeof window !== 'undefined' ? window.location.hostname : '';
  const isSmarterDomain = host === 'smarter.poker' || host.endsWith('.smarter.poker');
  const isHttps = typeof window !== 'undefined' && window.location.protocol === 'https:';
  const attrs = [
    `${THEME_COOKIE_NAME}=${encodeURIComponent(normalized)}`,
    'Path=/',
    'Max-Age=31536000',
    'SameSite=Lax',
  ];
  if (isSmarterDomain) attrs.push('Domain=.smarter.poker');
  if (isHttps) attrs.push('Secure');
  try {
    if (isSmarterDomain) {
      const expireHost = [`${THEME_COOKIE_NAME}=`, 'Path=/', 'Max-Age=0', 'SameSite=Lax'];
      if (isHttps) expireHost.push('Secure');
      document.cookie = expireHost.join('; ');
    }
    document.cookie = attrs.join('; ');
  } catch { /* cookie write blocked */ }
}

export function clearThemeCookie() {
  if (typeof document === 'undefined') return;
  const host = typeof window !== 'undefined' ? window.location.hostname : '';
  const isSmarterDomain = host === 'smarter.poker' || host.endsWith('.smarter.poker');
  const isHttps = typeof window !== 'undefined' && window.location.protocol === 'https:';
  const sentinel = [
    `${THEME_COOKIE_NAME}=${THEME_COOKIE_RESET_VALUE}`,
    'Path=/',
    `Max-Age=${THEME_COOKIE_RESET_MAX_AGE}`,
    'SameSite=Lax',
  ];
  if (isSmarterDomain) sentinel.push('Domain=.smarter.poker');
  if (isHttps) sentinel.push('Secure');
  try {
    // Expire any stale host-only cookie first so the cross-subdomain reset
    // sentinel is never shadowed, and so sibling subdomains purge stale localStorage.
    if (isSmarterDomain) {
      const expireHost = [`${THEME_COOKIE_NAME}=`, 'Path=/', 'Max-Age=0', 'SameSite=Lax'];
      if (isHttps) expireHost.push('Secure');
      document.cookie = expireHost.join('; ');
    }
    document.cookie = sentinel.join('; ');
  } catch { /* cookie write blocked */ }
}

export function normalizeTimeZone(raw) {
  if (typeof raw !== 'string') return null;
  const tz = raw.trim();
  if (!tz || tz.length > 64) return null;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return tz;
  } catch {
    return null;
  }
}

export function readStoredThemeMode() {
  // Check the cross-subdomain (.smarter.poker) cookie FIRST so toggling or
  // resetting on smarter.poker or commander.smarter.poker propagates cleanly in
  // both directions without being shadowed by stale origin-local localStorage.
  const rawCookie = readRawThemeCookie();
  if (rawCookie === THEME_COOKIE_RESET_VALUE) {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem(THEME_STORAGE_KEY);
      }
    } catch { /* storage unavailable */ }
    return null;
  }
  if (rawCookie) {
    try {
      if (typeof localStorage !== 'undefined' && localStorage.getItem(THEME_STORAGE_KEY) !== rawCookie) {
        localStorage.setItem(THEME_STORAGE_KEY, rawCookie);
      }
    } catch { /* storage unavailable */ }
    return rawCookie;
  }
  try {
    if (typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem(THEME_STORAGE_KEY);
      if (saved === 'dark' || saved === 'light' || saved === 'auto') return saved;
    }
  } catch { /* storage unavailable */ }
  return null;
}

export function hasExplicitThemeOverride() {
  return readStoredThemeMode() !== null;
}

export function writeStoredThemeMode(mode) {
  const normalized = normalizeThemeMode(mode);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(THEME_STORAGE_KEY, normalized);
    }
  } catch { /* storage unavailable */ }
  writeThemeCookie(normalized);
  try {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(THEME_CHANGE_EVENT, { detail: { mode: normalized } }));
    }
  } catch { /* no window */ }
  postThemeBroadcast({ mode: normalized });
  return normalized;
}

export function clearStoredThemeOverride() {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(THEME_STORAGE_KEY);
    }
  } catch { /* storage unavailable */ }
  clearThemeCookie();
  try {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(THEME_CHANGE_EVENT, { detail: { mode: null, reset: true } }));
    }
  } catch { /* no window */ }
  postThemeBroadcast({ mode: null, reset: true });
  return null;
}

export function readHighContrast() {
  try {
    if (typeof localStorage !== 'undefined') {
      return localStorage.getItem(HIGH_CONTRAST_STORAGE_KEY) === '1';
    }
  } catch { /* ignore */ }
  return false;
}

export function writeHighContrast(enabled) {
  const next = Boolean(enabled);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(HIGH_CONTRAST_STORAGE_KEY, next ? '1' : '0');
    }
  } catch { /* ignore */ }
  if (typeof document !== 'undefined') {
    if (next) document.documentElement.dataset.sdContrast = 'high';
    else delete document.documentElement.dataset.sdContrast;
  }
  try {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(THEME_CHANGE_EVENT, { detail: { highContrast: next } }));
    }
  } catch { /* no window */ }
  postThemeBroadcast({ highContrast: next });
  return next;
}

export function readNightDim() {
  try {
    if (typeof localStorage !== 'undefined') {
      return localStorage.getItem(NIGHT_DIM_STORAGE_KEY) === '1';
    }
  } catch { /* ignore */ }
  return false;
}

export function writeNightDim(enabled) {
  const next = Boolean(enabled);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(NIGHT_DIM_STORAGE_KEY, next ? '1' : '0');
    }
  } catch { /* ignore */ }
  try {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(THEME_CHANGE_EVENT, { detail: { nightDim: next } }));
    }
  } catch { /* no window */ }
  postThemeBroadcast({ nightDim: next });
  return next;
}

export function readTvThemeOverride() {
  try {
    if (typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem(TV_THEME_OVERRIDE_KEY);
      if (saved === 'light' || saved === 'dark') return saved;
    }
  } catch { /* ignore */ }
  return null;
}

export function writeTvThemeOverride(override) {
  const norm = normalizeOverrideTheme(override, 'follow');
  const stored = norm === 'light' || norm === 'dark' ? norm : null;
  try {
    if (typeof localStorage !== 'undefined') {
      if (stored) localStorage.setItem(TV_THEME_OVERRIDE_KEY, stored);
      else localStorage.removeItem(TV_THEME_OVERRIDE_KEY);
    }
  } catch { /* ignore */ }
  try {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(THEME_CHANGE_EVENT, { detail: { tvDeviceOverride: stored } }));
    }
  } catch { /* no window */ }
  postThemeBroadcast({ tvDeviceOverride: stored });
  return stored;
}

export function readCachedVenueTheme() {
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(VENUE_THEME_CACHE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        const normalized = normalizeVenueThemeConfig(parsed);
        const tz = normalizeTimeZone(parsed?.time_zone);
        return tz ? { ...normalized, time_zone: tz } : normalized;
      }
    }
  } catch { /* ignore */ }
  return null;
}

export function writeCachedVenueTheme(config, timeZone = null) {
  const normalized = normalizeVenueThemeConfig(config);
  const tz = normalizeTimeZone(timeZone !== null ? timeZone : config?.time_zone);
  const stored = tz ? { ...normalized, time_zone: tz } : normalized;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(VENUE_THEME_CACHE_KEY, JSON.stringify(stored));
    }
  } catch { /* ignore */ }
  try {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(THEME_CHANGE_EVENT, { detail: { venueConfig: stored } }));
    }
  } catch { /* ignore */ }
  postThemeBroadcast({ venueConfig: stored });
  return stored;
}

export function detectOsPrefersLight() {
  try {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      return window.matchMedia('(prefers-color-scheme: light)').matches;
    }
  } catch { /* ignore */ }
  return false;
}

export function triggerThemeTransition() {
  if (typeof document === 'undefined' || typeof window === 'undefined') return;
  try {
    if (typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return;
    }
  } catch { /* ignore */ }
  const root = document.documentElement;
  root.classList.add('sd-theme-transitioning');
  if (transitionTimerId) clearTimeout(transitionTimerId);
  transitionTimerId = setTimeout(() => {
    root.classList.remove('sd-theme-transitioning');
    transitionTimerId = null;
  }, 240);
}

export function applyThemeToDocument(effectiveTheme, mode = null, options = {}) {
  if (typeof document === 'undefined') return 'dark';
  const theme = normalizeThemeChoice(effectiveTheme);
  const root = document.documentElement;
  root.dataset.sdTheme = theme;
  if (mode) root.dataset.sdThemeMode = normalizeThemeMode(mode);
  root.style.colorScheme = theme;

  const highContrastActive = typeof options.highContrast === 'boolean'
    ? options.highContrast
    : root.dataset.sdContrast === 'high';
  if (typeof options.highContrast === 'boolean') {
    if (options.highContrast) root.dataset.sdContrast = 'high';
    else delete root.dataset.sdContrast;
  }

  // Daylight High-Contrast Boost always takes precedence over overnight
  // low-glare dimming so the two modes never fight each other.
  if (typeof options.nightDim === 'boolean') {
    if (theme === 'dark' && options.nightDim && !highContrastActive) root.dataset.sdNightDim = 'true';
    else delete root.dataset.sdNightDim;
  } else if (theme !== 'dark' || highContrastActive) {
    delete root.dataset.sdNightDim;
  }

  try {
    let meta = document.querySelector('meta[name="theme-color"]');
    if (!meta && document.head && typeof document.createElement === 'function') {
      meta = document.createElement('meta');
      meta.setAttribute('name', 'theme-color');
      document.head.appendChild(meta);
    }
    if (meta) meta.setAttribute('content', THEME_META_COLORS[theme]);
  } catch { /* ignore */ }
  return theme;
}

export function syncCurrentDocumentTheme({
  pathname = null,
  venueConfig = null,
  timeZone = null,
  tvDeviceOverride = undefined,
} = {}) {
  if (typeof window === 'undefined') return 'dark';
  const path = pathname || window.location.pathname || '';
  const routeKind = classifyThemeRoute(path);
  let urlOverride = null;
  try {
    const params = new URLSearchParams(window.location.search);
    const q = (params.get('theme') || '').trim().toLowerCase();
    if (q === 'reset') {
      clearStoredThemeOverride();
      params.delete('theme');
      const nextSearch = params.toString();
      const cleanUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash || ''}`;
      try { window.history.replaceState(null, '', cleanUrl); } catch { /* ignore */ }
    } else if (q === 'light' || q === 'dark') {
      urlOverride = q;
    }
  } catch { /* ignore */ }
  const mode = readStoredThemeMode();
  const venue = venueConfig || readCachedVenueTheme();
  const osPrefersLight = detectOsPrefersLight();
  const resolvedTimeZone = normalizeTimeZone(timeZone) || normalizeTimeZone(venue?.time_zone) || null;
  const resolvedTvOverride = tvDeviceOverride !== undefined ? tvDeviceOverride : readTvThemeOverride();
  const effective = resolveEffectiveTheme({
    mode,
    venueConfig: venue,
    osPrefersLight,
    routeKind,
    urlThemeOverride: urlOverride,
    tvDeviceOverride: resolvedTvOverride,
    timeZone: resolvedTimeZone,
  });
  const highContrastActive = readHighContrast();
  const nightDimActive = !highContrastActive && (readNightDim() || Boolean(venue?.night_dim === true));
  return applyThemeToDocument(effective, mode || effective, {
    highContrast: highContrastActive,
    nightDim: nightDimActive,
  });
}

export function getThemeDiagnosticsSnapshot(pathname = null) {
  const path = pathname || (typeof window !== 'undefined' ? window.location.pathname : '');
  const venue = readCachedVenueTheme();
  const storedOverride = readStoredThemeMode();
  const effectiveTheme = typeof document !== 'undefined'
    ? (document.documentElement?.dataset?.sdTheme || 'dark')
    : 'dark';
  const highContrast = readHighContrast();
  return {
    effectiveTheme,
    storedOverride,
    hasExplicitOverride: storedOverride !== null,
    highContrast,
    nightDim: !highContrast && (readNightDim() || Boolean(venue?.night_dim === true)),
    tvDeviceOverride: readTvThemeOverride(),
    venueDefault: venue?.default_theme || 'dark',
    displayTheme: venue?.display_theme || 'dark',
    autoScheduleEnabled: Boolean(venue?.auto_schedule?.enabled),
    timeZone: venue?.time_zone || null,
    routeKind: classifyThemeRoute(path),
  };
}

/**
 * Compact synchronous pre-paint script for Next.js _document.js so SSR HTML
 * paints directly in Light or Dark Mode with zero flash of wrong theme.
 *
 * Mirrors resolveEffectiveTheme() exactly (including ?theme=reset recovery,
 * cross-subdomain sp_theme=reset sentinel purging stale localStorage, cookie
 * precedence, per-TV hardware overrides, TV/kiosk/public route classification,
 * venue auto_schedule with room time_zone, pre-paint high-contrast boot, and
 * overnight night_dim glare reduction).
 */
export function buildThemeBootScript() {
  return `(function(){try{var p=location.pathname||"";var tv=p.indexOf("/commander/displays/")===0||/\\/commander\\/tournaments\\/[^/]+\\/(?:clock|seating|structure)-display$/.test(p);var pub=p==="/commander/lobby"||p==="/commander/my-promos"||p==="/commander/verify-receipt"||p==="/commander/prefill"||p.indexOf("/commander/check-in/")===0||p.indexOf("/commander/waitlist/status/")===0||/\\/commander\\/tournaments\\/[^/]+\\/public$/.test(p);var kiosk=p==="/commander/kiosk"||p==="/commander/desk-display";var sp=new URLSearchParams(location.search);var q=(sp.get("theme")||"").toLowerCase();if(q==="reset"){try{localStorage.removeItem("${THEME_STORAGE_KEY}");}catch(e){}try{var h=location.hostname||"",sd=h==="smarter.poker"||h.slice(-14)===".smarter.poker",sc=location.protocol==="https:"?"; Secure":"";if(sd)document.cookie="${THEME_COOKIE_NAME}=; Path=/; Max-Age=0; SameSite=Lax"+sc;document.cookie="${THEME_COOKIE_NAME}=${THEME_COOKIE_RESET_VALUE}; Path=/; Max-Age=${THEME_COOKIE_RESET_MAX_AGE}; SameSite=Lax"+(sd?"; Domain=.smarter.poker":"")+sc;}catch(e){}try{sp.delete("theme");var ns=sp.toString();history.replaceState(null,"",location.pathname+(ns?"?"+ns:"")+(location.hash||""));}catch(e){}q="";}var m=null,cr=false;var c=document.cookie.match(/(?:^|;\\s*)${THEME_COOKIE_NAME}=(light|dark|auto|${THEME_COOKIE_RESET_VALUE})(?:;|$)/);if(c){if(c[1]==="${THEME_COOKIE_RESET_VALUE}"){cr=true;try{localStorage.removeItem("${THEME_STORAGE_KEY}");}catch(e){}}else{m=c[1];try{if(localStorage.getItem("${THEME_STORAGE_KEY}")!==m)localStorage.setItem("${THEME_STORAGE_KEY}",m);}catch(e){}}}if(!m&&!cr){try{var ls=localStorage.getItem("${THEME_STORAGE_KEY}");if(ls==="light"||ls==="dark"||ls==="auto")m=ls;}catch(e){}}var v=null;try{var vr=localStorage.getItem("${VENUE_THEME_CACHE_KEY}");if(vr)v=JSON.parse(vr);}catch(e){}var tvO=null;try{var tr=localStorage.getItem("${TV_THEME_OVERRIDE_KEY}");if(tr==="light"||tr==="dark")tvO=tr;}catch(e){}var os=false;try{os=window.matchMedia&&window.matchMedia("(prefers-color-scheme: light)").matches;}catch(e){}var sch=null;if(v&&v.auto_schedule&&v.auto_schedule.enabled===true){var lsA=String(v.auto_schedule.light_start||"07:00").split(":"),dsA=String(v.auto_schedule.dark_start||"18:00").split(":");var st=(+lsA[0]*60)+(+lsA[1]||0),en=(+dsA[0]*60)+(+dsA[1]||0);if(st===en){sch=false;}else{var d=new Date(),hr=d.getHours(),mn=d.getMinutes();try{if(v.time_zone){var ps=new Intl.DateTimeFormat("en-US",{hour:"2-digit",minute:"2-digit",hourCycle:"h23",timeZone:v.time_zone}).formatToParts(d);for(var i=0;i<ps.length;i++){if(ps[i].type==="hour")hr=+ps[i].value;if(ps[i].type==="minute")mn=+ps[i].value;}}}catch(e){}var nw=((hr%24)*60)+(mn%60);sch=st<en?(nw>=st&&nw<en):(nw>=st||nw<en);}}var av=sch!==null?(sch?"light":"dark"):(os?"light":"dark");var uv=sch!==null?(sch?"light":"dark"):(v&&v.default_theme==="light"?"light":"dark");var t="dark";if(q==="light"||q==="dark"){t=q;}else if(tv){t=tvO?tvO:(v&&v.display_theme==="light"?"light":(v&&v.display_theme==="follow"?(m==="light"||m==="dark"?m:(m==="auto"?av:uv)):"dark"));}else if(kiosk&&v&&(v.kiosk_theme==="light"||v.kiosk_theme==="dark")){t=v.kiosk_theme;}else if(pub){t=m==="light"||m==="dark"?m:(os?"light":(v&&v.default_theme==="light"?"light":"dark"));}else if(m==="light"||m==="dark"){t=m;}else if(m==="auto"){t=av;}else{t=uv;}var r=document.documentElement;r.dataset.sdTheme=t;r.dataset.sdThemeMode=m||t;r.style.colorScheme=t;var hc=false;try{hc=localStorage.getItem("${HIGH_CONTRAST_STORAGE_KEY}")==="1";}catch(e){}if(hc){r.dataset.sdContrast="high";}else{delete r.dataset.sdContrast;}var nd=false;try{nd=localStorage.getItem("${NIGHT_DIM_STORAGE_KEY}")==="1"||Boolean(v&&v.night_dim===true);}catch(e){}if(t==="dark"&&nd&&!hc){r.dataset.sdNightDim="true";}else{delete r.dataset.sdNightDim;}var mt=document.querySelector('meta[name="theme-color"]');if(!mt&&document.head&&document.createElement){mt=document.createElement("meta");mt.setAttribute("name","theme-color");document.head.appendChild(mt);}if(mt)mt.setAttribute("content",t==="light"?"${THEME_META_COLORS.light}":"${THEME_META_COLORS.dark}");}catch(e){}})();`;
}
