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

import { withScheduledBreaks } from './structureValidation';
import {
  PROSPECT_CONTEXT_SESSION_KEY,
  GM_TOUR_SESSION_KEY,
  TESTED_SETUP_HANDOFF_SESSION_KEY,
  DEFAULT_JAQK_TESTED_STAKES_SUMMARY,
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
  readTabTestedSetupHandoff,
  saveTabTestedSetupHandoff,
  buildSelfServeTrialRegisterHref,
  resolveRegisterProspectPrefill,
} from './clubJaqkDemoProspect';
import {
  CLUB_JAQK_VENUE_ID,
  JAQK_CANONICAL_GAME_TYPES,
  JAQK_CANONICAL_DESK_GAME_TYPES,
  assertClubJaqkVenueOnly,
  assertClubJaqkOnlyVenueId,
  cleanupClubJaqkMemberDependencies,
  syncClubJaqkCanonicalGameTypes,
  registerClubJaqkWarmCacheInvalidator,
  invalidateClubJaqkWarmLaunchCache,
  getClubJaqkCentralDateKey,
  formatClubJaqkResetEpochToken,
  computeCanonicalMemberTimeBalanceMinutes,
  computeCanonicalMemberCompBalance,
  readClubJaqkResetMetadata,
  resetClubJaqkToFactoryDefault as runClubJaqkFactoryWipeAndMemberReset,
  tidyStaleExcessClubJaqkRecords,
} from './clubJaqkDailyFactoryReset';
import { businessDateKey } from './businessDate';
import { placeMemberTag, resolveMemberCashTag } from './cashMemberTag';
import { invalidateDeviceRevocationCache } from './deviceCredential';
import {
  JAQK_SAFE_AVATAR_URL,
  checkClubJaqk24x7FloorFreshness,
  syncClubJaqkSecondaryModules,
} from './clubJaqkDemoSecondaryModules';
import {
  JAQK_SANDBOX_DRY_RUN_MESSAGE,
  JAQK_SERVICE_MENU_SPECS,
  JAQK_REWARD_STORE_SPECS,
  buildClubJaqkTop6PayoutStructure,
  isClubJaqkProtectedDemoMutation,
  syncClubJaqkEnterpriseModules,
  ensureClubJaqkEnterpriseModules,
} from './clubJaqkDemoEnterpriseModules';

export {
  JAQK_SAFE_AVATAR_URL,
  checkClubJaqk24x7FloorFreshness,
  syncClubJaqkSecondaryModules,
  JAQK_SANDBOX_DRY_RUN_MESSAGE,
  JAQK_SERVICE_MENU_SPECS,
  JAQK_REWARD_STORE_SPECS,
  buildClubJaqkTop6PayoutStructure,
  isClubJaqkProtectedDemoMutation,
  syncClubJaqkEnterpriseModules,
  ensureClubJaqkEnterpriseModules,
};

export {
  PROSPECT_CONTEXT_SESSION_KEY,
  GM_TOUR_SESSION_KEY,
  TESTED_SETUP_HANDOFF_SESSION_KEY,
  DEFAULT_JAQK_TESTED_STAKES_SUMMARY,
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
  readTabTestedSetupHandoff,
  saveTabTestedSetupHandoff,
  buildSelfServeTrialRegisterHref,
  resolveRegisterProspectPrefill,
  CLUB_JAQK_VENUE_ID,
  JAQK_CANONICAL_GAME_TYPES,
  JAQK_CANONICAL_DESK_GAME_TYPES,
  assertClubJaqkVenueOnly,
  assertClubJaqkOnlyVenueId,
  cleanupClubJaqkMemberDependencies,
  syncClubJaqkCanonicalGameTypes,
  registerClubJaqkWarmCacheInvalidator,
  invalidateClubJaqkWarmLaunchCache,
  getClubJaqkCentralDateKey,
  formatClubJaqkResetEpochToken,
  computeCanonicalMemberTimeBalanceMinutes,
  computeCanonicalMemberCompBalance,
  readClubJaqkResetMetadata,
  tidyStaleExcessClubJaqkRecords,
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

const JAQK_FIRST_NAMES = Object.freeze([
  'Marcus', 'Sarah', 'James', 'Emily', 'David', 'Olivia', 'Michael', 'Jessica',
  'Daniel', 'Ashley', 'Christopher', 'Amanda', 'Robert', 'Stephanie', 'Kevin', 'Megan',
  'Anthony', 'Lauren', 'Brian', 'Nicole', 'Jason', 'Rachel', 'Ryan', 'Samantha',
  'Matthew', 'Hannah', 'Nicholas', 'natalia', 'Jonathan', 'Victoria', 'Andrew', 'Sophia',
  'Joshua', 'Grace', 'Brandon', 'Natalie', 'Justin', 'Chloe', 'Tyler', 'Maya',
  'Alexander', 'Claire', 'Zachary', 'Elena', 'Benjamin', 'Camila', 'Samuel', 'Audrey',
  'Gregory', 'lucia', 'Patrick', 'Valeria', 'Kenneth', 'Eva', 'Stephen', 'Naomi',
  'Edward', 'Lydia', 'Ronald', 'Clara', 'Timothy', 'Serena', 'Jeffrey', 'Ruby',
  'Frank', 'iris', 'Scott', 'Nina', 'Eric', 'Carmen', 'Raymond', 'helena',
  'Julian', 'Tessa', 'Dominic', 'Bianca', 'Vincent', 'Sabrina', 'Adrian', 'celeste',
  'Damian', 'Miriam', 'Xavier', 'Fiona', 'Gavin', 'Noelle', 'Tristan', 'Vera',
  'Miles', 'Daria', 'Cole', 'Sienna', 'Lucas', 'Keira', 'Owen', 'Elise',
]);

const JAQK_LAST_NAMES = Object.freeze([
  'Chen', 'Rodriguez', 'Williams', 'Nakamura', 'Okonkwo', 'Martin', 'Patel', 'Thompson',
  'Kim', 'Garcia', 'Lee', 'Johnson', 'Nguyen', 'Brown', 'Davis', 'Wilson',
  'Moore', 'Taylor', 'Anderson', 'White', 'Harris', 'Sanchez', 'Clark', 'Ramirez',
  'Lewis', 'Robinson', 'Walker', 'Young', 'Allen', 'King', 'Wright', 'Scott',
  'Torres', 'Hill', 'Flores', 'Green', 'Adams', 'Nelson', 'Baker', 'Hall',
  'Rivera', 'Campbell', 'Mitchell', 'Carter', 'Roberts', 'Gomez', 'Phillips', 'Evans',
  'Turner', 'Diaz', 'Parker', 'Cruz', 'Edwards', 'Collins', 'Reyes', 'Stewart',
  'Morris', 'Morales', 'Murphy', 'Cook', 'Rogers', 'Gutierrez', 'Ortiz', 'Morgan',
  'Cooper', 'Peterson', 'Bailey', 'Reed', 'Kelly', 'Howard', 'Ramos', 'Cox',
  'Ward', 'Richardson', 'Watson', 'Brooks', 'Chavez', 'Wood', 'James', 'Bennett',
  'Gray', 'Mendoza', 'Ruiz', 'Hughes', 'Price', 'Alvarez', 'Castillo', 'Sanders',
  ' Moreno', 'Ross', 'Foster', 'Sullivan', 'Powell', 'Jenkins', 'Perry', 'Russell',
]);

const JAQK_MEMBER_DOMAINS = Object.freeze(['gmail.com', 'outlook.com', 'icloud.com', 'yahoo.com']);
const JAQK_MEMBER_TIERS = Object.freeze(['vip', 'gold', 'standard', 'vip', 'gold', 'standard', 'gold', 'standard']);

function capitalizeHumanToken(raw) {
  const clean = String(raw || '').trim();
  if (!clean) return 'Player';
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

const JAQK_SEED_MEMBERS = Object.freeze(
  Array.from({ length: 96 }, (_, idx) => {
    const first = capitalizeHumanToken(JAQK_FIRST_NAMES[idx % JAQK_FIRST_NAMES.length]);
    const last = capitalizeHumanToken(JAQK_LAST_NAMES[idx % JAQK_LAST_NAMES.length]);
    const numStr = String(idx + 1).padStart(5, '0');
    const domain = JAQK_MEMBER_DOMAINS[idx % JAQK_MEMBER_DOMAINS.length];
    return Object.freeze({
      member_number: `JAQK-${numStr}`,
      first_name: first,
      last_name: last,
      email: `${first.toLowerCase()}.${last.toLowerCase()}${idx >= 8 ? idx + 1 : ''}@${domain}`,
      phone: `+1555900${String(1101 + idx)}`,
      membership_tier: JAQK_MEMBER_TIERS[idx % JAQK_MEMBER_TIERS.length],
      membership_status: 'active',
      qr_code: `CMD-${JAQK_VENUE_ID}-JAQK${numStr}`,
    });
  }),
);

export const JAQK_TOURNAMENT_PRIMARY_TABLES = Object.freeze([15, 16, 17]);
export const JAQK_TOURNAMENT_SECONDARY_TABLES = Object.freeze([18, 19]);
export const JAQK_SECONDARY_TOURNAMENT_NAME = 'Club JAQK 24/7 PLO Six-Max Bounty';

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
  { preferredTable: 1, game_type: 'nlh', stakes: '1/2', min_buyin: 100, max_buyin: 300, max_players: 9, current_players: 8 },
  { preferredTable: 2, game_type: 'nlh', stakes: '1/2', min_buyin: 100, max_buyin: 500, max_players: 9, current_players: 8 },
  { preferredTable: 3, game_type: 'nlh', stakes: '2/5', min_buyin: 300, max_buyin: 1500, max_players: 9, current_players: 9 },
  { preferredTable: 4, game_type: 'plo', stakes: '1/2/5', min_buyin: 200, max_buyin: 1000, max_players: 9, current_players: 8 },
  { preferredTable: 8, game_type: 'plo', stakes: '2/5/10', min_buyin: 500, max_buyin: 2500, max_players: 8, current_players: 7 },
  { preferredTable: 12, game_type: 'nlh', stakes: '5/10', min_buyin: 1000, max_buyin: 5000, max_players: 9, current_players: 8 },
]);

export const JAQK_TOURNAMENT_TABLE_NUMBERS = Object.freeze([15, 16, 17, 18, 19]);

// A break is 15 minutes, the same as a level, so computeLiveTournamentClockState can count it as one row.
export const JAQK_TDA_BLIND_STRUCTURE = Object.freeze(withScheduledBreaks([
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
  { level: 17, small_blind: 10000, big_blind: 20000, ante: 20000, duration_minutes: 15, duration: 15 },
  { level: 18, small_blind: 12000, big_blind: 24000, ante: 24000, duration_minutes: 15, duration: 15 },
  { level: 19, small_blind: 15000, big_blind: 30000, ante: 30000, duration_minutes: 15, duration: 15 },
  { level: 20, small_blind: 20000, big_blind: 40000, ante: 40000, duration_minutes: 15, duration: 15 },
]));

export const JAQK_PAYOUT_STRUCTURE = Object.freeze([
  { place: 1, percentage: 35, amount: 3500 },
  { place: 2, percentage: 22, amount: 2200 },
  { place: 3, percentage: 16, amount: 1600 },
  { place: 4, percentage: 12, amount: 1200 },
  { place: 5, percentage: 9, amount: 900 },
  { place: 6, percentage: 6, amount: 600 },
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
  { name: 'Samantha Reyes', game_type: 'nlh', stakes: '1/2', phone: '+15559001002', signup_method: 'app', status: 'called', wait: 0 },
  { name: 'Derek Holloway', game_type: 'nlh', stakes: '1/2', phone: '+15559001003', signup_method: 'kiosk', status: 'waiting', wait: 8 },
  { name: 'Trevor Chen', game_type: 'nlh', stakes: '1/2', phone: '+15559001004', signup_method: 'app', status: 'waiting', wait: 15 },
  { name: 'Nadia Kowalski', game_type: 'nlh', stakes: '1/2', phone: '+15559001005', signup_method: 'walk_in', status: 'waiting', wait: 22 },
  { name: 'Malik Henderson', game_type: 'nlh', stakes: '1/2', phone: '+15559001006', signup_method: 'kiosk', status: 'waiting', wait: 30 },
  { name: 'Lauren Callahan', game_type: 'nlh', stakes: '1/2', phone: '+15559001007', signup_method: 'app', status: 'waiting', wait: 10 },
  { name: 'Victor Alvarez', game_type: 'nlh', stakes: '1/2', phone: '+15559001008', signup_method: 'kiosk', status: 'waiting', wait: 18 },
  { name: 'Brandon Cho', game_type: 'nlh', stakes: '1/2', phone: '+15559001009', signup_method: 'staff', status: 'waiting', wait: 25 },
  { name: 'Hannah Sterling', game_type: 'nlh', stakes: '1/2', phone: '+15559001010', signup_method: 'app', status: 'waiting', wait: 32 },
  { name: 'Gabriel Morales', game_type: 'nlh', stakes: '2/5', phone: '+15559001011', signup_method: 'app', status: 'waiting', wait: 12 },
  { name: 'Avery Lindqvist', game_type: 'nlh', stakes: '2/5', phone: '+15559001012', signup_method: 'kiosk', status: 'waiting', wait: 20 },
  { name: 'Damon Pritchard', game_type: 'nlh', stakes: '2/5', phone: '+15559001013', signup_method: 'walk_in', status: 'waiting', wait: 28 },
  { name: 'celeste_n', displayName: 'Celeste Navarro', game_type: 'plo', stakes: '1/2/5', phone: '+15559001014', signup_method: 'app', status: 'waiting', wait: 14 },
  { name: 'Roman Gallagher', game_type: 'plo', stakes: '2/5/10', phone: '+15559001015', signup_method: 'kiosk', status: 'waiting', wait: 24 },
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
      : ['1/2', '2/5', '1/2/5', '2/5/10', '5/10'],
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

  // 4. Best-effort non-blocking profiles upsert (clears any relative /avatars/* URL that 404s on commander.smarter.poker)
  try {
    const { error: profileUpsertErr } = await supabaseAdmin
      .from('profiles')
      .upsert(
        {
          id: demoUser.id,
          email: JAQK_DEMO_EMAIL,
          full_name: JAQK_DEMO_DISPLAY_NAME,
          display_name: JAQK_DEMO_DISPLAY_NAME,
          avatar_url: JAQK_SAFE_AVATAR_URL,
          arena_avatar_url: null,
          use_avatar_as_profile_pic: false,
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
    const expectedDemoQr = `STAFF-${JAQK_VENUE_ID}-JAQKDEMO`;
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
        ...(existingStaff.qr_code !== expectedDemoQr ? { qr_code: expectedDemoQr } : {}),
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

function selectTournamentTables(tables, excludedTableIds, count = 3, preferredNums = JAQK_TOURNAMENT_PRIMARY_TABLES) {
  const list = Array.isArray(tables) ? tables : [];
  const byNumber = new Map(list.map((t) => [Number(t.table_number), t]));
  const chosen = [];
  const used = new Set(excludedTableIds || []);

  for (const preferredNum of preferredNums) {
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
  const rawCap = Math.min(9, Math.max(7, Number(maxPlayers) || 9));
  // Cap Main Table 1 (slotIndex === 0) at 8 of 9 seats so Seat 9 stays open
  // and /commander/must-move always shows an actionable Ready Move from Feeder Table 2 -> Main Table 1.
  const cap = slotIndex === 0 ? Math.min(8, rawCap) : rawCap;
  const floor = 7;
  const span = cap - floor + 1;
  const offset = (breathBucket + slotIndex * 2 + (Number(basePlayers) || 8)) % span;
  return Math.min(cap, Math.max(floor, floor + offset));
}

function formatChicagoDateKey(dateObj) {
  return businessDateKey(dateObj, 'America/Chicago', 0);
}

function buildDeterministicUuid(seedIndex) {
  const hex = Math.max(1, Number(seedIndex) || 1).toString(16).padStart(12, '0').slice(-12);
  return `91962407-1996-4247-8247-${hex}`;
}

function computeRealisticCashStack(minBuyin, maxBuyin, tableIdx, seatNum, breathBucket) {
  const lo = Math.max(100, Number(minBuyin) || 100);
  const hi = Math.max(lo * 2, Number(maxBuyin) || 500);
  const ratio = (((tableIdx * 7 + seatNum * 13 + breathBucket * 3) % 17) + 3) / 20;
  const raw = lo + (hi - lo) * ratio;
  return Math.max(lo, Math.round(raw / 5) * 5);
}

/**
 * Distributes `totalChips` across `activeCount` surviving tournament players with
 * realistic varied stacks that sum EXACTLY to `totalChips` (single-chip conservation
 * required by `commander_chip_count_fits_issued` and `withChipsIssued`).
 */
export function distributeExactTournamentStacks(totalChips, activeCount, seedOffset = 0) {
  const count = Math.max(1, Math.floor(Number(activeCount) || 1));
  const target = Math.max(count * 500, Math.floor(Number(totalChips) || count * 25000));
  if (count === 1) return [target];

  const weights = Array.from({ length: count }, (_, idx) => {
    const wave = ((idx * 11 + seedOffset * 5) % 13) + 6; // 6..18 (3x chip-leader spread)
    return wave;
  });
  const weightSum = weights.reduce((s, w) => s + w, 0);
  const stacks = weights.map((w) => Math.max(500, Math.floor(((target * w) / weightSum) / 100) * 100));
  let allocated = stacks.reduce((s, v) => s + v, 0);
  let remainder = target - allocated;
  let cursor = 0;
  while (remainder !== 0 && cursor < count * 8) {
    const idx = cursor % count;
    if (remainder > 0) {
      const step = Math.min(remainder, 100);
      stacks[idx] += step;
      remainder -= step;
    } else if (stacks[idx] > 1000) {
      const step = Math.min(-remainder, 100);
      stacks[idx] -= step;
      remainder += step;
    }
    cursor += 1;
  }
  if (remainder !== 0) {
    stacks[0] += remainder;
  }
  return stacks;
}

export function computeLiveTournamentClockState(tournament, nowMs, { maxPhysicalTables = 3, minActivePerTable = 5, maxSeatsPerTable = 9 } = {}) {
  const rawStart = tournament?.actual_start || tournament?.scheduled_start;
  const startMs = Date.parse(rawStart);
  const safeStartMs = Number.isFinite(startMs) ? startMs : nowMs;
  const elapsedMs = Math.max(0, nowMs - safeStartMs);
  const elapsedSeconds = Math.floor(elapsedMs / 1000);
  const computedLevel = 1 + Math.floor(elapsedMs / (15 * 60 * 1000));
  const levelTimeRemaining = 900 - (elapsedSeconds % 900);
  const levelStartedAt = new Date(nowMs - (elapsedSeconds % 900) * 1000).toISOString();
  const entries = Math.max(12, Number(tournament?.current_entries) || 36);
  const startingChips = Math.max(5000, Number(tournament?.starting_chips) || 25000);
  const tableCap = Math.max(1, Number(maxPhysicalTables) || 3);
  const seatCeiling = Math.min(entries, tableCap * (Number(maxSeatsPerTable) || 9) - tableCap);
  const seatFloor = Math.min(seatCeiling, Math.max(4, tableCap * (Number(minActivePerTable) || 5)));
  const rawRemaining = Math.round(entries * (1 - Math.min(14, Math.max(0, computedLevel - 1)) * 0.032));
  const playersRemaining = Math.max(seatFloor, Math.min(seatCeiling, rawRemaining));
  const totalChips = entries * startingChips;
  const averageStack = Math.round(totalChips / Math.max(1, playersRemaining));
  const tablesRemaining = Math.min(tableCap, Math.max(1, Math.ceil(playersRemaining / (Number(maxSeatsPerTable) || 9))));
  const lateRegLevels = Number(tournament?.late_registration_levels) || 6;

  return {
    computedLevel,
    levelTimeRemaining,
    levelStartedAt,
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
      .select('id, venue_id, member_number, first_name, last_name, email, notes')
      .eq('venue_id', venueId)
      .limit(400);
    if (memberReadErr) {
      console.warn('[clubJaqkDemo24x7] member read warning:', memberReadErr.message || memberReadErr);
    }

    const members = Array.isArray(memberRows) ? memberRows : [];
    const badMembers = members.filter((m) =>
      isSyntheticCommanderPersonName(m.first_name, m.last_name, m.email),
    );
    const badMemberIds = badMembers.map((m) => m.id).filter(Boolean);
    if (badMemberIds.length > 0 && Number(venueId) === JAQK_VENUE_ID) {
      await cleanupClubJaqkMemberDependencies(supabaseAdmin, badMemberIds, {
        venueId: JAQK_VENUE_ID,
      });
    }
    for (const bad of badMembers) {
      const { error: delErr } = await supabaseAdmin
        .from('commander_members')
        .delete()
        .eq('id', bad.id)
        .eq('venue_id', venueId);
      if (!delErr) deletedMembers += 1;
    }

    const cleanCount = members.length - deletedMembers;
    if (venueId === JAQK_VENUE_ID) {
      const survivingMembers = members.filter(
        (m) => !isSyntheticCommanderPersonName(m.first_name, m.last_name, m.email),
      );
      const existingNumbers = new Set(survivingMembers.map((m) => String(m.member_number || '')));
      const candidatePool = cleanCount < 90 ? JAQK_SEED_MEMBERS : JAQK_SEED_MEMBERS.slice(0, 3);
      const missingSeeds = candidatePool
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
      // Guarantee canonical QR codes & self-heal any [REVOKED_QR:...] tags on JAQK-00001..00003
      for (const canonicalSeed of JAQK_SEED_MEMBERS.slice(0, 3)) {
        const existingCard = survivingMembers.find((m) => String(m.member_number || '') === canonicalSeed.member_number);
        if (existingCard?.id) {
          const rawNotes = typeof existingCard.notes === 'string' ? existingCard.notes : '';
          const cleanedNotes = rawNotes
            .replace(/\[REVOKED_QR:[^\]]+\]/gi, '')
            .replace(/\s{2,}/g, ' ')
            .trim() || null;
          let { error: fixQrErr } = await supabaseAdmin
            .from('commander_members')
            .update({
              qr_code: canonicalSeed.qr_code,
              membership_status: 'active',
              notes: cleanedNotes,
              previous_qr_codes: [],
            })
            .eq('id', existingCard.id)
            .eq('venue_id', JAQK_VENUE_ID);
          if (fixQrErr && String(fixQrErr.code || '') === '42703') {
            const retryQr = await supabaseAdmin
              .from('commander_members')
              .update({
                qr_code: canonicalSeed.qr_code,
                membership_status: 'active',
                notes: cleanedNotes,
              })
              .eq('id', existingCard.id)
              .eq('venue_id', JAQK_VENUE_ID);
            fixQrErr = retryQr.error;
          }
          if (fixQrErr) {
            console.warn('[clubJaqkDemo24x7] canonical sample card qr sync warning:', fixQrErr.message || fixQrErr);
          }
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

async function ensureClubJaqkOpenBusinessDay(
  supabaseAdmin,
  { nowDate, nowMs, nowIso, managerStaffId, cashMemberPool = [] },
) {
  try {
    const todayChicago = formatChicagoDateKey(nowDate);
    const { data: existingSettings, error: readErr } = await supabaseAdmin
      .from('commander_venue_settings')
      .select('venue_id, room_open, show_player_names_on_display, desk_customization')
      .eq('venue_id', JAQK_VENUE_ID)
      .maybeSingle();
    if (readErr) {
      console.warn('[clubJaqkDemo24x7] venue settings read warning:', readErr.message || readErr);
    }

    const baseDesk =
      existingSettings?.desk_customization && typeof existingSettings.desk_customization === 'object' && !Array.isArray(existingSettings.desk_customization)
        ? { ...existingSettings.desk_customization }
        : {};
    const baseTc =
      baseDesk.tc_config && typeof baseDesk.tc_config === 'object' && !Array.isArray(baseDesk.tc_config)
        ? { ...baseDesk.tc_config }
        : {};
    const prevOpen =
      baseTc.last_open_day && typeof baseTc.last_open_day === 'object' && !Array.isArray(baseTc.last_open_day)
        ? baseTc.last_open_day
        : null;
    const prevOpenedMs = prevOpen?.opened_at ? Date.parse(prevOpen.opened_at) : NaN;
    const needsOpenRefresh =
      existingSettings?.room_open !== true
      || prevOpen?.business_date !== todayChicago
      || !Number.isFinite(prevOpenedMs)
      || nowMs - prevOpenedMs > 14 * 3600 * 1000
      || String(prevOpen?.opened_by_name || '').toUpperCase().includes('BEKAVAC');

    const hasRevokedDevices = Boolean(
      (baseTc.revoked_device_ids
        && typeof baseTc.revoked_device_ids === 'object'
        && Object.keys(baseTc.revoked_device_ids).length > 0)
      || (baseTc.revoked_table_versions
        && typeof baseTc.revoked_table_versions === 'object'
        && Object.keys(baseTc.revoked_table_versions).length > 0),
    );

    const hasVaultState = Boolean(
      baseTc.vault_state
      && typeof baseTc.vault_state === 'object'
      && !Array.isArray(baseTc.vault_state)
      && Number(baseTc.vault_state.cash_bills_usd) > 0,
    );
    const hasPlayerMarkers = Array.isArray(baseTc.player_markers) && baseTc.player_markers.length >= 2;
    const hasChipFills = Array.isArray(baseTc.chip_fills) && baseTc.chip_fills.length >= 2;
    const existingTcq = Array.isArray(baseDesk.table_change_queue) ? baseDesk.table_change_queue : [];
    const hasTableChangeQueue = existingTcq.some(
      (r) => r && typeof r === 'object' && String(r.status || 'waiting').toLowerCase() === 'waiting',
    );

    const formatPoolName = (m, fbIdx) => {
      if (m && typeof m === 'object') {
        const full = `${m.first_name || ''} ${m.last_name || ''}`.trim();
        if (full) return full;
      }
      const fb = JAQK_SEED_MEMBERS[fbIdx % JAQK_SEED_MEMBERS.length];
      return `${fb.first_name} ${fb.last_name}`;
    };

    const freshOpenedIso = new Date(nowMs - 90 * 60 * 1000).toISOString();
    const vip1 = cashMemberPool[0] || null;
    const vip2 = cashMemberPool[2] || null;
    const tcMember1 = cashMemberPool[9] || cashMemberPool[8] || null;
    const tcMember2 = cashMemberPool[26] || cashMemberPool[25] || null;

    const nextTc = {
      ...baseTc,
      room_status: 'open',
      revoked_device_ids: {},
      revoked_table_versions: {},
      vault_state: hasVaultState
        ? baseTc.vault_state
        : {
            chip_counts: { '1': 5000, '5': 8000, '25': 4000, '100': 1500, '500': 400, '1000': 50, '5000': 10 },
            cash_bills_usd: 125000,
            updated_at: freshOpenedIso,
            updated_by: JAQK_DEMO_DISPLAY_NAME,
            note: 'Verified Cage Vault Opening Rack And Cash Float',
          },
      player_markers: hasPlayerMarkers
        ? baseTc.player_markers
        : [
            {
              id: buildDeterministicUuid(199611),
              marker_number: 'MRK-901A',
              venue_id: JAQK_VENUE_ID,
              member_id: vip1?.id || null,
              member_link: vip1?.id ? 'verified' : 'unlinked',
              player_name: formatPoolName(vip1, 0),
              member_limit_usd: 10000,
              server_policy_limit_usd: 10000,
              credit_limit_override: false,
              amount_usd: 3000,
              repaid_usd: 1000,
              remaining_usd: 2000,
              status: 'active',
              business_date: todayChicago,
              issued_at: new Date(nowMs - 110 * 60 * 1000).toISOString(),
              issued_by: 'Patrick Callahan',
              paid_at: null,
              updated_at: nowIso,
              requires_manager_pin: true,
              manager_pin_verified: true,
              manager_pin_actor: JAQK_DEMO_DISPLAY_NAME,
              manager_pin_staff_id: managerStaffId || null,
              note: 'Table 12 High-Limit NLH Cage Marker',
              repayments: [
                {
                  id: buildDeterministicUuid(199612),
                  amount_usd: 1000,
                  payment_method: 'chips',
                  business_date: todayChicago,
                  recorded_by: 'Patrick Callahan',
                  recorded_at: new Date(nowMs - 40 * 60 * 1000).toISOString(),
                  note: 'Partial Chip Repayment At Main Cage',
                },
              ],
            },
            {
              id: buildDeterministicUuid(199613),
              marker_number: 'MRK-902B',
              venue_id: JAQK_VENUE_ID,
              member_id: vip2?.id || null,
              member_link: vip2?.id ? 'verified' : 'unlinked',
              player_name: formatPoolName(vip2, 2),
              member_limit_usd: 5000,
              server_policy_limit_usd: 5000,
              credit_limit_override: false,
              amount_usd: 2000,
              repaid_usd: 2000,
              remaining_usd: 0,
              status: 'paid',
              business_date: todayChicago,
              issued_at: new Date(nowMs - 160 * 60 * 1000).toISOString(),
              issued_by: 'Patrick Callahan',
              paid_at: new Date(nowMs - 55 * 60 * 1000).toISOString(),
              updated_at: nowIso,
              requires_manager_pin: false,
              manager_pin_verified: false,
              manager_pin_actor: null,
              manager_pin_staff_id: null,
              note: 'Table 8 PLO Cage Marker Settled In Full',
              repayments: [
                {
                  id: buildDeterministicUuid(199614),
                  amount_usd: 2000,
                  payment_method: 'cash',
                  business_date: todayChicago,
                  recorded_by: 'Patrick Callahan',
                  recorded_at: new Date(nowMs - 55 * 60 * 1000).toISOString(),
                  note: 'Settled In Full At Cage Window 1',
                },
              ],
            },
          ],
      chip_fills: hasChipFills
        ? baseTc.chip_fills
        : [
            {
              id: buildDeterministicUuid(199621),
              ticket_number: 'FILL-19A1',
              venue_id: JAQK_VENUE_ID,
              ticket_type: 'table_fill',
              table_number: 3,
              seat_number: null,
              player_name: null,
              runner_name: 'Lisa Chen',
              amount: 2500,
              chips_breakdown: { '5': 200, '25': 60 },
              note: 'Table 3 ($2/$5 NLH) Dealer Tray Replenishment',
              status: 'in_transit',
              requires_co_sign: true,
              co_sign_verified: false,
              co_sign_actor: null,
              requested_by: 'Patrick Callahan',
              requested_by_id: managerStaffId || null,
              created_at: new Date(nowMs - 18 * 60 * 1000).toISOString(),
              updated_at: new Date(nowMs - 8 * 60 * 1000).toISOString(),
              updated_by: 'Lisa Chen',
              history: [
                { at: new Date(nowMs - 18 * 60 * 1000).toISOString(), from: null, to: 'requested', actor: 'Patrick Callahan' },
                { at: new Date(nowMs - 12 * 60 * 1000).toISOString(), from: 'requested', to: 'dispatched', actor: 'Patrick Callahan' },
                { at: new Date(nowMs - 8 * 60 * 1000).toISOString(), from: 'dispatched', to: 'in_transit', actor: 'Lisa Chen' },
              ],
            },
            {
              id: buildDeterministicUuid(199622),
              ticket_number: 'FILL-19B2',
              venue_id: JAQK_VENUE_ID,
              ticket_type: 'table_fill',
              table_number: 1,
              seat_number: null,
              player_name: null,
              runner_name: 'Lisa Chen',
              amount: 800,
              chips_breakdown: { '1': 300, '5': 100 },
              note: 'Table 1 ($1/$2 NLH) White And Red Tray Fill',
              status: 'verified_signed',
              requires_co_sign: false,
              co_sign_verified: false,
              co_sign_actor: null,
              authorized_by: JAQK_DEMO_DISPLAY_NAME,
              requested_by: 'Patrick Callahan',
              requested_by_id: managerStaffId || null,
              created_at: new Date(nowMs - 85 * 60 * 1000).toISOString(),
              updated_at: new Date(nowMs - 72 * 60 * 1000).toISOString(),
              updated_by: JAQK_DEMO_DISPLAY_NAME,
              history: [
                { at: new Date(nowMs - 85 * 60 * 1000).toISOString(), from: null, to: 'requested', actor: 'Patrick Callahan' },
                { at: new Date(nowMs - 78 * 60 * 1000).toISOString(), from: 'requested', to: 'dispatched', actor: 'Patrick Callahan' },
                { at: new Date(nowMs - 75 * 60 * 1000).toISOString(), from: 'dispatched', to: 'in_transit', actor: 'Lisa Chen' },
                { at: new Date(nowMs - 72 * 60 * 1000).toISOString(), from: 'in_transit', to: 'verified_signed', actor: JAQK_DEMO_DISPLAY_NAME },
              ],
            },
          ],
      last_open_day: needsOpenRefresh
        ? {
            business_date: todayChicago,
            opened_at: freshOpenedIso,
            opened_by: managerStaffId || null,
            opened_by_name: JAQK_DEMO_DISPLAY_NAME,
            opening_bank: 25000,
            operation_id: buildDeterministicUuid(Number(todayChicago.replace(/-/g, ''))),
            preset_id: null,
            preset_name: null,
            notes: '24/7 Live Sample Floor Shift',
            verified_staff: true,
            verified_promos: true,
            verified_devices: true,
          }
        : prevOpen,
    };

    if (nextTc.fleet_power_mode && typeof nextTc.fleet_power_mode === 'object') {
      if (String(nextTc.fleet_power_mode.updated_by || '').toUpperCase().includes('BEKAVAC')) {
        nextTc.fleet_power_mode = { ...nextTc.fleet_power_mode, updated_by: JAQK_DEMO_DISPLAY_NAME };
      }
    }

    const rawTicker = String(baseDesk.tickerMessage || '');
    const cleanTicker =
      !rawTicker || /\btest\b/i.test(rawTicker)
        ? 'Club JAQK 24/7 Live Poker Room - Cash Games & Daily GTD Tournaments Running Now'
        : rawTicker;

    await syncClubJaqkCanonicalGameTypes(supabaseAdmin, {
      venueId: JAQK_VENUE_ID,
      nowIso,
    });

    const hasCanonicalDeskGameTypes =
      Array.isArray(baseDesk.gameTypes)
      && baseDesk.gameTypes.length === JAQK_CANONICAL_DESK_GAME_TYPES.length
      && baseDesk.gameTypes.every((val, idx) => val === JAQK_CANONICAL_DESK_GAME_TYPES[idx]);

    const nextDesk = {
      ...baseDesk,
      gameTypes: [...JAQK_CANONICAL_DESK_GAME_TYPES],
      last_daily_factory_reset_ct_date:
        typeof baseDesk.last_daily_factory_reset_ct_date === 'string'
        && /^\d{4}-\d{2}-\d{2}$/.test(baseDesk.last_daily_factory_reset_ct_date.trim())
          ? baseDesk.last_daily_factory_reset_ct_date.trim()
          : todayChicago,
      jaqk_reset_epoch:
        Number.isInteger(Number(baseDesk.jaqk_reset_epoch)) && Number(baseDesk.jaqk_reset_epoch) >= 1
          ? Number(baseDesk.jaqk_reset_epoch)
          : 1,
      tc_config: nextTc,
      table_change_queue: hasTableChangeQueue
        ? existingTcq
        : [
            {
              id: buildDeterministicUuid(199601),
              player_name: formatPoolName(tcMember1, 9),
              member_id: tcMember1?.id || null,
              from_table: 2,
              to_table: 3,
              game_type: 'NLH',
              stakes: '2/5',
              notes: 'Move Up From $1/$2 Feeder To Table 3 ($2/$5 NLH Main)',
              status: 'waiting',
              priority: 1,
              created_at: new Date(nowMs - 24 * 60 * 1000).toISOString(),
              updated_at: nowIso,
              created_by_staff_id: managerStaffId || null,
            },
            {
              id: buildDeterministicUuid(199602),
              player_name: formatPoolName(tcMember2, 26),
              member_id: tcMember2?.id || null,
              from_table: 4,
              to_table: 8,
              game_type: 'PLO',
              stakes: '2/5/10',
              notes: 'Transfer From Table 4 ($1/$2/$5 PLO) To Table 8 ($2/$5/$10 PLO)',
              status: 'waiting',
              priority: 2,
              created_at: new Date(nowMs - 14 * 60 * 1000).toISOString(),
              updated_at: nowIso,
              created_by_staff_id: managerStaffId || null,
            },
            ...existingTcq,
          ],
      tickerMessage: cleanTicker,
      ...(String(baseDesk.dismissed_floor_alerts_updated_by || '').toUpperCase().includes('BEKAVAC')
        ? { dismissed_floor_alerts_updated_by: JAQK_DEMO_DISPLAY_NAME }
        : {}),
    };

    const hasDailyResetAnchor = Boolean(
      typeof baseDesk.last_daily_factory_reset_ct_date === 'string'
      && /^\d{4}-\d{2}-\d{2}$/.test(baseDesk.last_daily_factory_reset_ct_date.trim())
      && Number.isInteger(Number(baseDesk.jaqk_reset_epoch))
      && Number(baseDesk.jaqk_reset_epoch) >= 1,
    );

    if (
      existingSettings
      && existingSettings.room_open === true
      && existingSettings.show_player_names_on_display === true
      && hasDailyResetAnchor
      && hasCanonicalDeskGameTypes
      && !needsOpenRefresh
      && !hasRevokedDevices
      && hasVaultState
      && hasPlayerMarkers
      && hasChipFills
      && hasTableChangeQueue
      && cleanTicker === rawTicker
    ) {
      return;
    }

    if (existingSettings) {
      const { error: updErr } = await supabaseAdmin
        .from('commander_venue_settings')
        .update({
          room_open: true,
          show_player_names_on_display: true,
          desk_customization: nextDesk,
          updated_at: nowIso,
        })
        .eq('venue_id', JAQK_VENUE_ID);
      if (updErr) {
        console.warn('[clubJaqkDemo24x7] venue settings open-day update warning:', updErr.message || updErr);
      } else {
        invalidateDeviceRevocationCache(JAQK_VENUE_ID);
      }
    } else {
      const { error: insErr } = await supabaseAdmin
        .from('commander_venue_settings')
        .insert({
          venue_id: JAQK_VENUE_ID,
          room_open: true,
          show_player_names_on_display: true,
          desk_customization: nextDesk,
          updated_at: nowIso,
        });
      if (insErr) {
        console.warn('[clubJaqkDemo24x7] venue settings open-day insert warning:', insErr.message || insErr);
      } else {
        invalidateDeviceRevocationCache(JAQK_VENUE_ID);
      }
    }
  } catch (err) {
    console.warn('[clubJaqkDemo24x7] open business day sync warning:', err?.message || err);
  }
}

async function syncCashSeatsAndLiveSessions(
  supabaseAdmin,
  { runningGames, tablesById, cashMemberPool, validProfileIds, nowMs, nowIso, breathBucket, forceReset },
) {
  let seatedCashPlayersCount = 0;
  try {
    const desiredSeatMap = new Map();
    const desiredByGame = new Map();
    const usedMemberIds = new Set();
    let memberCursor = 0;

    for (let gIdx = 0; gIdx < runningGames.length; gIdx += 1) {
      const game = runningGames[gIdx];
      const tbl = game.table_id ? tablesById.get(String(game.table_id)) : null;
      if (!tbl) continue;
      const tableNum = Number(tbl.table_number);
      const maxSeats = Math.min(9, Math.max(7, Number(tbl.max_seats || game.max_players) || 9));
      const targetPlayers = Math.min(maxSeats, Math.max(7, Number(game.current_players) || 8));
      const gameSeats = [];

      for (let seatNum = 1; seatNum <= targetPlayers; seatNum += 1) {
        let pickedMember = null;
        for (let tries = 0; tries < cashMemberPool.length; tries += 1) {
          const candidate = cashMemberPool[memberCursor % cashMemberPool.length];
          memberCursor += 1;
          if (candidate && !usedMemberIds.has(String(candidate.id))) {
            pickedMember = candidate;
            usedMemberIds.add(String(candidate.id));
            break;
          }
        }
        if (!pickedMember) break;

        const playerName = `${pickedMember.first_name || ''} ${pickedMember.last_name || ''}`.trim() || 'Club Member';
        const stackChips = computeRealisticCashStack(game.min_buyin, game.max_buyin, gIdx, seatNum, breathBucket);
        const startedAt = new Date(nowMs - (22 + ((gIdx * 13 + seatNum * 11) % 125)) * 60 * 1000).toISOString();
        const profileUserId =
          pickedMember.user_id && validProfileIds.has(String(pickedMember.user_id))
            ? pickedMember.user_id
            : null;
        const entry = {
          table_number: tableNum,
          seat_number: seatNum,
          game_id: game.id,
          member: pickedMember,
          player_id: profileUserId,
          player_name: playerName,
          current_chips: stackChips,
          started_at: startedAt,
        };
        desiredSeatMap.set(`${tableNum}:${seatNum}`, entry);
        gameSeats.push(entry);
      }
      desiredByGame.set(String(game.id), { tableNum, maxSeats, seats: gameSeats });
    }

    seatedCashPlayersCount = desiredSeatMap.size;

    // 1. Sync commander_table_sessions first (end vacated/mismatched sessions BEFORE inserting new ones
    //    so idx_active_seat_unique & idx_active_member_unique never collide).
    const { data: existingSessionsRaw, error: sessReadErr } = await supabaseAdmin
      .from('commander_table_sessions')
      .select('id, venue_id, table_number, seat_number, member_id, player_name, status, started_at, time_allocated_minutes, time_added_minutes, current_chips')
      .eq('venue_id', JAQK_VENUE_ID)
      .in('status', ['active', 'paused', 'meal_break'])
      .limit(400);
    if (sessReadErr) {
      console.warn('[clubJaqkDemo24x7] table sessions read warning:', sessReadErr.message || sessReadErr);
    }

    const existingSessions = Array.isArray(existingSessionsRaw) ? existingSessionsRaw : [];
    const retainedBySeatKey = new Map();
    const retainedMemberIds = new Set();

    for (const sess of existingSessions) {
      const seatKey = `${Number(sess.table_number)}:${Number(sess.seat_number)}`;
      const desired = desiredSeatMap.get(seatKey);
      const memberKey = sess.member_id ? String(sess.member_id) : '';
      const matchesDesired =
        !forceReset
        && desired
        && sess.status === 'active'
        && memberKey
        && memberKey === String(desired.member.id)
        && !retainedBySeatKey.has(seatKey)
        && !retainedMemberIds.has(memberKey);

      if (matchesDesired) {
        retainedBySeatKey.set(seatKey, sess);
        retainedMemberIds.add(memberKey);
      } else {
        const { error: endSessErr } = await supabaseAdmin
          .from('commander_table_sessions')
          .update({
            status: 'ended',
            ended_at: nowIso,
            updated_at: nowIso,
          })
          .eq('id', sess.id)
          .eq('venue_id', JAQK_VENUE_ID);
        if (endSessErr) {
          console.warn('[clubJaqkDemo24x7] end vacated table session warning:', endSessErr.message || endSessErr);
        }
      }
    }

    const sessionsToInsert = [];
    for (const [seatKey, desired] of desiredSeatMap.entries()) {
      const existing = retainedBySeatKey.get(seatKey);
      if (existing) {
        const startedMs = Date.parse(existing.started_at);
        const allocMins = (Number(existing.time_allocated_minutes) || 240) + (Number(existing.time_added_minutes) || 0);
        const remainingMs = Number.isFinite(startedMs) ? startedMs + allocMins * 60000 - nowMs : 0;
        if (remainingMs < 45 * 60 * 1000 || existing.current_chips == null) {
          const { error: topUpErr } = await supabaseAdmin
            .from('commander_table_sessions')
            .update({
              time_allocated_minutes: (Number(existing.time_allocated_minutes) || 240) + 180,
              current_chips: desired.current_chips,
              updated_at: nowIso,
            })
            .eq('id', existing.id)
            .eq('venue_id', JAQK_VENUE_ID);
          if (topUpErr) {
            console.warn('[clubJaqkDemo24x7] top-up table session warning:', topUpErr.message || topUpErr);
          }
        }
      } else {
        sessionsToInsert.push({
          venue_id: JAQK_VENUE_ID,
          table_number: desired.table_number,
          seat_number: desired.seat_number,
          member_id: desired.member.id || null,
          member_number: desired.member.member_number || null,
          membership_tier: desired.member.membership_tier || 'standard',
          player_name: desired.player_name,
          status: 'active',
          started_at: desired.started_at,
          time_allocated_minutes: 240,
          time_added_minutes: 0,
          rate_per_hour: 13,
          amount_paid: 39,
          current_chips: desired.current_chips,
          missed_blinds: 0,
          created_at: desired.started_at,
          updated_at: nowIso,
        });
      }
    }

    if (sessionsToInsert.length > 0) {
      const { error: insSessErr } = await supabaseAdmin
        .from('commander_table_sessions')
        .insert(sessionsToInsert);
      if (insSessErr) {
        console.warn('[clubJaqkDemo24x7] insert table sessions warning:', insSessErr.message || insSessErr);
      }
    }

    // 2. Sync physical commander_table_seats (authoritative cash seat array on GET /api/commander/tables)
    const { data: existingSeatsRaw, error: seatsReadErr } = await supabaseAdmin
      .from('commander_table_seats')
      .select('table_number, seat_number, status, member_id, player_name, seated_at, current_chips')
      .eq('venue_id', JAQK_VENUE_ID)
      .limit(500);
    if (seatsReadErr) {
      console.warn('[clubJaqkDemo24x7] table seats read warning:', seatsReadErr.message || seatsReadErr);
    }

    const existingSeats = Array.isArray(existingSeatsRaw) ? existingSeatsRaw : [];
    const existingSeatByKey = new Map();
    for (const s of existingSeats) {
      const seatKey = `${Number(s.table_number)}:${Number(s.seat_number)}`;
      existingSeatByKey.set(seatKey, s);
      if (!desiredSeatMap.has(seatKey) && s.status !== 'empty') {
        const { error: clearSeatErr } = await supabaseAdmin
          .from('commander_table_seats')
          .update({
            status: 'empty',
            player_name: null,
            member_id: null,
            seated_at: null,
            current_chips: null,
            away_status: null,
            away_since: null,
            missed_blinds: 0,
          })
          .eq('venue_id', JAQK_VENUE_ID)
          .eq('table_number', Number(s.table_number))
          .eq('seat_number', Number(s.seat_number));
        if (clearSeatErr) {
          console.warn('[clubJaqkDemo24x7] vacate table seat warning:', clearSeatErr.message || clearSeatErr);
        }
      }
    }

    const seatsToInsert = [];
    let occCounter = 1;
    for (const [seatKey, desired] of desiredSeatMap.entries()) {
      occCounter += 1;
      const existingSeat = existingSeatByKey.get(seatKey);
      if (existingSeat) {
        const sameOccupant =
          !forceReset
          && existingSeat.status === 'occupied'
          && String(existingSeat.member_id || '') === String(desired.member.id || '')
          && existingSeat.player_name === desired.player_name;
        if (!sameOccupant || existingSeat.current_chips == null) {
          const { error: updSeatErr } = await supabaseAdmin
            .from('commander_table_seats')
            .update({
              status: 'occupied',
              player_name: desired.player_name,
              member_id: desired.member.id || null,
              seated_at: sameOccupant && existingSeat.seated_at ? existingSeat.seated_at : desired.started_at,
              current_chips: desired.current_chips,
              away_status: null,
              away_since: null,
              missed_blinds: 0,
              occupancy_id: buildDeterministicUuid(nowMs % 1000000 + occCounter),
            })
            .eq('venue_id', JAQK_VENUE_ID)
            .eq('table_number', desired.table_number)
            .eq('seat_number', desired.seat_number);
          if (updSeatErr) {
            console.warn('[clubJaqkDemo24x7] update table seat warning:', updSeatErr.message || updSeatErr);
          }
        }
      } else {
        seatsToInsert.push({
          venue_id: JAQK_VENUE_ID,
          table_number: desired.table_number,
          seat_number: desired.seat_number,
          status: 'occupied',
          player_name: desired.player_name,
          member_id: desired.member.id || null,
          seated_at: desired.started_at,
          current_chips: desired.current_chips,
          away_status: null,
          away_since: null,
          missed_blinds: 0,
        });
      }
    }

    if (seatsToInsert.length > 0) {
      const { error: insSeatsErr } = await supabaseAdmin
        .from('commander_table_seats')
        .insert(seatsToInsert);
      if (insSeatsErr) {
        for (const singleSeat of seatsToInsert) {
          const { error: seatUpsertErr } = await supabaseAdmin
            .from('commander_table_seats')
            .upsert(singleSeat, { onConflict: 'venue_id,table_number,seat_number' });
          if (seatUpsertErr) {
            console.warn('[clubJaqkDemo24x7] single table seat upsert warning:', seatUpsertErr.message || seatUpsertErr);
          }
        }
      }
    }

    // 3. Mirror game-level commander_seats so game-detail & analytics views agree 1-for-1
    const activeGameIds = [...desiredByGame.keys()];
    if (activeGameIds.length > 0) {
      const { data: existingGameSeatsRaw, error: gsReadErr } = await supabaseAdmin
        .from('commander_seats')
        .select('id, game_id, seat_number, status, player_name')
        .in('game_id', activeGameIds)
        .limit(300);
      if (gsReadErr) {
        console.warn('[clubJaqkDemo24x7] game seats read warning:', gsReadErr.message || gsReadErr);
      }
      const existingGameSeatMap = new Map(
        (Array.isArray(existingGameSeatsRaw) ? existingGameSeatsRaw : []).map((gs) => [
          `${gs.game_id}:${Number(gs.seat_number)}`,
          gs,
        ]),
      );

      const gameSeatsToInsert = [];
      for (const [gameId, info] of desiredByGame.entries()) {
        const bySeatNum = new Map(info.seats.map((s) => [s.seat_number, s]));
        for (let seatNum = 1; seatNum <= info.maxSeats; seatNum += 1) {
          const desired = bySeatNum.get(seatNum) || null;
          const existingGs = existingGameSeatMap.get(`${gameId}:${seatNum}`);
          if (desired) {
            if (existingGs) {
              if (existingGs.status !== 'occupied' || existingGs.player_name !== desired.player_name) {
                const { error: gsUpdErr } = await supabaseAdmin
                  .from('commander_seats')
                  .update({
                    status: 'occupied',
                    player_id: desired.player_id,
                    player_name: desired.player_name,
                    buyin_amount: desired.current_chips,
                    seated_at: desired.started_at,
                    away_since: null,
                  })
                  .eq('id', existingGs.id);
                if (gsUpdErr) {
                  console.warn('[clubJaqkDemo24x7] game seat update warning:', gsUpdErr.message || gsUpdErr);
                }
              }
            } else {
              gameSeatsToInsert.push({
                game_id: gameId,
                seat_number: seatNum,
                status: 'occupied',
                player_id: desired.player_id,
                player_name: desired.player_name,
                buyin_amount: desired.current_chips,
                seated_at: desired.started_at,
              });
            }
          } else if (existingGs && existingGs.status !== 'empty') {
            const { error: gsVacateErr } = await supabaseAdmin
              .from('commander_seats')
              .update({
                status: 'empty',
                player_id: null,
                player_name: null,
                buyin_amount: null,
                seated_at: null,
                away_since: null,
              })
              .eq('id', existingGs.id);
            if (gsVacateErr) {
              console.warn('[clubJaqkDemo24x7] game seat vacate warning:', gsVacateErr.message || gsVacateErr);
            }
          }
        }
      }
      if (gameSeatsToInsert.length > 0) {
        const { error: gsInsErr } = await supabaseAdmin
          .from('commander_seats')
          .insert(gameSeatsToInsert);
        if (gsInsErr) {
          console.warn('[clubJaqkDemo24x7] game seats insert warning:', gsInsErr.message || gsInsErr);
        }
      }
    }

    // 4. Maintain active commander_player_sessions + today commander_checkins for GET /api/commander/sessions
    const { data: activePlayerSessRaw, error: psReadErr } = await supabaseAdmin
      .from('commander_player_sessions')
      .select('id, player_name, check_in_at, status')
      .eq('venue_id', JAQK_VENUE_ID)
      .eq('status', 'active')
      .limit(200);
    if (psReadErr) {
      console.warn('[clubJaqkDemo24x7] player sessions read warning:', psReadErr.message || psReadErr);
    }
    const activePlayerSess = Array.isArray(activePlayerSessRaw) ? activePlayerSessRaw : [];
    const stalePlayerCutoffMs = nowMs - 10 * 3600 * 1000;
    const activeNames = new Set();

    for (const ps of activePlayerSess) {
      const checkInMs = ps.check_in_at ? Date.parse(ps.check_in_at) : NaN;
      const isSynthetic = isSyntheticCommanderPersonName(ps.player_name);
      if (forceReset || isSynthetic || (Number.isFinite(checkInMs) && checkInMs < stalePlayerCutoffMs)) {
        const { error: psCloseErr } = await supabaseAdmin
          .from('commander_player_sessions')
          .update({ status: 'completed', check_out_at: nowIso })
          .eq('id', ps.id)
          .eq('venue_id', JAQK_VENUE_ID);
        if (psCloseErr) {
          console.warn('[clubJaqkDemo24x7] player session close warning:', psCloseErr.message || psCloseErr);
        }
      } else if (ps.player_name) {
        activeNames.add(ps.player_name);
      }
    }

    if (activeNames.size < desiredSeatMap.size) {
      const psToInsert = [];
      for (const desired of desiredSeatMap.values()) {
        if (activeNames.size >= desiredSeatMap.size) break;
        if (activeNames.has(desired.player_name)) continue;
        activeNames.add(desired.player_name);
        psToInsert.push({
          venue_id: JAQK_VENUE_ID,
          player_id: desired.player_id,
          player_name: desired.player_name,
          status: 'active',
          check_in_at: desired.started_at,
          total_buyin: desired.current_chips,
          games_played: 1,
        });
      }
      if (psToInsert.length > 0) {
        const { error: psInsErr } = await supabaseAdmin
          .from('commander_player_sessions')
          .insert(psToInsert);
        if (psInsErr) {
          console.warn('[clubJaqkDemo24x7] player sessions insert warning:', psInsErr.message || psInsErr);
        }
      }
    }

    // Today's check-ins
    const recentCheckinCutoffIso = new Date(nowMs - 12 * 3600 * 1000).toISOString();
    const { data: recentCheckins, error: checkinsReadErr } = await supabaseAdmin
      .from('commander_checkins')
      .select('id, member_id')
      .eq('venue_id', JAQK_VENUE_ID)
      .gte('checked_in_at', recentCheckinCutoffIso)
      .limit(120);
    if (checkinsReadErr) {
      console.warn('[clubJaqkDemo24x7] checkins read warning:', checkinsReadErr.message || checkinsReadErr);
    }
    const checkedInMemberIds = new Set(
      (Array.isArray(recentCheckins) ? recentCheckins : []).map((c) => String(c.member_id || '')),
    );
    if (checkedInMemberIds.size < 24) {
      const checkinsToInsert = [];
      for (const desired of desiredSeatMap.values()) {
        if (!desired.member?.id) continue;
        const mKey = String(desired.member.id);
        if (checkedInMemberIds.has(mKey)) continue;
        checkedInMemberIds.add(mKey);
        checkinsToInsert.push({
          venue_id: JAQK_VENUE_ID,
          member_id: desired.member.id,
          checked_in_at: desired.started_at,
        });
        if (checkedInMemberIds.size >= 40) break;
      }
      if (checkinsToInsert.length > 0) {
        const { error: checkinsInsErr } = await supabaseAdmin.from('commander_checkins').insert(checkinsToInsert);
        if (checkinsInsErr) {
          console.warn('[clubJaqkDemo24x7] checkins insert warning:', checkinsInsErr.message || checkinsInsErr);
        }
      }
    }
  } catch (err) {
    console.warn('[clubJaqkDemo24x7] cash seats & sessions sync warning:', err?.message || err);
  }

  return seatedCashPlayersCount;
}

async function finalizeTournamentEntriesForCompletedEvent(
  supabaseAdmin,
  { tournament, memberPool, cashierStaffId, nowIso, forceReset = false },
) {
  if (!tournament?.id) return;
  try {
    const startingChips = Math.max(5000, Number(tournament.starting_chips) || 20000);
    const totalEntries = Math.min(32, Math.max(12, Number(tournament.current_entries) || 24));
    const totalChips = totalEntries * startingChips;
    const regIso = tournament.actual_start || tournament.scheduled_start || nowIso;
    const endIso = tournament.ended_at || nowIso;

    const { data: existingRaw, error: compReadErr } = await supabaseAdmin
      .from('commander_tournament_entries')
      .select('id, status, finish_position')
      .eq('tournament_id', tournament.id)
      .limit(200);
    if (compReadErr) {
      console.warn('[clubJaqkDemo24x7] completed tournament entries read warning:', compReadErr.message || compReadErr);
    }
    const existing = Array.isArray(existingRaw) ? existingRaw : [];

    // Already finalized with a winner and zero live seat locks
    const hasLiveLocks = existing.some((e) => ['registered', 'seated', 'active', 'bagged'].includes(String(e.status || '')));
    if (!forceReset && existing.length >= 10 && !hasLiveLocks) {
      return;
    }

    if (existing.length > 0) {
      const { error: compDelErr } = await supabaseAdmin
        .from('commander_tournament_entries')
        .delete()
        .eq('tournament_id', tournament.id);
      if (compDelErr) {
        console.warn('[clubJaqkDemo24x7] completed tournament entries clear warning:', compDelErr.message || compDelErr);
      }
    }

    const payoutByPlace = new Map(JAQK_SAMPLE_FINAL_PAYOUTS.map((p) => [Number(p.place), p]));
    const rows = [];
    for (let idx = 0; idx < totalEntries; idx += 1) {
      const place = idx + 1;
      const payoutSpec = payoutByPlace.get(place) || null;
      const member = memberPool[idx % memberPool.length];
      const fallbackName = member
        ? `${member.first_name || ''} ${member.last_name || ''}`.trim()
        : `Player ${place}`;
      const playerName = payoutSpec?.player_name || fallbackName;
      rows.push({
        tournament_id: tournament.id,
        player_id: null,
        player_name: playerName,
        player_phone: `+1555900${String(3100 + idx)}`,
        status: place === 1 ? 'winner' : 'eliminated',
        table_number: null,
        seat_number: null,
        current_chips: place === 1 ? totalChips : 0,
        registration_method: 'walk_in',
        payment_method: 'cash',
        cashier_staff_id: cashierStaffId || null,
        rebuy_count: 0,
        rebuy_fees: 0,
        addon_taken: false,
        finish_position: place,
        eliminated_at: place === 1 ? null : endIso,
        payout_position: payoutSpec ? place : null,
        payout_amount: payoutSpec ? payoutSpec.amount : null,
        payout_status: payoutSpec ? 'paid' : null,
        paid_at: payoutSpec ? endIso : null,
        registered_at: regIso,
        metadata: {
          verified: true,
          verified_at: regIso,
          cage_registered_at: regIso,
          demo_seed: true,
        },
      });
    }

    const { error: insErr } = await supabaseAdmin
      .from('commander_tournament_entries')
      .insert(rows);
    if (insErr) {
      console.warn('[clubJaqkDemo24x7] completed tournament entries seed warning:', insErr.message || insErr);
    }
  } catch (err) {
    console.warn('[clubJaqkDemo24x7] finalize completed entries warning:', err?.message || err);
  }
}

async function syncRunningTournamentEntries(
  supabaseAdmin,
  { tournament, assignedTables, totalEntries, activePlayers, memberPool, cashierStaffId, nowMs, nowIso, seedOffset = 0, forceReset = false },
) {
  if (!tournament?.id || !Array.isArray(assignedTables) || assignedTables.length === 0) return 0;
  try {
    const startingChips = Math.max(5000, Number(tournament.starting_chips) || 25000);
    const tableNums = assignedTables.map((t) => Number(t.table_number)).filter((n) => Number.isInteger(n) && n > 0);
    if (tableNums.length === 0) return 0;

    const maxCapacity = tableNums.length * 9;
    const safeActive = Math.min(maxCapacity, Math.max(tableNums.length * 4, Math.min(totalEntries, activePlayers)));
    const safeTotal = Math.max(safeActive, totalEntries);
    const totalIssuedChips = safeTotal * startingChips;
    const exactStacks = distributeExactTournamentStacks(totalIssuedChips, safeActive, seedOffset);
    const regBaseMs = Date.parse(tournament.actual_start || tournament.scheduled_start) || (nowMs - 40 * 60 * 1000);
    const regBaseIso = new Date(regBaseMs).toISOString();

    // Balanced round-robin seating across assigned tournament tables so maxCount - minCount <= 1
    const seatAssignments = [];
    for (let idx = 0; idx < safeActive; idx += 1) {
      const tblNum = tableNums[idx % tableNums.length];
      const seatNum = 1 + Math.floor(idx / tableNums.length);
      seatAssignments.push({ table_number: tblNum, seat_number: seatNum });
    }

    const { data: existingRaw, error: readErr } = await supabaseAdmin
      .from('commander_tournament_entries')
      .select('id, player_name, status, table_number, seat_number, current_chips, finish_position, metadata')
      .eq('tournament_id', tournament.id)
      .order('created_at', { ascending: true })
      .limit(300);
    if (readErr) {
      console.warn('[clubJaqkDemo24x7] running tournament entries read warning:', readErr.message || readErr);
    }
    const existing = Array.isArray(existingRaw) ? existingRaw : [];

    // Seed or re-seed cleanly when empty, wrong entry count, or forceReset
    if (forceReset || existing.length !== safeTotal) {
      if (existing.length > 0) {
        const { error: runDelErr } = await supabaseAdmin
          .from('commander_tournament_entries')
          .delete()
          .eq('tournament_id', tournament.id);
        if (runDelErr) {
          console.warn('[clubJaqkDemo24x7] running tournament entries clear warning:', runDelErr.message || runDelErr);
        }
      }

      const rowsToInsert = [];
      const isBounty = Number(tournament.bounty_amount) > 0;
      for (let idx = 0; idx < safeTotal; idx += 1) {
        const member = memberPool[(idx + seedOffset) % memberPool.length];
        const playerName = member
          ? `${member.first_name || ''} ${member.last_name || ''}`.trim()
          : `Entrant ${idx + 1}`;
        const regAt = new Date(regBaseMs - (safeTotal - idx) * 45000).toISOString();

        if (idx < safeActive) {
          const chair = seatAssignments[idx];
          rowsToInsert.push({
            tournament_id: tournament.id,
            player_id: null,
            player_name: playerName,
            player_phone: `+1555900${String(2100 + seedOffset * 100 + idx)}`,
            status: 'active',
            table_number: chair.table_number,
            seat_number: chair.seat_number,
            current_chips: exactStacks[idx],
            registration_method: 'walk_in',
            payment_method: 'cash',
            cashier_staff_id: cashierStaffId || null,
            rebuy_count: 0,
            rebuy_fees: 0,
            addon_taken: false,
            bounties_collected: isBounty ? (idx % 4 === 0 ? 1 : 0) : 0,
            registered_at: regAt,
            metadata: {
              verified: true,
              verified_at: regBaseIso,
              cage_registered_at: regBaseIso,
              demo_seed: true,
            },
          });
        } else {
          const finishPos = idx + 1;
          const elimAt = new Date(regBaseMs + (safeTotal - idx) * 90000).toISOString();
          rowsToInsert.push({
            tournament_id: tournament.id,
            player_id: null,
            player_name: playerName,
            player_phone: `+1555900${String(2100 + seedOffset * 100 + idx)}`,
            status: 'eliminated',
            table_number: null,
            seat_number: null,
            current_chips: 0,
            finish_position: finishPos,
            eliminated_at: elimAt,
            registration_method: 'walk_in',
            payment_method: 'cash',
            cashier_staff_id: cashierStaffId || null,
            rebuy_count: 0,
            rebuy_fees: 0,
            addon_taken: false,
            bounties_collected: 0,
            registered_at: regAt,
            metadata: {
              verified: true,
              verified_at: regBaseIso,
              cage_registered_at: regBaseIso,
              demo_seed: true,
            },
          });
        }
      }

      const { error: insErr } = await supabaseAdmin
        .from('commander_tournament_entries')
        .insert(rowsToInsert);
      if (insErr) {
        console.warn('[clubJaqkDemo24x7] running tournament entries insert warning:', insErr.message || insErr);
        return 0;
      }
      return safeActive;
    }

    // Incremental tick: if level advanced and fewer active players remain, bust excess active rows
    // and redistribute their chips to surviving players so total chips stay conserved at totalIssuedChips.
    const liveEntries = existing.filter((e) => ['registered', 'seated', 'active'].includes(String(e.status || '')));
    if (liveEntries.length > safeActive) {
      const usedFinishPositions = new Set(
        existing.map((e) => Number(e.finish_position)).filter((n) => Number.isInteger(n) && n > 0),
      );
      let nextFinishPos = liveEntries.length;
      const survivors = liveEntries.slice(0, safeActive);
      const busting = liveEntries.slice(safeActive);

      for (const bust of busting) {
        while (usedFinishPositions.has(nextFinishPos) && nextFinishPos > 1) {
          nextFinishPos -= 1;
        }
        usedFinishPositions.add(nextFinishPos);
        const { error: bustErr } = await supabaseAdmin
          .from('commander_tournament_entries')
          .update({
            status: 'eliminated',
            table_number: null,
            seat_number: null,
            current_chips: 0,
            finish_position: nextFinishPos,
            eliminated_at: nowIso,
          })
          .eq('id', bust.id)
          .eq('tournament_id', tournament.id);
        if (bustErr) {
          console.warn('[clubJaqkDemo24x7] tournament bust update warning:', bustErr.message || bustErr);
        }
        nextFinishPos = Math.max(2, nextFinishPos - 1);
      }

      for (let sIdx = 0; sIdx < survivors.length; sIdx += 1) {
        const surv = survivors[sIdx];
        const baseMeta = surv.metadata && typeof surv.metadata === 'object' ? surv.metadata : {};
        const { error: survErr } = await supabaseAdmin
          .from('commander_tournament_entries')
          .update({
            status: 'active',
            current_chips: exactStacks[sIdx],
            metadata: {
              ...baseMeta,
              verified: true,
              chip_override: { reason: 'Tournament Level Elimination Chip Conservation' },
            },
          })
          .eq('id', surv.id)
          .eq('tournament_id', tournament.id);
        if (survErr) {
          console.warn('[clubJaqkDemo24x7] tournament survivor stack update warning:', survErr.message || survErr);
        }
      }
      return survivors.length;
    }

    return liveEntries.length;
  } catch (err) {
    console.warn('[clubJaqkDemo24x7] syncRunningTournamentEntries warning:', err?.message || err);
    return 0;
  }
}

async function syncRegisteringTournamentEntries(
  supabaseAdmin,
  { tournament, targetEntries = 22, memberPool, cashierStaffId, nowMs, forceReset = false },
) {
  if (!tournament?.id) return 0;
  try {
    const startingChips = Math.max(5000, Number(tournament.starting_chips) || 20000);
    const { data: existingRaw, error: regReadErr } = await supabaseAdmin
      .from('commander_tournament_entries')
      .select('id, status')
      .eq('tournament_id', tournament.id)
      .neq('status', 'cancelled')
      .limit(150);
    if (regReadErr) {
      console.warn('[clubJaqkDemo24x7] registering tournament entries read warning:', regReadErr.message || regReadErr);
    }
    const existing = Array.isArray(existingRaw) ? existingRaw : [];

    if (!forceReset && existing.length >= 16) {
      return existing.length;
    }

    if (existing.length > 0) {
      const { error: regDelErr } = await supabaseAdmin
        .from('commander_tournament_entries')
        .delete()
        .eq('tournament_id', tournament.id);
      if (regDelErr) {
        console.warn('[clubJaqkDemo24x7] registering tournament entries clear warning:', regDelErr.message || regDelErr);
      }
    }

    const rows = [];
    for (let idx = 0; idx < targetEntries; idx += 1) {
      const member = memberPool[idx % memberPool.length];
      const playerName = member
        ? `${member.first_name || ''} ${member.last_name || ''}`.trim()
        : `Registered Player ${idx + 1}`;
      const regIso = new Date(nowMs - (targetEntries - idx) * 120000).toISOString();
      rows.push({
        tournament_id: tournament.id,
        player_id: null,
        player_name: playerName,
        player_phone: `+1555900${String(2800 + idx)}`,
        status: 'registered',
        table_number: null,
        seat_number: null,
        current_chips: startingChips,
        registration_method: idx % 3 === 0 ? 'app' : 'walk_in',
        payment_method: 'cash',
        cashier_staff_id: cashierStaffId || null,
        rebuy_count: 0,
        rebuy_fees: 0,
        addon_taken: false,
        registered_at: regIso,
        metadata: {
          cage_registered_at: regIso,
          demo_seed: true,
        },
      });
    }

    const { error: insErr } = await supabaseAdmin
      .from('commander_tournament_entries')
      .insert(rows);
    if (insErr) {
      console.warn('[clubJaqkDemo24x7] registering tournament entries insert warning:', insErr.message || insErr);
      return 0;
    }
    return rows.length;
  } catch (err) {
    console.warn('[clubJaqkDemo24x7] syncRegisteringTournamentEntries warning:', err?.message || err);
    return 0;
  }
}

async function syncActiveDealerRotations(
  supabaseAdmin,
  { activeTables, dealers, dealerBucket, todayChicago, nowMs, nowIso },
) {
  if (!Array.isArray(dealers) || dealers.length === 0) return;
  try {
    const { data: openRotationsRaw, error: rotReadErr } = await supabaseAdmin
      .from('commander_dealer_rotations')
      .select('id, table_id, table_number, dealer_id, started_at')
      .eq('venue_id', JAQK_VENUE_ID)
      .is('ended_at', null)
      .limit(100);
    if (rotReadErr) {
      console.warn('[clubJaqkDemo24x7] dealer rotations read warning:', rotReadErr.message || rotReadErr);
    }
    const openRotations = Array.isArray(openRotationsRaw) ? openRotationsRaw : [];

    const desiredByTableNum = new Map();
    activeTables.forEach((slot, idx) => {
      const dealer = dealers[(dealerBucket + idx) % dealers.length];
      if (!dealer || !slot?.table) return;
      desiredByTableNum.set(Number(slot.table.table_number), {
        table: slot.table,
        gameId: slot.gameId || null,
        dealer,
      });
    });

    const keptTableNums = new Set();
    for (const rot of openRotations) {
      const tNum = Number(rot.table_number);
      const desired = desiredByTableNum.get(tNum);
      const startedMs = rot.started_at ? Date.parse(rot.started_at) : NaN;
      const pushFresh = Number.isFinite(startedMs) && nowMs - startedMs < 35 * 60 * 1000;
      if (
        desired
        && String(rot.dealer_id || '') === String(desired.dealer.id)
        && pushFresh
        && !keptTableNums.has(tNum)
      ) {
        keptTableNums.add(tNum);
      } else {
        const { error: rotEndErr } = await supabaseAdmin
          .from('commander_dealer_rotations')
          .update({ ended_at: nowIso })
          .eq('id', rot.id)
          .eq('venue_id', JAQK_VENUE_ID);
        if (rotEndErr) {
          console.warn('[clubJaqkDemo24x7] dealer rotation close warning:', rotEndErr.message || rotEndErr);
        }
      }
    }

    const rotationsToInsert = [];
    let idx = 0;
    for (const [tNum, desired] of desiredByTableNum.entries()) {
      idx += 1;
      if (keptTableNums.has(tNum)) continue;
      rotationsToInsert.push({
        venue_id: JAQK_VENUE_ID,
        table_id: desired.table.id,
        table_number: tNum,
        game_id: desired.gameId,
        dealer_id: desired.dealer.id,
        dealer_name: desired.dealer.display_name || 'Club Dealer',
        rotation_date: todayChicago,
        started_at: new Date(nowMs - ((idx * 3) % 18 + 4) * 60 * 1000).toISOString(),
        ended_at: null,
      });
    }

    if (rotationsToInsert.length > 0) {
      const { error: rotInsErr } = await supabaseAdmin
        .from('commander_dealer_rotations')
        .insert(rotationsToInsert);
      if (rotInsErr) {
        console.warn('[clubJaqkDemo24x7] dealer rotations insert warning:', rotInsErr.message || rotInsErr);
      }
    }
  } catch (err) {
    console.warn('[clubJaqkDemo24x7] dealer rotations sync warning:', err?.message || err);
  }
}

async function ensureDailyCageTransactions(
  supabaseAdmin,
  { todayChicago, cashMemberPool, cashierStaffId, nowMs },
) {
  try {
    const recentCutoffIso = new Date(nowMs - 14 * 3600 * 1000).toISOString();
    const { data: recentTxRaw, error: txReadErr } = await supabaseAdmin
      .from('commander_cash_transactions')
      .select('id, idempotency_key, amount')
      .eq('venue_id', JAQK_VENUE_ID)
      .gte('created_at', recentCutoffIso)
      .limit(40);
    if (txReadErr) {
      console.warn('[clubJaqkDemo24x7] daily cage read warning:', txReadErr.message || txReadErr);
    }
    const recentTx = Array.isArray(recentTxRaw) ? recentTxRaw : [];
    const byIdemKey = new Map(
      recentTx
        .filter((t) => Boolean(t.idempotency_key))
        .map((t) => [String(t.idempotency_key), t]),
    );
    const existingKeys = new Set(byIdemKey.keys());

    // Keep exact 12 daily cage transactions while ensuring slots 05 & 09 form two $5,900 ($11,800 aggregate)
    // cash buy-ins for VIP member #2 so CageComplianceDrawer (title31.js) renders live CTR + MTL alerts.
    const specs = [
      { slot: '01', type: 'buy_in', amount: 500, table_number: 2, seat_number: 1, minsAgo: 175, memberIdx: 0 },
      { slot: '02', type: 'buy_in', amount: 1500, table_number: 3, seat_number: 2, minsAgo: 162, memberIdx: 2 },
      { slot: '03', type: 'buy_in', amount: 1000, table_number: 4, seat_number: 3, minsAgo: 148, memberIdx: 3 },
      { slot: '04', type: 'buy_in', amount: 2500, table_number: 8, seat_number: 1, minsAgo: 135, memberIdx: 4 },
      { slot: '05', type: 'buy_in', amount: 5900, table_number: 12, seat_number: 5, minsAgo: 120, memberIdx: 1 },
      { slot: '06', type: 'add_on', amount: 1000, table_number: 3, seat_number: 5, minsAgo: 104, memberIdx: 6 },
      { slot: '07', type: 'time_purchase', amount: 165, table_number: 1, seat_number: 4, minsAgo: 92, memberIdx: 7 },
      { slot: '08', type: 'cash_out', amount: 1420, table_number: 2, seat_number: 6, minsAgo: 78, memberIdx: 8 },
      { slot: '09', type: 'buy_in', amount: 5900, table_number: 12, seat_number: 5, minsAgo: 22, memberIdx: 1 },
      { slot: '10', type: 'membership', amount: 45, table_number: 1, seat_number: 2, minsAgo: 49, memberIdx: 10 },
      { slot: '11', type: 'cash_out', amount: 2395, table_number: 4, seat_number: 2, minsAgo: 31, memberIdx: 11 },
      { slot: '12', type: 'buy_in', amount: 1500, table_number: 3, seat_number: 7, minsAgo: 16, memberIdx: 12 },
    ];

    for (const ctrSlot of ['05', '09']) {
      const existingRow = byIdemKey.get(`jaqk-demo-cage:${todayChicago}:${ctrSlot}`);
      if (existingRow?.id && Number(existingRow.amount) !== 5900) {
        const vipMember = cashMemberPool[1 % Math.max(1, cashMemberPool.length)];
        const vipName = vipMember
          ? `${vipMember.first_name || ''} ${vipMember.last_name || ''}`.trim()
          : `${JAQK_SEED_MEMBERS[1].first_name} ${JAQK_SEED_MEMBERS[1].last_name}`;
        const vipTag = await resolveMemberCashTag(supabaseAdmin, JAQK_VENUE_ID, {
          memberId: vipMember?.id || null,
        }).catch(() => '');
        const { error: ctrTxUpdErr } = await supabaseAdmin
          .from('commander_cash_transactions')
          .update({
            player_name: vipName,
            type: 'buy_in',
            amount: 5900,
            chip_count: 5900,
            notes: placeMemberTag('Club JAQK Live Floor Session', vipTag),
          })
          .eq('id', existingRow.id)
          .eq('venue_id', JAQK_VENUE_ID);
        if (ctrTxUpdErr) {
          console.warn('[clubJaqkDemo24x7] ctr cage tx upgrade warning:', ctrTxUpdErr.message || ctrTxUpdErr);
        }
      }
    }

    if (recentTx.length >= 12) return;

    const toInsert = [];
    for (let idx = 0; idx < specs.length; idx += 1) {
      const sp = specs[idx];
      const idemKey = `jaqk-demo-cage:${todayChicago}:${sp.slot}`;
      if (existingKeys.has(idemKey)) continue;
      const mIdx = sp.memberIdx !== undefined ? sp.memberIdx : idx;
      const member = cashMemberPool[mIdx % cashMemberPool.length];
      const playerName = member
        ? `${member.first_name || ''} ${member.last_name || ''}`.trim()
        : JAQK_SEED_MEMBERS[mIdx].first_name + ' ' + JAQK_SEED_MEMBERS[mIdx].last_name;
      const memberTag = await resolveMemberCashTag(supabaseAdmin, JAQK_VENUE_ID, {
        memberId: member?.id || null,
      }).catch(() => '');
      toInsert.push({
        venue_id: JAQK_VENUE_ID,
        player_name: playerName,
        type: sp.type,
        amount: sp.amount,
        chip_count: sp.type === 'time_purchase' || sp.type === 'membership' ? 0 : sp.amount,
        payment_method: 'cash',
        rebuy_fee: 0,
        table_number: sp.table_number,
        seat_number: sp.seat_number,
        processed_by: cashierStaffId || null,
        idempotency_key: idemKey,
        notes: placeMemberTag('Club JAQK Live Floor Session', memberTag),
        created_at: new Date(nowMs - sp.minsAgo * 60 * 1000).toISOString(),
      });
    }

    if (toInsert.length > 0) {
      const { error: txErr } = await supabaseAdmin
        .from('commander_cash_transactions')
        .insert(toInsert);
      if (txErr) {
        for (const row of toInsert) {
          const { error: rowTxErr } = await supabaseAdmin.from('commander_cash_transactions').insert(row);
          if (rowTxErr) {
            console.warn('[clubJaqkDemo24x7] single cage tx insert warning:', rowTxErr.message || rowTxErr);
          }
        }
      }
    }
  } catch (err) {
    console.warn('[clubJaqkDemo24x7] daily cage transactions sync warning:', err?.message || err);
  }
}

/**
 * Autonomous 24/7 floor heartbeat for Club JAQK (`venue_id = 1996`).
 * Idempotently maintains:
 *   - Open business day (`room_open = true`, fresh today `last_open_day`)
 *   - 6 active cash games with 46-50 real human players seated in
 *     `commander_table_seats`, `commander_table_sessions`, `commander_seats`,
 *     and `commander_player_sessions`
 *   - Active `commander_dealer_rotations` across all open cash & tournament tables
 *   - 14-20 active demo waitlist players on quarantined 555 phones
 *   - 2 simultaneously `running` tournaments (NLH Deepstack on Tables 15-17 +
 *     PLO Six-Max Bounty on Tables 18-19) with chip-conserving seated players in
 *     `commander_tournament_entries`, plus 1 `registration` tournament (+55m) with
 *     22 registered players and 1 `completed` tournament today with paid finishers
 *   - Business-day `commander_cash_transactions` so Daily Cage Net is always live
 */
export async function runClubJaqk24x7FloorHeartbeat(
  supabaseAdmin,
  {
    forceReset = false,
    fullFactoryReset = false,
    resetFloor = false,
    forceRefresh = false,
    _skipFactoryResetCheck = false,
    _factoryResetSummary = null,
    now = new Date(),
  } = {},
) {
  if (!supabaseAdmin) {
    throw new Error('Supabase Admin Client Is Required');
  }

  const nowDate = now instanceof Date ? now : new Date(now);
  const nowMs = nowDate.getTime();
  const nowIso = nowDate.toISOString();
  const todayChicago = getClubJaqkCentralDateKey(nowDate);
  const explicitFactoryReset = Boolean(fullFactoryReset || resetFloor || forceRefresh);

  let factoryResetSummary = _factoryResetSummary;
  let dailyFactoryResetPerformed = Boolean(_factoryResetSummary);
  let activeResetMeta = null;

  if (!_skipFactoryResetCheck) {
    activeResetMeta = await readClubJaqkResetMetadata(supabaseAdmin, {
      venueId: JAQK_VENUE_ID,
      now: nowDate,
    });
    if (activeResetMeta.needsDailyReset || explicitFactoryReset) {
      factoryResetSummary = await runClubJaqkFactoryWipeAndMemberReset(supabaseAdmin, {
        venueId: JAQK_VENUE_ID,
        now: nowDate,
        seedMembers: JAQK_SEED_MEMBERS,
        canonicalWaitlistSeeds: WAITLIST_SEED_PLAYERS,
        reason: activeResetMeta.needsDailyReset ? 'daily_midnight_ct' : 'manual_reset_floor',
      });
      dailyFactoryResetPerformed = true;
    }
  }

  const effectiveForceReset = Boolean(forceReset || dailyFactoryResetPerformed || explicitFactoryReset);

  await purgeSyntheticClubJaqkRecords(supabaseAdmin, JAQK_VENUE_ID);

  let midDayTidy = null;
  if (!dailyFactoryResetPerformed && !effectiveForceReset) {
    midDayTidy = await tidyStaleExcessClubJaqkRecords(supabaseAdmin, {
      venueId: JAQK_VENUE_ID,
      nowMs,
      canonicalWaitlistSeeds: WAITLIST_SEED_PLAYERS,
    });
  }

  const dealerBucket = Math.floor(nowMs / 1800000);
  const breathBucket = Math.floor(nowMs / 900000);

  // ── 1. Load tables, active staff roster & active human member directory ───
  const [
    { data: existingTables, error: tablesErr },
    { data: staffRows, error: staffErr },
    { data: memberRowsRaw, error: membersErr },
  ] = await Promise.all([
    supabaseAdmin
      .from('commander_tables')
      .select('id, venue_id, table_number, table_name, max_seats, status, mode, current_game_id, tournament_id, game_type, stakes, occupied_seats, player_count')
      .eq('venue_id', JAQK_VENUE_ID)
      .order('table_number', { ascending: true }),
    supabaseAdmin
      .from('commander_staff')
      .select('id, display_name, role, email, is_active')
      .eq('venue_id', JAQK_VENUE_ID)
      .eq('is_active', true)
      .order('id', { ascending: true }),
    supabaseAdmin
      .from('commander_members')
      .select('id, venue_id, member_number, first_name, last_name, email, phone, membership_tier, membership_status, user_id')
      .eq('venue_id', JAQK_VENUE_ID)
      .eq('membership_status', 'active')
      .order('member_number', { ascending: true })
      .limit(250),
  ]);

  if (tablesErr) {
    console.warn('[clubJaqkDemo24x7] commander_tables read warning:', tablesErr.message || tablesErr);
  }
  if (staffErr) {
    console.warn('[clubJaqkDemo24x7] commander_staff read warning:', staffErr.message || staffErr);
  }
  if (membersErr) {
    console.warn('[clubJaqkDemo24x7] commander_members read warning:', membersErr.message || membersErr);
  }

  let tables = Array.isArray(existingTables) ? [...existingTables] : [];
  const allStaff = Array.isArray(staffRows) ? staffRows : [];
  const dealers = allStaff.filter((s) => ['dealer', 'dualrate'].includes(String(s.role || '').toLowerCase()));
  const managerStaff =
    allStaff.find((s) => isClubJaqkDemoEmail(s.email))
    || allStaff.find((s) => String(s.role || '').toLowerCase() === 'manager')
    || null;
  const cashierStaff =
    allStaff.find((s) => String(s.role || '').toLowerCase() === 'cashier')
    || managerStaff
    || null;

  const cleanMembers = (Array.isArray(memberRowsRaw) ? memberRowsRaw : []).filter(
    (m) => !isSyntheticCommanderPersonName(m.first_name, m.last_name, m.email),
  );
  const memberRoster = cleanMembers.length >= 60
    ? cleanMembers
    : [
        ...cleanMembers,
        ...JAQK_SEED_MEMBERS.slice(cleanMembers.length).map((m, i) => ({
          id: null,
          venue_id: JAQK_VENUE_ID,
          user_id: null,
          ...m,
          _fallbackIndex: i,
        })),
      ];

  // Validate linked profile IDs once so fk_commander_*_player_id_profiles never rejects an orphaned user_id
  const candidateUserIds = [...new Set(cleanMembers.map((m) => m.user_id).filter(Boolean))];
  const validProfileIds = new Set();
  if (candidateUserIds.length > 0) {
    const { data: profRows, error: profReadErr } = await supabaseAdmin
      .from('profiles')
      .select('id')
      .in('id', candidateUserIds.slice(0, 120));
    if (profReadErr) {
      console.warn('[clubJaqkDemo24x7] profiles link check warning:', profReadErr.message || profReadErr);
    }
    for (const p of Array.isArray(profRows) ? profRows : []) {
      if (p?.id) validProfileIds.add(String(p.id));
    }
  }

  // Disjoint player pools so no person sits simultaneously in cash, tournaments, and waitlist
  const cashMemberPool = memberRoster.slice(0, 54);
  const primaryTourneyPool = memberRoster.slice(54, 90).length >= 36
    ? memberRoster.slice(54, 90)
    : [...memberRoster.slice(54), ...JAQK_SEED_MEMBERS.slice(54, 90)];
  const secondaryTourneyPool = [
    ...memberRoster.slice(90),
    ...JAQK_SEED_MEMBERS.slice(68, 96),
  ];
  const regTourneyPool = JAQK_SEED_MEMBERS.slice(46, 76);

  await ensureClubJaqkOpenBusinessDay(supabaseAdmin, {
    nowDate,
    nowMs,
    nowIso,
    managerStaffId: managerStaff?.id || null,
    cashMemberPool,
  });

  // Ensure standard floor tables exist (6 cash tables + 5 tournament tables = 11 minimum)
  const requiredTableNums = [1, 2, 3, 4, 8, 12, 15, 16, 17, 18, 19];
  const existingNums = new Set(tables.map((t) => Number(t.table_number)));
  const missingTableNums = requiredTableNums.filter((num) => !existingNums.has(num));
  if (missingTableNums.length > 0) {
    const missingTables = missingTableNums.map((num) => ({
      venue_id: JAQK_VENUE_ID,
      table_number: num,
      table_name: `Table ${num}`,
      max_seats: 9,
      status: 'available',
      mode: 'cash',
    }));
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
  const tablesById = new Map(tables.map((t) => [String(t.id), t]));

  const pickDealerId = (slotIdx) => {
    if (!dealers.length) return null;
    return dealers[(dealerBucket + slotIdx) % dealers.length]?.id || null;
  };

  // ── A. Cash Games & Tables (6 Deduplicated Active Cash Tables 24/7) ───────
  const { data: runningGamesRaw, error: gamesReadErr } = await supabaseAdmin
    .from('commander_games')
    .select('id, venue_id, table_id, game_type, stakes, min_buyin, max_buyin, max_players, current_players, dealer_staff_id, status, started_at')
    .eq('venue_id', JAQK_VENUE_ID)
    .eq('status', 'running')
    .order('created_at', { ascending: true });

  if (gamesReadErr) {
    console.warn('[clubJaqkDemo24x7] commander_games read warning:', gamesReadErr.message || gamesReadErr);
  }

  const rawRunningGames = Array.isArray(runningGamesRaw) ? [...runningGamesRaw] : [];
  const cashTableSlots = selectCashTables(tables, 6);
  const cashTableIds = new Set(cashTableSlots.map((s) => s.table.id));

  // Always maintain 1 canonical running game per cash table and close duplicate/orphan running games
  const ensuredGames = [];
  const retainedGameIds = new Set();
  for (let idx = 0; idx < cashTableSlots.length; idx += 1) {
    const { table, spec } = cashTableSlots[idx];
    const dealerStaffId = pickDealerId(idx);
    const existingOnTable = rawRunningGames.find(
      (g) => String(g.table_id) === String(table.id) && !retainedGameIds.has(g.id),
    );
    const targetPlayers = effectiveForceReset
      ? spec.current_players
      : computeBreathingPlayerCount(existingOnTable?.current_players || spec.current_players, spec.max_players, breathBucket, idx);

    let activeGame = existingOnTable || null;
    if (existingOnTable) {
      retainedGameIds.add(existingOnTable.id);
      const gameUpdatePayload = {
        game_type: spec.game_type,
        stakes: spec.stakes,
        min_buyin: spec.min_buyin,
        max_buyin: spec.max_buyin,
        max_players: spec.max_players,
        current_players: targetPlayers,
        dealer_staff_id: dealerStaffId,
        status: 'running',
        ...(dailyFactoryResetPerformed
          ? { started_at: new Date(nowMs - (35 + idx * 18) * 60 * 1000).toISOString() }
          : {}),
      };
      const { data: updGame, error: updGameErr } = await supabaseAdmin
        .from('commander_games')
        .update(gameUpdatePayload)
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
          current_players: targetPlayers,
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
          occupied_seats: targetPlayers,
          player_count: targetPlayers,
        })
        .eq('id', table.id)
        .eq('venue_id', JAQK_VENUE_ID);
      if (tblSyncErr) {
        console.warn('[clubJaqkDemo24x7] cash table sync warning:', tblSyncErr.message || tblSyncErr);
      }
    }
  }

  for (const oldGame of rawRunningGames) {
    if (retainedGameIds.has(oldGame.id)) continue;
    const { error: closeErr } = await supabaseAdmin
      .from('commander_games')
      .update({ status: 'closed', closed_at: nowIso })
      .eq('id', oldGame.id)
      .eq('venue_id', JAQK_VENUE_ID);
    if (closeErr) {
      console.warn('[clubJaqkDemo24x7] close duplicate running game warning:', closeErr.message || closeErr);
    }
  }
  const runningGames = ensuredGames;

  // Seat real members into commander_table_seats, commander_table_sessions, commander_seats & commander_player_sessions
  const seatedCashPlayersCount = await syncCashSeatsAndLiveSessions(supabaseAdmin, {
    runningGames,
    tablesById,
    cashMemberPool,
    validProfileIds,
    nowMs,
    nowIso,
    breathBucket,
    forceReset: effectiveForceReset,
  });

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

  if (effectiveForceReset) {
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
      if (String(row.game_type || '').toLowerCase() === 'nlh' && String(row.stakes || '').trim() === '1/3') {
        const healedGameId = gameIdFor('nlh', '1/2');
        const { error: healStakesErr } = await supabaseAdmin
          .from('commander_waitlist')
          .update({ stakes: '1/2', game_id: healedGameId })
          .eq('id', row.id)
          .eq('venue_id', JAQK_VENUE_ID);
        if (healStakesErr) {
          console.warn('[clubJaqkDemo24x7] heal 1/3 waitlist stakes warning:', healStakesErr.message || healStakesErr);
        } else {
          row.stakes = '1/2';
          row.game_id = healedGameId;
        }
      }
      kept.push(row);
    }
    activeWaitlist = kept;

    if (activeWaitlist.length < 14) {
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

  // ── C. 24/7 Autonomous Tournaments (2 running + 1 registration + 1 completed today) ─
  const { data: tourneyRowsRaw, error: tourneyReadErr } = await supabaseAdmin
    .from('commander_tournaments')
    .select('id, venue_id, name, tournament_type, variant, status, buyin_amount, buyin_fee, bounty_amount, starting_chips, scheduled_start, actual_start, ended_at, current_level, level_time_remaining, current_entries, players_remaining, guaranteed_pool, actual_prizepool, paying_places, late_registration_levels, late_reg_open, tables_remaining, total_chips_in_play, average_stack, final_payouts, settings, updated_at')
    .eq('venue_id', JAQK_VENUE_ID)
    .in('status', ['running', 'registration', 'scheduled', 'completed'])
    .order('scheduled_start', { ascending: false })
    .limit(60);

  if (tourneyReadErr) {
    console.warn('[clubJaqkDemo24x7] commander_tournaments read warning:', tourneyReadErr.message || tourneyReadErr);
  }

  const allTourneys = Array.isArray(tourneyRowsRaw) ? [...tourneyRowsRaw] : [];
  const staleRegCutoffMs = nowMs - 3 * 60 * 60 * 1000;

  const freshRegistrationRows = [];
  let reusableRegRow = null;
  for (const t of allTourneys) {
    if (t.status === 'registration' || t.status === 'scheduled') {
      const schedMs = Date.parse(t.scheduled_start);
      const isFresh = Number.isFinite(schedMs) && schedMs >= staleRegCutoffMs;
      if (effectiveForceReset && isFresh && t.status === 'registration' && !reusableRegRow) {
        reusableRegRow = t;
        continue;
      }
      if (effectiveForceReset || !isFresh) {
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

  const isSecondaryPloRow = (t) =>
    String(t?.variant || '').toLowerCase() === 'plo'
    || /plo/i.test(String(t?.name || ''));

  let activeRunning = runningCandidates.find((t) => !isSecondaryPloRow(t)) || null;
  let secondaryRunning = runningCandidates.find((t) => isSecondaryPloRow(t) && t.id !== activeRunning?.id) || null;

  let completedToday = allTourneys.find((t) => {
    if (t.status !== 'completed') return false;
    const endedMs = Date.parse(t.ended_at || t.updated_at || t.scheduled_start);
    return Number.isFinite(endedMs) && endedMs >= nowMs - 18 * 60 * 60 * 1000;
  }) || null;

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

  // Complete any duplicate running tournaments outside the canonical Primary NLH & Secondary PLO pair
  for (const extraRunning of runningCandidates) {
    if (extraRunning.id === activeRunning?.id || extraRunning.id === secondaryRunning?.id) continue;
    await finalizeTournamentEntriesForCompletedEvent(supabaseAdmin, {
      tournament: extraRunning,
      memberPool: primaryTourneyPool,
      cashierStaffId: cashierStaff?.id || null,
      nowIso,
    });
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
    await freeTournamentTables(extraRunning.id);
  }

  const primaryTourneyTables = selectTournamentTables(tables, cashTableIds, 3, JAQK_TOURNAMENT_PRIMARY_TABLES);
  const usedAfterPrimary = new Set([...cashTableIds, ...primaryTourneyTables.map((t) => t.id)]);
  const secondaryTourneyTables = selectTournamentTables(tables, usedAfterPrimary, 2, JAQK_TOURNAMENT_SECONDARY_TABLES);

  const assignSpecificTournamentTables = async (tournamentId, targetTables, seatsPerTable = 8) => {
    if (!tournamentId || !Array.isArray(targetTables)) return;
    for (const tbl of targetTables) {
      const { error: assignErr } = await supabaseAdmin
        .from('commander_tables')
        .update({
          status: 'in_use',
          mode: 'tournament',
          tournament_id: tournamentId,
          current_game_id: null,
          occupied_seats: seatsPerTable,
          player_count: seatsPerTable,
        })
        .eq('id', tbl.id)
        .eq('venue_id', JAQK_VENUE_ID);
      if (assignErr) {
        console.warn('[clubJaqkDemo24x7] assign tournament table warning:', assignErr.message || assignErr);
      }
    }
  };

  const buildClockSettings = (existingSettings, computedLevel, levelStartedAt) => ({
    ...(existingSettings && typeof existingSettings === 'object' && !Array.isArray(existingSettings)
      ? existingSettings
      : {}),
    clock_state: {
      isRunning: true,
      currentLevel: Math.max(0, (Number(computedLevel) || 1) - 1),
      levelStartedAt,
      pausedAt: null,
      pausedDuration: 0,
    },
  });

  // ── C1. Primary Running Tournament: Club JAQK 24/7 Live Deepstack Championship (Tables 15, 16, 17) ─
  const liveState = activeRunning
    ? computeLiveTournamentClockState({ ...activeRunning, current_entries: 36, starting_chips: 25000 }, nowMs, {
        maxPhysicalTables: Math.max(1, primaryTourneyTables.length),
        minActivePerTable: 5,
        maxSeatsPerTable: 9,
      })
    : null;
  const needsRolloverSpawn = Boolean(!activeRunning || (!effectiveForceReset && liveState && liveState.computedLevel > 15));

  if (effectiveForceReset && activeRunning) {
    const freshStartIso = new Date(nowMs - 36 * 60 * 1000).toISOString();
    const freshLevelStartIso = new Date(nowMs - 6 * 60 * 1000).toISOString();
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
        current_entries: 36,
        players_remaining: 24,
        guaranteed_pool: 10000,
        actual_prizepool: 10000,
        paying_places: 7,
        late_registration_levels: 6,
        late_reg_open: true,
        tables_remaining: Math.max(1, primaryTourneyTables.length),
        total_chips_in_play: 900000,
        average_stack: 37500,
        blind_structure: [...JAQK_TDA_BLIND_STRUCTURE],
        payout_structure: [...JAQK_PAYOUT_STRUCTURE],
        settings: buildClockSettings(activeRunning.settings, 3, freshLevelStartIso),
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
    await assignSpecificTournamentTables(activeRunning.id, primaryTourneyTables, 8);
  } else if (needsRolloverSpawn) {
    if (activeRunning) {
      await finalizeTournamentEntriesForCompletedEvent(supabaseAdmin, {
        tournament: activeRunning,
        memberPool: primaryTourneyPool,
        cashierStaffId: cashierStaff?.id || null,
        nowIso,
      });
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
    const freshLevelStartIso = new Date(nowMs - 6 * 60 * 1000).toISOString();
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
        current_entries: 36,
        players_remaining: 24,
        guaranteed_pool: 10000,
        actual_prizepool: 10000,
        paying_places: 7,
        late_registration_levels: 6,
        late_reg_open: true,
        tables_remaining: Math.max(1, primaryTourneyTables.length),
        total_chips_in_play: 900000,
        average_stack: 37500,
        blind_structure: [...JAQK_TDA_BLIND_STRUCTURE],
        payout_structure: [...JAQK_PAYOUT_STRUCTURE],
        settings: buildClockSettings(null, 3, freshLevelStartIso),
        broadcast_to_smarter: false,
        updated_at: nowIso,
      })
      .select()
      .maybeSingle();

    if (createRunErr) {
      console.warn('[clubJaqkDemo24x7] create running tournament warning:', createRunErr.message || createRunErr);
    } else if (createdRunning) {
      activeRunning = createdRunning;
      await assignSpecificTournamentTables(activeRunning.id, primaryTourneyTables, 8);
    }
  } else if (activeRunning && liveState) {
    const { data: tickedRunning, error: tickErr } = await supabaseAdmin
      .from('commander_tournaments')
      .update({
        current_level: liveState.computedLevel,
        level_time_remaining: liveState.levelTimeRemaining,
        late_reg_open: liveState.lateRegOpen,
        current_entries: 36,
        players_remaining: liveState.playersRemaining,
        average_stack: liveState.averageStack,
        tables_remaining: liveState.tablesRemaining,
        total_chips_in_play: liveState.totalChips,
        settings: buildClockSettings(activeRunning.settings, liveState.computedLevel, liveState.levelStartedAt),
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
    await assignSpecificTournamentTables(
      activeRunning.id,
      primaryTourneyTables,
      Math.max(5, Math.round(liveState.playersRemaining / Math.max(1, primaryTourneyTables.length))),
    );
  }

  let primarySeatedCount = 0;
  if (activeRunning?.id && primaryTourneyTables.length > 0) {
    primarySeatedCount = await syncRunningTournamentEntries(supabaseAdmin, {
      tournament: activeRunning,
      assignedTables: primaryTourneyTables,
      totalEntries: 36,
      activePlayers: Number(activeRunning.players_remaining) || 24,
      memberPool: primaryTourneyPool,
      cashierStaffId: cashierStaff?.id || null,
      nowMs,
      nowIso,
      seedOffset: 0,
      forceReset: effectiveForceReset,
    });
  }

  // ── C2. Secondary Running Tournament: Club JAQK 24/7 PLO Six-Max Bounty (Tables 18, 19) ─
  let secondarySeatedCount = 0;
  if (secondaryTourneyTables.length > 0) {
    const secLiveState = secondaryRunning
      ? computeLiveTournamentClockState({ ...secondaryRunning, current_entries: 24, starting_chips: 20000 }, nowMs, {
          maxPhysicalTables: secondaryTourneyTables.length,
          minActivePerTable: 5,
          maxSeatsPerTable: 8,
        })
      : null;
    const needsSecondarySpawn = Boolean(!secondaryRunning || (!effectiveForceReset && secLiveState && secLiveState.computedLevel > 15));

    if (effectiveForceReset && secondaryRunning) {
      const secStartIso = new Date(nowMs - 68 * 60 * 1000).toISOString();
      const secLevelStartIso = new Date(nowMs - 8 * 60 * 1000).toISOString();
      const { data: rehydratedSec, error: rehydrateSecErr } = await supabaseAdmin
        .from('commander_tournaments')
        .update({
          name: JAQK_SECONDARY_TOURNAMENT_NAME,
          tournament_type: 'bounty',
          variant: 'plo',
          status: 'running',
          buyin_amount: 130,
          buyin_fee: 20,
          bounty_amount: 50,
          starting_chips: 20000,
          actual_start: secStartIso,
          scheduled_start: secStartIso,
          current_level: 5,
          level_time_remaining: 420,
          current_entries: 24,
          players_remaining: 14,
          guaranteed_pool: 4000,
          actual_prizepool: 4000,
          paying_places: 5,
          late_registration_levels: 6,
          late_reg_open: true,
          tables_remaining: secondaryTourneyTables.length,
          total_chips_in_play: 480000,
          average_stack: 34285,
          blind_structure: [...JAQK_TDA_BLIND_STRUCTURE],
          payout_structure: [...JAQK_PAYOUT_STRUCTURE],
          settings: buildClockSettings(secondaryRunning.settings, 5, secLevelStartIso),
          broadcast_to_smarter: false,
          updated_at: nowIso,
        })
        .eq('id', secondaryRunning.id)
        .eq('venue_id', JAQK_VENUE_ID)
        .select()
        .maybeSingle();
      if (!rehydrateSecErr && rehydratedSec) secondaryRunning = rehydratedSec;
      await assignSpecificTournamentTables(secondaryRunning.id, secondaryTourneyTables, 7);
    } else if (needsSecondarySpawn) {
      if (secondaryRunning) {
        await finalizeTournamentEntriesForCompletedEvent(supabaseAdmin, {
          tournament: secondaryRunning,
          memberPool: secondaryTourneyPool,
          cashierStaffId: cashierStaff?.id || null,
          nowIso,
        });
        const { error: secRollErr } = await supabaseAdmin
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
          .eq('id', secondaryRunning.id)
          .eq('venue_id', JAQK_VENUE_ID);
        if (secRollErr) {
          console.warn('[clubJaqkDemo24x7] secondary tournament rollover warning:', secRollErr.message || secRollErr);
        }
        await freeTournamentTables(secondaryRunning.id);
      }

      const secStartIso = new Date(nowMs - 68 * 60 * 1000).toISOString();
      const secLevelStartIso = new Date(nowMs - 8 * 60 * 1000).toISOString();
      const { data: createdSec, error: createSecErr } = await supabaseAdmin
        .from('commander_tournaments')
        .insert({
          venue_id: JAQK_VENUE_ID,
          name: JAQK_SECONDARY_TOURNAMENT_NAME,
          tournament_type: 'bounty',
          variant: 'plo',
          status: 'running',
          buyin_amount: 130,
          buyin_fee: 20,
          bounty_amount: 50,
          starting_chips: 20000,
          actual_start: secStartIso,
          scheduled_start: secStartIso,
          current_level: 5,
          level_time_remaining: 420,
          current_entries: 24,
          players_remaining: 14,
          guaranteed_pool: 4000,
          actual_prizepool: 4000,
          paying_places: 5,
          late_registration_levels: 6,
          late_reg_open: true,
          tables_remaining: secondaryTourneyTables.length,
          total_chips_in_play: 480000,
          average_stack: 34285,
          blind_structure: [...JAQK_TDA_BLIND_STRUCTURE],
          payout_structure: [...JAQK_PAYOUT_STRUCTURE],
          settings: buildClockSettings(null, 5, secLevelStartIso),
          broadcast_to_smarter: false,
          updated_at: nowIso,
        })
        .select()
        .maybeSingle();
      if (!createSecErr && createdSec) {
        secondaryRunning = createdSec;
        await assignSpecificTournamentTables(secondaryRunning.id, secondaryTourneyTables, 7);
      }
    } else if (secondaryRunning && secLiveState) {
      const { data: tickedSec, error: tickSecErr } = await supabaseAdmin
        .from('commander_tournaments')
        .update({
          current_level: secLiveState.computedLevel,
          level_time_remaining: secLiveState.levelTimeRemaining,
          late_reg_open: secLiveState.lateRegOpen,
          current_entries: 24,
          players_remaining: secLiveState.playersRemaining,
          average_stack: secLiveState.averageStack,
          tables_remaining: secLiveState.tablesRemaining,
          total_chips_in_play: secLiveState.totalChips,
          settings: buildClockSettings(secondaryRunning.settings, secLiveState.computedLevel, secLiveState.levelStartedAt),
          updated_at: nowIso,
        })
        .eq('id', secondaryRunning.id)
        .eq('venue_id', JAQK_VENUE_ID)
        .select()
        .maybeSingle();
      if (!tickSecErr && tickedSec) secondaryRunning = tickedSec;
      await assignSpecificTournamentTables(
        secondaryRunning.id,
        secondaryTourneyTables,
        Math.max(5, Math.round(secLiveState.playersRemaining / secondaryTourneyTables.length)),
      );
    }

    if (secondaryRunning?.id) {
      secondarySeatedCount = await syncRunningTournamentEntries(supabaseAdmin, {
        tournament: secondaryRunning,
        assignedTables: secondaryTourneyTables,
        totalEntries: 24,
        activePlayers: Number(secondaryRunning.players_remaining) || 14,
        memberPool: secondaryTourneyPool,
        cashierStaffId: cashierStaff?.id || null,
        nowMs,
        nowIso,
        seedOffset: 7,
        forceReset: effectiveForceReset,
      });
    }
  }

  // Ensure 1 open `registration` tournament starting between now + 20m and now + 120m
  let activeRegistering = freshRegistrationRows.find((t) => {
    if (t.status !== 'registration') return false;
    const schedMs = Date.parse(t.scheduled_start);
    return Number.isFinite(schedMs) && schedMs >= nowMs + 20 * 60 * 1000 && schedMs <= nowMs + 120 * 60 * 1000;
  }) || null;

  if (!activeRegistering && effectiveForceReset && reusableRegRow) {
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
        blind_structure: [...JAQK_TDA_BLIND_STRUCTURE],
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

  if (activeRegistering?.id) {
    await syncRegisteringTournamentEntries(supabaseAdmin, {
      tournament: activeRegistering,
      targetEntries: 22,
      memberPool: regTourneyPool,
      cashierStaffId: cashierStaff?.id || null,
      nowMs,
      forceReset: effectiveForceReset,
    });
  }

  // Ensure 1 `completed` tournament within the last 18 hours with `final_payouts` + finalized entries populated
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
        current_entries: 24,
        players_remaining: 1,
        tables_remaining: 0,
        guaranteed_pool: 5000,
        actual_prizepool: 7200,
        paying_places: 5,
        late_registration_levels: 6,
        late_reg_open: false,
        total_chips_in_play: 480000,
        average_stack: 480000,
        blind_structure: [...JAQK_TDA_BLIND_STRUCTURE],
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

  if (completedToday?.id) {
    await finalizeTournamentEntriesForCompletedEvent(supabaseAdmin, {
      tournament: completedToday,
      memberPool: regTourneyPool,
      cashierStaffId: cashierStaff?.id || null,
      nowIso,
      forceReset: effectiveForceReset,
    });
  }

  // ── D. Active Dealer Rotations & Daily Cage Activity ──────────────────────
  const activeDealerTableSlots = [
    ...runningGames
      .map((g) => ({
        table: g.table_id ? tablesById.get(String(g.table_id)) : null,
        gameId: g.id,
      }))
      .filter((s) => Boolean(s.table)),
    ...(activeRunning?.id ? primaryTourneyTables.map((table) => ({ table, gameId: null })) : []),
    ...(secondaryRunning?.id ? secondaryTourneyTables.map((table) => ({ table, gameId: null })) : []),
  ];
  await syncActiveDealerRotations(supabaseAdmin, {
    activeTables: activeDealerTableSlots,
    dealers,
    dealerBucket,
    todayChicago,
    nowMs,
    nowIso,
  });

  await ensureDailyCageTransactions(supabaseAdmin, {
    todayChicago,
    cashMemberPool,
    cashierStaffId: cashierStaff?.id || null,
    nowMs,
  });

  const seatedTournamentPlayersCount = primarySeatedCount + secondarySeatedCount;
  const runningTournamentsCount = (activeRunning ? 1 : 0) + (secondaryRunning ? 1 : 0);

  await syncClubJaqkSecondaryModules(supabaseAdmin, {
    nowDate,
    nowMs,
    nowIso,
    todayChicago,
    tables,
    tablesById,
    runningGames,
    memberPool: cleanMembers,
    activeWaitlistCount: activeWaitlist.length,
    seatedPlayersCount: seatedCashPlayersCount + seatedTournamentPlayersCount,
    liveTournamentId: activeRunning?.id || null,
    completedTournamentId: completedToday?.id || null,
    managerStaffId: managerStaff?.id || null,
    cashierStaffId: cashierStaff?.id || null,
  });

  const finalResetEpoch = factoryResetSummary?.resetEpoch ?? activeResetMeta?.resetEpoch ?? 1;
  const finalResetCtDate =
    factoryResetSummary?.todayCt ?? activeResetMeta?.lastDailyResetCtDate ?? todayChicago;
  const finalResetEpochToken = formatClubJaqkResetEpochToken(finalResetCtDate, finalResetEpoch);

  return {
    ok: true,
    venueId: JAQK_VENUE_ID,
    venueName: 'Club JAQK',
    heartbeatAt: nowIso,
    lastDailyResetCtDate: finalResetCtDate,
    resetEpoch: finalResetEpoch,
    resetEpochToken: finalResetEpochToken,
    dailyFactoryResetPerformed,
    ...(factoryResetSummary ? { factoryResetSummary } : {}),
    ...(midDayTidy ? { midDayTidy } : {}),
    runningCashGamesCount: runningGames.length,
    seatedCashPlayersCount,
    runningTournamentsCount,
    seatedTournamentPlayersCount,
    playersInRoomCount: seatedCashPlayersCount + seatedTournamentPlayersCount,
    activeWaitlistCount: activeWaitlist.length,
    liveTournament: activeRunning
      ? {
          id: activeRunning.id,
          name: activeRunning.name,
          currentLevel: Number(activeRunning.current_level) || 3,
          levelTimeRemaining: Number(activeRunning.level_time_remaining) || 540,
          entries: Number(activeRunning.current_entries) || 36,
          playersRemaining: primarySeatedCount || Number(activeRunning.players_remaining) || 24,
          prizePool: Number(activeRunning.actual_prizepool || activeRunning.guaranteed_pool) || 10000,
        }
      : null,
    secondaryLiveTournament: secondaryRunning
      ? {
          id: secondaryRunning.id,
          name: secondaryRunning.name,
          currentLevel: Number(secondaryRunning.current_level) || 5,
          levelTimeRemaining: Number(secondaryRunning.level_time_remaining) || 420,
          entries: Number(secondaryRunning.current_entries) || 24,
          playersRemaining: secondarySeatedCount || Number(secondaryRunning.players_remaining) || 14,
          prizePool: Number(secondaryRunning.actual_prizepool || secondaryRunning.guaranteed_pool) || 4000,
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

export const ensureClubJaqk24x7Floor = runClubJaqk24x7FloorHeartbeat;

/**
 * Atomic, idempotent Full Factory-Default Reset for Club JAQK (`venue_id = 1996`).
 * Hard-asserts `Number(venueId) === 1996` before every delete/reset query, wipes all
 * visitor-created extra rows across all Club Commander modules, resets all 96 canonical
 * members (`JAQK-00001..00096`) to fresh Day-Start defaults, increments `jaqk_reset_epoch`,
 * writes `last_daily_factory_reset_ct_date = todayCt`, and re-hydrates the full 24/7 floor.
 */
export async function resetClubJaqkToFactoryDefault(
  supabaseAdmin,
  { venueId = JAQK_VENUE_ID, now = new Date(), reason = 'explicit_factory_reset' } = {},
) {
  const targetVenueId = assertClubJaqkVenueOnly(venueId);
  const nowDate = now instanceof Date ? now : new Date(now);
  const wipeSummary = await runClubJaqkFactoryWipeAndMemberReset(supabaseAdmin, {
    venueId: targetVenueId,
    now: nowDate,
    seedMembers: JAQK_SEED_MEMBERS,
    canonicalWaitlistSeeds: WAITLIST_SEED_PLAYERS,
    reason,
  });
  const floor = await runClubJaqk24x7FloorHeartbeat(supabaseAdmin, {
    forceReset: true,
    fullFactoryReset: true,
    _skipFactoryResetCheck: true,
    _factoryResetSummary: wipeSummary,
    now: nowDate,
  });
  return {
    ...floor,
    factoryResetSummary: wipeSummary,
  };
}
