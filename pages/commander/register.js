/**
 * Club Commander Self-Serve Registration Wizard
 * /commander/register
 *
 * Supports:
 *  - ?tier=home_game|charity|club  -> lock tier, skip Step 3, inline Terms in Step 2
 *  - ?return=/hub/commander/...    -> route here on completion / bypass if already active
 *  - ?existing=1                   -> pre-select existing Smarter.Poker account
 */
import { useState, useEffect, useMemo, useRef } from 'react';
import { supabase } from '../../src/lib/supabase';
import { completeCommanderLogin } from '../../src/lib/commander/staffSession';
import { organizerId } from '../../src/lib/commander/organizerSetup';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import Image from 'next/image';
import Head from 'next/head';
import Link from 'next/link';
import { Award, Check, Eye, EyeOff, Loader2, Moon, ShieldCheck, Sun } from 'lucide-react';
import {
  THEME_CHANGE_EVENT,
  normalizeThemeChoice,
  readCachedVenueTheme,
  readStoredThemeMode,
  writeStoredThemeMode,
  writeCachedVenueTheme,
  syncCurrentDocumentTheme,
} from '@smarter-poker/commander-shared/lib/commander/themeMode';
import PhotonAutocomplete from '../../src/components/ui/PhotonAutocomplete';
import PasswordStrength from '../../src/components/ui/PasswordStrength';
import { AsYouType, isValidPhoneNumber } from 'libphonenumber-js';
import {
  COMMANDER_FREE_MODE,
  COMMANDER_FREE_TAGLINE,
  COMMANDER_FREE_SUBTEXT,
  TIERS as SHARED_TIERS,
  displayTierPrice,
  displayTierPeriod,
  displayTierTrialTagline,
  tierIsFree,
} from '../../src/lib/commander/tierConfig';
import InlineStyle from '../../src/components/commander/shared/InlineStyle';
import { SatinButton, SatinDialog } from '../../src/components/commander/shared/Satin';
import useVisibilityPolling from '../../src/hooks/useVisibilityPolling';
import {
  DEFAULT_MEMBERSHIP_PLAN_PRICES,
  buildRewardRulesFromTemplate,
  buildRewardRulesPayload,
  parseRewardRules,
} from '../../src/lib/commander/venueRewards';
import {
  DEFAULT_JAQK_TESTED_STAKES_SUMMARY,
  isClubJaqkDemoBrowserSession,
  readTabProspectContext,
  readOutreachCookieToken,
  resolveRegisterProspectPrefill,
  resolveTrialFastTrackPrefill,
  notifyWorldHubTrialStarted,
} from '../../src/lib/commander/clubJaqkDemoProspect';

const RewardProgramCustomizer = dynamic(
  () => import('../../src/components/commander/members/RewardProgramCustomizer'),
  { ssr: false }
);

const TIERS = {
  home_game: {
    name: 'Home Game',
    price: SHARED_TIERS.home_game.price,
    tables: SHARED_TIERS.home_game.maxTables,
    staff: SHARED_TIERS.home_game.maxStaff,
    sms: SHARED_TIERS.home_game.maxSmsPerMonth,
    features: ['Waitlist Management', 'Tournament Management', 'Free Member Cards', 'Basic Analytics', 'Social Hub Page'],
  },
  charity: {
    name: 'Charity',
    price: SHARED_TIERS.charity.price,
    tables: SHARED_TIERS.charity.maxTables,
    staff: SHARED_TIERS.charity.maxStaff,
    sms: SHARED_TIERS.charity.maxSmsPerMonth,
    features: ['Everything In Home Game', 'Floor View & Map', 'Dealer Rotation', 'Player Kiosk & Displays', 'Staff Accounts & Scheduling', 'Promotions Engine', 'Advanced Analytics & Reports'],
    popular: true,
  },
  club: {
    name: 'Club',
    price: SHARED_TIERS.club.price,
    tables: 'Unlimited',
    staff: 'Unlimited',
    sms: 'Unlimited',
    features: ['Everything In Charity', 'Paid Memberships (Fees)', 'Time-Based Seat Billing', 'Unlimited SMS', 'Priority Support'],
  },
};

const US_STATES = [
  'AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'DC', 'FL', 'GA',
  'HI', 'ID', 'IL', 'IN', 'IA', 'KS', 'KY', 'LA', 'ME', 'MD',
  'MA', 'MI', 'MN', 'MS', 'MO', 'MT', 'NE', 'NV', 'NH', 'NJ',
  'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA', 'RI', 'SC',
  'SD', 'TN', 'TX', 'UT', 'VT', 'VA', 'WA', 'WV', 'WI', 'WY',
];

const GAMES_LIST = ['NLH', 'PLO', 'PLO8', 'Limit HE', 'Stud', 'Mixed', 'Tournaments'];

const SETUP_CHECKLIST = [
  { label: 'Confirm Venue Timezone & Operating Hours', href: '/commander/settings' },
  { label: 'Import Existing Member Roster (CSV Or Spreadsheet)', href: '/commander/member-import' },
  { label: 'Review Membership Plans & Earned Rewards', href: '/commander/membership-plans' },
  { label: 'Verify Auto-Provisioned Poker Tables', href: '/commander/tables' },
  { label: 'Configure Default Game Types & Stakes', href: '/commander/game-types' },
  { label: 'Set Up Your First Staff PIN', href: '/commander/admin/pin-entry?next=%2Fcommander%2Fadmin%3Fsetup%3Dstaff-pin' },
  { label: 'Launch Waitlist Desk & TV Display', href: '/commander/displays' },
];

/**
 * Only permit return URLs that start with an internal /hub/commander path.
 */
function sanitizeReturnPath(raw) {
  if (typeof raw !== 'string') return null;
  if (!raw.startsWith('/')) return null;
  if (raw.startsWith('//')) return null;
  if (!/^\/hub\/commander(\/|$|\?)/.test(raw)) return null;
  return raw;
}

const BLUEPRINT_DEFAULT_GAMES = Object.freeze({
  social_club_6: ['NLH', 'PLO'],
  texas_club_18: ['NLH', 'PLO', 'Tournaments'],
  casino_room_40: ['NLH', 'PLO', 'Limit HE', 'Tournaments'],
});

export default function RegisterPage() {
  const router = useRouter();

  return <Registration key={JSON.stringify(router.query.organizer)} router={router} />;
}

function Registration({ router }) {
  const organizer = router.query.organizer;
  const invited = organizer !== undefined;
  const [setup, setSetup] = useState(null);
  const [notice, setNotice] = useState('');
  const queryTier = typeof router.query.tier === 'string' ? router.query.tier : null;
  const rawQueryVenueId = !invited
    ? (typeof router.query.venue_id === 'string'
        ? router.query.venue_id.trim()
        : typeof router.query.venueId === 'string'
          ? router.query.venueId.trim()
          : '')
    : '';
  const parsedQueryVenueId = /^\d+$/.test(rawQueryVenueId) ? Number.parseInt(rawQueryVenueId, 10) : null;
  const queryVenueId =
    parsedQueryVenueId && parsedQueryVenueId > 0 && parsedQueryVenueId !== 1996
      ? parsedQueryVenueId
      : null;
  const queryReturn = useMemo(
    () => invited ? null : sanitizeReturnPath(router.query.return),
    [invited, router.query.return]
  );
  const queryExisting = router.query.existing === '1' || router.query.existing === 'true';
  const lockedTier = invited ? setup?.tier : queryTier && TIERS[queryTier] ? queryTier : null;
  const isHomeGameFlow = lockedTier === 'home_game';
  const [linkedVenueId, setLinkedVenueId] = useState(null);
  const [linkedVenueMeta, setLinkedVenueMeta] = useState(null);
  const [outreachToken, setOutreachToken] = useState(null);
  const userEditedClubFieldsRef = useRef(new Set());

  const [step, setStep] = useState(1);
  const formCardRef = useRef(null);
  const displayedStep = useRef(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [smsNotice, setSmsNotice] = useState('');
  const [registrationResult, setRegistrationResult] = useState(null);
  const [showPassword, setShowPassword] = useState(false);
  const [preCheckDone, setPreCheckDone] = useState(false);

  // Step 1: Account fields
  const [ownerName, setOwnerName] = useState('');
  const [ownerEmail, setOwnerEmail] = useState('');
  const [ownerPhone, setOwnerPhone] = useState('');
  const [honeypot, setHoneypot] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [existingAccount, setExistingAccount] = useState(false);
  const [phoneVerificationHash, setPhoneVerificationHash] = useState(null);
  const [phoneVerificationCode, setPhoneVerificationCode] = useState('');
  const [isVerifyingPhone, setIsVerifyingPhone] = useState(false);
  const [phoneVerified, setPhoneVerified] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);

  useVisibilityPolling(
    () => {
      setResendCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    },
    1000,
    { enabled: resendCooldown > 0, refreshOnVisible: false }
  );
  // Server-signed proof from verify-sms; create-subscription requires it (CMD-H, 2026-12-10).
  const [phoneProof, setPhoneProof] = useState(null);

  // Promo code
  const [promoCode, setPromoCode] = useState('');
  const [promoStatus, setPromoStatus] = useState(null); // null | 'checking' | 'valid' | 'invalid'
  const [promoMessage, setPromoMessage] = useState('');

  // Carry-over tested stakes & blind templates handoff (`?carry_setup=1&stakes=...`)
  const [carrySetupDetected, setCarrySetupDetected] = useState(false);
  const [preloadTestedTemplates, setPreloadTestedTemplates] = useState(false);
  const [testedStakesSummary, setTestedStakesSummary] = useState('');

  // Step 2: Venue fields
  const [clubInfo, setClubInfo] = useState({
    name: '',
    address: '',
    city: '',
    state: '',
    zip: '',
    phone: '',
    website: '',
    tables: '',
    gamesOffered: [],
    defaultTheme: 'dark',
  });

  // Hydrate cold-outreach / demo query-param defaults (?org=, ?city=, ?state=, ?tables=, ?email=, ?phone=, ?venue_id=, ?vertical=, ?blueprint=, ?outreach=)
  // and readTabProspectContext() / readOutreachCookieToken() fallback when !invited without clobbering fetched DB venue data.
  useEffect(() => {
    if (!router.isReady) return;
    if (invited) {
      setOutreachToken(null);
      return;
    }
    const prefill = resolveTrialFastTrackPrefill(router.query, readTabProspectContext());
    setOutreachToken(prefill.outreachToken || null);
    if (prefill.carrySetup) {
      setCarrySetupDetected(true);
      setPreloadTestedTemplates(true);
      setTestedStakesSummary(prefill.stakes || DEFAULT_JAQK_TESTED_STAKES_SUMMARY);
    }

    if (prefill.email) {
      setOwnerEmail((prev) => prev || prefill.email);
    }
    if (prefill.phone) {
      const formattedPhone = new AsYouType('US').input(prefill.phone);
      setOwnerPhone((prev) => prev || formattedPhone);
    }
    if (!queryVenueId && prefill.venueId) {
      setLinkedVenueId((prev) => prev || prefill.venueId);
    }
    if (!lockedTier && prefill.vertical === 'charity' && prefill.hasBlueprintContext) {
      setSelectedTier((prev) => (prev === 'home_game' ? 'charity' : prev));
    } else if (!lockedTier && (prefill.carrySetup || Number(prefill.tables) > 2)) {
      setSelectedTier((prev) => (prev === 'home_game' ? 'club' : prev));
    }

    if (!prefill.hasClubPrefill && !prefill.hasContactPrefill && !prefill.hasBlueprintContext) return;
    const defaultGames = prefill.carrySetup
      ? ['NLH', 'PLO', 'Tournaments']
      : prefill.hasBlueprintContext
        ? (BLUEPRINT_DEFAULT_GAMES[prefill.blueprintKey] || [])
        : [];
    const formattedClubPhone = prefill.phone ? new AsYouType('US').input(prefill.phone) : '';
    setClubInfo((prev) => ({
      ...prev,
      name: prev.name || prefill.name || '',
      city: prev.city || prefill.city || '',
      state: prev.state || prefill.state || '',
      website: prev.website || prefill.website || '',
      tables: prev.tables || prefill.tables || '',
      phone: prev.phone || formattedClubPhone || '',
      gamesOffered: prev.gamesOffered.length > 0 ? prev.gamesOffered : defaultGames,
    }));
  }, [router.isReady, invited, router.query, queryVenueId, lockedTier]);

  // Pre-fill existing Poker Near Me listing when arriving via ?venue_id=<id>
  // Uses same-origin /api/commander/venues/:id (zero cross-origin CORS dependency).
  useEffect(() => {
    if (!router.isReady || !queryVenueId) return;
    let cancelled = false;
    setLinkedVenueId(queryVenueId);
    (async () => {
      try {
        const res = await fetch(`/api/commander/venues/${encodeURIComponent(String(queryVenueId))}`, { cache: 'no-store' });
        if (res.status === 404) {
          if (!cancelled) {
            setLinkedVenueId(null);
            setLinkedVenueMeta({ id: queryVenueId, notFound: true });
          }
          return;
        }
        if (!res.ok) return;
        const json = await res.json();
        const found = json?.data?.venue || json?.venue || null;
        if (!cancelled && found && found.id) {
          const ineligible = found.is_suppressed === true || found.is_active === false || found.canonical_venue_id != null;
          const alreadyClaimed = Boolean(found.is_claimed || found.commander_enabled);
          setLinkedVenueMeta({
            id: found.id,
            name: found.name || '',
            city: found.city || '',
            state: found.state ? String(found.state).trim().toUpperCase() : '',
            ineligible,
            alreadyClaimed,
            notFound: false,
          });
          if (ineligible) {
            setLinkedVenueId(null);
            return;
          }
          const normalizedState = found.state ? String(found.state).trim().toUpperCase() : '';
          const pickDbField = (field, dbVal, prevVal) => {
            if (userEditedClubFieldsRef.current.has(field) && prevVal) return prevVal;
            return dbVal || prevVal || '';
          };
          setClubInfo((prev) => ({
            ...prev,
            name: pickDbField('name', found.name, prev.name),
            address: pickDbField('address', found.address, prev.address),
            city: pickDbField('city', found.city, prev.city),
            state: pickDbField('state', normalizedState, prev.state),
            zip: pickDbField('zip', found.zip || found.zip_code, prev.zip),
            phone: pickDbField('phone', found.phone, prev.phone),
            website: pickDbField('website', found.website, prev.website),
            tables: pickDbField('tables', found.poker_tables ? String(found.poker_tables) : '', prev.tables),
          }));
        }
      } catch {
        /* non-fatal: operator can still enter details manually while linkedVenueId is preserved */
      }
    })();
    return () => { cancelled = true; };
  }, [router.isReady, queryVenueId]);

  // Sync sign-up appearance choice with any active theme preference on mount
  // (including Auto mode resolved via data-sd-theme) and stay synced when
  // toggled from the hamburger menu.
  useEffect(() => {
    const syncFromActive = () => {
      const saved = readStoredThemeMode();
      const resolved = saved === 'light' || saved === 'dark'
        ? saved
        : (typeof document !== 'undefined' && document.documentElement.dataset.sdTheme === 'light' ? 'light' : 'dark');
      setClubInfo((prev) => (prev.defaultTheme === resolved ? prev : { ...prev, defaultTheme: resolved }));
    };
    syncFromActive();
    window.addEventListener(THEME_CHANGE_EVENT, syncFromActive);
    return () => window.removeEventListener(THEME_CHANGE_EVENT, syncFromActive);
  }, []);

  const handleSelectRegistrationTheme = (themeChoice) => {
    const normalized = normalizeThemeChoice(themeChoice);
    setClubInfo((prev) => ({ ...prev, defaultTheme: normalized }));
    writeStoredThemeMode(normalized);
    const existingVenue = readCachedVenueTheme();
    writeCachedVenueTheme({ ...(existingVenue || {}), default_theme: normalized }, existingVenue?.time_zone || null);
    syncCurrentDocumentTheme({ pathname: '/commander/register' });
  };

  // Step 2: Optional Earned Venue Rewards Program (hidden until opted in)
  const [wantRewards, setWantRewards] = useState(false);
  const [rewardsDraft, setRewardsDraft] = useState(() => buildRewardRulesFromTemplate('classic_club'));

  // Step 2: Paid Membership Plans opt-in + customizable starting prices (default ON for Club, OFF for Home Game / Charity)
  const [paidMembershipsEnabled, setPaidMembershipsEnabled] = useState((lockedTier || 'home_game') === 'club');
  const [paidMembershipsTouched, setPaidMembershipsTouched] = useState(false);
  const [planPrices, setPlanPrices] = useState({
    daily: String(DEFAULT_MEMBERSHIP_PLAN_PRICES.daily),
    weekly: String(DEFAULT_MEMBERSHIP_PLAN_PRICES.weekly),
    monthly: String(DEFAULT_MEMBERSHIP_PLAN_PRICES.monthly),
    yearly: String(DEFAULT_MEMBERSHIP_PLAN_PRICES.yearly),
  });

  // Step 3: Plan & Terms
  const [selectedTier, setSelectedTier] = useState(lockedTier || 'home_game');
  const userSelectedTierRef = useRef(false);
  const [agreedToTerms, setAgreedToTerms] = useState(false);
  const [agreedToDpa, setAgreedToDpa] = useState(false);

  useEffect(() => {
    if (!lockedTier && !userSelectedTierRef.current && (carrySetupDetected || Number(clubInfo.tables) > 2)) {
      setSelectedTier((prev) => (prev === 'home_game' ? 'club' : prev));
    }
  }, [lockedTier, carrySetupDetected, clubInfo.tables]);

  useEffect(() => {
    if (!paidMembershipsTouched) {
      setPaidMembershipsEnabled(selectedTier === 'club');
    }
  }, [selectedTier, paidMembershipsTouched]);

  const isAddressRequired = selectedTier === 'club';

  useEffect(() => {
    if (!preCheckDone || !formCardRef.current) return;
    const previous = displayedStep.current;
    displayedStep.current = step;
    if (previous === null || previous === step) return;
    const card = formCardRef.current;
    const header = document.querySelector('[data-artwork="approved-global-header"], [data-cobalt-global-header]');
    const headerBottom = Math.max(0, header?.getBoundingClientRect().bottom || 0);
    card.querySelector('h2')?.focus({ preventScroll: true });
    window.scrollTo({ top: Math.max(0, window.scrollY + card.getBoundingClientRect().top - headerBottom - 12), behavior: 'instant' });
  }, [step, preCheckDone]);

  useEffect(() => {
    if (!router.isReady) return;
    if (queryExisting) setExistingAccount(true);
  }, [router.isReady, queryExisting]);

  useEffect(() => {
    if (lockedTier) setSelectedTier(lockedTier);
  }, [lockedTier]);

  // Pre-check existing Smarter.Poker session
  useEffect(() => {
    if (!router.isReady) return;
    if (typeof window === 'undefined') return;

    if (invited) {
      let cancelled = false;
      let account = null;
      const { data: listener } = supabase.auth.onAuthStateChange((event, session) => {
        if (event === 'SIGNED_OUT' || (account && account !== session?.user?.id)) {
          cancelled = true;
          setSetup(null);
          setNotice('Account Changed. Open The Invitation Again From Poker Near Me.');
        }
      });
      (async () => {
        try {
          if (!organizerId(organizer)) throw new Error();
          const { data } = await supabase.auth.getSession();
          if (!data.session?.access_token) throw new Error();
          account = data.session.user.id;
          const response = await fetch('/api/commander/check-access?organizer=' + encodeURIComponent(organizer), {
            headers: { Authorization: 'Bearer ' + data.session.access_token }, cache: 'no-store',
            signal: AbortSignal.timeout(15000),
          });
          if (!response.ok) throw new Error();
          const { organizer: invite } = await response.json();
          if (cancelled) return;
          if (invite?.id !== organizer || !TIERS[invite.tier]) throw new Error();
          setSetup(invite);
          if (invite.completedVenueId) return setNotice('Your Commander Account Is Already Linked.');
          if (invite.started) return setNotice('Setup Has Already Started. Refresh To Check Its Status. If It Stays Pending, Contact Support.');
          const listing = invite.listing;
          setOwnerName(invite.name);
          setOwnerEmail(invite.email);
          setOwnerPhone(invite.phone);
          setExistingAccount(true);
          setLinkedVenueId(invite.venueId);
          setSelectedTier(invite.tier);
          setPaidMembershipsEnabled(invite.tier === 'club');
          const games = (listing.game || '').toLowerCase().split(',').map(g => g.trim());
          setClubInfo(prev => ({
            ...prev, name: listing.name, address: listing.address || '', city: listing.city,
            state: listing.state, zip: listing.zip || '', website: listing.website || '',
            tables: String(listing.tableCount || ''),
            gamesOffered: GAMES_LIST.filter(game => games.includes(game.toLowerCase())),
          }));
          setStep(2);
          setPreCheckDone(true);
        } catch {
          if (!cancelled) setNotice('Unable To Verify This Invitation. Open It From Poker Near Me With The Invited Account.');
        }
      })();
      return () => { cancelled = true; listener.subscription.unsubscribe(); };
    }

    let authBlob = {};
    try {
      authBlob = JSON.parse(window.localStorage.getItem('smarter-poker-auth') || '{}');
    } catch { /* corrupted blob */ }

    const user = authBlob?.user || null;
    const accessToken =
      authBlob?.session?.access_token ||
      authBlob?.access_token ||
      authBlob?.currentSession?.access_token ||
      null;
    const isDemoSandboxUser =
      String(user?.email || '').trim().toLowerCase() === 'demo@clubjaqk.com' ||
      user?.user_metadata?.is_demo_sandbox === true ||
      isClubJaqkDemoBrowserSession(window.localStorage);

    if (!user || !accessToken || isDemoSandboxUser) {
      setPreCheckDone(true);
      return;
    }

    const fullName = user.user_metadata?.full_name || user.user_metadata?.name || '';
    const phone = user.user_metadata?.phone || user.phone || '';
    if (fullName) setOwnerName(fullName);
    if (user.email) setOwnerEmail(user.email);
    if (phone) setOwnerPhone(phone);
    setExistingAccount(true);

    let cancelled = false;
    const finish = () => { if (!cancelled) setPreCheckDone(true); };

    const timeoutPromise = new Promise((_, reject) =>
      setTimeout(() => reject(new Error('Check-Access Timeout')), 8000)
    );

    Promise.race([
      fetch('/api/commander/check-access', {
        method: 'GET',
        headers: { Authorization: `Bearer ${accessToken}` },
        credentials: 'include',
      }).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`Status ${r.status}`)))),
      timeoutPromise,
    ])
      .then((data) => {
        if (cancelled) return;
        if (data?.hasAccess && queryReturn) {
          if (isHomeGameFlow && queryReturn.startsWith('/hub/')) window.location.assign('https://smarter.poker' + queryReturn);
          else router.replace(queryReturn);
          return;
        }
        setStep(2);
        finish();
      })
      .catch((e) => {
        console.warn('[Commander] check-access failed, unblocking UI:', e?.message || e);
        finish();
      });

    return () => { cancelled = true; };
  }, [router.isReady, queryReturn, invited, organizer]); // eslint-disable-line react-hooks/exhaustive-deps

  const validatePromoCode = async (code) => {
    if (!code.trim()) {
      setPromoStatus(null);
      setPromoMessage('');
      return;
    }
    setPromoStatus('checking');
    setPromoMessage('');
    try {
      const res = await fetch('/api/promo/validate-promo-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: code.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.valid) {
        setPromoStatus('valid');
        setPromoMessage(data.description || 'Promo Code Accepted!');
      } else {
        setPromoStatus('invalid');
        setPromoMessage(
          typeof data.error === 'string'
            ? data.error
            : data.error?.message || 'Invalid Promo Code'
        );
      }
    } catch {
      setPromoStatus('invalid');
      setPromoMessage('Could Not Validate Code');
    }
  };

  const handlePhoneChange = (setter) => (e) => {
    setter(new AsYouType('US').input(e.target.value));
    if (setter === setOwnerPhone) {
      if (phoneVerificationHash) {
        setPhoneVerificationHash(null);
        setPhoneVerificationCode('');
      }
      setPhoneVerified(false);
      setPhoneProof(null);
    }
  };

  const handlePlaceSelected = (place) => {
    if (!place || !place.address_components) return;
    let city = '';
    let state = '';
    let zip = '';
    let streetNumber = '';
    let route = '';

    for (const component of place.address_components) {
      const type = component.types[0];
      if (type === 'locality' || type === 'sublocality' || type === 'neighborhood' || type === 'administrative_area_level_3') {
        if (!city) city = component.long_name;
      }
      if (type === 'administrative_area_level_1') state = component.short_name;
      if (type === 'postal_code') zip = component.long_name;
      if (type === 'street_number') streetNumber = component.long_name;
      if (type === 'route') route = component.long_name;
    }

    const address = streetNumber && route ? `${streetNumber} ${route}` : place.name || '';
    ['address', 'city', 'state', 'zip'].forEach((k) => userEditedClubFieldsRef.current.add(k));
    setClubInfo((prev) => ({ ...prev, address, city, state, zip }));
  };

  const handleClubInfoChange = (e) => {
    const { name, value } = e.target;
    userEditedClubFieldsRef.current.add(name);
    if (name === 'phone') {
      setClubInfo((prev) => ({ ...prev, [name]: new AsYouType('US').input(value) }));
    } else {
      setClubInfo((prev) => ({ ...prev, [name]: value }));
    }
  };

  const handleGameToggle = (game) => {
    setClubInfo((prev) => ({
      ...prev,
      gamesOffered: prev.gamesOffered.includes(game)
        ? prev.gamesOffered.filter((g) => g !== game)
        : [...prev.gamesOffered, game],
    }));
  };

  const validateStep = (stepNum) => {
    setError('');
    if (stepNum === 1) {
      if (!ownerName.trim()) {
        setError('Please Enter Your Full Name');
        return false;
      }
      if (!ownerEmail.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(ownerEmail)) {
        setError('Please Enter A Valid Email Address');
        return false;
      }
      if (!ownerPhone.trim()) {
        setError('Please Enter A Valid Phone Number To Proceed');
        return false;
      }
      if (!isValidPhoneNumber(ownerPhone, 'US')) {
        setError('Please Enter A Valid US Phone Number');
        return false;
      }
      if (honeypot) {
        setError('Suspicious Activity Detected.');
        return false;
      }
      if (!existingAccount) {
        if (!password) {
          setError('Please Create A Password For Your Account');
          return false;
        }
        if (password !== confirmPassword) {
          setError('Passwords Do Not Match');
          return false;
        }
        if (password.length < 8) {
          setError('Password Must Be At Least 8 Characters');
          return false;
        }
      }
    }

    if (stepNum === 2) {
      if (!clubInfo.name.trim()) {
        setError(isHomeGameFlow ? 'Please Enter A Name For Your Home Game' : 'Please Enter Your Venue/Club Name');
        return false;
      }
      if (isHomeGameFlow) {
        if (!clubInfo.city.trim() || !clubInfo.state.trim()) {
          setError('Please Enter City And State So Players Can Find Your Home Game');
          return false;
        }
      }
      if (clubInfo.phone && clubInfo.phone.trim() !== '' && !isValidPhoneNumber(clubInfo.phone, 'US')) {
        setError('Please Enter A Valid US Venue Phone Number');
        return false;
      }
      if (isAddressRequired) {
        if (!clubInfo.address.trim() || !clubInfo.city.trim() || !clubInfo.state.trim() || !clubInfo.zip.trim()) {
          setError('Please Fill In The Full Address For Your Club');
          return false;
        }
      }
      if (wantRewards) {
        const candidate = buildRewardRulesPayload({ ...rewardsDraft, enabled: true });
        if (!parseRewardRules(candidate)) {
          setError('Enter A Valid Program Name, Tier Names, Hourly Rate, And Increasing Tier Point Thresholds For Your Earned Rewards Program');
          return false;
        }
      }
      if (paidMembershipsEnabled) {
        for (const period of ['daily', 'weekly', 'monthly', 'yearly']) {
          const rawVal = String(planPrices[period] ?? '').trim();
          if (rawVal === '') continue;
          const n = Number(rawVal);
          if (!Number.isFinite(n) || n < 0 || n > 1000000) {
            setError('Membership Plan Prices Must Be Between 0 And 1,000,000');
            return false;
          }
        }
      }
    }

    if (stepNum === 3 && !agreedToTerms) {
      setError('Please Agree To Terms And Conditions');
      return false;
    }
    if (stepNum === 3 && !agreedToDpa) {
      setError('Please Accept The Operator Data Processing Agreement, TCPA SMS Compliance, And ID Custody Terms');
      return false;
    }

    return true;
  };

  const nextStep = async () => {
    if (!validateStep(step)) return;

    if (step === 1 && !existingAccount && !phoneVerified) {
      if (!phoneVerificationHash) {
        setIsVerifyingPhone(true);
        setError('');
        setSmsNotice('');
        try {
          const res = await fetch('/api/commander/verify-sms', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'send', phone: ownerPhone }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            setError(
              typeof data.error === 'string'
                ? data.error
                : data.error?.message || `Failed To Send SMS Code (${res.status}).`
            );
          } else if (data.bypassed) {
            setPhoneVerified(true);
            setStep(2);
          } else if (data.hash) {
            setPhoneVerificationHash(data.hash);
            setResendCooldown(Math.max(1, Number(data.retryAfter) || 60));
            if (data.alreadySent) {
              setSmsNotice(data.message || 'Code Already Sent. Check Your Messages.');
            }
          } else {
            setError(data.error || 'Failed To Send SMS Code.');
          }
        } catch {
          setError('Network Error Sending SMS.');
        }
        setIsVerifyingPhone(false);
      }
      return;
    }

    if (lockedTier && step === 2) {
      if (!agreedToTerms) {
        setError('Please Agree To Terms And Conditions');
        return;
      }
      if (!agreedToDpa) {
        setError('Please Accept The Operator Data Processing Agreement, TCPA SMS Compliance, And ID Custody Terms');
        return;
      }
      handleSubmit();
      return;
    }

    setStep((s) => Math.min(s + 1, 4));
  };

  const prevStep = () => {
    setError('');
    setSmsNotice('');
    if (step === 1 && phoneVerificationHash) {
      setPhoneVerificationHash(null);
      setPhoneVerificationCode('');
      setResendCooldown(0);
    } else {
      setStep((s) => Math.max(s - 1, 1));
    }
  };

  const handleResendCode = async () => {
    if (resendCooldown > 0) return;
    setIsVerifyingPhone(true);
    setError('');
    setSmsNotice('');
    try {
      const res = await fetch('/api/commander/verify-sms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'send', phone: ownerPhone, hash: phoneVerificationHash }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.hash) {
        setPhoneVerificationHash(data.hash);
        setResendCooldown(Math.max(1, Number(data.retryAfter) || 60));
        setSmsNotice(
          data.alreadySent
            ? (data.message || 'Code Already Sent. Check Your Messages.')
            : 'New Code Sent Successfully.'
        );
        setTimeout(() => setSmsNotice(''), 4000);
      } else {
        setError(data.error || 'Failed To Resend SMS.');
      }
    } catch {
      setError('Network Error Resending SMS.');
    } finally {
      setIsVerifyingPhone(false);
    }
  };

  const handleVerifyCode = async () => {
    if (!phoneVerificationCode || phoneVerificationCode.length < 6) {
      setError('Please Enter The 6-Digit Code.');
      return;
    }
    setIsVerifyingPhone(true);
    setError('');
    setSmsNotice('');
    try {
      const res = await fetch('/api/commander/verify-sms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'verify',
          phone: ownerPhone,
          code: phoneVerificationCode,
          hash: phoneVerificationHash,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.valid) {
        setPhoneProof(typeof data.phone_proof === 'string' ? data.phone_proof : null);
        setPhoneVerified(true);
        setStep(2);
      } else {
        setError(data.error || 'Invalid Code. Please Try Again.');
      }
    } catch {
      setError('Network Error Verifying Code.');
    }
    setIsVerifyingPhone(false);
  };

  const handleSubmit = async () => {
    if (lockedTier) {
      if (!validateStep(2)) return;
      if (!agreedToTerms) {
        setError('Please Agree To Terms And Conditions');
        return;
      }
      if (!agreedToDpa) {
        setError('Please Accept The Operator Data Processing Agreement, TCPA SMS Compliance, And ID Custody Terms');
        return;
      }
    } else {
      if (!validateStep(2)) return;
      if (!validateStep(3)) return;
    }

    setLoading(true);
    setError('');
    try {
      const abortController = new AbortController();
      const fetchTimeout = setTimeout(() => abortController.abort(), 30000);

      let sessionToken = null;
      let isDemoSandboxUser = false;
      try {
        const blob = JSON.parse(window.localStorage.getItem('smarter-poker-auth') || '{}');
        const blobUser = blob?.user || null;
        isDemoSandboxUser =
          String(blobUser?.email || '').trim().toLowerCase() === 'demo@clubjaqk.com' ||
          blobUser?.user_metadata?.is_demo_sandbox === true ||
          isClubJaqkDemoBrowserSession(window.localStorage);
        if (!isDemoSandboxUser) {
          sessionToken =
            blob?.session?.access_token ||
            blob?.access_token ||
            blob?.currentSession?.access_token ||
            null;
        }
      } catch { /* no session */ }

      const effectiveExistingAccount = invited ? existingAccount : (existingAccount && !isDemoSandboxUser);
      if (invited) sessionToken = (await supabase.auth.getSession()).data.session?.access_token;
      if (effectiveExistingAccount && !sessionToken) {
        clearTimeout(fetchTimeout);
        setError('Please Sign In To Your Smarter.Poker Account First, Then Return Here To Finish Registration.');
        setLoading(false);
        return;
      }

      const resolvedOutreachToken = !invited
        ? (outreachToken
            || resolveRegisterProspectPrefill(router.query, readTabProspectContext()).outreachToken
            || readOutreachCookieToken()
            || null)
        : null;

      if (resolvedOutreachToken) {
        void notifyWorldHubTrialStarted({
          outreachToken: resolvedOutreachToken,
          organizationName: clubInfo.name,
          surface: 'trial_started',
        });
      }

      const res = await fetch('/api/commander/create-subscription', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {}),
        },
        body: JSON.stringify({
          venue_id: linkedVenueId || null,
          ...(invited ? { organizer, termsAccepted: agreedToTerms } : {}),
          ...(resolvedOutreachToken ? { outreachToken: resolvedOutreachToken } : {}),
          clubInfo: {
            ...clubInfo,
            email: invited ? null : ownerEmail,
            phone: invited ? clubInfo.phone : clubInfo.phone || ownerPhone,
          },
          ownerInfo: {
            name: ownerName,
            email: ownerEmail,
            phone: ownerPhone,
            password: effectiveExistingAccount ? null : password,
            phone_proof: effectiveExistingAccount ? null : phoneProof,
          },
          selectedTier,
          existingAccount: effectiveExistingAccount,
          skipPayment: true,
          dpaAccepted: agreedToDpa,
          dpaVersion: '2026-12-25',
          requireDpaAcceptance: true,
          rewardsSetup: wantRewards
            ? { wantRewards: true, rules: buildRewardRulesPayload({ ...rewardsDraft, enabled: true }) }
            : { wantRewards: false },
          membershipPlansSetup: paidMembershipsEnabled
            ? {
                paidMembershipsEnabled: true,
                prices: {
                  daily: String(planPrices.daily ?? '').trim() === '' ? null : Number(planPrices.daily),
                  weekly: String(planPrices.weekly ?? '').trim() === '' ? null : Number(planPrices.weekly),
                  monthly: String(planPrices.monthly ?? '').trim() === '' ? null : Number(planPrices.monthly),
                  yearly: String(planPrices.yearly ?? '').trim() === '' ? null : Number(planPrices.yearly),
                },
              }
            : { paidMembershipsEnabled: false },
          ...((carrySetupDetected || preloadTestedTemplates)
            ? {
                testedSetupHandoff: {
                  carrySetup: true,
                  preloadTemplates: Boolean(preloadTestedTemplates),
                  stakesSummary: testedStakesSummary || DEFAULT_JAQK_TESTED_STAKES_SUMMARY,
                },
              }
            : {}),
        }),
        signal: abortController.signal,
      });
      clearTimeout(fetchTimeout);
      const data = await res.json().catch(() => ({}));
      if (invited && (res.status >= 500 || data.code === 'ORGANIZER_PENDING')) {
        setNotice('Setup Could Not Be Confirmed. Refresh To Check Its Status Before Trying Again.');
        return;
      }
      if (!res.ok || !data.success) {
        const msg =
          typeof data.error === 'string'
            ? data.error
            : data.error?.message || 'Registration Failed';
        throw new Error(msg);
      }

      if (promoCode.trim() && promoStatus === 'valid' && data.userId) {
        try {
          const promoRes = await fetch('/api/promo/redeem-promo-code', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {}),
            },
            body: JSON.stringify({ code: promoCode.trim(), userId: data.userId }),
          });
          if (!promoRes.ok) console.warn('Promo redemption failed');
        } catch (e) {
          console.warn('Promo redemption error:', e);
        }
      }

      try { sessionStorage.removeItem('commander_accounts_cache'); } catch { /* ignore */ }
      if (!invited && isDemoSandboxUser) {
        try {
          window.localStorage.removeItem('commander_demo_mode');
          const rawStaff = window.localStorage.getItem('commander_staff');
          if (rawStaff) {
            const parsedStaff = JSON.parse(rawStaff);
            if (
              Number(parsedStaff?.venue_id) === 1996 &&
              (parsedStaff?.is_demo === true ||
                String(parsedStaff?.email || '').trim().toLowerCase() === 'demo@clubjaqk.com')
            ) {
              window.localStorage.removeItem('commander_staff');
            }
          }
          if (window.localStorage.getItem('commander_active_venue_id') === '1996') {
            window.localStorage.removeItem('commander_active_venue_id');
          }
          const rawAuth = window.localStorage.getItem('smarter-poker-auth');
          if (rawAuth) {
            const parsedAuth = JSON.parse(rawAuth);
            if (
              String(parsedAuth?.user?.email || '').trim().toLowerCase() === 'demo@clubjaqk.com' ||
              parsedAuth?.user?.user_metadata?.is_demo_sandbox === true
            ) {
              window.localStorage.removeItem('smarter-poker-auth');
            }
          }
        } catch { /* ignore */ }
      }

      setRegistrationResult(data);
      setStep(4);
    } catch (err) {
      if (invited && (err.name === 'AbortError' || err instanceof TypeError)) {
        setNotice('Setup Could Not Be Confirmed. Refresh To Check Its Status Before Trying Again.');
        return;
      }
      if (err.name === 'AbortError') {
        setError('Registration Timed Out. Please Check Your Connection And Try Again.');
      } else {
        setError(err.message || 'Registration Failed');
      }
    } finally {
      setLoading(false);
    }
  };

  const handleCompletionCta = async () => {
    if (invited) {
      if (loading) return;
      setLoading(true);
      setError('');
      try {
        const { data: { session } } = await supabase.auth.getSession();
        const preferredVenueId = registrationResult?.venueId || setup?.completedVenueId;
        if (!session?.access_token || !preferredVenueId || session.user.email !== setup?.email) {
          setError('Open This Invitation Again With The Verified Account.');
          return;
        }
        const result = await completeCommanderLogin(session.user, session.access_token, {
          preferredVenueId, requirePreferredVenue: true, redirectTo: '/commander/dashboard',
        });
        if (result !== true) setError(result?.error || 'Unable To Open Your Dashboard.');
      } catch {
        setError('Unable To Open Your Dashboard. Check Your Connection And Try Again.');
      } finally {
        setLoading(false);
      }
      return;
    }
    if (queryReturn) {
      if (isHomeGameFlow && queryReturn.startsWith('/hub/')) window.location.assign('https://smarter.poker' + queryReturn);
      else router.push(queryReturn);
      return;
    }
    window.location.href = isHomeGameFlow ? 'https://smarter.poker/hub/commander/home-games/create' : '/commander/login';
  };

  const inputClass =
    'w-full px-4 py-3 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] placeholder-[#9FB3C8] focus:border-[#1054AE] focus:ring-2 focus:ring-[#1054AE]/20 focus:outline-none';

  const steps = lockedTier
    ? ['Your Account', isHomeGameFlow ? 'Home Game Details' : 'Venue Details', 'Complete']
    : ['Create Account', 'Venue Details', 'Select Plan', 'Complete'];
  const displayStep = lockedTier ? (step === 4 ? 3 : step) : step;

  const headerTitle = isHomeGameFlow
    ? 'List Your Home Game - Club Commander'
    : 'Register Your Club - Club Commander';
  const headerSubtitle = COMMANDER_FREE_MODE
    ? (isHomeGameFlow
      ? `Host Your Own Poker Home Game - ${COMMANDER_FREE_TAGLINE}`
      : `Set Up Your Poker Room In Minutes - ${COMMANDER_FREE_TAGLINE}`)
    : (isHomeGameFlow
      ? `Host Your Own Poker Home Game - ${displayTierTrialTagline('home_game')}`
      : 'Set Up Your Poker Room In Minutes - First Month $1');

  if (notice) return (
    <main className="min-h-screen bg-[#040D18] text-[#F2F7FF] flex items-center justify-center px-6">
      <div className="max-w-md space-y-5 text-center">
        <h1 className="text-xl font-bold">Club Commander Setup</h1>
        <p role="status">{notice}</p>
        {error && <p role="alert">{error}</p>}
        {setup?.completedVenueId
          ? <button className="underline" disabled={loading} onClick={handleCompletionCta}>Open Club Commander</button>
          : <button className="underline" onClick={() => window.location.reload()}>Check Again</button>}
      </div>
    </main>
  );

  if (!preCheckDone) {
    return (
      <main className="min-h-screen bg-[#040D18] flex items-center justify-center">
        <Head>
          <title>{headerTitle}</title>
          <meta name="robots" content="noindex" />
        </Head>
        <div className="text-center">
          <div className="w-12 h-12 border-4 border-[#445E77] border-t-[#1054AE] rounded-full animate-spin mx-auto mb-4" />
          <p className="text-[#9FB3C8] text-sm">Checking Your Commander Access...</p>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-[#040D18] font-sans">
      <Head>
        <title>{headerTitle}</title>
        <meta name="description" content="Club Commander Poker Room Management Tool." />
        <meta name="robots" content="noindex" />
      </Head>
      <InlineStyle css={`
        @keyframes slideUpFade {
          from { opacity: 0; transform: translateY(10px); }
          to { opacity: 1; transform: translateY(0); }
        }
        .animate-step {
          animation: slideUpFade 0.25s ease-out forwards;
        }
      `} />

      <div className="container mx-auto px-4 py-8 max-w-3xl">
        {/* Top-right instant Light / Dark preview switch */}
        <div className="flex justify-end mb-3">
          <div className="cmd-theme-toggle" role="group" aria-label="Appearance Mode" style={{ margin: 0, width: '188px', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' }}>
            <button
              type="button"
              onClick={() => handleSelectRegistrationTheme('dark')}
              aria-pressed={clubInfo.defaultTheme !== 'light'}
              className={`cmd-theme-toggle__btn${clubInfo.defaultTheme !== 'light' ? ' is-active' : ''}`}
              data-register-theme-quick="dark"
            >
              <Moon size={14} aria-hidden="true" />
              <span>Dark</span>
            </button>
            <button
              type="button"
              onClick={() => handleSelectRegistrationTheme('light')}
              aria-pressed={clubInfo.defaultTheme === 'light'}
              className={`cmd-theme-toggle__btn${clubInfo.defaultTheme === 'light' ? ' is-active' : ''}`}
              data-register-theme-quick="light"
            >
              <Sun size={14} aria-hidden="true" />
              <span>Light</span>
            </button>
          </div>
        </div>

        {/* Logo & Header */}
        <div className="text-center mb-6">
          <Image
            src="/images/club-commander-logo.jpg"
            alt="Club Commander"
            width={1584}
            height={656}
            className="w-full max-w-md mx-auto rounded-lg"
          />
          <p className="text-[#BDD0E2] mt-4">{headerSubtitle}</p>
          {isHomeGameFlow && router?.query?.from && (() => {
            const from = router.query.from;
            const label =
              from === 'social_pages' ? 'Continuing From Social Pages'
                : from === 'poker_near_me' ? 'Continuing From Poker Near Me'
                  : from === 'club_commander' ? 'Continuing From Club Commander'
                    : null;
            if (!label) return null;
            return (
              <div className="inline-flex items-center gap-2 mt-3 px-3 py-1 rounded-full bg-[#0C55C0]/10 border border-[#1054AE]/30">
                <Check className="w-3.5 h-3.5 text-[#F2F7FF]" />
                <span className="text-xs font-semibold text-[#F2F7FF] uppercase tracking-wide">{label}</span>
              </div>
            );
          })()}
        </div>

        {/* Progress Steps */}
        <div aria-label="Registration Progress" role="list" className="flex items-start mb-8 relative">
          <div className="absolute top-5 h-0.5 bg-[#132A42]" style={{ insetInline: `${50 / steps.length}%` }}>
            <div
              className="h-full bg-[#0C55C0] transition-all"
              style={{ width: `${((displayStep - 1) / (steps.length - 1)) * 100}%` }}
            />
          </div>
          {steps.map((label, idx) => (
            <div key={label} role="listitem" aria-current={displayStep === idx + 1 ? 'step' : undefined}
              className="relative z-10 flex flex-1 min-w-0 flex-col items-center text-center px-1">
              <div
                className={`w-10 h-10 rounded-full flex items-center justify-center font-semibold ${
                  displayStep > idx + 1
                    ? 'bg-[#0C55C0] text-white'
                    : displayStep === idx + 1
                      ? 'bg-[#0C55C0] text-white ring-4 ring-[#1054AE]/30'
                      : 'bg-[#132A42] text-[#9FB3C8]'
                }`}
              >
                {displayStep > idx + 1 ? <Check className="w-5 h-5" /> : idx + 1}
              </div>
              <span className={`text-xs text-balance mt-2 ${displayStep === idx + 1 ? 'text-[#F2F7FF]' : 'text-[#9FB3C8]'}`}>
                {label}
              </span>
            </div>
          ))}
        </div>

        {/* Form Card */}
        <div ref={formCardRef} className="bg-[#0A1829] rounded-xl p-6 sm:p-8 border border-[#445E77]">
          {error && (
            <div
              role="alert"
              className="mb-6 p-4 bg-[#EF4444]/10 border border-[#EF4444]/30 rounded-lg text-[#FCA5A5] text-sm font-medium"
            >
              {error}
            </div>
          )}

          {/* Step 1: Create Account */}
          {step === 1 && (
            <div className="space-y-4 animate-step">
              <div className="flex items-center justify-between gap-2 mb-2">
                <h2 tabIndex={-1} className="text-xl font-bold text-[#F2F7FF]">Create Your Account</h2>
                <Link href="/commander/login" className="text-sm text-[#F2F7FF] hover:underline">
                  Sign In Instead
                </Link>
              </div>
              <p className="text-sm text-[#9FB3C8] mb-4">
                {isHomeGameFlow
                  ? 'First, Set Up Your Login. Next You Will Add Your Home Game Details.'
                  : 'First, Set Up Your Login Credentials. You Can Add Venue Details Next.'}
              </p>

              {!invited && !isHomeGameFlow && (carrySetupDetected || Boolean(clubInfo.name?.trim()) || Boolean(testedStakesSummary?.trim())) && (
                <div
                  data-testid="register-step1-handoff-banner"
                  className="rounded-xl border border-[#1054AE]/70 bg-[#040D18]/85 p-4 space-y-2.5"
                >
                  {(clubInfo.name || clubInfo.city || clubInfo.state || clubInfo.tables) && (
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#BDD0E2]">
                      <span className="font-bold text-[#F2F7FF]">
                        {clubInfo.name || 'Your Poker Room'}
                      </span>
                      <span>
                        {[
                          [clubInfo.city, clubInfo.state].filter(Boolean).join(', '),
                          clubInfo.tables ? `${clubInfo.tables} Tables` : '',
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    </div>
                  )}
                  <label
                    htmlFor="reg-step1-preload-tested-setup"
                    className="flex items-start gap-3 cursor-pointer"
                  >
                    <input
                      id="reg-step1-preload-tested-setup"
                      type="checkbox"
                      checked={preloadTestedTemplates}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setPreloadTestedTemplates(checked);
                        if (checked) {
                          setCarrySetupDetected(true);
                          setTestedStakesSummary((prev) => prev || DEFAULT_JAQK_TESTED_STAKES_SUMMARY);
                        }
                      }}
                      data-testid="register-carry-setup-checkbox"
                      className="mt-1 w-4 h-4 rounded accent-[#0C55C0]"
                    />
                    <div className="min-w-0">
                      <span className="block text-sm font-bold text-[#F2F7FF]">
                        Pre-Load My Room With Tested Cash Stakes &amp; Tournament Blind Templates
                      </span>
                      <span className="block text-xs text-[#BDD0E2] mt-1">
                        {testedStakesSummary || DEFAULT_JAQK_TESTED_STAKES_SUMMARY}
                      </span>
                    </div>
                  </label>
                </div>
              )}

              <div>
                <label htmlFor="reg-owner-name" className="block text-sm text-[#BDD0E2] mb-1.5">
                  Your Full Name *
                </label>
                <div className="relative">
                  <input
                    id="reg-owner-name"
                    type="text"
                    value={ownerName}
                    onChange={(e) => setOwnerName(e.target.value)}
                    className={inputClass}
                    placeholder={isHomeGameFlow ? 'Host Name' : 'Owner Or Manager Name'}
                    style={{ paddingRight: ownerName.trim().length >= 2 ? '40px' : undefined }}
                  />
                  {ownerName.trim().length >= 2 && (
                    <Check className="w-5 h-5 text-[#F2F7FF] absolute right-3 top-1/2 -translate-y-1/2" />
                  )}
                </div>
              </div>

              <input
                type="text"
                name="website_url"
                value={honeypot}
                onChange={(e) => setHoneypot(e.target.value)}
                style={{ display: 'none' }}
                tabIndex={-1}
                autoComplete="off"
              />

              <div>
                <label htmlFor="reg-owner-email" className="block text-sm text-[#BDD0E2] mb-1.5">
                  Email Address *
                </label>
                <div className="relative">
                  <input
                    id="reg-owner-email"
                    type="email"
                    value={ownerEmail}
                    onChange={(e) => setOwnerEmail(e.target.value)}
                    className={inputClass}
                    placeholder="Login Email"
                    style={{ paddingRight: '40px' }}
                  />
                  {ownerEmail.includes('@') && ownerEmail.includes('.') && ownerEmail.length > 5 && (
                    <Check className="w-5 h-5 text-[#F2F7FF] absolute right-3 top-1/2 -translate-y-1/2" />
                  )}
                </div>
              </div>

              <div>
                <label htmlFor="reg-owner-phone" className="block text-sm text-[#BDD0E2] mb-1.5">
                  Phone Number *
                </label>
                <div className="relative">
                  <input
                    id="reg-owner-phone"
                    type="tel"
                    value={ownerPhone}
                    onChange={handlePhoneChange(setOwnerPhone)}
                    className={inputClass}
                    placeholder="(555) 555-5555"
                    style={{ paddingRight: '40px' }}
                  />
                  {ownerPhone && isValidPhoneNumber(ownerPhone, 'US') && (
                    <Check className="w-5 h-5 text-[#F2F7FF] absolute right-3 top-1/2 -translate-y-1/2" />
                  )}
                </div>
              </div>

              {/* Existing account toggle */}
              <div className="flex items-center gap-3 p-4 bg-[#132A42]/40 rounded-lg border border-[#445E77]/60">
                <input
                  type="checkbox"
                  id="existingAccount"
                  checked={existingAccount}
                  onChange={(e) => setExistingAccount(e.target.checked)}
                  className="w-4 h-4 rounded accent-[#0C55C0]"
                />
                <label htmlFor="existingAccount" className="text-sm text-[#BDD0E2] cursor-pointer">
                  I Already Have A Smarter.Poker Account With This Email
                </label>
              </div>

              {!existingAccount && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label htmlFor="reg-password" className="block text-sm text-[#BDD0E2] mb-1.5">
                      Create Password *
                    </label>
                    <div className="relative">
                      <input
                        id="reg-password"
                        type={showPassword ? 'text' : 'password'}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        className={inputClass}
                        style={{ paddingRight: '40px' }}
                        placeholder="Min 8 Characters"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword(!showPassword)}
                        aria-label={showPassword ? 'Hide Password' : 'Show Password'}
                        className="absolute right-0 top-1/2 -translate-y-1/2 h-11 w-11 inline-grid place-items-center text-[#9FB3C8] hover:text-[#F2F7FF]"
                      >
                        {showPassword ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
                      </button>
                    </div>
                    <PasswordStrength password={password} />
                  </div>
                  <div>
                    <label htmlFor="reg-confirm-password" className="block text-sm text-[#BDD0E2] mb-1.5">
                      Confirm Password *
                    </label>
                    <input
                      id="reg-confirm-password"
                      type={showPassword ? 'text' : 'password'}
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      className={inputClass}
                      placeholder="Re-Enter Password"
                    />
                  </div>
                </div>
              )}

              {/* Promo Code */}
              <div className="border-t border-[#445E77] pt-5 mt-5">
                <label htmlFor="reg-promo" className="block text-sm text-[#BDD0E2] mb-1.5">
                  Promo Code (Optional)
                </label>
                <div className="flex flex-col sm:flex-row gap-3">
                  <div className="relative flex-1">
                    <input
                      id="reg-promo"
                      type="text"
                      value={promoCode}
                      onChange={(e) => {
                        setPromoCode(e.target.value);
                        setPromoStatus(null);
                        setPromoMessage('');
                      }}
                      className={inputClass}
                      placeholder="Enter Promo Code"
                    />
                  </div>
                  <SatinButton variant="primary"
                    type="button"
                    onClick={() => validatePromoCode(promoCode)}
                    disabled={!promoCode.trim() || promoStatus === 'checking'}
                    className="px-5 py-3 hover:bg-[#0A4AA8] text-white rounded-lg font-semibold text-sm disabled:opacity-40 transition-colors"
                  >
                    {promoStatus === 'checking' ? 'Checking...' : 'Apply Promo'}
                  </SatinButton>
                </div>
                {promoMessage && (
                  <p className={`text-sm mt-2 ${promoStatus === 'valid' ? 'text-[#F2F7FF]' : 'text-[#EF4444]'}`}>
                    {promoMessage}
                  </p>
                )}
              </div>
            </div>
          )}

          {/* Step 2: Venue / Home Game Details */}
          {step === 2 && (
            <div className="space-y-4 animate-step">
              <h2 tabIndex={-1} className="text-xl font-bold text-[#F2F7FF]">
                {isHomeGameFlow ? 'Home Game Details' : 'Venue Details'}
              </h2>
              <p className="text-sm text-[#9FB3C8]">
                {isHomeGameFlow
                  ? 'Tell Us About Your Home Game. Only Name, City, And State Are Required.'
                  : 'Tell Us About Your Poker Room. Street Address Is Optional For Home Games And Charity Events.'}
              </p>

              {invited && (
                <section className="bg-[#132A42] border border-[#5A7590] rounded-lg p-4 space-y-2 break-words">
                  <h3 className="font-semibold">Poker Near Me · {setup.listing.name}</h3>
                  <p>{[setup.listing.game, setup.listing.stakes, setup.listing.frequency].filter(Boolean).join(' · ')}</p>
                  <p className="text-sm text-[#BDD0E2]">Signed In As {ownerName} ({ownerEmail}). Review The Details Below Before Linking This Account.</p>
                  <p className="text-sm">{isHomeGameFlow
                    ? 'Share Only A Public Game Name, City And State. Leave Private Addresses Out Of The Listing.'
                    : 'Use Only Business Details You Want Players To See On The Public Listing.'}</p>
                </section>
              )}
              {!invited && (linkedVenueId || linkedVenueMeta) && (
                <div
                  data-testid="register-claim-listing-banner"
                  className="rounded-xl p-3.5 border border-[#1054AE]/50 bg-[#0A1829] space-y-2"
                >
                  {linkedVenueMeta?.notFound ? (
                    <p className="text-sm text-[#FCA5A5] font-medium">
                      That Poker Near Me Listing Was Not Found. Enter Your Venue Details Below To Create A New Listing.
                    </p>
                  ) : linkedVenueMeta?.ineligible ? (
                    <p className="text-sm text-[#FCA5A5] font-medium">
                      This Poker Near Me Listing ({linkedVenueMeta.name || `#${linkedVenueMeta.id}`}) Is Inactive Or Merged And Cannot Be Claimed. Enter Your Venue Details Below To Register A New Listing.
                    </p>
                  ) : (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <p className="text-xs font-semibold text-[#BDD0E2]">
                            Claiming Existing Poker Near Me Listing
                          </p>
                          <p className="text-sm font-bold text-[#F2F7FF]">
                            {linkedVenueMeta?.name || clubInfo.name || `Venue #${linkedVenueId}`}
                            {linkedVenueMeta?.city || linkedVenueMeta?.state
                              ? ` · ${[linkedVenueMeta.city, linkedVenueMeta.state].filter(Boolean).join(', ')}`
                              : ''}
                          </p>
                        </div>
                        <SatinButton
                          type="button"
                          variant="secondary"
                          size="sm"
                          onClick={() => {
                            userEditedClubFieldsRef.current.clear();
                            setLinkedVenueId(null);
                            setLinkedVenueMeta(null);
                            setClubInfo((prev) => ({
                              ...prev,
                              name: '',
                              address: '',
                              city: '',
                              state: '',
                              zip: '',
                              phone: '',
                              website: '',
                              tables: '',
                            }));
                          }}
                          className="min-h-[44px] px-3 text-xs font-semibold"
                        >
                          Register A Different Venue Instead
                        </SatinButton>
                      </div>
                      {linkedVenueMeta?.alreadyClaimed && (
                        <p className="text-xs text-[#FCA5A5]">
                          This Room Is Already Managed On Club Commander. Sign In With The Room Owner Account Or Register A Different Venue Instead.
                        </p>
                      )}
                    </>
                  )}
                </div>
              )}

              <div>
                <label htmlFor="reg-club-name" className="block text-sm text-[#BDD0E2] mb-1.5">
                  {isHomeGameFlow ? 'Home Game Name *' : 'Club / Venue Name *'}
                </label>
                <div className="relative">
                  <input
                    id="reg-club-name"
                    type="text"
                    name="name"
                    value={clubInfo.name}
                    onChange={handleClubInfoChange}
                    className={inputClass}
                    placeholder={isHomeGameFlow ? 'Saturday Night Holdem' : 'Enter Your Venue Name'}
                    style={{ paddingRight: '40px' }}
                  />
                  {clubInfo.name.trim().length >= 2 && (
                    <Check className="w-5 h-5 text-[#F2F7FF] absolute right-3 top-1/2 -translate-y-1/2" />
                  )}
                </div>
              </div>

              {!(invited && isHomeGameFlow) && <div>
                <label className="block text-sm text-[#BDD0E2] mb-1.5">
                  Search Address Or City {(isAddressRequired || isHomeGameFlow) ? '*' : '(Optional)'}
                </label>
                <PhotonAutocomplete
                  onPlaceSelected={handlePlaceSelected}
                  defaultValue={clubInfo.address || clubInfo.city}
                  onChange={(e) => {
                    userEditedClubFieldsRef.current.add('address');
                    setClubInfo((prev) => ({ ...prev, address: e.target.value }));
                  }}
                  placeholder="Start Typing Your Address Or City..."
                  className={inputClass}
                  style={{ position: 'relative', width: '100%', zIndex: 20 }}
                />
              </div>}

              {/* Explicit City / State / Zip inputs so users can always edit or enter directly */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label htmlFor="reg-city" className="block text-sm text-[#BDD0E2] mb-1.5">
                    City {(isAddressRequired || isHomeGameFlow) ? '*' : ''}
                  </label>
                  <input
                    id="reg-city"
                    type="text"
                    name="city"
                    value={clubInfo.city}
                    onChange={handleClubInfoChange}
                    className={inputClass}
                    placeholder="City"
                  />
                </div>
                <div>
                  <label htmlFor="reg-state" className="block text-sm text-[#BDD0E2] mb-1.5">
                    State {(isAddressRequired || isHomeGameFlow) ? '*' : ''}
                  </label>
                  <select
                    id="reg-state"
                    name="state"
                    value={clubInfo.state}
                    onChange={handleClubInfoChange}
                    className={inputClass}
                  >
                    <option value="">Select State</option>
                    {US_STATES.map((st) => (
                      <option key={st} value={st}>{st}</option>
                    ))}
                  </select>
                </div>
                {!(invited && isHomeGameFlow) && <div>
                  <label htmlFor="reg-zip" className="block text-sm text-[#BDD0E2] mb-1.5">
                    ZIP Code {isAddressRequired ? '*' : ''}
                  </label>
                  <input
                    id="reg-zip"
                    type="text"
                    name="zip"
                    value={clubInfo.zip}
                    onChange={handleClubInfoChange}
                    className={inputClass}
                    placeholder="ZIP"
                  />
                </div>}
              </div>

              {!isHomeGameFlow && (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label htmlFor="reg-club-phone" className="block text-sm text-[#BDD0E2] mb-1.5">
                        Venue Phone
                      </label>
                      <input
                        id="reg-club-phone"
                        type="tel"
                        name="phone"
                        value={clubInfo.phone}
                        onChange={handleClubInfoChange}
                        className={inputClass}
                        placeholder="If Different From Your Phone"
                      />
                    </div>
                    <div>
                      <label htmlFor="reg-club-website" className="block text-sm text-[#BDD0E2] mb-1.5">
                        Website
                      </label>
                      <input
                        id="reg-club-website"
                        type="url"
                        name="website"
                        value={clubInfo.website}
                        onChange={handleClubInfoChange}
                        className={inputClass}
                        placeholder="https://yourpokerroom.com"
                      />
                    </div>
                  </div>
                  <div>
                    <label htmlFor="reg-tables" className="block text-sm text-[#BDD0E2] mb-1.5">
                      Number Of Tables
                    </label>
                    <input
                      id="reg-tables"
                      type="number"
                      min="1"
                      max="200"
                      name="tables"
                      value={clubInfo.tables}
                      onChange={handleClubInfoChange}
                      className={inputClass}
                      placeholder="10"
                    />
                  </div>
                </>
              )}

              <div>
                <label className="block text-sm text-[#BDD0E2] mb-2">Games Offered</label>
                <div className="flex flex-wrap gap-2">
                  {GAMES_LIST.map((game) => (
                    <SatinButton variant={clubInfo.gamesOffered.includes(game) ? 'primary' : 'secondary'}
                      key={game}
                      type="button"
                      onClick={() => handleGameToggle(game)}
                      className={`px-4 py-2 rounded-full text-sm font-medium transition-colors ${
                        clubInfo.gamesOffered.includes(game)
                          ? 'text-white'
                          : 'text-[#BDD0E2] hover:bg-[#1B3753]'
                      }`}
                    >
                      {game}
                    </SatinButton>
                  ))}
                </div>
              </div>

              {!isHomeGameFlow && carrySetupDetected && (
                <div
                  data-testid="register-carry-setup-card"
                  className="rounded-xl border border-[#1054AE]/70 bg-[#040D18]/80 p-4"
                >
                  <label
                    htmlFor="reg-preload-tested-setup"
                    className="flex items-start gap-3 cursor-pointer"
                  >
                    <input
                      id="reg-preload-tested-setup"
                      type="checkbox"
                      checked={preloadTestedTemplates}
                      onChange={(e) => setPreloadTestedTemplates(e.target.checked)}
                      data-testid="register-carry-setup-checkbox"
                      className="mt-1 w-4 h-4 rounded accent-[#0C55C0]"
                    />
                    <div className="min-w-0">
                      <span className="block text-sm font-bold text-[#F2F7FF]">
                        Pre-Load My Room With Tested Cash Stakes &amp; Tournament Blind Templates
                      </span>
                      <span className="block text-xs text-[#BDD0E2] mt-1">
                        {testedStakesSummary || DEFAULT_JAQK_TESTED_STAKES_SUMMARY}
                      </span>
                    </div>
                  </label>
                </div>
              )}

              {/* Room Default Appearance Preference (Live Preview) */}
              <div className="pt-2">
                <label className="block text-sm text-[#BDD0E2] mb-1">Default Room Appearance</label>
                <p className="text-xs text-[#9FB3C8] mb-3">
                  Choose Your Room&apos;s Starting Theme. Staff Can Switch Anytime From The Menu Or Settings.
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3" role="radiogroup" aria-label="Default Room Appearance">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={clubInfo.defaultTheme !== 'light'}
                    data-register-theme-card="dark"
                    onClick={() => handleSelectRegistrationTheme('dark')}
                    className={`p-3.5 rounded-xl border-2 text-left transition-all ${
                      clubInfo.defaultTheme !== 'light'
                        ? 'border-[#1054AE] ring-2 ring-[#1054AE]/30'
                        : 'border-[#445E77] hover:border-[#5A7590]'
                    }`}
                  >
                    <div
                      data-dark-surface=""
                      className="rounded-lg p-2.5 mb-2.5 border border-[#46627D]"
                      style={{ background: '#040D18' }}
                    >
                      <div className="flex items-center justify-between mb-2">
                        <span className="inline-block h-2 w-14 rounded-full" style={{ background: '#1054AE' }} />
                        <span className="inline-block h-2 w-6 rounded-full" style={{ background: '#46627D' }} />
                      </div>
                      <div className="grid grid-cols-3 gap-1.5">
                        <span className="h-5 rounded border border-[#35506B]" style={{ background: '#0A1829' }} />
                        <span className="h-5 rounded border border-[#35506B]" style={{ background: '#0A1829' }} />
                        <span className="h-5 rounded border border-[#1054AE]" style={{ background: '#1054AE' }} />
                      </div>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-sm font-bold text-[#F2F7FF]">
                        <Moon className="w-4 h-4 shrink-0" aria-hidden="true" />
                        Dark Mode (Default)
                      </span>
                      {clubInfo.defaultTheme !== 'light' && (
                        <Check className="w-4 h-4 text-[#1054AE] shrink-0" aria-hidden="true" />
                      )}
                    </div>
                    <p className="text-xs text-[#9FB3C8] mt-1">Low-Glare Navy Satin For Dim Card Rooms &amp; Night Shifts.</p>
                  </button>

                  <button
                    type="button"
                    role="radio"
                    aria-checked={clubInfo.defaultTheme === 'light'}
                    data-register-theme-card="light"
                    onClick={() => handleSelectRegistrationTheme('light')}
                    className={`p-3.5 rounded-xl border-2 text-left transition-all ${
                      clubInfo.defaultTheme === 'light'
                        ? 'border-[#1054AE] ring-2 ring-[#1054AE]/30'
                        : 'border-[#445E77] hover:border-[#5A7590]'
                    }`}
                  >
                    <div
                      className="rounded-lg p-2.5 mb-2.5 border"
                      style={{ background: '#E4ECF5', borderColor: '#B4C7DA' }}
                    >
                      <div className="flex items-center justify-between mb-2">
                        <span className="inline-block h-2 w-14 rounded-full" style={{ background: '#1054AE' }} />
                        <span className="inline-block h-2 w-6 rounded-full" style={{ background: '#8EA7C0' }} />
                      </div>
                      <div className="grid grid-cols-3 gap-1.5">
                        <span className="h-5 rounded border" style={{ background: '#F7FAFD', borderColor: '#B4C7DA' }} />
                        <span className="h-5 rounded border" style={{ background: '#F7FAFD', borderColor: '#B4C7DA' }} />
                        <span className="h-5 rounded border" style={{ background: '#1054AE', borderColor: '#1054AE' }} />
                      </div>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-sm font-bold text-[#F2F7FF]">
                        <Sun className="w-4 h-4 shrink-0" aria-hidden="true" />
                        Light Mode
                      </span>
                      {clubInfo.defaultTheme === 'light' && (
                        <Check className="w-4 h-4 text-[#1054AE] shrink-0" aria-hidden="true" />
                      )}
                    </div>
                    <p className="text-xs text-[#9FB3C8] mt-1">Crisp Brushed Silver For Bright Lobbies &amp; Daytime Desks.</p>
                  </button>
                </div>
              </div>

              {!isHomeGameFlow && <>
              {/* Optional Earned Venue Rewards Program Setup */}
              <div className="pt-4 border-t border-[#445E77]/70 space-y-3">
                <div>
                  <label className="block text-sm font-semibold text-[#F2F7FF] mb-1">
                    Would You Like An Earned Venue Rewards Program?
                  </label>
                  <p className="text-xs text-[#9FB3C8]">
                    Optional. Players Earn Points And Tiers From Tracked Play. Earned Venue Rewards Stay Hidden On Your Membership Plans Page Until You Set Them Up.
                  </p>
                </div>
                <div
                  className="grid grid-cols-1 sm:grid-cols-2 gap-3"
                  role="radiogroup"
                  aria-label="Earned Venue Rewards Program"
                >
                  <button
                    type="button"
                    role="radio"
                    aria-checked={!wantRewards}
                    data-register-rewards-choice="no"
                    onClick={() => setWantRewards(false)}
                    className={`p-3.5 rounded-xl border-2 text-left transition-all ${
                      !wantRewards
                        ? 'border-[#1054AE] ring-2 ring-[#1054AE]/30'
                        : 'border-[#445E77] hover:border-[#5A7590]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-bold text-[#F2F7FF]">No, Keep Hidden For Now</span>
                      {!wantRewards && <Check className="w-4 h-4 text-[#1054AE] shrink-0" aria-hidden="true" />}
                    </div>
                    <p className="text-xs text-[#9FB3C8] mt-1">
                      Leave Earned Rewards Off And Hidden. You Can Set Up A Program Anytime Later In Settings.
                    </p>
                  </button>

                  <button
                    type="button"
                    role="radio"
                    aria-checked={wantRewards}
                    data-register-rewards-choice="yes"
                    onClick={() => setWantRewards(true)}
                    className={`p-3.5 rounded-xl border-2 text-left transition-all ${
                      wantRewards
                        ? 'border-[#1054AE] ring-2 ring-[#1054AE]/30'
                        : 'border-[#445E77] hover:border-[#5A7590]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-sm font-bold text-[#F2F7FF]">
                        <Award className="w-4 h-4 shrink-0" aria-hidden="true" />
                        Yes, Set Up Earned Rewards
                      </span>
                      {wantRewards && <Check className="w-4 h-4 text-[#1054AE] shrink-0" aria-hidden="true" />}
                    </div>
                    <p className="text-xs text-[#9FB3C8] mt-1">
                      Pick From 5 Pre-Made Templates And Customize Every Tier Name, Rate, Threshold, And Perk.
                    </p>
                  </button>
                </div>

                {wantRewards && (
                  <div className="p-4 rounded-xl border border-[#445E77] bg-[#040D18]/70 space-y-3">
                    <RewardProgramCustomizer
                      rules={rewardsDraft}
                      onChange={setRewardsDraft}
                      showEnableToggle={false}
                    />
                  </div>
                )}
              </div>

              {/* Optional Paid Membership Plans Setup */}
              <div className="pt-4 border-t border-[#445E77]/70 space-y-3">
                <div>
                  <label className="block text-sm font-semibold text-[#F2F7FF] mb-1">
                    Will Your Room Offer Paid Access Memberships?
                  </label>
                  <p className="text-xs text-[#9FB3C8]">
                    Club Rooms Typically Sell Daily, Weekly, Monthly, And Yearly Passes. Home Games And Charity Rooms Can Keep Paid Memberships Off And Enable Them Anytime Later.
                  </p>
                </div>
                <div
                  className="grid grid-cols-1 sm:grid-cols-2 gap-3"
                  role="radiogroup"
                  aria-label="Paid Membership Plans Option"
                >
                  <button
                    type="button"
                    role="radio"
                    aria-checked={!paidMembershipsEnabled}
                    data-register-paid-plans-choice="no"
                    onClick={() => { setPaidMembershipsTouched(true); setPaidMembershipsEnabled(false); }}
                    className={`p-3.5 rounded-xl border-2 text-left transition-all ${
                      !paidMembershipsEnabled
                        ? 'border-[#1054AE] ring-2 ring-[#1054AE]/30'
                        : 'border-[#445E77] hover:border-[#5A7590]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-bold text-[#F2F7FF]">No Paid Memberships</span>
                      {!paidMembershipsEnabled && <Check className="w-4 h-4 text-[#1054AE] shrink-0" aria-hidden="true" />}
                    </div>
                    <p className="text-xs text-[#9FB3C8] mt-1">
                      Skip Paid Membership Passes For Now. Ideal For Free Home Games And Charity Events.
                    </p>
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={paidMembershipsEnabled}
                    data-register-paid-plans-choice="yes"
                    onClick={() => { setPaidMembershipsTouched(true); setPaidMembershipsEnabled(true); }}
                    className={`p-3.5 rounded-xl border-2 text-left transition-all ${
                      paidMembershipsEnabled
                        ? 'border-[#1054AE] ring-2 ring-[#1054AE]/30'
                        : 'border-[#445E77] hover:border-[#5A7590]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-bold text-[#F2F7FF]">Yes, Set Starting Plan Prices</span>
                      {paidMembershipsEnabled && <Check className="w-4 h-4 text-[#1054AE] shrink-0" aria-hidden="true" />}
                    </div>
                    <p className="text-xs text-[#9FB3C8] mt-1">
                      Pre-Seed Your Daily, Weekly, Monthly ($30 Default), And Yearly Passes Ready On Day One.
                    </p>
                  </button>
                </div>

                {paidMembershipsEnabled && (
                  <div className="p-4 rounded-xl border border-[#445E77] bg-[#040D18]/70 grid grid-cols-2 sm:grid-cols-4 gap-3">
                    {[
                      { key: 'daily', label: 'Daily ($)' },
                      { key: 'weekly', label: 'Weekly ($)' },
                      { key: 'monthly', label: 'Monthly ($)' },
                      { key: 'yearly', label: 'Yearly ($)' },
                    ].map(({ key, label }) => (
                      <label key={key} className="block text-xs text-[#BDD0E2]">
                        {label}
                        <input
                          type="number"
                          min="0"
                          max="1000000"
                          step="0.01"
                          value={planPrices[key]}
                          onChange={(e) => setPlanPrices((prev) => ({ ...prev, [key]: e.target.value }))}
                          className="mt-1 w-full rounded-md border border-[#445E77] bg-[#0A1829] px-3 py-2 text-sm text-white"
                        />
                      </label>
                    ))}
                  </div>
                )}
              </div>

              </>}
              {/* Inline Terms + Plan Summary when ?tier= locks the plan (Step 3 skipped) */}
              {lockedTier && (
                <div className="border-t border-[#445E77] pt-5 mt-5 space-y-4">
                  <div className="p-4 bg-[#1054AE]/10 border border-[#1054AE]/30 rounded-xl text-[#F2F7FF] text-sm">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <div className="font-semibold mb-1">
                          {TIERS[lockedTier].name} Tier - {displayTierTrialTagline(lockedTier)}
                        </div>
                        <div className="text-[#BDD0E2] text-xs">
                          {COMMANDER_FREE_MODE
                            ? 'All Commander Features Are Free While In Beta. No Credit Card Required.'
                            : tierIsFree(lockedTier) ? 'Home Games Are Free. No Trial And Nothing To Cancel.' : 'Your Card Is Entered Securely With Stripe Once Your Account Is Created. Cancel Anytime.'}
                        </div>
                      </div>
                      <div className="text-right whitespace-nowrap">
                        <span className="text-2xl font-bold">{displayTierPrice(lockedTier)}</span>
                        {!COMMANDER_FREE_MODE && !tierIsFree(lockedTier) && (
                          <span className="text-[#9FB3C8] text-xs"> /Mo After The First Month</span>
                        )}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-start gap-3">
                    <input
                      type="checkbox"
                      id="terms-inline"
                      checked={agreedToTerms}
                      onChange={(e) => setAgreedToTerms(e.target.checked)}
                      className="mt-1 w-4 h-4 rounded accent-[#0C55C0]"
                    />
                    <label htmlFor="terms-inline" className="text-sm text-[#BDD0E2] cursor-pointer">
                      I Agree To The{' '}
                      <a
                        href="https://smarter.poker/terms"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-[#F2F7FF] hover:underline"
                      >
                        Terms
                      </a>{' '}
                      And{' '}
                      <a
                        href="https://smarter.poker/privacy"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-[#F2F7FF] hover:underline"
                      >
                        Privacy Policy
                      </a>
                    </label>
                  </div>
                  <div className="flex items-start gap-3">
                    <input
                      type="checkbox"
                      id="dpa-inline"
                      checked={agreedToDpa}
                      onChange={(e) => setAgreedToDpa(e.target.checked)}
                      className="mt-1 w-4 h-4 rounded accent-[#0C55C0]"
                    />
                    <label htmlFor="dpa-inline" className="text-sm text-[#BDD0E2] cursor-pointer">
                      I Accept The B2B Operator SaaS &amp; Data Processing Agreement (DPA v2026-12-25), Confirm TCPA Opt-In Consent For Player SMS Alerts, And Acknowledge Venue Custody Responsibility For Scanned Government ID Records.
                    </label>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Step 3: Select Plan */}
          {step === 3 && !lockedTier && (
            <div className="space-y-6 animate-step">
              <h2 tabIndex={-1} className="text-xl font-bold text-[#F2F7FF]">Select Your Plan</h2>
              <div className="grid gap-4">
                {Object.entries(TIERS).map(([key, tier]) => (
                  <SatinButton variant={selectedTier === key ? 'primary' : 'secondary'}
                    key={key}
                    type="button"
                    onClick={() => {
                      userSelectedTierRef.current = true;
                      setSelectedTier(key);
                    }}
                    className={`relative p-5 rounded-xl border-2 text-left transition-colors ${
                      selectedTier === key
                        ? 'border-[#1054AE]'
                        : 'border-[#445E77] hover:border-[#5A7590]'
                    }`}
                  >
                    {tier.popular && (
                      <span className="absolute -top-3 left-4 px-3 py-1 bg-[#0C55C0] text-white text-xs font-semibold rounded-full">
                        Most Popular
                      </span>
                    )}
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-center gap-3">
                        <div
                          className={`w-5 h-5 rounded-full border-2 flex items-center justify-center ${
                            selectedTier === key ? 'border-[#1054AE] bg-[#0C55C0]' : 'border-[#9FB3C8]'
                          }`}
                        >
                          {selectedTier === key && <Check className="w-3 h-3 text-white" />}
                        </div>
                        <div>
                          <div className="font-semibold text-[#F2F7FF]">{tier.name}</div>
                          <div className="text-sm text-[#BDD0E2]">
                            {tier.tables} Tables, {tier.staff} Staff
                          </div>
                        </div>
                      </div>
                      <div className="text-right">
                        <span className="text-2xl font-bold text-[#F2F7FF]">{displayTierPrice(key)}</span>
                        <span className="text-[#9FB3C8]">{displayTierPeriod(key)}</span>
                      </div>
                    </div>
                  </SatinButton>
                ))}
              </div>
              <div className="p-4 bg-[#1054AE]/10 border border-[#1054AE]/30 rounded-xl text-center text-[#F2F7FF] text-sm">
                <span className="font-semibold">{displayTierTrialTagline(selectedTier)}</span> - {COMMANDER_FREE_MODE ? COMMANDER_FREE_SUBTEXT : tierIsFree(selectedTier) ? 'Home Games Are Free. No Trial And Nothing To Cancel.' : 'Card Payment Through Stripe. Cancel Anytime.'}
              </div>
              <div className="flex items-start gap-3">
                <input
                  type="checkbox"
                  id="terms"
                  checked={agreedToTerms}
                  onChange={(e) => setAgreedToTerms(e.target.checked)}
                  className="mt-1 w-4 h-4 rounded accent-[#0C55C0]"
                />
                <label htmlFor="terms" className="text-sm text-[#BDD0E2] cursor-pointer">
                  I Agree To The{' '}
                  <a
                    href="https://smarter.poker/terms"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-[#F2F7FF] hover:underline"
                  >
                    Terms
                  </a>{' '}
                  And{' '}
                  <a
                    href="https://smarter.poker/privacy"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-[#F2F7FF] hover:underline"
                  >
                    Privacy Policy
                  </a>
                </label>
              </div>
              <div className="flex items-start gap-3">
                <input
                  type="checkbox"
                  id="dpa-agreement"
                  checked={agreedToDpa}
                  onChange={(e) => setAgreedToDpa(e.target.checked)}
                  className="mt-1 w-4 h-4 rounded accent-[#0C55C0]"
                />
                <label htmlFor="dpa-agreement" className="text-sm text-[#BDD0E2] cursor-pointer">
                  I Accept The B2B Operator SaaS &amp; Data Processing Agreement (DPA v2026-12-25), Confirm TCPA Opt-In Consent For Player SMS Alerts, And Acknowledge Venue Custody Responsibility For Scanned Government ID Records.
                </label>
              </div>
            </div>
          )}

          {/* Step 4: Complete + 5-Minute Setup Checklist */}
          {step === 4 && (
            <div className="text-center space-y-6 animate-step">
              <div className="w-20 h-20 bg-[#0C55C0] rounded-full flex items-center justify-center mx-auto text-white">
                <Check className="w-10 h-10" />
              </div>
              <h2 tabIndex={-1} className="text-2xl font-bold text-[#F2F7FF]">
                {isHomeGameFlow ? 'You Are All Set!' : 'Welcome To Club Commander!'}
              </h2>
              <p className="text-[#BDD0E2]">
                {invited ? 'This Listing Is Linked To Your Smarter.Poker Account.' : isHomeGameFlow
                  ? 'Your Home Games Host Account Is Active. Create Your First Home Game Next.'
                  : (COMMANDER_FREE_MODE
                    ? `Your Account Has Been Created. ${COMMANDER_FREE_TAGLINE} - All Features Unlocked.`
                    : 'Your Account Has Been Created. One Step Left: Start Your Plan For $1.')}
              </p>

              <div className="bg-[#0C55C0]/10 border border-[#1054AE]/30 rounded-xl p-4 text-left">
                <p className="text-sm text-[#BDD0E2] mb-1">Login Email</p>
                <p className="text-[#F2F7FF] font-semibold">{ownerEmail}</p>
                <p className="text-xs text-[#9FB3C8] mt-2">
                  {existingAccount
                    ? 'Sign In Using Google Or Your Existing Smarter.Poker Password.'
                    : 'Use This Email And Your Password To Sign In At The Login Page.'}
                </p>
              </div>

              {registrationResult && !isHomeGameFlow && (
                <div className="bg-[#132A42] rounded-xl p-5 text-left space-y-2">
                  <div className="flex justify-between">
                    <span className="text-[#9FB3C8]">Venue ID</span>
                    <span className="text-[#F2F7FF] font-mono">{registrationResult.venueId}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[#9FB3C8]">Plan</span>
                    <span className="text-[#F2F7FF]">
                      {TIERS[selectedTier]?.name || selectedTier}{' '}
                      {`(${displayTierTrialTagline(selectedTier)})`}
                    </span>
                  </div>
                  <div className="flex justify-between gap-3">
                    <span className="text-[#9FB3C8]">Earned Rewards</span>
                    <span className="text-[#F2F7FF] text-right">
                      {wantRewards
                        ? `${rewardsDraft.program_name || 'Earned Venue Rewards'} (Enabled)`
                        : 'Hidden Until Set Up In Settings'}
                    </span>
                  </div>
                  <div className="flex justify-between gap-3">
                    <span className="text-[#9FB3C8]">Paid Memberships</span>
                    <span className="text-[#F2F7FF] text-right">
                      {paidMembershipsEnabled
                        ? `Enabled ($${String(planPrices.daily ?? '').trim() || DEFAULT_MEMBERSHIP_PLAN_PRICES.daily} / $${String(planPrices.weekly ?? '').trim() || DEFAULT_MEMBERSHIP_PLAN_PRICES.weekly} / $${String(planPrices.monthly ?? '').trim() || DEFAULT_MEMBERSHIP_PLAN_PRICES.monthly} / $${String(planPrices.yearly ?? '').trim() || DEFAULT_MEMBERSHIP_PLAN_PRICES.yearly})`
                        : 'Off (Free Room Access)'}
                    </span>
                  </div>
                </div>
              )}

              {/* Post-Signup 5-Minute Room Setup Checklist */}
              {!isHomeGameFlow && (
                <div className="bg-[#040D18] border border-[#445E77] rounded-xl p-4 text-left space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <ShieldCheck className="w-4 h-4 text-[#F2F7FF]" />
                      <h3 className="text-sm font-semibold text-[#F2F7FF]">5-Minute Room Setup Checklist</h3>
                    </div>
                    {registrationResult?.venueId && (
                      <a
                        href={`https://smarter.poker/hub/venues/${encodeURIComponent(String(registrationResult.venueId))}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-xs font-semibold text-[#BDD0E2] hover:text-[#F2F7FF] underline"
                      >
                        Preview Poker Near Me Listing
                      </a>
                    )}
                  </div>
                  <ol className="space-y-2 text-xs text-[#BDD0E2]">
                    {SETUP_CHECKLIST.map((item, idx) => (
                      <li key={item.href} className="flex items-center gap-2.5">
                        <span className="w-5 h-5 rounded-full bg-[#132A42] text-[#F2F7FF] font-semibold flex items-center justify-center shrink-0">
                          {idx + 1}
                        </span>
                        <span>{item.label}</span>
                      </li>
                    ))}
                  </ol>
                </div>
              )}

              {registrationResult?.checkoutUrl && (
                <a
                  href={registrationResult.checkoutUrl}
                  className="block w-full py-4 bg-[#0C55C0] hover:bg-[#0C55C0] text-white rounded-xl font-semibold text-lg text-center transition-colors"
                >
                  Pay $1 And Start Your {TIERS[selectedTier]?.name || ''} Plan
                </a>
              )}
              {registrationResult?.checkoutUrl && (
                <p className="text-xs text-[#9FB3C8]">
                  Payment Is Taken Securely By Stripe. After The First Month, {displayTierPrice(selectedTier)}/Month. Cancel Anytime From Settings, Plan &amp; Billing.
                </p>
              )}

              <SatinButton variant={registrationResult?.checkoutUrl ? 'secondary' : 'primary'}
                type="button"
                onClick={handleCompletionCta}
                disabled={loading}
                className={`w-full py-4 ${registrationResult?.checkoutUrl ? 'border border-[#445E77] hover:bg-[#1B3654]' : 'hover:bg-[#0A4AA8]'} text-white rounded-xl font-semibold text-lg transition-colors`}
              >
                {invited ? 'Open Club Commander' : queryReturn
                  ? (isHomeGameFlow ? 'Continue To Create Your Home Game' : 'Continue')
                  : 'Sign In To Dashboard'}
              </SatinButton>
            </div>
          )}

          {/* Navigation Buttons */}
          {step === 1 && (
            <div className="flex justify-end mt-8">
              <SatinButton variant="primary"
                type="button"
                onClick={nextStep}
                disabled={isVerifyingPhone}
                className="px-8 py-3 hover:bg-[#0A4AA8] text-white rounded-lg font-semibold flex items-center gap-2 disabled:opacity-50 transition-colors"
              >
                {isVerifyingPhone && <Loader2 className="w-4 h-4 animate-spin" />}
                {isHomeGameFlow ? 'Continue To Home Game Details' : 'Continue To Venue Details'}
              </SatinButton>
            </div>
          )}
          {step === 2 && (
            <div className="flex justify-between mt-8">
              {!invited && <SatinButton variant="secondary"
                type="button"
                onClick={prevStep}
                className="px-6 py-3 rounded-lg text-[#F2F7FF] hover:bg-[#1B3753] transition-colors"
              >
                Back
              </SatinButton>}
              <SatinButton variant="primary"
                type="button"
                onClick={nextStep}
                disabled={loading || (lockedTier && (!agreedToTerms || !agreedToDpa))}
                className="px-8 py-3 hover:bg-[#0A4AA8] text-white rounded-lg font-semibold disabled:opacity-50 flex items-center gap-2 transition-colors"
              >
                {loading && <Loader2 className="w-4 h-4 animate-spin" />}
                {invited ? (loading ? 'Linking...' : 'Link My Account') : lockedTier
                  ? (loading ? 'Creating...' : (isHomeGameFlow ? 'Create My Home Games Host Account' : 'Create Account'))
                  : 'Continue To Plan Selection'}
              </SatinButton>
            </div>
          )}
          {step === 3 && !lockedTier && (
            <div className="flex justify-between mt-8">
              <SatinButton variant="secondary"
                type="button"
                onClick={prevStep}
                className="px-6 py-3 rounded-lg text-[#F2F7FF] hover:bg-[#1B3753] transition-colors"
              >
                Back
              </SatinButton>
              <SatinButton variant="primary"
                type="button"
                onClick={handleSubmit}
                disabled={loading || !agreedToTerms || !agreedToDpa}
                className="px-8 py-3 hover:bg-[#0A4AA8] text-white rounded-lg font-semibold disabled:opacity-50 flex items-center gap-2 transition-colors"
              >
                {loading && <Loader2 className="w-4 h-4 animate-spin" />}
                {loading
                  ? 'Creating...'
                  : (COMMANDER_FREE_MODE ? 'Create Free Account' : 'Create Account')}
              </SatinButton>
            </div>
          )}
        </div>

        {/* Already have account link */}
        <div className="text-center mt-6">
          <Link href="/commander/login" className="text-[#BDD0E2] hover:text-[#F2F7FF]">
            Already Have A Club Commander Account? <span className="text-[#F2F7FF]">Sign In</span>
          </Link>
        </div>

        <p className="text-center text-[#9FB3C8] text-xs mt-6">Powered By SMARTER.POKER</p>
      </div>

      {/* Phone Verification Modal */}
      <SatinDialog
        id="register-phone-verify"
        open={Boolean(step === 1 && phoneVerificationHash && !phoneVerified)}
        onDismiss={() => {
          if (!isVerifyingPhone) prevStep();
        }}
        disableEscape={isVerifyingPhone}
        labelledBy="registration-phone-title"
        sheetClassName="w-full max-w-md p-6 sm:p-8 text-center"
      >
        <h2 id="registration-phone-title" className="text-xl font-bold text-[#F2F7FF] mb-2">Verify Phone Number</h2>
        <p className="text-sm text-[#BDD0E2] mb-5">
          We Sent A 6-Digit Code To <strong className="text-white">{ownerPhone}</strong>.
        </p>
        <input
          type="text"
          inputMode="numeric"
          value={phoneVerificationCode}
          onChange={(e) => setPhoneVerificationCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
          placeholder="000000"
          maxLength={6}
          className="w-full px-4 py-3 bg-[#040D18] border border-[#445E77] rounded-lg text-white text-2xl text-center tracking-[0.5em] font-mono mb-4 focus:outline-none focus:border-[#1054AE]"
        />
        {smsNotice && (
          <p className="text-sm text-[#F2F7FF] mb-3 font-medium">{smsNotice}</p>
        )}
        {error && (
          <p className="text-sm text-[#EF4444] mb-3 font-medium">{error}</p>
        )}
        <button
          type="button"
          onClick={handleResendCode}
          disabled={isVerifyingPhone || resendCooldown > 0}
          className="w-full min-h-[44px] py-2.5 mb-3 rounded-lg border border-[#445E77] text-[#F2F7FF] hover:bg-[#132A42] text-sm font-medium disabled:opacity-50 transition-colors"
        >
          {resendCooldown > 0 ? `Resend Code (${resendCooldown}s)` : 'Resend Code'}
        </button>
        <div className="flex gap-3">
          <SatinButton variant="secondary"
            type="button"
            onClick={prevStep}
            className="flex-1 py-3 rounded-lg hover:bg-[#1B3753] text-white text-sm font-medium transition-colors"
          >
            Cancel
          </SatinButton>
          <SatinButton variant="primary"
            type="button"
            onClick={handleVerifyCode}
            disabled={isVerifyingPhone}
            className="flex-1 py-3 rounded-lg hover:bg-[#0A4AA8] text-white text-sm font-semibold disabled:opacity-50 transition-colors"
          >
            {isVerifyingPhone ? 'Checking...' : 'Verify'}
          </SatinButton>
        </div>
      </SatinDialog>
    </main>
  );
}
