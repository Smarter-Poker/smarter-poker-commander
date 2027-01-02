/**
 * Ultra-lightweight leaf helper (~1 kB unminified, ~0.2 kB gzipped) for
 * detecting active Club JAQK 24/7 sample browser sessions and releasing
 * walk-up kiosk / paired-tablet device locks without importing the full
 * 1,180-line `clubJaqkDemoProspect.js` bundle into First-Load-budgeted routes
 * like `/commander/tablet/[tableNumber]`.
 */

const JAQK_DEMO_VENUE_ID = 1996;
const JAQK_DEMO_EMAIL_LOWER = 'demo@clubjaqk.com';
const JAQK_REAL_OWNER_EMAIL_LOWER = 'daniel@bekavactrading.com';

export const JAQK_SAMPLE_PLAYER_CARDS = Object.freeze([
  Object.freeze({ code: 'CMD-1996-JAQK00001', label: 'Marcus Chen', tier: 'VIP', cardNumber: 'JAQK-00001' }),
  Object.freeze({ code: 'CMD-1996-JAQK00002', label: 'Sarah Rodriguez', tier: 'Gold', cardNumber: 'JAQK-00002' }),
  Object.freeze({ code: 'CMD-1996-JAQK00003', label: 'David Thompson', tier: 'Monthly', cardNumber: 'JAQK-00003' }),
]);

export const JAQK_SAMPLE_STAFF_BADGE = Object.freeze({
  code: 'STAFF-1996-JAQKDEMO',
  label: 'Marcus Sterling',
  pin: '1234',
});

export const JAQK_VIRTUAL_PRINT_EVENT = 'jaqk:virtual-print-preview';

export function dispatchJaqkVirtualPrintPreview({
  kind = 'receipt',
  title = '80mm Thermal Slip',
  html = '',
  format = '80mm',
} = {}) {
  if (typeof window === 'undefined' || !html) return false;
  if (typeof window.dispatchEvent !== 'function' || typeof CustomEvent !== 'function') {
    return false;
  }
  try {
    window.dispatchEvent(
      new CustomEvent(JAQK_VIRTUAL_PRINT_EVENT, {
        detail: {
          kind: kind === 'member_card' ? 'member_card' : 'receipt',
          title: String(title || (kind === 'member_card' ? 'CR80 PVC Member Card' : '80mm Thermal Slip')),
          html: String(html),
          format: String(format || '80mm').toLowerCase() === 'cr80' ? 'cr80' : '80mm',
          createdAt: Date.now(),
        },
      }),
    );
    return true;
  } catch {
    return false;
  }
}

export function isClubJaqkDemoBrowserSession(
  storage = typeof window !== 'undefined' ? window.localStorage : null,
) {
  if (!storage || typeof storage.getItem !== 'function') return false;
  try {
    const rawStaff = storage.getItem('commander_staff');
    if (!rawStaff) return false;
    const staff = JSON.parse(rawStaff);
    if (!staff || typeof staff !== 'object') return false;
    if (Number(staff.venue_id) !== JAQK_DEMO_VENUE_ID) return false;

    const email = String(staff.email || '').trim().toLowerCase();
    if (email === JAQK_REAL_OWNER_EMAIL_LOWER) return false;
    if (String(staff.role || '').trim().toLowerCase() === 'owner' && staff.is_demo !== true) {
      return false;
    }

    return Boolean(
      staff.is_demo === true
      || email === JAQK_DEMO_EMAIL_LOWER
      || storage.getItem('commander_demo_mode') === 'jaqk',
    );
  } catch {
    return false;
  }
}

export function releaseKioskConfinementOnSignIn(
  storage = typeof window !== 'undefined' ? window.localStorage : null,
  sessionStore = typeof window !== 'undefined' ? window.sessionStorage : null,
) {
  if (storage && typeof storage.removeItem === 'function') {
    try {
      storage.removeItem('commander_kiosk_locked');
      storage.removeItem('commander_kiosk_device_token');
      storage.removeItem('commander_kiosk_venue');
    } catch {
      /* ignore restricted storage */
    }
  }
  if (sessionStore && typeof sessionStore.removeItem === 'function') {
    try {
      sessionStore.removeItem('commander_kiosk_pin_handoff');
    } catch {
      /* ignore restricted storage */
    }
  }
}

export function releaseDemoKioskAndDeviceLocks(
  storage = typeof window !== 'undefined' ? window.localStorage : null,
  sessionStore = typeof window !== 'undefined' ? window.sessionStorage : null,
) {
  releaseKioskConfinementOnSignIn(storage, sessionStore);
  if (!storage || typeof storage.getItem !== 'function') return;
  try {
    // Suppress "Create Your Club Page" ejection modal on /commander/dashboard for sample visitors
    if (typeof storage.setItem === 'function') {
      storage.setItem('club_page_popup_dismissed', new Date().toISOString());
    }
    for (const mapKey of ['commander_device_credentials', 'commander_device_credentials_v1']) {
      const rawMap = storage.getItem(mapKey);
      if (!rawMap) continue;
      const parsed = JSON.parse(rawMap);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        let changed = false;
        for (const slotKey of Object.keys(parsed)) {
          if (slotKey.startsWith('1996:')) {
            delete parsed[slotKey];
            changed = true;
          }
        }
        if (changed) {
          if (Object.keys(parsed).length === 0) {
            storage.removeItem(mapKey);
          } else {
            storage.setItem(mapKey, JSON.stringify(parsed));
          }
        }
      }
    }
    if (typeof storage.length === 'number' && typeof storage.key === 'function') {
      const removeKeys = [];
      for (let i = 0; i < storage.length; i += 1) {
        const k = storage.key(i);
        if (
          k
          && (
            k.startsWith('commander_device_credential:1996:')
            || k === 'commander_device_credential:1996'
          )
        ) {
          removeKeys.push(k);
        }
      }
      for (const k of removeKeys) {
        storage.removeItem(k);
      }
    }
  } catch {
    /* ignore restricted storage */
  }
}
