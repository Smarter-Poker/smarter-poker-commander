/**
 * Runs the staff screen translator (src/lib/commander/staffTranslate.js) when
 * this device's staff language is Spanish. The menu's language row flips the
 * stored choice and fires an event; this listens and starts or stops.
 * A screen with no menu (a dealer tablet) can be set with ?lang=es or ?lang=en.
 * The Spanish dictionary is its own lazy chunk: English devices never load it.
 */
import { useEffect } from 'react';
import { STAFF_LANG_KEY, STAFF_LANG_EVENT, readStaffLang, startStaffTranslator } from '../../../lib/commander/staffTranslate';

let dictPromise = null;
function loadSpanish() {
  if (!dictPromise) {
    dictPromise = import('../../../lib/commander/i18n/staff-es.json')
      .then((m) => m.default || m)
      .catch((err) => { dictPromise = null; throw err; });
  }
  return dictPromise;
}

export default function StaffLanguageBridge() {
  useEffect(() => {
    let stop = null;
    let cancelled = false;

    try {
      const q = new URLSearchParams(window.location.search).get('lang');
      if (q === 'es' || q === 'en') localStorage.setItem(STAFF_LANG_KEY, q);
    } catch (e) { /* storage unavailable */ }

    const apply = () => {
      const lang = readStaffLang();
      if (lang !== 'es') {
        if (stop) { stop(); stop = null; }
        return;
      }
      if (stop) return;
      loadSpanish()
        .then((dict) => {
          if (cancelled || stop || readStaffLang() !== 'es') return;
          stop = startStaffTranslator(dict, document.body);
        })
        .catch((err) => console.warn('[staff-language] Spanish could not be loaded:', err?.message || err));
    };

    const onStorage = (e) => { if (!e || e.key === STAFF_LANG_KEY) apply(); };
    apply();
    window.addEventListener(STAFF_LANG_EVENT, apply);
    window.addEventListener('storage', onStorage);
    return () => {
      cancelled = true;
      window.removeEventListener(STAFF_LANG_EVENT, apply);
      window.removeEventListener('storage', onStorage);
      if (stop) stop();
    };
  }, []);
  return null;
}
