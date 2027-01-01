/**
 * Club JAQK 24/7 Live Sample Account & Autonomous Floor Heartbeat Engine
 *
 * Powers the permanent 24/7 live interactive sample room on Club JAQK
 * (`venue_id = 1996`) with:
 *   - Dedicated non-owner manager account (`demo@clubjaqk.com`, PIN `1234`)
 *   - Real owner (`daniel@bekavactrading.com`) immunity across all sandbox rails
 *   - 6 active 24/7 cash tables with rotating dealers and breathing seat counts
 *   - 14-20 active waitlist entries on demo-quarantined `5559001xxx` phones
 *   - 3-state 24/7 autonomous tournament cycle (1 running live clock,
 *     1 open registration event, 1 completed today with payouts)
 *
 * Pure ESM module. Zero CJS (`require` / `module.exports`).
 * Uses dynamic `import('node:crypto')` so no client chunk can ever pull
 * `crypto-browserify`.
 */

import {
  PROSPECT_CONTEXT_SESSION_KEY,
  GM_TOUR_SESSION_KEY,
  JAQK_OUTREACH_COOKIE_NAME,
  JAQK_OUTREACH_TOKEN_RE,
  REGISTER_OUTREACH_TOKEN_RE,
  JAQK_PROSPECT_EMAIL_RE,
  JAQK_GM_TOUR_STEPS,
  normalizeProspectContactEmail,
  normalizeProspectCallbackPhone,
  extractProspectContextFromQuery,
  resolveJaqkDemoSurfaceKey,
  mergeExploredDemoSurfaces,
  readOutreachCookieToken,
  readTabGmTourProgress,
  markTabGmTourStepVisited,
  buildSelfServeTrialRegisterHref,
  resolveRegisterProspectPrefill,
} from './clubJaqkDemoProspect';

export {
  PROSPECT_CONTEXT_SESSION_KEY,
  GM_TOUR_SESSION_KEY,
  JAQK_OUTREACH_COOKIE_NAME,
  JAQK_OUTREACH_TOKEN_RE,
  REGISTER_OUTREACH_TOKEN_RE,
  JAQK_PROSPECT_EMAIL_RE,
  JAQK_GM_TOUR_STEPS,
  normalizeProspectContactEmail,
  normalizeProspectCallbackPhone,
  extractProspectContextFromQuery,
  resolveJaqkDemoSurfaceKey,
  mergeExploredDemoSurfaces,
  readOutreachCookieToken,
  readTabGmTourProgress,
  markTabGmTourStepVisited,
  buildSelfServeTrialRegisterHref,
  resolveRegisterProspectPrefill,
};

export const JAQK_VENUE_ID = 1996;
export const JAQK_DEMO_EMAIL = 'demo@clubjaqk.com';
export const JAQK_DEMO_PASSWORD = process.env.CLUB_JAQK_DEMO_PASSWORD || 'ClubJAQK247!';
export const JAQK_DEMO_PIN = '1234';
export const JAQK_DEMO_DISPLAY_NAME = 'Marcus Sterling';
export const LEGACY_JAQK_DEMO_DISPLAY_NAME = 'Club JAQK Sample Manager';
export const JAQK_REAL_OWNER_EMAIL = 'daniel@bekavactrading.com';
export const DEMO_TWO_FACTOR_DECLINED_KEY = 'commander_two_factor_prompt_declined';
export const JAQK_OWNER_ALERT_USER_ID = '47965354-0e56-43ef-931c-ddaab82af765';
export const DEFAULT_WORLD_HUB_ORIGIN = 'https://smarter.poker';

/**
 * Reports Club JAQK demo launch & surface switches to World Hub's canonical
 * `POST /api/growth/capture` (`action: 'record_demo_engagement'`) endpoint so
 * Commander never reaches across service boundaries into World Hub's
 * `growth_*` schema tables, while returning strictly PII-redacted room prefill.
 */
export async function recordJaqkOutreachDemoEngagement({
  outreachToken,
  surface,
  hubOrigin = process.env.WORLD_HUB_ORIGIN || process.env.NEXT_PUBLIC_WORLD_HUB_ORIGIN || DEFAULT_WORLD_HUB_ORIGIN,
  fetchImpl = globalThis.fetch,
  timeoutMs = 2500,
} = {}) {
  const token = typeof outreachToken === 'string' ? outreachToken.trim() : '';
  if (!JAQK_OUTREACH_TOKEN_RE.test(token) || typeof fetchImpl !== 'function') {
    return null;
  }

  const surfaceKey = resolveJaqkDemoSurfaceKey(surface, null);
  const cleanOrigin = String(hubOrigin || DEFAULT_WORLD_HUB_ORIGIN).replace(/\/+$/, '');
  const endpoint = `${cleanOrigin}/api/growth/capture`;

  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer =
    controller && Number.isFinite(timeoutMs) && timeoutMs > 0
      ? setTimeout(() => controller.abort(), timeoutMs)
      : null;

  try {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        action: 'record_demo_engagement',
        outreachToken: token,
        ...(surfaceKey ? { surface: surfaceKey } : {}),
      }),
      ...(controller ? { signal: controller.signal } : {}),
    });

    if (!response || !response.ok) {
      return null;
    }

    const payload = await response.json().catch(() => null);
    if (!payload || payload.ok !== true) {
      return null;
    }

    const rawPrefill =
      payload.prefill && typeof payload.prefill === 'object' && !Array.isArray(payload.prefill)
        ? payload.prefill
        : null;
    const prefill = rawPrefill
      ? {
          outreachToken:
            typeof rawPrefill.outreachToken === 'string' && rawPrefill.outreachToken.trim()
              ? rawPrefill.outreachToken.trim()
              : token,
          organizationName: rawPrefill.organizationName || null,
          city: rawPrefill.city || null,
          state: rawPrefill.state || null,
          venueId: rawPrefill.venueId || null,
          venueSlug: rawPrefill.venueSlug || null,
          pokerTables: rawPrefill.pokerTables || null,
          vertical: rawPrefill.vertical || 'poker_clubs',
        }
      : null;

    const surfacesExplored = Array.isArray(payload.surfacesExplored)
      ? mergeExploredDemoSurfaces(payload.surfacesExplored, null, 12)
      : surfaceKey
        ? [surfaceKey]
        : [];

    return {
      ok: true,
      isFirstDemoLaunch: Boolean(payload.isFirstDemoLaunch),
      surfacesExplored,
      prefill,
    };
  } catch (err) {
    console.warn('[clubJaqkDemo24x7] outreach engagement bridge warning:', err?.message || err);
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Bridges a 1-click `"Request Custom Mirror"` action from Club JAQK (`venue_id = 1996`)
 * to World Hub's canonical `POST /api/growth/capture` (`action: 'request_custom_jaqk_mirror'`)
 * endpoint without ever writing directly to World Hub's `growth_*` schema tables,
 * and returns a strictly PII-stripped confirmation object.
 */
export async function requestJaqkCustomRoomMirror({
  outreachToken = null,
  organizationName = null,
  city = null,
  state = null,
  venueId = null,
  venueSlug = null,
  pokerTables = null,
  contactEmail = null,
  hubOrigin = process.env.WORLD_HUB_ORIGIN || process.env.NEXT_PUBLIC_WORLD_HUB_ORIGIN || DEFAULT_WORLD_HUB_ORIGIN,
  fetchImpl = globalThis.fetch,
  timeoutMs = 3000,
} = {}) {
  const cleanToken =
    typeof outreachToken === 'string' && JAQK_OUTREACH_TOKEN_RE.test(outreachToken.trim())
      ? outreachToken.trim()
      : null;
  const cleanEmail = normalizeProspectContactEmail(contactEmail);

  if (!cleanToken && !cleanEmail) {
    return {
      ok: false,
      status: 400,
      error: 'Valid Outreach Token Or Work Email Is Required.',
    };
  }

  if (typeof fetchImpl !== 'function') {
    return {
      ok: false,
      status: 502,
      error: 'Custom Mirror Capture Service Is Unavailable.',
    };
  }

  const cleanOrg =
    typeof organizationName === 'string' && organizationName.trim()
      ? organizationName.trim().slice(0, 140)
      : null;
  const cleanCity =
    typeof city === 'string' && city.trim() ? city.trim().slice(0, 80) : null;
  const rawState = typeof state === 'string' ? state.trim().toUpperCase() : '';
  const cleanState = /^[A-Z]{2}$/.test(rawState) ? rawState : null;
  const parsedVenueId = Number(venueId);
  const cleanVenueId =
    Number.isInteger(parsedVenueId) && parsedVenueId > 0 ? parsedVenueId : null;
  const cleanVenueSlug =
    typeof venueSlug === 'string' && venueSlug.trim()
      ? venueSlug.trim().slice(0, 120)
      : null;
  const parsedTables = Number(pokerTables);
  const cleanPokerTables =
    Number.isFinite(parsedTables) && parsedTables >= 1
      ? Math.min(300, Math.round(parsedTables))
      : null;

  const cleanOrigin = String(hubOrigin || DEFAULT_WORLD_HUB_ORIGIN).replace(/\/+$/, '');
  const endpoint = `${cleanOrigin}/api/growth/capture`;

  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer =
    controller && Number.isFinite(timeoutMs) && timeoutMs > 0
      ? setTimeout(() => controller.abort(), timeoutMs)
      : null;

  try {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        action: 'request_custom_jaqk_mirror',
        outreachToken: cleanToken,
        organizationName: cleanOrg,
        city: cleanCity,
        state: cleanState,
        venueId: cleanVenueId,
        venueSlug: cleanVenueSlug,
        pokerTables: cleanPokerTables,
        contactEmail: cleanEmail,
      }),
      ...(controller ? { signal: controller.signal } : {}),
    });

    const payload = response ? await response.json().catch(() => null) : null;

    if (!response || !response.ok || !payload || payload.ok !== true) {
      const status =
        response && Number.isInteger(response.status) && response.status >= 400
          ? response.status
          : 502;
      return {
        ok: false,
        status,
        error:
          status >= 400 && status < 500
            ? 'Please Provide A Valid Work Email Or Outreach Link To Request Your Custom Room Mirror.'
            : 'Could Not Submit Custom Room Mirror Request. Please Try Again.',
      };
    }

    const mode =
      typeof payload.mode === 'string' && payload.mode.trim()
        ? payload.mode.trim().slice(0, 40)
        : cleanToken
          ? 'outreach_token'
          : 'organic_email';
    const resolvedOrganizationName =
      typeof payload.organizationName === 'string' && payload.organizationName.trim()
        ? payload.organizationName.trim().slice(0, 140)
        : cleanOrg;

    // Strictly strip any upstream PII (emails, phones, lead IDs, tokens)
    return {
      ok: true,
      mirrorRequested: true,
      mode,
      organizationName: resolvedOrganizationName,
    };
  } catch (err) {
    console.warn('[clubJaqkDemo24x7] custom room mirror bridge warning:', err?.message || err);
    return {
      ok: false,
      status: 502,
      error: 'Could Not Reach Custom Mirror Provisioning Service. Please Try Again.',
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function stripInlineContactPii(rawText, maxLen = 140) {
  if (typeof rawText !== 'string') return null;
  const scrubbed = rawText
    .replace(/[^\s@<>]+@[^\s@<>]+\.[a-z0-9-]{2,}/gi, '')
    .replace(/(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}\b/g, '')
    .replace(/[\u0000-\u001F\u007F]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return scrubbed ? scrubbed.slice(0, maxLen) : null;
}

/**
 * Closed-loop conversion bridge notifying World Hub's canonical
 * `POST /api/growth/capture` (`action: 'record_commander_trial_provisioned'`)
 * endpoint after a self-serve Club Commander trial is provisioned so
 * `growth_auto_outreach_queue` flips to `converted` automatically without ever
 * crossing database boundaries or leaking raw email/phone PII.
 */
export async function notifyWorldHubCommanderTrialProvisioned({
  outreachToken,
  venueId,
  organizationName,
  tier,
  hubOrigin = process.env.WORLD_HUB_ORIGIN || process.env.NEXT_PUBLIC_WORLD_HUB_ORIGIN || DEFAULT_WORLD_HUB_ORIGIN,
  fetchImpl = globalThis.fetch,
  timeoutMs = 3500,
} = {}) {
  const parsedVenueId = Number(venueId);
  const cleanVenueId =
    Number.isInteger(parsedVenueId) && parsedVenueId > 0
      ? parsedVenueId
      : typeof venueId === 'string' && venueId.trim()
        ? stripInlineContactPii(venueId, 64)
        : null;
  const hasRawToken =
    outreachToken !== null && outreachToken !== undefined && String(outreachToken).trim() !== '';
  const cleanToken = hasRawToken ? String(outreachToken).trim() : null;
  if (hasRawToken && !JAQK_OUTREACH_TOKEN_RE.test(cleanToken)) {
    return { ok: false };
  }
  if ((!cleanToken && !cleanVenueId) || typeof fetchImpl !== 'function') {
    return { ok: false };
  }
  const cleanOrg = stripInlineContactPii(organizationName, 140);
  const rawTier = typeof tier === 'string' ? tier.trim().toLowerCase() : '';
  const cleanTier = ['home_game', 'charity', 'club'].includes(rawTier) ? rawTier : null;

  const cleanOrigin = String(hubOrigin || DEFAULT_WORLD_HUB_ORIGIN).replace(/\/+$/, '');
  const endpoint = `${cleanOrigin}/api/growth/capture`;

  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer =
    controller && Number.isFinite(timeoutMs) && timeoutMs > 0
      ? setTimeout(() => controller.abort(), timeoutMs)
      : null;

  try {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        action: 'record_commander_trial_provisioned',
        outreachToken: cleanToken,
        venueId: cleanVenueId,
        organizationName: cleanOrg,
        tier: cleanTier,
      }),
      ...(controller ? { signal: controller.signal } : {}),
    });

    if (!response || !response.ok) {
      return { ok: false };
    }

    const payload = await response.json().catch(() => null);
    if (!payload || payload.ok !== true) {
      return { ok: false };
    }

    // Strictly return PII-scrubbed confirmation fields only
    return {
      ok: true,
      converted: payload.converted !== false,
      venueId: cleanVenueId,
      organizationName: cleanOrg,
      tier: cleanTier,
    };
  } catch (err) {
    console.warn('[clubJaqkDemo24x7] trial conversion attribution warning:', err?.message || err);
    return { ok: false };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const SYNTHETIC_PERSON_NAME_RE = /^(?:test|sample|dummy|fake|qa|e2e|demo|placeholder)\b|\b(?:test\s*(?:player|agent|user|account|member|aspen|birch|cedar|elm|maple|willow)|sample\s+manager|pat\s+cashier|ray\s+security|alex\s+dual\s+rate|expired\s+caller)\b/i;
const SYNTHETIC_MEMBER_EMAIL_RE = /^(?:test[._-]|qa[._-]|e2e[._-]|dummy[._-]|sample[._-])|@(?:example\.com|test\.local|invalid)$/i;
const SYNTHETIC_TOURNAMENT_NAME_RE = /\b(?:test|qa|e2e|dummy|sample\s+test|freeroll\s+test)\b/i;

const STAFF_PLACEHOLDER_RENAMES = Object.freeze({
  'club jaqk sample manager': JAQK_DEMO_DISPLAY_NAME,
  'pat cashier': 'Patrick Callahan',
  'ray security': 'Raymond Vance',
  'alex dual rate': 'Alex Mercer',
});

const JAQK_SEED_MEMBERS = Object.freeze([
  { member_number: 'JAQK-00001', first_name: 'Marcus', last_name: 'Chen', email: 'marcus.chen@gmail.com', phone: '+15559001101', membership_tier: 'vip', membership_status: 'active' },
  { member_number: 'JAQK-00002', first_name: 'Sarah', last_name: 'Rodriguez', email: 'sarah.rodriguez@gmail.com', phone: '+15559001102', membership_tier: 'gold', membership_status: 'active' },
  { member_number: 'JAQK-00003', first_name: 'James', last_name: 'Williams', email: 'james.williams@outlook.com', phone: '+15559001103', membership_tier: 'standard', membership_status: 'active' },
  { member_number: 'JAQK-00004', first_name: 'Emily', last_name: 'Nakamura', email: 'emily.nakamura@gmail.com', phone: '+15559001104', membership_tier: 'vip', membership_status: 'active' },
  { member_number: 'JAQK-00005', first_name: 'David', last_name: 'Okonkwo', email: 'david.okonkwo@gmail.com', phone: '+15559001105', membership_tier: 'gold', membership_status: 'active' },
  { member_number: 'JAQK-00006', first_name: 'Olivia', last_name: 'Martin', email: 'olivia.martin@icloud.com', phone: '+15559001106', membership_tier: 'standard', membership_status: 'active' },
  { member_number: 'JAQK-00007', first_name: 'Michael', last_name: 'Patel', email: 'michael.patel@gmail.com', phone: '+15559001107', membership_tier: 'gold', membership_status: 'active' },
  { member_number: 'JAQK-00008', first_name: 'Jessica', last_name: 'Thompson', email: 'jessica.thompson@outlook.com', phone: '+15559001108', membership_tier: 'standard', membership_status: 'active' },
]);

/**
 * True when a member/player/staff name or email carries synthetic test markers
 * ("Test Aspen", "Test Player 01", "Club JAQK Sample Manager", "Pat Cashier", etc.).
 */
export function isSyntheticCommanderPersonName(firstOrFull, lastName = '', email = '') {
  const combined = `${String(firstOrFull || '').trim()} ${String(lastName || '').trim()}`.trim();
  if (combined && SYNTHETIC_PERSON_NAME_RE.test(combined)) return true;
  if (firstOrFull && SYNTHETIC_PERSON_NAME_RE.test(String(firstOrFull).trim())) return true;
  if (lastName && /^(?:test|sample|dummy|fake|qa|e2e|demo)\b/i.test(String(lastName).trim())) return true;
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (cleanEmail && cleanEmail !== JAQK_DEMO_EMAIL && SYNTHETIC_MEMBER_EMAIL_RE.test(cleanEmail)) {
    return true;
  }
  return false;
}

export const JAQK_MANAGER_PERMISSIONS = Object.freeze({
  manage_games: true,
  manage_waitlist: true,
  manage_staff: true,
  manage_tables: true,
  manage_tournaments: true,
  manage_settings: true,
  view_analytics: true,
  view_reports: true,
  send_announcements: true,
  issue_comps: true,
});

export const JAQK_CASH_GAME_SPECS = Object.freeze([
  { preferredTable: 1, game_type: 'nlh', stakes: '1/2', min_buyin: 100, max_buyin: 300, max_players: 9, current_players: 9 },
  { preferredTable: 2, game_type: 'nlh', stakes: '1/3', min_buyin: 100, max_buyin: 500, max_players: 9, current_players: 8 },
  { preferredTable: 3, game_type: 'nlh', stakes: '2/5', min_buyin: 300, max_buyin: 1500, max_players: 9, current_players: 9 },
  { preferredTable: 4, game_type: 'plo', stakes: '1/2/5', min_buyin: 200, max_buyin: 1000, max_players: 9, current_players: 8 },
  { preferredTable: 8, game_type: 'plo', stakes: '2/5/10', min_buyin: 500, max_buyin: 2500, max_players: 8, current_players: 7 },
  { preferredTable: 12, game_type: 'nlh', stakes: '5/10', min_buyin: 1000, max_buyin: 5000, max_players: 9, current_players: 7 },
]);

export const JAQK_TOURNAMENT_TABLE_NUMBERS = Object.freeze([15, 16, 17]);

export const JAQK_TDA_16_BLIND_STRUCTURE = Object.freeze([
  { level: 1, small_blind: 100, big_blind: 200, ante: 200, duration_minutes: 15, duration: 15 },
  { level: 2, small_blind: 200, big_blind: 300, ante: 300, duration_minutes: 15, duration: 15 },
  { level: 3, small_blind: 200, big_blind: 400, ante: 400, duration_minutes: 15, duration: 15 },
  { level: 4, small_blind: 300, big_blind: 600, ante: 600, duration_minutes: 15, duration: 15 },
  { level: 5, small_blind: 400, big_blind: 800, ante: 800, duration_minutes: 15, duration: 15 },
  { level: 6, small_blind: 500, big_blind: 1000, ante: 1000, duration_minutes: 15, duration: 15 },
  { level: 7, small_blind: 600, big_blind: 1200, ante: 1200, duration_minutes: 15, duration: 15 },
  { level: 8, small_blind: 800, big_blind: 1600, ante: 1600, duration_minutes: 15, duration: 15 },
  { level: 9, small_blind: 1000, big_blind: 2000, ante: 2000, duration_minutes: 15, duration: 15 },
  { level: 10, small_blind: 1500, big_blind: 3000, ante: 3000, duration_minutes: 15, duration: 15 },
  { level: 11, small_blind: 2000, big_blind: 4000, ante: 4000, duration_minutes: 15, duration: 15 },
  { level: 12, small_blind: 3000, big_blind: 6000, ante: 6000, duration_minutes: 15, duration: 15 },
  { level: 13, small_blind: 4000, big_blind: 8000, ante: 8000, duration_minutes: 15, duration: 15 },
  { level: 14, small_blind: 5000, big_blind: 10000, ante: 10000, duration_minutes: 15, duration: 15 },
  { level: 15, small_blind: 6000, big_blind: 12000, ante: 12000, duration_minutes: 15, duration: 15 },
  { level: 16, small_blind: 8000, big_blind: 16000, ante: 16000, duration_minutes: 15, duration: 15 },
]);

export const JAQK_PAYOUT_STRUCTURE = Object.freeze([
  { place: 1, percentage: 35 },
  { place: 2, percentage: 22 },
  { place: 3, percentage: 15 },
  { place: 4, percentage: 11 },
  { place: 5, percentage: 8 },
  { place: 6, percentage: 5 },
  { place: 7, percentage: 4 },
]);

export const JAQK_SAMPLE_FINAL_PAYOUTS = Object.freeze([
  { place: 1, amount: 4200, player_name: 'Marcus Vance' },
  { place: 2, amount: 2600, player_name: 'Elena Rostova' },
  { place: 3, amount: 1700, player_name: 'Devon Brooks' },
  { place: 4, amount: 1000, player_name: 'Chris K.' },
  { place: 5, amount: 500, player_name: 'Rachel Lin' },
]);

const WAITLIST_SEED_PLAYERS = Object.freeze([
  { name: 'Jordan Mercer', game_type: 'nlh', stakes: '1/2', phone: '+15559001001', signup_method: 'kiosk', status: 'called', wait: 0 },
  { name: 'Samantha Reyes', game_type: 'nlh', stakes: '1/3', phone: '+15559001002', signup_method: 'app', status: 'called', wait: 0 },
  { name: 'Derek Holloway', game_type: 'nlh', stakes: '1/2', phone: '+15559001003', signup_method: 'kiosk', status: 'waiting', wait: 8 },
  { name: 'Trevor Chen', game_type: 'nlh', stakes: '1/2', phone: '+15559001004', signup_method: 'app', status: 'waiting', wait: 15 },
  { name: 'Nadia Kowalski', game_type: 'nlh', stakes: '1/2', phone: '+15559001005', signup_method: 'walk_in', status: 'waiting', wait: 22 },
  { name: 'Malik Henderson', game_type: 'nlh', stakes: '1/2', phone: '+15559001006', signup_method: 'kiosk', status: 'waiting', wait: 30 },
  { name: 'Lauren Callahan', game_type: 'nlh', stakes: '1/3', phone: '+15559001007', signup_method: 'app', status: 'waiting', wait: 10 },
  { name: 'Victor Alvarez', game_type: 'nlh', stakes: '1/3', phone: '+15559001008', signup_method: 'kiosk', status: 'waiting', wait: 18 },
  { name: 'Brandon Cho', game_type: 'nlh', stakes: '1/3', phone: '+15559001009', signup_method: 'staff', status: 'waiting', wait: 25 },
  { name: 'Hannah Sterling', game_type: 'nlh', stakes: '1/3', phone: '+15559001010', signup_method: 'app', status: 'waiting', wait: 32 },
  { name: 'Gabriel Morales', game_type: 'nlh', stakes: '2/5', phone: '+15559001011', signup_method: 'app', status: 'waiting', wait: 12 },
  { name: 'Avery Lindqvist', game_type: 'nlh', stakes: '2/5', phone: '+15559001012', signup_method: 'kiosk', status: 'waiting', wait: 20 },
  { name: 'Damon Pritchard', game_type: 'nlh', stakes: '2/5', phone: '+15559001013', signup_method: 'walk_in', status: 'waiting', wait: 28 },
  { name: 'celeste_n', displayName: 'Celeste Navarro', game_type: 'plo', stakes: '1/2/5', phone: '+15559001014', signup_method: 'app', status: 'waiting', wait: 14 },
  { name: 'Roman Gallagher', game_type: 'plo', stakes: '1/2/5', phone: '+15559001015', signup_method: 'kiosk', status: 'waiting', wait: 24 },
  { name: 'Kieran Patel', game_type: 'plo', stakes: '1/2/5', phone: '+15559001016', signup_method: 'staff', status: 'waiting', wait: 35 },
]);

/**
 * True when `email` matches the dedicated Club JAQK sample login.
 */
export function isClubJaqkDemoEmail(email) {
  return String(email || '').trim().toLowerCase() === JAQK_DEMO_EMAIL;
}

/**
 * True ONLY for the Club JAQK sample manager session on `venue_id = 1996`.
 * Explicitly guarantees `false` for the real venue owner (`daniel@bekavactrading.com`
 * or `role === 'owner'`) so the real owner is never restricted by sandbox guards.
 */
export function isClubJaqkDemoStaff(staff, user = null) {
  if (!staff || typeof staff !== 'object') return false;
  if (Number(staff.venue_id) !== JAQK_VENUE_ID) return false;

  const staffEmail = String(staff.email || '').trim().toLowerCase();
  const userEmail = String(user?.email || '').trim().toLowerCase();
  if (staffEmail === JAQK_REAL_OWNER_EMAIL || userEmail === JAQK_REAL_OWNER_EMAIL) {
    return false;
  }
  if (String(staff.role || '').trim().toLowerCase() === 'owner' && staff.is_demo !== true) {
    return false;
  }

  const displayName = String(staff.display_name || '').trim();
  return Boolean(
    staff.is_demo === true
    || isClubJaqkDemoEmail(staffEmail)
    || isClubJaqkDemoEmail(userEmail)
    || displayName === JAQK_DEMO_DISPLAY_NAME
    || displayName === LEGACY_JAQK_DEMO_DISPLAY_NAME
  );
}

/**
 * True when `phone` belongs to the RFC-reserved 555 demo ranges (`555900xxxx` or `55501xxxxx`).
 */
export function isClubJaqkDemoPhone(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return false;
  return /^1?555900\d{4}$/.test(digits) || /^1?55501\d{5}$/.test(digits);
}

/**
 * Redacts private owner/claim fields from a `poker_venues` row before returning
 * it to the public demo status or sample subscription check.
 */
export function sanitizeClubJaqkVenueForDemo(venueRow) {
  const base = venueRow && typeof venueRow === 'object' ? venueRow : {};
  return {
    id: JAQK_VENUE_ID,
    name: base.name || 'Club JAQK',
    city: base.city || 'Chicago',
    state: base.state || 'IL',
    country: base.country || 'US',
    address: base.address || null,
    zip: base.zip || null,
    website: base.website || 'https://smarter.poker',
    logo_url: base.logo_url || null,
    cover_photo_url: base.cover_photo_url || null,
    poker_tables: Number(base.poker_tables) || 20,
    games_offered: Array.isArray(base.games_offered) && base.games_offered.length > 0
      ? base.games_offered
      : ['NLH', 'PLO'],
    stakes_cash: Array.isArray(base.stakes_cash) && base.stakes_cash.length > 0
      ? base.stakes_cash
      : ['1/2', '1/3', '2/5', '1/2/5', '2/5/10', '5/10'],
    commander_enabled: true,
    commander_tier: 'club',
    is_active: true,
    timezone: base.timezone || 'America/Chicago',
    hours: base.hours || 'Open 24/7',
  };
}

async function computeAdminPinSha256Hex(userId, pin) {
  const crypto = await import('node:crypto');
  return crypto
    .createHash('sha256')
    .update(`${String(userId)}:${String(pin)}`, 'utf8')
    .digest('hex');
}

/**
 * Idempotently finds or provisions the dedicated `demo@clubjaqk.com` Auth user,
 * `profiles` record, `commander_staff` manager row on `venue_id = 1996`, and
 * `commander_admin_pins` row (`SHA-256("${user.id}:1234")`).
 */
export async function ensureClubJaqkDemoAccount(
  supabaseAdmin,
  { resetPassword = false, forcePinReset = false } = {},
) {
  if (!supabaseAdmin) {
    throw new Error('Supabase Admin Client Is Required');
  }

  const nowIso = new Date().toISOString();

  // 1. Locate existing commander_staff row on venue 1996 first (avoids scanning auth.users).
  const { data: existingStaffRows, error: staffLookupErr } = await supabaseAdmin
    .from('commander_staff')
    .select('id, venue_id, user_id, linked_user_id, email, display_name, role, is_active, pin_code, pin_hash, permissions')
    .eq('venue_id', JAQK_VENUE_ID)
    .eq('email', JAQK_DEMO_EMAIL)
    .limit(5);

  if (staffLookupErr) {
    console.warn('[clubJaqkDemo24x7] staff lookup warning:', staffLookupErr.message || staffLookupErr);
  }
  const existingStaff = Array.isArray(existingStaffRows) && existingStaffRows.length > 0
    ? existingStaffRows[0]
    : null;

  let demoUser = null;
  const candidateStaffUid = existingStaff?.linked_user_id || existingStaff?.user_id || null;

  if (candidateStaffUid && supabaseAdmin.auth?.admin?.getUserById) {
    const { data: byIdData, error: byIdErr } = await supabaseAdmin.auth.admin.getUserById(candidateStaffUid);
    if (!byIdErr && byIdData?.user?.id) {
      demoUser = byIdData.user;
    }
  } else if (candidateStaffUid && !supabaseAdmin.auth?.admin?.getUserById) {
    demoUser = {
      id: candidateStaffUid,
      email: JAQK_DEMO_EMAIL,
      user_metadata: { full_name: JAQK_DEMO_DISPLAY_NAME, is_demo_sandbox: true },
    };
  }

  // 2. Fallback: look up profiles by email = 'demo@clubjaqk.com'
  if (!demoUser) {
    const { data: profileRows, error: profileLookupErr } = await supabaseAdmin
      .from('profiles')
      .select('id, email')
      .eq('email', JAQK_DEMO_EMAIL)
      .limit(1);

    if (profileLookupErr) {
      console.warn('[clubJaqkDemo24x7] profiles lookup warning:', profileLookupErr.message || profileLookupErr);
    }
    const profileId = Array.isArray(profileRows) && profileRows[0]?.id ? profileRows[0].id : null;
    if (profileId && supabaseAdmin.auth?.admin?.getUserById) {
      const { data: byProfData, error: byProfErr } = await supabaseAdmin.auth.admin.getUserById(profileId);
      if (!byProfErr && byProfData?.user?.id) {
        demoUser = byProfData.user;
      }
    }
  }

  // 3. Create dedicated Auth user if missing; keep 2FA reminder permanently suppressed on demoUser metadata.
  if (demoUser) {
    const existingMeta = demoUser.user_metadata || {};
    const needsMetaSync = (
      existingMeta.is_demo_sandbox !== true
      || existingMeta.full_name !== JAQK_DEMO_DISPLAY_NAME
      || existingMeta[DEMO_TWO_FACTOR_DECLINED_KEY] !== demoUser.id
    );
    if ((resetPassword || needsMetaSync) && supabaseAdmin.auth?.admin?.updateUserById) {
      const updatePayload = {
        email_confirm: true,
        user_metadata: {
          ...existingMeta,
          full_name: JAQK_DEMO_DISPLAY_NAME,
          is_demo_sandbox: true,
          [DEMO_TWO_FACTOR_DECLINED_KEY]: demoUser.id,
        },
      };
      if (resetPassword) {
        updatePayload.password = JAQK_DEMO_PASSWORD;
      }
      const { data: updatedAuth, error: updateAuthErr } = await supabaseAdmin.auth.admin.updateUserById(
        demoUser.id,
        updatePayload,
      );
      if (updateAuthErr) {
        console.warn('[clubJaqkDemo24x7] updateUserById warning:', updateAuthErr.message || updateAuthErr);
      } else if (updatedAuth?.user) {
        demoUser = updatedAuth.user;
      }
    }
  } else if (supabaseAdmin.auth?.admin?.createUser) {
    const { data: createdAuth, error: createAuthErr } = await supabaseAdmin.auth.admin.createUser({
      email: JAQK_DEMO_EMAIL,
      password: JAQK_DEMO_PASSWORD,
      email_confirm: true,
      user_metadata: {
        full_name: JAQK_DEMO_DISPLAY_NAME,
        is_demo_sandbox: true,
      },
    });

    if (createAuthErr) {
      // Handle rare concurrent-creation race where auth user exists before staff/profile link landed
      const msg = String(createAuthErr.message || '').toLowerCase();
      if ((msg.includes('already') || msg.includes('exists') || msg.includes('registered')) && supabaseAdmin.auth?.admin?.listUsers) {
        const { data: listed, error: listErr } = await supabaseAdmin.auth.admin.listUsers({ page: 1, perPage: 200 });
        if (!listErr && Array.isArray(listed?.users)) {
          demoUser = listed.users.find((u) => isClubJaqkDemoEmail(u?.email)) || null;
        }
      }
      if (!demoUser) {
        throw new Error(`Failed To Provision Club JAQK Sample User: ${createAuthErr.message || 'Unknown Auth Error'}`);
      }
    } else {
      demoUser = createdAuth?.user || null;
    }

    if (demoUser?.id && supabaseAdmin.auth?.admin?.updateUserById) {
      const { data: stampedAuth } = await supabaseAdmin.auth.admin.updateUserById(demoUser.id, {
        user_metadata: {
          ...(demoUser.user_metadata || {}),
          full_name: JAQK_DEMO_DISPLAY_NAME,
          is_demo_sandbox: true,
          [DEMO_TWO_FACTOR_DECLINED_KEY]: demoUser.id,
        },
      });
      if (stampedAuth?.user) {
        demoUser = stampedAuth.user;
      }
    }
  }

  if (!demoUser?.id) {
    throw new Error('Club JAQK Sample Auth User Could Not Be Resolved');
  }

  // 3b. Prune any stray MFA/TOTP factors on the shared public demo@clubjaqk.com account
  // so no visitor can lock out the 24/7 sample sandbox behind personal authenticator codes.
  // Strictly guarded to demo@clubjaqk.com (never touches daniel@bekavactrading.com or real accounts).
  if (
    isClubJaqkDemoEmail(demoUser.email || JAQK_DEMO_EMAIL)
    && String(demoUser.email || '').trim().toLowerCase() !== JAQK_REAL_OWNER_EMAIL
    && typeof supabaseAdmin.auth?.admin?.mfa?.listFactors === 'function'
    && typeof supabaseAdmin.auth?.admin?.mfa?.deleteFactor === 'function'
  ) {
    try {
      const { data: mfaList, error: mfaListErr } = await supabaseAdmin.auth.admin.mfa.listFactors({
        userId: demoUser.id,
      });
      if (!mfaListErr) {
        const factors = Array.isArray(mfaList?.factors)
          ? mfaList.factors
          : Array.isArray(mfaList?.all)
            ? mfaList.all
            : [];
        for (const factor of factors) {
          if (!factor?.id) continue;
          try {
            await supabaseAdmin.auth.admin.mfa.deleteFactor({
              id: factor.id,
              userId: demoUser.id,
            });
          } catch (delErr) {
            console.warn('[clubJaqkDemo24x7] demo MFA factor prune warning:', delErr?.message || delErr);
          }
        }
      }
    } catch (mfaErr) {
      console.warn('[clubJaqkDemo24x7] demo MFA listFactors skipped:', mfaErr?.message || mfaErr);
    }
  }

  // 4. Best-effort non-blocking profiles upsert
  try {
    const { error: profileUpsertErr } = await supabaseAdmin
      .from('profiles')
      .upsert(
        {
          id: demoUser.id,
          email: JAQK_DEMO_EMAIL,
          full_name: JAQK_DEMO_DISPLAY_NAME,
          display_name: JAQK_DEMO_DISPLAY_NAME,
        },
        { onConflict: 'id' },
      );
    if (profileUpsertErr) {
      console.warn('[clubJaqkDemo24x7] profiles upsert warning (non-fatal):', profileUpsertErr.message || profileUpsertErr);
    }
  } catch (profErr) {
    console.warn('[clubJaqkDemo24x7] profiles upsert skipped:', profErr?.message || profErr);
  }

  // 5. Upsert/update commander_staff row on venue_id = 1996 (only write pin_code when creating or forcePinReset)
  let demoStaff = existingStaff;
  const permissionsPayload = { ...JAQK_MANAGER_PERMISSIONS };

  if (existingStaff?.id) {
    const needsPinWrite = Boolean(forcePinReset || (!existingStaff.pin_hash && !existingStaff.pin_code));
    const { data: updatedStaff, error: staffUpdateErr } = await supabaseAdmin
      .from('commander_staff')
      .update({
        email: JAQK_DEMO_EMAIL,
        display_name: JAQK_DEMO_DISPLAY_NAME,
        role: 'manager',
        is_active: true,
        user_id: demoUser.id,
        linked_user_id: demoUser.id,
        permissions: permissionsPayload,
        ...(needsPinWrite ? { pin_code: JAQK_DEMO_PIN, pin_updated_at: nowIso } : {}),
      })
      .eq('id', existingStaff.id)
      .eq('venue_id', JAQK_VENUE_ID)
      .select()
      .maybeSingle();

    if (staffUpdateErr) {
      console.warn('[clubJaqkDemo24x7] staff update warning:', staffUpdateErr.message || staffUpdateErr);
    } else if (updatedStaff) {
      demoStaff = updatedStaff;
    }
  } else {
    const { data: insertedStaff, error: staffInsertErr } = await supabaseAdmin
      .from('commander_staff')
      .insert({
        venue_id: JAQK_VENUE_ID,
        email: JAQK_DEMO_EMAIL,
        display_name: JAQK_DEMO_DISPLAY_NAME,
        role: 'manager',
        is_active: true,
        user_id: demoUser.id,
        linked_user_id: demoUser.id,
        pin_code: JAQK_DEMO_PIN,
        pin_updated_at: nowIso,
        qr_code: `STAFF-${JAQK_VENUE_ID}-JAQKDEMO`,
        permissions: permissionsPayload,
      })
      .select()
      .maybeSingle();

    if (staffInsertErr) {
      console.warn('[clubJaqkDemo24x7] staff insert warning:', staffInsertErr.message || staffInsertErr);
    } else if (insertedStaff) {
      demoStaff = insertedStaff;
    }
  }

  // 6. Upsert commander_admin_pins (lowercase SHA-256 hex of `${demoUser.id}:1234`)
  const pinHash = await computeAdminPinSha256Hex(demoUser.id, JAQK_DEMO_PIN);
  const { error: adminPinErr } = await supabaseAdmin
    .from('commander_admin_pins')
    .upsert(
      {
        user_id: demoUser.id,
        pin_hash: pinHash,
        fail_count: 0,
        locked_until: null,
        updated_at: nowIso,
      },
      { onConflict: 'user_id' },
    );

  if (adminPinErr) {
    console.warn('[clubJaqkDemo24x7] commander_admin_pins upsert warning:', adminPinErr.message || adminPinErr);
  }

  return {
    user: demoUser,
    staff: demoStaff,
    pinHash,
  };
}

function selectCashTables(tables, count = 6) {
  const list = Array.isArray(tables) ? tables : [];
  const byNumber = new Map(list.map((t) => [Number(t.table_number), t]));
  const chosen = [];
  const usedIds = new Set();

  for (const spec of JAQK_CASH_GAME_SPECS.slice(0, count)) {
    const preferred = byNumber.get(spec.preferredTable);
    if (preferred && !usedIds.has(preferred.id)) {
      chosen.push({ table: preferred, spec });
      usedIds.add(preferred.id);
    } else {
      chosen.push({ table: null, spec });
    }
  }

  for (const slot of chosen) {
    if (slot.table) continue;
    const fallback = list.find((t) => !usedIds.has(t.id));
    if (fallback) {
      slot.table = fallback;
      usedIds.add(fallback.id);
    }
  }

  return chosen.filter((slot) => Boolean(slot.table));
}

function selectTournamentTables(tables, excludedTableIds, count = 3) {
  const list = Array.isArray(tables) ? tables : [];
  const byNumber = new Map(list.map((t) => [Number(t.table_number), t]));
  const chosen = [];
  const used = new Set(excludedTableIds || []);

  for (const preferredNum of JAQK_TOURNAMENT_TABLE_NUMBERS) {
    if (chosen.length >= count) break;
    const candidate = byNumber.get(preferredNum);
    if (candidate && !used.has(candidate.id)) {
      chosen.push(candidate);
      used.add(candidate.id);
    }
  }

  for (const t of list) {
    if (chosen.length >= count) break;
    if (!used.has(t.id)) {
      chosen.push(t);
      used.add(t.id);
    }
  }

  return chosen;
}

function computeBreathingPlayerCount(basePlayers, maxPlayers, breathBucket, slotIndex) {
  const cap = Math.min(9, Math.max(7, Number(maxPlayers) || 9));
  const floor = 7;
  const span = cap - floor + 1;
  const offset = (breathBucket + slotIndex * 2 + (Number(basePlayers) || 8)) % span;
  return Math.min(cap, Math.max(floor, floor + offset));
}

export function computeLiveTournamentClockState(tournament, nowMs) {
  const rawStart = tournament?.actual_start || tournament?.scheduled_start;
  const startMs = Date.parse(rawStart);
  const safeStartMs = Number.isFinite(startMs) ? startMs : nowMs;
  const elapsedMs = Math.max(0, nowMs - safeStartMs);
  const elapsedSeconds = Math.floor(elapsedMs / 1000);
  const computedLevel = 1 + Math.floor(elapsedMs / (15 * 60 * 1000));
  const levelTimeRemaining = 900 - (elapsedSeconds % 900);
  const entries = Math.max(8, Number(tournament?.current_entries) || 54);
  const startingChips = Math.max(5000, Number(tournament?.starting_chips) || 25000);
  const playersRemaining = Math.max(4, Math.round(entries * (1 - (computedLevel - 1) * 0.055)));
  const totalChips = Number(tournament?.total_chips_in_play) || entries * startingChips;
  const averageStack = Math.round(totalChips / Math.max(1, playersRemaining));
  const tablesRemaining = Math.max(1, Math.ceil(playersRemaining / 9));
  const lateRegLevels = Number(tournament?.late_registration_levels) || 6;

  return {
    computedLevel,
    levelTimeRemaining,
    lateRegOpen: computedLevel <= lateRegLevels,
    entries,
    playersRemaining,
    totalChips,
    averageStack,
    tablesRemaining,
  };
}

/**
 * Purges synthetic "Test ..." / "Sample ..." / placeholder member, waitlist,
 * tournament, and staff rows on `venue_id = 1996` so Club Commander surfaces
 * always display realistic human member and staff rosters.
 */
export async function purgeSyntheticClubJaqkRecords(supabaseAdmin, venueId = JAQK_VENUE_ID) {
  if (!supabaseAdmin) return { deletedMembers: 0, deletedWaitlist: 0, deletedTournaments: 0, renamedStaff: 0 };
  let deletedMembers = 0;
  let deletedWaitlist = 0;
  let deletedTournaments = 0;
  let renamedStaff = 0;

  try {
    const { data: memberRows, error: memberReadErr } = await supabaseAdmin
      .from('commander_members')
      .select('id, venue_id, member_number, first_name, last_name, email')
      .eq('venue_id', venueId)
      .limit(400);
    if (memberReadErr) {
      console.warn('[clubJaqkDemo24x7] member read warning:', memberReadErr.message || memberReadErr);
    }

    const members = Array.isArray(memberRows) ? memberRows : [];
    const badMembers = members.filter((m) =>
      isSyntheticCommanderPersonName(m.first_name, m.last_name, m.email),
    );
    for (const bad of badMembers) {
      const { error: delErr } = await supabaseAdmin
        .from('commander_members')
        .delete()
        .eq('id', bad.id)
        .eq('venue_id', venueId);
      if (!delErr) deletedMembers += 1;
    }

    const cleanCount = members.length - deletedMembers;
    if (venueId === JAQK_VENUE_ID && cleanCount < 8) {
      const existingNumbers = new Set(members.map((m) => String(m.member_number || '')));
      const missingSeeds = JAQK_SEED_MEMBERS
        .filter((seed) => !existingNumbers.has(seed.member_number))
        .map((seed) => ({ venue_id: JAQK_VENUE_ID, ...seed }));
      if (missingSeeds.length > 0) {
        const { error: seedMembersErr } = await supabaseAdmin
          .from('commander_members')
          .insert(missingSeeds);
        if (seedMembersErr) {
          console.warn('[clubJaqkDemo24x7] member seed warning:', seedMembersErr.message || seedMembersErr);
        }
      }
    }
  } catch (err) {
    console.warn('[clubJaqkDemo24x7] member hygiene warning:', err?.message || err);
  }

  try {
    const { data: wlRows, error: wlReadErr } = await supabaseAdmin
      .from('commander_waitlist')
      .select('id, player_name')
      .eq('venue_id', venueId)
      .limit(200);
    if (wlReadErr) {
      console.warn('[clubJaqkDemo24x7] waitlist hygiene read warning:', wlReadErr.message || wlReadErr);
    }
    for (const row of Array.isArray(wlRows) ? wlRows : []) {
      if (isSyntheticCommanderPersonName(row.player_name)) {
        const { error: delWlErr } = await supabaseAdmin
          .from('commander_waitlist')
          .delete()
          .eq('id', row.id)
          .eq('venue_id', venueId);
        if (!delWlErr) deletedWaitlist += 1;
      }
    }
  } catch (err) {
    console.warn('[clubJaqkDemo24x7] waitlist hygiene warning:', err?.message || err);
  }

  try {
    const { data: tRows, error: tReadErr } = await supabaseAdmin
      .from('commander_tournaments')
      .select('id, name')
      .eq('venue_id', venueId)
      .limit(120);
    if (tReadErr) {
      console.warn('[clubJaqkDemo24x7] tournament hygiene read warning:', tReadErr.message || tReadErr);
    }
    for (const row of Array.isArray(tRows) ? tRows : []) {
      if (SYNTHETIC_TOURNAMENT_NAME_RE.test(String(row.name || ''))) {
        const { error: delTErr } = await supabaseAdmin
          .from('commander_tournaments')
          .delete()
          .eq('id', row.id)
          .eq('venue_id', venueId);
        if (!delTErr) deletedTournaments += 1;
      }
    }
  } catch (err) {
    console.warn('[clubJaqkDemo24x7] tournament hygiene warning:', err?.message || err);
  }

  try {
    const { data: staffRows, error: staffReadErr } = await supabaseAdmin
      .from('commander_staff')
      .select('id, display_name, role')
      .eq('venue_id', venueId)
      .limit(60);
    if (staffReadErr) {
      console.warn('[clubJaqkDemo24x7] staff hygiene read warning:', staffReadErr.message || staffReadErr);
    }
    for (const sRow of Array.isArray(staffRows) ? staffRows : []) {
      if (String(sRow.role || '').toLowerCase() === 'owner') continue;
      const key = String(sRow.display_name || '').trim().toLowerCase();
      const replacement = STAFF_PLACEHOLDER_RENAMES[key];
      if (replacement && sRow.display_name !== replacement) {
        const { error: renErr } = await supabaseAdmin
          .from('commander_staff')
          .update({ display_name: replacement })
          .eq('id', sRow.id)
          .eq('venue_id', venueId);
        if (!renErr) renamedStaff += 1;
      }
    }
  } catch (err) {
    console.warn('[clubJaqkDemo24x7] staff hygiene warning:', err?.message || err);
  }

  return { deletedMembers, deletedWaitlist, deletedTournaments, renamedStaff };
}

/**
 * Autonomous 24/7 floor heartbeat for Club JAQK (`venue_id = 1996`).
 * Idempotently maintains 6 active cash games, 14-20 active demo waitlist players,
 * clean human-named member/staff rosters, and a 3-state live tournament schedule.
 */
export async function runClubJaqk24x7FloorHeartbeat(
  supabaseAdmin,
  { forceReset = false, now = new Date() } = {},
) {
  if (!supabaseAdmin) {
    throw new Error('Supabase Admin Client Is Required');
  }

  await purgeSyntheticClubJaqkRecords(supabaseAdmin, JAQK_VENUE_ID);

  const nowDate = now instanceof Date ? now : new Date(now);
  const nowMs = nowDate.getTime();
  const nowIso = nowDate.toISOString();
  const dealerBucket = Math.floor(nowMs / 1800000);
  const breathBucket = Math.floor(nowMs / 900000);

  // ── 1. Load tables & active dealer roster ─────────────────────────────────
  const [{ data: existingTables, error: tablesErr }, { data: dealerRows, error: dealersErr }] = await Promise.all([
    supabaseAdmin
      .from('commander_tables')
      .select('id, venue_id, table_number, table_name, max_seats, status, mode, current_game_id, tournament_id, game_type, stakes, occupied_seats, player_count')
      .eq('venue_id', JAQK_VENUE_ID)
      .order('table_number', { ascending: true }),
    supabaseAdmin
      .from('commander_staff')
      .select('id, display_name, role, is_active')
      .eq('venue_id', JAQK_VENUE_ID)
      .in('role', ['dealer', 'dualrate'])
      .eq('is_active', true)
      .order('id', { ascending: true }),
  ]);

  if (tablesErr) {
    console.warn('[clubJaqkDemo24x7] commander_tables read warning:', tablesErr.message || tablesErr);
  }
  if (dealersErr) {
    console.warn('[clubJaqkDemo24x7] dealer staff read warning:', dealersErr.message || dealersErr);
  }

  let tables = Array.isArray(existingTables) ? [...existingTables] : [];
  const dealers = Array.isArray(dealerRows) ? dealerRows : [];

  // Ensure standard floor tables exist if venue 1996 has fewer than 9 tables (e.g. fresh test DB)
  if (tables.length < 9) {
    const existingNums = new Set(tables.map((t) => Number(t.table_number)));
    const targetNums = [1, 2, 3, 4, 8, 12, 15, 16, 17];
    const missingTables = targetNums
      .filter((num) => !existingNums.has(num))
      .map((num) => ({
        venue_id: JAQK_VENUE_ID,
        table_number: num,
        table_name: `Table ${num}`,
        max_seats: 9,
        status: 'available',
        mode: 'cash',
      }));
    if (missingTables.length > 0) {
      const { data: createdTables, error: createTablesErr } = await supabaseAdmin
        .from('commander_tables')
        .insert(missingTables)
        .select('id, venue_id, table_number, table_name, max_seats, status, mode, current_game_id, tournament_id, game_type, stakes, occupied_seats, player_count');
      if (createTablesErr) {
        console.warn('[clubJaqkDemo24x7] table seed warning:', createTablesErr.message || createTablesErr);
      } else if (Array.isArray(createdTables)) {
        tables = [...tables, ...createdTables].sort((a, b) => Number(a.table_number) - Number(b.table_number));
      }
    }
  }

  const pickDealerId = (slotIdx) => {
    if (!dealers.length) return null;
    return dealers[(dealerBucket + slotIdx) % dealers.length]?.id || null;
  };

  // ── A. Cash Games & Tables (6 Active Cash Tables 24/7) ────────────────────
  const { data: runningGamesRaw, error: gamesReadErr } = await supabaseAdmin
    .from('commander_games')
    .select('id, venue_id, table_id, game_type, stakes, min_buyin, max_buyin, max_players, current_players, dealer_staff_id, status, started_at')
    .eq('venue_id', JAQK_VENUE_ID)
    .eq('status', 'running')
    .order('created_at', { ascending: true });

  if (gamesReadErr) {
    console.warn('[clubJaqkDemo24x7] commander_games read warning:', gamesReadErr.message || gamesReadErr);
  }

  let runningGames = Array.isArray(runningGamesRaw) ? [...runningGamesRaw] : [];
  const cashTableSlots = selectCashTables(tables, 6);
  const cashTableIds = new Set(cashTableSlots.map((s) => s.table.id));

  if (forceReset || runningGames.length < 5) {
    const ensuredGames = [];
    const retainedGameIds = new Set();
    for (let idx = 0; idx < cashTableSlots.length; idx += 1) {
      const { table, spec } = cashTableSlots[idx];
      const dealerStaffId = pickDealerId(idx);
      const existingOnTable = runningGames.find(
        (g) => String(g.table_id) === String(table.id) && !retainedGameIds.has(g.id),
      );

      let activeGame = existingOnTable || null;
      if (existingOnTable) {
        retainedGameIds.add(existingOnTable.id);
        const { data: updGame, error: updGameErr } = await supabaseAdmin
          .from('commander_games')
          .update({
            game_type: spec.game_type,
            stakes: spec.stakes,
            min_buyin: spec.min_buyin,
            max_buyin: spec.max_buyin,
            max_players: spec.max_players,
            current_players: spec.current_players,
            dealer_staff_id: dealerStaffId,
            status: 'running',
          })
          .eq('id', existingOnTable.id)
          .eq('venue_id', JAQK_VENUE_ID)
          .select()
          .maybeSingle();
        if (updGameErr) {
          console.warn('[clubJaqkDemo24x7] cash game update warning:', updGameErr.message || updGameErr);
        } else if (updGame) {
          activeGame = updGame;
        }
      } else {
        const { data: insGame, error: insGameErr } = await supabaseAdmin
          .from('commander_games')
          .insert({
            venue_id: JAQK_VENUE_ID,
            table_id: table.id,
            game_type: spec.game_type,
            stakes: spec.stakes,
            min_buyin: spec.min_buyin,
            max_buyin: spec.max_buyin,
            max_players: spec.max_players,
            current_players: spec.current_players,
            dealer_staff_id: dealerStaffId,
            status: 'running',
            started_at: new Date(nowMs - (45 + idx * 20) * 60 * 1000).toISOString(),
          })
          .select()
          .maybeSingle();
        if (insGameErr) {
          console.warn('[clubJaqkDemo24x7] cash game insert warning:', insGameErr.message || insGameErr);
        } else if (insGame) {
          activeGame = insGame;
          retainedGameIds.add(insGame.id);
        }
      }

      if (activeGame) {
        ensuredGames.push(activeGame);
        const { error: tblSyncErr } = await supabaseAdmin
          .from('commander_tables')
          .update({
            status: 'in_use',
            mode: 'cash',
            current_game_id: activeGame.id,
            tournament_id: null,
            game_type: spec.game_type.toUpperCase(),
            stakes: spec.stakes,
            occupied_seats: spec.current_players,
            player_count: spec.current_players,
          })
          .eq('id', table.id)
          .eq('venue_id', JAQK_VENUE_ID);
        if (tblSyncErr) {
          console.warn('[clubJaqkDemo24x7] cash table sync warning:', tblSyncErr.message || tblSyncErr);
        }
      }
    }

    // Close only rogue/duplicate running games outside the 6 canonical in-place cash games
    if (forceReset) {
      for (const oldGame of runningGames) {
        if (retainedGameIds.has(oldGame.id)) continue;
        const { error: closeErr } = await supabaseAdmin
          .from('commander_games')
          .update({ status: 'closed', closed_at: nowIso })
          .eq('id', oldGame.id)
          .eq('venue_id', JAQK_VENUE_ID);
        if (closeErr) {
          console.warn('[clubJaqkDemo24x7] forceReset close extra game warning:', closeErr.message || closeErr);
        }
      }
    }
    runningGames = ensuredGames;
  } else {
    // >= 5 games already running: rotate dealers every 30m and breathe player counts (7..9) every 15m
    const refreshedGames = [];
    for (let idx = 0; idx < runningGames.length; idx += 1) {
      const game = runningGames[idx];
      if (game.table_id) cashTableIds.add(game.table_id);
      const nextDealerId = pickDealerId(idx);
      const nextPlayers = computeBreathingPlayerCount(game.current_players, game.max_players, breathBucket, idx);

      const { data: breathedGame, error: breathErr } = await supabaseAdmin
        .from('commander_games')
        .update({
          dealer_staff_id: nextDealerId,
          current_players: nextPlayers,
        })
        .eq('id', game.id)
        .eq('venue_id', JAQK_VENUE_ID)
        .select()
        .maybeSingle();

      if (breathErr) {
        console.warn('[clubJaqkDemo24x7] cash game breathe warning:', breathErr.message || breathErr);
        refreshedGames.push(game);
      } else {
        refreshedGames.push(breathedGame || { ...game, dealer_staff_id: nextDealerId, current_players: nextPlayers });
      }

      if (game.table_id) {
        const { error: tblBreathErr } = await supabaseAdmin
          .from('commander_tables')
          .update({
            status: 'in_use',
            mode: 'cash',
            current_game_id: game.id,
            tournament_id: null,
            game_type: String(game.game_type || 'nlh').toUpperCase(),
            stakes: game.stakes || '1/3',
            occupied_seats: nextPlayers,
            player_count: nextPlayers,
          })
          .eq('id', game.table_id)
          .eq('venue_id', JAQK_VENUE_ID);
        if (tblBreathErr) {
          console.warn('[clubJaqkDemo24x7] cash table breathe warning:', tblBreathErr.message || tblBreathErr);
        }
      }
    }
    runningGames = refreshedGames;
  }

  // ── B. Active Waitlist (14-20 Active Waitlist Players 24/7) ───────────────
  const { data: waitlistRaw, error: waitlistReadErr } = await supabaseAdmin
    .from('commander_waitlist')
    .select('id, venue_id, game_id, game_type, stakes, player_name, player_phone, position, status, last_called_at, created_at')
    .eq('venue_id', JAQK_VENUE_ID)
    .in('status', ['waiting', 'called'])
    .order('position', { ascending: true });

  if (waitlistReadErr) {
    console.warn('[clubJaqkDemo24x7] commander_waitlist read warning:', waitlistReadErr.message || waitlistReadErr);
  }

  let activeWaitlist = Array.isArray(waitlistRaw) ? [...waitlistRaw] : [];
  const expiredCallCutoffMs = nowMs - 45 * 60 * 1000;

  const gameIdFor = (gameType, stakes) => {
    const hit = runningGames.find(
      (g) => String(g.game_type || '').toLowerCase() === gameType && String(g.stakes || '') === stakes,
    );
    return hit?.id || null;
  };

  if (forceReset) {
    // Re-hydrate canonical 16 waitlist rows IN-PLACE so concurrent tabs never see vanished row IDs
    const posByKey = new Map();
    const retainedWlIds = new Set();
    const rehydratedWaitlist = [];
    const toInsert = [];

    for (const seed of WAITLIST_SEED_PLAYERS) {
      const displayName = seed.displayName || seed.name;
      const key = `${seed.game_type}|${seed.stakes}`;
      const nextPos = (posByKey.get(key) || 0) + 1;
      posByKey.set(key, nextPos);
      const isCalled = seed.status === 'called';
      const targetGameId = gameIdFor(seed.game_type, seed.stakes);

      const existingWl = activeWaitlist.find(
        (r) =>
          !retainedWlIds.has(r.id)
          && (
            String(r.player_phone || '') === seed.phone
            || String(r.player_name || '').trim().toLowerCase() === displayName.toLowerCase()
          ),
      );

      if (existingWl) {
        retainedWlIds.add(existingWl.id);
        const { data: updWl, error: updWlErr } = await supabaseAdmin
          .from('commander_waitlist')
          .update({
            game_id: targetGameId,
            game_type: seed.game_type,
            stakes: seed.stakes,
            player_name: displayName,
            player_phone: seed.phone,
            position: nextPos,
            signup_method: seed.signup_method,
            status: isCalled ? 'called' : 'waiting',
            call_count: isCalled ? 1 : 0,
            last_called_at: isCalled ? nowIso : null,
            estimated_wait_minutes: seed.wait,
          })
          .eq('id', existingWl.id)
          .eq('venue_id', JAQK_VENUE_ID)
          .select('id, venue_id, game_id, game_type, stakes, player_name, player_phone, position, status, last_called_at')
          .maybeSingle();
        if (updWlErr) {
          console.warn('[clubJaqkDemo24x7] forceReset waitlist in-place update warning:', updWlErr.message || updWlErr);
          rehydratedWaitlist.push(existingWl);
        } else {
          rehydratedWaitlist.push(updWl || existingWl);
        }
      } else {
        toInsert.push({
          venue_id: JAQK_VENUE_ID,
          game_id: targetGameId,
          game_type: seed.game_type,
          stakes: seed.stakes,
          player_name: displayName,
          player_phone: seed.phone,
          position: nextPos,
          signup_method: seed.signup_method,
          status: isCalled ? 'called' : 'waiting',
          call_count: isCalled ? 1 : 0,
          last_called_at: isCalled ? nowIso : null,
          estimated_wait_minutes: seed.wait,
        });
      }
    }

    // Transition only non-canonical extra waitlist entries to seated on forceReset
    for (const extraRow of activeWaitlist) {
      if (retainedWlIds.has(extraRow.id)) continue;
      const { error: clearWlErr } = await supabaseAdmin
        .from('commander_waitlist')
        .update({ status: 'seated', seated_at: nowIso })
        .eq('id', extraRow.id)
        .eq('venue_id', JAQK_VENUE_ID);
      if (clearWlErr) {
        console.warn('[clubJaqkDemo24x7] forceReset extra waitlist seat warning:', clearWlErr.message || clearWlErr);
      }
    }

    if (toInsert.length > 0) {
      const { data: insertedWl, error: insertWlErr } = await supabaseAdmin
        .from('commander_waitlist')
        .insert(toInsert)
        .select('id, venue_id, game_id, game_type, stakes, player_name, player_phone, position, status, last_called_at');
      if (insertWlErr) {
        console.warn('[clubJaqkDemo24x7] waitlist seed insert warning:', insertWlErr.message || insertWlErr);
      } else if (Array.isArray(insertedWl)) {
        rehydratedWaitlist.push(...insertedWl);
      }
    }
    activeWaitlist = rehydratedWaitlist;
  } else {
    const kept = [];
    for (const row of activeWaitlist) {
      if (row.status === 'called') {
        const calledMs = Date.parse(row.last_called_at || row.created_at);
        if (Number.isFinite(calledMs) && calledMs < expiredCallCutoffMs) {
          const { error: expireWlErr } = await supabaseAdmin
            .from('commander_waitlist')
            .update({ status: 'seated', seated_at: nowIso })
            .eq('id', row.id)
            .eq('venue_id', JAQK_VENUE_ID);
          if (expireWlErr) {
            console.warn('[clubJaqkDemo24x7] expire called waitlist warning:', expireWlErr.message || expireWlErr);
          }
          continue;
        }
      }
      kept.push(row);
    }
    activeWaitlist = kept;

    if (activeWaitlist.length < 12) {
      // Build per-game position counters starting after any existing rows
      const posByKey = new Map();
      const existingNames = new Set(activeWaitlist.map((r) => String(r.player_name || '').toLowerCase()));
      for (const row of activeWaitlist) {
        const key = `${String(row.game_type || '').toLowerCase()}|${String(row.stakes || '')}`;
        posByKey.set(key, Math.max(posByKey.get(key) || 0, Number(row.position) || 0));
      }

      const toInsert = [];
      for (const seed of WAITLIST_SEED_PLAYERS) {
        if (activeWaitlist.length + toInsert.length >= 16) break;
        const displayName = seed.displayName || seed.name;
        if (existingNames.has(displayName.toLowerCase())) continue;
        const key = `${seed.game_type}|${seed.stakes}`;
        const nextPos = (posByKey.get(key) || 0) + 1;
        posByKey.set(key, nextPos);
        const isCalled = seed.status === 'called';
        toInsert.push({
          venue_id: JAQK_VENUE_ID,
          game_id: gameIdFor(seed.game_type, seed.stakes),
          game_type: seed.game_type,
          stakes: seed.stakes,
          player_name: displayName,
          player_phone: seed.phone,
          position: nextPos,
          signup_method: seed.signup_method,
          status: isCalled ? 'called' : 'waiting',
          call_count: isCalled ? 1 : 0,
          last_called_at: isCalled ? nowIso : null,
          estimated_wait_minutes: seed.wait,
        });
      }

      if (toInsert.length > 0) {
        const { data: insertedWl, error: insertWlErr } = await supabaseAdmin
          .from('commander_waitlist')
          .insert(toInsert)
          .select('id, venue_id, game_id, game_type, stakes, player_name, player_phone, position, status, last_called_at');
        if (insertWlErr) {
          console.warn('[clubJaqkDemo24x7] waitlist seed insert warning:', insertWlErr.message || insertWlErr);
        } else if (Array.isArray(insertedWl)) {
          activeWaitlist = [...activeWaitlist, ...insertedWl];
        }
      }
    }
  }

  // ── C. 24/7 Autonomous Tournaments (1 running + 1 registration + 1 completed today) ─
  const { data: tourneyRowsRaw, error: tourneyReadErr } = await supabaseAdmin
    .from('commander_tournaments')
    .select('id, venue_id, name, tournament_type, variant, status, buyin_amount, buyin_fee, bounty_amount, starting_chips, scheduled_start, actual_start, ended_at, current_level, level_time_remaining, current_entries, players_remaining, guaranteed_pool, actual_prizepool, paying_places, late_registration_levels, late_reg_open, tables_remaining, total_chips_in_play, average_stack, final_payouts, updated_at')
    .eq('venue_id', JAQK_VENUE_ID)
    .in('status', ['running', 'registration', 'scheduled', 'completed'])
    .order('scheduled_start', { ascending: false })
    .limit(60);

  if (tourneyReadErr) {
    console.warn('[clubJaqkDemo24x7] commander_tournaments read warning:', tourneyReadErr.message || tourneyReadErr);
  }

  const allTourneys = Array.isArray(tourneyRowsRaw) ? [...tourneyRowsRaw] : [];
  const staleRegCutoffMs = nowMs - 3 * 60 * 60 * 1000;

  // Cleanup stale registration/scheduled rows older than 3 hours so they never clutter Tournament Manager
  const freshRegistrationRows = [];
  let reusableRegRow = null;
  for (const t of allTourneys) {
    if (t.status === 'registration' || t.status === 'scheduled') {
      const schedMs = Date.parse(t.scheduled_start);
      const isFresh = Number.isFinite(schedMs) && schedMs >= staleRegCutoffMs;
      if (forceReset && isFresh && t.status === 'registration' && !reusableRegRow) {
        reusableRegRow = t;
        continue;
      }
      if (forceReset || !isFresh) {
        const { error: staleCancelErr } = await supabaseAdmin
          .from('commander_tournaments')
          .update({ status: 'cancelled', updated_at: nowIso })
          .eq('id', t.id)
          .eq('venue_id', JAQK_VENUE_ID);
        if (staleCancelErr) {
          console.warn('[clubJaqkDemo24x7] stale tournament cleanup warning:', staleCancelErr.message || staleCancelErr);
        }
        continue;
      }
      freshRegistrationRows.push(t);
    }
  }

  const runningCandidates = allTourneys
    .filter((t) => t.status === 'running')
    .sort((a, b) => Date.parse(b.actual_start || b.scheduled_start || 0) - Date.parse(a.actual_start || a.scheduled_start || 0));

  let activeRunning = runningCandidates[0] || null;
  let completedToday = allTourneys.find((t) => {
    if (t.status !== 'completed') return false;
    const endedMs = Date.parse(t.ended_at || t.updated_at || t.scheduled_start);
    return Number.isFinite(endedMs) && endedMs >= nowMs - 18 * 60 * 60 * 1000;
  }) || null;

  // Complete any duplicate running tournaments beyond the newest one
  for (const extraRunning of runningCandidates.slice(1)) {
    const { error: extraCompleteErr } = await supabaseAdmin
      .from('commander_tournaments')
      .update({
        status: 'completed',
        ended_at: nowIso,
        players_remaining: 1,
        tables_remaining: 0,
        late_reg_open: false,
        level_time_remaining: 0,
        final_payouts: [...JAQK_SAMPLE_FINAL_PAYOUTS],
        updated_at: nowIso,
      })
      .eq('id', extraRunning.id)
      .eq('venue_id', JAQK_VENUE_ID);
    if (extraCompleteErr) {
      console.warn('[clubJaqkDemo24x7] extra running tournament close warning:', extraCompleteErr.message || extraCompleteErr);
    }
  }

  const freeTournamentTables = async (tournamentId) => {
    if (!tournamentId) return;
    const { error: freeTblErr } = await supabaseAdmin
      .from('commander_tables')
      .update({
        status: 'available',
        mode: 'cash',
        tournament_id: null,
        occupied_seats: 0,
        player_count: 0,
      })
      .eq('venue_id', JAQK_VENUE_ID)
      .eq('tournament_id', tournamentId);
    if (freeTblErr) {
      console.warn('[clubJaqkDemo24x7] free tournament tables warning:', freeTblErr.message || freeTblErr);
    }
  };

  const assignTournamentTables = async (tournamentId) => {
    if (!tournamentId) return;
    const tourneyTables = selectTournamentTables(tables, cashTableIds, 3);
    for (const tbl of tourneyTables) {
      const { error: assignErr } = await supabaseAdmin
        .from('commander_tables')
        .update({
          status: 'in_use',
          mode: 'tournament',
          tournament_id: tournamentId,
          current_game_id: null,
          occupied_seats: 8,
          player_count: 8,
        })
        .eq('id', tbl.id)
        .eq('venue_id', JAQK_VENUE_ID);
      if (assignErr) {
        console.warn('[clubJaqkDemo24x7] assign tournament table warning:', assignErr.message || assignErr);
      }
    }
  };

  const liveState = activeRunning ? computeLiveTournamentClockState(activeRunning, nowMs) : null;
  const needsRolloverSpawn = Boolean(!activeRunning || (!forceReset && liveState && liveState.computedLevel > 15));

  if (forceReset && activeRunning) {
    // Re-hydrate active running tournament IN-PLACE to Level 3 so concurrent visitors keep a stable tournament ID
    const freshStartIso = new Date(nowMs - 36 * 60 * 1000).toISOString();
    const { data: rehydratedRunning, error: rehydrateRunErr } = await supabaseAdmin
      .from('commander_tournaments')
      .update({
        name: 'Club JAQK 24/7 Live Deepstack Championship',
        tournament_type: 'freezeout',
        variant: 'nlh',
        status: 'running',
        buyin_amount: 200,
        buyin_fee: 30,
        starting_chips: 25000,
        actual_start: freshStartIso,
        scheduled_start: freshStartIso,
        current_level: 3,
        level_time_remaining: 540,
        current_entries: 54,
        players_remaining: 41,
        guaranteed_pool: 10000,
        actual_prizepool: 10800,
        paying_places: 7,
        late_registration_levels: 6,
        late_reg_open: true,
        tables_remaining: 5,
        total_chips_in_play: 1350000,
        average_stack: 32926,
        blind_structure: [...JAQK_TDA_16_BLIND_STRUCTURE],
        payout_structure: [...JAQK_PAYOUT_STRUCTURE],
        broadcast_to_smarter: false,
        updated_at: nowIso,
      })
      .eq('id', activeRunning.id)
      .eq('venue_id', JAQK_VENUE_ID)
      .select()
      .maybeSingle();

    if (rehydrateRunErr) {
      console.warn('[clubJaqkDemo24x7] forceReset running tournament in-place warning:', rehydrateRunErr.message || rehydrateRunErr);
    } else if (rehydratedRunning) {
      activeRunning = rehydratedRunning;
    }
    await assignTournamentTables(activeRunning.id);
  } else if (needsRolloverSpawn) {
    if (activeRunning) {
      const { data: rolledCompleted, error: rollErr } = await supabaseAdmin
        .from('commander_tournaments')
        .update({
          status: 'completed',
          ended_at: nowIso,
          players_remaining: 1,
          tables_remaining: 0,
          late_reg_open: false,
          level_time_remaining: 0,
          final_payouts: [...JAQK_SAMPLE_FINAL_PAYOUTS],
          updated_at: nowIso,
        })
        .eq('id', activeRunning.id)
        .eq('venue_id', JAQK_VENUE_ID)
        .select()
        .maybeSingle();
      if (rollErr) {
        console.warn('[clubJaqkDemo24x7] tournament rollover completion warning:', rollErr.message || rollErr);
      } else if (rolledCompleted) {
        completedToday = rolledCompleted;
      }
      await freeTournamentTables(activeRunning.id);
    }

    const freshStartIso = new Date(nowMs - 36 * 60 * 1000).toISOString();
    const { data: createdRunning, error: createRunErr } = await supabaseAdmin
      .from('commander_tournaments')
      .insert({
        venue_id: JAQK_VENUE_ID,
        name: 'Club JAQK 24/7 Live Deepstack Championship',
        tournament_type: 'freezeout',
        variant: 'nlh',
        status: 'running',
        buyin_amount: 200,
        buyin_fee: 30,
        starting_chips: 25000,
        actual_start: freshStartIso,
        scheduled_start: freshStartIso,
        current_level: 3,
        level_time_remaining: 540,
        current_entries: 54,
        players_remaining: 41,
        guaranteed_pool: 10000,
        actual_prizepool: 10800,
        paying_places: 7,
        late_registration_levels: 6,
        late_reg_open: true,
        tables_remaining: 5,
        total_chips_in_play: 1350000,
        average_stack: 32926,
        blind_structure: [...JAQK_TDA_16_BLIND_STRUCTURE],
        payout_structure: [...JAQK_PAYOUT_STRUCTURE],
        broadcast_to_smarter: false,
        updated_at: nowIso,
      })
      .select()
      .maybeSingle();

    if (createRunErr) {
      console.warn('[clubJaqkDemo24x7] create running tournament warning:', createRunErr.message || createRunErr);
    } else if (createdRunning) {
      activeRunning = createdRunning;
      await assignTournamentTables(createdRunning.id);
    }
  } else if (activeRunning && liveState) {
    const { data: tickedRunning, error: tickErr } = await supabaseAdmin
      .from('commander_tournaments')
      .update({
        current_level: liveState.computedLevel,
        level_time_remaining: liveState.levelTimeRemaining,
        late_reg_open: liveState.lateRegOpen,
        players_remaining: liveState.playersRemaining,
        average_stack: liveState.averageStack,
        tables_remaining: liveState.tablesRemaining,
        total_chips_in_play: liveState.totalChips,
        updated_at: nowIso,
      })
      .eq('id', activeRunning.id)
      .eq('venue_id', JAQK_VENUE_ID)
      .select()
      .maybeSingle();

    if (tickErr) {
      console.warn('[clubJaqkDemo24x7] tick running tournament warning:', tickErr.message || tickErr);
      activeRunning = {
        ...activeRunning,
        current_level: liveState.computedLevel,
        level_time_remaining: liveState.levelTimeRemaining,
        late_reg_open: liveState.lateRegOpen,
        players_remaining: liveState.playersRemaining,
        average_stack: liveState.averageStack,
        tables_remaining: liveState.tablesRemaining,
      };
    } else if (tickedRunning) {
      activeRunning = tickedRunning;
    }
    await assignTournamentTables(activeRunning.id);
  }

  // Ensure 1 open `registration` tournament starting between now + 20m and now + 120m
  let activeRegistering = freshRegistrationRows.find((t) => {
    if (t.status !== 'registration') return false;
    const schedMs = Date.parse(t.scheduled_start);
    return Number.isFinite(schedMs) && schedMs >= nowMs + 20 * 60 * 1000 && schedMs <= nowMs + 120 * 60 * 1000;
  }) || null;

  if (!activeRegistering && forceReset && reusableRegRow) {
    const regStartIso = new Date(nowMs + 55 * 60 * 1000).toISOString();
    const { data: rehydratedReg, error: rehydrateRegErr } = await supabaseAdmin
      .from('commander_tournaments')
      .update({
        name: 'Club JAQK Nightly $5K GTD Bounty Turbo',
        tournament_type: 'bounty',
        variant: 'nlh',
        status: 'registration',
        buyin_amount: 130,
        buyin_fee: 20,
        bounty_amount: 50,
        starting_chips: 20000,
        scheduled_start: regStartIso,
        current_level: 0,
        current_entries: 22,
        players_remaining: 22,
        guaranteed_pool: 5000,
        actual_prizepool: 5000,
        paying_places: 5,
        late_registration_levels: 6,
        late_reg_open: true,
        updated_at: nowIso,
      })
      .eq('id', reusableRegRow.id)
      .eq('venue_id', JAQK_VENUE_ID)
      .select()
      .maybeSingle();
    if (rehydrateRegErr) {
      console.warn('[clubJaqkDemo24x7] forceReset registration tournament in-place warning:', rehydrateRegErr.message || rehydrateRegErr);
      activeRegistering = reusableRegRow;
    } else if (rehydratedReg) {
      activeRegistering = rehydratedReg;
    }
  }

  if (!activeRegistering) {
    // Cancel any past-window registration row (< now + 20m) before seeding the fresh +55m registration event
    for (const nearRow of freshRegistrationRows) {
      const schedMs = Date.parse(nearRow.scheduled_start);
      if (!Number.isFinite(schedMs) || schedMs < nowMs + 20 * 60 * 1000) {
        const { error: nearCancelErr } = await supabaseAdmin
          .from('commander_tournaments')
          .update({ status: 'cancelled', updated_at: nowIso })
          .eq('id', nearRow.id)
          .eq('venue_id', JAQK_VENUE_ID);
        if (nearCancelErr) {
          console.warn('[clubJaqkDemo24x7] past-window registration cancel warning:', nearCancelErr.message || nearCancelErr);
        }
      }
    }

    const regStartIso = new Date(nowMs + 55 * 60 * 1000).toISOString();
    const { data: createdReg, error: createRegErr } = await supabaseAdmin
      .from('commander_tournaments')
      .insert({
        venue_id: JAQK_VENUE_ID,
        name: 'Club JAQK Nightly $5K GTD Bounty Turbo',
        tournament_type: 'bounty',
        variant: 'nlh',
        status: 'registration',
        buyin_amount: 130,
        buyin_fee: 20,
        bounty_amount: 50,
        starting_chips: 20000,
        scheduled_start: regStartIso,
        current_level: 0,
        current_entries: 22,
        players_remaining: 22,
        guaranteed_pool: 5000,
        actual_prizepool: 5000,
        paying_places: 5,
        late_registration_levels: 6,
        late_reg_open: true,
        blind_structure: [...JAQK_TDA_16_BLIND_STRUCTURE],
        payout_structure: [...JAQK_PAYOUT_STRUCTURE],
        broadcast_to_smarter: false,
        updated_at: nowIso,
      })
      .select()
      .maybeSingle();

    if (createRegErr) {
      console.warn('[clubJaqkDemo24x7] create registration tournament warning:', createRegErr.message || createRegErr);
    } else if (createdReg) {
      activeRegistering = createdReg;
    }
  }

  // Ensure 1 `completed` tournament within the last 18 hours with `final_payouts` populated
  if (!completedToday) {
    const compStartIso = new Date(nowMs - 7 * 60 * 60 * 1000).toISOString();
    const compEndIso = new Date(nowMs - 2 * 60 * 60 * 1000).toISOString();
    const { data: createdComp, error: createCompErr } = await supabaseAdmin
      .from('commander_tournaments')
      .insert({
        venue_id: JAQK_VENUE_ID,
        name: 'Club JAQK Morning High-Hand Deepstack',
        tournament_type: 'freezeout',
        variant: 'nlh',
        status: 'completed',
        buyin_amount: 150,
        buyin_fee: 25,
        starting_chips: 20000,
        scheduled_start: compStartIso,
        actual_start: compStartIso,
        ended_at: compEndIso,
        current_level: 15,
        level_time_remaining: 0,
        current_entries: 48,
        players_remaining: 1,
        tables_remaining: 0,
        guaranteed_pool: 5000,
        actual_prizepool: 7200,
        paying_places: 5,
        late_registration_levels: 6,
        late_reg_open: false,
        total_chips_in_play: 960000,
        average_stack: 960000,
        blind_structure: [...JAQK_TDA_16_BLIND_STRUCTURE],
        payout_structure: [...JAQK_PAYOUT_STRUCTURE],
        final_payouts: [...JAQK_SAMPLE_FINAL_PAYOUTS],
        broadcast_to_smarter: false,
        updated_at: nowIso,
      })
      .select()
      .maybeSingle();

    if (createCompErr) {
      console.warn('[clubJaqkDemo24x7] create completed tournament warning:', createCompErr.message || createCompErr);
    } else if (createdComp) {
      completedToday = createdComp;
    }
  }

  return {
    ok: true,
    venueId: JAQK_VENUE_ID,
    venueName: 'Club JAQK',
    heartbeatAt: nowIso,
    runningCashGamesCount: runningGames.length,
    activeWaitlistCount: activeWaitlist.length,
    liveTournament: activeRunning
      ? {
          id: activeRunning.id,
          name: activeRunning.name,
          currentLevel: Number(activeRunning.current_level) || 3,
          levelTimeRemaining: Number(activeRunning.level_time_remaining) || 540,
          entries: Number(activeRunning.current_entries) || 54,
          playersRemaining: Number(activeRunning.players_remaining) || 41,
          prizePool: Number(activeRunning.actual_prizepool || activeRunning.guaranteed_pool) || 10800,
        }
      : null,
    registeringTournament: activeRegistering
      ? {
          id: activeRegistering.id,
          name: activeRegistering.name,
          scheduledStart: activeRegistering.scheduled_start,
          entries: Number(activeRegistering.current_entries) || 22,
          guaranteedPool: Number(activeRegistering.guaranteed_pool) || 5000,
        }
      : null,
    completedTournament: completedToday
      ? {
          id: completedToday.id,
          name: completedToday.name,
        }
      : null,
  };
}
