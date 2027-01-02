import { membershipPlanStatus } from '../../src/lib/commander/memberDefaults';
import dynamic from 'next/dynamic';
/**
 * Club Commander - Members Page
 * Full member management: list, search, quick status filters, sort, CSV import/export,
 * USB barcode/QR wedge scan, ScanMemberModal callbacks, Full Profile links, detail view.
 * NO EMOJIS (per /no-emoji-commander)
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import useSWR from 'swr';
import Image from 'next/image';
import { useRouter } from 'next/router';
import { businessDateKey } from '../../src/lib/commander/businessDate';
import SEOHead from '../../src/components/seo/SEOHead';
import {
  Users, UserPlus, ScanLine, Search, Filter, ChevronDown, User,
  Clock, Loader2, DollarSign, Upload, Download,
  ExternalLink, ArrowUpDown, ShieldAlert, Check, AlertCircle, X, Usb, ArrowUp, ArrowDown, QrCode,
  Printer, Copy, Activity, CreditCard, ShieldCheck, Award,
} from 'lucide-react';
import { parseAamva, looksLikeAamva } from '@smarter-poker/commander-shared/lib/idscan/aamva.mjs';
import {
  DEFAULT_BAUD_RATE,
  isWebSerialSupported,
  normalizeBaudRate,
  diagnoseRawScanPayload,
  getSharedSerialScanner,
} from '@smarter-poker/commander-shared/lib/idscan/serialScanner.mjs';
import {
  isWebUsbSupported,
  getSharedFlatbedScanner,
} from '@smarter-poker/commander-shared/lib/idscan/m280Flatbed.mjs';
import { applyFlatbedAutoTrigger } from '../../src/lib/commander/flatbedAutoTrigger';
import { recordScannerTelemetryEvent, scanClockNow } from '../../src/lib/commander/scannerHealthTelemetry';
import { readFlatbedId } from '../../src/lib/commander/flatbedIdScan';
import { readIdSecurityFromSettings } from '../../src/lib/commander/idSecurityConfig';
import { saveMemberIdEntry } from '../../src/lib/commander/memberIdSave';
import { countVideoInputs } from '../../src/lib/commander/memberIdScannerEntry';
const IdMatchChooserDialog = dynamic(() => import('../../src/components/commander/members/IdMatchChooserDialog'), { ssr: false });
const MemberIdScannerModal = dynamic(() => import('../../src/components/commander/members/MemberIdScannerModal'), { ssr: false });
const AddMemberModal = dynamic(() => import('../../src/components/commander/members/AddMemberModal'), { ssr: false });
const ScanMemberModal = dynamic(() => import('../../src/components/commander/members/ClubJaqkAwareScanMemberModal'), { ssr: false });
const MembershipFormButton = dynamic(() => import('../../src/components/commander/members/MembershipFormButton'), { ssr: false });
const BulkBonusDialog = dynamic(() => import('../../src/components/commander/members/BulkBonusDialog'), { ssr: false });
const MemberWalletAndSeatPrefsModal = dynamic(() => import('../../src/components/commander/members/MemberWalletAndSeatPrefsModal'), { ssr: false });
// Register the lazy WASM QR decoder before the Scan button can open its camera.
import '../../src/lib/commander/registerQrFallback';
import useDebounce from '../../src/hooks/useDebounce';
import useVisibilityPolling from '../../src/hooks/useVisibilityPolling';
import Pagination from '../../src/components/commander/shared/Pagination';
const MemberDetailPanel = dynamic(() => import('../../src/components/commander/members/MemberDetailPanel'), { ssr: false });
// Managers only, loaded when opened: the duplicate scan reads the whole roster.
const DuplicateMembersPanel = dynamic(() => import('../../src/components/commander/members/DuplicateMembersPanel'), { ssr: false });
import { useConfirmAction } from '../../src/components/commander/shared/ConfirmModal';
import { replaceLostMemberCard } from '../../src/lib/commander/memberLostCard';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import { busEmit } from '../../src/engine/EventBus';
import { getStaffSession } from '../../src/lib/commander/clientAuth';
import { JAQK_SAMPLE_PLAYER_CARDS, isClubJaqkDemoBrowserSession } from '../../src/lib/commander/clubJaqkDemoSession';
import { hasRole, PRINT_QUEUE_ROLES, MANAGER_ROLES, CASHIER_VIEW_ROLES, ID_DOCUMENT_VIEW_ROLES } from '../../src/lib/commander/roleGuard';
import { getMemberCardQrPayload } from '../../src/lib/commander/memberCardQr';
import TestDataFilter from '../../src/components/commander/shared/TestDataFilter';
import { identifyScannedMember, ID_LOOKUP_FAILED } from '../../src/lib/commander/identifyScannedMember';
import MemberLeagueBadges from '../../src/components/commander/leagues/MemberLeagueBadges';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import PageBar from '../../src/components/commander/shared/PageBar';
import InlineStyle from '../../src/components/commander/shared/InlineStyle';
import { apiData, apiError, asArray, readJson } from '../../src/lib/commander/apiShape';
import { ticketSummary } from '../../src/lib/commander/ticketScan';
import { collectMemberExport, readMemberPage } from '../../src/lib/commander/memberDirectory';
import { escapeCsvCell } from '../../src/lib/commander/reportExport';
import { buildMemberExportRows } from '../../src/lib/commander/memberImportClient';
import { encodeSafeCsvRows } from '../../src/lib/commander/csvSafe';
import { earnedTierCells, earnedTierFilterOptions, indexMemberTiers } from '../../src/lib/commander/earnedTierTools';
import LoadError from '../../src/components/commander/shared/LoadError';
import { SatinButton, SatinChip, SatinDialog, SatinPanel } from '../../src/components/commander/shared/Satin';
import { qrImageUrl } from '../../src/lib/commander/qrSymbol';
import {
  HARDWARE_SCAN_EVENT,
  classifyHardwareScan,
  isDriverLicenseScan,
  isWorldHubProfileScan,
} from '../../src/lib/commander/hardwareWedge';
import {
  consumePendingIdScan,
  consumePendingWorldHubProfile,
  playScanTone,
} from '../../src/lib/commander/scanFeedback';

const TIER_COLORS = {
  daily: '#1054AE',
  weekly: '#1054AE',
  monthly: '#1054AE',
  yearly: '#1054AE',
  vip: '#1054AE',
  standard: '#BDD0E2',
};
const TIER_LABELS = {
  daily: 'Daily',
  weekly: 'Weekly',
  monthly: 'Monthly',
  yearly: 'Yearly',
  vip: 'Legacy VIP Access',
  standard: 'No Plan',
};
const STATUS_COLORS = {
  active: '#1054AE',
  suspended: '#1054AE',
  expired: '#9FB3C8',
  banned: '#EF4444',
};
const STATUS_LABELS = {
  active: 'Active',
  suspended: 'Suspended',
  expired: 'Expired',
  banned: 'Banned',
};

const DIRECTORY_VIEWS = [
  { id: 'all', label: 'All Members' },
  { id: 'active', label: 'Active' },
  { id: 'expiring_soon', label: 'Expiring Soon' },
  { id: 'expired', label: 'Expired' },
  { id: 'suspended_banned', label: 'Suspended / Banned' },
  { id: 'vip', label: 'Yearly Or Legacy VIP Access' },
  { id: 'has_time', label: 'Has Time' },
  { id: 'has_comps', label: 'Has Comps' },
  { id: 'needs_card', label: 'Needs Card Printed' },
  { id: 'last_import', label: 'From Last Import' },
  { id: 'needs_waiver', label: 'Needs Waiver' },
  { id: 'needs_id', label: 'Needs Or Expired ID' },
  { id: 'unclaimed_card', label: 'Unclaimed Digital Card' },
];

const ACCOUNT_OPTIONS = [
  { id: 'all', label: 'All' },
  { id: 'linked', label: 'Linked' },
  { id: 'unlinked', label: 'Unlinked' },
];

function SortHeading({ field, label, sortBy, sortDir, onSort }) {
  const active = sortBy === field;
  const direction = sortDir === 'asc' ? 'ascending' : 'descending';
  const Icon = active ? (sortDir === 'asc' ? ArrowUp : ArrowDown) : ArrowUpDown;
  return (
    <th scope="col" aria-sort={active ? direction : undefined} className="text-left">
      <SatinButton variant="ghost" onClick={() => onSort(field)} className="cmd-member-sort">
        {label}<Icon aria-hidden="true" size={16} />
      </SatinButton>
    </th>
  );
}

function extractErrText(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) return json.error.message.trim();
  if (typeof json.message === 'string' && json.message.trim()) return json.message.trim();
  return fallback;
}

function formatStatusLabel(status) {
  if (!status) return 'Unknown';
  const key = String(status).toLowerCase();
  return STATUS_LABELS[key] || key.replace(/\b\w/g, (c) => c.toUpperCase());
}

const SCANNER_BAUD_PREF_KEY = 'commander_id_scanner_baud';

function readSavedBaudRate() {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return DEFAULT_BAUD_RATE;
    return normalizeBaudRate(window.localStorage.getItem(SCANNER_BAUD_PREF_KEY), DEFAULT_BAUD_RATE);
  } catch (_err) {
    return DEFAULT_BAUD_RATE;
  }
}

function formatTierLabel(tier) {
  if (!tier) return 'No Plan';
  const key = String(tier).toLowerCase();
  return TIER_LABELS[key] || key.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

// Keep the last directory entry in tab memory only. Search terms may contain
// member contact details, so they never go in a URL or persistent storage.
let previousDirectoryView;
let cachedHardwareStatus = null;

export default function MembersPage() {
  const router = useRouter();
  const [staff, setStaff] = useState(null);
  const [venueId, setVenueId] = useState(null);
  const [venueName, setVenueName] = useState('');

  // Data
  const canCreateMember = hasRole(staff, CASHIER_VIEW_ROLES);
  const canViewIdDocuments = hasRole(staff, ID_DOCUMENT_VIEW_ROLES);
  const canManageMembers = hasRole(staff, MANAGER_ROLES);
  const [page, setPage] = useState(1);

  // Filters & Sorting
  const [search, setSearch] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [testData, setTestData] = useState('all');
  const [quickFilter, setQuickFilter] = useState('all');
  const [complianceFilter, setComplianceFilter] = useState('');
  const [linkedFilter, setLinkedFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('');
  const [tierFilter, setTierFilter] = useState('');
  const [earnedTierFilter, setEarnedTierFilter] = useState('');
  const [showBulkBonus, setShowBulkBonus] = useState(false);
  const [sortBy, setSortBy] = useState('created_at');
  const [sortDir, setSortDir] = useState('desc');
  const [showFilters, setShowFilters] = useState(false);

  const [showTools, setShowTools] = useState(false);
  const [showDuplicates, setShowDuplicates] = useState(false);
  const { requestConfirm, ConfirmDialog } = useConfirmAction();
  const replacingCardRef = useRef(false);
  const [showPrefillQrModal, setShowPrefillQrModal] = useState(false);
  const [copiedPrefillUrl, setCopiedPrefillUrl] = useState(false);
  const [hardwareStatus, setHardwareStatus] = useState(() => (
    cachedHardwareStatus || {
      receiptLabel: 'Browser Print',
      receiptReady: false,
      stickerLabel: 'Standby',
      stickerReady: false,
      stickerWarning: '',
      testing: false,
      lastResult: '',
    }
  ));
  const filterCount = [
    quickFilter !== 'all',
    Boolean(complianceFilter),
    linkedFilter !== 'all',
    Boolean(statusFilter),
    Boolean(tierFilter),
    Boolean(earnedTierFilter),
    testData !== 'all',
  ].filter(Boolean).length;

  const entryKey = useRef(null);
  const restoreScroll = useRef(null);
  const detailOrigin = useRef(null);

  // Actions / UI state
  const [showAddModal, setShowAddModal] = useState(false);
  const [pendingScannedId, setPendingScannedId] = useState(null);
  const [openAddWithScanner, setOpenAddWithScanner] = useState(false);
  const [showScanModal, setShowScanModal] = useState(false);
  const [selectedMember, setSelectedMember] = useState(null);
  const [walletPrefsMember, setWalletPrefsMember] = useState(null);
  const [cardPrintPrefs, setCardPrintPrefs] = useState({ format: '80mm', mode: 'auto', theme: 'light' });
  const [exporting, setExporting] = useState(false);
  const [wedgeScanning, setWedgeScanning] = useState(false);
  const [toast, setToast] = useState(null);
  const [checkinRewardBanner, setCheckinRewardBanner] = useState(null);
  const [checkinLeague, setCheckinLeague] = useState(null);
  const [serialSupported, setSerialSupported] = useState(false);
  const [serialState, setSerialState] = useState({
    status: 'disconnected',
    deviceLabel: '',
    baudRate: DEFAULT_BAUD_RATE,
  });
  const [flatbedState, setFlatbedState] = useState({
    status: 'disconnected',
    deviceLabel: '',
    cameraReady: false,
  });
  const [flatbedDecoding, setFlatbedDecoding] = useState(false);
  const serialScannerRef = useRef(null);
  const flatbedScannerRef = useRef(null);
  const flatbedDecodingRef = useRef(false);
  const showAddModalRef = useRef(false);
  showAddModalRef.current = showAddModal;
  const showScanModalRef = useRef(false);
  showScanModalRef.current = showScanModal;
  const idLookupBusyRef = useRef(false);
  // More than one record could match a scanned ID: staff choose.
  const [idMatchChoice, setIdMatchChoice] = useState(null); // { candidates, scannedName, addNew }
  // Plugged-in scanner / by-hand ID window for the member open in the panel.
  const [idScannerMember, setIdScannerMember] = useState(null);
  const [idScannerNoCamera, setIdScannerNoCamera] = useState(false);
  const idWindowOpenRef = useRef(false);
  idWindowOpenRef.current = Boolean(idScannerMember || idMatchChoice);
  // The club's own age rule, from Settings. Null until read: never guess it.
  const [minimumAge, setMinimumAge] = useState(null);

  useEffect(() => { showAddModalRef.current = showAddModal; }, [showAddModal]);

  useEffect(() => { busEmit.sessionStart('commander-members'); }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  // Auth
  useEffect(() => {
    const toLogin = () => {
      router.push('/commander/login').catch((e) => console.warn('[App] Handled promise rejection:', e?.message || e));
    };
    const stored = getStaffSession();
    if (!stored) { toLogin(); return; }
    try {
      const data = JSON.parse(stored);
      if (!data?.venue_id) { toLogin(); return; }
      const key = window.history.state?.key;
      if (key && entryKey.current !== key) {
        entryKey.current = key;
        const view = previousDirectoryView;
        if (view?.key === key && view.venueId === data.venue_id && view.staffId === (data.id || data.user_id)) {
          setSearch(view.searchInput);
          setSearchInput(view.searchInput);
          setQuickFilter(view.quickFilter);
          setComplianceFilter(view.complianceFilter || '');
          setLinkedFilter(view.linkedFilter || 'all');
          setStatusFilter(view.statusFilter);
          setTierFilter(view.tierFilter);
          setEarnedTierFilter(view.earnedTierFilter || '');
          setTestData(view.testData);
          setSortBy(view.sortBy);
          setSortDir(view.sortDir);
          setShowFilters(view.showFilters);
          setPage(view.page);
          restoreScroll.current = view.scrollY;
        }
      }
      setStaff(data);
      setVenueId(data.venue_id);
      setVenueName(data.venue_name || '');
    } catch {
      toLogin();
    }
  }, [router]);

  useEffect(() => {
    if (!staff || !entryKey.current) return;
    const remember = () => {
      previousDirectoryView = {
        key: entryKey.current, staffId: staff.id || staff.user_id, venueId: staff.venue_id,
        searchInput, quickFilter, complianceFilter, linkedFilter, statusFilter, tierFilter, earnedTierFilter, testData,
        sortBy, sortDir, showFilters, page, scrollY: window.scrollY,
      };
    };
    router.events.on('routeChangeStart', remember);
    return () => router.events.off('routeChangeStart', remember);
  }, [router.events, staff, searchInput, quickFilter, complianceFilter, linkedFilter, statusFilter, tierFilter, earnedTierFilter, testData, sortBy, sortDir, showFilters, page]);

  const buildMembersParams = useCallback((override = {}) => {
    const params = new URLSearchParams({
      venue_id: String(venueId),
      page: String(override.page ?? page),
      limit: String(override.limit ?? 50),
      sort: sortBy,
      dir: sortDir,
    });
    if (testData !== 'all') params.set('test_data', testData);
    const term = (override.search ?? search).trim();
    if (term) params.set('search', term);

    // Quick chip filters
    if (quickFilter === 'active') {
      params.set('status', 'active');
    } else if (quickFilter === 'expiring_soon') params.set('expiring_soon', 'true');
    else if (quickFilter === 'expired') params.set('expired', 'true');
    else if (quickFilter === 'suspended_banned') params.set('status', 'suspended_banned');
    else if (quickFilter === 'vip') params.set('vip', 'true');
    else if (quickFilter === 'has_time') params.set('has_time', 'true');
    else if (quickFilter === 'has_comps') params.set('has_comps', 'true');
    else if (quickFilter === 'needs_card') params.set('needs_card', 'true');
    else if (quickFilter === 'last_import') params.set('last_import', 'true');
    else if (quickFilter === 'needs_waiver') params.set('needs_waiver', 'true');
    else if (quickFilter === 'needs_id' && canViewIdDocuments) params.set('filter', 'missing_id');
    else if (quickFilter === 'unclaimed_card') params.set('unclaimed_card', 'true');

    // Compliance & invite chips (`filter=missing_id` or `filter=unlinked`)
    if (complianceFilter === 'missing_id' && canViewIdDocuments) {
      params.set('filter', 'missing_id');
    } else if (complianceFilter === 'unlinked') {
      params.set('filter', 'unlinked');
    }

    // Explicit dropdown overrides
    if (statusFilter) params.set('status', statusFilter);
    if (params.get('status') === 'active') params.set('current_plan', 'true');
    if (tierFilter) params.set('tier', tierFilter);
    if (earnedTierFilter) params.set('earned_tier', earnedTierFilter);
    if (linkedFilter === 'linked' || linkedFilter === 'unlinked') params.set('linked', linkedFilter);

    return params;
  }, [venueId, page, sortBy, sortDir, search, testData, quickFilter, complianceFilter, canViewIdDocuments, linkedFilter, statusFilter, tierFilter, earnedTierFilter]);

  const membersKey = venueId && staff
    ? [`/api/commander/members?${buildMembersParams().toString()}`, staff.id || staff.user_id, staff.role]
    : null;

  const { data: memberPage, error: rosterError, isLoading: loading, mutate: fetchMembers } = useSWR(
    membersKey,
    async ([url]) => {
      const res = await commanderFetch(url);
      const json = await readJson(res);
      if (!res.ok || json?.success === false) throw new Error(extractErrText(json, 'Could Not Load Members'));
      return readMemberPage(json);
    },
    { revalidateOnFocus: true, shouldRetryOnError: false, dedupingInterval: 5000 }
  );
  const members = memberPage?.members;
  const total = memberPage?.total;

  // Earned rewards program (labels for the Earned Tier filter and CSV columns).
  const { data: rewardsProgram } = useSWR(
    venueId && staff ? [`/api/commander/memberships/rewards?venue_id=${encodeURIComponent(venueId)}`, staff.id || staff.user_id] : null,
    async ([url]) => {
      const res = await commanderFetch(url);
      const json = await readJson(res);
      if (!res.ok || json?.success === false) return null;
      const data = apiData(json);
      return data?.configured ? data.rules : null;
    },
    { revalidateOnFocus: false, shouldRetryOnError: false, dedupingInterval: 60000 }
  );
  const earnedTierOptions = earnedTierFilterOptions(rewardsProgram);

  const collectFilteredMembers = useCallback(() => collectMemberExport(async (exportPage, limit) => {
    // Use the visible search term even if the 300ms display debounce is pending.
    const params = buildMembersParams({ page: exportPage, limit, search: searchInput });
    const res = await commanderFetch(`/api/commander/members?${params}`);
    const json = await readJson(res);
    if (!res.ok || json?.success === false) throw new Error(extractErrText(json, 'Could Not Load Members'));
    return readMemberPage(json);
  }), [buildMembersParams, searchInput]);

  const directoryFilterSummary = useCallback(() => ({
    quick_filter: quickFilter,
    compliance_filter: complianceFilter || 'none',
    linked: linkedFilter,
    status: statusFilter || 'all',
    tier: tierFilter || 'all',
    earned_tier: earnedTierFilter || 'all',
    has_search: Boolean(searchInput.trim()),
  }), [quickFilter, complianceFilter, linkedFilter, statusFilter, tierFilter, earnedTierFilter, searchInput]);

  useEffect(() => {
    if (restoreScroll.current === null || !members?.length || loading) return;
    const frame = requestAnimationFrame(() => {
      window.scrollTo({ top: restoreScroll.current, behavior: 'instant' });
      restoreScroll.current = null;
    });
    return () => cancelAnimationFrame(frame);
  }, [members, loading]);

  useEffect(() => {
    if (!memberPage) return;
    setSelectedMember(prev => {
      const fresh = prev && memberPage.members.find(member => member.id === prev.id);
      return fresh ? { ...prev, ...fresh } : prev;
    });
    const lastPage = Math.max(1, Math.ceil(memberPage.total / 50));
    if (page > lastPage) setPage(lastPage);
  }, [memberPage, page]);

  // Commander Data Bus - wrap callback so AbortSignal is never passed as SWR args
  useCommanderSync(venueId, () => fetchMembers(), { entities: ['members'] });

  // Search debounce
  const debouncedSearchInput = useDebounce(searchInput, 300);
  useEffect(() => {
    if (debouncedSearchInput !== searchInput || debouncedSearchInput === search) return;
    setSearch(debouncedSearchInput);
    setPage(1);
  }, [debouncedSearchInput, searchInput, search]);

  const openMemberProfile = useCallback((m, event) => {
    if (!m?.id) return;
    if (typeof window !== 'undefined' && window.getSelection?.()?.toString().trim()) return;
    const url = `/commander/members/${encodeURIComponent(m.id)}`;
    if (event && (event.metaKey || event.ctrlKey || event.button === 1)) {
      if (typeof window !== 'undefined' && typeof window.open === 'function') {
        window.open(url, '_blank', 'noopener,noreferrer');
        return;
      }
    }
    router.push(url);
  }, [router]);

  const prefetchMemberProfile = useCallback((m) => {
    if (!m?.id || typeof router.prefetch !== 'function') return;
    router.prefetch(`/commander/members/${encodeURIComponent(m.id)}`).catch(() => {});
  }, [router]);

  const handleMemberRowKeyDown = useCallback((m, event, selector) => {
    if (!event) return;
    if (event.key === 'Enter' || event.key === ' ') {
      if (event.target === event.currentTarget) {
        event.preventDefault();
        openMemberProfile(m, event);
      }
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const container = event.currentTarget?.parentElement;
      if (!container) return;
      const items = Array.from(container.querySelectorAll(selector));
      const idx = items.indexOf(event.currentTarget);
      if (idx === -1) return;
      const nextIdx = event.key === 'ArrowDown'
        ? Math.min(items.length - 1, idx + 1)
        : Math.max(0, idx - 1);
      if (nextIdx !== idx && items[nextIdx]) {
        event.preventDefault();
        items[nextIdx].focus();
      }
    }
  }, [openMemberProfile]);

  // Open MemberDetailPanel with fresh full record (ensures DOB / ID / Notes are present)
  const openMemberDetail = useCallback(async (m, trigger) => {
    if (!m) return;
    detailOrigin.current = trigger ? { trigger, top: window.scrollY } : null;
    setSelectedMember(m);
    try {
      const res = await commanderFetch(`/api/commander/members/${m.id}`);
      const json = await readJson(res);
      const fullMember = apiData(json).member;
      if (res.ok && json?.success && fullMember) {
        setSelectedMember((prev) => (prev && prev.id === fullMember.id ? fullMember : prev));
      }
    } catch { /* keep list row if refresh fails */ }
  }, []);

  const closeMemberDetail = () => {
    setSelectedMember(null);
    const origin = detailOrigin.current;
    detailOrigin.current = null;
    if (origin?.trigger.isConnected) {
      origin.trigger.focus({ preventScroll: true });
      window.scrollTo({ top: origin.top, behavior: 'instant' });
    }
  };

  const handleScannedIdFields = useCallback(async (fields, meta = {}, idImages = null, extra = {}) => {
    if (!fields || !Object.keys(fields).length) {
      setToast({ type: 'error', text: 'That Scan Could Not Be Read As An ID.' });
      return false;
    }
    if (!canCreateMember) {
      setToast({ type: 'error', text: 'Member ID Lookup Is Not Available For Your Role' });
      return false;
    }
    if (idLookupBusyRef.current) return false;
    idLookupBusyRef.current = true;
    try {
      const scannedName = `${fields.first_name || ''} ${fields.last_name || ''}`.trim();
      const openAddMember = () => {
        setIdMatchChoice(null);
        setSelectedMember(null);
        setShowScanModal(false);
        setOpenAddWithScanner(false);
        setPendingScannedId({
          fields,
          meta,
          source: 'scanner',
          ...(idImages ? { idImages } : {}),
          ...(extra?.portraitPhotoUrl ? { portraitPhotoUrl: extra.portraitPhotoUrl } : {}),
          ...(extra?.portraitQuality ? { portraitQuality: extra.portraitQuality } : {}),
          ...(extra?.flatbedSide ? { flatbedSide: extra.flatbedSide } : {}),
        });
        setShowAddModal(true);
        setToast({
          type: 'success',
          text: scannedName ? `New ID Scanned: ${scannedName}` : 'New ID Scanned - Review Member Details',
        });
      };
      let match;
      try {
        match = await identifyScannedMember(venueId, fields);
      } catch (err) {
        if (err?.candidates?.length) {
          setShowScanModal(false);
          setIdMatchChoice({ candidates: err.candidates, scannedName, addNew: openAddMember });
          return true;
        }
        setToast({ type: 'error', text: err?.message || ID_LOOKUP_FAILED });
        return false;
      }
      if (match) {
        setShowScanModal(false);
        setToast({ type: 'success', text: `Found Member: ${match.first_name || ''} ${match.last_name || ''}`.trim() });
        openMemberDetail(match);
        return true;
      }

      openAddMember();
      return true;
    } finally {
      idLookupBusyRef.current = false;
    }
  }, [venueId, canCreateMember, openMemberDetail]);

  // Handle an AAMVA driver's license / state ID scan arriving on the Members page:
  // open an existing member's profile if matched, or launch Add Member pre-filled.
  const handleScannedIdRecord = useCallback(async (rawValue, diag, scannerType = 'hid_wedge') => {
    if (!looksLikeAamva(rawValue)) {
      recordScannerTelemetryEvent({ success: false, method: 'barcode', scanner_type: scannerType, error_code: 'not_an_id' });
      const info = diag || diagnoseRawScanPayload(rawValue);
      setToast({
        type: 'error',
        text: info.suggestion || 'Scanner Data Received But Not Recognized As An ID. Check Baud Rate Or Try Again.',
      });
      return false;
    }
    const record = parseAamva(rawValue);
    if (!record.ok || !record.fields || !Object.keys(record.fields).length) {
      recordScannerTelemetryEvent({ success: false, method: 'barcode', scanner_type: scannerType, error_code: 'id_parse_failed' });
      setToast({ type: 'error', text: 'That Scan Could Not Be Read As An ID.' });
      return false;
    }
    recordScannerTelemetryEvent({ success: true, method: 'barcode', scanner_type: scannerType });
    return handleScannedIdFields(record.fields, record.meta || {});
  }, [handleScannedIdFields]);

  const handleFlatbedScanOnPage = useCallback(async () => {
    const flatbed = flatbedScannerRef.current || getSharedFlatbedScanner();
    if (!flatbed || flatbedDecodingRef.current) return;
    flatbedDecodingRef.current = true;
    setFlatbedDecoding(true);
    const scanStartedAt = scanClockNow();
    const logFlatbed = (ev) => recordScannerTelemetryEvent({
      scanner_type: 'eseek_m280',
      capture_ms: scanClockNow() - scanStartedAt,
      ...ev,
    });
    try {
      try {
        await Promise.all([
          import('../../src/lib/idscan/registerPdf417Fallback'),
          import('../../src/lib/idscan/registerFaceReader'),
        ]);
      } catch { /* native BarcodeDetector may still succeed */ }
      const scan = await readFlatbedId(flatbed);
      if (scan.reason === 'busy') return;
      if (scan.reason === 'hardware') {
        setToast({ type: 'error', text: scan.error });
        logFlatbed({ hardware_error: true, error_code: scan.error });
        return;
      }
      if (!scan.ok) {
        logFlatbed({ success: false, method: 'barcode', error_code: 'no_id_detected' });
        setToast({
          type: 'error',
          text: 'No ID Detected On Flatbed Glass - Place Front Or Back Of ID Face-Down And Try Again.',
        });
        return;
      }
      logFlatbed({ success: true, method: scan.method });
      await handleScannedIdFields(scan.fields, scan.meta, scan.images, {
        portraitPhotoUrl: scan.portraitPhotoUrl,
        portraitQuality: scan.portraitQuality,
        flatbedSide: scan.sideKey,
      });
    } finally {
      flatbedDecodingRef.current = false;
      setFlatbedDecoding(false);
    }
  }, [handleScannedIdFields]);

  const handleFlatbedScanOnPageRef = useRef(handleFlatbedScanOnPage);
  handleFlatbedScanOnPageRef.current = handleFlatbedScanOnPage;
  const handleScannedIdRecordRef = useRef(handleScannedIdRecord);
  handleScannedIdRecordRef.current = handleScannedIdRecord;

  // Shared tab-wide WebUSB M280 flatbed session (priority 1; AddMemberModal takes priority 10).
  useEffect(() => {
    if (!staff || !isWebUsbSupported()) return undefined;
    const flatbed = getSharedFlatbedScanner();
    flatbedScannerRef.current = flatbed;
    const unsubscribe = flatbed.subscribe({
      priority: 1,
      onStatusChange: (next) => {
        setFlatbedState(next);
      },
      onError: (msg) => {
        if (msg && !showAddModalRef.current) {
          setToast({ type: 'error', text: msg });
          recordScannerTelemetryEvent({ hardware_error: true, method: 'barcode', scanner_type: 'eseek_m280', error_code: msg });
        }
      },
      onCaptureButton: () => {
        handleFlatbedScanOnPageRef.current?.();
      },
      // Hands-free member lookup: placing an ID on the glass scans it when no modal owns the scanner.
      onCardDetected: () => {
        handleFlatbedScanOnPageRef.current?.();
      },
    });
    applyFlatbedAutoTrigger(flatbed);
    flatbed.reconnectAuthorized().catch(() => {});

    return () => {
      unsubscribe();
      flatbedScannerRef.current = null;
    };
  }, [staff]);

  // Shared tab-wide Web Serial scanner session (priority 1; AddMemberModal takes priority 10).
  useEffect(() => {
    const supported = isWebSerialSupported();
    setSerialSupported(supported);
    if (!staff || !supported) return undefined;

    const scanner = getSharedSerialScanner();
    serialScannerRef.current = scanner;
    const unsubscribe = scanner.subscribe({
      priority: 1,
      onPayload: (payload, diag) => {
        handleScannedIdRecordRef.current?.(payload, diag, 'usb_serial');
      },
      onStatusChange: (next) => {
        setSerialState(next);
      },
      onError: (msg) => {
        if (msg && !showAddModalRef.current) {
          setToast({ type: 'error', text: msg });
          recordScannerTelemetryEvent({ hardware_error: true, method: 'barcode', scanner_type: 'usb_serial', error_code: msg });
        }
      },
    });
    scanner.reconnectAuthorized({ baudRate: readSavedBaudRate() }).catch(() => {});

    return () => {
      unsubscribe();
      serialScannerRef.current = null;
    };
  }, [staff]);

  const anyScannerConnected = serialState.status === 'connected'
    || flatbedState.status === 'connected'
    || flatbedState.status === 'scanning';

  const handleToolbarScannerClick = useCallback(async () => {
    if (!canCreateMember) return;
    if (!serialSupported || anyScannerConnected) {
      setPendingScannedId(null);
      setOpenAddWithScanner(true);
      setShowAddModal(true);
      return;
    }
    const scanner = serialScannerRef.current || getSharedSerialScanner();
    serialScannerRef.current = scanner;
    const result = await scanner.connect({ baudRate: readSavedBaudRate() });
    if (result?.ok) {
      const label = result.state?.deviceLabel || 'USB ID Scanner';
      setToast({ type: 'success', text: `Connected: ${label} - Ready To Scan IDs` });
    }
  }, [serialSupported, anyScannerConnected, canCreateMember]);

  const [batchPrinting, setBatchPrinting] = useState(false);

  // Keep a fresh 15-minute brief-outage offline QR verification snapshot synced
  const syncOfflineQrSnapshot = useCallback(() => {
    if (!venueId) return;
    import(/* webpackChunkName: "qr" */ '../../src/lib/commander/offlineQrCache')
      .then((mod) => mod.syncOfflineQrCache(venueId, commanderFetch))
      .catch(() => {});
  }, [venueId]);

  useEffect(() => {
    if (!venueId) return;
    syncOfflineQrSnapshot();
  }, [venueId, syncOfflineQrSnapshot]);

  useVisibilityPolling(syncOfflineQrSnapshot, 10 * 60 * 1000, { enabled: Boolean(venueId) });

  const handleBatchPrintCards = useCallback(async () => {
    const memberList = Array.isArray(members) ? members : [];
    if (batchPrinting || memberList.length === 0) return;
    const list = quickFilter === 'needs_card'
      ? memberList
      : memberList.filter((m) => !m.card_printed_at);
    if (list.length === 0) {
      setToast({ type: 'success', text: 'All Visible Members Already Have Printed Cards' });
      return;
    }
    setBatchPrinting(true);
    try {
      const { autoPrintBatchMemberCards } = await import('../../src/lib/commander/memberCardPrint');
      const res = await autoPrintBatchMemberCards(list, { venueName: venueName || 'Club Commander' });
      if (!res?.printed) {
        setToast({ type: 'error', text: res?.error || 'Could Not Print Card Batch' });
        return;
      }
      setToast({ type: 'success', text: `Sent ${res.count} Member Card Sticker${res.count === 1 ? '' : 's'} To Printer` });
      if (Array.isArray(res.memberIds) && res.memberIds.length > 0) {
        Promise.all(
          res.memberIds.map((mid) =>
            commanderFetch(`/api/commander/members/${encodeURIComponent(mid)}/card-actions`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ action: 'record_print', copies: 1, method: res.method || 'batch' }),
            }).catch(() => {})
          )
        ).then(() => fetchMembers()).catch(() => {});
      }
    } catch {
      setToast({ type: 'error', text: 'Could Not Print Card Batch' });
    } finally {
      setBatchPrinting(false);
    }
  }, [batchPrinting, members, quickFilter, venueName, fetchMembers]);

  const pendingCardScan = useRef(false);
  const lastAutoScannedRef = useRef('');
  const scanMemberByCode = useCallback(async (rawCode) => {
    const raw = String(rawCode || '').trim();
    if (!raw || !venueId || pendingCardScan.current) return;
    pendingCardScan.current = true;
    setWedgeScanning(true);
    try {
      const res = await commanderFetch('/api/commander/members/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ qr_code: raw, venue_id: venueId, accept_ticket: true }),
      });
      const json = await readJson(res).catch(() => null);
      // Only fall back to the local offline cache when the backend is genuinely unreachable
      // (network error or non-JSON proxy/gateway 502/503/504). A structured JSON error from
      // /api/commander/members/scan (e.g. 503 "Visit Unconfirmed" or fail-closed RG outage)
      // is authoritative and must never be masked or bypassed by the client cache.
      if (res.status >= 502 && !json) {
        throw new Error(`HTTP ${res.status}`);
      }
      if (!res.ok || !json?.success) {
        setToast({ type: 'error', text: extractErrText(json, 'Scan Failed') });
        return;
      }
      const payload = apiData(json);
      if (payload.ticket && !payload.member) {
        setToast({ type: 'success', text: ticketSummary(payload.ticket) });
        return;
      }
      const scanned = payload.member;
      const milestonesAwarded = asArray(payload.milestones_awarded);
      // Mirror check-in welcome & digital pass QR to any paired counter Desk Display (best-effort, zero first-load impact)
      if (scanned?.id && typeof window !== 'undefined') {
        commanderFetch(`/api/commander/desk-display/pair?venue_id=${encodeURIComponent(venueId)}`)
          .then((pr) => (pr.ok ? readJson(pr) : null))
          .then(async (pJson) => {
            const pair = apiData(pJson)?.device || apiData(pJson);
            if (!pair?.channel_key) return;
            const [{ createDeskDisplayChannel, makeDeskSessionNonce }, supaMod] = await Promise.all([
              import('../../src/lib/commander/deskDisplayMirror'),
              import('../../src/lib/supabase').catch(() => ({})),
            ]);
            const ch = createDeskDisplayChannel({
              venueId,
              channelKey: pair.channel_key,
              supabase: supaMod?.supabase || null,
            });
            ch.sendSnapshot({
              mode: 'checkin',
              session_nonce: makeDeskSessionNonce(),
              venue_name: venueName || staff?.venue_name || '',
              first_name: scanned.first_name || '',
              last_name: scanned.last_name || '',
              member_number: scanned.member_number || '',
              membership_tier: scanned.membership_tier || '',
              membership_status: scanned.membership_status || 'active',
              digital_pass_url: payload.digital_pass_url || scanned.digital_pass_url || '',
            });
            setTimeout(() => { try { ch.close(); } catch { /* ignore */ } }, 1500);
          })
          .catch(() => {});
      }
      const winbackRedeemed = payload.winback_redeemed || null;
      if (scanned) {
        const scannedName = `${scanned.first_name || ''} ${scanned.last_name || ''}`.trim() || 'Member';
        setShowScanModal(false);
        setSearchInput('');
        setSearch('');
        fetchMembers();
        broadcastChange('members');
        if (milestonesAwarded.length > 0 || winbackRedeemed?.banner) {
          setCheckinRewardBanner({
            memberId: scanned.id,
            memberName: scannedName,
            milestonesAwarded,
            winbackRedeemed,
          });
          setToast({
            type: 'success',
            text: winbackRedeemed?.banner
              ? `${scannedName}: ${winbackRedeemed.banner}`
              : `${scannedName}: ${milestonesAwarded[0]?.reason || 'Milestone Bonus Awarded'}`,
          });
        } else {
          setToast({ type: 'success', text: `Opening ${scannedName}` });
          router.push(`/commander/members/${encodeURIComponent(scanned.id)}`);
        }
      }
    } catch {
      // Brief-outage fail-closed offline verification fallback (15-min TTL, bans/exclusions enforced)
      try {
        const { lookupOfflineQr } = await import(/* webpackChunkName: "qr" */ '../../src/lib/commander/offlineQrCache');
        const offlineRes = lookupOfflineQr(venueId, raw);
        if (offlineRes?.ok && offlineRes?.member) {
          const m = offlineRes.member;
          setShowScanModal(false);
          setToast({
            type: 'success',
            text: `Verified Offline (Cached): ${`${m.first_name || ''} ${m.last_name || ''}`.trim() || m.member_number}`,
          });
          setSelectedMember(m);
        } else {
          setToast({ type: 'error', text: offlineRes?.error || 'Scan Failed. Please Try Again.' });
        }
      } catch {
        setToast({ type: 'error', text: 'Scan Failed. Please Try Again.' });
      }
    } finally {
      pendingCardScan.current = false;
      setWedgeScanning(false);
    }
  }, [venueId, fetchMembers, router]);

  // Consume ephemeral AAMVA walk-in handoff when navigated via ?add_from_id=1 from another page
  const addFromIdHandledRef = useRef(false);
  useEffect(() => {
    if (!staff || !router.isReady) return;
    if (String(router.query?.add_from_id || '') !== '1') { addFromIdHandledRef.current = false; return; }
    if (addFromIdHandledRef.current) return; // the scan is handed over once; a re-run is not a timeout
    addFromIdHandledRef.current = true;
    const waitingScan = consumePendingIdScan(staff);
    if (!waitingScan || !canCreateMember) {
      setToast({ type: 'error', text: waitingScan ? 'Member Enrollment Is Not Available For Your Role' : 'That Scan Timed Out. Scan The ID Again.' });
    } else {
      setSelectedMember(null);
      setShowScanModal(false);
      setOpenAddWithScanner(false);
      setPendingScannedId(waitingScan);
      setShowAddModal(true);
    }
    router.replace('/commander/members', undefined, { shallow: true }).catch(() => {});
  }, [router.isReady, router.query?.add_from_id, router, staff, canCreateMember]);

  const [pendingWorldHubProfile, setPendingWorldHubProfile] = useState(null);

  // Consume ephemeral World Hub profile QR handoff when navigated via ?link_hub_profile=1
  useEffect(() => {
    if (!staff || !router.isReady || String(router.query?.link_hub_profile || '') !== '1') return;
    const profile = consumePendingWorldHubProfile(staff);
    if (profile && canCreateMember) {
      setSelectedMember(null);
      setShowScanModal(false);
      setOpenAddWithScanner(false);
      setPendingWorldHubProfile(profile);
      setShowAddModal(true);
    }
    router.replace('/commander/members', undefined, { shallow: true }).catch(() => {});
  }, [router.isReady, router.query?.link_hub_profile, router, staff, canCreateMember]);

  const [batchPrintingCards, setBatchPrintingCards] = useState(false);
  const [pickupVerifyMode, setPickupVerifyMode] = useState(false);
  const [verifiedPickups, setVerifiedPickups] = useState([]);
  const pickupVerifyModeRef = useRef(false);
  pickupVerifyModeRef.current = pickupVerifyMode;

  const handleQueueBatchCardPrintJob = async () => {
    if (!venueId || batchPrintingCards) return;
    const targets = (members || []).filter((m) => m?.id && Boolean(getMemberCardQrPayload(m))).slice(0, 50);
    if (targets.length === 0) {
      setToast({ type: 'error', text: 'No Members With Scannable QR Codes Visible To Batch Print' });
      return;
    }
    setBatchPrintingCards(true);
    try {
      const {
        getMemberCardPrintPrefs,
        getCardCr80PhotoPref,
        resolvePrintableCardPhotoUrl,
      } = await import('../../src/lib/commander/memberCardPrint');
      const prefs = getMemberCardPrintPrefs();
      const includePhoto = getCardCr80PhotoPref();
      const resolvedVenue = venueName || staff?.venue_name || 'Club Commander';
      const nowIso = new Date().toISOString();
      const receipts = targets.map((m) => {
        const qrPayload = getMemberCardQrPayload(m);
        return {
          receipt_kind: 'member_card',
          venue_name: resolvedVenue,
          member_id: m.id,
          member_name: m.member_name || `${m.first_name || ''} ${m.last_name || ''}`.trim() || 'Member',
          first_name: m.first_name || '',
          last_name: m.last_name || '',
          member_number: m.member_number || '',
          membership_tier: m.membership_tier || 'standard',
          qr_code: m.qr_code || qrPayload,
          card_format: prefs.format || '80mm',
          card_theme: cardPrintPrefs.theme || prefs.theme || 'light',
          card_density: prefs.density || 'crisp',
          copies: 1,
          include_photo: includePhoto,
          photo_url: prefs.format === 'cr80' && includePhoto ? resolvePrintableCardPhotoUrl(m) : null,
          created_at: m.created_at || null,
          timestamp: nowIso,
        };
      });
      const res = await commanderFetch('/api/commander/print-jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          job_type: 'custom',
          title: `Batch Member Cards (${receipts.length})`,
          source: 'members_batch_print',
          receipts,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        setToast({ type: 'error', text: apiError(json, 'Could Not Queue Batch Card Print Job') });
        return;
      }
      Promise.all(
        targets.map((m) =>
          commanderFetch(`/api/commander/members/${encodeURIComponent(m.id)}/card-actions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'record_print', copies: 1, format: prefs.format || '80mm', method: 'print_station_batch' }),
          }).catch(() => {})
        )
      ).then(() => fetchMembers()).catch(() => {});
      setToast({ type: 'success', text: `Queued ${receipts.length} Member Cards To Print Station - Ready For Pickup Verification` });
      setPickupVerifyMode(true);
    } catch {
      setToast({ type: 'error', text: 'Could Not Queue Batch Card Print Job' });
    } finally {
      setBatchPrintingCards(false);
    }
  };

  // Scan-anywhere hardware wedge listener on Members Desk (pulls up account info directly, verifies batch pickup, or parses AAMVA ID)
  useEffect(() => {
    if (!venueId) return undefined;
    const onHardwareScan = async (event) => {
      if (event?.defaultPrevented) return;
      if (showAddModalRef.current || showScanModalRef.current || idWindowOpenRef.current) return;
      const parsed = event?.detail;
      if (!parsed) return;
      if (isDriverLicenseScan(parsed) && parsed.raw) {
        event.preventDefault();
        playScanTone('success');
        handleScannedIdRecordRef.current?.(parsed.raw);
        return;
      }
      if (isWorldHubProfileScan(parsed)) {
        const ref = String(parsed.profileRef || parsed.code || '').trim();
        if (!ref) return;
        event.preventDefault();
        try {
          const res = await commanderFetch(
            `/api/commander/members/profiles-search?q=${encodeURIComponent(ref)}&venue_id=${encodeURIComponent(venueId)}&limit=5`
          );
          const json = await readJson(res);
          const profiles = asArray(apiData(json).profiles);
          const lower = ref.toLowerCase();
          const match = profiles.find((p) => (
            String(p.id || '').toLowerCase() === lower || String(p.username || '').toLowerCase() === lower
          )) || profiles[0];
          if (!res.ok || !json?.success || !match) {
            playScanTone('error');
            setToast({ type: 'error', text: 'Smarter.Poker Profile Not Found' });
            return;
          }
          if (match.linked_member?.id) {
            playScanTone('success');
            router.push(`/commander/members/${encodeURIComponent(match.linked_member.id)}`);
            return;
          }
          if (canCreateMember) {
            playScanTone('success');
            setPendingWorldHubProfile(match);
            setShowAddModal(true);
            setToast({ type: 'success', text: `Linked Smarter.Poker Profile: ${match.display_full_name || match.full_name || match.display_name || match.username}` });
          } else {
            playScanTone('error');
            setToast({ type: 'error', text: 'Member Enrollment Is Not Available For Your Role' });
          }
        } catch {
          playScanTone('error');
          setToast({ type: 'error', text: 'Could Not Look Up Smarter.Poker Profile' });
        }
        return;
      }
      if (parsed.kind !== 'member_card' && parsed.kind !== 'barcode_id' && parsed.kind !== 'staff_badge') return;
      const code = parsed.code || parsed.raw;
      if (!code) return;
      event.preventDefault();
      if (pickupVerifyModeRef.current) {
        try {
          const res = await commanderFetch('/api/commander/members/scan', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ qr_code: code, venue_id: venueId, record_visit: false }),
          });
          const json = await readJson(res);
          const m = apiData(json).member;
          if (!res.ok || !json?.success || !m?.id) {
            playScanTone('error');
            setToast({ type: 'error', text: apiError(json, 'Card Code Not Recognized For Pickup') });
            return;
          }
          const fullName = `${m.first_name || ''} ${m.last_name || ''}`.trim() || 'Member';
          playScanTone('success');
          setVerifiedPickups((prev) => {
            if (prev.some((x) => x.id === m.id)) return prev;
            return [{ id: m.id, name: fullName, member_number: m.member_number || '', at: new Date().toISOString() }, ...prev].slice(0, 50);
          });
          setToast({ type: 'success', text: `Verified Physical Card Pickup: ${fullName}` });
          import('../../src/lib/commander/scanFeedback').then(({ recordScanTelemetry }) => {
            recordScanTelemetry({
              venueId,
              eventType: 'card_pickup_verify',
              message: `Verified Member Card Pickup: ${fullName}`,
              memberId: m.id,
            });
          }).catch(() => {});
        } catch {
          playScanTone('error');
          setToast({ type: 'error', text: 'Could Not Verify Card Pickup' });
        }
        return;
      }
      scanMemberByCode(code);
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
  }, [venueId, scanMemberByCode]);

  // Auto-snap when a Bluetooth/USB QR scanner types a structured member QR code into the search bar without Enter
  useEffect(() => {
    const trimmed = searchInput.trim();
    if (!trimmed) {
      lastAutoScannedRef.current = '';
      return undefined;
    }
    if (!venueId || wedgeScanning || trimmed === lastAutoScannedRef.current) return undefined;
    const parsed = classifyHardwareScan(trimmed);
    if ((parsed.kind !== 'member_card' && parsed.kind !== 'staff_badge') || !parsed.code) return undefined;
    const t = setTimeout(() => {
      if (lastAutoScannedRef.current === trimmed) return;
      lastAutoScannedRef.current = trimmed;
      scanMemberByCode(parsed.code);
    }, 260);
    return () => clearTimeout(t);
  }, [searchInput, venueId, wedgeScanning, scanMemberByCode]);

  // USB Barcode / QR Wedge auto-scan directly in the search input
  const handleSearchKeyDown = async (e) => {
    if (e.key !== 'Enter') return;
    const raw = (e.currentTarget?.value ?? searchInput).trim();
    if (!raw) return;
    if (looksLikeAamva(raw)) {
      e.preventDefault();
      setSearchInput('');
      setSearch('');
      await handleScannedIdRecord(raw);
      return;
    }
    const upper = raw.toUpperCase();
    const looksLikeScan =
      upper.startsWith('CMDV2.') ||
      upper.startsWith('CMD-') ||
      upper.startsWith('STAFF-') ||
      upper.startsWith('MBR-') ||
      upper.startsWith('SP-') ||
      /\/check-in\//i.test(raw) ||
      /[?&](?:code|qr_code|member_number)=/i.test(raw) ||
      (/^[A-Za-z0-9_-]{4,48}$/.test(raw) && /\d/.test(raw) && raw.includes('-'));
    if (!looksLikeScan || !venueId) return;

    e.preventDefault();
    if (lastAutoScannedRef.current === raw) return;
    lastAutoScannedRef.current = raw;
    await scanMemberByCode(raw);
  };

  const handleScanMemberFound = useCallback((m) => {
    if (!m?.id) return;
    setShowScanModal(false);
    setSearchInput('');
    setSearch('');
    router.push(`/commander/members/${encodeURIComponent(m.id)}`);
  }, [router]);

  // ScanMemberModal real action callbacks
  const handleScanCheckIn = useCallback(async (m) => {
    if (!m?.id) return;
    // A new check-in starts clean: the previous member's league strip must
    // never sit under someone else's check-in (or a failed one).
    setCheckinLeague(null);
    // The server counts this ID once, so a check-in saved offline after a lost
    // answer is still one visit.
    const operationId = globalThis.crypto?.randomUUID?.();
    const saveOffline = async () => {
      const { queueOfflineCheckin } = await import(/* webpackChunkName: "queue" */ '../../src/lib/commander/offlineEnqueue');
      const saved = await queueOfflineCheckin(m, operationId);
      setToast(saved.ok
        ? { type: 'success', text: 'Offline: Check-In Saved, Will Sync When Reconnected' }
        : { type: 'error', text: saved.error });
      if (saved.ok) setShowScanModal(false);
    };
    try {
      if (navigator.onLine === false) return await saveOffline();
      let res;
      try {
        res = await commanderFetch('/api/commander/members/checkin', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ member_id: m.id, operation_id: operationId }),
        });
      } catch (err) {
        if (err?.name === 'TypeError') return await saveOffline();
        throw err;
      }
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        setToast({ type: 'error', text: extractErrText(json, 'Check-In Failed') });
        return;
      }
      const payload = apiData(json);
      const milestonesAwarded = asArray(payload.milestones_awarded);
      const winbackRedeemed = payload.winback_redeemed || null;
      const name = `${m.first_name || ''} ${m.last_name || ''}`.trim() || 'Member';
      setCheckinLeague({ memberId: m.id, userId: m.user_id || null, name });
      if (milestonesAwarded.length > 0 || winbackRedeemed?.banner) {
        setCheckinRewardBanner({
          memberId: m.id,
          memberName: name,
          milestonesAwarded,
          winbackRedeemed,
        });
        setToast({
          type: 'success',
          text: winbackRedeemed?.banner
            ? `Checked In ${name}: ${winbackRedeemed.banner}`
            : `Checked In ${name}: ${milestonesAwarded[0]?.reason || 'Milestone Bonus Awarded'}`,
        });
      } else {
        setToast({ type: 'success', text: `Checked In ${name}` });
      }
      setShowScanModal(false);
      fetchMembers();
      broadcastChange('members');
    } catch {
      setToast({ type: 'error', text: 'Check-In Failed. Please Try Again.' });
    }
  }, [fetchMembers]);

  const handleScanWaitlist = useCallback((m) => {
    if (!m) return;
    setShowScanModal(false);
    // The desk loads the member (name and phone) by id; no name in the address.
    router.push(`/commander/waitlist/desk?member_id=${encodeURIComponent(m.id)}`);
  }, [router]);

  const handleScanViewProfile = useCallback((m) => {
    if (!m?.id) return;
    setShowScanModal(false);
    router.push(`/commander/members/${m.id}`);
  }, [router]);

  const handleScanCashier = useCallback((m) => {
    if (!m) return;
    setShowScanModal(false);
    router.push(`/commander/cashier?action=addtime&member_id=${encodeURIComponent(m.id)}`);
  }, [router]);

  const handleMemberSynced = useCallback((member) => {
    if (!member?.id) return;
    // The server owns membership of each filtered, sorted and paginated view.
    void fetchMembers();
    broadcastChange('members');
  }, [fetchMembers]);

  // Lost / Stolen Card from the Member Detail panel (vendor MemberDetailPanel
  // shows the key only when this handler is passed). Reissuing revokes the
  // old QR at once, so it is confirmed first and never retried on its own.
  const handleReplaceLostCard = useCallback(async (m) => {
    if (!m?.id || replacingCardRef.current) return;
    const name = `${m.first_name || ''} ${m.last_name || ''}`.trim() || 'This Member';
    const confirmed = await requestConfirm({
      title: 'Replace Lost Or Stolen Card?',
      message: `Issue A New Card For ${name}? The Old Card Stops Working Immediately And Any Scan Of It Shows A Revoked Alert.`,
      confirmLabel: 'Revoke And Issue New Card',
      variant: 'danger',
    });
    if (!confirmed) return;
    replacingCardRef.current = true;
    try {
      const result = await replaceLostMemberCard(commanderFetch, m.id);
      if (!result.ok) {
        setToast({ type: 'error', text: result.error });
        return;
      }
      const updated = { ...m, ...(result.member || {}), qr_code: result.member?.qr_code || result.newQr || m.qr_code };
      setSelectedMember((prev) => (prev && prev.id === updated.id ? { ...prev, ...updated } : prev));
      handleMemberSynced(updated);
      setToast({ type: 'success', text: `Old Card Revoked. New Card Issued (${result.newQr}). Print The New Card.` });
    } finally {
      replacingCardRef.current = false;
    }
  }, [requestConfirm, handleMemberSynced]);

  const handleMemberCreated = (newMember) => {
    if (!newMember?.id) return;
    handleMemberSynced(newMember);
    setSelectedMember(newMember);
    busEmit.celebration('confetti');
  };

  const handlePrepareIdCapture = useCallback(async () => {
    try {
      await Promise.all([
        import('../../src/lib/idscan/registerPdf417Fallback'),
        import('../../src/lib/idscan/registerFaceReader'),
      ]);
    } catch { /* native BarcodeDetector may still succeed */ }
  }, []);

  const handleReleaseFaceReader = useCallback(async () => {
    try {
      const mod = await import('../../src/lib/idscan/registerFaceReader');
      if (typeof mod.releaseFaceReader === 'function') {
        await mod.releaseFaceReader();
      }
    } catch { /* ignore cleanup errors */ }
  }, []);

  useEffect(() => {
    const readLocalCardPrefs = () => {
      const base = { format: '80mm', mode: 'auto', theme: 'light', density: 'crisp', copies: 1, autoPrintOnEnroll: true };
      try {
        if (typeof window === 'undefined' || !window.localStorage) return base;
        const raw = window.localStorage.getItem('commander_card_print_prefs');
        if (!raw) return base;
        const parsed = JSON.parse(raw);
        const rawTheme = String(parsed?.theme || '').trim().toLowerCase();
        const rawDensity = String(parsed?.density || '').trim().toLowerCase();
        const copiesNum = Number(parsed?.copies);
        return {
          format: String(parsed?.format || '').trim().toLowerCase() === 'cr80' ? 'cr80' : '80mm',
          mode: parsed?.mode === 'print_station' || parsed?.mode === 'browser' ? parsed.mode : 'auto',
          theme: rawTheme === 'dark' || rawTheme === 'by_tier' ? rawTheme : 'light',
          density: rawDensity === 'normal' || rawDensity === 'bold' ? rawDensity : 'crisp',
          copies: Number.isFinite(copiesNum) ? Math.max(1, Math.min(5, Math.round(copiesNum))) : 1,
          autoPrintOnEnroll: parsed?.autoPrintOnEnroll !== false,
        };
      } catch { /* ignore storage parse errors */
        return base;
      }
    };

    const hydrateLocalCardPrefs = (settingsData) => {
      const current = readLocalCardPrefs();
      if (!settingsData || typeof settingsData !== 'object') return current;
      const next = { ...current };
      let changed = false;
      if (settingsData.member_card_theme !== undefined && settingsData.member_card_theme !== null) {
        const t = String(settingsData.member_card_theme).trim().toLowerCase();
        next.theme = t === 'dark' || t === 'by_tier' ? t : 'light';
        changed = true;
      }
      if (settingsData.member_card_density !== undefined && settingsData.member_card_density !== null) {
        const d = String(settingsData.member_card_density).trim().toLowerCase();
        next.density = d === 'normal' || d === 'bold' ? d : 'crisp';
        changed = true;
      }
      if (settingsData.member_card_default_copies !== undefined && settingsData.member_card_default_copies !== null) {
        const n = Number(settingsData.member_card_default_copies);
        next.copies = Number.isFinite(n) ? Math.max(1, Math.min(5, Math.round(n))) : 1;
        changed = true;
      }
      if (typeof settingsData.member_card_auto_print_on_enroll === 'boolean') {
        next.autoPrintOnEnroll = settingsData.member_card_auto_print_on_enroll;
        changed = true;
      }
      if (changed) {
        try {
          if (typeof window !== 'undefined' && window.localStorage) {
            window.localStorage.setItem('commander_card_print_prefs', JSON.stringify(next));
          }
        } catch { /* ignore storage quota/privacy errors */ }
      }
      return next;
    };

    setCardPrintPrefs(readLocalCardPrefs());
    if (!venueId) return undefined;
    let active = true;
    commanderFetch('/api/commander/settings')
      .then((r) => (r.ok ? r.json().catch(() => null) : null))
      .then((json) => {
        const settingsData = apiData(json);
        if (active && settingsData && Object.keys(settingsData).length > 0) {
          setCardPrintPrefs(hydrateLocalCardPrefs(settingsData));
          setMinimumAge(readIdSecurityFromSettings(settingsData).minimum_age);
        }
      })
      .catch(() => {});
    return () => { active = false; };
  }, [venueId]);

  // Passive read of desk hardware readiness on mount (receipt printer, sticker printer, desktop bridge)
  useEffect(() => {
    if (!staff) return undefined;
    let active = true;
    import('../../src/lib/commander/escposPrinter')
      .then(async (mod) => {
        const directInfo = mod.getConnectedPrinterInfo?.();
        const bridgeInfo = await mod.probeLocalPrintBridge?.().catch(() => ({ available: false }));
        const savedSys = mod.getSavedSystemPrinter?.() || '';
        const savedLabel = mod.getSavedLabelPrinter?.() || '';
        const brotherHost = mod.getSavedBrotherQlHost?.() || '';
        if (!active) return;
        const bridgeAvailable = Boolean(bridgeInfo?.available);
        const receiptReady = Boolean(directInfo?.connected || bridgeAvailable);
        const receiptLabel = directInfo?.connected
          ? (directInfo.name || 'Star TSP100III Direct')
          : bridgeAvailable
            ? (savedSys ? `Desktop Bridge (${savedSys})` : 'Desktop Bridge Ready')
            : (savedSys ? `Bridge Offline (${savedSys})` : 'Browser Print');
        const stickerReady = Boolean(bridgeAvailable);
        const stickerLabel = bridgeAvailable
          ? (brotherHost
            ? `Brother QL (${brotherHost})`
            : savedLabel
              ? `Label (${savedLabel})`
              : 'Desktop Bridge Ready')
          : (brotherHost
            ? `Bridge Offline (${brotherHost})`
            : savedLabel
              ? `Bridge Offline (${savedLabel})`
              : 'Standby');
        setHardwareStatus((prev) => {
          const next = {
            ...prev,
            receiptReady,
            receiptLabel,
            stickerReady,
            stickerLabel,
          };
          cachedHardwareStatus = { ...next, testing: false };
          return next;
        });
      })
      .catch(() => {
        if (active) {
          setHardwareStatus((prev) => ({ ...prev, receiptLabel: 'Browser Print' }));
        }
      });
    return () => { active = false; };
  }, [staff]);

  const handleTestAllDeskHardware = useCallback(async () => {
    if (hardwareStatus.testing) return;
    setHardwareStatus((prev) => ({ ...prev, testing: true, lastResult: '', stickerWarning: '' }));
    try {
      const mod = await import('../../src/lib/commander/escposPrinter');
      const brotherHost = mod.getSavedBrotherQlHost?.() || '';
      const savedSys = mod.getSavedSystemPrinter?.() || '';
      const savedLabel = mod.getSavedLabelPrinter?.() || '';
      const directInfo = mod.getConnectedPrinterInfo?.();

      // Probe the local Desktop Print Bridge FIRST before checking Brother QL roll status,
      // because checkBrotherQlRollStatus depends on the bridge connection discovered by probeLocalPrintBridge.
      const [slotRes, bridgeRes] = await Promise.all([
        serialState.status === 'connected' && serialScannerRef.current?.pingESeek
          ? serialScannerRef.current.pingESeek().catch(() => ({ ok: false }))
          : Promise.resolve(null),
        mod.probeLocalPrintBridge?.({ force: true }).catch(() => ({ available: false })),
      ]);
      const bridgeAvailable = Boolean(bridgeRes?.available);
      const brotherRes = bridgeAvailable && brotherHost && mod.checkBrotherQlRollStatus
        ? await mod.checkBrotherQlRollStatus({ host: brotherHost }).catch(() => ({ ok: false }))
        : null;

      let hardwareFailed = false;
      const parts = [];
      if (flatbedState.status === 'connected' || flatbedState.status === 'scanning') {
        parts.push('Scanner: M280v2 Ready');
      } else if (slotRes) {
        if (!slotRes.ok) hardwareFailed = true;
        parts.push(slotRes.ok ? 'Scanner: Slot OK' : 'Scanner: No Reply');
      } else {
        parts.push('Scanner: Not Paired');
      }

      const receiptReady = Boolean(directInfo?.connected || bridgeAvailable);
      const receiptLabel = directInfo?.connected
        ? (directInfo.name || 'Star TSP100III Direct')
        : bridgeAvailable
          ? (savedSys ? `Desktop Bridge (${savedSys})` : 'Desktop Bridge Ready')
          : (savedSys ? `Bridge Offline (${savedSys})` : 'Browser Print');
      if (!receiptReady && savedSys) hardwareFailed = true;
      parts.push(`Receipt: ${receiptReady ? 'Ready' : (savedSys ? 'Bridge Offline' : 'Browser Fallback')}`);

      let stickerReady = Boolean(bridgeAvailable);
      let stickerLabel = bridgeAvailable
        ? (brotherHost
          ? `Brother QL (${brotherHost})`
          : savedLabel
            ? `Label (${savedLabel})`
            : 'Desktop Bridge Ready')
        : (brotherHost
          ? `Bridge Offline (${brotherHost})`
          : savedLabel
            ? `Bridge Offline (${savedLabel})`
            : 'Standby');
      let stickerWarning = '';
      if (brotherRes) {
        if (brotherRes.ok && brotherRes.is62mm === false) {
          stickerWarning = String(brotherRes.warning || 'Non-62mm Tape Roll Loaded').replace(/[\u2013\u2014]/g, '-');
          hardwareFailed = true;
          parts.push(`Sticker: ${brotherRes.mediaWidthMm || '?'}mm Roll Warning`);
        } else if (brotherRes.ok) {
          stickerReady = true;
          stickerLabel = `Brother QL 62mm OK (${brotherHost})`;
          parts.push('Sticker: 62mm Roll OK');
        } else {
          stickerReady = false;
          stickerWarning = String(brotherRes.error || 'Brother QL Unreachable').replace(/[\u2013\u2014]/g, '-');
          hardwareFailed = true;
          parts.push('Sticker: Check Brother QL');
        }
      } else if (!bridgeAvailable && (brotherHost || savedLabel)) {
        stickerReady = false;
        hardwareFailed = true;
        parts.push('Sticker: Bridge Offline');
      } else {
        parts.push(`Sticker: ${stickerReady ? 'Ready' : 'Standby'}`);
      }

      const summary = parts.join(' - ');
      const nextStatus = {
        receiptReady,
        receiptLabel,
        stickerReady,
        stickerLabel,
        stickerWarning,
        testing: false,
        lastResult: summary,
      };
      cachedHardwareStatus = nextStatus;
      setHardwareStatus(nextStatus);
      setToast({
        type: stickerWarning ? 'error' : (hardwareFailed ? 'warning' : 'success'),
        text: stickerWarning ? `${summary} (${stickerWarning})` : summary,
      });
    } catch {
      setHardwareStatus((prev) => ({ ...prev, testing: false }));
      setToast({ type: 'error', text: 'Desk Hardware Check Could Not Complete' });
    }
  }, [hardwareStatus.testing, serialState.status, flatbedState.status]);

  const prefillShareUrl = venueId
    ? `${typeof window !== 'undefined' ? window.location.origin : 'https://commander.smarter.poker'}/commander/prefill?venue=${encodeURIComponent(venueId)}`
    : '';

  const prefillQrDataUrl = showPrefillQrModal && prefillShareUrl
    ? (() => {
        try { return qrImageUrl(prefillShareUrl, { quietZone: 2 }); } catch { return ''; }
      })()
    : '';

  const handleCopyPrefillUrl = useCallback(async () => {
    if (!prefillShareUrl) return;
    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(prefillShareUrl);
        setCopiedPrefillUrl(true);
        setTimeout(() => setCopiedPrefillUrl(false), 2500);
      }
    } catch {
      setToast({ type: 'error', text: 'Could Not Copy Pre-Fill Link' });
    }
  }, [prefillShareUrl]);

  const handlePrintCounterPrefillSign = useCallback(() => {
    const validQrDataUrl = /^(?:data:image\/(?:png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/=]+|data:image\/svg\+xml;charset=utf-8,%3Csvg[\s\S]+%3C%2Fsvg%3E)$/i;
    if (
      !prefillShareUrl
      || !prefillQrDataUrl
      || !validQrDataUrl.test(prefillQrDataUrl)
      || typeof document === 'undefined'
    ) {
      setToast({ type: 'error', text: 'Could Not Prepare Counter Pre-Fill Sign For Printing' });
      return;
    }
    const esc = (s) => String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
    const html = `<!doctype html><html><head><title>New Member Fast Sign-Up</title><style>
      body{font-family:Arial,Helvetica,sans-serif;background:#fff;color:#040D18;text-align:center;padding:48px 28px;margin:0;}
      .card{max-width:520px;margin:0 auto;border:3px solid #040D18;border-radius:20px;padding:36px 28px;}
      h1{font-size:28px;margin:0 0 8px;text-transform:uppercase;letter-spacing:0.04em;}
      h2{font-size:18px;margin:0 0 22px;color:#1054AE;}
      img{width:280px;height:280px;image-rendering:pixelated;border:2px solid #040D18;border-radius:12px;padding:12px;background:#fff;}
      p{font-size:15px;line-height:1.45;margin:18px 0 6px;}
      .url{font-family:monospace;font-size:12px;color:#445E77;word-break:break-all;}
    </style></head><body><div class="card">
      <h1>${esc(venueName || 'Club Commander')}</h1>
      <h2>New Member Fast Sign-Up</h2>
      <img src="${esc(prefillQrDataUrl)}" alt="Lobby Pre-Fill QR" />
      <p><strong>Scan With Your Phone Camera</strong> To Enter Your Email &amp; Phone Before Reaching The Front Desk.</p>
      <p>Show Your 6-Character Code Or QR At The Desk.</p>
      <p class="url">${esc(prefillShareUrl)}</p>
    </div></body></html>`;
    const iframe = document.createElement('iframe');
    iframe.style.position = 'fixed';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    iframe.setAttribute('aria-hidden', 'true');
    document.body.appendChild(iframe);
    const cleanup = () => {
      try { if (iframe.parentNode) iframe.parentNode.removeChild(iframe); } catch { /* ignore */ }
    };
    try {
      const doc = iframe.contentDocument || iframe.contentWindow?.document;
      if (doc) {
        doc.open();
        doc.write(html);
        doc.close();
        setTimeout(() => {
          try { iframe.contentWindow?.focus(); iframe.contentWindow?.print(); } catch { /* ignore */ }
          setTimeout(cleanup, 1500);
        }, 250);
      } else {
        cleanup();
        setToast({ type: 'error', text: 'Could Not Prepare Counter Pre-Fill Sign For Printing' });
      }
    } catch {
      cleanup();
      setToast({ type: 'error', text: 'Could Not Prepare Counter Pre-Fill Sign For Printing' });
    }
  }, [prefillShareUrl, prefillQrDataUrl, venueName]);

  const handleMemberUpdated = (updatedMember) => {
    if (!updatedMember?.id) return;
    setSelectedMember((prev) => (prev && prev.id === updatedMember.id ? { ...prev, ...updatedMember } : updatedMember));
    handleMemberSynced(updatedMember);
  };

  const handleOpenIdScanner = async (m) => {
    if (!m?.id) return;
    const cameras = await countVideoInputs();
    setIdScannerNoCamera(cameras === 0);
    setIdScannerMember(m);
  };

  const handleSaveScannedId = async (patch, { idImages, portraitPhotoUrl } = {}) => {
    const target = idScannerMember;
    if (!target?.id) return { ok: false, error: 'This Member Is No Longer Open. Open The Member And Scan Again.' };
    const outcome = await saveMemberIdEntry(target.id, patch, {
      idImages,
      photoUrl: target.photo_url ? null : portraitPhotoUrl,
    });
    if (Object.keys(outcome.memberPatch).length > 0) {
      handleMemberUpdated({ ...target, ...outcome.memberPatch });
      broadcastChange('members');
    }
    if (outcome.ok) {
      setIdScannerMember(null);
      setToast({ type: 'success', text: outcome.imagesSaved ? 'ID And Pictures Saved To Club Database' : 'ID Details Saved To Club Database' });
    }
    return outcome;
  };

  const toggleSort = (col) => {
    setPage(1);
    if (sortBy === col) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(col);
      setSortDir(col === 'name' ? 'asc' : 'desc');
    }
  };

  // Export current filtered roster to CSV (Owners / Managers / Admins ONLY + Compliance Audit)
  const handleExportCSV = async () => {
    if (!venueId || exporting || !canManageMembers) return;
    setExporting(true);
    try {
      const list = await collectFilteredMembers();
      if (list.length === 0) {
        setToast({ type: 'error', text: 'No Members To Export' });
        return;
      }

      // M8: Await compliance audit log BEFORE downloading CSV; abort export if audit fails.
      const auditRes = await commanderFetch('/api/commander/members/export-audit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          row_count: list.length,
          format: 'csv',
          filters: directoryFilterSummary(),
        }),
      });
      const auditJson = await readJson(auditRes);
      if (!auditRes.ok || auditJson?.success === false) {
        setToast({
          type: 'error',
          text: extractErrText(auditJson, 'Could Not Record Compliance Export Audit. Export Cancelled.'),
        });
        return;
      }

      // Earned tier and points: one venue-wide read, never one request per member.
      let tierIndex = null;
      if (rewardsProgram) {
        const tiersRes = await commanderFetch(`/api/commander/memberships/member-tiers?venue_id=${encodeURIComponent(venueId)}`);
        const tiersJson = await readJson(tiersRes);
        if (!tiersRes.ok || tiersJson?.success === false) throw new Error(extractErrText(tiersJson, 'Could Not Load Earned Tiers For Export'));
        tierIndex = indexMemberTiers(apiData(tiersJson)?.members);
      }

      // One column list shared with Member Import, so this file re-imports into
      // this club or a sister club with every column mapped (memberImportClient.js).
      const exportRows = buildMemberExportRows(list, {
        rewardCells: rewardsProgram ? (m) => earnedTierCells(tierIndex, rewardsProgram, m.id) : null,
      });
      const csvText = encodeSafeCsvRows(exportRows, { includeBom: true });

      const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `members-export-${businessDateKey()}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setToast({ type: 'success', text: `Exported ${list.length} Members` });
    } catch (err) {
      setToast({ type: 'error', text: err?.message || 'Export Failed. Please Try Again.' });
    } finally {
      setExporting(false);
    }
  };

  return (
    <CommanderLayout title="Members" backHref="/commander/dashboard?card=waitlist">
      <>
        <SEOHead
          title="Commander - Member Management"
          description="Club Commander Poker Room Management Tool."
          noindex={true}
        />

        {!staff ? (
          <div style={{ minHeight: '80vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#040D18' }}>
            <Loader2 className="w-8 h-8 text-[#F2F7FF] animate-spin" />
          </div>
        ) : (
          <div className="cmd-members min-h-screen bg-[#040D18]">
            {/* Header */}
            <PageBar
              title="Members"
              summary="Your Club's Member Directory. Search By Name, Number, Phone Or Email, Filter By Status Or Tier, Import Or Export CSV Rosters, And Tap A Member For Their Full Profile, Balances, And History."
              status={total != null && !rosterError ? `${total} Total Members` : undefined}
              className="bg-[#0A1829] border-b border-[#445E77] sticky top-0 z-30 px-4 py-1.5"
              innerClassName="max-w-6xl mx-auto"
            >
              <div className="flex flex-wrap items-center gap-2">
                <SatinButton
                  variant="secondary"
                  onClick={() => setShowScanModal(true)}
                  className="gap-1.5 px-3 py-2 text-sm font-medium"
                >
                  <ScanLine className="w-4 h-4" /> Scan
                </SatinButton>
                {canCreateMember && (
                  <SatinButton
                    variant="primary"
                    onClick={() => {
                      setPendingScannedId(null);
                      setOpenAddWithScanner(false);
                      setShowAddModal(true);
                    }}
                    className="gap-1.5 px-4 py-2 text-sm font-medium"
                  >
                    <UserPlus className="w-4 h-4" /> Add Member
                  </SatinButton>
                )}
                <SatinButton variant="secondary" aria-expanded={showTools} aria-controls="member-tools" onClick={() => setShowTools(!showTools)} className="gap-1 px-2 py-2 text-sm font-medium">
                  More Tools <ChevronDown aria-hidden="true" size={16} />
                </SatinButton>
              </div>
              {showTools && (
                <div id="member-tools" role="group" aria-label="Member Tools" className="flex basis-full flex-wrap gap-2 py-2">
                  {canManageMembers && (
                    <SatinButton
                      variant="secondary"
                      onClick={() => router.push('/commander/member-import')}
                      className="gap-1.5 px-3 py-2 text-sm font-medium"
                    >
                      <Upload className="w-4 h-4" /> Import CSV
                    </SatinButton>
                  )}
                  {canManageMembers && (
                    <SatinButton
                      variant="secondary"
                      data-testid="members-export-csv-btn"
                      onClick={handleExportCSV}
                      disabled={exporting}
                      className="gap-1.5 px-3 py-2 text-sm font-medium"
                    >
                      {exporting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />} Export CSV
                    </SatinButton>
                  )}
                  {canManageMembers && (
                    <SatinButton
                      variant="secondary"
                      pressed={showDuplicates}
                      data-testid="members-duplicates-btn"
                      aria-controls="members-duplicates"
                      onClick={() => setShowDuplicates((v) => !v)}
                      className="gap-1.5 px-3 py-2 text-sm font-medium"
                    >
                      <Users className="w-4 h-4" /> Duplicate Members
                    </SatinButton>
                  )}
                  {canManageMembers && rewardsProgram && (
                    <SatinButton
                      variant="secondary"
                      data-testid="members-bulk-bonus-btn"
                      onClick={() => setShowBulkBonus(true)}
                      disabled={!total}
                      className="gap-1.5 px-3 py-2 text-sm font-medium"
                    >
                      <Award className="w-4 h-4" /> Grant Bonus Points
                    </SatinButton>
                  )}
                  <SatinButton
                    variant="secondary"
                    data-testid="counter-prefill-qr-button"
                    onClick={() => setShowPrefillQrModal(true)}
                    className="gap-1.5 px-3 py-2 text-sm font-medium"
                  >
                    <QrCode className="w-4 h-4" /> Counter Pre-Fill QR
                  </SatinButton>
                  <MembershipFormButton label="Print Blank Membership Form" />
                  <SatinButton
                    variant="secondary"
                    data-testid="members-batch-print-cards-btn"
                    onClick={handleQueueBatchCardPrintJob}
                    disabled={batchPrintingCards}
                    className="gap-1.5 px-3 py-2 text-sm font-medium"
                  >
                    {batchPrintingCards ? <Loader2 className="w-4 h-4 animate-spin" /> : <ScanLine className="w-4 h-4" />} Batch Print Cards
                  </SatinButton>
                  <SatinButton
                    variant={pickupVerifyMode ? 'primary' : 'secondary'}
                    data-testid="members-verify-pickup-toggle"
                    onClick={() => setPickupVerifyMode((v) => !v)}
                    className="gap-1.5 px-3 py-2 text-sm font-medium"
                  >
                    <ScanLine className="w-4 h-4" /> {pickupVerifyMode ? `Pickup Verify On (${verifiedPickups.length})` : 'Verify Card Pickup'}
                  </SatinButton>
                  {canCreateMember && (flatbedState.status === 'connected' || flatbedState.status === 'scanning') && (
                    <SatinButton
                      variant="primary"
                      disabled={flatbedState.status === 'scanning' || flatbedDecoding}
                      onClick={handleFlatbedScanOnPage}
                      className="gap-1.5 px-3 py-2 text-sm font-medium"
                    >
                      {(flatbedState.status === 'scanning' || flatbedDecoding)
                        ? <Loader2 className="w-4 h-4 animate-spin" />
                        : <ScanLine className="w-4 h-4" />}
                      {flatbedState.status === 'scanning'
                        ? 'Scanning Flatbed...'
                        : flatbedDecoding
                          ? 'Reading ID...'
                          : 'Scan Flatbed'}
                    </SatinButton>
                  )}
                  {canCreateMember && (
                    <SatinButton
                      variant="secondary"
                      pressed={anyScannerConnected}
                      disabled={serialState.status === 'connecting'}
                      onClick={handleToolbarScannerClick}
                      aria-label={anyScannerConnected ? 'ID Scanner Connected' : 'Connect USB ID Scanner'}
                      title={anyScannerConnected
                        ? `${flatbedState.deviceLabel || serialState.deviceLabel} Connected (${serialState.baudRate} Baud) - Click For Scanner Controls`
                        : 'Connect A USB ID Scanner (E-Seek / COM)'}
                      className="gap-1.5 px-3 py-2 text-sm font-medium"
                    >
                      {serialState.status === 'connecting'
                        ? <Loader2 className="w-4 h-4 animate-spin" />
                        : <Usb className="w-4 h-4" />}
                      {anyScannerConnected
                        ? 'Scanner Ready'
                        : serialState.status === 'connecting'
                          ? 'Connecting...'
                          : 'ID Scanner'}
                    </SatinButton>
                  )}
                </div>
              )}
            </PageBar>

            {/* Directory search and filters */}
            <div className="max-w-6xl mx-auto px-4 py-4 space-y-3">
              {canManageMembers && showDuplicates && venueId && (
                <div id="members-duplicates">
                  <DuplicateMembersPanel venueId={venueId} />
                </div>
              )}
              {/* Unified Desk Hardware Ready Status Bar */}
              <div
                data-testid="desk-hardware-ready-bar"
                className="p-2.5 rounded-xl bg-[#0A1829] border border-[#445E77] flex flex-wrap items-center justify-between gap-2"
              >
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-bold text-[#9FB3C8] uppercase tracking-wider px-1">Desk Hardware</span>
                  <span
                    data-testid="hw-pill-id-scanner"
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border font-medium ${
                      anyScannerConnected
                        ? 'bg-[#1054AE]/25 border-[#1054AE] text-[#F2F7FF]'
                        : 'bg-[#132A42] border-[#445E77] text-[#BDD0E2]'
                    }`}
                  >
                    <Usb className="w-3.5 h-3.5" aria-hidden="true" />
                    ID Scanner: {flatbedState.status === 'connected' || flatbedState.status === 'scanning'
                      ? 'M280v2 Flatbed'
                      : serialState.status === 'connected'
                        ? (serialState.deviceLabel || 'USB Serial')
                        : 'Ready To Pair'}
                  </span>
                  <span
                    data-testid="hw-pill-receipt-printer"
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border font-medium ${
                      hardwareStatus.receiptReady
                        ? 'bg-[#1054AE]/25 border-[#1054AE] text-[#F2F7FF]'
                        : 'bg-[#132A42] border-[#445E77] text-[#BDD0E2]'
                    }`}
                  >
                    <Printer className="w-3.5 h-3.5" aria-hidden="true" />
                    Receipt Printer: {hardwareStatus.receiptLabel}
                  </span>
                  <span
                    data-testid="hw-pill-sticker-printer"
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border font-medium ${
                      hardwareStatus.stickerWarning
                        ? 'bg-[#EF4444]/15 border-[#EF4444]/60 text-[#FCA5A5]'
                        : hardwareStatus.stickerReady
                          ? 'bg-[#1054AE]/25 border-[#1054AE] text-[#F2F7FF]'
                          : 'bg-[#132A42] border-[#445E77] text-[#BDD0E2]'
                    }`}
                  >
                    <QrCode className="w-3.5 h-3.5" aria-hidden="true" />
                    Sticker Printer: {hardwareStatus.stickerLabel}
                  </span>
                  <span
                    data-testid="hw-pill-cr80-printer"
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border font-medium ${
                      cardPrintPrefs.format === 'cr80'
                        ? 'bg-[#1054AE]/25 border-[#1054AE] text-[#F2F7FF]'
                        : 'bg-[#132A42] border-[#445E77] text-[#BDD0E2]'
                    }`}
                  >
                    <CreditCard className="w-3.5 h-3.5" aria-hidden="true" />
                    CR80 Printer: {cardPrintPrefs.format === 'cr80' ? 'Active Format' : 'Standby'}
                  </span>
                </div>
                <SatinButton
                  variant="secondary"
                  size="sm"
                  data-testid="test-all-desk-hardware-button"
                  disabled={hardwareStatus.testing}
                  onClick={handleTestAllDeskHardware}
                  className="min-h-[44px] sm:min-h-[38px] px-3 text-xs font-semibold shrink-0"
                >
                  {hardwareStatus.testing
                    ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                    : <Activity className="w-3.5 h-3.5" aria-hidden="true" />}
                  {hardwareStatus.testing ? 'Testing Hardware...' : 'Test All Desk Hardware'}
                </SatinButton>
              </div>

              {/* Quick Compliance & Account Filter Chips */}
              <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Quick Compliance Filters">
                {canViewIdDocuments && (
                  <SatinChip
                    selected={complianceFilter === 'missing_id'}
                    data-testid="filter-chip-missing-id"
                    onClick={() => {
                      setComplianceFilter((prev) => (prev === 'missing_id' ? '' : 'missing_id'));
                      setPage(1);
                    }}
                    className="min-h-[44px] sm:min-h-[38px] px-3 text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" /> Missing ID
                  </SatinChip>
                )}
                <SatinChip
                  selected={complianceFilter === 'unlinked'}
                  data-testid="filter-chip-pending-invite"
                  onClick={() => {
                    const next = complianceFilter === 'unlinked' ? '' : 'unlinked';
                    setComplianceFilter(next);
                    if (next === 'unlinked') setLinkedFilter('all');
                    setPage(1);
                  }}
                  className="min-h-[44px] sm:min-h-[38px] px-3 text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  <Users className="w-3.5 h-3.5" aria-hidden="true" /> Pending Invite
                </SatinChip>
              </div>

              {checkinLeague && (
                <div role="status" data-testid="checkin-league-badges" className="flex items-center gap-2 flex-wrap">
                  <span className="text-xs font-semibold text-[#F2F7FF]">Checked In: {checkinLeague.name}</span>
                  <MemberLeagueBadges key={checkinLeague.memberId} memberId={checkinLeague.memberId} userId={checkinLeague.userId} name={checkinLeague.name} />
                  <button type="button" onClick={() => setCheckinLeague(null)} aria-label="Dismiss Check-In League Standing" className="text-[#9FB3C8] hover:text-white p-1">
                    <X className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>
              )}
              {checkinRewardBanner && (
                <div
                  role="status"
                  data-testid="checkin-reward-banner"
                  className="p-4 rounded-xl bg-[#0D192E] border border-[#1054AE] flex flex-wrap items-start justify-between gap-3"
                >
                  <div className="space-y-1 min-w-0 flex-1">
                    <p className="text-sm font-bold text-[#FFFFFF]">
                      {checkinRewardBanner.winbackRedeemed?.banner
                        ? `${checkinRewardBanner.memberName}: ${checkinRewardBanner.winbackRedeemed.banner}`
                        : `Milestone Reward Awarded To ${checkinRewardBanner.memberName}`}
                    </p>
                    {checkinRewardBanner.winbackRedeemed?.offer_title && (
                      <p className="text-xs text-[#BDD0E2]">
                        {`${checkinRewardBanner.winbackRedeemed.offer_title} (${checkinRewardBanner.winbackRedeemed.offer_code || 'WINBACK'})`}
                        {Number(checkinRewardBanner.winbackRedeemed.comp_amount || 0) > 0
                          ? ` - $${Number(checkinRewardBanner.winbackRedeemed.comp_amount).toFixed(2)} Comps`
                          : ''}
                      </p>
                    )}
                    {checkinRewardBanner.milestonesAwarded.map((aw, idx) => (
                      <p key={aw.idempotency_key || idx} className="text-xs font-semibold text-[#F2F7FF]">
                        {`${aw.reason || 'Milestone Bonus'}: +$${Number(aw.amount || 0).toFixed(2)} Comps`}
                      </p>
                    ))}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {checkinRewardBanner.memberId && (
                      <SatinButton
                        variant="primary"
                        size="sm"
                        onClick={() => {
                          const targetId = checkinRewardBanner.memberId;
                          setCheckinRewardBanner(null);
                          router.push(`/commander/members/${encodeURIComponent(targetId)}`);
                        }}
                        className="min-h-[44px] px-3 text-xs font-semibold"
                      >
                        Open Profile
                      </SatinButton>
                    )}
                    <SatinButton
                      variant="secondary"
                      size="sm"
                      onClick={() => setCheckinRewardBanner(null)}
                      aria-label="Dismiss Reward Banner"
                      className="min-h-[44px] px-3 text-xs font-semibold"
                    >
                      Dismiss
                    </SatinButton>
                  </div>
                </div>
              )}
              <div className="flex items-center gap-3">
                <div className="flex-1 relative">
                  {wedgeScanning
                    ? <Loader2 className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#F2F7FF] animate-spin" />
                    : <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#9FB3C8]" />}
                  <input
                    type="text"
                    value={searchInput}
                    onChange={(e) => setSearchInput(e.target.value)}
                    onKeyDown={handleSearchKeyDown}
                    aria-label="Search By Name, Number, Phone, Email, Or Scan QR Code"
                    placeholder="Search By Name"
                    className="w-full pl-10 pr-4 py-2.5 bg-[#0A1829] border border-[#445E77] rounded-lg text-[#F2F7FF] text-sm focus:border-[#1054AE] focus:outline-none placeholder-[#9FB3C8]"
                  />
                </div>
                <SatinButton
                  variant={showFilters ? 'primary' : 'secondary'}
                  aria-expanded={showFilters}
                  aria-controls="member-filters"
                  onClick={() => setShowFilters(!showFilters)}
                  className={`gap-1.5 px-4 py-2.5 text-sm font-medium ${showFilters ? '' : 'text-[#BDD0E2]'}`}
                >
                  <Filter className="w-4 h-4" /> Filters{filterCount > 0 && ` (${filterCount})`}
                </SatinButton>
              </div>

              {showFilters && (
                <div id="member-filters" className="cmd-member-filters" role="group" aria-label="Member Filters">
                  <label>Member View
                    <select aria-label="Member View" value={statusFilter === 'active' ? 'active' : statusFilter ? `status:${statusFilter}` : quickFilter} onChange={(event) => {
                      const value = event.target.value;
                      const isStatus = value.startsWith('status:');
                      setStatusFilter(isStatus ? value.slice(7) : '');
                      setQuickFilter(isStatus ? 'all' : value);
                      setPage(1);
                    }}>
                      {DIRECTORY_VIEWS.filter(({ id }) => id !== 'needs_id' || canViewIdDocuments).map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
                      <option value="status:suspended">Suspended</option>
                      <option value="status:expired">Expired Status</option>
                      <option value="status:banned">Banned</option>
                    </select>
                  </label>
                  <label>Player Account
                    <select aria-label="Player Account" value={linkedFilter} onChange={(event) => {
                      setLinkedFilter(event.target.value);
                      if (complianceFilter === 'unlinked') setComplianceFilter('');
                      setPage(1);
                    }}>
                      {ACCOUNT_OPTIONS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
                    </select>
                  </label>
                  <label>Record Type
                    <TestDataFilter value={testData} onChange={value => { setTestData(value); setPage(1); }} />
                  </label>
                  <label>Membership Access
                    <select
                      aria-label="Filter By Membership Access"
                      value={tierFilter}
                      onChange={(e) => { setTierFilter(e.target.value); setPage(1); }}
                      className="px-3 py-2 bg-[#0A1829] border border-[#445E77] rounded-lg text-[#F2F7FF] text-sm"
                    >
                      <option value="">All Access Plans</option>
                      <option value="standard">No Plan</option>
                      <option value="daily">Daily</option>
                      <option value="weekly">Weekly</option>
                      <option value="monthly">Monthly</option>
                      <option value="yearly">Yearly</option>
                      <option value="vip">Legacy VIP Access</option>
                    </select>
                  </label>
                  {earnedTierOptions.length > 0 && (
                    <label>Earned Tier
                      <select
                        aria-label="Filter By Earned Tier"
                        data-testid="members-earned-tier-filter"
                        value={earnedTierFilter}
                        onChange={(e) => { setEarnedTierFilter(e.target.value); setPage(1); }}
                      >
                        <option value="">All Earned Tiers</option>
                        {earnedTierOptions.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
                      </select>
                    </label>
                  )}
                  <label className="cmd-member-mobile-sort">Sort Order
                    <select aria-label="Sort Order" value={`${sortBy}:${sortDir}`} onChange={event => {
                      const [field, direction] = event.target.value.split(':');
                      setSortBy(field);
                      setSortDir(direction);
                      setPage(1);
                    }}>
                      <option value="created_at:desc">Newest Members First</option>
                      <option value="name:asc">Name A To Z</option>
                      <option value="name:desc">Name Z To A</option>
                      <option value="expires:asc">Earliest Expiry First</option>
                      <option value="expires:desc">Latest Expiry First</option>
                      <option value="time:desc">Most Time First</option>
                      <option value="time:asc">Least Time First</option>
                      <option value="comps:desc">Most Comps First</option>
                      <option value="comps:asc">Least Comps First</option>
                    </select>
                  </label>
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    onClick={handleBatchPrintCards}
                    disabled={batchPrinting || !members?.length}
                    className="gap-1.5 px-3 py-2 text-sm font-medium"
                  >
                    {batchPrinting ? <Loader2 className="w-4 h-4 animate-spin" /> : <QrCode className="w-4 h-4" />}
                    {quickFilter === 'needs_card' ? `Print Batch (${members?.length ?? 0})` : 'Print Unprinted Batch'}
                  </SatinButton>
                  {filterCount > 0 && (
                    <SatinButton
                      variant="ghost"
                      onClick={() => { setStatusFilter(''); setTierFilter(''); setEarnedTierFilter(''); setQuickFilter('all'); setComplianceFilter(''); setLinkedFilter('all'); setTestData('all'); setPage(1); }}
                      className="px-3 py-2 text-sm font-medium"
                    >
                      Clear Filters
                    </SatinButton>
                  )}
                </div>
              )}
            </div>

            {/* Members List */}
            <div className="max-w-6xl mx-auto px-4 pb-8">
              {loading ? (
                <div className="text-center py-16">
                  <Loader2 className="w-8 h-8 text-[#F2F7FF] animate-spin mx-auto mb-2" />
                  <p className="text-sm text-[#BDD0E2]">Loading Members...</p>
                </div>
              ) : rosterError ? (
                <LoadError message={rosterError.message || 'Could Not Load Members'} onRetry={() => fetchMembers()} />
              ) : !members?.length ? (
                <div className="text-center py-16 bg-[#0A1829] rounded-xl border border-[#445E77]">
                  <Users className="w-12 h-12 text-[#7F97B0] mx-auto mb-3" />
                  <h3 className="text-lg font-medium text-[#F2F7FF] mb-1">
                    {search || filterCount ? 'No Members Found' : 'No Members Yet'}
                  </h3>
                  <p className="text-sm text-[#BDD0E2] mb-4">
                    {search || filterCount
                      ? 'Try A Different Search Term Or Clear Your Filters'
                      : canCreateMember ? 'Add Your First Club Member To Get Started' : 'No Members Yet'}
                  </p>
                  {canCreateMember && !search && !filterCount && (
                    <SatinButton
                      variant="primary"
                      onClick={() => {
                        setPendingScannedId(null);
                        setOpenAddWithScanner(false);
                        setShowAddModal(true);
                      }}
                      className="px-6 py-2.5 text-sm font-medium"
                    >
                      Add First Member
                    </SatinButton>
                  )}
                </div>
              ) : (
                <>
                  {/* Desktop Table */}
                  <div className="cmd-satin-table hidden md:block bg-[#0A1829] rounded-xl border border-[#445E77] overflow-hidden">
                    <table className="w-full">
                      <thead>
                        <tr className="border-b border-[#445E77]">
                          <SortHeading field="name" label="Member" sortBy={sortBy} sortDir={sortDir} onSort={toggleSort} />
                          <th className="text-left px-4 py-3 text-xs text-[#9FB3C8] font-medium uppercase tracking-wider">Membership</th>
                          <SortHeading field="expires" label="Expires" sortBy={sortBy} sortDir={sortDir} onSort={toggleSort} />
                          <SortHeading field="time" label="Time Balance" sortBy={sortBy} sortDir={sortDir} onSort={toggleSort} />
                          <SortHeading field="comps" label="Comps" sortBy={sortBy} sortDir={sortDir} onSort={toggleSort} />
                          <th className="text-right px-4 py-3 text-xs text-[#9FB3C8] font-medium uppercase tracking-wider">Profile</th>
                        </tr>
                      </thead>
                      <tbody>
                        {members.map((m) => {
                          const timeMin = m.time_balance_minutes || 0;
                          const timeH = Math.floor(timeMin / 60);
                          const timeM = timeMin % 60;
                          const timeStr = timeMin > 0 ? `${timeH}h ${timeM > 0 ? `${timeM}m` : ''}`.trim() : '0h';
                          const compBal = m.comp_balance || 0;
                          const memberName = `${m.first_name || ''} ${m.last_name || ''}`.trim();
                          const expiresDate = m.membership_expires ? new Date(m.membership_expires) : null;
                          const isExpired = expiresDate && expiresDate < new Date();
                          const expiresStr = expiresDate
                            ? expiresDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
                            : '--';
                          const planStatus = membershipPlanStatus(m);
                          const statusColor = STATUS_COLORS[planStatus] || '#9FB3C8';
                          const tierColor = TIER_COLORS[m.membership_tier] || '#BDD0E2';
                          const isBannedOrSuspended = m.membership_status === 'banned' || m.membership_status === 'suspended';

                          return (
                            <tr
                              key={m.id}
                              data-member-row={m.id}
                              tabIndex={0}
                              onMouseEnter={() => prefetchMemberProfile(m)}
                              onFocus={() => prefetchMemberProfile(m)}
                              onClick={(e) => openMemberProfile(m, e)}
                              onAuxClick={(e) => {
                                if (e.button === 1) {
                                  e.preventDefault();
                                  openMemberProfile(m, e);
                                }
                              }}
                              onKeyDown={(e) => handleMemberRowKeyDown(m, e, '[data-member-row]')}
                              className="border-b border-[#445E77] last:border-0 hover:bg-[#132A42]/30 focus:outline-none focus:bg-[#132A42]/50 transition-colors cursor-pointer"
                            >
                              <td className="px-4 py-3">
                                <div className="flex items-center gap-3">
                                  <div className="w-9 h-9 bg-[#132A42] rounded-full flex items-center justify-center flex-shrink-0 overflow-hidden">
                                    {(m.effective_photo_url || m.photo_url)
                                      ? <Image src={m.effective_photo_url || m.photo_url} alt="" width={36} height={36} unoptimized className="w-9 h-9 rounded-full object-cover" />
                                      : <User className="w-4 h-4 text-[#BDD0E2]" />}
                                  </div>
                                  <div>
                                    <div className="text-sm font-medium text-[#F2F7FF] flex items-center gap-1.5">
                                      <span>{m.first_name} {m.last_name}</span>
                                      {isBannedOrSuspended && <ShieldAlert className="w-3.5 h-3.5 text-[#EF4444]" />}
                                    </div>
                                    <div className="text-xs font-mono text-[#F2F7FF] flex items-center gap-1.5 mt-0.5">
                                      <span>{m.member_number}</span>
                                      <span
                                        data-testid="member-link-badge"
                                        className={`font-sans text-[10px] font-bold px-1.5 py-0.5 rounded-full ${
                                          m.user_id
                                            ? 'bg-[#1054AE]/30 text-[#F2F7FF] border border-[#1054AE]/60'
                                            : 'bg-[#132A42] text-[#9FB3C8] border border-[#445E77]'
                                        }`}
                                      >
                                        {m.user_id ? 'Linked' : 'Unlinked'}
                                      </span>
                                    </div>
                                  </div>
                                </div>
                              </td>
                              {/* Membership tier */}
                              <td className="px-4 py-3">
                                <div className="inline-flex items-center gap-1.5">
                                  <span
                                    className="text-xs px-2 py-0.5 rounded-full font-medium"
                                    style={{ backgroundColor: tierColor === '#1054AE' ? '#1054AE' : `${tierColor}20`, color: tierColor === '#1054AE' ? '#FFFFFF' : tierColor }}
                                  >
                                    {formatTierLabel(m.membership_tier)}
                                  </span>
                                  {planStatus && (
                                    <span
                                      className="text-xs px-1.5 py-0.5 rounded-full font-medium"
                                      style={{ backgroundColor: statusColor === '#1054AE' ? '#1054AE' : `${statusColor}20`, color: statusColor === '#1054AE' ? '#FFFFFF' : statusColor }}
                                    >
                                      {formatStatusLabel(planStatus)}
                                    </span>
                                  )}
                                </div>
                              </td>
                              {/* Expires */}
                              <td className="px-4 py-3">
                                <span
                                  className="text-sm"
                                  style={{ color: isExpired ? '#EF4444' : '#BDD0E2' }}
                                >
                                  {expiresStr}
                                </span>
                              </td>
                              {/* Time Balance */}
                              <td className="px-4 py-3">
                                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#0D2136] border border-[#445E77]/70">
                                  <Clock className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
                                  <span className={`text-sm font-semibold ${timeMin > 0 ? 'text-[#F2F7FF]' : 'text-[#BDD0E2]'}`}>{timeStr}</span>
                                </span>
                              </td>
                              {/* Comp Balance */}
                              <td className="px-4 py-3">
                                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#0D2136] border border-[#445E77]/70">
                                  <DollarSign className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
                                  <span className={`text-sm font-semibold ${compBal > 0 ? 'text-[#F2F7FF]' : 'text-[#BDD0E2]'}`}>
                                    ${Number(compBal).toFixed(2)}
                                  </span>
                                </span>
                              </td>
                              {/* Full Profile & Wallet/Seat Prefs Actions */}
                              <td className="px-4 py-3 text-right">
                                <div className="inline-flex items-center justify-end gap-1.5">
                                  <SatinButton
                                    variant="secondary"
                                    size="sm"
                                    data-testid={`member-row-wallet-prefs-${m.id}`}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setWalletPrefsMember(m);
                                    }}
                                    className="min-h-[44px] px-2.5 py-1.5 text-[#F2F7FF] text-xs font-medium"
                                  >
                                    Wallet Pass &amp; Seat Prefs
                                  </SatinButton>
                                  <SatinButton
                                    variant="secondary"
                                    size="sm"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      openMemberProfile(m, e);
                                    }}
                                    className="min-h-[44px] gap-1 px-2.5 py-1.5 text-[#F2F7FF] text-xs font-medium"
                                  >
                                    Full Profile <ExternalLink className="w-3 h-3" />
                                  </SatinButton>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  {/* Mobile Cards */}
                  <div className="md:hidden space-y-2">
                    {members.map((m) => {
                      const timeMin = m.time_balance_minutes || 0;
                      const timeH = Math.floor(timeMin / 60);
                      const timeM = timeMin % 60;
                      const timeStr = timeMin > 0 ? `${timeH}h ${timeM > 0 ? `${timeM}m` : ''}`.trim() : '0h';
                      const compBal = m.comp_balance || 0;
                      const memberName = `${m.first_name || ''} ${m.last_name || ''}`.trim();
                      const expiresDate = m.membership_expires ? new Date(m.membership_expires) : null;
                      const isExpired = expiresDate && expiresDate < new Date();
                      const expiresStr = expiresDate
                        ? expiresDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
                        : '--';
                      const planStatus = membershipPlanStatus(m);
                      const statusColor = STATUS_COLORS[planStatus] || '#9FB3C8';
                      const tierColor = TIER_COLORS[m.membership_tier] || '#BDD0E2';

                      return (
                        <div
                          key={m.id}
                          data-member-card={m.id}
                          tabIndex={0}
                          onMouseEnter={() => prefetchMemberProfile(m)}
                          onFocus={() => prefetchMemberProfile(m)}
                          onClick={(e) => openMemberProfile(m, e)}
                          onAuxClick={(e) => {
                            if (e.button === 1) {
                              e.preventDefault();
                              openMemberProfile(m, e);
                            }
                          }}
                          onKeyDown={(e) => handleMemberRowKeyDown(m, e, '[data-member-card]')}
                          className="bg-[#0A1829] rounded-xl border border-[#445E77] p-4 hover:bg-[#132A42]/30 focus:outline-none focus:bg-[#132A42]/50 transition-colors cursor-pointer"
                        >
                          <div className="cmd-member-identity">
                            <div className="flex items-center gap-3 flex-1 min-w-0 text-left">
                              <div className="cmd-member-avatar w-10 h-10 bg-[#132A42] rounded-full flex items-center justify-center flex-shrink-0 overflow-hidden">
                                {(m.effective_photo_url || m.photo_url)
                                  ? <Image src={m.effective_photo_url || m.photo_url} alt="" width={40} height={40} unoptimized className="w-10 h-10 rounded-full object-cover" />
                                  : <User className="w-5 h-5 text-[#BDD0E2]" />}
                              </div>
                              <div className="flex-1 min-w-0">
                                <div className="text-sm font-semibold text-[#F2F7FF] [overflow-wrap:anywhere]">{m.first_name} {m.last_name}</div>
                                <div className="flex flex-wrap items-center gap-1 mt-0.5">
                                  <span
                                    className="text-[10px] px-1.5 py-0.5 rounded-full font-medium"
                                    style={{ backgroundColor: tierColor === '#1054AE' ? '#1054AE' : `${tierColor}20`, color: tierColor === '#1054AE' ? '#FFFFFF' : tierColor }}
                                  >
                                    {formatTierLabel(m.membership_tier)}
                                  </span>
                                  {planStatus && (
                                    <span
                                      className="text-[10px] px-1.5 py-0.5 rounded-full font-medium"
                                      style={{ backgroundColor: statusColor === '#1054AE' ? '#1054AE' : `${statusColor}20`, color: statusColor === '#1054AE' ? '#FFFFFF' : statusColor }}
                                    >
                                      {formatStatusLabel(planStatus)}
                                    </span>
                                  )}
                                  <span
                                    data-testid="member-link-badge"
                                    className={`text-[10px] px-1.5 py-0.5 rounded-full font-medium ${
                                      m.user_id
                                        ? 'bg-[#1054AE]/20 text-[#F2F7FF] border border-[#1054AE]/40'
                                        : 'bg-[#132A42] text-[#9FB3C8] border border-[#445E77]'
                                    }`}
                                  >
                                    {m.user_id ? 'Linked' : 'Unlinked'}
                                  </span>
                                </div>
                              </div>
                            </div>
                            <SatinButton
                              variant="secondary"
                              size="sm"
                              onClick={(e) => {
                                e.stopPropagation();
                                openMemberProfile(m, e);
                              }}
                              className="gap-1 px-2.5 py-1.5 text-[#F2F7FF] text-xs font-medium"
                              aria-label={`Full Profile For ${memberName}`}
                            >
                              Full Profile <ChevronDown className="w-3.5 h-3.5 -rotate-90" />
                            </SatinButton>
                          </div>

                          <div className="cmd-member-balances">
                            <div className="rounded-lg border border-[#445E77]/70 bg-[#0D2136] p-2 text-center">
                              <div className="text-[10px] text-[#BDD0E2] mb-0.5">Expires</div>
                              <div className={`text-xs font-bold ${isExpired ? 'text-[#EF4444]' : 'text-[#F2F7FF]'}`}>{expiresStr}</div>
                            </div>
                            <div className="rounded-lg border border-[#445E77]/70 bg-[#0D2136] p-2 text-center">
                              <div className="text-[10px] text-[#BDD0E2] mb-0.5">Time</div>
                              <div className={`text-xs font-bold flex items-center justify-center gap-1 ${timeMin > 0 ? 'text-[#F2F7FF]' : 'text-[#BDD0E2]'}`}>
                                <Clock className="w-3 h-3" aria-hidden="true" />{timeStr}
                              </div>
                            </div>
                            <div className="rounded-lg border border-[#445E77]/70 bg-[#0D2136] p-2 text-center">
                              <div className="text-[10px] text-[#BDD0E2] mb-0.5">Comps</div>
                              <div className={`text-xs font-bold flex items-center justify-center gap-0.5 ${compBal > 0 ? 'text-[#F2F7FF]' : 'text-[#BDD0E2]'}`}>
                                <DollarSign className="w-3 h-3" aria-hidden="true" />{Number(compBal).toFixed(2)}
                              </div>
                            </div>
                          </div>

                          <div className="mt-2 flex justify-end">
                            <SatinButton
                              variant="secondary"
                              size="sm"
                              onClick={(e) => {
                                e.stopPropagation();
                                setWalletPrefsMember(m);
                              }}
                              className="min-h-[44px] px-2.5 py-1.5 text-[#F2F7FF] text-xs font-medium"
                              aria-label={`Wallet Pass And Seat Preferences For ${memberName}`}
                            >
                              Wallet Pass &amp; Seat Prefs
                            </SatinButton>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Pagination */}
                  <Pagination
                    className="mt-6"
                    currentPage={page}
                    totalPages={Math.ceil(total / 50)}
                    onPageChange={setPage}
                  />
                </>
              )}
            </div>
          </div>
        )}

        {/* Modals */}
        {showAddModal && (
          <AddMemberModal
            isOpen={showAddModal}
            onClose={() => {
              setShowAddModal(false);
              setPendingScannedId(null);
              setPendingWorldHubProfile(null);
              setOpenAddWithScanner(false);
            }}
            onSubmit={handleMemberCreated}
            onMemberSynced={handleMemberSynced}
            onOpenExistingMember={(existing) => {
              setShowAddModal(false);
              setPendingScannedId(null);
              setPendingWorldHubProfile(null);
              setOpenAddWithScanner(false);
              if (existing) openMemberDetail(existing);
            }}
            onHandoffNavigate={(url) => {
              setShowAddModal(false);
              setPendingScannedId(null);
              setPendingWorldHubProfile(null);
              setOpenAddWithScanner(false);
              setTimeout(() => {
                router.push(url).catch(() => {});
              }, 0);
            }}
            venueId={venueId}
            venueName={venueName}
            initialIdData={pendingScannedId}
            initialWorldHubProfile={pendingWorldHubProfile}
            initialOpenScanner={openAddWithScanner}
          />
        )}
        <SatinDialog
          id="members-prefill-qr"
          open={showPrefillQrModal}
          onDismiss={() => setShowPrefillQrModal(false)}
          label="Counter Pre-Fill QR"
          sheetClassName="!max-w-sm"
        >
          <div className="space-y-4 text-center" data-testid="counter-prefill-qr-modal">
            <div className="flex items-center justify-between gap-2 text-left">
              <div>
                <h2 className="text-base font-bold text-[#F2F7FF]">Counter Pre-Fill QR</h2>
                <p className="text-xs text-[#BDD0E2]">
                  Players Scan This Code At The Counter To Enter Email &amp; Phone On Their Phone
                </p>
              </div>
              <SatinButton
                variant="ghost"
                size="sm"
                onClick={() => setShowPrefillQrModal(false)}
                aria-label="Close Counter Pre-Fill QR"
                className="min-h-[44px] min-w-[44px] p-2 shrink-0"
              >
                <X className="w-5 h-5 text-[#BDD0E2]" />
              </SatinButton>
            </div>
            {prefillQrDataUrl && (
              <div className="w-52 h-52 bg-white rounded-xl p-3 mx-auto border-2 border-[#445E77] flex items-center justify-center">
                <img
                  src={prefillQrDataUrl}
                  alt="Counter Lobby Pre-Fill QR Code"
                  className="w-full h-full block"
                  style={{ imageRendering: 'pixelated' }}
                />
              </div>
            )}
            <p className="text-[11px] font-mono text-[#9FB3C8] break-all px-2">{prefillShareUrl}</p>
            <div className="grid grid-cols-2 gap-2">
              <SatinButton
                variant="primary"
                size="sm"
                onClick={handlePrintCounterPrefillSign}
                data-testid="print-counter-prefill-sign-button"
                className="min-h-[44px] justify-center text-xs"
              >
                <Printer className="w-3.5 h-3.5" /> Print Counter Sign
              </SatinButton>
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={handleCopyPrefillUrl}
                data-testid="copy-counter-prefill-link-button"
                className="min-h-[44px] justify-center text-xs"
              >
                {copiedPrefillUrl ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedPrefillUrl ? 'Link Copied' : 'Copy Link'}
              </SatinButton>
            </div>
          </div>
        </SatinDialog>
        {showBulkBonus && (
          <BulkBonusDialog
            venueId={venueId}
            memberCount={Number(total || 0)}
            collectMemberIds={async () => (await collectFilteredMembers()).map((m) => m.id)}
            filters={directoryFilterSummary()}
            onClose={() => setShowBulkBonus(false)}
            onGranted={(result) => {
              setShowBulkBonus(false);
              setToast({
                type: 'success',
                text: `Granted ${Number(result.points || 0).toLocaleString()} Points To ${Number(result.granted || 0).toLocaleString()} Members${result.skipped ? ` (${result.skipped} Restricted Skipped)` : ''}`,
              });
              broadcastChange('members');
            }}
          />
        )}
        {showScanModal && (
          <>
            <ScanMemberModal
              isOpen={showScanModal}
              onClose={() => setShowScanModal(false)}
              venueId={venueId}
              onMemberFound={handleScanMemberFound}
              onCheckIn={handleScanCheckIn}
              onAddToWaitlist={handleScanWaitlist}
              onViewProfile={handleScanViewProfile}
              onOpenCashier={handleScanCashier}
              onOfflineLookup={async (rawCode) => {
                const { lookupOfflineQr } = await import(/* webpackChunkName: "qr" */ '../../src/lib/commander/offlineQrCache');
                return lookupOfflineQr(venueId, rawCode);
              }}
            />
            {isClubJaqkDemoBrowserSession() && (
              <div
                data-testid="jaqk-sample-card-picker-members"
                className="fixed bottom-5 left-1/2 -translate-x-1/2 z-[100001] max-w-[calc(100vw-24px)] rounded-xl border border-[#1054AE] bg-[#0A1829]/95 px-3.5 py-2.5 shadow-2xl flex flex-wrap items-center gap-2"
              >
                <span className="text-xs font-bold text-[#F2F7FF] whitespace-nowrap">1-Tap Sample Card:</span>
                {JAQK_SAMPLE_PLAYER_CARDS.slice(0, 2).map((card) => (
                  <SatinButton
                    key={card.code}
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      window.dispatchEvent(
                        new CustomEvent(HARDWARE_SCAN_EVENT, {
                          detail: { kind: 'member_card', code: card.code, raw: card.code },
                          cancelable: true,
                        }),
                      );
                    }}
                    className="min-h-[44px] px-3 text-xs font-semibold whitespace-nowrap"
                  >
                    <QrCode className="w-3.5 h-3.5 mr-1.5" aria-hidden="true" />
                    {card.label} ({card.cardNumber})
                  </SatinButton>
                ))}
              </div>
            )}
          </>
        )}
        {idMatchChoice && (
          <IdMatchChooserDialog
            candidates={idMatchChoice.candidates}
            scannedName={idMatchChoice.scannedName}
            onChoose={(m) => { setIdMatchChoice(null); openMemberDetail(m); }}
            onAddNew={canCreateMember ? idMatchChoice.addNew : undefined}
            onClose={() => setIdMatchChoice(null)}
          />
        )}
        {idScannerMember && (
          <MemberIdScannerModal
            isOpen
            onClose={() => setIdScannerMember(null)}
            onSave={handleSaveScannedId}
            onCheckCamera={() => countVideoInputs()}
            openedBecauseNoCamera={idScannerNoCamera}
            currentIdType={idScannerMember.id_type || ''}
            hasIdNumberOnFile={Boolean(idScannerMember.id_number || idScannerMember.id_number_masked || idScannerMember.has_id_on_file)}
            memberName={`${idScannerMember.first_name || ''} ${idScannerMember.last_name || ''}`.trim()}
            minimumAge={minimumAge}
          />
        )}
        {selectedMember && (
          <>
            <SatinPanel
              depth="raised"
              data-testid="selected-member-wallet-prefs-bar"
              className="fixed bottom-4 left-4 z-50 rounded-xl px-3 py-2 flex items-center gap-2 shadow-2xl"
            >
              <SatinButton
                variant="primary"
                size="sm"
                data-testid="open-wallet-seat-prefs-btn"
                onClick={() => setWalletPrefsMember(selectedMember)}
                className="min-h-[44px] px-3 text-xs font-bold"
              >
                Wallet Pass &amp; Seat Prefs
              </SatinButton>
            </SatinPanel>
            <MemberDetailPanel
            onOpenIdScanner={canCreateMember ? handleOpenIdScanner : undefined}
            member={selectedMember}
            venueName={venueName}
            canResendInvite={hasRole(staff, CASHIER_VIEW_ROLES)}
            canViewIdImages={canViewIdDocuments}
            canCaptureIdImages={canCreateMember}
            viewerName={staff?.display_name || staff?.name || ''}
            printFormat={cardPrintPrefs.format}
            cardTheme={cardPrintPrefs.theme}
            onClose={closeMemberDetail}
            onUpdate={handleMemberUpdated}
            onReplaceLostCard={canCreateMember ? handleReplaceLostCard : undefined}
            onPrintCard={async (m, opts) => {
              try {
                const {
                  autoPrintMemberCard,
                  getMemberCardPrintPrefs,
                } = await import('../../src/lib/commander/memberCardPrint');
                const prefs = getMemberCardPrintPrefs();
                const res = await autoPrintMemberCard(m, {
                  venueName,
                  format: prefs.format,
                  mode: prefs.mode,
                  theme: cardPrintPrefs.theme || prefs.theme,
                  density: prefs.density,
                  copies: prefs.copies,
                  ...opts,
                  ...(hasRole(staff, PRINT_QUEUE_ROLES) && venueId ? {
                    queueFn: async (receipt) => {
                      const qRes = await commanderFetch('/api/commander/print-jobs', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                          venue_id: venueId,
                          job_type: 'custom',
                          title: `Member Card - ${receipt.member_name}`,
                          source: 'members',
                          receipts: [receipt],
                        }),
                      });
                      const qJson = await readJson(qRes);
                      return Boolean(qRes.ok && qJson?.success);
                    },
                  } : {}),
                });
                if (!res?.printed) {
                  setToast({ type: 'error', text: res?.error || 'Could Not Print Member Card' });
                } else {
                  if (m?.id) {
                    commanderFetch(`/api/commander/members/${encodeURIComponent(m.id)}/card-actions`, {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({
                        action: 'record_print',
                        copies: res.copies || prefs.copies || 1,
                        theme: res.theme || cardPrintPrefs.theme || prefs.theme,
                        format: res.format || prefs.format || '80mm',
                        method: res.method || 'members_panel',
                      }),
                    }).then(() => fetchMembers()).catch(() => {});
                  }
                  if (res.method === 'print_station') {
                    setToast({ type: 'success', text: 'Member Card Sent To Print Station' });
                  } else {
                    setToast({ type: 'success', text: 'Member Card Sent To Printer' });
                  }
                }
                return res;
              } catch {
                setToast({ type: 'error', text: 'Could Not Print Member Card' });
                return { printed: false };
              }
            }}
            onPrepareIdCapture={handlePrepareIdCapture}
            onReleaseFaceReader={handleReleaseFaceReader}
          />
          </>
        )}
        {walletPrefsMember && (
          <MemberWalletAndSeatPrefsModal
            open={Boolean(walletPrefsMember)}
            member={walletPrefsMember}
            venueId={venueId}
            onClose={() => setWalletPrefsMember(null)}
            onNotify={(t) => setToast(t)}
          />
        )}

        <ConfirmDialog />

        {/* Toast */}
        {toast && (
          <div
            role="status"
            className="fixed bottom-6 right-6 z-50 px-4 py-3 rounded-xl text-white text-sm font-semibold shadow-2xl flex items-center gap-2 max-w-sm"
            style={{ background: toast.type === 'success' ? '#1054AE' : '#DC2626' }}
          >
            {toast.type === 'success' ? <Check className="w-4 h-4 flex-shrink-0" /> : <AlertCircle className="w-4 h-4 flex-shrink-0" />}
            <span>{toast.text}</span>
            <button type="button" onClick={() => setToast(null)} className="ml-2 p-0.5 hover:opacity-80" aria-label="Dismiss Notification">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        <InlineStyle css={`
          .cmd-member-identity {
            display: flex; flex-wrap: wrap;
            align-items: center; gap: .5rem; margin-bottom: .75rem;
          }
          .cmd-member-identity > :first-child { flex: 1 1 7rem; }
          .cmd-member-identity button { min-height: 44px; }
          .cmd-member-balances {
            display: grid; grid-template-columns: repeat(auto-fit, minmax(min(5.5rem, 100%), 1fr));
            gap: .5rem; overflow-wrap: anywhere;
          }
          .cmd-member-balances > * { min-width: 0; }
          .cmd-member-filters {
            display: grid; grid-template-columns: repeat(auto-fit, minmax(min(12rem, 100%), 1fr));
            align-items: end; gap: .875rem;
          }
          .cmd-member-filters label { display: grid; gap: .375rem; font-size: .875rem; color: #bdd0e2; }
          .cmd-member-filters select { width: 100%; min-height: 44px; padding: .5rem .75rem; }
          .cmd-sd .cmd-members thead th { padding: .375rem .5rem; }
          .cmd-sd .cmd-members thead .cmd-member-sort {
            min-height: 44px; padding: .5rem .75rem; gap: .5rem; font-size: .875rem;
            line-height: 1.25; white-space: nowrap; letter-spacing: normal;
          }
          @media (min-width: 768px) {
            .cmd-member-filters .cmd-member-mobile-sort { display: none; }
          }
          .cmd-member-sort svg { flex-shrink: 0; }
          @media (max-width: 384px) {
            .cmd-member-identity .cmd-member-avatar { display: none; }
          }
`} />
      </>
    </CommanderLayout>
  );
}
