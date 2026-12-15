import clockStyles from '../../../styles/ClockGallery.module.css';
/**
 * Display Management Hub
 * /commander/displays
 * Configure, pair, and launch TV displays for wireless HDMI transmitters
 * Table Captain 1:1+ TV Device Pairing, Live Heartbeat Monitor & Remote Rotation Manager
 */
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  Monitor, Tv, ExternalLink, Copy, CheckCircle2, Clock, Users, Trophy,
  Megaphone, Loader2, Timer, Wifi, WifiOff, Plus, Trash2, RefreshCw,
  LayoutGrid, Sparkles, Sliders, Radio, XCircle, RotateCw, ShieldAlert,
  Volume2, VolumeX, Smartphone, Cast, Globe, Eye, Play, Pause
} from 'lucide-react';
import CommanderLayout from '../../../src/components/commander/shared/CommanderLayout';
import { useCommanderSync, broadcastChange } from '../../../src/lib/commander/useCommanderSync';
import { busEmit } from '../../../src/engine/EventBus';
import SEOHead from '../../../src/components/seo/SEOHead';
import { getVenueId } from '../../../src/lib/commander/clientAuth';
import { commanderFetch, commanderFetchJSON } from '../../../src/lib/commander/commanderFetch';
import PageBar from '../../../src/components/commander/shared/PageBar';
import CobaltWorkspace, { CobaltMetrics, CobaltToolLink } from '../../../src/components/commander/shared/CobaltWorkspace';
import cobaltStyles from '../../../src/components/commander/displays/CobaltDisplayControls.module.css';
import { apiData, asArray } from '../../../src/lib/commander/apiShape';
import { clockScreenStatus } from '../../../src/lib/commander/clockScreenStatus';
import { buildScreenUrl } from '../../../src/hooks/useDisplayHeartbeat';
import { tableDisplayName } from '../../../src/lib/commander/tableLabel';
import { useConfirmAction } from '../../../src/components/commander/shared/ConfirmModal';
import { takeoverMsLeft } from '../../../src/lib/commander/takeoverExpiry';
import { ROTATION_SCREEN_OPTIONS, displayModeOptions } from '../../../src/lib/commander/displayHubOptions';
import { SendToTvControl, TvScheduleEditor, modeLabel } from '../../../src/components/commander/displays/TvDeviceControls';
import { isTvDevice, standardFor } from '../../../src/lib/commander/tvSchedule';
import useVenueTimeZone from '../../../src/hooks/useVenueTimeZone';
import { getStaffData } from '../../../src/lib/commander/clientAuth';
import { MANAGER_ROLES, SUPERVISOR_ROLES } from '../../../src/lib/commander/roleGuard';
import { isTournamentDirector } from '../../../src/lib/commander/tournamentRoles';
import { SatinButton, SatinChip, SatinPanel } from '../../../src/components/commander/shared/Satin';
import {
  tvVersionStatus,
  isTvVersionOutdated,
  saveDisplayPrefs,
  classifyTvHealth,
  isFireTvApkOutdated,
  PUBLISHED_FIRETV_APK_VERSION,
  DEFAULT_TV_AUTOMATION,
  normalizeTvAutomation,
} from '../../../src/lib/commander/displayPrefs';
import { STANDARD_TV_ZONES, deviceZoneOf, tvZoneLabel } from '../../../src/lib/commander/tvZones';
import { BILINGUAL_TV_OPTIONS, normalizeBilingualTvMode } from '../../../src/lib/commander/tvBilingual';
import { COMMANDER_HEALTH_PATH, extractVerifiedHealthVersion } from '../../../src/lib/commander/versionSkew';
import { parseLeagueConfig } from '../../../src/lib/commander/leagueConfig';
import { broadcastTvSignal } from '../../../src/lib/commander/tvRealtime';
import WaitlistThemeSwatchPreview from '../../../src/components/commander/displays/WaitlistThemeSwatchPreview';
import PublicEmbedSnippetCard from '../../../src/components/commander/displays/PublicEmbedSnippetCard';
import TvWallZonesPanel from '../../../src/components/commander/displays/TvWallZonesPanel';
import TvSponsorManagerPanel from '../../../src/components/commander/displays/TvSponsorManagerPanel';
import TvDistanceSimulatorModal from '../../../src/components/commander/displays/TvDistanceSimulatorModal';
import TvWallTemplatesModal from '../../../src/components/commander/displays/TvWallTemplatesModal';
import TvCommissioningWizard from '../../../src/components/commander/displays/TvCommissioningWizard';
import TvAudioProfileEditor from '../../../src/components/commander/displays/TvAudioProfileEditor';
import TvClockLayoutEditor from '../../../src/components/commander/displays/TvClockLayoutEditor';
import TvWallGridOverview from '../../../src/components/commander/displays/TvWallGridOverview';
import TvCardPhaseBControls from '../../../src/components/commander/displays/TvCardPhaseBControls';
import { degradedReasonLabel } from '../../../src/lib/commander/tvLiveProof';

const ClockPresetStudio = dynamic(
  () => import('../clock-setup').then(module => module.ClockPresetStudio),
  { loading: () => <p role="status" className="p-4">Loading Clock Presets...</p> },
);

const CLOCK_STEPS = [
  { title: 'Clock Presets', body: 'Pick A Starter Theme Or Saved Preset. Customize It And Check Each Sample Moment Before Saving.', target: '#clock-templates' },
  { title: 'Build The Clock', body: 'Customize Preset Opens The Elements Tab. Each Zone Lists Its Tiles. Add Element Offers Every Tile That Fits The Zone, And The Arrows Reorder Them.', target: '[data-tour="cs-elements"]' },
  { title: 'Room Tiles', body: 'Sponsor Logos, Announcements Ticker, Seating, League Standings, Mystery Bounties And Next Tournament Show Your Room\'s Own Records. A Tile With Nothing To Show Stays Hidden On The TV.', target: '[data-tour="cs-elements"]' },
  { title: 'Custom Text And Image', body: 'Custom Text Shows Your Own Line. Insert Live Value Adds Numbers Such As Players Remaining That Update On The TV. Custom Image Uses A Picture From Your Display Images Or One You Upload.', target: '[data-tour="cs-elements"]' },
  { title: 'Show When', body: 'Every Tile Has A Show When Rule: Always, Registration Open, Near The Bubble, In The Money, On Break, Final Table Or Level Before Color Up. Switch The Sample Moment Under The Preview To See Each One.', target: '[data-tour="cs-preview"]' },
  { title: 'Snap Grid', body: 'Four Zones Or Snap Grid Changes The Layout In One Step. On The Grid, Pick A Frame, Then Use The Arrow Keys To Move It Or Shift And An Arrow To Resize It. The Timer Keeps Its Minimum Size And Frames Never Overlap.', target: '[data-tour="cs-layout-mode"]' },
  { title: 'Tile Style', body: 'Each Tile Can Take Its Own Label Or Hide It, A Size Of Compact, Standard Or Large, And A Frame Of Steel, Black Chrome, Teal Edge Or Cobalt.', target: '[data-tour="cs-tile-style"]' },
  { title: 'Background And Logo', body: 'The Brand Tab Sets A Background From Your Display Images With A Dim That Keeps Text Readable, And Puts The Room Logo On The Left Side, Center, Right Side Or Off.', target: '[data-tour="cs-look"]' },
  { title: 'Readability Check', body: 'Choose The TV Size And Viewing Distance. A Tile Too Small To Read From There Is Flagged Beside It, And Saving Asks Before Keeping It.', target: '[data-tour="cs-readability"]' },
  { title: 'Build It For Me', body: 'Describe The Clock You Want Or Upload A Photo Of Your Current One. Use This Layout Puts The Suggestion In The Editor; Nothing Is Saved Until You Save.', target: '[data-tour="cs-build-for-me"]' },
  { title: 'Accessibility', body: 'High Contrast Draws White Numbers On Black With Silver Frames. Larger Text Makes Every Size A Step Larger And Checks Readability For Older Eyes. Spanish Label And Spanish Text Fill Bilingual TVs.', target: '[data-tour="cs-accessibility"]' },
  { title: 'Undo And Versions', body: 'Undo And Redo, Or Ctrl Z And Ctrl Y, Step Through Your Changes. Every Save Keeps A Version, And Restore Brings Back Any Of The Last Ten.', target: '[data-tour="cs-elements"]' },
  { title: 'Screens', body: 'A Preset Can Hold Up To Eight Screens. Pick A Screen To Preview And Edit It, Rename It, Move It, Duplicate It Or Delete It. The Main Clock Always Stays.', target: '[data-tour="cs-screens"]' },
  { title: 'When Each Screen Shows', body: 'Each Screen Shows Always In Rotation For Its Seconds, Before Start, On Break, At The Final Table, In The Money Or Only When Staff Choose It. Before Start Comes First, Then On Break, Final Table, In The Money And The Rotation.', target: '[data-tour="cs-screen-trigger"]' },
  { title: 'Add A Screen', body: 'Add A Pre-Start Countdown, Break, Final Table, Payouts, Seating, Upcoming Schedule Or Custom Screen. Each Starts With Its Own Layout, And The Sample Moments Show The Screen The TV Would Show.', target: '[data-tour="cs-screen-add"]' },
  { title: 'Tournament Types', body: 'Choose The Tournament Types This Preset Is For. An Event With No Preset Of Its Own Uses The Preset Chosen For Its Type.', target: '[data-tour="cs-types"]' },
  { title: 'Live Clocks', body: 'Preview An Event, Open Its Display Or Send It To A TV.', target: '#display-clocks' },
  { title: 'Paired Screens', body: 'Check What Each TV Reports And Assign Its Event.', target: '#clock-screens' },
];

const AutomationPauseBanner = dynamic(
  () => import('../../../src/components/commander/shared/AutomationPauseBanner'),
  { ssr: false }
);

const EMERGENCY_PRESETS = [
  {
    category: 'weather',
    label: 'Severe Weather',
    headline: 'Severe Weather Shelter Advisory',
    message: 'Please Pause Action And Follow Floor Staff To Designated Safe Areas.',
  },
  {
    category: 'evacuation',
    label: 'Evacuation',
    headline: 'Building Evacuation Notice',
    message: 'Please Leave Chips On The Table And Exit Immediately Via Marked Exits.',
  },
  {
    category: 'security',
    label: 'Security Alert',
    headline: 'Security Hold In Effect',
    message: 'All Tables Please Hold Play And Remain Seated Until Floor Staff Clears The Room.',
  },
  {
    category: 'power',
    label: 'Power Outage',
    headline: 'Temporary Power Interruption',
    message: 'Hands In Progress Will Be Resolved By Floor Staff. Please Remain At Your Table.',
  },
];

const TvSlidesManager = dynamic(
  () => import('../../../src/components/commander/displays/TvSlidesManager'),
  { ssr: false }
);
const PairTvByCodeBar = dynamic(
  () => import('../../../src/components/commander/displays/FireTvProControls').then((m) => m.PairTvByCodeBar),
  { ssr: false }
);
const FireTvSetupAndQuickStartPanel = dynamic(
  () => import('../../../src/components/commander/displays/FireTvProControls').then((m) => m.FireTvSetupAndQuickStartPanel),
  { ssr: false }
);

const TvPairingPanel = dynamic(
  () => import('../../../src/components/commander/displays/TvPairingPanel'),
  { ssr: false }
);
const TvDiagnosticsDrawer = dynamic(
  () => import('../../../src/components/commander/displays/TvDiagnosticsDrawer'),
  { ssr: false }
);

const DISPLAY_STEPS = [
  {
    title: 'Pick A Display',
    body: 'Each Card Is A Screen: Waitlist, Tournament Clocks, Room Boards, Leaderboards And More. Copy Its Clean TV URL, Or Use Open Display And Preview.',
    target: '[data-tour="dsp-first"]',
  },
  {
    title: 'Pair Room TVs',
    body: 'Use Pair TV Device To Search For Waiting Smart TVs On Your Room Network, Connect By 6-Character TV Code, Cast Wirelessly To Chromecast Or Google TV, Or Scan A One-Time QR Code.',
  },
  {
    title: 'Send A Screen To A TV',
    body: 'Use Send To TV On Any Screen Row And Pick A Paired TV. The TV Switches Within About A Minute. Link-Only Screens Have No TV Mode; Copy Their Link Instead.',
  },
  {
    title: 'Offline TVs',
    body: 'A TV That Has Not Checked In For Two Minutes Shows Offline Since The Time It Was Last Seen, And The Dashboard Shows An Alert Linking Here.',
  },
  {
    title: 'Standard Screen And Reset',
    body: 'Save As Standard Records What A TV Shows Now. Reset All TVs To Standard (Owners And Managers) Clears Any Takeover And Returns Every TV To Its Standard, Or To The Default Playlist If None Was Saved.',
  },
  {
    title: 'Time-Of-Day Schedule',
    body: 'Open A TV\'s Schedule To Show Different Screens At Different Times Of Day, In The Room\'s Local Time. Mark Closed Hours And Turn On Dim When Room Is Closed To Dim The TV Overnight. Sending A Screen By Hand Holds Until The Current Time Range Ends.',
  },
  {
    title: 'Open The Display',
    body: 'Open The Display URL On Your TV Stick Or Browser, Then Press OK On The Fire TV Remote (Or Click Anywhere) To Enter Fullscreen And Hide The Browser Bar. Every Display Auto-Scales In Real Time To Fit 100% Of The Screen With Zero Scrolling And Holds Both Screen And Media Wake Locks To Prevent Sleep. On Each Fire TV Stick, Also Turn Off Fire OS Screensaver And Ambient Experience (Or Use Fully Kiosk Browser With Keep Screen On) So Fire OS Never Sleeps.',
  },
  {
    title: 'Hands Free',
    body: 'Displays Refresh On Their Own. No Interaction Is Needed Once They Are Up. After A Commander Update, Each TV Reloads Itself Once At A Quiet Moment, Never During A Takeover.',
  },
  {
    title: 'If The Internet Drops',
    body: 'The Waiting List Keeps Its Last Good Board Without A Freshness Popup. Other TV Boards Show Updated N Min Ago After About 90 Seconds Without Fresh Data, Then Clear The Note On Recovery. Access Errors Remain Visible.',
  },
  {
    title: 'Room TV Extras',
    body: 'Dealer Rotation And Table Breaks Show Along The Bottom Of The Waitlist Board And Tournament Clocks. A Dimmed TV Still Shows Takeovers. The Promotions Board Shows A Scan For Promotions Code When The Room Has A Public Page.',
  },
];

function extractError(json, fallback) {
  if (typeof json?.error === 'string' && json.error.trim()) return json.error;
  if (typeof json?.error?.message === 'string' && json.error.message.trim()) return json.error.message;
  return fallback;
}

export function buildPreviewPath(path) {
  return `${path}${path.includes('?') ? '&' : '?'}preview=1`;
}

export function withVenueParam(path, venueId) {
  if (!path || !venueId) return path;
  if (/(?:[?&])(venue_id|venue)=/i.test(path)) return path;
  return `${path}${path.includes('?') ? '&' : '?'}venue_id=${encodeURIComponent(String(venueId))}`;
}

export default function DisplayManagement() {
  const router = useRouter();
  const clockOnly = router.query.filter === 'clock';
  const queryPairCode = typeof router.query.pair_code === 'string' ? router.query.pair_code.trim() : '';
  const claimTvCode = typeof router.query.claim_tv === 'string' ? router.query.claim_tv : '';
  const claimTvDeviceId = typeof router.query.device_id === 'string' ? router.query.device_id : '';
  const focusDeviceParam = typeof router.query.focus_device === 'string' ? router.query.focus_device.trim() : '';
  const { requestConfirm, ConfirmDialog } = useConfirmAction();
  useEffect(() => { busEmit.sessionStart('commander-displays-index'); }, []);

  const [venueId, setVenueId] = useState(null);
  const [tournaments, setTournaments] = useState([]);
  const [leagues, setLeagues] = useState([]);
  const [selectedLeagueId, setSelectedLeagueId] = useState('');
  const [tables, setTables] = useState([]);
  const [devices, setDevices] = useState([]);
  const [screenFeed, setScreenFeed] = useState({ updatedAt: null, unavailable: false });
  const [loading, setLoading] = useState(true);
  const [copied, setCopied] = useState(null);
  const [toast, setToast] = useState(null);
  const [selectedTournamentId, setSelectedTournamentId] = useState('');

  // Room-wide TV takeover, sticky emergency notice & remote fleet reload state
  const [activeTakeover, setActiveTakeover] = useState(null);
  const [activeEmergency, setActiveEmergency] = useState(null);
  const [takeoverBusy, setTakeoverBusy] = useState(null);
  const [showCustomAlert, setShowCustomAlert] = useState(false);
  const [showEmergencyForm, setShowEmergencyForm] = useState(false);
  const [emergencyDraft, setEmergencyDraft] = useState({ headline: '', message: '', category: 'general' });
  const [bilingualMode, setBilingualMode] = useState('off');
  const [savingBilingual, setSavingBilingual] = useState(false);
  const [tvAutomation, setTvAutomation] = useState({ ...DEFAULT_TV_AUTOMATION });
  const [savingAutomation, setSavingAutomation] = useState(false);
  const [lastFleetSnapshot, setLastFleetSnapshot] = useState(null);
  const [undoingFleet, setUndoingFleet] = useState(false);
  const [paMessage, setPaMessage] = useState('');
  const [paBusy, setPaBusy] = useState(false);
  const [highlightedDeviceId, setHighlightedDeviceId] = useState('');
  const [serverVersion, setServerVersion] = useState('');
  const [reloadingOutdated, setReloadingOutdated] = useState(false);
  const [showLiveWallPreviews, setShowLiveWallPreviews] = useState(false);
  const [showDistanceSim, setShowDistanceSim] = useState(false);
  const [showWallTemplates, setShowWallTemplates] = useState(false);
  const [commissioningDevice, setCommissioningDevice] = useState(null);
  const [diagnosticsDeviceId, setDiagnosticsDeviceId] = useState('');
  const [requestingProofId, setRequestingProofId] = useState('');
  const [customAlert, setCustomAlert] = useState({
    headline: '',
    amount: '',
    subtext: '',
    duration_seconds: 15,
  });

  // Pair new TV device state
  const [showPairForm, setShowPairForm] = useState(false);
  const [pairTargetDevice, setPairTargetDevice] = useState(null);
  const [updatingDeviceId, setUpdatingDeviceId] = useState(null);
  const [selectedZoneFilter, setSelectedZoneFilter] = useState('');
  const [takeoverTargetZone, setTakeoverTargetZone] = useState('');
  // Lane 2 (2026-12-11): Send To TV, Reset All TVs, Save As Standard.
  const timeZone = useVenueTimeZone();
  const [staff, setStaff] = useState(null);
  const [staffRole, setStaffRole] = useState(null);
  const [clockToggleBusyId, setClockToggleBusyId] = useState(null);
  const [sendState, setSendState] = useState({});
  const sendInFlight = useRef(false);
  const [resetState, setResetState] = useState(null);
  const resetInFlight = useRef(false);
  const deviceInFlight = useRef(false);

  // Auto-open Pair TV panel when a staff phone scans a TV's pairing QR code.
  useEffect(() => {
    if (queryPairCode) {
      setPairTargetDevice(null);
      setShowPairForm(true);
    }
  }, [queryPairCode]);

  useEffect(() => {
    try {
      setVenueId(getVenueId());
    } catch {
      setVenueId(null);
    }
    try {
      const staffData = getStaffData();
      setStaff(staffData || null);
      setStaffRole(String(staffData?.role || '').toLowerCase() || null);
    } catch {
      setStaff(null);
      setStaffRole(null);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetch(COMMANDER_HEALTH_PATH, { cache: 'no-store', signal: controller.signal })
      .then(async (res) => {
        if (!res?.ok || controller.signal.aborted) return;
        const body = await res.json().catch(() => null);
        const v = extractVerifiedHealthVersion(res, body) || '';
        if (v) setServerVersion(v);
      })
      .catch(() => {});
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  // Drop the "Takeover Active" labels the moment the takeover ends, not at
  // the next 30 second poll.
  useEffect(() => {
    const left = takeoverMsLeft(activeTakeover);
    if (!activeTakeover) return undefined;
    if (left <= 0) { setActiveTakeover(null); return undefined; }
    const t = setTimeout(() => setActiveTakeover(null), left + 250);
    return () => clearTimeout(t);
  }, [activeTakeover]);

  const nextRead = useRef(0);
  const appliedRead = useRef(0);
  const fetchData = useCallback(async (signal) => {
    const read = ++nextRead.current;
    const vid = venueId || getVenueId();
    if (!vid) {
      setLoading(false);
      return;
    }
    const opts = signal ? { signal } : {};
    try {
      const [tournJson, tablesJson, displaysJson, statusJson, takeoverJson, leaguesJson] = await Promise.all([
        commanderFetchJSON(`/api/commander/tournaments?venue_id=${vid}&status=current_future&limit=500`, opts).catch(() => null),
        commanderFetchJSON(`/api/commander/tables?venue_id=${vid}`, opts).catch(() => null),
        commanderFetchJSON(`/api/commander/displays?venue_id=${vid}`, opts).catch(() => null),
        commanderFetchJSON(`/api/commander/displays/status?venue_id=${vid}`, opts).catch(() => null),
        commanderFetchJSON(`/api/commander/displays/takeover?venue_id=${vid}`, opts).catch(() => null),
        commanderFetchJSON(`/api/commander/leagues?venue_id=${vid}&status=active&limit=20`, opts).catch(() => null),
      ]);

      if (signal?.aborted || read < appliedRead.current) return;
      appliedRead.current = read;
      if (takeoverJson?.success) {
        const td = apiData(takeoverJson);
        setActiveTakeover(td.active_takeover || null);
        setActiveEmergency(td.active_emergency || td.emergency_notice || null);
        if (td.bilingual_tv_mode) {
          setBilingualMode(normalizeBilingualTvMode(td.bilingual_tv_mode));
        }
        if (td.tv_automation && typeof td.tv_automation === 'object') {
          setTvAutomation(normalizeTvAutomation(td.tv_automation));
        }
        setLastFleetSnapshot(td.last_fleet_snapshot || null);
      }

      if (tournJson?.success) {
        const d = apiData(tournJson);
        const list = asArray(d.tournaments).length > 0 ? asArray(d.tournaments) : asArray(tournJson.data);
        setTournaments(list);
      }

      if (leaguesJson?.success) {
        const ld = apiData(leaguesJson);
        const rawLeagues = asArray(ld.leagues).length > 0 ? asArray(ld.leagues) : asArray(leaguesJson.leagues);
        const realLeagues = rawLeagues.filter((l) => l?.id && !parseLeagueConfig(l.scoring_system).practice);
        setLeagues(realLeagues);
        setSelectedLeagueId((prev) => {
          if (prev && realLeagues.some((l) => String(l.id) === String(prev))) return prev;
          return realLeagues[0]?.id || '';
        });
      }

      if (tablesJson?.success) {
        const d = apiData(tablesJson);
        const list = asArray(d.tables).length > 0 ? asArray(d.tables) : asArray(tablesJson.data);
        const sorted = [...list].sort((a, b) => (Number(a.table_number || a.number || 0) - Number(b.table_number || b.number || 0)));
        setTables(sorted);
      }

      if (displaysJson?.success || statusJson?.success) {
        setScreenFeed({ updatedAt: Date.now(), unavailable: false });
      } else {
        setScreenFeed(previous => ({ ...previous, unavailable: true }));
      }
      const statusList = statusJson?.success ? asArray(statusJson.data) : [];
      if (displaysJson?.success) {
        const d = apiData(displaysJson);
        const rawDevices = Array.isArray(d.displays) ? d.displays : asArray(displaysJson.data);
        setDevices(rawDevices);
      } else if (statusJson?.success) {
        setDevices(statusList);
      }
    } catch (err) {
      if (err?.name !== 'AbortError') console.warn('[displays/index]', err);
    } finally {
      setLoading(false);
    }
  }, [venueId]);

  useEffect(() => {
    if (!venueId) return;
    const _c = new AbortController();
    fetchData(_c.signal);
    const poll = setInterval(() => fetchData(_c.signal), 30000);
    return () => { _c.abort(); clearInterval(poll); };
  }, [venueId, fetchData]);

  useCommanderSync(venueId, () => fetchData(), { entities: ['tournaments', 'tables', 'displays', 'settings'] });

  const activeTournaments = useMemo(
    () => tournaments.filter(t =>
      ['running', 'paused', 'break', 'final_table', 'hand_for_hand', 'registration', 'registering', 'scheduled'].includes(t.status)
    ),
    [tournaments]
  );

  useEffect(() => {
    if (activeTournaments.length > 0 && !activeTournaments.some(t => String(t.id) === String(selectedTournamentId))) {
      setSelectedTournamentId(String(activeTournaments[0].id));
    }
  }, [activeTournaments, selectedTournamentId]);

  const getBaseUrl = () => {
    if (typeof window !== 'undefined') return window.location.origin;
    return '';
  };

  const copyUrl = async (url, successText = 'Clean TV URL Copied To Clipboard') => {
    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
        setCopied(url);
        setToast({ type: 'success', text: successText });
        setTimeout(() => setCopied(null), 2000);
        return;
      }
      throw new Error('Clipboard Unavailable');
    } catch {
      setToast({ type: 'error', text: 'Clipboard Blocked On Non-HTTPS Origin - Copy URL Manually' });
    }
  };

  const openDisplay = (path) => {
    window.open(path, '_blank', 'noopener');
  };

  const canDirectClock = isTournamentDirector(staff);

  const handleTournamentClockToggle = async (t) => {
    if (!t?.id || clockToggleBusyId) return;
    const isOnBreak = t.status === 'break' || t.settings?.clock_state?.on_break === true;
    const isPaused = t.status === 'paused';
    const isNotStarted = ['scheduled', 'registration', 'registering'].includes(t.status);
    const action = isNotStarted ? 'start' : isOnBreak ? 'end_break' : isPaused ? 'resume' : 'pause';
    setClockToggleBusyId(t.id);
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${t.id}/clock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        const msg = typeof json?.error === 'string'
          ? json.error
          : (json?.error?.message || 'Clock Action Failed');
        setToast({ type: 'error', text: msg });
        return;
      }
      const verb = action === 'pause' ? 'Paused' : action === 'resume' ? 'Resumed' : 'Started';
      setToast({ type: 'success', text: `${t.name || 'Tournament'} Clock ${verb}.` });
      broadcastChange('tournaments');
      await fetchData();
    } catch (err) {
      console.warn('[displays/index] Clock toggle failed:', err);
      setToast({ type: 'error', text: 'Failed To Update Tournament Clock.' });
    } finally {
      setClockToggleBusyId(null);
    }
  };

  const handleTakeoverBlast = async ({ kind, headline, subtext = '', amount = '', duration_seconds = 15 }) => {
    if (!venueId || takeoverBusy) return false;
    if (staffRole && !SUPERVISOR_ROLES.includes(staffRole)) {
      setToast({ type: 'error', text: 'Owner, Manager, Or Floor Role Required For Room-Wide TV Controls' });
      return false;
    }
    setTakeoverBusy(kind);
    try {
      const res = await commanderFetch('/api/commander/displays/takeover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'trigger',
          kind,
          headline,
          subtext,
          amount,
          duration_seconds,
          ...(takeoverTargetZone ? { target_zone: takeoverTargetZone } : {}),
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setToast({ type: 'error', text: extractError(json, 'Failed To Launch TV Takeover') });
      } else {
        const td = apiData(json);
        setActiveTakeover(td.active_takeover || null);
        broadcastChange('displays');
        broadcastTvSignal(venueId, 'takeover', { kind, headline, ...(takeoverTargetZone ? { target_zone: takeoverTargetZone } : {}) });
        setToast({
          type: 'success',
          text: takeoverTargetZone
            ? `Zone Takeover Sent (${tvZoneLabel(takeoverTargetZone)}): ${headline}`
            : `Room-Wide Takeover Sent: ${headline}`,
        });
        return true;
      }
    } catch {
      setToast({ type: 'error', text: 'Network Error Sending TV Takeover' });
    } finally {
      setTakeoverBusy(null);
    }
    return false;
  };

  const handleCustomAlertSubmit = async (e) => {
    e.preventDefault();
    const cleanHeadline = customAlert.headline.trim();
    if (!cleanHeadline) {
      setToast({ type: 'error', text: 'Enter A Headline For The Custom Alert' });
      return;
    }
    const sent = await handleTakeoverBlast({
      kind: 'announcement',
      headline: cleanHeadline,
      amount: customAlert.amount.trim(),
      subtext: customAlert.subtext.trim(),
      duration_seconds: Number(customAlert.duration_seconds) || 15,
    });
    if (!sent) return;
    setShowCustomAlert(false);
    setCustomAlert({ headline: '', amount: '', subtext: '', duration_seconds: 15 });
  };

  const handleClearTakeover = async () => {
    if (!venueId) return;
    if (staffRole && !SUPERVISOR_ROLES.includes(staffRole)) {
      setToast({ type: 'error', text: 'Owner, Manager, Or Floor Role Required For Room-Wide TV Controls' });
      return;
    }
    setTakeoverBusy('clear');
    try {
      const res = await commanderFetch('/api/commander/displays/takeover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId, action: 'clear' }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setToast({ type: 'error', text: extractError(json, 'Failed To Clear Active Takeover') });
      } else {
        setActiveTakeover(null);
        broadcastChange('displays');
        broadcastTvSignal(venueId, 'takeover', { cleared: true });
        setToast({ type: 'success', text: 'Active TV Takeover Cleared' });
      }
    } catch {
      setToast({ type: 'error', text: 'Network Error Clearing TV Takeover' });
    } finally {
      setTakeoverBusy(null);
    }
  };

  const handleRemoteReloadAll = async ({ canaryOnly = false, staggerSeconds = 0 } = {}) => {
    if (!venueId) return;
    if (staffRole && !SUPERVISOR_ROLES.includes(staffRole)) {
      setToast({ type: 'error', text: 'Owner, Manager, Or Floor Role Required For Room-Wide TV Controls' });
      return;
    }
    setTakeoverBusy('reload_all');
    try {
      const targetZone = canaryOnly ? '' : takeoverTargetZone;
      const res = await commanderFetch('/api/commander/displays/takeover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'reload_all',
          ...(targetZone ? { target_zone: targetZone } : {}),
          ...(canaryOnly ? { canary_only: true } : {}),
          ...(staggerSeconds > 0 ? { stagger_seconds: staggerSeconds } : {}),
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setToast({ type: 'error', text: extractError(json, 'Failed To Reload Displays') });
      } else {
        broadcastChange('displays');
        broadcastTvSignal(venueId, 'force_reload', {
          all: !targetZone && !canaryOnly,
          ...(targetZone ? { target_zone: targetZone } : {}),
          ...(canaryOnly ? { canary_only: true } : {}),
        });
        setToast({
          type: 'success',
          text: canaryOnly
            ? 'Canary TV Reload Signal Sent'
            : (staggerSeconds > 0
                ? 'Rolling Reload Scheduled Across Room TVs'
                : (targetZone ? `Remote Reload Sent To Zone: ${tvZoneLabel(targetZone)}` : 'Remote Reload Signal Sent To All Displays')),
        });
      }
    } catch {
      setToast({ type: 'error', text: 'Network Error Sending Remote Reload' });
    } finally {
      setTakeoverBusy(null);
    }
  };

  const handleBroadcastEmergency = async (e) => {
    e.preventDefault();
    if (!venueId || takeoverBusy) return;
    if (staffRole && !SUPERVISOR_ROLES.includes(staffRole)) {
      setToast({ type: 'error', text: 'Manager, Owner, Or Floor Role Required To Broadcast Emergency Notice' });
      return;
    }
    const cleanTitle = emergencyDraft.headline.trim();
    const cleanMessage = emergencyDraft.message.trim();
    if (!cleanTitle) {
      setToast({ type: 'error', text: 'Enter A Title For The Emergency Room Notice' });
      return;
    }
    const ok = await requestConfirm({
      title: 'Broadcast Emergency Room Notice',
      message: `Override Every Room TV Immediately With "${cleanTitle}"? This Sticky Safety Notice Covers Dimmed Screens And Normal Takeovers Until Staff Tap Clear Emergency Notice.`,
      confirmLabel: 'Broadcast Emergency Notice',
      destructive: true,
    });
    if (!ok) return;
    setTakeoverBusy('emergency');
    try {
      const res = await commanderFetch('/api/commander/displays/takeover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          priority: 'emergency',
          type: 'emergency',
          category: emergencyDraft.category || 'general',
          headline: cleanTitle,
          subtext: cleanMessage,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setToast({ type: 'error', text: extractError(json, 'Failed To Broadcast Emergency Notice') });
      } else {
        const td = apiData(json);
        setActiveEmergency(td.active_emergency || td.emergency_notice || null);
        setShowEmergencyForm(false);
        setEmergencyDraft({ headline: '', message: '', category: 'general' });
        broadcastChange('displays');
        broadcastTvSignal(venueId, 'emergency', { active: true });
        setToast({ type: 'success', text: `Emergency Room Notice Active: ${cleanTitle}` });
      }
    } catch {
      setToast({ type: 'error', text: 'Network Error Broadcasting Emergency Notice' });
    } finally {
      setTakeoverBusy(null);
    }
  };

  const handleClearEmergency = async () => {
    if (!venueId || takeoverBusy) return;
    if (staffRole && !SUPERVISOR_ROLES.includes(staffRole)) {
      setToast({ type: 'error', text: 'Manager, Owner, Or Floor Role Required To Clear Emergency Notice' });
      return;
    }
    setTakeoverBusy('clear_emergency');
    try {
      const res = await commanderFetch(
        `/api/commander/displays/takeover?venue_id=${encodeURIComponent(venueId)}&emergency=1`,
        { method: 'DELETE' }
      );
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setToast({ type: 'error', text: extractError(json, 'Failed To Clear Emergency Notice') });
      } else {
        setActiveEmergency(null);
        broadcastChange('displays');
        broadcastTvSignal(venueId, 'emergency', { cleared: true });
        setToast({ type: 'success', text: 'Emergency Room Notice Cleared' });
      }
    } catch {
      setToast({ type: 'error', text: 'Network Error Clearing Emergency Notice' });
    } finally {
      setTakeoverBusy(null);
    }
  };

  const handleBilingualModeChange = async (nextRaw) => {
    const nextMode = normalizeBilingualTvMode(nextRaw);
    if (!venueId || savingBilingual) return;
    if (staffRole && !SUPERVISOR_ROLES.includes(staffRole)) {
      setToast({ type: 'error', text: 'Owner, Manager, Or Floor Role Required For Room-Wide TV Controls' });
      return;
    }
    setSavingBilingual(true);
    try {
      const res = await commanderFetch('/api/commander/displays/takeover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'set_bilingual_mode',
          bilingual_tv_mode: nextMode,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setToast({ type: 'error', text: extractError(json, 'Failed To Save Bilingual TV Setting') });
        return;
      }
      setBilingualMode(nextMode);
      saveDisplayPrefs({ bilingualTvMode: nextMode }, 'tv-bilingual');
      broadcastChange('displays');
      broadcastTvSignal(venueId, 'config', { bilingual_tv_mode: nextMode });
      const chosen = BILINGUAL_TV_OPTIONS.find((o) => o.value === nextMode)?.label || nextMode;
      setToast({ type: 'success', text: `Bilingual TV Display Set To ${chosen}` });
    } catch {
      setToast({ type: 'error', text: 'Network Error Saving Bilingual TV Setting' });
    } finally {
      setSavingBilingual(false);
    }
  };

  useEffect(() => {
    if (!focusDeviceParam || devices.length === 0) return;
    const match = devices.find((d) => d.device_id === focusDeviceParam);
    if (!match) return;
    setSelectedZoneFilter('');
    setHighlightedDeviceId(match.device_id);
    if (typeof document !== 'undefined') {
      requestAnimationFrame(() => {
        const el = document.getElementById(`tv-card-${match.device_id}`);
        if (el && typeof el.scrollIntoView === 'function') {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      });
    }
  }, [focusDeviceParam, devices]);

  const handleSaveTvAutomation = async (patch) => {
    if (!venueId || savingAutomation) return;
    if (staffRole && !SUPERVISOR_ROLES.includes(staffRole)) {
      setToast({ type: 'error', text: 'Owner, Manager, Or Floor Role Required For Room-Wide TV Controls' });
      return;
    }
    const next = { ...tvAutomation, ...patch };
    setSavingAutomation(true);
    try {
      const res = await commanderFetch('/api/commander/displays/takeover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'set_tv_automation',
          ...next,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setToast({ type: 'error', text: extractError(json, 'Failed To Save TV Automation') });
      } else {
        const saved = apiData(json)?.tv_automation || next;
        setTvAutomation(saved);
        broadcastChange('displays');
        broadcastTvSignal(venueId, 'config', { tv_automation: true });
        setToast({ type: 'success', text: 'TV Floor Automation Rules Saved' });
      }
    } catch {
      setToast({ type: 'error', text: 'Network Error Saving TV Automation' });
    } finally {
      setSavingAutomation(false);
    }
  };

  const handleBroadcastVoicePa = async (e) => {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    const cleanMsg = paMessage.trim();
    if (!venueId || paBusy || !cleanMsg) return;
    if (staffRole && !SUPERVISOR_ROLES.includes(staffRole)) {
      setToast({ type: 'error', text: 'Owner, Manager, Or Floor Role Required For Room-Wide TV Controls' });
      return;
    }
    setPaBusy(true);
    try {
      const res = await commanderFetch('/api/commander/displays/takeover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'announce_audio',
          message: cleanMsg,
          chime: true,
          ...(takeoverTargetZone ? { target_zone: takeoverTargetZone } : {}),
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setToast({ type: 'error', text: extractError(json, 'Failed To Send Voice PA Announcement') });
      } else {
        const callout = apiData(json)?.pa_callout;
        setPaMessage('');
        broadcastChange('displays');
        if (callout) {
          broadcastTvSignal(venueId, 'pa_callout', callout);
        }
        setToast({
          type: 'success',
          text: takeoverTargetZone
            ? `Voice PA Broadcast To ${tvZoneLabel(takeoverTargetZone)}`
            : 'Voice PA Broadcast To All Room TVs',
        });
      }
    } catch {
      setToast({ type: 'error', text: 'Network Error Sending Voice PA Announcement' });
    } finally {
      setPaBusy(false);
    }
  };

  const handleUndoLastFleetAction = async () => {
    if (!venueId || undoingFleet || !lastFleetSnapshot) return;
    if (staffRole && !SUPERVISOR_ROLES.includes(staffRole)) {
      setToast({ type: 'error', text: 'Owner, Manager, Or Floor Role Required For Room-Wide TV Controls' });
      return;
    }
    const ok = await requestConfirm({
      title: 'Undo Last Fleet Action',
      message: `Restore ${lastFleetSnapshot.device_count} TVs To Their Previous State Before "${lastFleetSnapshot.label}"?`,
      confirmLabel: 'Restore Previous Fleet State',
    });
    if (!ok) return;
    setUndoingFleet(true);
    try {
      const res = await commanderFetch('/api/commander/displays/takeover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'undo_last_fleet_action',
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setToast({ type: 'error', text: extractError(json, 'Failed To Undo Last Fleet Action') });
      } else {
        const d = apiData(json);
        setLastFleetSnapshot(null);
        broadcastChange('displays');
        broadcastTvSignal(venueId, 'force_reload', { all: true, undo: true });
        setToast({
          type: 'success',
          text: `Restored ${d.restored_count || 0} TVs From "${d.label || lastFleetSnapshot.label}"`,
        });
        await fetchData();
      }
    } catch {
      setToast({ type: 'error', text: 'Network Error Undoing Fleet Action' });
    } finally {
      setUndoingFleet(false);
    }
  };

  const handleForceReloadTv = async (dev) => {
    await handleUpdateDeviceConfig(
      dev.device_id,
      { force_reload: true },
      `Force Reload Sent To ${dev.device_name || dev.device_id}`
    );
  };

  const handleReloadOutdatedTvs = async () => {
    const outdated = tvList.filter((d) => isTvVersionOutdated(d.config?.telemetry?.app_version, serverVersion));
    if (outdated.length === 0 || reloadingOutdated) return;
    setReloadingOutdated(true);
    try {
      let okCount = 0;
      for (const dev of outdated) {
        const res = await commanderFetch(`/api/commander/displays/${encodeURIComponent(dev.device_id)}/config`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ force_reload: true }),
        });
        const json = await res.json().catch(() => null);
        if (res.ok && json?.success) okCount += 1;
      }
      broadcastChange('displays');
      broadcastTvSignal(venueId, 'force_reload', { outdated: true });
      setToast({
        type: okCount === outdated.length ? 'success' : 'error',
        text: `Reload Signal Sent To ${okCount} Of ${outdated.length} Outdated ${outdated.length === 1 ? 'TV' : 'TVs'}`,
      });
      await fetchData();
    } catch {
      setToast({ type: 'error', text: 'Network Error Reloading Outdated TVs' });
    } finally {
      setReloadingOutdated(false);
    }
  };

  const CONFLICT_TOAST = 'Modified By Another Manager. Refreshing Device Settings.';
  const isConcurrentConflict = (res, json) =>
    res?.status === 409 || json?.error?.code === 'CONCURRENT_MODIFICATION';

  const handleUpdateDeviceConfig = async (deviceId, updates, successText = 'TV Display Configuration Updated') => {
    if (deviceInFlight.current) return;
    deviceInFlight.current = true;
    setUpdatingDeviceId(deviceId);
    const matchedDev = devices.find((d) => d.device_id === deviceId);
    const payload = matchedDev?.updated_at && !Object.prototype.hasOwnProperty.call(updates, 'expected_updated_at')
      ? { ...updates, expected_updated_at: matchedDev.updated_at }
      : updates;
    try {
      const res = await commanderFetch(`/api/commander/displays/${encodeURIComponent(deviceId)}/config`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => null);
      if (isConcurrentConflict(res, json)) {
        setToast({ type: 'error', text: CONFLICT_TOAST });
        await fetchData();
      } else if (!res.ok || !json?.success) {
        setToast({ type: 'error', text: extractError(json, 'Failed To Update TV Assignment') });
      } else {
        setToast({ type: 'success', text: successText });
        broadcastChange('displays');
        broadcastTvSignal(
          venueId,
          updates.force_reload ? 'force_reload' : (updates.identify ? 'identify' : 'config'),
          {
            device_id: deviceId,
            ...(updates.identify
              ? { duration_ms: 10000, device_name: matchedDev?.device_name || deviceId }
              : {}),
          }
        );
        await fetchData();
      }
    } catch {
      setToast({ type: 'error', text: 'Network Error Updating TV Device' });
    } finally {
      deviceInFlight.current = false;
      setUpdatingDeviceId(null);
    }
  };

  const handleIdentifyTv = async (dev) => {
    await handleUpdateDeviceConfig(
      dev.device_id,
      { identify: true },
      `Identify Flash Sent To ${dev.device_name || dev.device_id}`
    );
  };

  const handleRequestLiveProof = async (dev) => {
    if (!venueId || !dev?.device_id || requestingProofId) return;
    setRequestingProofId(dev.device_id);
    try {
      const res = await commanderFetch('/api/commander/displays/proof', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'request',
          venue_id: venueId,
          device_id: dev.device_id,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setToast({ type: 'error', text: extractError(json, 'Failed To Request Live Proof') });
      } else {
        broadcastTvSignal(venueId, 'capture_proof', { device_id: dev.device_id });
        setToast({ type: 'success', text: `Live Proof Capture Requested From ${dev.device_name || dev.device_id}` });
        await fetchData();
      }
    } catch {
      setToast({ type: 'error', text: 'Network Error Requesting Live Proof' });
    } finally {
      setRequestingProofId('');
    }
  };

  const handleCalibrateTv = async (dev) => {
    await handleUpdateDeviceConfig(
      dev.device_id,
      { action: 'calibration_grid' },
      `Overscan Grid Sent To ${dev.device_name || dev.device_id}`
    );
    if (venueId) {
      broadcastTvSignal(venueId, 'calibrate', {
        device_id: dev.device_id,
        device_name: dev.device_name || dev.device_id,
        duration_ms: 20000,
      });
    }
  };

  const handleTestAudioTv = async (dev) => {
    await handleUpdateDeviceConfig(
      dev.device_id,
      { action: 'test_audio' },
      `Audio Test Chime Sent To ${dev.device_name || dev.device_id}`
    );
    if (venueId) {
      broadcastTvSignal(venueId, 'test_audio', {
        device_id: dev.device_id,
        device_name: dev.device_name || dev.device_id,
      });
    }
  };

  const handleHardRepairTv = async (dev) => {
    const ok = await requestConfirm({
      title: 'Hard Repair TV Cache',
      message: `Purge Cached Assets And Reload ${dev.device_name || dev.device_id}? Its Signed TV Pairing Credential Stays Saved.`,
      confirmLabel: 'Hard Repair TV',
      destructive: true,
    });
    if (!ok) return;
    await handleUpdateDeviceConfig(
      dev.device_id,
      { action: 'hard_repair' },
      `Hard Repair Sent To ${dev.device_name || dev.device_id}`
    );
    if (venueId) {
      broadcastTvSignal(venueId, 'hard_repair', { device_id: dev.device_id });
    }
  };

  const handleCloneFromTv = async (targetDev, sourceDeviceId) => {
    const srcDev = devices.find((d) => d.device_id === sourceDeviceId);
    await handleUpdateDeviceConfig(
      targetDev.device_id,
      { action: 'clone_from', source_device_id: sourceDeviceId },
      `Cloned Settings From ${srcDev?.device_name || sourceDeviceId} To ${targetDev.device_name || targetDev.device_id}`
    );
  };

  const focusDeviceCard = (deviceId) => {
    if (typeof document === 'undefined' || !deviceId) return;
    const el = document.getElementById(`tv-card-${deviceId}`);
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  };

  // A schedule save answers its own editor (inline result) as well as a toast.
  const patchDeviceQuiet = async (deviceId, updates) => {
    const matchedDev = devices.find((d) => d.device_id === deviceId);
    const payload = matchedDev?.updated_at && !Object.prototype.hasOwnProperty.call(updates, 'expected_updated_at')
      ? { ...updates, expected_updated_at: matchedDev.updated_at }
      : updates;
    try {
      const res = await commanderFetch(`/api/commander/displays/${encodeURIComponent(deviceId)}/config`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => null);
      if (isConcurrentConflict(res, json)) {
        setToast({ type: 'error', text: CONFLICT_TOAST });
        await fetchData();
        return { ok: false, conflict: true, message: CONFLICT_TOAST };
      }
      if (!res.ok || !json?.success) {
        const message = extractError(json, 'Failed To Save TV Settings');
        setToast({ type: 'error', text: message });
        return { ok: false, message };
      }
      const successMsg = updates.clock_view !== undefined
        ? 'TV Clock Layout Saved'
        : updates.audio_profile
        ? 'TV Audio Profile Saved'
        : (updates.tv_schedule ? 'TV Schedule Saved' : 'TV Schedule Cleared');
      setToast({ type: 'success', text: successMsg });
      broadcastChange('displays');
      broadcastTvSignal(venueId, 'config', { device_id: deviceId });
      await fetchData();
      return { ok: true };
    } catch {
      setToast({
        type: 'error',
        text: updates.audio_profile ? 'Failed To Save TV Settings' : 'Network Error Saving TV Schedule',
      });
      return { ok: false, message: 'Network Error. Try Again.' };
    }
  };

  const handleSendToTv = async (key, screen, tournamentId, title, deviceId) => {
    if (sendInFlight.current || !screen) return;
    const target = devices.find(d => d.device_id === deviceId);
    const deviceName = target?.device_name || deviceId;
    sendInFlight.current = true;
    setSendState(prev => ({ ...prev, [key]: { status: 'sending', deviceName } }));
    try {
      const updates = { display_mode: screen };
      if (screen === 'clock') updates.clock_tournament_id = tournamentId || null;
      if (target?.updated_at) updates.expected_updated_at = target.updated_at;
      const res = await commanderFetch(`/api/commander/displays/${encodeURIComponent(deviceId)}/config`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updates),
      });
      const json = await res.json().catch(() => null);
      if (isConcurrentConflict(res, json)) {
        setSendState(prev => ({ ...prev, [key]: { status: 'failed', deviceName, message: CONFLICT_TOAST } }));
        setToast({ type: 'error', text: CONFLICT_TOAST });
        await fetchData();
      } else if (!res.ok || !json?.success) {
        const message = extractError(json, 'Failed To Send Screen');
        setSendState(prev => ({ ...prev, [key]: { status: 'failed', deviceName, message } }));
        setToast({ type: 'error', text: `${title} Not Sent To ${deviceName}: ${message}` });
      } else {
        setSendState(prev => ({ ...prev, [key]: { status: 'sent', deviceName } }));
        setToast({ type: 'success', text: `${title} Sent To ${deviceName}` });
        broadcastChange('displays');
        broadcastTvSignal(venueId, 'config', { device_id: deviceId, screen });
        fetchData();
      }
    } catch {
      setSendState(prev => ({ ...prev, [key]: { status: 'failed', deviceName, message: 'Network Error' } }));
      setToast({ type: 'error', text: `Network Error Sending ${title} To ${deviceName}` });
    } finally {
      sendInFlight.current = false;
      setTimeout(() => setSendState(prev => {
        if (prev[key]?.status === 'sending') return prev;
        const next = { ...prev };
        delete next[key];
        return next;
      }), 6000);
    }
  };

  const handleResetAllTvs = async () => {
    if (!venueId || resetInFlight.current || takeoverBusy) return;
    const ok = await requestConfirm({
      title: 'Reset All TVs To Standard',
      message: 'Clear Any Active Takeover And Return Every Paired TV To Its Standard Screen? TVs With No Saved Standard Go To The Default Playlist (Waitlist, High Hand, Promotions). Schedules Stay On.',
      confirmLabel: 'Reset All TVs',
      destructive: true,
    });
    if (!ok || resetInFlight.current) return;
    resetInFlight.current = true;
    setTakeoverBusy('reset_all_tvs');
    setResetState({ status: 'working' });
    try {
      const res = await commanderFetch('/api/commander/displays/takeover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'reset_all_tvs',
          ...(takeoverTargetZone ? { target_zone: takeoverTargetZone } : {}),
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        const message = extractError(json, 'Failed To Reset TVs');
        setResetState({ status: 'failed', message });
        setToast({ type: 'error', text: message });
      } else {
        const d = apiData(json);
        const list = asArray(d.devices);
        const failed = list.filter(r => !r.ok).length;
        setActiveTakeover(null);
        if (d.last_fleet_snapshot) setLastFleetSnapshot(d.last_fleet_snapshot);
        setResetState({ status: failed ? 'partial' : 'done', devices: list });
        setToast({ type: failed ? 'error' : 'success', text: failed ? `${list.length - failed} Of ${list.length} TVs Reset. ${failed} Failed.` : `${list.length} ${list.length === 1 ? 'TV' : 'TVs'} Reset To Standard` });
        broadcastChange('displays');
        await fetchData();
      }
    } catch {
      setResetState({ status: 'failed', message: 'Network Error Resetting TVs' });
      setToast({ type: 'error', text: 'Network Error Resetting TVs' });
    } finally {
      resetInFlight.current = false;
      setTakeoverBusy(null);
    }
  };

  const clearPairingQueryParams = useCallback(() => {
    if (queryPairCode || claimTvCode || claimTvDeviceId) {
      router.replace('/commander/displays', undefined, { shallow: true }).catch(() => {});
    }
  }, [queryPairCode, claimTvCode, claimTvDeviceId, router]);

  const handleReplaceStick = async (dev) => {
    const ok = await requestConfirm({
      title: 'Replace Hardware Stick',
      message: `Revoke The Old Stick On ${dev.device_name || dev.device_id}, Preserve All Display Settings, Zones, Schedules, And Impressions, And Immediately Generate A Fresh Pairing QR / Code For The Replacement Stick?`,
      confirmLabel: 'Replace Stick',
      destructive: true,
    });
    if (!ok) return;
    setUpdatingDeviceId(dev.device_id);
    try {
      const res = await commanderFetch(`/api/commander/displays/${encodeURIComponent(dev.device_id)}/config`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'unpair_stick' }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setToast({ type: 'error', text: extractError(json, 'Failed To Unpair Old TV Stick') });
      } else {
        setToast({
          type: 'success',
          text: `${dev.device_name || 'TV'} Ready For Replacement Stick. Scan QR Or Enter Code Now.`,
        });
        broadcastChange('displays');
        if (venueId) broadcastTvSignal(venueId, 'config', { device_id: dev.device_id, unpaired: true });
        await fetchData();
        setDiagnosticsDeviceId('');
        setPairTargetDevice(dev);
        setShowPairForm(true);
      }
    } catch {
      setToast({ type: 'error', text: 'Network Error Starting Hardware Stick Swap' });
    } finally {
      setUpdatingDeviceId(null);
    }
  };

  const handleUnpairStick = async (dev) => {
    const ok = await requestConfirm({
      title: 'Unpair TV Stick',
      message: `Unpair The Physical TV Stick From ${dev.device_name || dev.device_id}? Its Signed Access Is Revoked Immediately, While Your Screen Assignment, Schedule, Rotation, Overscan, And Audio Settings Stay Saved Ready For A Replacement Stick.`,
      confirmLabel: 'Unpair Stick',
      destructive: true,
    });
    if (!ok) return;
    setUpdatingDeviceId(dev.device_id);
    try {
      const res = await commanderFetch(`/api/commander/displays/${encodeURIComponent(dev.device_id)}/config`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'unpair_stick' }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setToast({ type: 'error', text: extractError(json, 'Failed To Unpair TV Stick') });
      } else {
        setToast({
          type: 'success',
          text: `${dev.device_name || 'TV'} Stick Unpaired. Settings Saved Ready For Reconnect.`,
        });
        broadcastChange('displays');
        if (venueId) broadcastTvSignal(venueId, 'config', { device_id: dev.device_id, unpaired: true });
        await fetchData();
      }
    } catch {
      setToast({ type: 'error', text: 'Network Error Unpairing TV Stick' });
    } finally {
      setUpdatingDeviceId(null);
    }
  };

  const handleRemoveDevice = async (deviceId, deviceName, isTv = true) => {
    const ok = await requestConfirm({
      title: 'Remove TV Device',
      message: `Permanently Remove ${deviceName || deviceId} From This Room? Its Saved Settings, Playlist, And Signed Access Are Deleted Immediately.`,
      confirmLabel: isTv ? 'Remove TV' : 'Remove Device',
      destructive: true,
      timeoutMs: 30000,
    });
    if (!ok) return;
    setUpdatingDeviceId(deviceId);
    try {
      const res = await commanderFetch(`/api/commander/displays/${encodeURIComponent(deviceId)}/config`, {
        method: 'DELETE',
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setToast({ type: 'error', text: extractError(json, 'Failed To Remove TV Device') });
        if (res.status === 404) {
          setDevices((prev) => prev.filter((d) => d.device_id !== deviceId));
          await fetchData();
        }
      } else {
        setDevices((prev) => {
          const remaining = prev.filter((d) => d.device_id !== deviceId);
          if (selectedZoneFilter) {
            const hasRemainingInZone = remaining.some((d) => {
              const z = deviceZoneOf(d);
              return selectedZoneFilter === '__unassigned__' ? !z : z === selectedZoneFilter;
            });
            if (!hasRemainingInZone) setSelectedZoneFilter('');
          }
          return remaining;
        });
        if (diagnosticsDeviceId === deviceId) setDiagnosticsDeviceId('');
        if (commissioningDevice?.device_id === deviceId) setCommissioningDevice(null);
        if (pairTargetDevice?.device_id === deviceId) {
          setPairTargetDevice(null);
          setShowPairForm(false);
        }
        if (highlightedDeviceId === deviceId) setHighlightedDeviceId('');
        broadcastChange('displays');
        if (venueId) broadcastTvSignal(venueId, 'config', { device_id: deviceId, removed: true, unpaired: true });
        setToast({ type: 'success', text: `${deviceName || 'Display'} Removed` });
        await fetchData();
      }
    } catch {
      setToast({ type: 'error', text: 'Network Error Removing TV Device' });
    } finally {
      setUpdatingDeviceId(null);
    }
  };

  const toggleDeviceScreen = (dev, screenVal) => {
    const current = asArray(dev.rotation_screens);
    const next = current.includes(screenVal)
      ? current.filter(s => s !== screenVal)
      : [...current, screenVal];
    if (next.length === 0) return;
    handleUpdateDeviceConfig(dev.device_id, { rotation_screens: next });
  };

  const combinedTournamentId = selectedTournamentId || activeTournaments[0]?.id || '';
  const onlineCount = devices.filter(d => d.is_online).length;
  const offlineCount = devices.length - onlineCount;
  const tvList = devices.filter(isTvDevice);
  const outdatedTvCount = tvList.filter(d => isTvVersionOutdated(d.config?.telemetry?.app_version, serverVersion)).length;
  const outdatedApkCount = tvList.filter(d => isFireTvApkOutdated(d.config?.telemetry?.native_app_version)).length;
  const canaryTvCount = tvList.filter(d => d.config?.is_canary === true).length;
  const canOperateTakeovers = !staffRole || SUPERVISOR_ROLES.includes(staffRole);
  const canResetTvs = !staffRole || MANAGER_ROLES.includes(staffRole);
  const formatSeen = (iso) => {
    const t = iso ? new Date(iso) : null;
    if (!t || Number.isNaN(t.getTime())) return null;
    try {
      return t.toLocaleString('en-US', { timeZone: timeZone || undefined, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    } catch {
      return t.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    }
  };
  // Every screen row's Send To TV control. `screen` null: link-only row.
  const sendProps = (key, screen, title, tournamentId = null) => ({
    send: {
      controlId: key,
      title,
      screen,
      tvs: tvList,
      state: sendState[key],
      busy: Boolean(Object.values(sendState).some(v => v?.status === 'sending')),
      onSend: (deviceId) => handleSendToTv(key, screen, tournamentId, title, deviceId),
    },
  });

  return (
    <CommanderLayout title={clockOnly ? 'Tournament Clocks' : 'TV Displays'} backHref={clockOnly ? '/commander/dashboard?card=tournaments' : '/commander/dashboard?card=displays'}>
      <SEOHead
        title={clockOnly ? 'Commander - Tournament Clocks' : 'Commander - Displays Hub'}
        description="Club Commander Poker Room Management Tool."
        noindex={true}
      />
      <CobaltWorkspace section="displays" navigation={!clockOnly} className={cobaltStyles.workspace}>

        <PageBar
          title={clockOnly ? "Tournament Clocks" : "Display Management"}
          summary={clockOnly ? 'Create Clock Presets, Preview Events And Manage Tournament Screens.' : 'Choose A Screen, Preview It, Or Copy Its TV Link. Pair A Device To Control It Remotely.'}
          steps={clockOnly ? CLOCK_STEPS : DISPLAY_STEPS}
          className="px-4 pt-2 pb-1"
        >
          {!clockOnly && venueId && <AutomationPauseBanner venueId={venueId} staff={staff} onNotify={setToast} />}
        </PageBar>

        {!clockOnly && <div className={cobaltStyles.content}>
          <CobaltMetrics items={[
            { label: 'Paired TVs', value: loading ? 'Loading...' : tvList.length, icon: Tv },
            { label: 'Devices Online', value: loading ? 'Loading...' : onlineCount, icon: Wifi },
            { label: 'Devices Offline', value: loading ? 'Loading...' : offlineCount, icon: WifiOff, tone: offlineCount > 0 ? 'danger' : undefined },
            { label: 'TV Updates Available', value: loading ? 'Loading...' : outdatedTvCount, icon: RotateCw },
          ]} />
          <nav aria-label="TV Display Sections" className={cobaltStyles.toolGrid}>
            <CobaltToolLink href="#display-devices" label="Connected Devices" description="Pair TVs And Set Playlists" icon={Tv} />
            <CobaltToolLink href="#display-boards" label="Room Screens" description="Waitlist, Announcements And More" icon={Monitor} />
            <CobaltToolLink href="#display-clocks" label="Tournament Clocks" description="Find A Clock By Event" icon={Timer} />
            <CobaltToolLink href="#display-combined" label="Combined Screens" description="Show Multiple Boards Together" icon={LayoutGrid} />
          </nav>
        </div>}
        {toast && (
          <div className="fixed top-24 right-4 left-4 sm:left-auto sm:max-w-sm z-[9999]">
            <div role={toast.type === 'success' ? 'status' : 'alert'} className={`rounded-xl px-4 py-3 text-sm font-semibold border bg-[#0A1829] shadow-2xl ${
              toast.type === 'success'
                ? 'border-[#1054AE]/60 text-[#F2F7FF]'
                : 'border-[#EF4444]/60 text-[#EF4444]'
            }`}>
              {toast.text}
            </div>
          </div>
        )}

        {!clockOnly && <>
        {/* Room-Wide TV Takeover & Fleet Control */}
        <div className="px-4 pb-4">
          <details className="cmd-hub-group bg-[#0A1829] rounded-xl border border-[#445E77] p-4 space-y-3">
            <summary className="cursor-pointer font-bold text-[#F2F7FF]">Room-Wide TV Controls {activeEmergency?.id && <span className="text-[#EF4444]">· Emergency Notice Active</span>} {activeTakeover?.id && <span className="text-[#F2F7FF]">· Takeover Active</span>}</summary>
            {activeEmergency?.id && (
              <div
                role="alert"
                data-testid="active-emergency-banner"
                className="rounded-xl border-2 border-[#EF4444] bg-[#2A0A0A] p-3.5 flex flex-wrap items-center justify-between gap-3"
              >
                <div className="flex items-start gap-2.5 min-w-0">
                  <ShieldAlert className="w-5 h-5 text-[#EF4444] shrink-0 mt-0.5" aria-hidden="true" />
                  <div className="min-w-0">
                    <p className="text-sm font-black text-[#FFFFFF]">
                      Emergency Notice Live: {activeEmergency.headline || activeEmergency.title}
                    </p>
                    {(activeEmergency.message || activeEmergency.subtext) && (
                      <p className="text-xs text-[#F2F7FF] mt-0.5">
                        {activeEmergency.message || activeEmergency.subtext}
                      </p>
                    )}
                  </div>
                </div>
                <SatinButton
                  variant="danger"
                  size="sm"
                  disabled={Boolean(takeoverBusy) || !canOperateTakeovers}
                  title={!canOperateTakeovers ? 'Owners, Managers, And Floor Supervisors Only' : undefined}
                  onClick={handleClearEmergency}
                  className="min-h-[44px] px-4 text-xs font-bold flex items-center gap-1.5"
                >
                  <XCircle className="w-4 h-4" aria-hidden="true" />
                  {takeoverBusy === 'clear_emergency' ? 'Clearing...' : 'Clear Emergency Notice'}
                </SatinButton>
              </div>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-lg bg-[#132A42] border border-[#1054AE]/40 flex items-center justify-center shrink-0">
                  <Radio className="w-4 h-4 text-[#F2F7FF]" />
                </div>
                <div>
                  <h2 className="text-sm font-bold text-[#F2F7FF]">
                    Room-Wide TV Takeover &amp; Fleet Control
                  </h2>
                  <p className="text-xs text-[#9FB3C8]">
                    Instant 1-Tap Takeover Blasts And Remote Reload Across All Live Room TVs
                  </p>
                </div>
              </div>
              {activeTakeover?.id && (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#1054AE]/15 border border-[#1054AE]/50 text-xs font-bold text-[#F2F7FF]">
                  Live: {activeTakeover.headline}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pb-1">
              <label htmlFor="takeover-target-zone-select" className="text-xs font-semibold text-[#BDD0E2]">
                Target TV Zone
              </label>
              <select
                id="takeover-target-zone-select"
                data-testid="takeover-target-zone-select"
                value={takeoverTargetZone}
                onChange={(e) => setTakeoverTargetZone(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg bg-[#040D18] border border-[#445E77] text-xs font-semibold text-white"
              >
                <option value="">All Room TVs</option>
                {STANDARD_TV_ZONES.map((z) => (
                  <option key={z.value} value={z.value}>{z.label}</option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <SatinButton variant="primary"
                type="button"
                disabled={Boolean(takeoverBusy) || !venueId || !canOperateTakeovers}
                title={!canOperateTakeovers ? 'Owners, Managers, And Floor Supervisors Only' : undefined}
                onClick={() => handleTakeoverBlast({
                  kind: 'high_hand',
                  headline: 'High Hand Winner!',
                  subtext: 'Congratulations To Our New Live High Hand Leader',
                  duration_seconds: 15,
                })}
                className="px-3 py-2.5 rounded-lg border border-[#1054AE]/50 text-[#F2F7FF] text-xs font-bold flex items-center justify-center gap-1.5 hover:bg-[#193554] disabled:opacity-50"
              >
                <Trophy className="w-4 h-4 shrink-0" />
                {takeoverBusy === 'high_hand' ? 'Sending...' : 'High Hand Winner'}
              </SatinButton>

              <SatinButton variant="danger"
                type="button"
                disabled={Boolean(takeoverBusy) || !venueId || !canOperateTakeovers}
                title={!canOperateTakeovers ? 'Owners, Managers, And Floor Supervisors Only' : undefined}
                onClick={() => handleTakeoverBlast({
                  kind: 'bbj',
                  headline: 'Bad Beat Jackpot Hit!',
                  subtext: 'All Qualifying Tables Hold Action For Floor Verification',
                  duration_seconds: 25,
                })}
                className="px-3 py-2.5 rounded-lg border border-[#EF4444]/50 text-[#EF4444] text-xs font-bold flex items-center justify-center gap-1.5 hover:bg-[#EF4444]/25 disabled:opacity-50"
              >
                <Sparkles className="w-4 h-4 shrink-0" />
                {takeoverBusy === 'bbj' ? 'Sending...' : 'Bad Beat Jackpot'}
              </SatinButton>

              <SatinButton variant="primary"
                type="button"
                disabled={Boolean(takeoverBusy) || !venueId || !canOperateTakeovers}
                title={!canOperateTakeovers ? 'Owners, Managers, And Floor Supervisors Only' : undefined}
                onClick={() => handleTakeoverBlast({
                  kind: 'break',
                  headline: 'Tournament Break',
                  subtext: 'Please Return To Your Seats When Play Resumes',
                  duration_seconds: 15,
                })}
                className="px-3 py-2.5 rounded-lg border border-[#1054AE]/50 text-[#F2F7FF] text-xs font-bold flex items-center justify-center gap-1.5 hover:bg-[#193554] disabled:opacity-50"
              >
                <Clock className="w-4 h-4 shrink-0" />
                {takeoverBusy === 'break' ? 'Sending...' : 'Tournament Break'}
              </SatinButton>

              <SatinButton variant={showCustomAlert ? 'primary' : 'secondary'}
                type="button"
                disabled={Boolean(takeoverBusy) || !venueId || !canOperateTakeovers}
                title={!canOperateTakeovers ? 'Owners, Managers, And Floor Supervisors Only' : undefined}
                onClick={() => setShowCustomAlert(v => !v)}
                className={`px-3 py-2.5 rounded-lg border text-xs font-bold flex items-center justify-center gap-1.5 disabled:opacity-50 ${
                  showCustomAlert
                    ? 'border-[#1054AE] text-white'
                    : 'border-[#445E77] text-[#F2F7FF] hover:bg-[#193554]'
                }`}
              >
                <Megaphone className="w-4 h-4 shrink-0" />
                Custom Alert
              </SatinButton>
            </div>

            {showCustomAlert && (
              <form
                onSubmit={handleCustomAlertSubmit}
                className="bg-[#040D18] rounded-xl border border-[#2A4560] p-3 space-y-2.5"
              >
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <div className="sm:col-span-2">
                    <label htmlFor="display-alert-headline" className="block text-xs font-semibold text-[#BDD0E2] mb-1">
                      Alert Headline
                    </label>
                    <input
                      id="display-alert-headline"
                      type="text"
                      maxLength={120}
                      value={customAlert.headline}
                      onChange={e => setCustomAlert(p => ({ ...p, headline: e.target.value }))}
                      placeholder="Seat Open On Table 4"
                      className="w-full px-3 py-2 rounded-lg bg-[#0A1829] border border-[#445E77] text-xs text-[#F2F7FF]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[#BDD0E2] mb-1">
                      Amount Badge (Optional)
                    </label>
                    <input
                      type="text"
                      maxLength={40}
                      value={customAlert.amount}
                      onChange={e => setCustomAlert(p => ({ ...p, amount: e.target.value }))}
                      placeholder="$500"
                      className="w-full px-3 py-2 rounded-lg bg-[#0A1829] border border-[#445E77] text-xs text-[#F2F7FF]"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-semibold text-[#BDD0E2] mb-1">
                      Subtext (Optional)
                    </label>
                    <input
                      type="text"
                      maxLength={240}
                      value={customAlert.subtext}
                      onChange={e => setCustomAlert(p => ({ ...p, subtext: e.target.value }))}
                      placeholder="Please Check In At The Brush Desk"
                      className="w-full px-3 py-2 rounded-lg bg-[#0A1829] border border-[#445E77] text-xs text-[#F2F7FF]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[#BDD0E2] mb-1">
                      Duration
                    </label>
                    <select
                      value={customAlert.duration_seconds}
                      onChange={e => setCustomAlert(p => ({ ...p, duration_seconds: Number(e.target.value) }))}
                      className="w-full px-3 py-2 rounded-lg bg-[#0A1829] border border-[#445E77] text-xs text-[#F2F7FF]"
                    >
                      <option value={10}>10 Seconds</option>
                      <option value={15}>15 Seconds</option>
                      <option value={30}>30 Seconds</option>
                      <option value={60}>60 Seconds</option>
                    </select>
                  </div>
                </div>
                {/* Live Alert Banner Preview matching TvTakeoverOverlay TV typography */}
                <div
                  data-testid="live-alert-banner-preview"
                  className="rounded-2xl border-2 border-[#1054AE] bg-[#0A1829] overflow-hidden text-center"
                >
                  <div className="w-full h-1.5 bg-[#132A42]">
                    <div className="h-full w-3/4 bg-[#1054AE]" />
                  </div>
                  <div className="px-4 py-4 flex flex-col items-center gap-2">
                    <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#1054AE]/20 border border-[#1054AE] text-[11px] font-extrabold uppercase tracking-[0.2em] text-[#F2F7FF]">
                      <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                      Live TV Alert Preview
                    </span>
                    <p className="text-xl sm:text-2xl font-black text-[#F2F7FF] leading-tight break-words max-w-full">
                      {customAlert.headline.trim() || 'Seat Open On Table 4'}
                    </p>
                    {customAlert.amount.trim() && (
                      <span className="inline-flex items-center px-4 py-1 rounded-xl bg-[#132A42] border border-[#1054AE] text-xl font-black tabular-nums text-[#FFFFFF]">
                        {customAlert.amount.trim()}
                      </span>
                    )}
                    <p className="text-xs sm:text-sm font-semibold text-[#BDD0E2] max-w-xl break-words">
                      {customAlert.subtext.trim() || 'Please Check In At The Brush Desk'}
                    </p>
                    <span className="text-[11px] font-bold px-3 py-1 rounded-full bg-[#132A42] border border-[#445E77] text-[#DCE8F5] tabular-nums">
                      Returning To Live Board In {Number(customAlert.duration_seconds) || 15}s
                    </span>
                  </div>
                </div>
                <div className="flex justify-end gap-2 pt-1">
                  <SatinButton variant="secondary"
                    type="button"
                    onClick={() => setShowCustomAlert(false)}
                    className="px-3 py-1.5 rounded-lg text-[#BDD0E2] text-xs font-semibold"
                  >
                    Cancel
                  </SatinButton>
                  <SatinButton variant="primary"
                    type="submit"
                    disabled={Boolean(takeoverBusy)}
                    className="px-4 py-1.5 rounded-lg text-white text-xs font-bold disabled:opacity-50"
                  >
                    {takeoverBusy === 'announcement' ? 'Launching...' : 'Broadcast Custom Alert'}
                  </SatinButton>
                </div>
              </form>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#445E77]/40">
              <SatinButton variant="secondary"
                type="button"
                disabled={Boolean(takeoverBusy) || !venueId || !canOperateTakeovers}
                title={!canOperateTakeovers ? 'Owners, Managers, And Floor Supervisors Only' : undefined}
                onClick={handleClearTakeover}
                className="px-3 py-2 rounded-lg border border-[#445E77] text-[#BDD0E2] text-xs font-semibold flex items-center gap-1.5 hover:text-white disabled:opacity-50"
              >
                <XCircle className="w-4 h-4 text-[#EF4444]" />
                {takeoverBusy === 'clear' ? 'Clearing...' : 'Clear Active Takeover'}
              </SatinButton>
              <SatinButton variant="primary"
                type="button"
                disabled={Boolean(takeoverBusy) || !venueId || !canOperateTakeovers}
                title={!canOperateTakeovers ? 'Owners, Managers, And Floor Supervisors Only' : undefined}
                onClick={() => handleRemoteReloadAll()}
                className="px-3.5 py-2 rounded-lg hover:bg-[#1054AE] text-white text-xs font-bold flex items-center gap-1.5 disabled:opacity-50"
              >
                <RotateCw className={`w-4 h-4 ${takeoverBusy === 'reload_all' ? 'animate-spin' : ''}`} />
                {takeoverBusy === 'reload_all' ? 'Reloading Displays...' : 'Remote Reload All Displays'}
              </SatinButton>
            </div>

            <div className="pt-2 border-t border-[#445E77]/40 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-[#9FB3C8] max-w-md">
                  Sticky High-Contrast Safety Override Shown Above All Dimmed Screens And Takeovers Until Cleared. Owners, Managers, And Floor Supervisors.
                </p>
                <SatinButton
                  variant="danger"
                  size="sm"
                  disabled={Boolean(takeoverBusy) || !venueId || !canOperateTakeovers}
                  title={!canOperateTakeovers ? 'Owners, Managers, And Floor Supervisors Only' : undefined}
                  onClick={() => setShowEmergencyForm(v => !v)}
                  className="min-h-[44px] px-3.5 text-xs font-bold flex items-center gap-1.5"
                >
                  <ShieldAlert className="w-4 h-4" aria-hidden="true" />
                  Emergency Room Notice
                </SatinButton>
              </div>
              {showEmergencyForm && (
                <form
                  onSubmit={handleBroadcastEmergency}
                  aria-label="Emergency Room Notice Form"
                  className="bg-[#2A0A0A]/80 rounded-xl border border-[#EF4444]/60 p-3 space-y-2.5"
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] font-semibold text-[#F2F7FF] mr-1">Quick Presets:</span>
                    {EMERGENCY_PRESETS.map((preset) => (
                      <SatinChip
                        key={preset.category}
                        selected={emergencyDraft.category === preset.category}
                        onClick={() => setEmergencyDraft({
                          category: preset.category,
                          headline: preset.headline,
                          message: preset.message,
                        })}
                        className="min-h-[34px] px-2.5 text-[11px] font-bold"
                      >
                        {preset.label}
                      </SatinChip>
                    ))}
                  </div>
                  <div>
                    <label htmlFor="emergency-notice-title" className="block text-xs font-semibold text-[#F2F7FF] mb-1">
                      Emergency Notice Title
                    </label>
                    <input
                      id="emergency-notice-title"
                      type="text"
                      maxLength={120}
                      value={emergencyDraft.headline}
                      onChange={e => setEmergencyDraft(p => ({ ...p, headline: e.target.value }))}
                      placeholder="Severe Weather Shelter Advisory"
                      className="w-full px-3 py-2 rounded-lg bg-[#040D18] border border-[#EF4444]/50 text-xs text-[#FFFFFF]"
                    />
                  </div>
                  <div>
                    <label htmlFor="emergency-notice-message" className="block text-xs font-semibold text-[#F2F7FF] mb-1">
                      Instructions For Players &amp; Staff
                    </label>
                    <input
                      id="emergency-notice-message"
                      type="text"
                      maxLength={400}
                      value={emergencyDraft.message}
                      onChange={e => setEmergencyDraft(p => ({ ...p, message: e.target.value }))}
                      placeholder="Please Pause Action And Follow Floor Staff To Designated Safe Areas."
                      className="w-full px-3 py-2 rounded-lg bg-[#040D18] border border-[#EF4444]/50 text-xs text-[#FFFFFF]"
                    />
                  </div>
                  {/* Live Emergency Banner Preview */}
                  <div
                    data-testid="live-emergency-banner-preview"
                    className="rounded-2xl border-2 border-[#EF4444] bg-[#2A0A0A] overflow-hidden text-center"
                  >
                    <div className="px-3 py-1.5 bg-[#EF4444] text-[11px] font-black uppercase tracking-[0.2em] text-[#FFFFFF]">
                      Emergency Room Override Preview
                    </div>
                    <div className="px-4 py-3 space-y-1">
                      <p className="text-lg font-black text-[#FFFFFF] break-words">
                        {emergencyDraft.headline.trim() || 'Severe Weather Shelter Advisory'}
                      </p>
                      <p className="text-xs font-bold text-[#F2F7FF] break-words">
                        {emergencyDraft.message.trim() || 'Please Pause Action And Follow Floor Staff To Designated Safe Areas.'}
                      </p>
                    </div>
                  </div>
                  <div className="flex justify-end gap-2">
                    <SatinButton
                      variant="secondary"
                      size="sm"
                      onClick={() => setShowEmergencyForm(false)}
                      className="min-h-[44px] px-3.5 text-xs font-semibold"
                    >
                      Cancel
                    </SatinButton>
                    <SatinButton
                      type="submit"
                      variant="danger"
                      size="sm"
                      disabled={Boolean(takeoverBusy)}
                      className="min-h-[44px] px-4 text-xs font-bold flex items-center gap-1.5"
                    >
                      <ShieldAlert className="w-4 h-4" aria-hidden="true" />
                      {takeoverBusy === 'emergency' ? 'Broadcasting...' : 'Broadcast Emergency Notice'}
                    </SatinButton>
                  </div>
                </form>
              )}
            </div>

            <div className="pt-2 border-t border-[#445E77]/40 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Globe className="w-4 h-4 text-[#F2F7FF] shrink-0" aria-hidden="true" />
                  <div>
                    <label htmlFor="bilingual-tv-display-select" className="block text-xs font-bold text-[#F2F7FF]">
                      Bilingual TV Display (EN / ES)
                    </label>
                    <p className="text-[11px] text-[#9FB3C8]">
                      Rotates Or Shows Dual English And Spanish Labels Across Room TV Displays.
                    </p>
                  </div>
                </div>
                <select
                  id="bilingual-tv-display-select"
                  aria-label="Bilingual TV Display (EN / ES)"
                  value={bilingualMode}
                  disabled={!venueId || savingBilingual || !canOperateTakeovers}
                  title={!canOperateTakeovers ? 'Owners, Managers, And Floor Supervisors Only' : undefined}
                  onChange={(e) => handleBilingualModeChange(e.target.value)}
                  className="px-3 py-2 rounded-lg bg-[#040D18] border border-[#445E77] text-xs font-semibold text-[#F2F7FF] min-h-[44px]"
                >
                  {BILINGUAL_TV_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                  ))}
                </select>
              </div>
            </div>

            <div className="pt-2 border-t border-[#445E77]/40 space-y-2.5" data-testid="tv-floor-automation-controls">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-xs font-bold text-[#F2F7FF]">Room-Close &amp; High-Hand TV Automation</p>
                  <p className="text-[11px] text-[#9FB3C8]">
                    Auto-Dim All TVs When The Room Closes Or Auto-Celebrate Verified High Hands On Floor TVs.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <SatinChip
                    selected={tvAutomation.auto_dim_when_room_closed}
                    disabled={!venueId || savingAutomation || !canOperateTakeovers}
                    title={!canOperateTakeovers ? 'Owners, Managers, And Floor Supervisors Only' : undefined}
                    data-testid="tv-auto-dim-closed-chip"
                    onClick={() => handleSaveTvAutomation({ auto_dim_when_room_closed: !tvAutomation.auto_dim_when_room_closed })}
                    className="min-h-[38px] px-3 text-xs font-semibold"
                  >
                    Auto-Dim When Room Closed
                  </SatinChip>
                  <SatinChip
                    selected={tvAutomation.auto_high_hand_takeover}
                    disabled={!venueId || savingAutomation || !canOperateTakeovers}
                    title={!canOperateTakeovers ? 'Owners, Managers, And Floor Supervisors Only' : undefined}
                    data-testid="tv-auto-hh-takeover-chip"
                    onClick={() => handleSaveTvAutomation({ auto_high_hand_takeover: !tvAutomation.auto_high_hand_takeover })}
                    className="min-h-[38px] px-3 text-xs font-semibold"
                  >
                    Auto High-Hand Takeover
                  </SatinChip>
                  <SatinChip
                    selected={tvAutomation.auto_bbj_takeover}
                    disabled={!venueId || savingAutomation || !canOperateTakeovers}
                    title={!canOperateTakeovers ? 'Owners, Managers, And Floor Supervisors Only' : undefined}
                    data-testid="tv-auto-bbj-takeover-chip"
                    onClick={() => handleSaveTvAutomation({ auto_bbj_takeover: !tvAutomation.auto_bbj_takeover })}
                    className="min-h-[38px] px-3 text-xs font-semibold"
                  >
                    Auto BBJ Takeover
                  </SatinChip>
                  <SatinChip
                    selected={tvAutomation.auto_tournament_takeover}
                    disabled={!venueId || savingAutomation || !canOperateTakeovers}
                    title={!canOperateTakeovers ? 'Owners, Managers, And Floor Supervisors Only' : undefined}
                    data-testid="tv-auto-ft-takeover-chip"
                    onClick={() => handleSaveTvAutomation({ auto_tournament_takeover: !tvAutomation.auto_tournament_takeover })}
                    className="min-h-[38px] px-3 text-xs font-semibold"
                  >
                    Auto Final Table Takeover
                  </SatinChip>
                  <SatinChip
                    selected={tvAutomation.auto_new_game_takeover}
                    disabled={!venueId || savingAutomation || !canOperateTakeovers}
                    title={!canOperateTakeovers ? 'Owners, Managers, And Floor Supervisors Only' : undefined}
                    data-testid="tv-auto-new-game-takeover-chip"
                    onClick={() => handleSaveTvAutomation({ auto_new_game_takeover: !tvAutomation.auto_new_game_takeover })}
                    className="min-h-[38px] px-3 text-xs font-semibold"
                  >
                    Auto New Game Takeover
                  </SatinChip>
                  <SatinChip
                    selected={tvAutomation.low_bandwidth_mode}
                    disabled={!venueId || savingAutomation || !canOperateTakeovers}
                    title={!canOperateTakeovers ? 'Owners, Managers, And Floor Supervisors Only' : undefined}
                    data-testid="tv-low-bandwidth-chip"
                    onClick={() => handleSaveTvAutomation({ low_bandwidth_mode: !tvAutomation.low_bandwidth_mode })}
                    className="min-h-[38px] px-3 text-xs font-semibold"
                  >
                    Low-Bandwidth Mode
                  </SatinChip>
                  {tvAutomation.auto_high_hand_takeover && (
                    <select
                      aria-label="Auto High-Hand Takeover Zone"
                      data-testid="tv-auto-hh-zone-select"
                      value={tvAutomation.high_hand_takeover_zone}
                      disabled={!venueId || savingAutomation || !canOperateTakeovers}
                      title={!canOperateTakeovers ? 'Owners, Managers, And Floor Supervisors Only' : undefined}
                      onChange={(e) => handleSaveTvAutomation({ high_hand_takeover_zone: e.target.value })}
                      className="px-2.5 py-1.5 rounded-lg bg-[#040D18] border border-[#445E77] text-xs font-semibold text-white min-h-[38px]"
                    >
                      <option value="">All Room TVs</option>
                      {STANDARD_TV_ZONES.map((z) => (
                        <option key={z.value} value={z.value}>{z.label}</option>
                      ))}
                    </select>
                  )}
                </div>
              </div>
            </div>

            {/* Floor PA Voice Announcement Composer */}
            <form
              onSubmit={handleBroadcastVoicePa}
              data-testid="tv-floor-pa-form"
              className="pt-2 border-t border-[#445E77]/40 space-y-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Volume2 className="w-4 h-4 text-[#F2F7FF] shrink-0" aria-hidden="true" />
                  <div>
                    <label htmlFor="tv-floor-pa-input" className="block text-xs font-bold text-[#F2F7FF]">
                      Floor PA Voice Announcement
                    </label>
                    <p className="text-[11px] text-[#9FB3C8]">
                      Speaks Over Paired TVs With Voice Callouts Enabled{takeoverTargetZone ? ` (${tvZoneLabel(takeoverTargetZone)})` : ' (All Room TVs)'}.
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap gap-1">
                  {[
                    'Waitlist Registration Is Now Open',
                    'Tournament Seating Is Now Open',
                    'Color-Up Starting After Current Hand',
                  ].map((phrase) => (
                    <SatinChip
                      key={phrase}
                      selected={paMessage === phrase}
                      disabled={!canOperateTakeovers || paBusy}
                      onClick={() => setPaMessage(phrase)}
                      className="min-h-[32px] px-2 text-[11px] font-semibold"
                    >
                      {phrase}
                    </SatinChip>
                  ))}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  id="tv-floor-pa-input"
                  data-testid="tv-floor-pa-input"
                  type="text"
                  maxLength={180}
                  value={paMessage}
                  disabled={!venueId || paBusy || !canOperateTakeovers}
                  onChange={(e) => setPaMessage(e.target.value)}
                  placeholder="Type A Floor Announcement To Speak Over Room TVs..."
                  className="flex-1 min-w-[220px] px-3 py-2 rounded-lg bg-[#040D18] border border-[#445E77] text-xs text-[#F2F7FF] min-h-[44px]"
                />
                <SatinButton
                  type="submit"
                  variant="primary"
                  size="sm"
                  data-testid="tv-floor-pa-send-btn"
                  disabled={!venueId || paBusy || !paMessage.trim() || !canOperateTakeovers}
                  title={!canOperateTakeovers ? 'Owners, Managers, And Floor Supervisors Only' : undefined}
                  className="min-h-[44px] px-4 text-xs font-bold flex items-center gap-1.5"
                >
                  <Volume2 className="w-4 h-4" aria-hidden="true" />
                  {paBusy ? 'Broadcasting...' : 'Send Voice PA'}
                </SatinButton>
              </div>
            </form>

            <div className="pt-2 border-t border-[#445E77]/40 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-[#9FB3C8] max-w-md">Clears Any Takeover And Returns Every Paired TV To Its Standard Screen. Owners And Managers.</p>
                <div className="flex flex-wrap items-center gap-2">
                  {lastFleetSnapshot && (
                    <SatinButton
                      variant="secondary"
                      type="button"
                      data-testid="tv-undo-last-fleet-action-btn"
                      disabled={undoingFleet || Boolean(takeoverBusy) || !venueId || !canOperateTakeovers}
                      onClick={handleUndoLastFleetAction}
                      className="min-h-[40px] px-3 py-2 rounded-lg border border-[#1054AE]/60 text-[#F2F7FF] text-xs font-bold flex items-center gap-1.5"
                    >
                      {undoingFleet ? <Loader2 className="w-4 h-4 animate-spin" /> : <RotateCw className="w-4 h-4 text-[#F2F7FF]" />}
                      {`Undo Last Fleet Action (${lastFleetSnapshot.device_count})`}
                    </SatinButton>
                  )}
                  <SatinButton variant="danger"
                    type="button"
                    disabled={Boolean(takeoverBusy) || !venueId || !canResetTvs || tvList.length === 0}
                    title={!canResetTvs ? 'Owners And Managers Only' : tvList.length === 0 ? 'No TV Is Paired' : undefined}
                    onClick={handleResetAllTvs}
                    className="px-3.5 py-2 rounded-lg border border-[#EF4444]/60 text-[#F2F7FF] text-xs font-bold flex items-center gap-1.5 hover:bg-[#193554] disabled:opacity-50"
                  >
                    {takeoverBusy === 'reset_all_tvs' ? <Loader2 className="w-4 h-4 animate-spin" /> : <RotateCw className="w-4 h-4 text-[#EF4444]" />}
                    {takeoverBusy === 'reset_all_tvs' ? 'Resetting TVs...' : 'Reset All TVs To Standard'}
                  </SatinButton>
                </div>
              </div>
              {!canResetTvs && <p className="text-xs text-[#BDD0E2]">Reset All TVs Is For Owners And Managers.</p>}
              {resetState?.status === 'failed' && <p role="alert" className="text-xs font-semibold text-[#EF4444]">Reset Failed: {resetState.message}</p>}
              {(resetState?.status === 'done' || resetState?.status === 'partial') && (
                <ul role="status" aria-label="TV Reset Results" className="text-xs space-y-1">
                  {resetState.devices.length === 0 && <li className="text-[#BDD0E2]">No Paired TVs To Reset</li>}
                  {resetState.devices.map(r => (
                    <li key={r.device_id} className={`flex items-center gap-1.5 ${r.ok ? 'text-[#F2F7FF]' : 'text-[#EF4444]'}`}>
                      {r.ok ? <CheckCircle2 className="w-3.5 h-3.5" /> : <XCircle className="w-3.5 h-3.5" />}
                      {r.device_name}: {r.ok ? `Reset To ${modeLabel(r.standard)}` : (r.error || 'Could Not Be Reset')}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </details>
        </div>

        {/* Connected TVs & Devices — Table Captain Device Pairing & Remote Playlist Manager */}
        <div className="px-4 pb-4">
          <div id="display-devices" className="scroll-mt-24 flex flex-wrap items-center justify-between gap-2 mb-2">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold text-[#BDD0E2] uppercase tracking-wider">
                Connected TVs &amp; Devices
              </h2>
              <span className="text-xs px-2 py-0.5 rounded-full bg-[#132A42] text-[#F2F7FF] font-semibold">
                {onlineCount}/{devices.length} Online
              </span>
              {devices.length > 0 && offlineCount > 0 && (
                <span data-testid="tv-offline-count" className="text-xs px-2 py-0.5 rounded-full bg-[#EF4444]/15 border border-[#EF4444]/50 text-[#EF4444] font-semibold">
                  {offlineCount} Offline
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {tvList.length > 0 && (
                <SatinButton
                  variant={showLiveWallPreviews ? 'primary' : 'secondary'}
                  size="sm"
                  data-testid="toggle-live-wall-previews"
                  aria-pressed={showLiveWallPreviews}
                  onClick={() => setShowLiveWallPreviews((v) => !v)}
                  className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
                >
                  <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                  {showLiveWallPreviews ? 'Hide Live Wall Previews' : 'Show Live Wall Previews'}
                </SatinButton>
              )}
              <SatinButton
                variant="secondary"
                size="sm"
                data-testid="open-distance-simulator-btn"
                onClick={() => setShowDistanceSim(true)}
                className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
              >
                <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                Distance Legibility Preview
              </SatinButton>
              {canResetTvs && (
                <SatinButton
                  variant="secondary"
                  size="sm"
                  data-testid="open-wall-templates-btn"
                  disabled={!venueId}
                  onClick={() => setShowWallTemplates(true)}
                  className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
                >
                  <LayoutGrid className="w-3.5 h-3.5" aria-hidden="true" />
                  Wall Templates
                </SatinButton>
              )}
              <SatinButton
                variant="secondary"
                size="sm"
                disabled={outdatedTvCount === 0 || reloadingOutdated || !venueId}
                title={outdatedTvCount === 0 ? 'All Paired TVs Are Running The Current Build' : `Reload ${outdatedTvCount} Outdated TVs`}
                onClick={handleReloadOutdatedTvs}
                className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
              >
                <RotateCw className={`w-3.5 h-3.5 ${reloadingOutdated ? 'animate-spin' : ''}`} aria-hidden="true" />
                Reload Outdated TVs{outdatedTvCount > 0 ? ` (${outdatedTvCount})` : ''}
              </SatinButton>
              <SatinButton variant="secondary"
                onClick={() => fetchData()}
                className="px-2.5 py-1.5 rounded-lg text-[#BDD0E2] text-xs font-semibold flex items-center gap-1.5 active:bg-[#1B3753]"
                aria-label="Refresh Devices"
              >
                <RefreshCw className="w-3.5 h-3.5" /> Refresh
              </SatinButton>
              <SatinButton variant="primary"
                onClick={() => {
                  if (showPairForm && !pairTargetDevice) {
                    setShowPairForm(false);
                  } else {
                    setPairTargetDevice(null);
                    setShowPairForm(true);
                  }
                }}
                className="px-3 py-1.5 rounded-lg text-white text-xs font-semibold flex items-center gap-1.5 active:bg-[#0A4AA8]"
              >
                <Plus className="w-3.5 h-3.5" /> Pair TV Device
              </SatinButton>
            </div>
          </div>

          <PairTvByCodeBar
            venueId={venueId}
            initialCode={claimTvCode}
            initialDeviceId={claimTvDeviceId}
            onPaired={async () => {
              clearPairingQueryParams();
              await fetchData();
            }}
            onCommission={(pairedDev) => setCommissioningDevice(pairedDev)}
            onToast={setToast}
            onCopy={copyUrl}
          />

          {showLiveWallPreviews && tvList.length > 0 && (
            <div
              data-testid="live-wall-preview-grid"
              className="mb-4 rounded-xl border border-[#445E77] bg-[#040D18] p-4 space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-bold uppercase tracking-wider text-[#BDD0E2]">
                  Live Wall Previews · Muted Read-Only
                </p>
                <span className="text-xs text-[#9FB3C8]">
                  Showing {tvList.length} {tvList.length === 1 ? 'Paired TV' : 'Paired TVs'}
                </span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                {tvList.map((dev) => {
                  const devScreens = asArray(dev.rotation_screens);
                  const devMode = dev.display_mode || 'rotation';
                  const activeSlug = dev.reported_screen && dev.reported_screen !== 'rotation'
                    ? dev.reported_screen
                    : (devMode === 'rotation' ? (devScreens[0] || 'waitlist') : devMode);
                  const basePreviewPath = buildScreenUrl(
                    activeSlug,
                    null,
                    venueId,
                    dev.clock_tournament_id,
                    dev.config?.stream_overlay || null
                  ) || `/commander/displays/waitlist${venueId ? `?venue_id=${encodeURIComponent(venueId)}` : ''}`;
                  const previewSrc = `${basePreviewPath}${basePreviewPath.includes('?') ? '&' : '?'}preview=1&muted=1`;
                  return (
                    <div
                      key={`preview-${dev.device_id}`}
                      data-testid="live-wall-preview-card"
                      className="rounded-xl border border-[#445E77] bg-[#0A1829] overflow-hidden"
                    >
                      <div className="px-3 py-2 border-b border-[#445E77]/60 flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-white truncate">
                          {dev.device_name || dev.device_id}
                        </span>
                        <span className="text-[11px] font-semibold text-[#BDD0E2] shrink-0">
                          {modeLabel(activeSlug)}
                        </span>
                      </div>
                      <div className="relative w-full aspect-video bg-[#040D18] overflow-hidden">
                        <iframe
                          src={previewSrc}
                          title={`Live Preview: ${dev.device_name || dev.device_id}`}
                          loading="lazy"
                          sandbox="allow-same-origin allow-scripts"
                          className="w-full h-full border-0 pointer-events-none"
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {showPairForm && (
            <TvPairingPanel
              venueId={venueId}
              baseUrl={getBaseUrl()}
              existingDeviceCount={devices.length}
              activeTournaments={activeTournaments}
              initialCode={queryPairCode}
              targetDevice={pairTargetDevice}
              onClose={() => {
                setShowPairForm(false);
                setPairTargetDevice(null);
                clearPairingQueryParams();
              }}
              onPaired={async () => {
                clearPairingQueryParams();
                await fetchData();
              }}
              onCopyUrl={copyUrl}
              onToast={setToast}
            />
          )}

          {(outdatedTvCount > 0 || outdatedApkCount > 0) && (
            <div
              role="status"
              data-testid="tv-version-drift-banner"
              className="mb-3 rounded-xl border border-[#1054AE]/60 bg-[#0A1829] px-4 py-3 flex flex-wrap items-center justify-between gap-3"
            >
              <div className="text-xs text-[#F2F7FF] space-y-0.5">
                <p className="font-bold">
                  Fleet Version Drift Detected
                  {outdatedTvCount > 0 ? ` · ${outdatedTvCount} ${outdatedTvCount === 1 ? 'TV' : 'TVs'} Behind Current Web Build` : ''}
                  {outdatedApkCount > 0 ? ` · ${outdatedApkCount} Fire TV ${outdatedApkCount === 1 ? 'Stick' : 'Sticks'} Behind Kiosk APK V${PUBLISHED_FIRETV_APK_VERSION}` : ''}
                </p>
                <p className="text-[#9FB3C8]">
                  Test On Canary First Or Run A Staggered Rolling Reload So All Room Screens Stay In Sync.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {canaryTvCount > 0 && (
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    disabled={Boolean(takeoverBusy) || !canOperateTakeovers}
                    onClick={() => handleRemoteReloadAll({ canaryOnly: true })}
                    className="min-h-[38px] px-3 text-xs font-semibold"
                  >
                    Canary Reload
                  </SatinButton>
                )}
                {outdatedTvCount > 0 && (
                  <>
                    <SatinButton
                      variant="secondary"
                      size="sm"
                      disabled={Boolean(takeoverBusy) || !canOperateTakeovers}
                      onClick={() => handleRemoteReloadAll({ staggerSeconds: 3 })}
                      className="min-h-[38px] px-3 text-xs font-semibold"
                    >
                      Staggered Reload (3s)
                    </SatinButton>
                    <SatinButton
                      variant="primary"
                      size="sm"
                      disabled={reloadingOutdated || !venueId}
                      onClick={handleReloadOutdatedTvs}
                      className="min-h-[38px] px-3 text-xs font-bold"
                    >
                      {reloadingOutdated ? 'Reloading...' : `Update ${outdatedTvCount} Outdated`}
                    </SatinButton>
                  </>
                )}
              </div>
            </div>
          )}

          {devices.length > 0 && (
            <TvWallGridOverview
              devices={devices}
              venueId={venueId}
              serverVersion={serverVersion}
              selectedZone={selectedZoneFilter}
              onSelectZone={setSelectedZoneFilter}
              onIdentify={handleIdentifyTv}
              onFocusDevice={focusDeviceCard}
              onRemove={(dev) => handleRemoveDevice(dev.device_id, dev.device_name, true)}
              onReloadCanary={() => handleRemoteReloadAll({ canaryOnly: true })}
              onStaggeredReload={() => handleRemoteReloadAll({ staggerSeconds: 3 })}
              canOperateReloads={canOperateTakeovers}
              busy={Boolean(takeoverBusy) || Boolean(updatingDeviceId)}
            />
          )}

          {loading && devices.length === 0 ? (
            <p role="status" className="text-sm text-[#BDD0E2]">Loading Devices</p>
          ) : screenFeed.unavailable && devices.length === 0 ? (
            <p role="status" className="text-sm text-[#BDD0E2]">Device Status Unavailable. Use Refresh To Try Again.</p>
          ) : devices.length === 0 ? (
            <div className="bg-[#0A1829] rounded-xl border border-[#445E77] p-4 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <Sliders className="w-5 h-5 text-[#F2F7FF] shrink-0" />
                <div>
                  <p className="text-sm font-semibold text-white">No Paired TV Devices Yet</p>
                  <p className="text-xs text-[#BDD0E2]">Pair HDMI Sticks Or Room TVs To Track Online Heartbeats And Push Playlist Changes Remotely.</p>
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              {screenFeed.unavailable && <p role="status" className="text-sm text-[#BDD0E2]">Device Status Unavailable. Showing Last Known Status.</p>}
              {devices
                .filter((dev) => {
                  if (!selectedZoneFilter) return true;
                  const z = deviceZoneOf(dev);
                  return selectedZoneFilter === '__unassigned__' ? !z : z === selectedZoneFilter;
                })
                .map(dev => {
                const isBusy = Boolean(updatingDeviceId);
                const isTv = ['tv', 'monitor', 'projector'].includes(dev.device_type);
                const screens = asArray(dev.rotation_screens);
                const mode = dev.display_mode || 'rotation';
                const devicePath = isTv && buildScreenUrl(
                  mode === 'rotation' ? (screens[0] || 'waitlist') : mode,
                  dev.device_id,
                  venueId,
                  dev.clock_tournament_id,
                  dev.config?.stream_overlay || null
                );
                const telemetry = dev.config?.telemetry && typeof dev.config.telemetry === 'object' ? dev.config.telemetry : null;
                const reportedSha = telemetry?.build_sha || telemetry?.app_version || '';
                const shortSha = reportedSha ? String(reportedSha).slice(0, 8) : '';
                const renderedScreenLabel = telemetry?.rendered_screen || dev.reported_screen || dev.display_mode || '';
                const verState = tvVersionStatus(reportedSha, serverVersion);
                const tvHealth = classifyTvHealth(dev);
                const tvZone = deviceZoneOf(dev);
                const tvOrient = String(dev.config?.orientation || telemetry?.orientation || 'landscape').toLowerCase() === 'portrait' ? 'portrait' : 'landscape';
                const audioChimesOn = dev.config?.audio_chimes === true;
                const voiceCalloutsOn = dev.config?.voice_callouts === true;
                const primaryAudioOn = dev.config?.primary_audio === true;
                const secondaryAudioMuted = dev.config?.primary_audio_only === true && !primaryAudioOn;
                const wallZoneLabel = typeof dev.config?.wall_zone === 'string' ? dev.config.wall_zone.trim() : '';
                const uptimePct = Number.isFinite(Number(telemetry?.uptime_pct)) ? Number(telemetry.uptime_pct) : null;
                const degradedText = degradedReasonLabel(telemetry?.degraded_reason || dev.config?.last_proof?.degraded_reason);
                const lastProof = dev.config?.last_proof && typeof dev.config.last_proof === 'object' ? dev.config.last_proof : null;
                const isCommissioned = Boolean(dev.config?.commissioned_at);
                return (
                  <div
                    key={dev.device_id}
                    id={`tv-card-${dev.device_id}`}
                    data-tv-focused={highlightedDeviceId === dev.device_id ? '1' : undefined}
                    className={`bg-[#0A1829] rounded-xl border p-4 space-y-3 ${
                      highlightedDeviceId === dev.device_id
                        ? 'border-2 border-[#1054AE] ring-2 ring-[#1054AE]/50'
                        : 'border-[#445E77]'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-3 min-w-0">
                        <span
                          className={`w-3 h-3 rounded-full shrink-0 ${
                            tvHealth.status === 'degraded'
                              ? 'bg-[#1054AE]'
                              : dev.is_online
                                ? 'bg-[#0C55C0]'
                                : 'bg-[#EF4444]'
                          }`}
                          aria-label={tvHealth.status === 'degraded' ? 'Degraded' : (dev.is_online ? 'Online' : 'Offline')}
                        />
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <p className="text-sm font-bold text-white truncate">{dev.device_name || dev.device_id}</p>
                            {isTv && tvHealth.status === 'degraded' && (
                              <span
                                data-testid={`tv-degraded-badge-${dev.device_id}`}
                                className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-[#1054AE]/20 border border-[#1054AE]/60 text-[#F2F7FF]"
                              >
                                Degraded
                              </span>
                            )}
                            {isTv && tvZone && (
                              <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[#132A42] border border-[#445E77]/60 text-[#BDD0E2]">
                                {tvZoneLabel(tvZone)}
                              </span>
                            )}
                            {isTv && dev.config?.is_canary === true && (
                              <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-[#1054AE]/15 border border-[#1054AE]/50 text-[#F2F7FF]">
                                Canary
                              </span>
                            )}
                            {isTv && tvHealth.warnings.map((warn) => (
                              <span key={warn} className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[#1054AE]/15 text-[#F2F7FF]">
                                {warn}
                              </span>
                            ))}
                            {isTv && verState === 'current' && (
                              <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-[#1054AE]/15 border border-[#1054AE]/45 text-[#F2F7FF]">
                                Current
                              </span>
                            )}
                            {isTv && verState === 'outdated' && (
                              <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-[#EF4444]/15 border border-[#EF4444]/50 text-[#EF4444]">
                                Update Available
                              </span>
                            )}
                            {isTv && (renderedScreenLabel || shortSha) && (
                              <span
                                data-testid="tv-screen-sha-badge"
                                className="text-[11px] font-mono font-semibold px-2 py-0.5 rounded-full bg-[#132A42] border border-[#445E77]/70 text-[#DCE8F5]"
                              >
                                {renderedScreenLabel ? `Screen: ${renderedScreenLabel.startsWith('/') ? renderedScreenLabel : modeLabel(renderedScreenLabel)}` : 'Screen: Unknown'}
                                {shortSha ? ` | SHA: ${shortSha}` : ''}
                              </span>
                            )}
                            {isTv && telemetry?.is_fire_tv === true && (
                              <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-[#132A42] border border-[#445E77] text-[#F2F7FF]">
                                Fire TV
                              </span>
                            )}
                            {isTv && typeof telemetry?.is_fullscreen === 'boolean' && (
                              <span className={`text-[11px] font-bold px-2 py-0.5 rounded-full border ${
                                telemetry.is_fullscreen
                                  ? 'bg-[#1054AE]/15 border-[#1054AE]/45 text-[#F2F7FF]'
                                  : 'bg-[#132A42] border-[#445E77] text-[#BDD0E2]'
                              }`}>
                                {telemetry.is_fullscreen ? 'Fullscreen' : 'Windowed'}
                              </span>
                            )}
                            {isTv && telemetry?.wake_lock && telemetry.wake_lock !== 'none' && (
                              <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[#040D18] border border-[#354D66] text-[#BDD0E2]">
                                Awake: {telemetry.wake_lock}
                              </span>
                            )}
                            {isTv && primaryAudioOn && (
                              <span
                                data-testid="tv-primary-audio-badge"
                                className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-[#1054AE]/20 border border-[#1054AE] text-[#F2F7FF]"
                              >
                                Primary Audio
                              </span>
                            )}
                            {isTv && secondaryAudioMuted && (
                              <span
                                data-testid="tv-secondary-muted-badge"
                                className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[#040D18] border border-[#445E77] text-[#9FB3C8]"
                              >
                                Secondary Audio Muted
                              </span>
                            )}
                            {isTv && wallZoneLabel && (
                              <span
                                data-testid="tv-wall-zone-badge"
                                className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-[#132A42] border border-[#1054AE]/60 text-[#F2F7FF]"
                              >
                                {wallZoneLabel}
                              </span>
                            )}
                            {isTv && isCommissioned && (
                              <span
                                data-testid="tv-commissioned-badge"
                                className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-[#1054AE]/20 border border-[#1054AE] text-[#F2F7FF]"
                              >
                                Commissioned
                              </span>
                            )}
                            {isTv && uptimePct !== null && (
                              <span
                                data-testid="tv-uptime-badge"
                                className="text-[11px] font-mono font-semibold px-2 py-0.5 rounded-full bg-[#040D18] border border-[#445E77] text-[#F2F7FF]"
                              >
                                Uptime {uptimePct}%
                              </span>
                            )}
                            {isTv && degradedText && (
                              <span
                                data-testid="tv-degraded-pill"
                                className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-[#2A0A0A] border border-[#EF4444]/70 text-[#EF4444]"
                              >
                                {degradedText}
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-[#BDD0E2] flex flex-wrap items-center gap-1.5">
                            {dev.is_online
                              ? <><Wifi className="w-3.5 h-3.5 text-[#F2F7FF]" /> Online</>
                              : <><WifiOff className="w-3.5 h-3.5 text-[#EF4444]" /> <span className="text-[#EF4444] font-semibold">{formatSeen(dev.last_heartbeat) ? `Offline Since ${formatSeen(dev.last_heartbeat)}` : 'Offline: Never Connected'}</span></>}
                            <span>&middot;</span>
                            <span className="font-mono">{dev.device_id}</span>
                            {telemetry?.viewport && (
                              <>
                                <span>&middot;</span>
                                <span className="font-mono text-[#F2F7FF]">
                                  {telemetry.viewport}{telemetry.stage_scale ? ` (${Math.round(Number(telemetry.stage_scale) * 100)}%)` : ''}
                                </span>
                              </>
                            )}
                            {(dev.reported_screen || dev.display_mode) && (
                              <>
                                <span>&middot;</span>
                                <span className="text-[#9FB3C8]">Route: {modeLabel(dev.reported_screen || dev.display_mode)}</span>
                              </>
                            )}
                          </p>
                          {isTv && lastProof && (
                            <p
                              data-testid="tv-live-proof-badge"
                              className="text-[11px] text-[#DCE8F5] mt-1 flex flex-wrap items-center gap-1.5"
                            >
                              <span className="font-bold text-[#F2F7FF]">Live Proof:</span>
                              <span>{lastProof.title || lastProof.screen}</span>
                              {lastProof.captured_at && (
                                <span className="text-[#9FB3C8]">· {formatSeen(lastProof.captured_at)}</span>
                              )}
                            </p>
                          )}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {isTv && (
                          <SatinButton
                            variant="secondary"
                            size="sm"
                            disabled={isBusy || Boolean(requestingProofId)}
                            data-testid={`live-proof-btn-${dev.device_id}`}
                            onClick={() => handleRequestLiveProof(dev)}
                            aria-label={`Capture Live Proof From ${dev.device_name || dev.device_id}`}
                            className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
                          >
                            <Eye className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
                            {requestingProofId === dev.device_id ? 'Capturing...' : 'Live Proof'}
                          </SatinButton>
                        )}
                        {isTv && (
                          <SatinButton
                            variant="secondary"
                            size="sm"
                            disabled={isBusy}
                            data-testid={`commission-tv-btn-${dev.device_id}`}
                            onClick={() => setCommissioningDevice(dev)}
                            aria-label={`Commission ${dev.device_name || dev.device_id}`}
                            className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
                            Commission TV
                          </SatinButton>
                        )}
                        {isTv && (
                          <SatinButton
                            variant="secondary"
                            size="sm"
                            disabled={isBusy}
                            onClick={() => {
                              setPairTargetDevice(dev);
                              setShowPairForm(true);
                            }}
                            aria-label={`Connect Or Cast ${dev.device_name || dev.device_id}`}
                            className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
                          >
                            <Cast className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
                            Connect / Cast
                          </SatinButton>
                        )}
                        {isTv && (
                          <SatinButton
                            variant="secondary"
                            size="sm"
                            disabled={isBusy}
                            onClick={() => handleIdentifyTv(dev)}
                            aria-label={`Identify ${dev.device_name || dev.device_id}`}
                            className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
                          >
                            <Tv className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
                            Identify TV
                          </SatinButton>
                        )}
                        {isTv && (
                          <SatinButton
                            variant="secondary"
                            size="sm"
                            disabled={isBusy}
                            onClick={() => handleForceReloadTv(dev)}
                            aria-label={`Force Reload ${dev.device_name || dev.device_id}`}
                            className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
                          >
                            <RotateCw className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
                            Force Reload
                          </SatinButton>
                        )}
                        {devicePath && <button type="button" className="px-3 py-2 rounded-lg border border-[#445E77] text-xs font-semibold text-[#F2F7FF]" onClick={() => copyUrl(getBaseUrl() + devicePath)} aria-label={`Copy Device Link For ${dev.device_name || dev.device_id}`}>Copy Device Link</button>}
                        <select
                          aria-label={`Assign Display Mode For ${dev.device_name || dev.device_id}`}
                          value={dev.display_mode || 'rotation'}
                          disabled={isBusy}
                          onChange={e => handleUpdateDeviceConfig(dev.device_id, { display_mode: e.target.value })}
                          className="px-2.5 py-1.5 rounded-lg bg-[#040D18] border border-[#445E77] text-xs font-semibold text-white"
                        >
                          {displayModeOptions(dev.display_mode).map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
                        </select>
                        <select
                          aria-label={`Rotation Interval For ${dev.device_name || dev.device_id}`}
                          value={dev.rotation_interval || 30}
                          disabled={isBusy}
                          onChange={e => handleUpdateDeviceConfig(dev.device_id, { rotation_interval: Number(e.target.value) })}
                          className="px-2 py-1.5 rounded-lg bg-[#040D18] border border-[#445E77] text-xs font-semibold text-[#F2F7FF]"
                        >
                          <option value={15}>15s</option>
                          <option value={30}>30s</option>
                          <option value={45}>45s</option>
                          <option value={60}>60s</option>
                        </select>
                        {isTv && (
                          <SatinButton
                            variant="secondary"
                            size="sm"
                            disabled={isBusy}
                            data-testid={`unpair-stick-btn-${dev.device_id}`}
                            onClick={() => handleUnpairStick(dev)}
                            aria-label={`Unpair Stick For ${dev.device_name || dev.device_id}`}
                            className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
                          >
                            <WifiOff className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
                            Unpair Stick
                          </SatinButton>
                        )}
                        <SatinButton
                          variant="danger"
                          size="sm"
                          onClick={() => handleRemoveDevice(dev.device_id, dev.device_name, isTv)}
                          disabled={isBusy}
                          data-testid={`remove-device-btn-${dev.device_id}`}
                          title={`Remove ${dev.device_name || dev.device_id}`}
                          aria-label={`Remove ${dev.device_name || dev.device_id}`}
                          className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
                        >
                          {updatingDeviceId === dev.device_id
                            ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                            : <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />}
                          {updatingDeviceId === dev.device_id ? 'Removing...' : (isTv ? 'Remove TV' : 'Remove Device')}
                        </SatinButton>
                      </div>
                    </div>

                    {dev.display_mode === 'rotation' && (
                      <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-[#445E77]/40">
                        <span className="text-xs text-[#BDD0E2] mr-1">Playlist:</span>
                        {ROTATION_SCREEN_OPTIONS.map(opt => {
                          const on = screens.includes(opt.value);
                          return (
                            <SatinButton variant={on ? 'primary' : 'secondary'}
                              key={opt.value}
                              disabled={isBusy}
                              onClick={() => toggleDeviceScreen(dev, opt.value)}
                              aria-pressed={on}
                              className={`px-2.5 py-1 rounded-md text-xs font-semibold border ${
                                on
                                  ? 'border-[#1054AE] text-[#F2F7FF]'
                                  : 'border-[#445E77]/60 text-[#7F97B0]'
                              }`}
                            >
                              {opt.label}
                            </SatinButton>
                          );
                        })}
                      </div>
                    )}

                    {isTv && (() => {
                      const std = standardFor(dev);
                      return (
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#445E77]/40">
                          <span className="text-xs text-[#BDD0E2]">Standard: {std.saved ? modeLabel(std.display_mode) : 'Default Playlist (Not Saved)'}</span>
                          <SatinButton variant="secondary"
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleUpdateDeviceConfig(dev.device_id, { save_as_standard: true }, `${dev.device_name || 'TV'} Standard Saved: ${modeLabel(dev.display_mode || 'rotation')}`)}
                            className="px-2.5 py-1.5 rounded-lg border border-[#445E77] text-xs font-semibold text-[#F2F7FF] flex items-center gap-1.5 disabled:opacity-50"
                            aria-label={`Save Current Screen As Standard For ${dev.device_name || dev.device_id}`}
                          >
                            {updatingDeviceId === dev.device_id && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                            Save As Standard
                          </SatinButton>
                        </div>
                      );
                    })()}

                    {isTv && (
                      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#445E77]/40">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-xs text-[#BDD0E2] inline-flex items-center gap-1">
                            <Smartphone className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
                            Orientation:
                          </span>
                          <SatinChip
                            selected={tvOrient === 'landscape'}
                            disabled={isBusy}
                            onClick={() => handleUpdateDeviceConfig(dev.device_id, { orientation: 'landscape' }, `${dev.device_name || 'TV'} Set To Landscape 16:9`)}
                            aria-label={`Set ${dev.device_name || dev.device_id} To Landscape 16:9`}
                            className="min-h-[44px] px-3 text-xs font-semibold"
                          >
                            Landscape 16:9
                          </SatinChip>
                          <SatinChip
                            selected={tvOrient === 'portrait'}
                            disabled={isBusy}
                            onClick={() => handleUpdateDeviceConfig(dev.device_id, { orientation: 'portrait' }, `${dev.device_name || 'TV'} Set To Portrait 9:16`)}
                            aria-label={`Set ${dev.device_name || dev.device_id} To Portrait 9:16`}
                            className="min-h-[44px] px-3 text-xs font-semibold"
                          >
                            Portrait 9:16
                          </SatinChip>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <SatinChip
                            selected={audioChimesOn}
                            disabled={isBusy}
                            onClick={() => handleUpdateDeviceConfig(dev.device_id, { audio_chimes: !audioChimesOn }, `${dev.device_name || 'TV'} Audio Chimes ${!audioChimesOn ? 'Enabled' : 'Disabled'}`)}
                            aria-label={`Toggle Audio Chimes For ${dev.device_name || dev.device_id}`}
                            className="min-h-[44px] px-3 text-xs font-semibold inline-flex items-center gap-1.5"
                          >
                            {audioChimesOn ? <Volume2 className="w-3.5 h-3.5" aria-hidden="true" /> : <VolumeX className="w-3.5 h-3.5" aria-hidden="true" />}
                            Audio Chimes
                          </SatinChip>
                          <SatinChip
                            selected={voiceCalloutsOn}
                            disabled={isBusy}
                            onClick={() => handleUpdateDeviceConfig(dev.device_id, { voice_callouts: !voiceCalloutsOn }, `${dev.device_name || 'TV'} Voice Callouts ${!voiceCalloutsOn ? 'Enabled' : 'Disabled'}`)}
                            aria-label={`Toggle Voice Callouts For ${dev.device_name || dev.device_id}`}
                            className="min-h-[44px] px-3 text-xs font-semibold inline-flex items-center gap-1.5"
                          >
                            {voiceCalloutsOn ? <Volume2 className="w-3.5 h-3.5" aria-hidden="true" /> : <VolumeX className="w-3.5 h-3.5" aria-hidden="true" />}
                            Voice Callouts
                          </SatinChip>
                          <SatinChip
                            selected={primaryAudioOn}
                            disabled={isBusy}
                            onClick={() => handleUpdateDeviceConfig(
                              dev.device_id,
                              { primary_audio: !primaryAudioOn },
                              !primaryAudioOn
                                ? `${dev.device_name || 'TV'} Set As Primary Audio TV`
                                : `${dev.device_name || 'TV'} Primary Audio Lock Cleared`
                            )}
                            aria-label={`Toggle Primary Audio TV For ${dev.device_name || dev.device_id}`}
                            className="min-h-[44px] px-3 text-xs font-semibold inline-flex items-center gap-1.5"
                          >
                            {primaryAudioOn ? <Volume2 className="w-3.5 h-3.5" aria-hidden="true" /> : <VolumeX className="w-3.5 h-3.5" aria-hidden="true" />}
                            Primary Audio TV
                          </SatinChip>
                        </div>
                      </div>
                    )}

                    {isTv && (() => {
                      const tvRot = Number(dev.config?.rotation_deg) === 90 ? 90 : Number(dev.config?.rotation_deg) === 270 ? 270 : 0;
                      const tvOverscan = Number(dev.config?.overscan_pct) || 0;
                      const tvTheme = dev.config?.theme_override === 'light'
                        ? 'light'
                        : dev.config?.theme_override === 'dark'
                          ? 'dark'
                          : 'follow';
                      const tvTextScale = [100, 112, 125].includes(Number(dev.config?.text_scale)) ? Number(dev.config.text_scale) : 100;
                      return (
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#445E77]/40">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-xs text-[#BDD0E2] mr-1">TV Rotation:</span>
                            {[
                              { deg: 0, label: '0° Normal' },
                              { deg: 90, label: '90° CW' },
                              { deg: 270, label: '270° CCW' },
                            ].map((opt) => (
                              <SatinChip
                                key={opt.deg}
                                selected={tvRot === opt.deg}
                                disabled={isBusy}
                                onClick={() => handleUpdateDeviceConfig(
                                  dev.device_id,
                                  { rotation_deg: opt.deg },
                                  `${dev.device_name || 'TV'} Rotation Set To ${opt.label}`
                                )}
                                aria-label={`Rotate ${dev.device_name || dev.device_id} ${opt.label}`}
                                className="min-h-[38px] px-2.5 text-xs font-semibold"
                              >
                                {opt.label}
                              </SatinChip>
                            ))}
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5" data-tv-theme-override="">
                            <span className="text-xs text-[#BDD0E2] mr-1">Screen Theme:</span>
                            {[
                              { value: 'follow', label: 'Room Default' },
                              { value: 'dark', label: 'Dark' },
                              { value: 'light', label: 'Light' },
                            ].map((opt) => (
                              <SatinChip
                                key={opt.value}
                                selected={tvTheme === opt.value}
                                disabled={isBusy}
                                onClick={() => handleUpdateDeviceConfig(
                                  dev.device_id,
                                  { theme_override: opt.value },
                                  `${dev.device_name || 'TV'} Screen Theme Set To ${opt.label}`
                                )}
                                aria-label={`Set ${dev.device_name || dev.device_id} Screen Theme To ${opt.label}`}
                                className="min-h-[38px] px-2.5 text-xs font-semibold"
                              >
                                {opt.label}
                              </SatinChip>
                            ))}
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-xs text-[#BDD0E2] mr-1">Text Scale:</span>
                            {[100, 112, 125].map((pct) => (
                              <SatinChip
                                key={pct}
                                selected={tvTextScale === pct}
                                disabled={isBusy}
                                onClick={() => handleUpdateDeviceConfig(
                                  dev.device_id,
                                  { text_scale: pct },
                                  `${dev.device_name || 'TV'} Text Scale Set To ${pct}%`
                                )}
                                aria-label={`Set ${dev.device_name || dev.device_id} Text Scale To ${pct}%`}
                                className="min-h-[38px] px-2.5 text-xs font-semibold"
                              >
                                {pct}%
                              </SatinChip>
                            ))}
                          </div>
                          <label className="inline-flex items-center gap-2 text-xs text-[#BDD0E2]">
                            <span>Overscan Inset:</span>
                            <select
                              aria-label={`Overscan Safe Area For ${dev.device_name || dev.device_id}`}
                              value={tvOverscan}
                              disabled={isBusy}
                              onChange={(e) => handleUpdateDeviceConfig(
                                dev.device_id,
                                { overscan_pct: Number(e.target.value) },
                                `${dev.device_name || 'TV'} Overscan Set To ${e.target.value}%`
                              )}
                              className="px-2 py-1.5 rounded-lg bg-[#040D18] border border-[#445E77] text-xs font-semibold text-[#FFFFFF]"
                            >
                              {[0, 1, 2, 2.5, 3, 4, 5].map((pct) => (
                                <option key={pct} value={pct}>{pct === 0 ? '0% Default' : `${pct}%`}</option>
                              ))}
                            </select>
                          </label>
                        </div>
                      );
                    })()}

                    {isTv && (
                      <TvCardPhaseBControls
                        device={dev}
                        allDevices={devices}
                        disabled={isBusy}
                        onUpdate={handleUpdateDeviceConfig}
                        onCalibrate={handleCalibrateTv}
                        onTestAudio={handleTestAudioTv}
                        onHardRepair={handleHardRepairTv}
                        onCloneFrom={handleCloneFromTv}
                        onOpenDiagnostics={(d) => setDiagnosticsDeviceId(d.device_id)}
                        onReplaceStick={handleReplaceStick}
                      />
                    )}
                    {isTv && <TvAudioProfileEditor device={dev} disabled={isBusy} onSave={patchDeviceQuiet} />}
                    {isTv && <TvClockLayoutEditor device={dev} disabled={isBusy} onSave={patchDeviceQuiet} />}
                    {isTv && <TvScheduleEditor device={dev} timeZone={timeZone} disabled={isBusy} onSave={patchDeviceQuiet} />}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <TvWallZonesPanel
          venueId={venueId}
          tvList={tvList}
          onUpdated={fetchData}
          onToast={setToast}
        />

        <FireTvSetupAndQuickStartPanel onCopy={copyUrl} devices={devices} venueId={venueId} baseUrl={getBaseUrl()} />

        {/* Waitlist Display */}
        <div id="display-boards" className="scroll-mt-24 px-4 pb-3" data-tour="dsp-first">
          <h2 className="text-sm font-semibold text-[#BDD0E2] uppercase tracking-wider mb-2">
            Waitlist Display
          </h2>
          <DisplayCard
            icon={Users}
            title="Waitlist Board"
            description="Shows Active Games, Estimated Wait Times, Live High Hand, Scan-To-Join QR, And Waiting Players"
            url={`${getBaseUrl()}/commander/displays/waitlist`}
            path="/commander/displays/waitlist"
            venueId={venueId}
              {...sendProps('waitlist', 'waitlist', 'Waitlist Board')}
            copied={copied}
            onCopy={copyUrl}
            onOpen={openDisplay}
            color="#1054AE"
          />
          <WaitlistThemeSwatchPreview venueId={venueId} />
        </div>

        </>}
        <div className={clockOnly ? clockStyles.workspace : 'contents'}>
          {clockOnly && staff?.venue_id && (
            <ClockPresetStudio key={staff.venue_id} staff={staff} canEdit={SUPERVISOR_ROLES.includes(staffRole)} />
          )}
          <div className={clockOnly ? clockStyles.operations : 'contents'}>
          {clockOnly && <>
            <nav aria-label="Clock Tools" className={clockStyles.links}>
              {[
                ['Clock Presets', '#clock-templates'],
                ['Live Clocks', '#display-clocks'],
                ['Paired Screens', '#clock-screens'],
              ].map(([label, href]) => (
                <a key={href} href={href} className="cmd-satin-btn flex items-center justify-center text-sm font-semibold text-center"
                  data-variant="secondary">{label}</a>
              ))}
              <Link href="/commander/displays" className="cmd-satin-btn text-sm font-semibold text-center" data-variant="secondary">All Displays</Link>
            </nav>
            {venueId && <AutomationPauseBanner venueId={venueId} staff={staff} onNotify={setToast} />}
          </>}

        {/* Tournament Clock Displays */}
        <div id="display-clocks" className="scroll-mt-24 px-4 pb-3">
          <h2 className="text-sm font-semibold text-[#BDD0E2] uppercase tracking-wider mb-2">
            {clockOnly ? 'Live Clocks' : 'Tournament Clocks'}
          </h2>

          <div className="mb-2">
            <DisplayCard
              icon={Clock}
              clockCard
              title="Live Tournament Clock (Auto-Follow)"
              description="Automatically Follows Whichever Room Tournament Is Running, On Break, Or Final Table And Shows Next Event Countdown Between Events"
              url={`${getBaseUrl()}/commander/displays/live-clock`}
              path="/commander/displays/live-clock"
              venueId={venueId}
              {...sendProps('live_clock', 'live_clock', 'Live Tournament Clock (Auto-Follow)')}
              copied={copied}
              onCopy={copyUrl}
              onOpen={openDisplay}
              color="#1054AE"
            />
          </div>

          {loading ? (
            <div className="py-8 text-center"><Loader2 className="w-6 h-6 text-[#F2F7FF] animate-spin mx-auto" /></div>
          ) : activeTournaments.length > 0 ? (
            <div className="space-y-2">
              {activeTournaments.map(t => {
                const isPaused = t.status === 'paused' || t.status === 'break';
                const isNotStarted = ['scheduled', 'registration', 'registering'].includes(t.status);
                const statusLabel = t.status === 'running'
                  ? 'Running'
                  : t.status === 'paused'
                    ? 'Paused'
                    : t.status === 'break'
                      ? 'On Break'
                      : t.status === 'final_table'
                        ? 'Final Table'
                        : t.status === 'hand_for_hand'
                          ? 'Hand-For-Hand'
                          : t.status === 'registration' || t.status === 'registering'
                            ? 'Registration'
                            : t.status === 'scheduled'
                              ? 'Scheduled'
                              : t.status;
                const toggleLabel = isNotStarted ? 'Start Clock' : isPaused ? 'Resume Clock' : 'Pause Clock';
                const toggleBusy = clockToggleBusyId === t.id;
                return (
                  <DisplayCard
                    key={t.id}
                    icon={Clock}
                    clockCard
                    title={t.name}
                    description={`${statusLabel} - Level ${(t.current_level || 0) + 1}`}
                    url={`${getBaseUrl()}/commander/tournaments/${t.id}/clock-display`}
                    path={`/commander/tournaments/${t.id}/clock-display`}
                    venueId={venueId}
                    {...sendProps(`clock-${t.id}`, 'clock', t.name, t.id)}
                    copied={copied}
                    onCopy={copyUrl}
                    onOpen={openDisplay}
                    color="#1054AE"
                    extraAction={canDirectClock ? (
                      <SatinButton
                        variant={isNotStarted ? 'secondary' : isPaused ? 'primary' : 'danger'}
                        type="button"
                        disabled={Boolean(clockToggleBusyId)}
                        onClick={() => handleTournamentClockToggle(t)}
                        title={toggleLabel}
                        aria-label={`${toggleLabel} For ${t.name || 'Tournament'}`}
                        className="h-9 px-3 flex-1 md:flex-none justify-center whitespace-nowrap rounded-lg text-white text-xs font-bold flex items-center gap-1.5"
                      >
                        {toggleBusy ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : isNotStarted || isPaused ? (
                          <Play className="w-4 h-4" />
                        ) : (
                          <Pause className="w-4 h-4" />
                        )}
                        {toggleLabel}
                      </SatinButton>
                    ) : null}
                  />
                );
              })}
            </div>
          ) : (
            <div className="bg-[#0A1829] rounded-xl border border-[#445E77] p-6 text-center">
              <img alt="" src={`${process.env.NEXT_PUBLIC_COMMANDER_ASSET_PREFIX || ''}/images/commander/poker-tools/displays-filter-clock.webp`} width="64" height="64" className="rounded-full mx-auto mb-2" />
              <p className="text-sm text-[#BDD0E2]">No Active Tournaments</p>
              <p className="text-xs text-[#BDD0E2]/70 mt-1">Start A Tournament To Enable Clock Display</p>
            </div>
          )}
        </div>

        {clockOnly && (
          <section id="clock-screens" className="scroll-mt-24 px-4 pb-4" aria-label="Paired Clock Screens">
            <h2 className="text-sm font-semibold mb-2">Paired Clock Screens</h2>
            {screenFeed.updatedAt && <p className="text-sm">Last Successful Update {new Date(screenFeed.updatedAt).toLocaleString()}</p>}
            {screenFeed.unavailable && <div role="alert">Screen Status Unavailable <SatinButton size="sm" onClick={() => fetchData()}>Retry Status</SatinButton></div>}
            {!loading && !screenFeed.unavailable && !devices.some(d => ['tv', 'monitor', 'projector'].includes(d.device_type)) && (
              <p className="text-sm text-[#BDD0E2]">Pair A TV In <Link href="/commander/displays">All Displays</Link> To Assign Its Tournament.</p>
            )}
            <div className={clockStyles.screens}>
            {devices.filter(d => ['tv', 'monitor', 'projector'].includes(d.device_type)).map(d => {
              const name = d.device_name || d.device_id;
              const assignedName = d.assigned_event?.name || tournaments.find(t => t.id === d.clock_tournament_id)?.name;
              const reportedName = d.reported_event?.name || tournaments.find(t => t.id === d.reported_tournament_id)?.name;
              const reported = d.reported_screen === 'clock' ? (reportedName || 'Tournament Clock') : d.reported_screen;
              const status = clockScreenStatus(d, Date.now());
              const path = buildScreenUrl('clock', d.device_id, venueId, d.clock_tournament_id);
              return (
                <SatinPanel as="article" key={d.device_id} className="min-w-0 break-words p-4 space-y-2">
                  <h3 className="font-semibold">{name} · {screenFeed.unavailable ? 'Last Known Status' : status === 'Screen Offline' ? 'Offline' : 'Online'}</h3>
                  <p className="text-sm">Last Connected {d.last_heartbeat ? new Date(d.last_heartbeat).toLocaleString() : 'never'}</p>
                  <p className="text-sm">Last Reported Screen: {reported || 'No Screen Reported'}{d.reported_at ? ' · ' + new Date(d.reported_at).toLocaleString() : ''}</p>
                  {d.display_mode === 'clock' && d.clock_tournament_id && <p role="status" className="text-sm">{screenFeed.unavailable ? 'Event Could Not Be Verified' : status} · {assignedName || 'Assigned Tournament'}</p>}
                  <div className="flex flex-wrap items-center gap-3">
                    <label className="min-w-0 flex-1 basis-52 text-sm">Assigned Event <select aria-label={`Assigned Event For ${name}`} className="block rounded-lg mt-1 w-full bg-[#0A1829] text-white p-2" value={d.display_mode === 'clock' ? d.clock_tournament_id || '' : ''} disabled={Boolean(updatingDeviceId)}
                      onChange={e => handleUpdateDeviceConfig(d.device_id, { display_mode: e.target.value ? 'clock' : 'rotation', clock_tournament_id: e.target.value || null })}>
                      <option value="">No Assigned Event</option>
                      {d.clock_tournament_id && !activeTournaments.some(t => t.id === d.clock_tournament_id) && <option value={d.clock_tournament_id}>{assignedName || 'Assigned Tournament'}</option>}
                      {activeTournaments.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                    </select></label>
                    {d.display_mode === 'clock' && d.clock_tournament_id && (
                      <SatinButton size="sm" onClick={() => copyUrl(getBaseUrl() + path)}>{copied === getBaseUrl() + path ? 'Copied' : 'Copy TV Link'}</SatinButton>
                    )}
                    <SatinButton
                      variant="danger"
                      size="sm"
                      disabled={Boolean(updatingDeviceId)}
                      data-testid={`clock-remove-tv-btn-${d.device_id}`}
                      aria-label={`Remove ${name}`}
                      onClick={() => handleRemoveDevice(d.device_id, d.device_name, true)}
                      className="min-h-[36px] px-3 text-xs font-semibold flex items-center gap-1.5"
                    >
                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      Remove TV
                    </SatinButton>
                  </div>
                </SatinPanel>
              );
            })}
            </div>
          </section>
        )}
          </div>
        </div>
        {!clockOnly && <>
        {/* Room Displays */}
        <div className="px-4 pb-3">
          <h2 className="text-sm font-semibold text-[#BDD0E2] uppercase tracking-wider mb-2">
            Room Displays
          </h2>
          <div className="space-y-2">
            <DisplayCard
              icon={LayoutGrid}
              title="Live Table Status & Kiosk"
              description="All Room Tables, Open Seats, Waitlist Counts, Tap-To-Lock Single Table Kiosk Mode"
              url={`${getBaseUrl()}/commander/displays/tables`}
              path="/commander/displays/tables"
              venueId={venueId}
              {...sendProps('tables', 'tables', 'Live Table Status')}
              copied={copied}
              onCopy={copyUrl}
              onOpen={openDisplay}
              color="#1054AE"
            />
            <DisplayCard
              icon={Megaphone}
              title="Promotions & High Hand Board"
              description="Active Promotions, Live High Hand Hero Slide, Bad Beat Jackpot Ticker - Auto-Rotates"
              url={`${getBaseUrl()}/commander/displays/promotions`}
              path="/commander/displays/promotions"
              venueId={venueId}
              {...sendProps('promotions', 'promotions', 'Promotions Board')}
              copied={copied}
              onCopy={copyUrl}
              onOpen={openDisplay}
              color="#1054AE"
            />
            <DisplayCard
              icon={Trophy}
              title="Free Rolls Wallboard"
              description="Live Free Roll Qualifiers, On The Bubble Watch, Stack Tiers, Countdown, And Check-In QR"
              url={`${getBaseUrl()}/commander/displays/freerolls`}
              path="/commander/displays/freerolls"
              venueId={venueId}
              {...sendProps('freerolls', 'freerolls', 'Free Rolls Board')}
              copied={copied}
              onCopy={copyUrl}
              onOpen={openDisplay}
              color="#1054AE"
            />
            <DisplayCard
              icon={Monitor}
              title="Announcements"
              description="Room-Wide Messages, Urgent Alerts, Room Open/Closed Status"
              url={`${getBaseUrl()}/commander/displays/announcements`}
              path="/commander/displays/announcements"
              venueId={venueId}
              {...sendProps('announcements', 'announcements', 'Announcements')}
              copied={copied}
              onCopy={copyUrl}
              onOpen={openDisplay}
              color="#1054AE"
            />
            <DisplayCard
              icon={Tv}
              title="Sports & Live-TV L-Bar Overlay"
              description="16:9 Live Sports Video Cutout With Cash Waitlist Rail, High Hand, Bad Beat Jackpot, And Seat Calls"
              url={`${getBaseUrl()}/commander/displays/l-bar`}
              path="/commander/displays/l-bar"
              venueId={venueId}
              {...sendProps('l_bar', 'l_bar', 'Sports L-Bar Overlay')}
              copied={copied}
              onCopy={copyUrl}
              onOpen={openDisplay}
              color="#1054AE"
            />
          </div>
        </div>

        {/* Player / Table Displays (Dynamic Venue Tables) */}
        <div className="px-4 pb-3">
          <details className="cmd-hub-group" open={tables.length > 0 && tables.length <= 2}>
          <summary className="cursor-pointer text-sm font-semibold text-[#BDD0E2] uppercase tracking-wider mb-2">
            Player Table Displays ({tables.length})
          </summary>
          <p className="text-xs text-[#BDD0E2] mb-2">
            Mount At Each Table - Players See Live Countdown Timers. Clean URL Per Configured Table.
          </p>
          {tables.length === 0 ? (
            <div className="bg-[#0A1829] rounded-xl border border-[#445E77] p-6 text-center">
              <Timer className="w-8 h-8 text-[#7F97B0] mx-auto mb-2" />
              <p className="text-sm text-[#BDD0E2]">No Tables Configured For This Venue</p>
              <p className="text-xs text-[#BDD0E2]/70 mt-1">Add Tables In Floor Settings To Generate Player Display URLs</p>
            </div>
          ) : (
            <div className="space-y-2">
              {tables.map(tbl => {
                const tNum = tbl.table_number || tbl.number;
                const tablePath = venueId
                  ? `/commander/player/${tNum}?venue=${venueId}`
                  : `/commander/player/${tNum}`;
                return (
                  <DisplayCard
                    key={tbl.id || tNum}
                    icon={Timer}
                    title={`${tableDisplayName(tNum, tbl.table_name)} - Player View`}
                    description={`Live Countdown Timers For Seated Players At Table ${tNum}`}
                    url={`${getBaseUrl()}${tablePath}`}
                    path={tablePath}
              {...sendProps(`player-${tNum}`, null, `Table ${tNum} Player View`)}
                    copied={copied}
                    onCopy={copyUrl}
                    onOpen={openDisplay}
                    color="#1054AE"
                  />
                );
              })}
            </div>
          )}
          </details>
        </div>

        {/* Staff Displays */}
        <div className="px-4 pb-3">
          <h2 className="text-sm font-semibold text-[#BDD0E2] uppercase tracking-wider mb-2">
            Staff Displays
          </h2>
          <div className="space-y-2">
            <DisplayCard
              icon={Users}
              title="Dealer Rotation"
              description="Live Table Assignments, 30-Min Down Countdown, Push Queue, And Break Timers"
              url={`${getBaseUrl()}/commander/displays/dealers`}
              path="/commander/displays/dealers"
              venueId={venueId}
              {...sendProps('dealers', 'dealers', 'Dealer Rotation')}
              copied={copied}
              onCopy={copyUrl}
              onOpen={openDisplay}
              color="#1054AE"
            />
          </div>
        </div>

        {/* Lobby & Leaderboard */}
        <div className="px-4 pb-3">
          <h2 className="text-sm font-semibold text-[#BDD0E2] uppercase tracking-wider mb-2">
            Lobby &amp; Leaderboard
          </h2>
          <div className="space-y-2">
            <DisplayCard
              icon={Monitor}
              title="Lobby Display"
              description="Walk-In Player View: Running Games, Open Seats, Waitlist Counts, Upcoming Tournaments"
              url={`${getBaseUrl()}/commander/lobby`}
              path="/commander/lobby"
              venueId={venueId}
              {...sendProps('lobby', null, 'Lobby Display')}
              copied={copied}
              onCopy={copyUrl}
              onOpen={openDisplay}
              color="#1054AE"
            />
            <DisplayCard
              icon={Trophy}
              title="Leaderboard"
              description="Full-Field Player Rankings, Prize Pool Ladder, Tournament Leagues - Auto-Rotates"
              url={`${getBaseUrl()}/commander/displays/leaderboard`}
              path="/commander/displays/leaderboard"
              venueId={venueId}
              {...sendProps('leaderboard', 'leaderboard', 'Leaderboard')}
              copied={copied}
              onCopy={copyUrl}
              onOpen={openDisplay}
              color="#1054AE"
            />
            <DisplayCard
              icon={Trophy}
              title="League Standings TV"
              description="Pinned Single-League 10ft TV Wallboard With Championship Cut Line, Prize Ladder & Secondary Award Leaders"
              url={
                selectedLeagueId
                  ? `${getBaseUrl()}/commander/displays/leaderboard?league_id=${encodeURIComponent(selectedLeagueId)}`
                  : `${getBaseUrl()}/commander/displays/leaderboard`
              }
              path={
                selectedLeagueId
                  ? `/commander/displays/leaderboard?league_id=${encodeURIComponent(selectedLeagueId)}`
                  : '/commander/displays/leaderboard'
              }
              venueId={venueId}
              copied={copied}
              onCopy={copyUrl}
              onOpen={openDisplay}
              color="#1054AE"
              extraAction={
                <div className="flex flex-wrap items-center gap-2">
                  {leagues.length > 0 && (
                    <select
                      aria-label="Select League For TV Display"
                      data-testid="displays-league-tv-picker"
                      value={selectedLeagueId}
                      onChange={(e) => setSelectedLeagueId(e.target.value)}
                      className="h-9 px-2.5 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-semibold text-[#F2F7FF]"
                    >
                      {leagues.map((lg) => (
                        <option key={lg.id} value={lg.id}>
                          {lg.name}{lg.season ? ` (${lg.season})` : ''}
                        </option>
                      ))}
                    </select>
                  )}
                  {selectedLeagueId && (
                    <SatinButton
                      variant="secondary"
                      size="sm"
                      type="button"
                      onClick={() =>
                        openDisplay(`/commander/displays/league-embed?league_id=${encodeURIComponent(selectedLeagueId)}`)
                      }
                      className="h-9 px-3 text-xs font-semibold whitespace-nowrap flex items-center gap-1.5"
                    >
                      <Globe className="w-3.5 h-3.5" aria-hidden="true" />
                      Website Embed
                    </SatinButton>
                  )}
                </div>
              }
            />
          </div>
        </div>

        {/* Tournament Displays */}
        {activeTournaments.length > 0 && (
          <div className="px-4 pb-3">
            <h2 className="text-sm font-semibold text-[#BDD0E2] uppercase tracking-wider mb-2">
              Tournament Displays
            </h2>
            <div className="space-y-2">
              {activeTournaments.map(t => (
                <div key={`td-${t.id}`}>
                  <DisplayCard
                    icon={Tv}
                    title={`${t.name} - Structure`}
                    description="Full Blind Schedule With Current Level Highlighted And Auto-Scroll"
                    url={`${getBaseUrl()}/commander/tournaments/${t.id}/structure-display`}
                    path={`/commander/tournaments/${t.id}/structure-display`}
                    venueId={venueId}
              {...sendProps(`structure-${t.id}`, null, `${t.name} Structure`)}
                    copied={copied}
                    onCopy={copyUrl}
                    onOpen={openDisplay}
                    color="#1054AE"
                  />
                  <div className="h-2" />
                  <DisplayCard
                    icon={Users}
                    title={`${t.name} - Seating Chart`}
                    description="All Tables With Player Seat Assignments, Chip Counts"
                    url={`${getBaseUrl()}/commander/tournaments/${t.id}/seating-display`}
                    path={`/commander/tournaments/${t.id}/seating-display`}
                    venueId={venueId}
              {...sendProps(`seating-${t.id}`, null, `${t.name} Seating Chart`)}
                    copied={copied}
                    onCopy={copyUrl}
                    onOpen={openDisplay}
                    color="#EF4444"
                  />
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Combined Displays */}
        <div id="display-combined" className="scroll-mt-24 px-4 pb-6">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
            <h2 className="text-sm font-semibold text-[#BDD0E2] uppercase tracking-wider">
              Combined Split-Screen Displays
            </h2>
            {activeTournaments.length > 1 && (
              <div className="flex items-center gap-2">
                <label htmlFor="combined-tournament-select" className="text-xs text-[#BDD0E2] font-semibold">
                  Tournament:
                </label>
                <select
                  id="combined-tournament-select"
                  value={combinedTournamentId}
                  onChange={e => setSelectedTournamentId(e.target.value)}
                  className="px-2.5 py-1.5 rounded-lg bg-[#0A1829] border border-[#445E77] text-xs font-semibold text-white"
                >
                  {activeTournaments.map(t => (
                    <option key={t.id} value={t.id}>{t.name}</option>
                  ))}
                </select>
              </div>
            )}
          </div>
          <div className="space-y-2">
            {activeTournaments.length > 0 && (
              <>
                <DisplayCard
                  icon={Sparkles}
                  title="3-Panel: Waitlist + High Hand + Clock"
                  description="Flagship Table Captain Split: Live Waitlist, High Hand Winner, And Tournament Clock"
                  url={`${getBaseUrl()}/commander/displays/combined?layout=waitlist+high_hand+clock&tournament=${combinedTournamentId}`}
                  path={`/commander/displays/combined?layout=waitlist+high_hand+clock&tournament=${combinedTournamentId}`}
                  venueId={venueId}
                  {...sendProps(`combined-1`, null, null)}
                  copied={copied}
                  onCopy={copyUrl}
                  onOpen={openDisplay}
                  color="#1054AE"
                />
                <DisplayCard
                  icon={Tv}
                  title="Clock + Waitlist"
                  description="Split-Screen: Tournament Clock Left, Waitlist Right"
                  url={`${getBaseUrl()}/commander/displays/combined?layout=clock+waitlist&tournament=${combinedTournamentId}`}
                  path={`/commander/displays/combined?layout=clock+waitlist&tournament=${combinedTournamentId}`}
                  venueId={venueId}
                  {...sendProps(`combined-2`, null, null)}
                  copied={copied}
                  onCopy={copyUrl}
                  onOpen={openDisplay}
                  color="#1054AE"
                />
                <DisplayCard
                  icon={Tv}
                  title="Clock + Promotions"
                  description="Split-Screen: Tournament Clock Left, Promotions Right"
                  url={`${getBaseUrl()}/commander/displays/combined?layout=clock+promotions&tournament=${combinedTournamentId}`}
                  path={`/commander/displays/combined?layout=clock+promotions&tournament=${combinedTournamentId}`}
                  venueId={venueId}
                  {...sendProps(`combined-3`, null, null)}
                  copied={copied}
                  onCopy={copyUrl}
                  onOpen={openDisplay}
                  color="#1054AE"
                />
                <DisplayCard
                  icon={Tv}
                  title="3-Panel: Clock + Waitlist + Promotions"
                  description="Clock + Waitlist + Promotions On One Screen"
                  url={`${getBaseUrl()}/commander/displays/combined?layout=clock+waitlist+promotions&tournament=${combinedTournamentId}`}
                  path={`/commander/displays/combined?layout=clock+waitlist+promotions&tournament=${combinedTournamentId}`}
                  venueId={venueId}
                  {...sendProps(`combined-4`, null, null)}
                  copied={copied}
                  onCopy={copyUrl}
                  onOpen={openDisplay}
                  color="#1054AE"
                />
              </>
            )}
            {/* Split Clock and the Dealer And Floor View (2026-12-13): each event in its own preset. */}
            <DisplayCard
              icon={Tv}
              title="Split Clock"
              description="Two Running Tournaments Side By Side, Stacked On Portrait Screens"
              url={`${getBaseUrl()}/commander/displays/combined?layout=split${activeTournaments.length > 1 ? `&tournaments=${activeTournaments.slice(0, 2).map(t => t.id).join(',')}` : ''}`}
              path={`/commander/displays/combined?layout=split${activeTournaments.length > 1 ? `&tournaments=${activeTournaments.slice(0, 2).map(t => t.id).join(',')}` : ''}`}
              venueId={venueId}
              {...sendProps(`combined-split`, null, null)}
              copied={copied}
              onCopy={copyUrl}
              onOpen={openDisplay}
              color="#1054AE"
            />
            {activeTournaments.length > 0 && <DisplayCard
              icon={Tv}
              title="Dealer And Floor Clock"
              description="Level, Time, Blinds And Ante In The Event's Clock Colors"
              url={`${getBaseUrl()}/commander/tournaments/${combinedTournamentId}/clock-display?view=dealer`}
              path={`/commander/tournaments/${combinedTournamentId}/clock-display?view=dealer`}
              venueId={venueId}
              {...sendProps(`combined-dealer`, null, null)}
              copied={copied}
              onCopy={copyUrl}
              onOpen={openDisplay}
              color="#1054AE"
            />}
            <DisplayCard
              icon={Sparkles}
              title="Waitlist + High Hand"
              description="Split-Screen: Waitlist Board Left, Live High Hand Right"
              url={`${getBaseUrl()}/commander/displays/combined?layout=waitlist+high_hand`}
              path="/commander/displays/combined?layout=waitlist+high_hand"
              venueId={venueId}
                  {...sendProps(`combined-5`, null, null)}
              copied={copied}
              onCopy={copyUrl}
              onOpen={openDisplay}
              color="#1054AE"
            />
            <DisplayCard
              icon={Tv}
              title="Waitlist + Promotions"
              description="Split-Screen: Waitlist Board Left, Promotions Right"
              url={`${getBaseUrl()}/commander/displays/combined?layout=waitlist+promotions`}
              path="/commander/displays/combined?layout=waitlist+promotions"
              venueId={venueId}
                  {...sendProps(`combined-6`, null, null)}
              copied={copied}
              onCopy={copyUrl}
              onOpen={openDisplay}
              color="#1054AE"
            />
          </div>
        </div>

        {/* Custom Venue Flyer, F&B Special & Sponsor Ad Slides */}
        <TvSlidesManager venueId={venueId} onToast={setToast} />

        {/* Sponsor & Break Revenue Ad Slots */}
        <TvSponsorManagerPanel venueId={venueId} onToast={setToast} canViewReport={!staffRole || MANAGER_ROLES.includes(staffRole)} />

        {/* Public Website Embed Widget & Promo Links */}
        <PublicEmbedSnippetCard venueId={venueId} origin={getBaseUrl()} copied={copied} onCopy={copyUrl} />
        </>}
      </CobaltWorkspace>
      {showDistanceSim && (
        <TvDistanceSimulatorModal open={true} onClose={() => setShowDistanceSim(false)} />
      )}
      {showWallTemplates && venueId && (
        <TvWallTemplatesModal
          open={true}
          venueId={venueId}
          onClose={() => setShowWallTemplates(false)}
          onApplied={fetchData}
          onToast={setToast}
          onCopy={copyUrl}
        />
      )}
      {commissioningDevice && venueId && (
        <TvCommissioningWizard
          open={true}
          venueId={venueId}
          device={commissioningDevice}
          onClose={() => setCommissioningDevice(null)}
          onCompleted={fetchData}
          onToast={setToast}
        />
      )}
      {diagnosticsDeviceId && (
        <TvDiagnosticsDrawer
          open={true}
          device={devices.find((d) => d.device_id === diagnosticsDeviceId) || null}
          serverVersion={serverVersion}
          busy={Boolean(updatingDeviceId)}
          capturingProof={requestingProofId === diagnosticsDeviceId}
          formatSeen={formatSeen}
          onClose={() => setDiagnosticsDeviceId('')}
          onCaptureProof={handleRequestLiveProof}
          onHardRepair={handleHardRepairTv}
          onReplaceStick={handleReplaceStick}
          onRemove={(dev) => handleRemoveDevice(dev.device_id, dev.device_name, true)}
        />
      )}
      <ConfirmDialog />
    </CommanderLayout>
  );
}

function DisplayCard({ icon: Icon, title, description, url, path, venueId = null, copied, onCopy, onOpen, color, send, extraAction = null, clockCard = false }) {
  const effectivePath = withVenueParam(path, venueId);
  const effectiveUrl = url ? withVenueParam(url, venueId) : url;
  const previewPath = buildPreviewPath(effectivePath);
  const isCopied = copied === effectiveUrl;
  // One row per screen: what it is on the left, the three things staff do
  // with it on the right. On a phone the actions wrap under the text.
  return (
    <div className={`cmd-display-card bg-[#0A1829] rounded-xl border border-[#445E77] px-4 py-3 flex flex-col gap-3 ${clockCard ? 'min-w-0 break-words' : 'md:flex-row md:items-center'}`}>
      <div className="flex items-start gap-3 flex-1 min-w-0">
        <div
          className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0"
          style={{ backgroundColor: `${color}15` }}
        >
          <Icon className="w-4 h-4" style={{ color }} />
        </div>
        <div className="flex-1 min-w-0">
          <p className="text-sm font-semibold text-white leading-tight">{title}</p>
          <p className="text-xs text-[#BDD0E2] leading-snug">{description}</p>
          <code className="block text-[11px] text-[#7F97B0] truncate mt-1" title={effectiveUrl}>{effectiveUrl}</code>
        </div>
      </div>
      <div className={`flex flex-wrap items-start gap-2 ${clockCard ? 'min-w-0 [&>*]:max-w-full' : 'md:flex-nowrap md:shrink-0'}`}>
        {extraAction}
        {send && <SendToTvControl {...send} title={send.title || title} />}
        <SatinButton variant="secondary"
          type="button"
          onClick={() => onCopy(effectiveUrl)}
          title="Copy Clean Fullscreen TV URL"
          aria-label={`Copy Clean TV URL For ${title}`}
          className="h-9 px-3 flex-1 md:flex-none justify-center whitespace-nowrap rounded-lg text-[#BDD0E2] text-xs font-semibold flex items-center gap-1.5 active:bg-[#1B3753]"
        >
          {isCopied
            ? <CheckCircle2 className="w-4 h-4 text-[#F2F7FF]" />
            : <Copy className="w-4 h-4" />}
          {isCopied ? 'Copied' : 'Copy Link'}
        </SatinButton>
        <SatinButton variant="secondary"
          type="button"
          onClick={() => onOpen(previewPath)}
          title="Open With Staff Preview Controls"
          className="h-9 px-3 flex-1 md:flex-none whitespace-nowrap rounded-lg text-[#BDD0E2] text-xs font-semibold active:bg-[#1B3753]"
        >
          Preview
        </SatinButton>
        <SatinButton variant="primary"
          type="button"
          onClick={() => onOpen(effectivePath)}
          title="Launch Clean Fullscreen TV Display"
          className="h-9 px-3 md:px-4 flex-1 md:flex-none justify-center whitespace-nowrap rounded-lg text-xs font-semibold flex items-center gap-1.5 active:opacity-90"
          style={{ color: '#FFFFFF' }}
        >
          <ExternalLink className="w-4 h-4" /> Open Display
        </SatinButton>
      </div>
    </div>
  );
}
