/**
 * Runs the staff screen translator (src/lib/commander/staffTranslate.js) when
 * this device's staff language is Spanish. The menu's language row flips the
 * stored choice and fires an event; this listens and starts or stops.
 * A screen with no menu (a dealer tablet) can be set with ?lang=es or ?lang=en.
 *
 * Route-Scoped Spanish Chunks + Synchronous Pre-Warm Cache (P3-06 + P5-14):
 * Never bundles the monolithic dictionary. Loads `staff-es-common.json` (< 120 KB)
 * plus only the active route's domain chunk(s), supports full pre-warming via
 * `preloadStaffSpanishDict()` for synchronous frame-0 translation on mount,
 * and merges destination domain chunks seamlessly on client-side navigation.
 */
import { useEffect } from 'react';
import Router from 'next/router';
import { STAFF_LANG_KEY, STAFF_LANG_EVENT, readStaffLang, startStaffTranslator } from '../../../lib/commander/staffTranslate';

export const SPANISH_CHUNK_DOMAINS = Object.freeze(['common', 'dealer', 'cashier', 'td', 'reports']);

const DEALER_ROUTE_PREFIXES = [
  '/commander/dealer',
  '/commander/dealers',
  '/commander/dealer-rotation',
  '/commander/dealer-portal',
  '/commander/tablet',
  '/commander/table-tablets',
  '/commander/table-assignments',
  '/commander/table-vibes',
  '/commander/table/',
  '/commander/tables',
  '/commander/floor',
  '/commander/waitlist',
  '/commander/poker-room',
  '/commander/must-move',
];

const CASHIER_ROUTE_PREFIXES = [
  '/commander/cashier',
  '/commander/time-billing',
  '/commander/comps',
  '/commander/sar-vault',
  '/commander/arena-ledger',
  '/commander/membership-plans',
];

const TD_ROUTE_PREFIXES = [
  '/commander/td',
  '/commander/tournament',
  '/commander/tournaments',
  '/commander/leagues',
  '/commander/freerolls',
  '/commander/clock-setup',
  '/commander/leaderboard-builder',
];

const REPORTS_ROUTE_PREFIXES = [
  '/commander/settings',
  '/commander/exports',
  '/commander/downloads',
  '/commander/reputation',
  '/commander/reports',
  '/commander/analytics',
  '/commander/system-info',
  '/commander/activity',
  '/commander/churn-prediction',
  '/commander/close-day',
  '/commander/responsible-gaming',
  '/commander/marketplace',
  '/commander/docs',
  '/commander/admin',
  '/commander/install',
  '/commander/print-station',
  '/commander/qr-code',
  '/commander/displays',
  '/commander/streaming',
  '/commander/room-presets',
  '/commander/notifications',
  '/commander/announcements',
  '/commander/incidents',
  '/commander/staff',
  '/commander/time-clock',
  '/commander/schedule',
  '/commander/shift-handoff',
  '/commander/members',
  '/commander/member-import',
  '/commander/promotions',
  '/commander/high-hands',
  '/commander/game-types',
  '/commander/enterprise',
  '/commander/corporate-events',
  '/commander/corporate-wallboard',
  '/commander/kds',
  '/commander/switchover',
];

function matchesRoutePrefix(cleanPath, prefix) {
  if (prefix.endsWith('/')) {
    return cleanPath.startsWith(prefix) || cleanPath === prefix.slice(0, -1);
  }
  return (
    cleanPath === prefix
    || cleanPath.startsWith(`${prefix}/`)
    || cleanPath.startsWith(`${prefix}-`)
  );
}

/**
 * Deterministically resolves which Spanish chunk domain(s) to load for a pathname.
 * Always includes `'common'` first.
 */
export function resolveSpanishDomainsForPath(pathname) {
  const raw = String(pathname || '').split(/[?#]/)[0].trim();
  const clean = raw.length > 1 ? raw.replace(/\/+$/, '') : raw;
  const domains = new Set(['common']);

  if (!clean || clean === '/' || clean === '/commander' || clean === '/commander/dashboard') {
    for (const d of SPANISH_CHUNK_DOMAINS) domains.add(d);
    return Array.from(domains);
  }

  if (DEALER_ROUTE_PREFIXES.some((p) => matchesRoutePrefix(clean, p))) {
    domains.add('dealer');
  }
  if (CASHIER_ROUTE_PREFIXES.some((p) => matchesRoutePrefix(clean, p))) {
    domains.add('cashier');
  }
  if (TD_ROUTE_PREFIXES.some((p) => matchesRoutePrefix(clean, p))) {
    domains.add('td');
  }
  if (REPORTS_ROUTE_PREFIXES.some((p) => matchesRoutePrefix(clean, p))) {
    domains.add('reports');
  }

  // Fallback for any unmapped /commander/* route: merge all 5 route chunks on demand
  if (domains.size === 1) {
    for (const d of SPANISH_CHUNK_DOMAINS) domains.add(d);
  }

  return Array.from(domains);
}

const chunkPromises = new Map();
const mergedSpanishDict = {};
const loadedDomainSet = new Set();
let cachedFullDict = null;
let fullPreloadPromise = null;

export function loadSpanishDomainChunk(domain) {
  if (chunkPromises.has(domain)) {
    return chunkPromises.get(domain);
  }
  let loader;
  switch (domain) {
    case 'common':
      loader = import('../../../lib/commander/i18n/chunks/staff-es-common.json');
      break;
    case 'dealer':
      loader = import('../../../lib/commander/i18n/chunks/staff-es-dealer.json');
      break;
    case 'cashier':
      loader = import('../../../lib/commander/i18n/chunks/staff-es-cashier.json');
      break;
    case 'td':
      loader = import('../../../lib/commander/i18n/chunks/staff-es-td.json');
      break;
    case 'reports':
      loader = import('../../../lib/commander/i18n/chunks/staff-es-reports.json');
      break;
    default:
      return Promise.resolve({});
  }
  const promise = loader
    .then((m) => {
      const data = m?.default || m || {};
      Object.assign(mergedSpanishDict, data);
      loadedDomainSet.add(domain);
      if (SPANISH_CHUNK_DOMAINS.every((d) => loadedDomainSet.has(d))) {
        cachedFullDict = mergedSpanishDict;
      }
      return data;
    })
    .catch((err) => {
      chunkPromises.delete(domain);
      throw err;
    });
  chunkPromises.set(domain, promise);
  return promise;
}

export async function loadSpanishForPath(pathname) {
  const domains = resolveSpanishDomainsForPath(pathname);
  const missing = domains.filter((d) => !loadedDomainSet.has(d));
  if (missing.length > 0) {
    await Promise.all(missing.map((d) => loadSpanishDomainChunk(d)));
  }
  return { dict: mergedSpanishDict, domains, newlyLoaded: missing.length > 0 };
}

export async function loadFullSpanishFallback() {
  const missing = SPANISH_CHUNK_DOMAINS.filter((d) => !loadedDomainSet.has(d));
  if (missing.length > 0) {
    await Promise.all(missing.map((d) => loadSpanishDomainChunk(d)));
  }
  cachedFullDict = mergedSpanishDict;
  return mergedSpanishDict;
}

export function getCachedStaffSpanishDict() {
  return cachedFullDict;
}

export function preloadStaffSpanishDict() {
  if (cachedFullDict) return Promise.resolve(cachedFullDict);
  if (!fullPreloadPromise) {
    fullPreloadPromise = loadFullSpanishFallback().catch((err) => {
      fullPreloadPromise = null;
      throw err;
    });
  }
  return fullPreloadPromise;
}

/** Test-only cache reset helper to exercise cold vs warm dictionary transitions. */
export function __resetStaffSpanishDictCacheForTests() {
  cachedFullDict = null;
  fullPreloadPromise = null;
  chunkPromises.clear();
  loadedDomainSet.clear();
  for (const k of Object.keys(mergedSpanishDict)) {
    delete mergedSpanishDict[k];
  }
}

export default function StaffLanguageBridge() {
  useEffect(() => {
    let stop = null;
    let cancelled = false;
    let activeKeyCount = 0;

    try {
      const q = new URLSearchParams(window.location.search).get('lang');
      if (q === 'es' || q === 'en') localStorage.setItem(STAFF_LANG_KEY, q);
    } catch { /* storage unavailable */ }

    const apply = (targetPath) => {
      const lang = readStaffLang();
      if (lang !== 'es') {
        if (stop) { stop(); stop = null; activeKeyCount = 0; }
        return;
      }
      const pathname = typeof targetPath === 'string' && targetPath
        ? targetPath
        : (typeof window !== 'undefined' ? window.location.pathname : '/commander');

      const needed = resolveSpanishDomainsForPath(pathname);
      const allLoaded = needed.every((d) => loadedDomainSet.has(d));
      const currentCount = Object.keys(mergedSpanishDict).length;

      if (allLoaded && currentCount > 0) {
        if (stop && currentCount === activeKeyCount) return;
        if (stop) { stop(); stop = null; }
        activeKeyCount = currentCount;
        stop = startStaffTranslator(mergedSpanishDict, document.body);
        return;
      }

      loadSpanishForPath(pathname)
        .then(({ dict }) => {
          if (cancelled || readStaffLang() !== 'es') return;
          const nextCount = Object.keys(dict).length;
          if (stop && nextCount === activeKeyCount) return;
          if (stop) { stop(); stop = null; }
          activeKeyCount = nextCount;
          stop = startStaffTranslator(dict, document.body);
        })
        .catch((err) => console.warn('[staff-language] Spanish chunk could not be loaded:', err?.message || err));
    };

    const onLangEvent = () => apply();
    const onStorage = (e) => { if (!e || e.key === STAFF_LANG_KEY) apply(); };
    const onRouteChange = (url) => {
      const nextPath = typeof url === 'string' ? url.split(/[?#]/)[0] : window.location.pathname;
      apply(nextPath);
    };
    const onPopState = () => apply(window.location.pathname);

    apply();
    window.addEventListener(STAFF_LANG_EVENT, onLangEvent);
    window.addEventListener('storage', onStorage);
    window.addEventListener('popstate', onPopState);
    if (Router?.events?.on) {
      Router.events.on('routeChangeComplete', onRouteChange);
    }
    return () => {
      cancelled = true;
      window.removeEventListener(STAFF_LANG_EVENT, onLangEvent);
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('popstate', onPopState);
      if (Router?.events?.off) {
        Router.events.off('routeChangeComplete', onRouteChange);
      }
      if (stop) stop();
    };
  }, []);

  return null;
}
