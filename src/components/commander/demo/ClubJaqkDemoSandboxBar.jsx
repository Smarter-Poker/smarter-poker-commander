/**
 * ClubJaqkDemoSandboxBar - Sleek Single-Row Collapsible 8-Surface Sample Switcher Dock
 *
 * Renders ONLY post-mount on `/commander/*` surfaces (excluding `/commander/login`
 * and `/commander/demo`) when the active signed staff session is on Club JAQK
 * (`venue_id === 1996`), is NOT the real venue owner (`daniel@bekavactrading.com`),
 * and either `commander_demo_mode === 'jaqk'` or `staff.email === 'demo@clubjaqk.com'`.
 *
 * Single-row horizontal layout (`overflow-x-auto` surface pills so it never wraps
 * into multiple tall stacked rows) with a clearly labeled `Hide` collapse toggle
 * (`Escape` shortcut + persisted in `localStorage` and `sessionStorage`), collapsing
 * cleanly to a compact bottom-right floating pill. Zero emojis (Lucide icons only,
 * #SMARTERDESIGN Cobalt palette).
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import Link from 'next/link';
import ClubJaqkShiftTryoutDrawer from './ClubJaqkShiftTryoutDrawer';

const ClubJaqkLiveTvSplitDrawer = dynamic(
  () => import('./ClubJaqkLiveTvSplitDrawer'),
  { ssr: false },
);
import {
  LayoutDashboard,
  Users,
  Activity,
  Trophy,
  Tv,
  Tablet,
  DollarSign,
  Monitor,
  RotateCcw,
  ExternalLink,
  ChevronDown,
  ChevronUp,
  Sparkles,
  CheckCircle2,
  Copy,
  Send,
  X,
  Clock,
  Sliders,
  Printer,
  Play,
  Building2,
} from 'lucide-react';
import { readStaffSession, currentAccessToken } from '../../../lib/commander/staffSession';
import {
  JAQK_VIRTUAL_PRINT_EVENT,
  JAQK_SAMPLE_PLAYER_CARDS,
  JAQK_RESET_EPOCH_STORAGE_KEY,
  dispatchJaqkVirtualPrintPreview,
  syncClubJaqkBrowserResetEpoch,
} from '../../../lib/commander/clubJaqkDemoSession';
import {
  JAQK_DEMO_ROLE_SESSION_KEY,
  JAQK_ROLE_PERSONAS,
  getJaqkRolePersonaConfig,
  hasExplicitJaqkDemoParam,
  isJaqkDeepLinkInFlight,
  normalizeJaqkRolePersona,
  peekPendingJaqkDeepLink,
  readTabJaqkDemoRole,
  resolveDemoSurfaceTarget,
  runJaqkDeepLinkAutoSignIn,
  sanitizeJaqkNextPath,
  saveTabJaqkDemoRole,
} from '../../../lib/commander/clubJaqkDeepLinkAuth';
import {
  PROSPECT_CONTEXT_SESSION_KEY,
  GM_TOUR_SESSION_KEY,
  TESTED_SETUP_HANDOFF_SESSION_KEY,
  DEFAULT_JAQK_TESTED_STAKES_SUMMARY,
  JAQK_OUTREACH_COOKIE_NAME,
  JAQK_OUTREACH_TOKEN_RE,
  JAQK_GM_TOUR_STEPS,
  normalizeProspectContactEmail,
  normalizeProspectCallbackPhone,
  extractProspectContextFromQuery,
  resolveJaqkDemoSurfaceKey,
  mergeExploredDemoSurfaces,
  readOutreachCookieToken,
  sanitizeProspectContext,
  readTabProspectContext,
  saveTabProspectContext,
  readTabGmTourProgress,
  markTabGmTourStepVisited,
  readTabTestedSetupHandoff,
  saveTabTestedSetupHandoff,
  buildSelfServeTrialRegisterHref,
  releaseDemoKioskAndDeviceLocks,
} from '../../../lib/commander/clubJaqkDemoProspect';

export {
  PROSPECT_CONTEXT_SESSION_KEY,
  GM_TOUR_SESSION_KEY,
  TESTED_SETUP_HANDOFF_SESSION_KEY,
  DEFAULT_JAQK_TESTED_STAKES_SUMMARY,
  JAQK_RESET_EPOCH_STORAGE_KEY,
  JAQK_OUTREACH_COOKIE_NAME,
  JAQK_OUTREACH_TOKEN_RE,
  JAQK_GM_TOUR_STEPS,
  JAQK_DEMO_ROLE_SESSION_KEY,
  JAQK_ROLE_PERSONAS,
  extractProspectContextFromQuery,
  readOutreachCookieToken,
  sanitizeProspectContext,
  readTabProspectContext,
  saveTabProspectContext,
  readTabGmTourProgress,
  markTabGmTourStepVisited,
  readTabTestedSetupHandoff,
  saveTabTestedSetupHandoff,
  buildSelfServeTrialRegisterHref,
  normalizeProspectCallbackPhone,
  isJaqkDeepLinkInFlight,
  normalizeJaqkRolePersona,
  readTabJaqkDemoRole,
  resolveDemoSurfaceTarget,
  runJaqkDeepLinkAutoSignIn,
  saveTabJaqkDemoRole,
  sanitizeJaqkNextPath,
  syncClubJaqkBrowserResetEpoch,
};

export const JAQK_VENUE_ID = 1996;
export const JAQK_DEMO_EMAIL = 'demo@clubjaqk.com';
export const JAQK_OWNER_EMAIL = 'daniel@bekavactrading.com';
export const COLLAPSED_STORAGE_KEY = 'jaqk_demo_bar_collapsed';
export const OWNER_PROPOSAL_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
export const OWNER_PROPOSAL_TOKEN_RE = /^ao_[0-9a-f]{16,64}$/i;
export const DEFAULT_WORLD_HUB_ORIGIN = 'https://smarter.poker';

export const SETUP_CALL_SLOTS = Object.freeze([
  { key: 'today_afternoon', label: 'Today Afternoon (2:00 PM - 5:00 PM)' },
  { key: 'tomorrow_morning', label: 'Tomorrow Morning (10:00 AM - 12:00 PM)' },
  { key: 'tomorrow_afternoon', label: 'Tomorrow Afternoon (2:00 PM - 5:00 PM)' },
  { key: 'this_week_evening', label: 'This Week Pre-Shift (5:00 PM - 7:00 PM)' },
]);

export function normalizeOwnerProposalEmail(rawEmail) {
  if (typeof rawEmail !== 'string') return null;
  const trimmed = rawEmail.trim().toLowerCase();
  if (!trimmed || trimmed.length > 254) return null;
  if (/[<>\u0000-\u001F\u007F]/.test(trimmed)) return null;
  if (trimmed === JAQK_DEMO_EMAIL || trimmed === JAQK_OWNER_EMAIL) return null;
  if (!OWNER_PROPOSAL_EMAIL_RE.test(trimmed)) return null;
  return trimmed;
}

export function resolveOwnerProposalPrefill(prospectCtx = null) {
  const active = sanitizeProspectContext(prospectCtx) || readTabProspectContext();
  const org =
    typeof active?.organizationName === 'string' && active.organizationName.trim()
      ? active.organizationName.trim().slice(0, 120)
      : '';
  const rawTables = Number(active?.pokerTables);
  const pokerTables =
    Number.isFinite(rawTables) && rawTables >= 1
      ? String(Math.min(200, Math.max(1, Math.round(rawTables))))
      : '';
  const ctxToken =
    typeof active?.outreachToken === 'string' && OWNER_PROPOSAL_TOKEN_RE.test(active.outreachToken.trim())
      ? active.outreachToken.trim()
      : null;
  const cookieToken = readOutreachCookieToken();
  const fallbackToken =
    cookieToken && OWNER_PROPOSAL_TOKEN_RE.test(cookieToken) ? cookieToken : null;

  return {
    organizationName: org,
    pokerTables,
    city: active?.city || null,
    state: active?.state || null,
    outreachToken: ctxToken || fallbackToken,
  };
}

export function buildOwnerProposalRequestPayload({
  ownerEmail,
  organizationName = '',
  pokerTables = '',
  prospectCtx = null,
} = {}) {
  const cleanEmail = normalizeOwnerProposalEmail(ownerEmail);
  if (!cleanEmail) {
    return {
      ok: false,
      error: 'Valid Owner Email Required',
    };
  }

  const prefill = resolveOwnerProposalPrefill(prospectCtx);
  const rawOrg = typeof organizationName === 'string' ? organizationName.trim() : '';
  const cleanOrg = (rawOrg || prefill.organizationName || '').slice(0, 120) || null;

  const rawTablesStr =
    pokerTables !== null && pokerTables !== undefined ? String(pokerTables).trim() : '';
  const parsedInputTables = rawTablesStr !== '' ? Number(rawTablesStr) : NaN;
  const parsedFallbackTables = prefill.pokerTables !== '' ? Number(prefill.pokerTables) : NaN;
  const resolvedTables =
    Number.isFinite(parsedInputTables) && parsedInputTables >= 1
      ? Math.min(200, Math.max(1, Math.round(parsedInputTables)))
      : Number.isFinite(parsedFallbackTables) && parsedFallbackTables >= 1
        ? Math.min(200, Math.max(1, Math.round(parsedFallbackTables)))
        : null;

  return {
    ok: true,
    payload: {
      sendOwnerProposal: true,
      ownerEmail: cleanEmail,
      organizationName: cleanOrg,
      city: prefill.city,
      state: prefill.state,
      pokerTables: resolvedTables,
      outreachToken: prefill.outreachToken,
    },
  };
}

export function buildSetupCallRequestPayload({
  mode = 'callback',
  phone = '',
  preferredSlot = 'today_afternoon',
  organizationName = '',
  pokerTables = '',
  prospectCtx = null,
} = {}) {
  const cleanPhone = normalizeProspectCallbackPhone(phone);
  if (!cleanPhone) {
    return {
      ok: false,
      error: 'Valid Callback Phone Required',
    };
  }

  const prefill = resolveOwnerProposalPrefill(prospectCtx);
  const rawOrg = typeof organizationName === 'string' ? organizationName.trim() : '';
  const cleanOrg = (rawOrg || prefill.organizationName || '').slice(0, 120) || null;

  const rawTablesStr =
    pokerTables !== null && pokerTables !== undefined ? String(pokerTables).trim() : '';
  const parsedInputTables = rawTablesStr !== '' ? Number(rawTablesStr) : NaN;
  const parsedFallbackTables = prefill.pokerTables !== '' ? Number(prefill.pokerTables) : NaN;
  const resolvedTables =
    Number.isFinite(parsedInputTables) && parsedInputTables >= 1
      ? Math.min(200, Math.max(1, Math.round(parsedInputTables)))
      : Number.isFinite(parsedFallbackTables) && parsedFallbackTables >= 1
        ? Math.min(200, Math.max(1, Math.round(parsedFallbackTables)))
        : null;

  const isBooking = mode === 'book';
  const matchedSlot =
    SETUP_CALL_SLOTS.find((s) => s.key === preferredSlot) || SETUP_CALL_SLOTS[0];

  return {
    ok: true,
    payload: {
      action: isBooking ? 'book_setup_call' : 'request_whisper_callback',
      phone: cleanPhone,
      organizationName: cleanOrg,
      city: prefill.city,
      state: prefill.state,
      pokerTables: resolvedTables,
      outreachToken: prefill.outreachToken,
      source: 'club_jaqk_sandbox_bar',
      ...(isBooking
        ? {
            preferredSlot: matchedSlot.key,
            preferredWindow: matchedSlot.label,
          }
        : {}),
    },
  };
}

/**
 * Builds the 1-click pre-filled World Hub onboarding URL for `"Use In My Room"`.
 */
export function buildUseInMyRoomHref(prospectCtx) {
  const baseUrl = 'https://smarter.poker/start/poker-club';
  const clean = sanitizeProspectContext(prospectCtx);
  if (!clean) {
    return `${baseUrl}?demo=jaqk`;
  }
  const params = new URLSearchParams();
  params.set('demo', 'jaqk');
  if (clean.outreachToken) params.set('outreach', clean.outreachToken);
  if (clean.organizationName) params.set('org', clean.organizationName);
  if (clean.city) params.set('city', clean.city);
  if (clean.state) params.set('state', clean.state);
  if (clean.venueSlug) params.set('venue', clean.venueSlug);
  if (clean.venueId) params.set('venueId', String(clean.venueId));
  if (clean.pokerTables) params.set('tables', String(clean.pokerTables));
  return `${baseUrl}?${params.toString()}`;
}

export function buildAbsoluteSelfServeTrialUrl(prospectCtx) {
  const selfServeTrialHref = buildSelfServeTrialRegisterHref(prospectCtx);
  const carrySetupTrialHref = buildSelfServeTrialRegisterHref({
    ...(prospectCtx || {}),
    carrySetup: true,
  });
  return `https://smarter.poker${selfServeTrialHref}`;
}

export async function copySelfServeTrialLinkToClipboard(prospectCtx = null, clipboardImpl = null) {
  const activeCtx = prospectCtx || readTabProspectContext();
  const fullTrialUrl = buildAbsoluteSelfServeTrialUrl(activeCtx);
  const targetClipboard =
    clipboardImpl || (typeof navigator !== 'undefined' ? navigator.clipboard : null);
  if (!targetClipboard || typeof targetClipboard.writeText !== 'function') {
    throw new Error('Clipboard API Unavailable');
  }
  await targetClipboard.writeText(fullTrialUrl);
  return fullTrialUrl;
}

export function formatShortMirrorOrgLabel(organizationName, maxChars = 22) {
  if (typeof organizationName !== 'string') return '';
  const trimmed = organizationName.trim();
  if (!trimmed) return '';
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, Math.max(8, maxChars - 3)).trimEnd()}...`;
}

export function parseCloneRoomContact(rawContact) {
  if (typeof rawContact !== 'string') {
    return { ok: false, error: 'Enter A Valid Work Email Or Mobile Phone' };
  }
  const trimmed = rawContact.trim();
  if (!trimmed) {
    return { ok: false, error: 'Enter A Valid Work Email Or Mobile Phone' };
  }
  if (trimmed.includes('@')) {
    const cleanEmail = normalizeOwnerProposalEmail(trimmed);
    if (!cleanEmail) {
      return { ok: false, error: 'Enter A Valid Work Email Address' };
    }
    return { ok: true, email: cleanEmail, phone: null };
  }
  const cleanPhone = normalizeProspectCallbackPhone(trimmed);
  if (!cleanPhone) {
    return { ok: false, error: 'Enter A Valid 10-Digit Mobile Or Work Email' };
  }
  return { ok: true, email: null, phone: cleanPhone };
}

export function buildCloneRoomLeadPayload({
  venueName = '',
  contact = '',
  rolePersona = 'owner',
  prospectCtx = null,
  exploredSurfaces = null,
  carrySetup = undefined,
  stakes = '',
} = {}) {
  const prefill = resolveOwnerProposalPrefill(prospectCtx);
  const rawVenue = typeof venueName === 'string' ? venueName.trim() : '';
  const cleanVenue = (rawVenue || prefill.organizationName || '')
    .replace(/[\u0000-\u001F\u007F<>]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);

  if (cleanVenue.length < 2) {
    return { ok: false, error: 'Enter Your Poker Room Or Club Name' };
  }

  const parsedContact = parseCloneRoomContact(contact);
  if (!parsedContact.ok) {
    return { ok: false, error: parsedContact.error };
  }

  const activeCtx = sanitizeProspectContext(prospectCtx) || readTabProspectContext();
  const rawSurfaces = Array.isArray(exploredSurfaces)
    ? exploredSurfaces
    : Array.isArray(activeCtx?.exploredSurfaces)
      ? activeCtx.exploredSurfaces
      : [];
  const cleanSurfaces = mergeExploredDemoSurfaces(rawSurfaces, null, 12);

  const resolvedCity = prefill.city || activeCtx?.city || null;
  const resolvedState = prefill.state || activeCtx?.state || null;
  const resolvedTables = prefill.pokerTables || (activeCtx?.pokerTables ? String(activeCtx.pokerTables) : '');
  const parsedVenueId = Number(activeCtx?.venueId);
  const resolvedVenueId =
    Number.isInteger(parsedVenueId) && parsedVenueId > 0 && parsedVenueId !== JAQK_VENUE_ID
      ? parsedVenueId
      : null;
  const explicitRawVert =
    typeof prospectCtx?.vertical === 'string' && prospectCtx.vertical.trim()
      ? prospectCtx.vertical.trim()
      : '';
  const resolvedVertical =
    explicitRawVert
    || (activeCtx?.vertical && activeCtx.vertical !== 'poker_clubs' ? activeCtx.vertical : '');

  const storedTestedHandoff = readTabTestedSetupHandoff();
  const explicitStakes =
    typeof stakes === 'string' && stakes.trim()
      ? stakes.trim().slice(0, 180)
      : typeof prospectCtx?.stakes === 'string' && prospectCtx.stakes.trim()
        ? prospectCtx.stakes.trim().slice(0, 180)
        : '';
  const shouldCarrySetup =
    carrySetup === true
    || prospectCtx?.carrySetup === true
    || Boolean(explicitStakes)
    || (carrySetup !== false && Boolean(storedTestedHandoff));
  const resolvedStakes = shouldCarrySetup
    ? (explicitStakes || storedTestedHandoff?.stakes || DEFAULT_JAQK_TESTED_STAKES_SUMMARY)
    : '';

  return {
    ok: true,
    payload: {
      venue_name: cleanVenue,
      email: parsedContact.email,
      phone: parsedContact.phone,
      role_persona: normalizeJaqkRolePersona(rolePersona, 'owner'),
      explored_surfaces: cleanSurfaces,
      outreach_token: prefill.outreachToken || null,
      ...(resolvedCity ? { city: resolvedCity } : {}),
      ...(resolvedState ? { state: resolvedState } : {}),
      ...(resolvedTables ? { table_count: resolvedTables } : {}),
      ...(resolvedVenueId ? { venue_id: resolvedVenueId } : {}),
      ...(resolvedVertical ? { vertical: resolvedVertical } : {}),
      ...(shouldCarrySetup ? { carry_setup: true, stakes: resolvedStakes } : {}),
    },
  };
}

export function sanitizeCloneRoomRegisterHref(rawHref, fallbackCtx = null) {
  const fallback = buildSelfServeTrialRegisterHref(fallbackCtx);
  if (typeof rawHref !== 'string') return fallback;
  const trimmed = rawHref.trim();
  if (!trimmed || /[\u0000-\u001F\u007F\\<>]/.test(trimmed) || trimmed.startsWith('//')) {
    return fallback;
  }
  if (
    trimmed.startsWith('/commander/register')
    || trimmed.startsWith('/commander/onboarding')
    || trimmed.startsWith('https://smarter.poker/commander/register')
    || trimmed.startsWith('https://smarter.poker/start/')
    || trimmed.startsWith('https://commander.smarter.poker/commander/register')
  ) {
    return trimmed;
  }
  return fallback;
}

export function orderDemoSurfacesForPersona(
  rolePersona = 'owner',
  { tdConsoleHref = '/commander/tournament-controls', clockTvHref = '/commander/displays' } = {},
) {
  const baseList = [
    ...DEMO_SURFACES.map((s) => ({ ...s, key: s.href, testId: null })),
    {
      key: '__td_console__',
      label: 'TD Console',
      href: tdConsoleHref,
      Icon: Sliders,
      testId: 'jaqk-demo-td-console-link',
      isTdConsole: true,
    },
    {
      key: '__clock_tv__',
      label: 'Clock TV',
      href: clockTvHref,
      Icon: Clock,
      testId: 'jaqk-demo-clock-tv-link',
      isClockTv: true,
    },
  ];

  const cfg = getJaqkRolePersonaConfig(rolePersona);
  const prioritySet = new Set(cfg.priorityHrefs);
  const priorityRank = new Map(cfg.priorityHrefs.map((k, idx) => [k, idx]));

  return [...baseList]
    .sort((a, b) => {
      const rankA = priorityRank.has(a.key) ? priorityRank.get(a.key) : 100;
      const rankB = priorityRank.has(b.key) ? priorityRank.get(b.key) : 100;
      if (rankA !== rankB) return rankA - rankB;
      return 0;
    })
    .map((item) => ({
      ...item,
      isRecommended: prioritySet.has(item.key),
    }));
}

export function buildSampleJaqkZTapeHtml() {
  return `<!DOCTYPE html><html><head><meta charset="utf-8" /><title>Club JAQK 80mm Shift Z-Tape</title>
<style>
  @page { margin: 0; size: 80mm auto; }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: 'Courier New', Courier, monospace; background: #fff; color: #000; padding: 5mm 4mm; font-size: 12px; }
  .slip { max-width: 72mm; margin: 0 auto; }
  .c { text-align: center; }
  .h1 { font-size: 18px; font-weight: 900; letter-spacing: 1px; }
  .sub { font-size: 11px; font-weight: 700; margin-top: 1mm; }
  .band { border-top: 2px solid #000; border-bottom: 2px solid #000; padding: 1.5mm 0; margin: 2.5mm 0; text-align: center; font-weight: 900; font-size: 13px; }
  .dash { border-top: 1px dashed #000; margin: 2mm 0; }
  .row { display: flex; justify-content: space-between; margin: 1mm 0; }
  .val { font-weight: 800; }
  .tot { display: flex; justify-content: space-between; font-size: 14px; font-weight: 900; border-top: 2px solid #000; border-bottom: 2px solid #000; padding: 1.5mm 0; margin: 2mm 0; }
</style></head><body>
  <div class="slip">
    <div class="c h1">CLUB JAQK</div>
    <div class="c sub">24/7 LIVE POKER ROOM - VENUE 1996</div>
    <div class="band">END-OF-SHIFT CAGE Z-TAPE</div>
    <div class="row"><span>Station:</span><span class="val">Main Cage #01</span></div>
    <div class="row"><span>Manager:</span><span class="val">Marcus Sterling</span></div>
    <div class="dash"></div>
    <div class="row"><span>Opening Cage Bank:</span><span class="val">$ 25,000.00</span></div>
    <div class="row"><span>Cash Game Buy-Ins:</span><span class="val">$ 42,850.00</span></div>
    <div class="row"><span>Time Seat Collections:</span><span class="val">$ 3,640.00</span></div>
    <div class="row"><span>Tournament Entries (54):</span><span class="val">$ 10,800.00</span></div>
    <div class="row"><span>Chip Cash-Outs Paid:</span><span class="val">- $ 31,400.00</span></div>
    <div class="tot"><span>EXPECTED DRAWER</span><span>$ 50,890.00</span></div>
    <div class="row"><span>Blind Physical Count:</span><span class="val">$ 50,890.00</span></div>
    <div class="row"><span>Shift Variance:</span><span class="val">$ 0.00 (EXACT)</span></div>
    <div class="dash"></div>
    <div class="c sub">STAR TSP100III 80MM VERIFIED Z-REPORT</div>
    <div class="c sub">SMARTER.POKER CLUB COMMANDER</div>
  </div>
</body></html>`;
}

export function buildSampleJaqkMemberCardHtml(card = JAQK_SAMPLE_PLAYER_CARDS[0]) {
  const safeName = String(card?.label || JAQK_SAMPLE_PLAYER_CARDS[0].label).replace(/[<>&"]/g, '');
  const safeTier = String(card?.tier || 'VIP').toUpperCase().replace(/[<>&"]/g, '');
  const safeNum = String(card?.cardNumber || 'JAQK-00001').replace(/[<>&"]/g, '');
  const safeCode = String(card?.code || 'CMD-1996-JAQK00001').replace(/[<>&"]/g, '');
  return `<!DOCTYPE html><html><head><meta charset="utf-8" /><title>CR80 PVC Member Card - ${safeName}</title>
<style>
  @page { margin: 0; size: 86mm 54mm; }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: Arial, Helvetica, sans-serif; background: #000; color: #fff; padding: 3.5mm 3mm; }
  .card { border: 2px solid #fff; border-radius: 3mm; padding: 3mm; display: flex; flex-direction: column; justify-content: space-between; min-height: 46mm; text-align: center; }
  .top { font-size: 16px; font-weight: 900; letter-spacing: 0.6px; text-transform: uppercase; border-bottom: 1.5px solid #fff; padding-bottom: 1.5mm; }
  .mid { display: flex; align-items: center; justify-content: space-between; gap: 3mm; padding: 2.5mm 0; }
  .club { font-size: 12px; font-weight: 900; line-height: 1.15; text-transform: uppercase; }
  .qr { background: #fff; color: #000; padding: 2mm; border-radius: 1.5mm; width: 22mm; height: 22mm; display: flex; align-items: center; justify-content: center; }
  .tier { border: 2px solid #fff; border-radius: 1.5mm; padding: 1.5mm 2.5mm; font-size: 11px; font-weight: 900; letter-spacing: 0.8px; }
  .bot { font-family: 'Courier New', Courier, monospace; font-size: 13px; font-weight: 900; border-top: 1.5px solid #fff; padding-top: 1.5mm; letter-spacing: 0.8px; }
</style></head><body>
  <div class="card">
    <div class="top">${safeName}</div>
    <div class="mid">
      <div class="club"><div>CLUB</div><div>JAQK</div></div>
      <div class="qr">
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 21 21" shape-rendering="crispEdges" role="img" aria-label="${safeCode}" style="width:100%;height:100%">
          <rect width="21" height="21" fill="#ffffff" />
          <path fill="#000000" d="M1 1h7v7H1zM2 2v5h5V2zM3 3h3v3H3zM13 1h7v7h-7zM14 2v5h5V2zM15 3h3v3h-3zM1 13h7v7H1zM2 14v5h5v-5zM3 15h3v3H3zM9 2h2v2H9zM10 5h2v3h-2zM9 9h3v3H9zM2 9h2v2H2zM5 10h3v2H5zM13 9h2v3h-2zM16 10h4v2h-4zM9 14h2v5H9zM12 13h3v2h-3zM16 14h3v3h-3zM13 17h3v3h-3zM18 18h2v2h-2z" />
        </svg>
      </div>
      <div class="tier">${safeTier}</div>
    </div>
    <div class="bot">${safeNum}</div>
  </div>
</body></html>`;
}

const DEMO_SURFACES = Object.freeze([
  { label: 'Main Menu', href: '/commander/dashboard', Icon: LayoutDashboard },
  { label: 'Waitlist Desk', href: '/commander/waitlist/desk', Icon: Users },
  { label: 'Cash Floor', href: '/commander/tables', Icon: Activity },
  { label: 'Tournaments', href: '/commander/tournaments', Icon: Trophy },
  { label: 'Lobby TV', href: '/commander/displays/waitlist', Icon: Tv },
  { label: 'Table iPad', href: '/commander/table-tablets', Icon: Tablet },
  { label: 'Cashier', href: '/commander/cashier', Icon: DollarSign },
  { label: 'Player Kiosk', href: '/commander/kiosk', Icon: Monitor },
]);

export function evaluateDemoBarVisibility(pathname) {
  if (typeof window === 'undefined') return false;
  try {
    if (window.self !== window.top) return false;
  } catch {
    return false;
  }
  try {
    if (new URLSearchParams(window.location.search || '').has('_split_preview')) {
      return false;
    }
  } catch {
    /* ignore malformed search */
  }
  if (!pathname || !pathname.startsWith('/commander')) return false;
  if (
    pathname === '/commander/login'
    || pathname === '/commander/demo'
    || pathname === '/commander/register'
    || pathname === '/commander/onboarding'
  ) {
    return false;
  }

  const staff = readStaffSession();
  if (!staff || Number(staff.venue_id) !== JAQK_VENUE_ID) return false;

  const staffEmail = String(staff.email || '').trim().toLowerCase();
  if (staffEmail === JAQK_OWNER_EMAIL) return false;
  if (String(staff.role || '').trim().toLowerCase() === 'owner' && staff.is_demo !== true) {
    return false;
  }

  let demoFlag = false;
  try {
    demoFlag = localStorage.getItem('commander_demo_mode') === 'jaqk';
  } catch {
    demoFlag = false;
  }

  return demoFlag || staffEmail === JAQK_DEMO_EMAIL || staff.is_demo === true;
}

export function readSavedCollapsedState(pathname) {
  if (typeof window !== 'undefined') {
    try {
      const localVal = window.localStorage?.getItem(COLLAPSED_STORAGE_KEY);
      if (localVal === '1') return true;
      if (localVal === '0') return false;
    } catch {
      /* ignore localStorage restriction */
    }
    try {
      const sessionVal = window.sessionStorage?.getItem(COLLAPSED_STORAGE_KEY);
      if (sessionVal === '1') return true;
      if (sessionVal === '0') return false;
    } catch {
      /* ignore sessionStorage restriction */
    }
  }
  return Boolean(
    pathname
    && (
      pathname.startsWith('/commander/displays/')
      || pathname === '/commander/tv'
      || pathname.startsWith('/commander/tv/')
      || pathname.startsWith('/commander/tablet/')
      || pathname.endsWith('/clock-display')
      || pathname.startsWith('/commander/td/')
    ),
  );
}

function persistCollapsedState(nextValue) {
  const serialized = nextValue ? '1' : '0';
  try {
    window.localStorage?.setItem(COLLAPSED_STORAGE_KEY, serialized);
  } catch {
    /* ignore */
  }
  try {
    window.sessionStorage?.setItem(COLLAPSED_STORAGE_KEY, serialized);
  } catch {
    /* ignore */
  }
}

export default function ClubJaqkDemoSandboxBar() {
  const router = useRouter();
  const [visible, setVisible] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [requestingMirror, setRequestingMirror] = useState(false);
  const [showInlineMirrorEmail, setShowInlineMirrorEmail] = useState(false);
  const [mirrorEmail, setMirrorEmail] = useState('');
  const [toastMsg, setToastMsg] = useState(null);
  const [prospectCtx, setProspectCtx] = useState(null);
  const [gmTourProgress, setGmTourProgress] = useState(() => ({
    visited: [],
    completedCount: 0,
    totalSteps: 3,
    allExplored: false,
  }));
  const [showGmTour, setShowGmTour] = useState(false);
  const [showShiftTryout, setShowShiftTryout] = useState(false);
  const [copiedTrialLink, setCopiedTrialLink] = useState(false);
  const [showOwnerProposal, setShowOwnerProposal] = useState(false);
  const [proposalMode, setProposalMode] = useState('proposal');
  const [proposalOrgName, setProposalOrgName] = useState('');
  const [proposalTables, setProposalTables] = useState('');
  const [proposalEmail, setProposalEmail] = useState('');
  const [callbackPhone, setCallbackPhone] = useState('');
  const [setupCallSlot, setSetupCallSlot] = useState(SETUP_CALL_SLOTS[0].key);
  const [sendingOwnerProposal, setSendingOwnerProposal] = useState(false);
  const [proposalError, setProposalError] = useState(null);
  const [proposalSent, setProposalSent] = useState(false);
  const [liveTournamentId, setLiveTournamentId] = useState('');
  const [overlayOpen, setOverlayOpen] = useState(false);
  const [menuOverlayOpen, setMenuOverlayOpen] = useState(false);
  const [virtualPreview, setVirtualPreview] = useState(null);
  const [rolePersona, setRolePersona] = useState('owner');
  const [showLiveTvSplit, setShowLiveTvSplit] = useState(false);
  const [showCloneRoom, setShowCloneRoom] = useState(false);
  const [cloneVenueName, setCloneVenueName] = useState('');
  const [cloneContact, setCloneContact] = useState('');
  const [cloneCarrySetup, setCloneCarrySetup] = useState(true);
  const [cloneSubmitting, setCloneSubmitting] = useState(false);
  const [cloneError, setCloneError] = useState(null);
  const [cloneSuccessHref, setCloneSuccessHref] = useState('');
  const trackedSurfacesRef = useRef(new Set());
  const mirrorEmailInputRef = useRef(null);
  const ownerProposalEmailInputRef = useRef(null);
  const callbackPhoneInputRef = useRef(null);
  const cloneVenueInputRef = useRef(null);
  const copyTrialTimerRef = useRef(null);

  useEffect(() => {
    return () => {
      if (copyTrialTimerRef.current) {
        clearTimeout(copyTrialTimerRef.current);
      }
    };
  }, []);

  const syncVisibility = useCallback(() => {
    const isDemoVisible = evaluateDemoBarVisibility(router.pathname);
    if (isDemoVisible && typeof window !== 'undefined') {
      releaseDemoKioskAndDeviceLocks(window.localStorage, window.sessionStorage);
    }
    setVisible(isDemoVisible);
    const activeCtx = readTabProspectContext();
    setProspectCtx(activeCtx);
    setRolePersona(readTabJaqkDemoRole());
    if (activeCtx?.organizationName) {
      setCloneVenueName((prev) => prev || activeCtx.organizationName);
    }
    setGmTourProgress(readTabGmTourProgress());
  }, [router.pathname]);

  // Universal `?demo=jaqk` auto-sign-in & context hydration on every `/commander/*` screen
  // (including device/tablet/TV/kiosk routes that do not redirect to `/commander/login`)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (
      router.pathname === '/commander/login'
      || router.pathname === '/commander/demo'
      || router.pathname === '/commander/register'
      || router.pathname === '/commander/onboarding'
    ) {
      return;
    }
    const hasQueryTrigger =
      hasExplicitJaqkDemoParam(window.location.search)
      || hasExplicitJaqkDemoParam(router.query)
      || Boolean(peekPendingJaqkDeepLink());
    if (!hasQueryTrigger) return;

    let cancelled = false;
    runJaqkDeepLinkAutoSignIn({
      routerQuery: router.query,
      onContextHydrated: ({ prospectCtx: nextCtx, rolePersona: nextRole, safeNext }) => {
        if (cancelled) return;
        if (nextCtx) {
          setProspectCtx(nextCtx);
          if (nextCtx.organizationName) {
            setCloneVenueName((prev) => prev || nextCtx.organizationName);
          }
        }
        if (nextRole) setRolePersona(nextRole);
        syncVisibility();
        if (safeNext && router.asPath !== safeNext) {
          router.replace(safeNext, undefined, { shallow: true }).catch(() => {});
        }
      },
    }).catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [router, router.pathname, router.asPath, router.query, syncVisibility]);

  // Listen globally for Virtual Star TSP100III 80mm Thermal & CR80 PVC Member Card previews
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onVirtualPrint = (ev) => {
      const detail = ev?.detail;
      if (!detail || !detail.html) return;
      setVirtualPreview({
        kind: detail.kind === 'member_card' ? 'member_card' : 'receipt',
        title: String(detail.title || '80mm Thermal Slip'),
        html: String(detail.html),
        format: String(detail.format || '80mm').toLowerCase() === 'cr80' ? 'cr80' : '80mm',
        createdAt: Number(detail.createdAt) || Date.now(),
      });
    };
    window.addEventListener(JAQK_VIRTUAL_PRINT_EVENT, onVirtualPrint);
    return () => window.removeEventListener(JAQK_VIRTUAL_PRINT_EVENT, onVirtualPrint);
  }, []);

  useEffect(() => {
    syncVisibility();
    setCollapsed(readSavedCollapsedState(router.pathname));

    const onRefresh = () => syncVisibility();
    window.addEventListener('storage', onRefresh);
    window.addEventListener('commander:staff-session-refreshed', onRefresh);
    return () => {
      window.removeEventListener('storage', onRefresh);
      window.removeEventListener('commander:staff-session-refreshed', onRefresh);
    };
  }, [router.pathname, router.asPath, syncVisibility]);

  // Automatically mark 60-Second GM Tour steps visited when hitting Waitlist Desk, Tournaments, or Displays/Lobby TV
  useEffect(() => {
    if (!visible) return;
    setGmTourProgress(markTabGmTourStepVisited(router.pathname));
  }, [visible, router.pathname, router.asPath]);

  // Hydrate live running tournament ID & sync overnight resetEpoch for 1-click Live TD Console & Wall Clock TV jumps
  useEffect(() => {
    if (!visible || typeof window === 'undefined') return undefined;
    let cancelled = false;
    try {
      const cachedId = window.sessionStorage?.getItem('jaqk_live_tournament_id') || '';
      if (cachedId) setLiveTournamentId(cachedId);
    } catch { /* ignore */ }
    fetch('/api/commander/demo/jaqk-status')
      .then((r) => (r.ok ? r.json().catch(() => null) : null))
      .then((payload) => {
        if (cancelled || !payload) return;
        const tid = String(payload?.floor?.liveTournament?.id || '').trim();
        syncClubJaqkBrowserResetEpoch({
          resetEpoch: payload?.resetEpoch ?? payload?.floor?.resetEpochToken ?? payload?.floor?.resetEpoch ?? null,
          lastDailyResetCtDate: payload?.lastDailyResetCtDate ?? payload?.floor?.lastDailyResetCtDate ?? null,
          liveTournamentId: tid,
        });
        if (tid) {
          setLiveTournamentId(tid);
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [visible]);

  // Auto-hide dock while Hamburger Drawer (.cmd-menu-overlay / .standalone-approved-menu-backdrop)
  // or any modal dialog ([aria-modal="true"]) is open so Sign Out & modal actions are 100% unobstructed,
  // auto-collapse on mobile input focus, and keep safe bottom viewport padding when expanded.
  useEffect(() => {
    if (!visible || typeof document === 'undefined') return undefined;
    const checkOverlays = () => {
      const hasMenu = Boolean(
        document.querySelector('.cmd-menu-overlay, .standalone-approved-menu-backdrop'),
      );
      const hasModal = Boolean(document.querySelector('[aria-modal="true"]'));
      setMenuOverlayOpen(hasMenu);
      setOverlayOpen(hasMenu || hasModal);
    };
    checkOverlays();
    const observer = typeof MutationObserver === 'function'
      ? new MutationObserver(checkOverlays)
      : null;
    if (observer && document.body) {
      observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-modal', 'class'] });
    }
    const onFocusIn = (ev) => {
      if (typeof window === 'undefined' || window.innerWidth >= 768) return;
      const el = ev?.target;
      const tag = String(el?.tagName || '').toUpperCase();
      if (
        (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT')
        && !el?.closest?.('[data-testid="jaqk-demo-sandbox-bar"], [data-testid="jaqk-clone-room-popover"], [data-testid="jaqk-virtual-print-drawer"]')
      ) {
        setCollapsed(true);
      }
    };
    const onHubAnchorCapture = (ev) => {
      const anchor = ev?.target?.closest?.('a[href^="https://smarter.poker/hub"]');
      if (anchor) {
        anchor.setAttribute('target', '_blank');
        anchor.setAttribute('rel', 'noopener noreferrer');
      }
    };
    window.addEventListener('focusin', onFocusIn);
    document.addEventListener('click', onHubAnchorCapture, true);
    return () => {
      if (observer) observer.disconnect();
      window.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('click', onHubAnchorCapture, true);
    };
  }, [visible]);

  useEffect(() => {
    if (typeof document === 'undefined' || !document.body) return undefined;
    const isFullWallScreen = Boolean(
      router.pathname?.startsWith('/commander/displays/')
      || router.pathname === '/commander/tv'
      || router.pathname?.startsWith('/commander/tv/')
      || router.pathname?.endsWith('/clock-display'),
    );
    if (visible && !collapsed && !overlayOpen && !isFullWallScreen) {
      document.body.style.paddingBottom = '76px';
    } else {
      document.body.style.paddingBottom = '';
    }
    return () => {
      if (document.body) document.body.style.paddingBottom = '';
    };
  }, [visible, collapsed, overlayOpen, router.pathname]);

  // Lightweight once-per-surface fire-and-forget surface exploration telemetry (#5b)
  useEffect(() => {
    if (!visible) return;
    const ctx = readTabProspectContext();
    if (!ctx?.outreachToken || !JAQK_OUTREACH_TOKEN_RE.test(ctx.outreachToken)) return;

    if (Array.isArray(ctx.exploredSurfaces)) {
      for (const s of ctx.exploredSurfaces) {
        trackedSurfacesRef.current.add(s);
      }
    }

    const surfaceKey = resolveJaqkDemoSurfaceKey(router.pathname, null);
    if (!surfaceKey || trackedSurfacesRef.current.has(surfaceKey)) return;

    trackedSurfacesRef.current.add(surfaceKey);
    const updatedCtx = saveTabProspectContext({
      ...ctx,
      exploredSurfaces: Array.from(trackedSurfacesRef.current).slice(0, 12),
    });
    if (updatedCtx) {
      setProspectCtx(updatedCtx);
    }

    (async () => {
      try {
        const token = await currentAccessToken();
        const staff = readStaffSession();
        const headers = { 'Content-Type': 'application/json' };
        if (token) headers.Authorization = `Bearer ${token}`;
        if (staff) headers['x-staff-session'] = JSON.stringify(staff);

        await fetch('/api/commander/demo/jaqk-heartbeat', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            trackSurface: surfaceKey,
            outreachToken: ctx.outreachToken,
          }),
        });
      } catch {
        /* never block demo navigation on telemetry */
      }
    })();
  }, [visible, router.pathname, router.asPath]);

  const toggleCollapsed = useCallback((nextValue) => {
    if (nextValue) {
      setShowShiftTryout(false);
      setShowGmTour(false);
      setShowOwnerProposal(false);
      setShowCloneRoom(false);
      setShowLiveTvSplit(false);
    }
    setCollapsed(nextValue);
    persistCollapsedState(nextValue);
  }, []);

  const handleShiftTryoutOpenChange = useCallback((nextOpen) => {
    setShowShiftTryout(nextOpen);
    if (nextOpen) {
      setShowGmTour(false);
      setShowOwnerProposal(false);
      setShowCloneRoom(false);
      setShowLiveTvSplit(false);
      setProposalError(null);
    }
  }, []);

  const toggleLiveTvSplitDrawer = useCallback(() => {
    setShowLiveTvSplit((prev) => {
      const next = !prev;
      if (next) {
        setShowShiftTryout(false);
        setShowGmTour(false);
        setShowOwnerProposal(false);
        setShowCloneRoom(false);
        setProposalError(null);
        setCloneError(null);
      }
      return next;
    });
  }, []);

  const openOwnerProposalPopover = useCallback((initialMode = 'proposal') => {
    const resolvedMode =
      initialMode === 'callback' || initialMode === 'book' ? initialMode : 'proposal';
    const prefill = resolveOwnerProposalPrefill(prospectCtx);
    setProposalMode(resolvedMode);
    setProposalOrgName((prev) => prev || prefill.organizationName);
    setProposalTables((prev) => prev || prefill.pokerTables);
    setProposalError(null);
    setShowShiftTryout(false);
    setShowGmTour(false);
    setShowCloneRoom(false);
    setShowLiveTvSplit(false);
    setShowOwnerProposal(true);
    setTimeout(() => {
      if (resolvedMode === 'proposal') {
        ownerProposalEmailInputRef.current?.focus?.();
      } else {
        callbackPhoneInputRef.current?.focus?.();
      }
    }, 30);
  }, [prospectCtx]);

  const toggleOwnerProposalPopover = useCallback(() => {
    if (showOwnerProposal) {
      setShowOwnerProposal(false);
      setProposalError(null);
      return;
    }
    openOwnerProposalPopover();
  }, [showOwnerProposal, openOwnerProposalPopover]);

  const toggleCloneRoomPopover = useCallback(() => {
    if (showCloneRoom) {
      setShowCloneRoom(false);
      setCloneError(null);
      return;
    }
    const prefill = resolveOwnerProposalPrefill(prospectCtx);
    setCloneVenueName((prev) => prev || prefill.organizationName);
    setCloneError(null);
    setCloneSuccessHref('');
    setShowShiftTryout(false);
    setShowGmTour(false);
    setShowOwnerProposal(false);
    setShowLiveTvSplit(false);
    setShowCloneRoom(true);
    setTimeout(() => {
      cloneVenueInputRef.current?.focus?.();
    }, 30);
  }, [showCloneRoom, prospectCtx]);

  const handleRolePersonaChange = useCallback((ev) => {
    const saved = saveTabJaqkDemoRole(ev.target.value);
    setRolePersona(saved);
  }, []);

  const resolveLiveTournamentId = useCallback(async () => {
    if (liveTournamentId) return liveTournamentId;
    if (typeof window !== 'undefined') {
      try {
        const cached = String(window.sessionStorage?.getItem('jaqk_live_tournament_id') || '').trim();
        if (cached) {
          setLiveTournamentId(cached);
          return cached;
        }
      } catch { /* ignore */ }
    }
    try {
      const r = await fetch('/api/commander/demo/jaqk-status');
      const payload = r.ok ? await r.json().catch(() => null) : null;
      const tid = String(payload?.floor?.liveTournament?.id || '').trim();
      if (tid) {
        setLiveTournamentId(tid);
        if (typeof window !== 'undefined') {
          try { window.sessionStorage?.setItem('jaqk_live_tournament_id', tid); } catch { /* ignore */ }
        }
        return tid;
      }
    } catch { /* ignore */ }
    return '';
  }, [liveTournamentId]);

  const handleTryLiveAction = useCallback(async () => {
    const cfg = getJaqkRolePersonaConfig(rolePersona);

    if (cfg.actionKind === 'preview_ztape') {
      dispatchJaqkVirtualPrintPreview({
        kind: 'receipt',
        title: 'Club JAQK 80mm Shift Z-Tape',
        html: buildSampleJaqkZTapeHtml(),
        format: '80mm',
      });
      return;
    }
    if (cfg.actionKind === 'preview_member_card') {
      const sampleCard = JAQK_SAMPLE_PLAYER_CARDS[0];
      dispatchJaqkVirtualPrintPreview({
        kind: 'member_card',
        title: `CR80 PVC Member Card - ${sampleCard.label}`,
        html: buildSampleJaqkMemberCardHtml(sampleCard),
        format: 'cr80',
      });
      return;
    }
    if (cfg.actionKind === 'clock_tv') {
      const resolvedTid = liveTournamentId || await resolveLiveTournamentId();
      const activeClockTvHref = resolvedTid
        ? `/commander/tournaments/${resolvedTid}/clock-display`
        : '/commander/displays';
      router.push(activeClockTvHref).catch(() => {});
      return;
    }
    if (cfg.actionHref) {
      router.push(cfg.actionHref).catch(() => {});
    }
  }, [rolePersona, liveTournamentId, resolveLiveTournamentId, router]);

  const handleVirtualBrowserPrint = useCallback(() => {
    if (!virtualPreview?.html || typeof document === 'undefined') return;
    try {
      const frame = document.createElement('iframe');
      frame.style.position = 'fixed';
      frame.style.width = '0';
      frame.style.height = '0';
      frame.style.border = '0';
      document.body.appendChild(frame);
      const doc = frame.contentWindow?.document;
      if (doc) {
        doc.open();
        doc.write(virtualPreview.html);
        doc.close();
        setTimeout(() => {
          try {
            frame.contentWindow?.focus();
            frame.contentWindow?.print();
          } finally {
            setTimeout(() => frame.remove(), 1200);
          }
        }, 250);
      } else {
        frame.remove();
      }
    } catch {
      /* ignore */
    }
  }, [virtualPreview]);

  const handleCloneRoomSubmit = useCallback(
    async (event) => {
      event.preventDefault();
      if (cloneSubmitting) return;

      const activeCtx = prospectCtx || readTabProspectContext();
      const currentSurface = resolveJaqkDemoSurfaceKey(router.pathname, null);
      const trackedSurfaces = mergeExploredDemoSurfaces(
        [
          ...(Array.isArray(activeCtx?.exploredSurfaces) ? activeCtx.exploredSurfaces : []),
          ...Array.from(trackedSurfacesRef.current),
        ],
        currentSurface,
        12,
      );

      const built = buildCloneRoomLeadPayload({
        venueName: cloneVenueName,
        contact: cloneContact,
        rolePersona,
        prospectCtx: activeCtx,
        exploredSurfaces: trackedSurfaces,
        carrySetup: cloneCarrySetup,
      });

      if (!built.ok) {
        setCloneError(built.error || 'Enter Your Room Name And Work Email Or Mobile');
        return;
      }

      setCloneSubmitting(true);
      setCloneError(null);

      const fallbackCtx = {
        ...(activeCtx || {}),
        organizationName: built.payload.venue_name,
        ...(built.payload.email ? { email: built.payload.email } : {}),
        ...(built.payload.phone ? { phone: built.payload.phone } : {}),
        ...(built.payload.outreach_token ? { outreachToken: built.payload.outreach_token } : {}),
        ...(built.payload.carry_setup ? { carrySetup: true, stakes: built.payload.stakes } : {}),
      };

      try {
        const token = await currentAccessToken();
        const staff = readStaffSession();
        const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
        if (token) headers.Authorization = `Bearer ${token}`;
        if (staff) headers['x-staff-session'] = JSON.stringify(staff);

        const res = await fetch('/api/commander/demo/jaqk-onboarding-lead', {
          method: 'POST',
          headers,
          body: JSON.stringify(built.payload),
        });
        const data = await res.json().catch(() => ({}));

        if (!res.ok || data?.ok === false) {
          setCloneError(
            data?.error || 'Could Not Save Room Setup Prefill. Please Try Again.',
          );
          return;
        }

        const updatedCtx = saveTabProspectContext({
          ...(activeCtx || {}),
          organizationName: built.payload.venue_name,
          exploredSurfaces: trackedSurfaces,
        });
        if (updatedCtx) setProspectCtx(updatedCtx);

        const rawReturnedHref =
          data?.register_href || data?.data?.register_href || data?.registerHref || '';
        const safeHref = sanitizeCloneRoomRegisterHref(rawReturnedHref, fallbackCtx);
        setCloneSuccessHref(safeHref);
      } catch {
        setCloneError('Network Error Starting Custom Room. Please Try Again.');
      } finally {
        setCloneSubmitting(false);
      }
    },
    [cloneSubmitting, prospectCtx, router.pathname, cloneVenueName, cloneContact, rolePersona, cloneCarrySetup],
  );

  // Allow pressing Escape to close virtual print preview, Live TV Split, popovers, inline email prompt, or collapse the dock
  useEffect(() => {
    if (!visible) return undefined;
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return;
      if (virtualPreview) {
        setVirtualPreview(null);
        return;
      }
      if (showLiveTvSplit) {
        setShowLiveTvSplit(false);
        return;
      }
      if (collapsed) return;
      if (typeof document !== 'undefined' && document.querySelector('[aria-modal="true"]')) {
        return;
      }
      if (showCloneRoom) {
        setShowCloneRoom(false);
        setCloneError(null);
        return;
      }
      if (showOwnerProposal) {
        setShowOwnerProposal(false);
        setProposalError(null);
        return;
      }
      if (showGmTour) {
        setShowGmTour(false);
        return;
      }
      if (showShiftTryout) {
        setShowShiftTryout(false);
        return;
      }
      if (showInlineMirrorEmail) {
        setShowInlineMirrorEmail(false);
        return;
      }
      toggleCollapsed(true);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [visible, collapsed, virtualPreview, showLiveTvSplit, showCloneRoom, showOwnerProposal, showGmTour, showShiftTryout, showInlineMirrorEmail, toggleCollapsed]);

  const submitCustomMirrorRequest = useCallback(
    async (explicitEmail = null) => {
      if (requestingMirror) return;
      const activeCtx = prospectCtx || readTabProspectContext();
      const validOutreachToken =
        activeCtx?.outreachToken && JAQK_OUTREACH_TOKEN_RE.test(activeCtx.outreachToken)
          ? activeCtx.outreachToken
          : null;
      const cleanEmail = explicitEmail ? normalizeProspectContactEmail(explicitEmail) : null;

      if (!validOutreachToken && !cleanEmail) {
        setToastMsg('Enter A Valid Work Email Address To Request Your Custom Room Mirror.');
        return;
      }

      setRequestingMirror(true);
      setToastMsg(null);

      try {
        const token = await currentAccessToken();
        const staff = readStaffSession();
        const headers = { 'Content-Type': 'application/json' };
        if (token) headers.Authorization = `Bearer ${token}`;
        if (staff) headers['x-staff-session'] = JSON.stringify(staff);

        const res = await fetch('/api/commander/demo/jaqk-heartbeat', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            requestCustomMirror: true,
            outreachToken: validOutreachToken,
            organizationName: activeCtx?.organizationName || null,
            city: activeCtx?.city || null,
            state: activeCtx?.state || null,
            venueId: activeCtx?.venueId || null,
            venueSlug: activeCtx?.venueSlug || null,
            pokerTables: activeCtx?.pokerTables || null,
            ...(cleanEmail ? { contactEmail: cleanEmail } : {}),
          }),
        });
        const data = await res.json().catch(() => ({}));

        if (!res.ok || !data?.ok || !data?.mirrorRequested) {
          setToastMsg(data?.error || 'Could Not Request Custom Room Mirror. Please Try Again.');
          setRequestingMirror(false);
          return;
        }

        const updated = saveTabProspectContext({
          ...(activeCtx || {}),
          organizationName: data.organizationName || activeCtx?.organizationName || null,
          mirrorRequested: true,
        });
        setProspectCtx(updated || { ...(activeCtx || {}), mirrorRequested: true });
        setShowInlineMirrorEmail(false);
        setMirrorEmail('');
        setToastMsg(
          data.organizationName
            ? `Custom Room Mirror Requested For ${data.organizationName}`
            : 'Custom Room Mirror Requested. Check Your Inbox Shortly.',
        );
      } catch {
        setToastMsg('Network Error Requesting Custom Room Mirror.');
      } finally {
        setRequestingMirror(false);
      }
    },
    [prospectCtx, requestingMirror],
  );

  const handleMirrorButtonClick = useCallback(() => {
    const activeCtx = prospectCtx || readTabProspectContext();
    if (activeCtx?.outreachToken && JAQK_OUTREACH_TOKEN_RE.test(activeCtx.outreachToken)) {
      submitCustomMirrorRequest(null);
      return;
    }
    setShowInlineMirrorEmail(true);
    setToastMsg(null);
    setTimeout(() => {
      mirrorEmailInputRef.current?.focus?.();
    }, 30);
  }, [prospectCtx, submitCustomMirrorRequest]);

  const handleInlineMirrorEmailSubmit = useCallback(
    (event) => {
      event.preventDefault();
      submitCustomMirrorRequest(mirrorEmail);
    },
    [mirrorEmail, submitCustomMirrorRequest],
  );

  const handleCopyTrialLink = useCallback(async () => {
    try {
      await copySelfServeTrialLinkToClipboard(prospectCtx);
      setCopiedTrialLink(true);
      if (copyTrialTimerRef.current) {
        clearTimeout(copyTrialTimerRef.current);
      }
      copyTrialTimerRef.current = setTimeout(() => {
        setCopiedTrialLink(false);
        copyTrialTimerRef.current = null;
      }, 2500);
    } catch {
      setToastMsg('Could Not Copy Trial Link. Please Copy From Your Browser Address Bar.');
    }
  }, [prospectCtx]);

  const handleOwnerProposalSubmit = useCallback(
    async (event) => {
      event.preventDefault();
      if (sendingOwnerProposal) return;

      const activeCtx = prospectCtx || readTabProspectContext();

      if (proposalMode === 'callback' || proposalMode === 'book') {
        const builtCall = buildSetupCallRequestPayload({
          mode: proposalMode,
          phone: callbackPhone,
          preferredSlot: setupCallSlot,
          organizationName: proposalOrgName,
          pokerTables: proposalTables,
          prospectCtx: activeCtx,
        });
        if (!builtCall.ok) {
          setProposalError(builtCall.error || 'Valid Callback Phone Required');
          return;
        }

        setSendingOwnerProposal(true);
        setProposalError(null);
        setToastMsg(null);

        const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
        const timer = ctrl ? setTimeout(() => ctrl.abort(), 4500) : null;
        try {
          const token = await currentAccessToken();
          const staff = readStaffSession();
          const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
          if (token) headers.Authorization = `Bearer ${token}`;
          if (staff) headers['x-staff-session'] = JSON.stringify(staff);

          const res = await fetch('/api/commander/demo/jaqk-heartbeat', {
            method: 'POST',
            headers,
            body: JSON.stringify(builtCall.payload),
            ...(ctrl ? { signal: ctrl.signal } : {}),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok || data?.ok === false) {
            setProposalError(
              data?.error || 'Could Not Submit Callback Request. Please Try Again.',
            );
            return;
          }

          if (builtCall.payload.organizationName || builtCall.payload.pokerTables || activeCtx) {
            const updated = saveTabProspectContext({
              ...(activeCtx || {}),
              ...(builtCall.payload.organizationName
                ? { organizationName: builtCall.payload.organizationName }
                : {}),
              ...(builtCall.payload.pokerTables
                ? { pokerTables: builtCall.payload.pokerTables }
                : {}),
            });
            if (updated) setProspectCtx(updated);
          }

          setCallbackPhone('');
          setShowOwnerProposal(false);
          setToastMsg(
            proposalMode === 'book'
              ? '10-Minute Setup Call Booked. Confirmation Queued For Your Phone.'
              : '60-Second Setup Callback Requested. Stand By On Your Phone.',
          );
        } catch {
          setProposalError('Network Error Requesting Setup Call. Please Try Again.');
        } finally {
          if (timer) clearTimeout(timer);
          setSendingOwnerProposal(false);
        }
        return;
      }

      const built = buildOwnerProposalRequestPayload({
        ownerEmail: proposalEmail,
        organizationName: proposalOrgName,
        pokerTables: proposalTables,
        prospectCtx: activeCtx,
      });

      if (!built.ok) {
        setProposalError(built.error || 'Valid Owner Email Required');
        return;
      }

      setSendingOwnerProposal(true);
      setProposalError(null);
      setToastMsg(null);

      try {
        const token = await currentAccessToken();
        const staff = readStaffSession();
        const headers = { 'Content-Type': 'application/json' };
        if (token) headers.Authorization = `Bearer ${token}`;
        if (staff) headers['x-staff-session'] = JSON.stringify(staff);

        const res = await fetch('/api/commander/demo/jaqk-heartbeat', {
          method: 'POST',
          headers,
          body: JSON.stringify(built.payload),
        });
        const data = await res.json().catch(() => ({}));

        if (!res.ok || !data?.ok || !data?.proposalSent) {
          setProposalError(
            data?.error || 'Could Not Send Owner Proposal. Please Try Again.',
          );
          setSendingOwnerProposal(false);
          return;
        }

        if (built.payload.organizationName || built.payload.pokerTables || activeCtx) {
          const updated = saveTabProspectContext({
            ...(activeCtx || {}),
            ...(built.payload.organizationName
              ? { organizationName: built.payload.organizationName }
              : {}),
            ...(built.payload.pokerTables
              ? { pokerTables: built.payload.pokerTables }
              : {}),
          });
          if (updated) {
            setProspectCtx(updated);
          }
        }

        setProposalSent(true);
        setProposalEmail('');
        setShowOwnerProposal(false);
        const modeledSavings = Number(data.modeledAnnualSavingsDollars);
        setToastMsg(
          Number.isFinite(modeledSavings) && modeledSavings > 0
            ? `Owner Proposal Sent With $${Math.round(modeledSavings).toLocaleString()} Modeled Annual Savings`
            : 'Owner Proposal Sent. Check Inbox For Pre-Filled Trial & ROI Breakdown.',
        );
      } catch {
        setProposalError('Network Error Sending Owner Proposal. Please Try Again.');
      } finally {
        setSendingOwnerProposal(false);
      }
    },
    [
      sendingOwnerProposal,
      prospectCtx,
      proposalMode,
      proposalEmail,
      callbackPhone,
      setupCallSlot,
      proposalOrgName,
      proposalTables,
    ],
  );

  const handleResetFloor = useCallback(async () => {
    if (resetting) return;
    setResetting(true);
    setToastMsg(null);

    try {
      const token = await currentAccessToken();
      const staff = readStaffSession();
      const headers = { 'Content-Type': 'application/json' };
      if (token) headers.Authorization = `Bearer ${token}`;
      if (staff) headers['x-staff-session'] = JSON.stringify(staff);

      const res = await fetch('/api/commander/demo/jaqk-heartbeat', {
        method: 'POST',
        headers,
        body: JSON.stringify({ forceReset: true, resetFloor: true }),
      });
      const data = await res.json().catch(() => ({}));

      if (!res.ok || !data?.ok) {
        setToastMsg(data?.error || 'Could Not Reset Sample Floor. Try Again Shortly.');
        setResetting(false);
        return;
      }

      const resetTid = String(data?.floor?.liveTournament?.id || data?.liveTournament?.id || '').trim();
      syncClubJaqkBrowserResetEpoch({
        resetEpoch: data?.resetEpoch ?? data?.floor?.resetEpochToken ?? data?.floor?.resetEpoch ?? null,
        lastDailyResetCtDate: data?.lastDailyResetCtDate ?? data?.floor?.lastDailyResetCtDate ?? null,
        liveTournamentId: resetTid,
      });
      if (resetTid) {
        setLiveTournamentId(resetTid);
      }

      setToastMsg('Sample Floor Reset To 6 Cash Games, Active Waitlist, And Live Clock');
      setTimeout(() => {
        if (typeof window !== 'undefined') {
          window.location.reload();
        }
      }, 700);
    } catch {
      setToastMsg('Network Error Resetting Sample Floor');
      setResetting(false);
    }
  }, [resetting]);

  const showVirtualDrawer = Boolean(visible && virtualPreview && !menuOverlayOpen);
  const showDock = Boolean(visible && !overlayOpen);

  if (!showDock && !showVirtualDrawer) return null;

  const selfServeTrialHref = buildSelfServeTrialRegisterHref(prospectCtx);
  const carrySetupTrialHref = buildSelfServeTrialRegisterHref({
    ...(prospectCtx || {}),
    carrySetup: true,
  });
  const tdConsoleHref = liveTournamentId ? `/commander/td/${liveTournamentId}` : '/commander/tournament-controls';
  const clockTvHref = liveTournamentId ? `/commander/tournaments/${liveTournamentId}/clock-display` : '/commander/displays';
  const activePersonaConfig = getJaqkRolePersonaConfig(rolePersona);
  const orderedSurfaces = orderDemoSurfacesForPersona(rolePersona, { tdConsoleHref, clockTvHref });
  const isCardPreview =
    virtualPreview?.kind === 'member_card' || virtualPreview?.format === 'cr80';

  const virtualDrawerMarkup = showVirtualDrawer ? (
    <section
      data-testid="jaqk-virtual-print-drawer"
      aria-label="Virtual Hardware Preview"
      className="fixed right-3 bottom-[5.75rem] sm:bottom-[4.5rem] left-3 sm:left-auto sm:w-[360px] max-w-[calc(100vw-1.5rem)] z-[190] rounded-2xl border border-[#445E77] bg-[#0A1829]/98 p-3.5 shadow-2xl backdrop-blur-md text-[#F2F7FF]"
    >
      <div className="mb-2.5 flex items-start justify-between gap-2 border-b border-[#2A4560] pb-2.5">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-xs font-extrabold tracking-wide text-[#F2F7FF]">
            <Printer className="h-4 w-4 shrink-0 text-[#F2F7FF]" aria-hidden="true" />
            <span>Virtual Hardware Preview</span>
          </div>
          <p className="mt-0.5 text-[11px] font-semibold text-[#BDD0E2] truncate">
            {isCardPreview ? 'CR80 PVC Member Card' : 'Star TSP100III 80mm Thermal'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => setVirtualPreview(null)}
          aria-label="Close Virtual Hardware Preview"
          title="Close Preview"
          className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg border border-[#445E77] bg-[#040D18] text-[#F2F7FF] hover:border-[#F2F7FF] transition-colors"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <div className="rounded-xl border border-[#445E77] bg-white p-2 shadow-inner">
        <iframe
          sandbox=""
          srcDoc={virtualPreview.html}
          title={virtualPreview.title || 'Virtual Hardware Preview'}
          data-testid="jaqk-virtual-print-iframe"
          className={`w-full border-0 bg-white rounded ${isCardPreview ? 'h-[210px]' : 'h-[310px]'}`}
        />
      </div>

      <div className="mt-3 grid grid-cols-2 gap-2">
        <button
          type="button"
          data-testid="jaqk-virtual-print-browser-btn"
          onClick={handleVirtualBrowserPrint}
          className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-[#1054AE] bg-[#1054AE] px-3 py-2 text-xs font-bold text-[#F2F7FF] hover:bg-[#1054AE]/85 transition-colors"
        >
          <Printer className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>Browser Print</span>
        </button>
        <button
          type="button"
          data-testid="jaqk-virtual-print-close-btn"
          onClick={() => setVirtualPreview(null)}
          className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-[#445E77] bg-[#040D18] px-3 py-2 text-xs font-bold text-[#F2F7FF] hover:border-[#F2F7FF] transition-colors"
        >
          <span>Close Preview</span>
        </button>
      </div>
    </section>
  ) : null;

  if (!showDock) {
    return virtualDrawerMarkup;
  }

  if (collapsed) {
    return (
      <>
        {virtualDrawerMarkup}
        <div
          data-testid="jaqk-demo-sandbox-pill"
          className="fixed bottom-3 right-3 z-[180] pb-[env(safe-area-inset-bottom)]"
        >
          <button
            type="button"
            onClick={() => toggleCollapsed(false)}
            aria-expanded="false"
            aria-label="Expand Club JAQK 24/7 Sample Switcher"
            title="Expand Club JAQK 24/7 Sample Switcher"
            className="inline-flex min-h-[38px] items-center gap-2 rounded-full border border-blue-400/50 bg-slate-950/95 px-3.5 py-1.5 text-xs font-bold tracking-wide text-slate-100 shadow-2xl backdrop-blur-md hover:border-blue-300"
          >
            <span className="h-2 w-2 rounded-full bg-blue-400 animate-pulse" aria-hidden="true" />
            <span>CLUB JAQK SAMPLE</span>
            <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[11px] font-mono text-blue-300">
              PIN: 1234
            </span>
            <span className="inline-flex items-center gap-0.5 text-blue-300">
              <span>Show</span>
              <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
            </span>
          </button>
        </div>
      </>
    );
  }

  return (
    <>
      {virtualDrawerMarkup}
      {showLiveTvSplit && (
        <ClubJaqkLiveTvSplitDrawer
          open={showLiveTvSplit}
          liveTournamentId={liveTournamentId}
          onClose={() => setShowLiveTvSplit(false)}
        />
      )}
      <aside
        data-testid="jaqk-demo-sandbox-bar"
        aria-label="Club JAQK 24/7 Sample Surface Switcher"
        className="fixed inset-x-0 bottom-0 z-[180] pointer-events-none px-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] sm:px-3 sm:pb-[max(0.625rem,env(safe-area-inset-bottom))]"
      >
      <div className="pointer-events-auto mx-auto max-w-7xl rounded-xl border border-slate-700/90 bg-slate-950/95 px-2.5 py-1.5 shadow-2xl backdrop-blur-md">
        {toastMsg && (
          <div
            role="status"
            className="mb-1.5 rounded-lg border border-blue-500/40 bg-blue-500/15 px-3 py-1 text-xs font-semibold text-blue-200"
          >
            {toastMsg}
          </div>
        )}

        {/* Responsive 2-tier mobile/tablet dock & single-row desktop dock: 8-surface <nav> never collapses to 0px and Hide stays pinned in viewport */}
        <div className="flex flex-col gap-1.5 xl:flex-row xl:items-center xl:gap-2">
          {/* Tier 1: Compact Identity Badge + Persona-Ordered Surface Strip */}
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <div className="hidden md:flex shrink-0 items-center gap-1.5">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-blue-500/40 bg-blue-500/15 px-2.5 py-1 text-[11px] font-extrabold tracking-wider text-blue-300 whitespace-nowrap">
                <span className="h-2 w-2 rounded-full bg-blue-400 animate-pulse" aria-hidden="true" />
                <span>JAQK 24/7</span>
              </span>
              <span className="rounded-md border border-slate-700 bg-slate-800/90 px-2 py-1 text-[11px] font-mono font-bold text-blue-300 whitespace-nowrap">
                PIN: 1234
              </span>
              <span
                data-testid="jaqk-daily-reset-pill"
                title="Sample Sandbox Resets To Factory Defaults Every Day At 12:00 AM Central Time"
                className="hidden md:inline-flex items-center rounded-md border border-[#2A4560] bg-[#0A1829] px-2 py-1 text-[11px] font-bold text-[#BDD0E2] whitespace-nowrap"
              >
                Resets Daily 12 AM CT
              </span>
            </div>

            <nav
              aria-label="Sample Poker Room Surfaces"
              className="flex min-w-[180px] flex-1 flex-nowrap items-center gap-1.5 overflow-x-auto py-0.5"
              style={{ scrollbarWidth: 'none' }}
            >
              {orderedSurfaces.map(({ key, label, href, Icon, testId, isTdConsole, isClockTv, isRecommended }) => {
                const isActive = isTdConsole
                  ? Boolean(router.pathname?.startsWith('/commander/td/'))
                  : isClockTv
                    ? Boolean(router.pathname?.endsWith('/clock-display'))
                    : router.pathname === href;
                return (
                  <Link
                    key={key}
                    href={href}
                    {...(testId ? { 'data-testid': testId } : {})}
                    onClick={
                      (isTdConsole || isClockTv) && !liveTournamentId
                        ? async (ev) => {
                            ev.preventDefault();
                            const resolvedTid = await resolveLiveTournamentId();
                            const dest = isTdConsole
                              ? (resolvedTid ? `/commander/td/${resolvedTid}` : '/commander/tournament-controls')
                              : (resolvedTid ? `/commander/tournaments/${resolvedTid}/clock-display` : '/commander/displays');
                            router.push(dest).catch(() => {});
                          }
                        : undefined
                    }
                    className={`inline-flex min-h-[32px] shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-semibold whitespace-nowrap transition-colors ${
                      isActive
                        ? 'border-blue-400 bg-blue-500/20 text-white'
                        : isRecommended
                          ? 'border-[#1054AE]/75 bg-[#0A1829] text-[#F2F7FF] hover:border-blue-400 hover:text-white'
                          : 'border-slate-700/80 bg-slate-900/80 text-slate-300 hover:border-slate-500 hover:text-white'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5 shrink-0 text-blue-400" aria-hidden="true" />
                    <span>{label}</span>
                  </Link>
                );
              })}
            </nav>
          </div>

          {/* Tier 2: Horizontally Scrollable Action Strip + Pinned Hide Collapse Button */}
          <div className="flex min-w-0 items-center justify-between gap-1.5 xl:max-w-[58%] 2xl:max-w-none">
            <div
              data-testid="jaqk-demo-actions-strip"
              className="flex min-w-0 flex-1 flex-nowrap items-center gap-1.5 overflow-x-auto py-0.5"
              style={{ scrollbarWidth: 'none' }}
            >
            <select
              value={rolePersona}
              onChange={handleRolePersonaChange}
              aria-label="Select Buyer Role Persona"
              data-testid="jaqk-role-persona-select"
              className="h-[32px] max-w-[146px] shrink-0 rounded-lg border border-[#1054AE]/80 bg-[#0A1829] px-2 text-xs font-bold text-[#F2F7FF] focus:border-blue-400 focus:outline-none"
            >
              {JAQK_ROLE_PERSONAS.map((persona) => (
                <option key={persona.id} value={persona.id}>
                  {persona.label}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={handleTryLiveAction}
              data-testid="jaqk-try-live-action-btn"
              title={`Try Live Action: ${activePersonaConfig.actionLabel}`}
              className="inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-lg border border-[#1054AE] bg-[#1054AE] px-2.5 py-1 text-xs font-bold text-[#F2F7FF] whitespace-nowrap hover:bg-[#1054AE]/85 transition-colors"
            >
              <Play className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>{activePersonaConfig.actionLabel}</span>
            </button>
            <button
              type="button"
              onClick={toggleLiveTvSplitDrawer}
              data-testid="jaqk-live-tv-split-toggle"
              aria-expanded={showLiveTvSplit}
              title="Open Side-By-Side Live Lobby TV & Table 1 iPad Split Preview"
              className={`inline-flex min-h-[32px] shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-bold whitespace-nowrap transition-colors ${
                showLiveTvSplit
                  ? 'border-[#1054AE] bg-[#1054AE] text-[#F2F7FF]'
                  : 'border-[#1054AE]/70 bg-[#0A1829] text-[#F2F7FF] hover:border-blue-400 hover:text-white'
              }`}
            >
              <Tv className="h-3.5 w-3.5 shrink-0 text-blue-300" aria-hidden="true" />
              <span>Live TV Split</span>
            </button>
            <button
              type="button"
              onClick={handleResetFloor}
              disabled={resetting}
              title="Reset Sample Floor - Resets Daily 12 AM CT"
              className="inline-flex min-h-[32px] shrink-0 items-center gap-1.5 rounded-lg border border-slate-600 bg-slate-800 px-2.5 py-1 text-xs font-semibold text-slate-200 whitespace-nowrap hover:border-slate-400 hover:text-white disabled:opacity-60"
            >
              <RotateCcw className={`h-3.5 w-3.5 ${resetting ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span className="hidden lg:inline">{resetting ? 'Resetting...' : 'Reset Floor'}</span>
            </button>

            {prospectCtx?.mirrorRequested === true ? (
              <span
                data-testid="jaqk-mirror-requested-pill"
                className="inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-lg border border-[#1054AE]/50 bg-[#1054AE]/15 px-2.5 py-1 text-xs font-bold text-[#F2F7FF] whitespace-nowrap"
              >
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#F2F7FF]" aria-hidden="true" />
                <span>Custom Mirror Requested</span>
              </span>
            ) : (prospectCtx?.outreachToken || prospectCtx?.organizationName) ? (
              showInlineMirrorEmail && !prospectCtx?.outreachToken ? (
                <form
                  onSubmit={handleInlineMirrorEmailSubmit}
                  data-testid="jaqk-mirror-inline-email-form"
                  className="inline-flex shrink-0 flex-nowrap items-center gap-1"
                >
                  <input
                    ref={mirrorEmailInputRef}
                    type="email"
                    required
                    value={mirrorEmail}
                    onChange={(e) => setMirrorEmail(e.target.value)}
                    placeholder="Work Email"
                    aria-label="Work Email For Custom Room Mirror"
                    data-testid="jaqk-mirror-email-input"
                    className="h-[32px] w-36 sm:w-44 rounded-lg border border-blue-400/60 bg-slate-900 px-2.5 text-xs font-medium text-white placeholder:text-slate-400 focus:border-blue-300 focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={requestingMirror}
                    data-testid="jaqk-mirror-email-submit"
                    className="inline-flex min-h-[32px] shrink-0 items-center justify-center rounded-lg border border-blue-400/60 bg-blue-600 px-2.5 py-1 text-xs font-bold text-white whitespace-nowrap hover:bg-blue-500 disabled:opacity-60"
                  >
                    <span>{requestingMirror ? 'Sending...' : 'Send'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowInlineMirrorEmail(false);
                      setToastMsg(null);
                    }}
                    aria-label="Close Mirror Email Input"
                    title="Close Email Input"
                    className="inline-flex min-h-[32px] shrink-0 items-center justify-center rounded-lg border border-slate-600 bg-slate-900 px-1.5 py-1 text-xs font-semibold text-slate-300 hover:border-slate-400 hover:text-white"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </form>
              ) : (
                <button
                  type="button"
                  onClick={handleMirrorButtonClick}
                  disabled={requestingMirror}
                  data-testid="jaqk-request-mirror-btn"
                  title={
                    prospectCtx?.organizationName
                      ? `Request Custom Room Mirror For ${prospectCtx.organizationName}`
                      : 'Request Custom Room Mirror'
                  }
                  className="inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-lg border border-[#1054AE]/50 bg-[#1054AE]/20 px-2.5 py-1 text-xs font-bold text-[#F2F7FF] whitespace-nowrap hover:border-[#1054AE] hover:text-white disabled:opacity-60"
                >
                  <Sparkles className="h-3.5 w-3.5 shrink-0 text-[#F2F7FF]" aria-hidden="true" />
                  <span>
                    {requestingMirror
                      ? 'Requesting Mirror...'
                      : prospectCtx?.organizationName
                        ? `Mirror For ${formatShortMirrorOrgLabel(prospectCtx.organizationName)}`
                        : 'Request Custom Mirror'}
                  </span>
                </button>
              )
            ) : null}

            <div
              data-testid="jaqk-gm-guided-tour"
              className="inline-flex shrink-0 flex-nowrap items-center gap-1.5"
            >
              <ClubJaqkShiftTryoutDrawer
                pathname={router.pathname}
                asPath={router.asPath}
                prospectCtx={prospectCtx}
                selfServeTrialHref={selfServeTrialHref}
                useInMyRoomHref={buildUseInMyRoomHref(prospectCtx)}
                onOpenSetupBooking={() => openOwnerProposalPopover('book')}
                open={showShiftTryout}
                onOpenChange={handleShiftTryoutOpenChange}
              />

              <div className="relative inline-flex shrink-0 items-center">
                <button
                  type="button"
                  data-testid="jaqk-gm-tour-toggle"
                  onClick={() => {
                    setShowShiftTryout(false);
                    setShowOwnerProposal(false);
                    setShowCloneRoom(false);
                    setShowLiveTvSplit(false);
                    setProposalError(null);
                    setShowGmTour((prev) => !prev);
                  }}
                  aria-expanded={showGmTour}
                  aria-label="Toggle 60-Second GM Tour Checklist"
                  title="60-Second GM Tour Checklist"
                  className={`inline-flex min-h-[32px] shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-bold whitespace-nowrap transition-colors ${
                    gmTourProgress.allExplored
                      ? 'border-[#1054AE] bg-[#1054AE]/25 text-[#F2F7FF]'
                      : 'border-blue-500/50 bg-slate-900 text-blue-200 hover:border-blue-400 hover:text-white'
                  }`}
                >
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-blue-400" aria-hidden="true" />
                  <span>{`GM Tour ${gmTourProgress.completedCount}/${gmTourProgress.totalSteps}`}</span>
                </button>

                {showGmTour && (
                  <div
                    data-testid="jaqk-gm-tour-popover"
                    className="fixed bottom-[5.75rem] xl:bottom-[3.75rem] left-3 right-3 sm:left-auto sm:right-3 sm:w-72 max-w-[calc(100vw-1.5rem)] z-[185] rounded-xl border border-slate-700 bg-slate-950/95 p-3 shadow-2xl backdrop-blur-md"
                  >
                    <div className="mb-2 flex items-center justify-between gap-2 border-b border-slate-800 pb-2">
                      <div>
                        <p className="text-xs font-extrabold tracking-wide text-white">
                          60-Second GM Tour
                        </p>
                        <p className="text-[11px] font-medium text-slate-400">
                          {`${gmTourProgress.completedCount} Of ${gmTourProgress.totalSteps} Surfaces Explored`}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setShowGmTour(false)}
                        aria-label="Close GM Tour Checklist"
                        title="Close GM Tour"
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-500 hover:text-white"
                      >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>

                    <div className="space-y-1.5">
                      {JAQK_GM_TOUR_STEPS.map((step, idx) => {
                        if (step.isCta) {
                          return (
                            <div key={step.key} className="mt-2 space-y-1.5">
                              <a
                                href={selfServeTrialHref}
                                onClick={() => setShowGmTour(false)}
                                data-testid="jaqk-gm-tour-step-trial"
                                className="flex min-h-[36px] items-center justify-between gap-2 rounded-lg border border-blue-400/60 bg-blue-600 px-3 py-1.5 text-xs font-bold text-white transition-colors hover:bg-blue-500"
                              >
                                <span className="inline-flex items-center gap-1.5">
                                  <Sparkles className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                  <span>{step.label}</span>
                                </span>
                                <span className="rounded bg-slate-950/40 px-1.5 py-0.5 text-[10px] font-semibold text-blue-100">
                                  14-Day Trial
                                </span>
                              </a>
                              <button
                                type="button"
                                onClick={() => openOwnerProposalPopover('proposal')}
                                data-testid="jaqk-gm-tour-step-proposal"
                                className="flex w-full min-h-[34px] items-center justify-between gap-2 rounded-lg border border-[#1054AE]/60 bg-[#1054AE]/20 px-3 py-1.5 text-xs font-bold text-[#F2F7FF] transition-colors hover:border-[#1054AE] hover:text-white"
                              >
                                <span className="inline-flex items-center gap-1.5">
                                  <Send className="h-3.5 w-3.5 shrink-0 text-blue-300" aria-hidden="true" />
                                  <span>Send Owner Proposal</span>
                                </span>
                                <span className="rounded bg-slate-950/50 px-1.5 py-0.5 text-[10px] font-semibold text-blue-200">
                                  ROI Or Call
                                </span>
                              </button>
                            </div>
                          );
                        }

                        const isVisited = gmTourProgress.visited.includes(step.key);
                        return (
                          <Link
                            key={step.key}
                            href={step.path}
                            onClick={() => setShowGmTour(false)}
                            data-testid={`jaqk-gm-tour-step-${step.key}`}
                            className={`flex min-h-[34px] items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                              isVisited
                                ? 'border-[#1054AE]/60 bg-[#1054AE]/15 text-[#F2F7FF]'
                                : 'border-slate-800 bg-slate-900/90 text-slate-200 hover:border-blue-500/50 hover:text-white'
                            }`}
                          >
                            <span className="inline-flex items-center gap-2">
                              {isVisited ? (
                                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-blue-400" aria-hidden="true" />
                              ) : (
                                <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-slate-600 text-[10px] font-bold text-slate-300">
                                  {idx + 1}
                                </span>
                              )}
                              <span>{step.label}</span>
                            </span>
                            <span className="text-[11px] font-medium text-blue-300">
                              {isVisited ? 'Visited' : 'Open'}
                            </span>
                          </Link>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              <div className="relative inline-flex shrink-0 items-center">
                <button
                  type="button"
                  onClick={toggleCloneRoomPopover}
                  data-testid="jaqk-clone-room-btn"
                  aria-expanded={showCloneRoom}
                  aria-label="Clone Into My Room"
                  title="Clone Club JAQK Configuration Into Your Poker Room"
                  className={`inline-flex min-h-[32px] shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-bold whitespace-nowrap transition-colors ${
                    showCloneRoom
                      ? 'border-[#1054AE] bg-[#1054AE] text-[#F2F7FF]'
                      : 'border-[#1054AE] bg-[#1054AE]/25 text-[#F2F7FF] hover:bg-[#1054AE]/40'
                  }`}
                >
                  <Building2 className="h-3.5 w-3.5 shrink-0 text-[#F2F7FF]" aria-hidden="true" />
                  <span>Clone Into My Room</span>
                </button>

                {showCloneRoom && (
                  <div
                    data-testid="jaqk-clone-room-popover"
                    className="fixed bottom-[5.75rem] xl:bottom-[3.75rem] left-3 right-3 sm:left-auto sm:right-3 sm:w-80 max-w-[calc(100vw-1.5rem)] z-[185] rounded-xl border border-[#445E77] bg-[#0A1829]/98 p-3.5 shadow-2xl backdrop-blur-md text-[#F2F7FF]"
                  >
                    <div className="mb-2.5 flex items-center justify-between gap-2 border-b border-[#2A4560] pb-2">
                      <div>
                        <p className="text-xs font-extrabold tracking-wide text-[#F2F7FF]">
                          Clone Into My Room
                        </p>
                        <p className="text-[11px] font-medium text-[#BDD0E2]">
                          Pre-Fill Your Tables, Games, And 14-Day Trial
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setShowCloneRoom(false);
                          setCloneError(null);
                        }}
                        aria-label="Close Clone Room Form"
                        title="Close Clone Room Form"
                        className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg border border-[#445E77] bg-[#040D18] text-[#F2F7FF] hover:border-[#F2F7FF]"
                      >
                        <X className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </div>

                    {cloneSuccessHref ? (
                      <div data-testid="jaqk-clone-room-success" className="space-y-2.5">
                        <div className="rounded-lg border border-[#1054AE] bg-[#1054AE]/20 px-3 py-2.5 text-xs font-semibold text-[#F2F7FF]">
                          <p className="font-bold">Custom Room Blueprint Ready</p>
                          <p className="mt-0.5 text-[11px] text-[#BDD0E2]">
                            Your Venue Details Are Saved For Instant Setup.
                          </p>
                        </div>
                        <a
                          href={cloneSuccessHref}
                          data-testid="jaqk-clone-room-continue-link"
                          className="flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-lg border border-[#1054AE] bg-[#1054AE] px-3 py-2 text-xs font-bold text-[#F2F7FF] hover:bg-[#1054AE]/85 transition-colors"
                        >
                          <span>Continue To Pre-Filled Setup</span>
                          <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        </a>
                      </div>
                    ) : (
                      <form onSubmit={handleCloneRoomSubmit} className="space-y-2.5">
                        <div>
                          <label
                            htmlFor="jaqk-clone-room-name"
                            className="mb-1 block text-[11px] font-bold text-[#BDD0E2]"
                          >
                            Poker Room Or Club Name
                          </label>
                          <input
                            ref={cloneVenueInputRef}
                            id="jaqk-clone-room-name"
                            type="text"
                            maxLength={120}
                            value={cloneVenueName}
                            onChange={(e) => {
                              setCloneVenueName(e.target.value);
                              if (cloneError) setCloneError(null);
                            }}
                            placeholder="Enter Poker Room Or Club Name"
                            aria-label="Poker Room Or Club Name"
                            data-testid="jaqk-clone-room-name-input"
                            className="h-[44px] w-full rounded-lg border border-[#445E77] bg-[#040D18] px-3 text-xs font-medium text-[#F2F7FF] placeholder:text-[#BDD0E2]/70 focus:border-[#1054AE] focus:outline-none"
                          />
                        </div>

                        <div>
                          <label
                            htmlFor="jaqk-clone-room-contact"
                            className="mb-1 block text-[11px] font-bold text-[#BDD0E2]"
                          >
                            Work Email Or Mobile
                          </label>
                          <input
                            id="jaqk-clone-room-contact"
                            type="text"
                            value={cloneContact}
                            onChange={(e) => {
                              setCloneContact(e.target.value);
                              if (cloneError) setCloneError(null);
                            }}
                            placeholder="Manager Email Or 10-Digit Mobile"
                            aria-label="Work Email Or Mobile"
                            data-testid="jaqk-clone-room-contact-input"
                            className="h-[44px] w-full rounded-lg border border-[#445E77] bg-[#040D18] px-3 text-xs font-medium text-[#F2F7FF] placeholder:text-[#BDD0E2]/70 focus:border-[#1054AE] focus:outline-none"
                          />
                        </div>

                        <label className="flex items-start gap-2 rounded-lg border border-[#2A4560] bg-[#040D18] px-2.5 py-2 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={cloneCarrySetup}
                            onChange={(e) => setCloneCarrySetup(e.target.checked)}
                            data-testid="jaqk-clone-carry-setup-checkbox"
                            className="mt-0.5 h-4 w-4 rounded accent-[#1054AE]"
                          />
                          <span className="text-[11px] font-semibold text-[#BDD0E2] leading-snug">
                            Carry Over Tested Cash Stakes &amp; Blind Presets
                          </span>
                        </label>

                        {cloneError && (
                          <p
                            role="alert"
                            data-testid="jaqk-clone-room-error"
                            className="rounded-lg border border-red-500/50 bg-red-500/15 px-2.5 py-1.5 text-[11px] font-semibold text-red-200"
                          >
                            {cloneError}
                          </p>
                        )}

                        <button
                          type="submit"
                          disabled={cloneSubmitting}
                          data-testid="jaqk-clone-room-submit-btn"
                          className="flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-lg border border-[#1054AE] bg-[#1054AE] px-3 py-2 text-xs font-bold text-[#F2F7FF] transition-colors hover:bg-[#1054AE]/85 disabled:opacity-60"
                        >
                          <Sparkles className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                          <span>{cloneSubmitting ? 'Starting Custom Room...' : 'Start My Custom Room'}</span>
                        </button>
                      </form>
                    )}
                  </div>
                )}
              </div>

              <a
                href={carrySetupTrialHref}
                title={
                  prospectCtx?.organizationName
                    ? `Start 14-Day Free Trial For ${prospectCtx.organizationName}`
                    : 'Start 14-Day Free Trial'
                }
                data-testid="jaqk-launch-self-serve-trial-link"
                className="inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-lg border border-blue-400/60 bg-blue-600 px-2.5 py-1 text-xs font-bold text-white whitespace-nowrap hover:bg-blue-500"
              >
                <span>Start Free Trial</span>
              </a>

              <button
                type="button"
                onClick={handleCopyTrialLink}
                data-testid="jaqk-copy-trial-link-btn"
                aria-label="Copy Pre-Filled Trial Link For Room Owner"
                title={
                  prospectCtx?.organizationName
                    ? `Copy Pre-Filled Trial Link For ${prospectCtx.organizationName}`
                    : 'Copy Pre-Filled Trial Link For Room Owner'
                }
                className={`inline-flex min-h-[32px] shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-bold whitespace-nowrap transition-colors ${
                  copiedTrialLink
                    ? 'border-[#1054AE] bg-[#1054AE]/25 text-[#F2F7FF]'
                    : 'border-blue-500/50 bg-slate-900 text-blue-200 hover:border-blue-400 hover:text-white'
                }`}
              >
                {copiedTrialLink ? (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#F2F7FF]" aria-hidden="true" />
                ) : (
                  <Copy className="h-3.5 w-3.5 shrink-0 text-blue-400" aria-hidden="true" />
                )}
                <span>{copiedTrialLink ? 'Copied Trial Link' : 'Copy Trial Link'}</span>
              </button>

              <div className="relative inline-flex shrink-0 items-center gap-1.5">
                {proposalSent && (
                  <span
                    data-testid="jaqk-owner-proposal-sent-badge"
                    className="inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-lg border border-[#1054AE] bg-[#1054AE]/25 px-2.5 py-1 text-xs font-bold text-[#F2F7FF] whitespace-nowrap"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#F2F7FF]" aria-hidden="true" />
                    <span>Proposal Sent</span>
                  </span>
                )}

                <button
                  type="button"
                  onClick={toggleOwnerProposalPopover}
                  data-testid="jaqk-open-owner-proposal-btn"
                  aria-expanded={showOwnerProposal}
                  aria-label="Send Owner Proposal"
                  title={
                    prospectCtx?.organizationName
                      ? `Send Owner Proposal For ${prospectCtx.organizationName}`
                      : 'Send Owner Proposal'
                  }
                  className={`inline-flex min-h-[32px] shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-bold whitespace-nowrap transition-colors ${
                    showOwnerProposal
                      ? 'border-[#1054AE] bg-[#1054AE]/30 text-white'
                      : 'border-[#1054AE]/60 bg-[#1054AE]/20 text-[#F2F7FF] hover:border-[#1054AE] hover:text-white'
                  }`}
                >
                  <Send className="h-3.5 w-3.5 shrink-0 text-blue-300" aria-hidden="true" />
                  <span>Send Owner Proposal</span>
                </button>

                {showOwnerProposal && (
                  <div
                    data-testid="jaqk-owner-proposal-popover"
                    className="fixed bottom-[5.75rem] xl:bottom-[3.75rem] left-3 right-3 sm:left-auto sm:right-3 sm:w-80 max-w-[calc(100vw-1.5rem)] z-[185] rounded-xl border border-slate-700 bg-slate-950/95 p-3 shadow-2xl backdrop-blur-md"
                  >
                    <div className="mb-2 flex items-center justify-between gap-2 border-b border-slate-800 pb-2">
                      <div>
                        <p className="text-xs font-extrabold tracking-wide text-white">
                          Send Owner Proposal
                        </p>
                        <p className="text-[11px] font-medium text-slate-400">
                          Custom Room ROI Packet Or Live Setup Call
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setShowOwnerProposal(false);
                          setProposalError(null);
                        }}
                        aria-label="Close Owner Proposal Form"
                        title="Close Owner Proposal"
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-500 hover:text-white"
                      >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>

                    <div
                      role="tablist"
                      aria-label="Proposal Or Setup Call Mode"
                      className="mb-2.5 grid grid-cols-3 gap-1 rounded-lg border border-slate-800 bg-slate-900/90 p-1"
                    >
                      <button
                        type="button"
                        role="tab"
                        aria-selected={proposalMode === 'proposal'}
                        data-testid="jaqk-proposal-mode-email"
                        onClick={() => {
                          setProposalMode('proposal');
                          setProposalError(null);
                        }}
                        className={`min-h-[28px] rounded-md px-1.5 py-1 text-[11px] font-bold transition-colors ${
                          proposalMode === 'proposal'
                            ? 'bg-blue-600 text-white'
                            : 'text-slate-300 hover:text-white'
                        }`}
                      >
                        Proposal
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={proposalMode === 'callback'}
                        data-testid="jaqk-proposal-mode-callback"
                        onClick={() => {
                          setProposalMode('callback');
                          setProposalError(null);
                        }}
                        className={`min-h-[28px] rounded-md px-1.5 py-1 text-[11px] font-bold transition-colors ${
                          proposalMode === 'callback'
                            ? 'bg-blue-600 text-white'
                            : 'text-slate-300 hover:text-white'
                        }`}
                      >
                        60s Call
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={proposalMode === 'book'}
                        data-testid="jaqk-proposal-mode-book"
                        onClick={() => {
                          setProposalMode('book');
                          setProposalError(null);
                        }}
                        className={`min-h-[28px] rounded-md px-1.5 py-1 text-[11px] font-bold transition-colors ${
                          proposalMode === 'book'
                            ? 'bg-blue-600 text-white'
                            : 'text-slate-300 hover:text-white'
                        }`}
                      >
                        10m Slot
                      </button>
                    </div>

                    <form onSubmit={handleOwnerProposalSubmit} className="space-y-2">
                      <div>
                        <label
                          htmlFor="jaqk-owner-proposal-org"
                          className="mb-1 block text-[11px] font-bold text-slate-300"
                        >
                          Room Name
                        </label>
                        <input
                          id="jaqk-owner-proposal-org"
                          type="text"
                          maxLength={120}
                          value={proposalOrgName}
                          onChange={(e) => setProposalOrgName(e.target.value)}
                          placeholder="Your Poker Room Name"
                          aria-label="Room Name"
                          data-testid="jaqk-owner-proposal-org-input"
                          className="h-[34px] w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 text-xs font-medium text-white placeholder:text-slate-400 focus:border-blue-400 focus:outline-none"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor="jaqk-owner-proposal-tables"
                          className="mb-1 block text-[11px] font-bold text-slate-300"
                        >
                          Poker Tables
                        </label>
                        <input
                          id="jaqk-owner-proposal-tables"
                          type="number"
                          min={1}
                          max={200}
                          value={proposalTables}
                          onChange={(e) => setProposalTables(e.target.value)}
                          placeholder="Table Count"
                          aria-label="Poker Tables"
                          data-testid="jaqk-owner-proposal-tables-input"
                          className="h-[34px] w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 text-xs font-medium text-white placeholder:text-slate-400 focus:border-blue-400 focus:outline-none"
                        />
                      </div>

                      {proposalMode === 'proposal' ? (
                        <div>
                          <label
                            htmlFor="jaqk-owner-proposal-email"
                            className="mb-1 block text-[11px] font-bold text-slate-300"
                          >
                            Owner Or Partner Email
                          </label>
                          <input
                            ref={ownerProposalEmailInputRef}
                            id="jaqk-owner-proposal-email"
                            type="email"
                            required
                            value={proposalEmail}
                            onChange={(e) => {
                              setProposalEmail(e.target.value);
                              if (proposalError) setProposalError(null);
                            }}
                            placeholder="Owner Or Partner Email"
                            aria-label="Owner Or Partner Email"
                            data-testid="jaqk-owner-proposal-email-input"
                            className="h-[34px] w-full rounded-lg border border-blue-400/60 bg-slate-900 px-2.5 text-xs font-medium text-white placeholder:text-slate-400 focus:border-blue-300 focus:outline-none"
                          />
                        </div>
                      ) : (
                        <>
                          <div>
                            <label
                              htmlFor="jaqk-callback-phone"
                              className="mb-1 block text-[11px] font-bold text-slate-300"
                            >
                              Direct Callback Phone
                            </label>
                            <input
                              ref={callbackPhoneInputRef}
                              id="jaqk-callback-phone"
                              type="tel"
                              required
                              value={callbackPhone}
                              onChange={(e) => {
                                setCallbackPhone(e.target.value);
                                if (proposalError) setProposalError(null);
                              }}
                              placeholder="Direct Mobile Or Desk Phone"
                              aria-label="Direct Callback Phone"
                              data-testid="jaqk-callback-phone-input"
                              className="h-[34px] w-full rounded-lg border border-blue-400/60 bg-slate-900 px-2.5 text-xs font-medium text-white placeholder:text-slate-400 focus:border-blue-300 focus:outline-none"
                            />
                          </div>

                          {proposalMode === 'book' && (
                            <div>
                              <label
                                htmlFor="jaqk-setup-slot-select"
                                className="mb-1 block text-[11px] font-bold text-slate-300"
                              >
                                Preferred 10-Min Setup Slot
                              </label>
                              <select
                                id="jaqk-setup-slot-select"
                                value={setupCallSlot}
                                onChange={(e) => setSetupCallSlot(e.target.value)}
                                aria-label="Preferred 10-Min Setup Slot"
                                data-testid="jaqk-setup-slot-select"
                                className="h-[34px] w-full rounded-lg border border-slate-700 bg-slate-900 px-2 text-xs font-medium text-white focus:border-blue-400 focus:outline-none"
                              >
                                {SETUP_CALL_SLOTS.map((slot) => (
                                  <option key={slot.key} value={slot.key}>
                                    {slot.label}
                                  </option>
                                ))}
                              </select>
                            </div>
                          )}
                        </>
                      )}

                      {proposalError && (
                        <p
                          role="alert"
                          data-testid="jaqk-owner-proposal-error"
                          className="rounded-lg border border-red-500/50 bg-red-500/15 px-2.5 py-1.5 text-[11px] font-semibold text-red-200"
                        >
                          {proposalError}
                        </p>
                      )}

                      {proposalMode === 'proposal' ? (
                        <button
                          type="submit"
                          disabled={sendingOwnerProposal}
                          data-testid="jaqk-submit-owner-proposal-btn"
                          className="flex min-h-[36px] w-full items-center justify-center gap-1.5 rounded-lg border border-blue-400/60 bg-blue-600 px-3 py-1.5 text-xs font-bold text-white transition-colors hover:bg-blue-500 disabled:opacity-60"
                        >
                          <Send className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                          <span>
                            {sendingOwnerProposal ? 'Sending Proposal...' : 'Send Proposal & ROI'}
                          </span>
                        </button>
                      ) : (
                        <button
                          type="submit"
                          disabled={sendingOwnerProposal}
                          data-testid="jaqk-submit-callback-btn"
                          className="flex min-h-[36px] w-full items-center justify-center gap-1.5 rounded-lg border border-blue-400/60 bg-blue-600 px-3 py-1.5 text-xs font-bold text-white transition-colors hover:bg-blue-500 disabled:opacity-60"
                        >
                          <Send className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                          <span>
                            {proposalMode === 'book'
                              ? (sendingOwnerProposal ? 'Booking Setup Call...' : 'Book 10-Min Setup Call')
                              : (sendingOwnerProposal ? 'Requesting Callback...' : 'Request 60-Sec Callback')}
                          </span>
                        </button>
                      )}
                    </form>
                  </div>
                )}
              </div>
            </div>

            <a
              href={buildUseInMyRoomHref(prospectCtx)}
              title={
                prospectCtx?.organizationName
                  ? `Launch Club Commander For ${prospectCtx.organizationName}`
                  : 'Use Club Commander In My Room'
              }
              data-testid="jaqk-use-in-my-room-link"
              className="hidden sm:inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-lg border border-blue-500/50 bg-blue-600/30 px-2.5 py-1 text-xs font-bold text-blue-200 whitespace-nowrap hover:border-blue-400 hover:text-white"
            >
              <span>Use In My Room</span>
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </a>
            </div>

            <button
              type="button"
              data-testid="jaqk-demo-collapse-btn"
              onClick={() => toggleCollapsed(true)}
              aria-expanded="true"
              aria-label="Hide Sample Bar"
              title="Collapse Sample Bar (Esc)"
              className="inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-lg border border-slate-600 bg-slate-900 px-2.5 py-1 text-xs font-bold text-slate-200 whitespace-nowrap hover:border-blue-400 hover:text-white"
            >
              <ChevronDown className="h-3.5 w-3.5 text-blue-300" aria-hidden="true" />
              <span>Hide</span>
            </button>
          </div>
        </div>
      </div>
      </aside>
    </>
  );
}
