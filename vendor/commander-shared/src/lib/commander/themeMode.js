/**
 * Shared Club Commander & World Hub Appearance Theme Engine (Dark / Light / Auto).
 *
 * Keeps Dark Mode as the untouched default while enabling instant Light Mode
 * toggling across hamburger menus, sign-up, room settings, Command Palette,
 * kiosks, TVs, and player-facing screens with cross-subdomain (.smarter.poker)
 * cookie + localStorage (smarter-poker-theme) sync and zero-FOUC boot.
 */

export const THEME_STORAGE_KEY = 'smarter-poker-theme';
export const THEME_COOKIE_NAME = 'sp_theme';
export const VENUE_THEME_CACHE_KEY = 'commander_venue_theme';
export const THEME_CHANGE_EVENT = 'commander:theme-change';
export const THEME_MODES = Object.freeze(['dark', 'light', 'auto']);

export const THEME_META_COLORS = Object.freeze({
  dark: '#040D18',
  light: '#E6EDF5',
});

const HH_MM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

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
  return {
    default_theme: normalizeThemeChoice(src.default_theme),
    kiosk_theme: normalizeOverrideTheme(src.kiosk_theme, 'follow'),
    display_theme: normalizeOverrideTheme(src.display_theme, 'dark'),
    auto_schedule: normalizeAutoSchedule(src.auto_schedule),
  };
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
  if (p === '/commander/kiosk') return 'kiosk';
  if (
    p === '/commander/lobby'
    || p === '/commander/my-promos'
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
  nowDate = new Date(),
  timeZone = null,
} = {}) {
  if (urlThemeOverride === 'light' || urlThemeOverride === 'dark') {
    return urlThemeOverride;
  }

  const venue = venueConfig ? normalizeVenueThemeConfig(venueConfig) : null;

  if (routeKind === 'tv') {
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

export function readThemeCookie() {
  if (typeof document === 'undefined' || typeof document.cookie !== 'string') return null;
  const parts = document.cookie.split(';');
  for (const rawPart of parts) {
    const idx = rawPart.indexOf('=');
    if (idx < 0) continue;
    const key = rawPart.slice(0, idx).trim();
    if (key === THEME_COOKIE_NAME) {
      const val = decodeURIComponent(rawPart.slice(idx + 1).trim()).toLowerCase();
      if (val === 'dark' || val === 'light' || val === 'auto') return val;
    }
  }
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
    document.cookie = attrs.join('; ');
  } catch { /* cookie write blocked */ }
}

export function readStoredThemeMode() {
  try {
    if (typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem(THEME_STORAGE_KEY);
      if (saved === 'dark' || saved === 'light' || saved === 'auto') return saved;
    }
  } catch { /* storage unavailable */ }
  return readThemeCookie();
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
  return normalized;
}

export function readCachedVenueTheme() {
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(VENUE_THEME_CACHE_KEY);
      if (raw) return normalizeVenueThemeConfig(JSON.parse(raw));
    }
  } catch { /* ignore */ }
  return null;
}

export function writeCachedVenueTheme(config) {
  const normalized = normalizeVenueThemeConfig(config);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(VENUE_THEME_CACHE_KEY, JSON.stringify(normalized));
    }
  } catch { /* ignore */ }
  try {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(THEME_CHANGE_EVENT, { detail: { venueConfig: normalized } }));
    }
  } catch { /* ignore */ }
  return normalized;
}

export function detectOsPrefersLight() {
  try {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      return window.matchMedia('(prefers-color-scheme: light)').matches;
    }
  } catch { /* ignore */ }
  return false;
}

export function applyThemeToDocument(effectiveTheme, mode = null) {
  if (typeof document === 'undefined') return 'dark';
  const theme = normalizeThemeChoice(effectiveTheme);
  const root = document.documentElement;
  root.dataset.sdTheme = theme;
  if (mode) root.dataset.sdThemeMode = normalizeThemeMode(mode);
  root.style.colorScheme = theme;
  try {
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', THEME_META_COLORS[theme]);
  } catch { /* ignore */ }
  return theme;
}

export function syncCurrentDocumentTheme({ pathname = null, venueConfig = null, timeZone = null } = {}) {
  if (typeof window === 'undefined') return 'dark';
  const path = pathname || window.location.pathname || '';
  const routeKind = classifyThemeRoute(path);
  let urlOverride = null;
  try {
    const q = new URLSearchParams(window.location.search).get('theme');
    if (q === 'light' || q === 'dark') urlOverride = q;
  } catch { /* ignore */ }
  const mode = readStoredThemeMode();
  const venue = venueConfig || readCachedVenueTheme();
  const osPrefersLight = detectOsPrefersLight();
  const effective = resolveEffectiveTheme({
    mode,
    venueConfig: venue,
    osPrefersLight,
    routeKind,
    urlThemeOverride: urlOverride,
    timeZone,
  });
  return applyThemeToDocument(effective, mode || effective);
}

/**
 * Compact synchronous pre-paint script for Next.js _document.js so SSR HTML
 * paints directly in Light or Dark Mode with zero flash of wrong theme.
 */
export function buildThemeBootScript() {
  return `(function(){try{var p=location.pathname||"";var tv=p.indexOf("/commander/displays/")===0||/\\/commander\\/tournaments\\/[^/]+\\/(?:clock|seating|structure)-display$/.test(p);var pub=p==="/commander/lobby"||p==="/commander/my-promos"||p.indexOf("/commander/check-in/")===0||p.indexOf("/commander/waitlist/status/")===0||/\\/commander\\/tournaments\\/[^/]+\\/public$/.test(p);var kiosk=p==="/commander/kiosk";var q=new URLSearchParams(location.search).get("theme");var m=null;try{m=localStorage.getItem("${THEME_STORAGE_KEY}");}catch(e){}if(m!=="light"&&m!=="dark"&&m!=="auto"){var c=document.cookie.match(/(?:^|;\\s*)${THEME_COOKIE_NAME}=(light|dark|auto)(?:;|$)/);if(c)m=c[1];}var v=null;try{var vr=localStorage.getItem("${VENUE_THEME_CACHE_KEY}");if(vr)v=JSON.parse(vr);}catch(e){}var os=false;try{os=window.matchMedia&&window.matchMedia("(prefers-color-scheme: light)").matches;}catch(e){}var t="dark";if(q==="light"||q==="dark"){t=q;}else if(tv){t=v&&v.display_theme==="light"?"light":(v&&v.display_theme==="follow"?(m==="light"||m==="dark"?m:(m==="auto"?(os?"light":"dark"):(v.default_theme==="light"?"light":"dark"))):"dark");}else if(kiosk&&v&&(v.kiosk_theme==="light"||v.kiosk_theme==="dark")){t=v.kiosk_theme;}else if(pub){t=m==="light"||m==="dark"?m:(os?"light":(v&&v.default_theme==="light"?"light":"dark"));}else if(m==="light"||m==="dark"){t=m;}else if(m==="auto"){t=os?"light":"dark";}else if(v&&v.default_theme==="light"){t="light";}var r=document.documentElement;r.dataset.sdTheme=t;r.dataset.sdThemeMode=m||t;r.style.colorScheme=t;var mt=document.querySelector('meta[name="theme-color"]');if(mt)mt.setAttribute("content",t==="light"?"${THEME_META_COLORS.light}":"${THEME_META_COLORS.dark}");}catch(e){}})();`;
}
