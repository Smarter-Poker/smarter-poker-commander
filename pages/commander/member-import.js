/**
 * Member Import
 * /commander/member-import
 *
 * Bulk import members from CSV/TSV files or direct Excel/Google Sheets paste
 * using server-side batch endpoint POST /api/commander/members/import
 * (chunks of up to 250 rows, manager-gated, idempotent).
 * Supports Club, Charity, Casino, and Home Game plans with RFC-4180 CSV/TSV
 * parsing, drag-and-drop, spreadsheet paste, single-column Full Name splitting,
 * vendor presets (PokerAtlas, TableCaptain, Bravo, CasinoTrack, Home/Charity, Standard),
 * Skip vs Update duplicate mode, cross-chunk dry-run validation preview,
 * supervisor dual-custody co-sign PIN for opening balances, Home Game group sync,
 * 1-click .tdt Tournament Template save, and error CSV export.
 * NO EMOJIS (per /no-emoji-commander)
 */
import { useState, useEffect, useRef, useMemo } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import {
  Upload, Check, AlertTriangle, Loader2, ChevronRight,
  ChevronLeft, Download, RotateCcw, FileSpreadsheet, Sparkles,
  ShieldAlert, ShieldCheck, ClipboardPaste, Users,
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import { businessDateKey } from '../../src/lib/commander/businessDate';
import { broadcastChange } from '../../src/lib/commander/useCommanderSync';
import { busEmit } from '../../src/engine/EventBus';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { isManagerRole } from '../../src/lib/commander/roleGuard';
import { getStaffSession, getToken } from '../../src/lib/commander/clientAuth';
import { canAccessRoute } from '../../src/lib/commander/tierConfig';
import PageBar from '../../src/components/commander/shared/PageBar';
import InlineStyle from '../../src/components/commander/shared/InlineStyle';
import { apiData, asArray, readJson } from '../../src/lib/commander/apiShape';
import { csvEscape } from '../../src/lib/commander/csvSafe';
import {
  MIGRATION_VENDOR_PRESETS,
  applyVendorPresetMapping,
  detectVendorPreset,
} from '../../src/lib/commander/sandboxMode';
import {
  parseSwitcherMigrationInput,
  detectMigrationSource,
  splitFullNamePair,
} from '../../src/lib/commander/migrationParsers';
import { SatinButton, SatinPanel } from '../../src/components/commander/shared/Satin';
import {
  MEMBER_IMPORT_FIELDS,
  headerSignature,
  applySavedMapping,
  mappingToSaved,
  buildErrorReportCsv,
  applyTierRemap,
  sha256Hex,
  resumeKey,
  loadResumeState,
  saveResumeState,
  clearResumeState,
  chunkIdempotencyKey,
  IMPORT_FILE_WARN_BYTES,
  IMPORT_ROW_WARN_COUNT,
  estimateImportDurationSeconds,
} from '../../src/lib/commander/memberImportClient';
import { joinRosterTables } from '../../src/lib/commander/memberImportJoin';
import { buildPreFlightSummaryCsv } from '../../src/lib/commander/memberImportExports';

const TierRemapPanel = dynamic(
  () => import('../../src/components/commander/memberImport/ImportReviewPanels').then((m) => m.TierRemapPanel),
  { ssr: false }
);
const NearDuplicatePanel = dynamic(
  () => import('../../src/components/commander/memberImport/ImportReviewPanels').then((m) => m.NearDuplicatePanel),
  { ssr: false }
);
const ScreeningPanel = dynamic(
  () => import('../../src/components/commander/memberImport/ImportReviewPanels').then((m) => m.ScreeningPanel),
  { ssr: false }
);
const FixRowsPanel = dynamic(
  () => import('../../src/components/commander/memberImport/ImportReviewPanels').then((m) => m.FixRowsPanel),
  { ssr: false }
);
const MultiFileJoinPanel = dynamic(
  () => import('../../src/components/commander/memberImport/ImportWave3Panels').then((m) => m.MultiFileJoinPanel),
  { ssr: false }
);
const UpdateDiffPanel = dynamic(
  () => import('../../src/components/commander/memberImport/ImportWave3Panels').then((m) => m.UpdateDiffPanel),
  { ssr: false }
);
const CompliancePreFlightPanel = dynamic(
  () => import('../../src/components/commander/memberImport/ImportWave3Panels').then((m) => m.CompliancePreFlightPanel),
  { ssr: false }
);
const RosterSyncPanel = dynamic(
  () => import('../../src/components/commander/memberImport/ImportWave3Panels').then((m) => m.RosterSyncPanel),
  { ssr: false }
);
const StagedJobsPanel = dynamic(
  () => import('../../src/components/commander/memberImport/ImportWave3Panels').then((m) => m.StagedJobsPanel),
  { ssr: false }
);
const ImportHistoryPanel = dynamic(
  () => import('../../src/components/commander/memberImport/ImportSidePanels').then((m) => m.ImportHistoryPanel),
  { ssr: false }
);
const ImportSafetyPanel = dynamic(
  () => import('../../src/components/commander/memberImport/ImportSidePanels').then((m) => m.ImportSafetyPanel),
  { ssr: false }
);
const ImportLaunchpad = dynamic(
  () => import('../../src/components/commander/memberImport/ImportLaunchpad'),
  { ssr: false }
);

const VENDOR_PRESET_LIST = Object.values(MIGRATION_VENDOR_PRESETS);

const REQUIRED_FIELDS = ['first_name', 'last_name'];
const FIELD_OPTIONS = MEMBER_IMPORT_FIELDS;

// 500 rows per request (the server's limit): half the roster reads of 250.
const BATCH_SIZE = 500;

/**
 * RFC-4180 compliant CSV/TSV parser:
 * - Strips UTF-8 BOM, zero-width characters, and normalizes NBSP
 * - Auto-detects comma, tab (Excel / Google Sheets / .txt), or semicolon delimiters
 * - Supports escaped quotes ("") inside quoted fields
 * - Supports embedded delimiters and embedded newlines inside quoted fields
 */
export function parseCSV(rawText) {
  const text = String(rawText || '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\u00A0/g, ' ');
  let sniffQuotes = false;
  let commas = 0;
  let tabs = 0;
  let semis = 0;
  for (let s = 0; s < text.length; s++) {
    const c = text[s];
    const n = text[s + 1];
    if (sniffQuotes) {
      if (c === '"' && n === '"') { s++; continue; }
      if (c === '"') sniffQuotes = false;
      continue;
    }
    if (c === '"') { sniffQuotes = true; continue; }
    if (c === '\r' || c === '\n') {
      if (commas > 0 || tabs > 0 || semis > 0) break;
      continue;
    }
    if (c === ',') commas++;
    else if (c === '\t') tabs++;
    else if (c === ';') semis++;
  }
  const delim = tabs > commas && tabs >= semis ? '\t' : (semis > 0 && commas === 0 ? ';' : ',');

  const records = [];
  let currentRow = [];
  let currentField = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        currentField += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        currentField += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delim) {
      currentRow.push(currentField.trim());
      currentField = '';
    } else if (ch === '\r' && next === '\n') {
      currentRow.push(currentField.trim());
      if (currentRow.some((cell) => cell !== '')) records.push(currentRow);
      currentRow = [];
      currentField = '';
      i++;
    } else if (ch === '\n' || ch === '\r') {
      currentRow.push(currentField.trim());
      if (currentRow.some((cell) => cell !== '')) records.push(currentRow);
      currentRow = [];
      currentField = '';
    } else {
      currentField += ch;
    }
  }

  currentRow.push(currentField.trim());
  if (currentRow.some((cell) => cell !== '')) records.push(currentRow);

  if (records.length < 2) return { headers: [], rows: [] };
  return { headers: records[0], rows: records.slice(1) };
}

export function guessMapping(header) {
  const h = String(header || '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
  // 'Last Visit' and 'First Visit' are dates, not names (wave 2, 2026-12-28).
  if (/^(lastvisit|lastvisitdate|lastseen|lastplayed|lastactivity|lastcheckin)$/.test(h)) return 'last_visit';
  if (h.includes('firstname') || h === 'first' || h === 'fname' || h === 'givenname') return 'first_name';
  if (h.includes('lastname') || h === 'last' || h === 'lname' || h === 'surname' || h === 'familyname') return 'last_name';
  if (h === 'fullname' || h === 'playername' || h === 'patronname' || h === 'membername' || h === 'displayname' || h === 'guestname' || h === 'attendeename' || h === 'name') return 'full_name';
  if (/^(legacycardcode|cardbarcode|barcode|qrcode|cardcode|magstripe|swipecode|legacycard)$/.test(h)) return 'legacy_card_code';
  if (/^(paymenthold|cagehold|nsf|nsfflag|markerhold|creditstop)$/.test(h)) return 'payment_hold';
  if (/^(paymentholdreason|holdreason|nsfreason)$/.test(h)) return 'payment_hold_reason';
  if (/^(householdprimary|household|familyprimary|primarymember|householdhead)$/.test(h)) return 'household_primary';
  if (/^(referredby|referral|referrer|referredbymember)$/.test(h)) return 'referred_by';
  if (h.includes('phone') || h.includes('mobile') || h.includes('cell')) return 'phone';
  if (h.includes('email') || h.includes('mail')) return 'email';
  if ((h.includes('member') && (h.includes('num') || h.includes('id'))) || h === 'memberno' || h === 'cardnumber' || h === 'bravoid' || h === 'patronnumber' || h === 'pokeratlasid' || h === 'atlasid' || h === 'playerid' || h === 'casinotrackid' || h === 'ctcardid' || h === 'ctaccountid' || h === 'cageaccountno' || h === 'badgeid' || h === 'ticketnumber') return 'member_number';
  if (/^(membership|member|plan|card)(expires|expiry|expiration)(date)?$/.test(h)) return 'membership_expires';
  if (h === 'idtype' || h === 'documenttype') return 'id_type';
  if (h === 'idnumber' || h === 'driverslicense' || h === 'licensenumber' || h === 'dlnumber') return 'id_number';
  if (h === 'idstate' || h === 'issuingstate' || h === 'dlstate') return 'id_state';
  if (h === 'idexpiry' || h === 'idexpiration' || h === 'licenseexpiry' || h === 'dlexpiry') return 'id_expiry';
  if (/^(membertype|playertype|patrontype|accounttype)$/.test(h)) return 'member_type';
  if (/^(preferredlanguage|language|locale|lang|idioma)$/.test(h)) return 'preferred_locale';
  if (/^(totalvisits|visits|visitcount|numberofvisits|checkins)$/.test(h)) return 'total_visits';
  if (/^(totalhoursplayed|hoursplayed|totalhours|playhours|ratedhours)$/.test(h)) return 'total_hours_played';
  if (/^(lifetimecompsearned|compsearned|lifetimecomps|totalcompsearned)$/.test(h)) return 'comp_lifetime_earned';
  if (/^(lifetimecompsredeemed|compsredeemed|totalcompsredeemed)$/.test(h)) return 'comp_lifetime_redeemed';
  if (/^(waiversigned|waiversigneddate|waiverdate|waiversignedat)$/.test(h)) return 'waiver_signed_date';
  if (h === 'waiverversion') return 'waiver_version';
  if (h.includes('status') || h === 'selfexclflag' || h === 'bancode') return 'membership_status';
  if (h.includes('tier') || h.includes('level') || h.includes('plan')) return 'membership_tier';
  if (h.includes('dob') || h.includes('birth')) return 'date_of_birth';
  if (h.includes('time') || h.includes('minute')) return 'time_balance_minutes';
  if (h.includes('comp')) return 'comp_balance';
  if (h.includes('rewardpoint') || h.includes('loyaltypoint') || h.includes('startingpoint') || h === 'points' || h === 'rewardpts') return 'starting_reward_points';
  if (h.includes('note') || h.includes('comment') || h.includes('remark')) return 'notes';
  if (h.includes('addr') || h.includes('street')) return 'address';
  if (h.includes('city')) return 'city';
  if (h.includes('state') || h.includes('province')) return 'state';
  if (h.includes('zip') || h.includes('postal')) return 'zip';
  return '';
}

function extractErrText(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) return json.error.message.trim();
  if (typeof json.message === 'string' && json.message.trim()) return json.message.trim();
  return fallback;
}

function makeImportSessionKey(venueId) {
  const rand = Math.random().toString(36).slice(2, 10);
  return `csvimp-${venueId || 'v'}-${Date.now()}-${rand}`;
}

function todayCompact() {
  return businessDateKey().replace(/-/g, '');
}

function readFileAs(file, kind) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (evt) => resolve(evt.target?.result);
    reader.onerror = () => reject(new Error('Could Not Read Selected File'));
    if (kind === 'buffer') reader.readAsArrayBuffer(file);
    else reader.readAsText(file);
  });
}

export default function MemberImport() {
  useEffect(() => { busEmit.sessionStart('commander-member-import'); }, []);
  const router = useRouter();
  const fileRef = useRef(null);

  const [venueId, setVenueId] = useState(null);
  const [venueName, setVenueName] = useState('');
  const [staffDisplayName, setStaffDisplayName] = useState('');
  const [authReady, setAuthReady] = useState(false);
  const [currentTier, setCurrentTier] = useState('club');
  const [tierKnown, setTierKnown] = useState(false);

  const [step, setStep] = useState(1); // 1: upload, 2: map, 3: preview, 4: importing, 5: done
  const [csvData, setCsvData] = useState({ headers: [], rows: [] });
  const [mapping, setMapping] = useState({});
  const [vendorPreset, setVendorPreset] = useState('generic_csv');
  const [presetTouched, setPresetTouched] = useState(false);
  const [dedupMode, setDedupMode] = useState('skip'); // 'skip' | 'update'
  const [dragging, setDragging] = useState(false);
  const [fileName, setFileName] = useState('');
  const [fileError, setFileError] = useState('');
  const [showPasteBox, setShowPasteBox] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [switcherSummary, setSwitcherSummary] = useState(null);
  const [tdtPreview, setTdtPreview] = useState(null);
  const [tdtCopied, setTdtCopied] = useState(false);
  const [tdtSaving, setTdtSaving] = useState(false);
  const [tdtSavedName, setTdtSavedName] = useState('');

  // Dual-custody second manager/owner PIN for non-zero opening comp/time balances
  const [approverPin, setApproverPin] = useState('');
  const [dualCustodyPromptError, setDualCustodyPromptError] = useState('');

  // Optional Home Game group roster sync
  const [homeGroups, setHomeGroups] = useState([]);
  const [selectedHomeGroupId, setSelectedHomeGroupId] = useState('');
  const [syncHomeGroup, setSyncHomeGroup] = useState(false);

  // Dry-run preview state
  const [dryRunLoading, setDryRunLoading] = useState(false);
  const [dryRunData, setDryRunData] = useState(null);
  const [dryRunError, setDryRunError] = useState('');

  // Import progress & results
  const [importing, setImporting] = useState(false);
  const [progress, setProgress] = useState(0);
  const [results, setResults] = useState({
    imported: 0,
    updated: 0,
    skipped: 0,
    reward_points_imported: 0,
    comp_log_entries_created: 0,
    self_exclusion_rows_created: 0,
    home_group_synced: 0,
    errors: [],
  });

  // Wave 2 (2026-12-28): file sources, saved mappings, review fixes, resume and launchpad
  const [xlsxSheets, setXlsxSheets] = useState(null);
  const [xlsxFileName, setXlsxFileName] = useState('');
  const [ocrBusy, setOcrBusy] = useState(false);
  const [pasteNotice, setPasteNotice] = useState('');
  const [savedTemplates, setSavedTemplates] = useState([]);
  const [appliedTemplateName, setAppliedTemplateName] = useState('');
  const [templateName, setTemplateName] = useState('');
  const [templateMsg, setTemplateMsg] = useState(null);
  const [tierRemap, setTierRemap] = useState({});
  const [excludedRows, setExcludedRows] = useState(() => new Set());
  const [rowEdits, setRowEdits] = useState({});
  const [screeningAck, setScreeningAck] = useState(false);
  const [trainingMode, setTrainingMode] = useState(false);
  const [trainingBatchName, setTrainingBatchName] = useState('');
  const [requireFreshWaiver, setRequireFreshWaiver] = useState(false);
  const [resumeInfo, setResumeInfo] = useState(null);
  const [createdMembers, setCreatedMembers] = useState([]);
  const [historyRefresh, setHistoryRefresh] = useState(0);
  const [importNotices, setImportNotices] = useState([]);
  const [linkSummary, setLinkSummary] = useState('');

  // Wave 3 (2026-12-28): multi-file join, merge-into-existing, compliance gate, roster sync, staged jobs, ETA & OCR preview
  const [fileSizeWarn, setFileSizeWarn] = useState('');
  const [ocrPreviewUrl, setOcrPreviewUrl] = useState('');
  const ocrPreviewUrlRef = useRef('');
  const clearOcrPreview = () => {
    if (ocrPreviewUrlRef.current && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      try { URL.revokeObjectURL(ocrPreviewUrlRef.current); } catch { /* ignore */ }
    }
    ocrPreviewUrlRef.current = '';
    setOcrPreviewUrl('');
  };
  useEffect(() => () => {
    if (ocrPreviewUrlRef.current && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      try { URL.revokeObjectURL(ocrPreviewUrlRef.current); } catch { /* ignore */ }
    }
  }, []);
  const [secondaryTable, setSecondaryTable] = useState(null);
  const [joinStats, setJoinStats] = useState(null);
  const [mergeTargets, setMergeTargets] = useState({});
  const [suspendExpiredIds, setSuspendExpiredIds] = useState(false);
  const [syncMissingEnabled, setSyncMissingEnabled] = useState(false);
  const [syncMissingPin, setSyncMissingPin] = useState('');
  const [syncMissingBusy, setSyncMissingBusy] = useState(false);
  const [syncMissingResult, setSyncMissingResult] = useState('');
  const [stagedJobs, setStagedJobs] = useState([]);
  const [stagingJob, setStagingJob] = useState(false);
  const [busyStagedJobId, setBusyStagedJobId] = useState('');
  const [stagedJobMsg, setStagedJobMsg] = useState('');
  const [selectedApprovedJob, setSelectedApprovedJob] = useState(null);
  const [activeFileSha, setActiveFileSha] = useState('');
  const [chunkStatus, setChunkStatus] = useState({ current: 0, total: 0, etaSeconds: 0 });
  const [lastSessionMeta, setLastSessionMeta] = useState(null);

  // Auth & subscription tier guard
  useEffect(() => {
    const toLogin = () => {
      router.push('/commander/login').catch((e) => console.warn('[App] Handled promise rejection:', e?.message || e));
    };
    const syncAuthAndTier = () => {
      const stored = getStaffSession();
      if (!stored) { toLogin(); return; }
      try {
        const sd = JSON.parse(stored);
        if (!sd?.venue_id) { toLogin(); return; }
        setVenueId(isManagerRole(sd) ? sd.venue_id : null);
        setVenueName(sd.venue_name || '');
        setStaffDisplayName(sd.display_name || sd.name || 'Manager');
        try {
          const sub = JSON.parse(localStorage.getItem('commander_subscription') || '{}');
          if (sub?.tier) {
            setCurrentTier(sub.tier);
            setTierKnown(true);
            if (sub.tier === 'home_game' && !presetTouched) {
              setVendorPreset('home_charity_roster');
            }
          }
        } catch {
          // Non-fatal localStorage parse failure
        }
        setAuthReady(true);
      } catch {
        toLogin();
      }
    };
    syncAuthAndTier();
    window.addEventListener('commander:staff-session-refreshed', syncAuthAndTier);
    return () => window.removeEventListener('commander:staff-session-refreshed', syncAuthAndTier);
  }, [router, presetTouched]);

  // Load owned/administered Home Game groups when signed in with a platform account
  useEffect(() => {
    if (!authReady || !venueId) return undefined;
    const token = getToken();
    if (!token) return undefined;
    let cancelled = false;
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    commanderFetch('/api/commander/my-commander-accounts', {
      signal: ctrl?.signal,
    })
      .then((res) => (res.ok ? readJson(res) : null))
      .then((json) => {
        if (cancelled || !json) return;
        const groups = Array.isArray(json.home_groups) ? json.home_groups.filter((g) => g?.id) : [];
        setHomeGroups(groups);
        if (groups.length > 0) {
          setSelectedHomeGroupId((prev) => prev || groups[0].id);
          if (currentTier === 'home_game') {
            setSyncHomeGroup(true);
          }
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      try { ctrl?.abort(); } catch { /* ignore */ }
    };
  }, [authReady, venueId, currentTier]);

  const loadRawImportText = (text, sourceName = 'pasted-roster.csv') => {
    setFileError('');
    setTdtPreview(null);
    setTdtCopied(false);
    setTdtSavedName('');
    setSwitcherSummary(null);
    setFileName(sourceName);

    const detectedSource = detectMigrationSource(text, sourceName);
    if (detectedSource === 'tournament_director_tdt') {
      const tdtReport = parseSwitcherMigrationInput(text, { fileName: sourceName });
      if (!tdtReport.blindStructure?.length) {
        setFileError('No Blind Structure Levels Found In Tournament Director (.tdt) File');
        return;
      }
      setTdtPreview(tdtReport);
      return;
    }

    const data = parseCSV(text);
    if (!data.headers.length || !data.rows.length) {
      setFileError('CSV Or Spreadsheet Input Must Contain A Header Row And At Least One Member Row');
      return;
    }
    const autoReport = parseSwitcherMigrationInput(text, { fileName: sourceName });
    setSwitcherSummary(autoReport);
    setCsvData(data);
    setTierRemap({});
    setExcludedRows(new Set());
    setRowEdits({});
    setScreeningAck(false);
    setResumeInfo(null);
    setAppliedTemplateName('');
    setMergeTargets({});
    setSecondaryTable(null);
    setJoinStats(null);
    setSelectedApprovedJob(null);
    setActiveFileSha('');
    setSyncMissingResult('');
    if (data.rows.length > IMPORT_ROW_WARN_COUNT) {
      const est = estimateImportDurationSeconds(data.rows.length, BATCH_SIZE);
      setFileSizeWarn(`Large Roster (${data.rows.length.toLocaleString()} Rows). Uploads In ${Math.ceil(data.rows.length / BATCH_SIZE)} Chunks (~${est}s Estimated). Keep This Tab Open Or Use Cross-Device Owner Approval.`);
    } else {
      setFileSizeWarn('');
    }

    // Competitor exports (PokerAtlas, Bravo, TableCaptain, CasinoTrack) auto-pick their preset
    const mappedPresetFromSource =
      detectedSource === 'bravo_csv'
        ? 'bravo_poker'
        : detectedSource === 'pokeratlas_csv'
          ? 'poker_atlas'
          : detectedSource === 'tablecaptain_csv'
            ? 'table_captain'
            : detectedSource === 'casinotrack_csv'
              ? 'casino_track'
              : null;
    const canAutoDetect = !presetTouched || vendorPreset === 'generic_csv' || vendorPreset === 'home_charity_roster';
    const detected = canAutoDetect
      ? (mappedPresetFromSource || detectVendorPreset(data.headers))
      : null;
    const presetId = detected || vendorPreset;
    if (detected) setVendorPreset(detected);

    const presetMap = applyVendorPresetMapping(data.headers, presetId);
    const autoMap = { ...presetMap };
    data.headers.forEach((h, i) => {
      if (!autoMap[i]) {
        const guess = guessMapping(h);
        if (guess && !Object.values(autoMap).includes(guess)) autoMap[i] = guess;
      }
    });
    // A mapping the club saved for this exact header row wins over guesses.
    const signature = headerSignature(data.headers);
    const saved = savedTemplates.find((t) => t && t.signature === signature);
    if (saved) {
      const fromSaved = applySavedMapping(data.headers, saved.mapping);
      setMapping(Object.keys(fromSaved).length ? fromSaved : autoMap);
      setAppliedTemplateName(saved.name);
      if (saved.preset && MIGRATION_VENDOR_PRESETS[saved.preset]) setVendorPreset(saved.preset);
    } else {
      setMapping(autoMap);
    }
    setDryRunData(null);
    setDryRunError('');
    setApproverPin('');
    setDualCustodyPromptError('');
    setStep(2);
  };

  const processFile = async (file) => {
    if (!file) return;
    const lower = String(file.name || '').toLowerCase();
    setFileError('');
    if (Number(file.size || 0) > IMPORT_FILE_WARN_BYTES) {
      setFileSizeWarn(`Large File (${(file.size / (1024 * 1024)).toFixed(1)} MB). Parsing On A Tablet May Take A Few Seconds.`);
    } else {
      setFileSizeWarn('');
    }
    try {
      if (lower.endsWith('.xlsx')) {
        const [{ readXlsxWorkbook, xlsxSheetToCsvText }, buffer] = await Promise.all([
          import('../../src/lib/commander/memberImportReaders'),
          readFileAs(file, 'buffer'),
        ]);
        const workbook = await readXlsxWorkbook(buffer);
        const sheets = (workbook.sheets || []).filter((s) => Array.isArray(s.rows) && s.rows.length > 1);
        if (sheets.length === 0) {
          setFileError('That Excel File Has No Sheet With A Header Row And Player Rows');
          return;
        }
        if (sheets.length === 1) {
          loadRawImportText(xlsxSheetToCsvText(sheets[0].rows), `${file.name} (${sheets[0].name})`);
          return;
        }
        setXlsxSheets(sheets);
        setXlsxFileName(file.name);
        return;
      }
      if (lower.endsWith('.xls')) {
        setFileError('Older .XLS Files Cannot Be Read. In Excel, Choose Save As And Pick .XLSX Or .CSV.');
        return;
      }
      const text = String(await readFileAs(file, 'text') || '');
      if (lower.endsWith('.vcf') || /^\s*BEGIN:VCARD/i.test(text)) {
        const { parseVcf, xlsxSheetToCsvText } = await import('../../src/lib/commander/memberImportReaders');
        const cards = parseVcf(text);
        if (!cards.rows.length) {
          setFileError('No Contacts With Names Were Found In That Contact File');
          return;
        }
        loadRawImportText(xlsxSheetToCsvText([cards.headers, ...cards.rows]), file.name);
        return;
      }
      loadRawImportText(text, file.name);
    } catch (err) {
      setFileError(err?.message && /^[A-Z]/.test(err.message) ? err.message : 'Could Not Read Selected File');
    }
  };

  const pickXlsxSheet = async (sheet) => {
    setXlsxSheets(null);
    const { xlsxSheetToCsvText } = await import('../../src/lib/commander/memberImportReaders');
    loadRawImportText(xlsxSheetToCsvText(sheet.rows), `${xlsxFileName} (${sheet.name})`);
  };

  const handleLoadPastedSpreadsheet = async () => {
    if (!pasteText.trim()) {
      setFileError('Paste Header And Player Rows From Your Spreadsheet First');
      return;
    }
    setPasteNotice('');
    const { looksLikeDelimitedTable, parseRosterText, xlsxSheetToCsvText } = await import('../../src/lib/commander/memberImportReaders');
    if (!looksLikeDelimitedTable(pasteText)) {
      // A group-chat RSVP list or a plain list of names and numbers.
      const roster = parseRosterText(pasteText);
      if (!roster.rows.length) {
        setFileError('No Player Names Were Found In The Pasted Text');
        return;
      }
      setPasteNotice(`Read ${roster.rows.length} Players From A Player List${roster.skippedLines ? ` (${roster.skippedLines} Lines Skipped)` : ''}`);
      loadRawImportText(xlsxSheetToCsvText([roster.headers, ...roster.rows]), 'pasted-player-list.csv');
      return;
    }
    loadRawImportText(pasteText, 'pasted-spreadsheet.csv');
  };

  const handleRosterPhoto = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || ocrBusy) return;
    setOcrBusy(true);
    setFileError('');
    try {
      if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
        clearOcrPreview();
        const nextUrl = URL.createObjectURL(file);
        ocrPreviewUrlRef.current = nextUrl;
        setOcrPreviewUrl(nextUrl);
      }
      const { readRosterPhoto } = await import('../../src/lib/commander/rosterPhotoOcr');
      const out = await readRosterPhoto(file);
      if (!out.ok) {
        setFileError(out.error);
        return;
      }
      setShowPasteBox(true);
      setPasteText(out.text);
      setPasteNotice('Check The Names And Numbers Read From The Photo, Fix Any Mistakes, Then Tap Load Pasted Rows');
    } catch {
      setFileError('Could Not Read That Photo On This Device');
    } finally {
      setOcrBusy(false);
    }
  };

  const handlePickSecondaryFile = async (file) => {
    if (!file) return;
    setFileError('');
    try {
      const lower = String(file.name || '').toLowerCase();
      let parsed;
      if (lower.endsWith('.xlsx')) {
        const [{ readXlsxWorkbook, xlsxSheetToCsvText }, buffer] = await Promise.all([
          import('../../src/lib/commander/memberImportReaders'),
          readFileAs(file, 'buffer'),
        ]);
        const wb = await readXlsxWorkbook(buffer);
        const sheet = (wb.sheets || []).find((s) => Array.isArray(s.rows) && s.rows.length > 1);
        if (!sheet) {
          setFileError('That Second Excel File Has No Data Sheet');
          return;
        }
        parsed = parseCSV(xlsxSheetToCsvText(sheet.rows));
      } else {
        const txt = String(await readFileAs(file, 'text') || '');
        parsed = parseCSV(txt);
      }
      if (!parsed.headers.length || !parsed.rows.length) {
        setFileError('Second File Needs A Header Row And At Least One Data Row');
        return;
      }
      setSecondaryTable({ fileName: file.name, headers: parsed.headers, rows: parsed.rows });
      setJoinStats(null);
    } catch {
      setFileError('Could Not Read Second File');
    }
  };

  const handleApplyMultiFileJoin = ({ primaryKeyCol, secondaryKeyCol, keyType }) => {
    if (!secondaryTable) return;
    const joined = joinRosterTables(csvData, secondaryTable, { primaryKeyCol, secondaryKeyCol, keyType });
    setCsvData({ headers: joined.headers, rows: joined.rows });
    setJoinStats(joined.stats);
    setSecondaryTable(null);
    // Auto-map newly joined columns without overwriting existing column choices
    setMapping((prev) => {
      const next = { ...prev };
      const used = new Set(Object.values(next).filter(Boolean));
      joined.headers.forEach((h, idx) => {
        if (!next[idx]) {
          const guess = guessMapping(h);
          if (guess && !used.has(guess)) {
            next[idx] = guess;
            used.add(guess);
          }
        }
      });
      return next;
    });
  };

  const handleSaveTdtTemplate = async () => {
    if (!tdtPreview || tdtSaving || !venueId) return;
    setTdtSaving(true);
    setFileError('');
    try {
      const res = await commanderFetch('/api/commander/tournaments/templates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'import_structure',
          venue_id: venueId,
          name: tdtPreview.tournamentName || 'Imported Tournament Structure',
          starting_chips: tdtPreview.startingChips || 20000,
          raw_structure: JSON.stringify(tdtPreview.blindStructure),
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        setFileError(extractErrText(json, `Could Not Save Tournament Template (${res.status})`));
        return;
      }
      const savedTpl = apiData(json)?.template;
      setTdtSavedName(savedTpl?.name || tdtPreview.tournamentName || 'Imported Tournament Structure');
    } catch {
      setFileError('Could Not Save Tournament Structure Template');
    } finally {
      setTdtSaving(false);
    }
  };

  const handleFileInput = (e) => {
    const file = e.target.files?.[0];
    if (file) processFile(file);
    e.target.value = '';
  };

  const handleDragOver = (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!dragging) setDragging(true);
  };

  const handleDragLeave = (e) => {
    e.preventDefault();
    e.stopPropagation();
    setDragging(false);
  };

  const handleDrop = (e) => {
    e.preventDefault();
    e.stopPropagation();
    setDragging(false);
    const file = e.dataTransfer?.files?.[0];
    if (file) processFile(file);
  };

  const downloadSampleCSV = () => {
    const isHomeOrCharityTemplate = vendorPreset === 'home_charity_roster' || (tierKnown && currentTier === 'home_game');
    const headers = isHomeOrCharityTemplate
      ? ['First Name', 'Last Name', 'Phone', 'Email', 'Member Number', 'Notes']
      : [
        'First Name', 'Last Name', 'Phone', 'Email', 'Member Number',
        'Membership Tier', 'Membership Expires', 'Account Status', 'DOB', 'Time Balance', 'Comp Balance', 'Starting Reward Points',
        'Address', 'City', 'State', 'ZIP', 'Notes',
      ];
    const sample1 = isHomeOrCharityTemplate
      ? ['Jordan', 'Taylor', '555-234-5678', 'jordan.taylor@example.com', 'HG-1001', 'Friday Regular']
      : [
        'Jordan', 'Taylor', '555-234-5678', 'jordan.taylor@example.com', 'CLUB-10001',
        'monthly', '2027-01-31', 'active', '1988-05-14', '120', '25.00', '150',
        '100 Main St', 'Austin', 'TX', '78701', 'VIP Regular',
      ];
    const sample2 = isHomeOrCharityTemplate
      ? ['Morgan', 'Reed', '555-987-6543', 'morgan.reed@example.com', 'HG-1002', 'Prefers NLH Tournaments']
      : [
        'Morgan', 'Reed', '555-987-6543', 'morgan.reed@example.com', 'CLUB-10002',
        'yearly', '2027-12-31', 'active', '1991-11-02', '60', '10.50', '500',
        '200 Oak Ave', 'Dallas', 'TX', '75201', 'Prefers 2/5 NLH',
      ];
    const csv = [headers, sample1, sample2].map((r) => r.map(csvEscape).join(',')).join('\r\n');
    const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'commander-member-import-sample.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const mappedFields = Object.values(mapping || {}).filter(Boolean);
  const hasRequired = REQUIRED_FIELDS.every((f) => mappedFields.includes(f)) || mappedFields.includes('full_name');
  const canOpenSwitchover = !tierKnown || canAccessRoute(currentTier, '/commander/switchover');

  const { validRows, sourceRows, invalidCount, invalidRows, mappedRows } = useMemo(() => {
    const mapped = csvData.rows.map((row, rowIdx) => {
      const obj = {};
      Object.entries(mapping || {}).forEach(([colIdx, field]) => {
        const val = row[parseInt(colIdx, 10)];
        if (field && val !== undefined && val !== '') {
          obj[field] = val;
        }
      });
      // Fixes typed into the Step 3 fix panel (keyed by 1-based file row).
      const edits = rowEdits[rowIdx + 1];
      if (edits) {
        for (const [k, v] of Object.entries(edits)) {
          if (String(v).trim() === '') delete obj[k];
          else obj[k] = v;
        }
      }
      if ((!obj.first_name || !obj.last_name) && obj.full_name) {
        const split = splitFullNamePair(obj.full_name);
        if (!obj.first_name && split.first_name) obj.first_name = split.first_name;
        if (!obj.last_name && split.last_name) obj.last_name = split.last_name;
      }
      return obj;
    });
    const remapped = applyTierRemap(mapped, tierRemap);
    const valid = [];
    const srcRows = [];
    // A row without a first or last name is not sent, but it is reported as
    // skipped with its reason; it used to vanish from the results (QA 2026-12-07).
    const invalid = [];
    remapped.forEach((r, idx) => {
      if (excludedRows.has(idx + 1)) {
        invalid.push({
          row: idx + 1,
          name: `${r.first_name || ''} ${r.last_name || ''}`.trim() || `Row ${idx + 1}`,
          reason: 'Skipped: Possible Existing Member',
          raw: r,
          manual: true,
        });
        return;
      }
      if (r.first_name && r.last_name) {
        const mergeTargetId = mergeTargets[idx + 1];
        valid.push(mergeTargetId ? { ...r, merge_into_member_id: mergeTargetId } : r);
        srcRows.push(idx + 1);
        return;
      }
      invalid.push({
        row: idx + 1,
        name: `${r.first_name || ''} ${r.last_name || ''}`.trim() || r.full_name || `Row ${idx + 1}`,
        reason: `Skipped: ${!r.first_name && !r.last_name ? 'First And Last Name Are' : (!r.first_name ? 'First Name Is' : 'Last Name Is')} Missing`,
        raw: r,
      });
    });
    return { validRows: valid, sourceRows: srcRows, invalidCount: invalid.length, invalidRows: invalid, mappedRows: remapped };
  }, [csvData.rows, mapping, rowEdits, tierRemap, excludedRows, mergeTargets]);

  // Saved column mappings and cross-device staged approval jobs for this club.
  const loadStagedJobs = async (vid = venueId) => {
    if (!vid) return;
    try {
      const res = await commanderFetch(`/api/commander/members/import-jobs?venue_id=${encodeURIComponent(vid)}`);
      const json = await readJson(res);
      if (res.ok && json?.success) {
        setStagedJobs(asArray(apiData(json)?.jobs));
      }
    } catch { /* non-fatal */ }
  };

  useEffect(() => {
    if (!authReady || !venueId) return undefined;
    let cancelled = false;
    commanderFetch(`/api/commander/members/import-settings?venue_id=${encodeURIComponent(venueId)}`)
      .then(async (res) => ({ res, json: await readJson(res) }))
      .then(({ res, json }) => {
        if (cancelled || !res.ok || !json?.success) return;
        setSavedTemplates(asArray(apiData(json)?.mapping_templates));
      })
      .catch(() => {});
    loadStagedJobs(venueId);
    return () => { cancelled = true; };
  }, [authReady, venueId]);

  const saveMappingTemplate = async () => {
    const name = templateName.trim();
    if (!name || !venueId) return;
    setTemplateMsg(null);
    try {
      const res = await commanderFetch('/api/commander/members/import-settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          template_action: 'save',
          template: { name, signature: headerSignature(csvData.headers), mapping: mappingToSaved(csvData.headers, mapping), preset: vendorPreset },
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        setTemplateMsg({ ok: false, text: extractErrText(json, `Could Not Save Mapping (${res.status})`) });
        return;
      }
      setSavedTemplates(asArray(apiData(json)?.mapping_templates));
      setAppliedTemplateName(name);
      setTemplateMsg({ ok: true, text: `Saved As "${name}". Files With These Same Columns Will Map Themselves.` });
      setTemplateName('');
    } catch {
      setTemplateMsg({ ok: false, text: 'Could Not Save Mapping' });
    }
  };

  const deleteMappingTemplate = async (name) => {
    try {
      const res = await commanderFetch('/api/commander/members/import-settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId, template_action: 'delete', name }),
      });
      const json = await readJson(res);
      if (res.ok && json?.success) setSavedTemplates(asArray(apiData(json)?.mapping_templates));
      else setTemplateMsg({ ok: false, text: extractErrText(json, 'Could Not Delete Mapping') });
    } catch {
      setTemplateMsg({ ok: false, text: 'Could Not Delete Mapping' });
    }
  };

  const sourceRowOf = (serverRow) => (
    serverRow != null && sourceRows[serverRow - 1] != null ? sourceRows[serverRow - 1] : (serverRow ?? '--')
  );

  // Run server-side dry-run preview across all chunks whenever entering Step 3 or switching dedupMode
  useEffect(() => {
    if (step !== 3 || !venueId || validRows.length === 0) return undefined;
    let cancelled = false;
    const runPreview = async () => {
      setDryRunLoading(true);
      setDryRunError('');
      try {
        const totalChunks = Math.ceil(validRows.length / BATCH_SIZE);
    const importStartedAt = Date.now();
    setChunkStatus({ current: 1, total: totalChunks, etaSeconds: estimateImportDurationSeconds(validRows.length, BATCH_SIZE) });
        let would_import = 0;
        let would_update = 0;
        let would_skip = 0;
        let invalid = 0;
        let opening_balance_rows = 0;
        let total_opening_comp_dollars = 0;
        let total_opening_time_minutes = 0;
        let requires_dual_custody = false;
        let self_excluded_count = 0;
        let banned_count = 0;
        let owner_approval_required = false;
        let screening_unavailable = false;
        let priorSeen = { names: [], emails: [], numbers: [], phones: [], qr_codes: [], matched_existing_ids: [] };
        const duplicates = [];
        const errors = [];
        const unknownTierMap = new Map();
        const possibleDuplicates = [];
        const screeningFlags = [];
        const notices = [];
        const updateDiffs = [];
        const expiredIds = [];
        const underage = [];
        let minAge = 18;
        let missingFromFile = null;
        const toSource = (r) => (r != null && sourceRows[r - 1] != null ? sourceRows[r - 1] : r);

        for (let c = 0; c < totalChunks; c++) {
          const start = c * BATCH_SIZE;
          const sampleChunk = validRows.slice(start, start + BATCH_SIZE);
          const res = await commanderFetch('/api/commander/members/import', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              venue_id: venueId,
              rows: sampleChunk,
              on_duplicate: dedupMode,
              dry_run: true,
              row_offset: start,
              require_fresh_waiver: requireFreshWaiver,
              suspend_expired_ids: suspendExpiredIds,
              ...(syncMissingEnabled && c === totalChunks - 1 ? { sync_missing_action: 'expire' } : {}),
              ...(c > 0 ? { prior_seen: priorSeen } : {}),
            }),
          });
          const json = await readJson(res);
          if (cancelled) return;
          if (!res.ok || !json?.success) {
            setDryRunError(extractErrText(json, `Preview Failed (${res.status})`));
            setDryRunData(null);
            return;
          }
          const chunkData = apiData(json);
          would_import += Number(chunkData.would_import || 0);
          would_update += Number(chunkData.would_update || 0);
          would_skip += Number(chunkData.would_skip || 0);
          invalid += Number(chunkData.invalid || 0);
          opening_balance_rows += Number(chunkData.opening_balance_rows || 0);
          total_opening_comp_dollars = Math.round((total_opening_comp_dollars + Number(chunkData.total_opening_comp_dollars || 0)) * 100) / 100;
          total_opening_time_minutes += Number(chunkData.total_opening_time_minutes || 0);
          if (chunkData.requires_dual_custody) requires_dual_custody = true;
          self_excluded_count += Number(chunkData.self_excluded_count || 0);
          banned_count += Number(chunkData.banned_count || 0);
          if (chunkData.owner_approval_required) owner_approval_required = true;
          if (chunkData.screening_unavailable) screening_unavailable = true;
          for (const t of asArray(chunkData.unknown_tiers)) {
            const prev = unknownTierMap.get(t.key) || { key: t.key, label: t.label, count: 0 };
            prev.count += Number(t.count || 0);
            unknownTierMap.set(t.key, prev);
          }
          for (const d of asArray(chunkData.possible_duplicates)) possibleDuplicates.push({ ...d, row: toSource(d.row) });
          for (const f of asArray(chunkData.screening_flags)) screeningFlags.push({ ...f, row: toSource(f.row) });
          for (const n of asArray(chunkData.notices)) notices.push({ ...n, row: toSource(n.row) });
          for (const u of asArray(chunkData.update_diffs)) {
            if (updateDiffs.length < 200) updateDiffs.push({ ...u, row: toSource(u.row) });
          }
          if (chunkData.compliance_flags) {
            if (chunkData.compliance_flags.min_age) minAge = chunkData.compliance_flags.min_age;
            for (const ex of asArray(chunkData.compliance_flags.expired_ids)) expiredIds.push({ ...ex, row: toSource(ex.row) });
            for (const ua of asArray(chunkData.compliance_flags.underage)) underage.push({ ...ua, row: toSource(ua.row) });
          }
          if (chunkData.missing_from_file) missingFromFile = chunkData.missing_from_file;
          if (chunkData.seen_keys && typeof chunkData.seen_keys === 'object') {
            priorSeen = chunkData.seen_keys;
          }
          for (const dup of asArray(chunkData.duplicates)) {
            if (duplicates.length < 50) duplicates.push(dup);
          }
          for (const errItem of asArray(chunkData.errors)) {
            errors.push({ ...errItem, row: toSource(errItem.row) });
          }
        }
        if (!cancelled) {
          setDryRunData({
            dry_run: true,
            would_import,
            would_update,
            would_skip,
            invalid,
            opening_balance_rows,
            total_opening_comp_dollars,
            total_opening_time_minutes,
            requires_dual_custody,
            self_excluded_count,
            banned_count,
            owner_approval_required,
            screening_unavailable,
            unknown_tiers: [...unknownTierMap.values()],
            possible_duplicates: possibleDuplicates,
            update_diffs: updateDiffs,
            compliance_flags: { min_age: minAge, expired_ids: expiredIds, underage },
            missing_from_file: missingFromFile,
            screening_flags: screeningFlags,
            notices,
            duplicates,
            errors,
          });
        }
      } catch {
        if (!cancelled) setDryRunError('Could Not Run Pre-Import Duplicate Check');
      } finally {
        if (!cancelled) setDryRunLoading(false);
      }
    };
    runPreview();
    return () => { cancelled = true; };
  }, [step, venueId, validRows, dedupMode, requireFreshWaiver, suspendExpiredIds, syncMissingEnabled]);

  const needsDualCustodyPin = Boolean(dryRunData?.requires_dual_custody || dualCustodyPromptError);
  const screeningNeedsAck = asArray(dryRunData?.screening_flags).length > 0;
  const unmappedTierCount = asArray(dryRunData?.unknown_tiers).filter((t) => !tierRemap[t.key]).length;
  const missingNameCount = invalidRows.filter((r) => !r.manual).length;
  const failedRowsForFix = useMemo(() => {
    const list = [];
    const seen = new Set();
    const mappedFieldList = Object.values(mapping || {}).filter(Boolean);
    const add = (row, reason) => {
      const src = Number(row);
      if (!Number.isInteger(src) || src < 1 || seen.has(src)) return;
      seen.add(src);
      list.push({ row: src, reason, values: mappedRows[src - 1] || {}, fields: mappedFieldList });
    };
    for (const r of invalidRows) if (!r.manual) add(r.row, r.reason);
    for (const e of asArray(dryRunData?.errors)) add(e.row, e.reason);
    return list;
  }, [invalidRows, dryRunData, mappedRows, mapping]);
  const applyRowFixes = (drafts) => {
    setRowEdits((prev) => {
      const next = { ...prev };
      for (const [row, fields] of Object.entries(drafts)) next[row] = { ...(next[row] || {}), ...fields };
      return next;
    });
  };
  const toggleExcludedRow = (row) => {
    setExcludedRows((prev) => {
      const next = new Set(prev);
      if (next.has(row)) next.delete(row); else next.add(row);
      return next;
    });
  };
  const toggleMergeTarget = (row, memberId) => {
    setMergeTargets((prev) => {
      const next = { ...prev };
      if (!memberId) delete next[row];
      else next[row] = memberId;
      return next;
    });
    if (memberId) {
      setExcludedRows((prev) => {
        if (!prev.has(row)) return prev;
        const next = new Set(prev);
        next.delete(row);
        return next;
      });
    }
  };
  const cleanApproverPin = approverPin.trim();
  const approvedJobCoversOpening = Boolean(
    selectedApprovedJob
    && selectedApprovedJob.status === 'approved'
    && activeFileSha
    && String(selectedApprovedJob.file_sha256 || '').toLowerCase() === activeFileSha.toLowerCase()
    && Number(selectedApprovedJob.opening_comp_dollars || 0) >= Number(dryRunData?.total_opening_comp_dollars || 0)
    && Number(selectedApprovedJob.opening_time_minutes || 0) >= Number(dryRunData?.total_opening_time_minutes || 0)
  );
  const dualCustodyPinReady = !needsDualCustodyPin || approvedJobCoversOpening || /^\d{4,6}$/.test(cleanApproverPin);

  // Resume support: a stopped import of the same rows can pick up where it left off.
  const computeResumeKey = async () => {
    const rowsHash = await sha256Hex(JSON.stringify(validRows));
    if (rowsHash) setActiveFileSha(rowsHash);
    if (!rowsHash || !venueId) return null;
    return resumeKey(venueId, rowsHash, headerSignature(csvData.headers), `${dedupMode}:${trainingMode ? 'train' : 'live'}`);
  };

  const handleDownloadPreFlightSummary = () => {
    if (!dryRunData) return;
    const csv = buildPreFlightSummaryCsv({
      fileName: fileName || 'member-roster.csv',
      mode: dedupMode,
      totalRows: csvData.rows.length,
      validRows: validRows.length,
      errors: [...invalidRows, ...asArray(dryRunData.errors)],
      unknownTiers: dryRunData.unknown_tiers,
      nearDuplicates: dryRunData.possible_duplicates,
      screeningFlags: dryRunData.screening_flags,
      complianceFlags: dryRunData.compliance_flags,
      missingFromFile: dryRunData.missing_from_file,
      openingCompTotal: dryRunData.total_opening_comp_dollars || 0,
      openingTimeMinutesTotal: dryRunData.total_opening_time_minutes || 0,
    });
    const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `member-import-preflight-${businessDateKey()}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleExpireMissing = async () => {
    const ids = asArray(dryRunData?.missing_from_file?.member_ids);
    if (!venueId || ids.length === 0 || syncMissingBusy) return;
    setSyncMissingBusy(true);
    setSyncMissingResult('');
    try {
      const res = await commanderFetch('/api/commander/members/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'expire_missing',
          member_ids: ids,
          ...(syncMissingPin.trim() ? { approver_pin: syncMissingPin.trim() } : {}),
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        setSyncMissingResult(extractErrText(json, `Could Not Expire Missing Members (${res.status})`));
        return;
      }
      const d = apiData(json) || {};
      setSyncMissingResult(`Marked ${d.expired_count || 0} Missing Members Expired`);
      setSyncMissingPin('');
      broadcastChange('members');
    } catch {
      setSyncMissingResult('Could Not Expire Missing Members');
    } finally {
      setSyncMissingBusy(false);
    }
  };

  useEffect(() => {
    setSelectedApprovedJob(null);
  }, [validRows]);

  const handleStageForOwner = async () => {
    if (!venueId || !dryRunData || stagingJob) return;
    setStagingJob(true);
    setStagedJobMsg('');
    try {
      // FA-15: Always compute fresh SHA-256 of current validRows (never reuse stale activeFileSha).
      const digest = await sha256Hex(JSON.stringify(validRows));
      if (digest) setActiveFileSha(digest);
      const res = await commanderFetch('/api/commander/members/import-jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          file_name: fileName || 'Member Roster',
          file_sha256: digest,
          header_signature: headerSignature(csvData.headers),
          mode: dedupMode,
          total_rows: csvData.rows.length,
          valid_rows: validRows.length,
          would_import: dryRunData.would_import || 0,
          would_update: dryRunData.would_update || 0,
          opening_comp_dollars: dryRunData.total_opening_comp_dollars || 0,
          opening_time_minutes: dryRunData.total_opening_time_minutes || 0,
          screening_flag_count: asArray(dryRunData.screening_flags).length,
          expired_id_count: asArray(dryRunData.compliance_flags?.expired_ids).length,
          underage_count: asArray(dryRunData.compliance_flags?.underage).length,
          missing_sync_count: Number(dryRunData.missing_from_file?.count || 0),
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        setStagedJobMsg(extractErrText(json, `Could Not Stage Import (${res.status})`));
        return;
      }
      setStagedJobs(asArray(apiData(json)?.jobs));
      setStagedJobMsg('Import Staged For Owner Approval. The Owner Can Approve From Any Device.');
    } catch {
      setStagedJobMsg('Could Not Stage Import');
    } finally {
      setStagingJob(false);
    }
  };

  const handleApproveStagedJob = async (jobId, pin) => {
    if (!venueId || !jobId) return;
    setBusyStagedJobId(jobId);
    setStagedJobMsg('');
    try {
      const res = await commanderFetch('/api/commander/members/import-jobs', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId, job_id: jobId, action: 'approve', approver_pin: String(pin || '').trim() }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        setStagedJobMsg(extractErrText(json, `Could Not Approve Staged Job (${res.status})`));
        return;
      }
      const d = apiData(json) || {};
      setStagedJobs(asArray(d.jobs));
      if (d.job && activeFileSha && String(d.job.file_sha256 || '').toLowerCase() === activeFileSha.toLowerCase()) {
        setSelectedApprovedJob(d.job);
      }
      setStagedJobMsg('Staged Import Approved.');
    } catch {
      setStagedJobMsg('Could Not Approve Staged Job');
    } finally {
      setBusyStagedJobId('');
    }
  };

  const handleRejectStagedJob = async (jobId) => {
    if (!venueId || !jobId) return;
    setBusyStagedJobId(jobId);
    setStagedJobMsg('');
    try {
      const res = await commanderFetch('/api/commander/members/import-jobs', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId, job_id: jobId, action: 'reject' }),
      });
      const json = await readJson(res);
      if (res.ok && json?.success) {
        setStagedJobs(asArray(apiData(json)?.jobs));
        setStagedJobMsg('Staged Import Rejected.');
      }
    } finally {
      setBusyStagedJobId('');
    }
  };

  const handleCancelStagedJob = async (jobId) => {
    if (!venueId || !jobId) return;
    setBusyStagedJobId(jobId);
    try {
      const res = await commanderFetch('/api/commander/members/import-jobs', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId, job_id: jobId, action: 'cancel' }),
      });
      const json = await readJson(res);
      if (res.ok && json?.success) setStagedJobs(asArray(apiData(json)?.jobs));
    } finally {
      setBusyStagedJobId('');
    }
  };

  useEffect(() => {
    if (step !== 3 || validRows.length === 0 || typeof window === 'undefined') return undefined;
    let cancelled = false;
    computeResumeKey().then((key) => {
      if (cancelled || !key) return;
      const state = loadResumeState(window.localStorage, key);
      setResumeInfo(state && state.completedChunks.length > 0 ? { key, state } : null);
    });
    return () => { cancelled = true; };
  }, [step, validRows, dedupMode, trainingMode]);

  const startImport = async ({ resume = false } = {}) => {
    if (!venueId || validRows.length === 0 || importing) return;
    if (needsDualCustodyPin && !approvedJobCoversOpening && !/^\d{4,6}$/.test(cleanApproverPin)) {
      setDualCustodyPromptError('Enter A Valid 4-6 Digit Second Manager Or Owner PIN To Import Opening Balances');
      return;
    }
    if (screeningNeedsAck && !screeningAck) return;
    setDualCustodyPromptError('');
    setStep(4);
    setImporting(true);
    setProgress(0);
    setCreatedMembers([]);
    setImportNotices([]);
    setLinkSummary('');

    const storage = typeof window !== 'undefined' ? window.localStorage : null;
    const currentFileSha = await sha256Hex(JSON.stringify(validRows));
    if (currentFileSha) setActiveFileSha(currentFileSha);
    const key = currentFileSha && venueId
      ? resumeKey(venueId, currentFileSha, headerSignature(csvData.headers), `${dedupMode}:${trainingMode ? 'train' : 'live'}`)
      : null;
    const previous = resume && key ? loadResumeState(storage, key) : null;
    const sessionId = previous?.sessionId || makeImportSessionKey(venueId);
    const completed = new Set(previous?.completedChunks || []);
    const totals = previous?.totals || {
      imported: 0, updated: 0, skipped: 0, rewardPointsImported: 0, compLogsCreated: 0, selfExclusionsCreated: 0, homeGroupSynced: 0, relationshipsLinked: 0,
    };
    const allErrors = [...invalidRows, ...(previous?.errors || [])];
    const allNotices = [...(previous?.notices || [])];
    const created = [];
    const pendingLinks = [...(previous?.pendingLinks || [])];
    const batchName = trainingMode ? (trainingBatchName.trim() || `member-import-training-${todayCompact()}`) : '';

    const totalChunks = Math.ceil(validRows.length / BATCH_SIZE);
    const importStartedAt = Date.now();
    setChunkStatus({ current: 1, total: totalChunks, etaSeconds: estimateImportDurationSeconds(validRows.length, BATCH_SIZE) });
    const persist = () => {
      if (!key) return;
      saveResumeState(storage, key, {
        sessionId,
        completedChunks: [...completed],
        totals,
        errors: allErrors.filter((e) => !invalidRows.includes(e)).slice(0, 500),
        notices: allNotices.slice(0, 200),
        pendingLinks: pendingLinks.slice(0, 2000),
      });
    };

    let interrupted = false;
    for (let c = 0; c < totalChunks; c++) {
      if (completed.has(c)) {
        setProgress(Math.round(((c + 1) / totalChunks) * 100));
        continue;
      }
      const start = c * BATCH_SIZE;
      const chunk = validRows.slice(start, start + BATCH_SIZE);

      try {
        const res = await commanderFetch('/api/commander/members/import', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            // The same key on every retry of this chunk: a chunk whose answer was
            // lost is replayed by the server instead of imported twice.
            'Idempotency-Key': chunkIdempotencyKey(sessionId, c),
          },
          body: JSON.stringify({
            venue_id: venueId,
            rows: chunk,
            on_duplicate: dedupMode,
            dry_run: false,
            row_offset: start,
            import_session_id: sessionId,
            file_name: fileName,
            require_fresh_waiver: requireFreshWaiver,
            suspend_expired_ids: suspendExpiredIds,
            acknowledge_screening: screeningAck,
            ...(approvedJobCoversOpening && selectedApprovedJob ? { staged_job_id: selectedApprovedJob.job_id, file_sha256: currentFileSha || activeFileSha } : {}),
            ...(batchName ? { training_batch: batchName } : {}),
            ...(cleanApproverPin ? { approver_pin: cleanApproverPin } : {}),
            ...(syncHomeGroup && selectedHomeGroupId
              ? { sync_home_group: true, home_group_id: selectedHomeGroupId }
              : { sync_home_group: false }),
          }),
        });
        const json = await readJson(res);
        if (res.status >= 500 || (res.ok && !json?.success)) throw new Error('Unconfirmed Batch');

        if (res.status === 403 && completed.size === 0 && (
          json?.code === 'MANAGER_APPROVAL_REQUIRED'
          || json?.code === 'OWNER_APPROVAL_REQUIRED'
          || /Second Distinct Manager|Manager Or Owner PIN Required|Owner PIN/i.test(extractErrText(json, ''))
        )) {
          setDualCustodyPromptError(extractErrText(json, 'A Valid Second Manager Or Owner PIN Is Required'));
          setImporting(false);
          setStep(3);
          return;
        }
        if (res.status === 409 && json?.code === 'SCREENING_REVIEW_REQUIRED' && completed.size === 0) {
          setScreeningAck(false);
          setDryRunError(extractErrText(json, 'Review The Compliance Screening Flags Before Importing'));
          setImporting(false);
          setStep(3);
          return;
        }

        if (!res.ok || !json?.success) {
          const reason = extractErrText(json, `Batch Failed (${res.status})`);
          for (let i = 0; i < chunk.length; i++) {
            const r = chunk[i];
            allErrors.push({
              row: sourceRows[start + i],
              name: `${r.first_name || ''} ${r.last_name || ''}`.trim() || `Row ${sourceRows[start + i]}`,
              reason,
              raw: r,
            });
          }
        } else {
          const payload = apiData(json);
          totals.imported += Number(payload.imported || 0);
          totals.updated += Number(payload.updated || 0);
          totals.skipped += Number(payload.skipped || 0);
          totals.rewardPointsImported += Number(payload.reward_points_imported || 0);
          totals.compLogsCreated += Number(payload.comp_log_entries_created || 0);
          totals.selfExclusionsCreated += Number(payload.self_exclusion_rows_created || 0);
          totals.homeGroupSynced += Number(payload.home_group_synced || 0);
          totals.relationshipsLinked += Number(payload.relationships_linked || 0);
          for (const m of asArray(payload.created_members)) created.push(m);
          for (const e of asArray(payload.errors)) {
            const src = sourceRowOf(e.row);
            allErrors.push({ ...e, row: src, name: e.name || `${mappedRows[src - 1]?.first_name || ''} ${mappedRows[src - 1]?.last_name || ''}`.trim() });
          }
          for (const n of asArray(payload.notices)) allNotices.push({ ...n, row: sourceRowOf(n.row) });
          for (const p of asArray(payload.pending_links)) {
            const src = sourceRowOf(p.row);
            const r = mappedRows[src - 1] || {};
            pendingLinks.push({ row: src, member_id: p.member_id, household_primary: r.household_primary || '', referred_by: r.referred_by || '' });
          }
        }
        completed.add(c);
        persist();
      } catch {
        for (let i = start; i < validRows.length; i++) {
          const r = validRows[i];
          allErrors.push({
            row: sourceRows[i],
            name: `${r.first_name} ${r.last_name}`,
            reason: i < start + chunk.length
              ? 'Import Outcome Unknown. Tap Resume Import To Re-Check This Batch Safely.'
              : 'Not Submitted After Interrupted Batch',
            raw: r,
          });
        }
        interrupted = true;
        break;
      }

      const doneChunks = c + 1;
      const elapsedSec = Math.max(1, (Date.now() - importStartedAt) / 1000);
      const remainingChunks = Math.max(0, totalChunks - doneChunks);
      const etaSeconds = remainingChunks > 0 ? Math.max(1, Math.round((elapsedSec / doneChunks) * remainingChunks)) : 0;
      setChunkStatus({ current: Math.min(totalChunks, doneChunks + 1), total: totalChunks, etaSeconds });
      setProgress(Math.round((doneChunks / totalChunks) * 100));
    }

    // Household and referral links that pointed at a member from a later chunk.
    if (!interrupted && pendingLinks.length > 0) {
      try {
        let linked = 0;
        for (let i = 0; i < pendingLinks.length; i += BATCH_SIZE) {
          const res = await commanderFetch('/api/commander/members/import', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ venue_id: venueId, action: 'link_relationships', links: pendingLinks.slice(i, i + BATCH_SIZE) }),
          });
          const json = await readJson(res);
          if (res.ok && json?.success) {
            const d = apiData(json) || {};
            linked += Number(d.relationships_linked || 0);
            for (const n of asArray(d.notices)) allNotices.push(n);
            for (const e of asArray(d.errors)) allErrors.push(e);
          } else {
            allNotices.push({ row: null, reason: extractErrText(json, 'Some Household Or Referral Links Could Not Be Recorded') });
          }
        }
        totals.relationshipsLinked += linked;
      } catch {
        allNotices.push({ row: null, reason: 'Some Household Or Referral Links Could Not Be Recorded' });
      }
    }
    if (totals.relationshipsLinked > 0) setLinkSummary(`${totals.relationshipsLinked} Household Or Referral Links Recorded`);

    if (!interrupted && key) clearResumeState(storage, key);
    setResumeInfo(interrupted && key ? { key, state: loadResumeState(storage, key) } : null);

    setResults({
      imported: totals.imported,
      updated: totals.updated,
      skipped: totals.skipped + invalidRows.length,
      reward_points_imported: totals.rewardPointsImported,
      comp_log_entries_created: totals.compLogsCreated,
      self_exclusion_rows_created: totals.selfExclusionsCreated,
      home_group_synced: totals.homeGroupSynced,
      training_batch: batchName || '',
      interrupted,
      errors: allErrors,
    });
    setLastSessionMeta({
      venueName: venueName || 'Club Commander Venue',
      sessionId,
      fileName: fileName || 'Member Roster',
      fileSha256: currentFileSha || activeFileSha || '',
      timestampIso: new Date().toISOString(),
      totalRows: csvData.rows.length,
      imported: totals.imported,
      updated: totals.updated,
      openingCompDollars: Number(dryRunData?.total_opening_comp_dollars || 0),
      openingTimeMinutes: Number(dryRunData?.total_opening_time_minutes || 0),
      importingManager: staffDisplayName || 'Manager',
      approverName: selectedApprovedJob?.approved_by_name || (cleanApproverPin ? 'Second Manager / Owner (PIN Verified)' : 'Self / Solo Owner'),
      approverRole: selectedApprovedJob?.approved_by_role || (cleanApproverPin ? 'approver' : 'owner'),
    });
    setCreatedMembers(created);
    setImportNotices(allNotices);
    setHistoryRefresh((n) => n + 1);
    setImporting(false);
    setStep(5);
    if (totals.imported > 0 || totals.updated > 0) broadcastChange('members');
  };

  const downloadErrorReportCSV = () => {
    if (!results.errors.length) return;
    // Every original column of each failed row, plus the reason: fix it and import the file again.
    const csv = buildErrorReportCsv(csvData.headers, csvData.rows, results.errors, csvEscape);
    const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `member-import-errors-${businessDateKey()}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleSelectVendorPreset = (presetId) => {
    setPresetTouched(true);
    setVendorPreset(presetId);
    if (csvData.headers.length > 0) {
      const autoMap = applyVendorPresetMapping(csvData.headers, presetId);
      csvData.headers.forEach((h, i) => {
        if (!autoMap[i]) {
          const guess = guessMapping(h);
          if (guess && !Object.values(autoMap).includes(guess)) autoMap[i] = guess;
        }
      });
      setMapping(autoMap);
    }
  };

  const resetWizard = () => {
    setStep(1);
    setCsvData({ headers: [], rows: [] });
    setMapping({});
    setFileName('');
    setFileError('');
    setPasteText('');
    setShowPasteBox(false);
    setTdtPreview(null);
    setTdtCopied(false);
    setTdtSavedName('');
    setSwitcherSummary(null);
    setDryRunData(null);
    setDryRunError('');
    setApproverPin('');
    setDualCustodyPromptError('');
    setProgress(0);
    setXlsxSheets(null);
    setXlsxFileName('');
    setPasteNotice('');
    setTierRemap({});
    setExcludedRows(new Set());
    setRowEdits({});
    setScreeningAck(false);
    setTrainingMode(false);
    setTrainingBatchName('');
    setRequireFreshWaiver(false);
    setResumeInfo(null);
    setCreatedMembers([]);
    setImportNotices([]);
    setLinkSummary('');
    setAppliedTemplateName('');
    setTemplateMsg(null);
    setFileSizeWarn('');
    clearOcrPreview();
    setSecondaryTable(null);
    setJoinStats(null);
    setMergeTargets({});
    setSuspendExpiredIds(false);
    setSyncMissingEnabled(false);
    setSyncMissingPin('');
    setSyncMissingResult('');
    setStagedJobMsg('');
    setSelectedApprovedJob(null);
    setActiveFileSha('');
    setChunkStatus({ current: 0, total: 0, etaSeconds: 0 });
    setLastSessionMeta(null);
    setResults({
      imported: 0,
      updated: 0,
      skipped: 0,
      reward_points_imported: 0,
      comp_log_entries_created: 0,
      self_exclusion_rows_created: 0,
      home_group_synced: 0,
      errors: [],
    });
  };

  const previewRows = validRows.slice(0, 5);

  return (
    <CommanderLayout title="Import Members" backHref="/commander/members">
      <>
        <SEOHead
          title="Commander - Member Import"
          description="Club Commander Poker Room Management Tool."
          noindex={true}
        />

        {!authReady ? (
          <div style={{ minHeight: '80vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#040D18' }}>
            <Loader2 className="w-8 h-8 text-[#F2F7FF] animate-spin" />
          </div>
        ) : !venueId ? (
          <div className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans p-6 flex items-center justify-center">
            <SatinPanel depth="raised" className="max-w-md w-full p-6 text-center space-y-3">
              <ShieldAlert className="w-10 h-10 text-[#EF4444] mx-auto" />
              <h2 className="text-lg font-bold text-[#F2F7FF]">Manager Or Owner Authority Required</h2>
              <p className="text-xs text-[#BDD0E2]">
                Bulk Member Import Requires An Active Owner, Manager, Or Administrator Session.
              </p>
              <SatinButton
                variant="primary"
                type="button"
                onClick={() => router.push('/commander/members')}
                className="min-h-[44px] px-5 py-2.5 text-sm font-semibold"
              >
                Return To Members
              </SatinButton>
            </SatinPanel>
          </div>
        ) : (
          <div className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans">
            {/* Header */}
            <PageBar
              title="Import Members"
              summary="Bring Your Existing Member List Into Commander In Five Steps: Upload Or Paste A Spreadsheet, Match Columns, Choose Duplicate Handling, Batch Import Without Rate Limits, And Download Any Error Report."
              status={`Step ${step} Of 5`}
              className="bg-[#0A1829] border-b border-[#445E77] px-4 py-1.5"
            >
              <div className="flex flex-wrap items-center gap-2">
                {canOpenSwitchover && (
                  <SatinButton
                    variant="primary"
                    type="button"
                    onClick={() => router.push('/commander/switchover')}
                    data-testid="open-competitor-switchover-btn"
                    className="min-h-[44px] inline-flex items-center gap-1.5 px-3 py-1.5 text-[#F2F7FF] rounded-lg text-xs font-semibold transition-colors"
                  >
                    <Sparkles className="w-3.5 h-3.5" /> 1-Click Room Switchover
                  </SatinButton>
                )}
                <SatinButton variant="secondary"
                  type="button"
                  onClick={downloadSampleCSV}
                  className="min-h-[44px] inline-flex items-center gap-1.5 px-3 py-1.5 hover:bg-[#1B3753] text-[#F2F7FF] rounded-lg text-xs font-semibold transition-colors"
                >
                  <Download className="w-3.5 h-3.5" /> Download Sample CSV
                </SatinButton>
              </div>
            </PageBar>

            <div className="p-4 max-w-xl mx-auto space-y-4 pb-12">
              {/* STEP 1: Upload Or Paste */}
              {step === 1 && (
                <>
                  {/* 10-Minute Migration Wizard — 1-Click Vendor CSV Preset Selector */}
                  <div className="bg-[#0A1829] border border-[#1054AE]/40 rounded-2xl p-4 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Sparkles className="w-4 h-4 text-[#F2F7FF] shrink-0" />
                        <h2 className="text-sm font-bold text-[#F2F7FF]">10-Minute Migration Wizard</h2>
                      </div>
                      <span className="text-xs font-semibold text-[#F2F7FF]">1-Click Column Auto-Map</span>
                    </div>
                    <p className="text-xs text-[#BDD0E2]">
                      Setting Up A New Club, Charity, Casino, Or Home Game? Pick Your Roster Format To Auto-Map Columns Instantly.
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {VENDOR_PRESET_LIST.map((preset) => {
                        const active = vendorPreset === preset.id;
                        return (
                          <SatinButton variant={active ? 'primary' : 'secondary'}
                            key={preset.id}
                            type="button"
                            onClick={() => handleSelectVendorPreset(preset.id)}
                            aria-pressed={active}
                            className={`p-3 rounded-xl border text-left transition-colors ${
                              active
                                ? 'border-[#1054AE] text-[#F2F7FF]'
                                : 'border-[#445E77] text-[#BDD0E2] hover:border-[#1054AE]'
                            }`}
                          >
                            <p className={`text-xs font-bold ${active ? 'text-[#FFFFFF]' : 'text-[#F2F7FF]'}`}>{preset.label}</p>
                            <p className={`text-xs mt-1 ${active ? 'text-[#EAF3FF]' : 'text-[#9FB3C8]'}`}>{preset.description}</p>
                          </SatinButton>
                        );
                      })}
                    </div>
                  </div>

                  <div
                    role="button"
                    tabIndex={0}
                    aria-label="Upload CSV File Dropzone"
                    onClick={() => fileRef.current?.click()}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') fileRef.current?.click(); }}
                    onDragOver={handleDragOver}
                    onDragLeave={handleDragLeave}
                    onDrop={handleDrop}
                    className={`border-2 border-dashed rounded-2xl p-10 text-center cursor-pointer transition-colors ${
                      dragging
                        ? 'border-[#1054AE] bg-[#0C55C0]/15'
                        : 'border-[#445E77] bg-[#0A1829]/40 hover:border-[#1054AE]'
                    }`}
                  >
                    <Upload className={`w-12 h-12 mx-auto mb-4 ${dragging ? 'text-[#F2F7FF]' : 'text-[#BDD0E2]'}`} />
                    <h2 className="text-xl font-bold text-white mb-2">
                      {dragging ? 'Drop File Here' : 'Upload A Spreadsheet Or Contact File'}
                    </h2>
                    <p className="text-sm text-[#BDD0E2] mb-4">
                      Drag And Drop Or Tap To Select A .CSV, .TSV, .TXT, .XLSX, .VCF Or .TDT File
                    </p>
                    {/* The whole drop zone is the control; this is its label, not a second button. */}
                    <span
                      aria-hidden="true"
                      className="inline-block px-6 py-3 bg-[#0C55C0] hover:bg-[#0A4AA8] text-white rounded-xl font-semibold"
                    >
                      Choose File
                    </span>
                    <input
                      ref={fileRef}
                      type="file"
                      data-testid="member-import-file-input"
                      accept=".csv,.tsv,.txt,.tdt,.xlsx,.vcf,text/csv,text/tab-separated-values,text/vcard,application/xml,text/xml,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                      className="hidden"
                      onChange={handleFileInput}
                    />
                  </div>

                  {/* Excel workbook with several sheets: pick the roster sheet */}
                  {xlsxSheets && (
                    <div data-testid="xlsx-sheet-picker" className="bg-[#0A1829] border border-[#1054AE] rounded-xl p-3.5 space-y-2">
                      <p className="text-xs font-bold text-[#F2F7FF]">Which Sheet Holds Your Players?</p>
                      <div className="flex flex-wrap gap-2">
                        {xlsxSheets.map((sheet) => (
                          <SatinButton
                            key={sheet.name}
                            variant="secondary"
                            size="sm"
                            type="button"
                            onClick={() => pickXlsxSheet(sheet)}
                            className="min-h-[44px] px-3 text-xs font-semibold"
                          >
                            {sheet.name} ({Math.max(0, sheet.rows.length - 1)} Rows)
                          </SatinButton>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Photo of a paper sign-in sheet (Home Games and Charity nights) */}
                  <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-[#F2F7FF]">Scan A Paper Sign-In Sheet</p>
                      <p className="text-[11px] text-[#BDD0E2]">Take A Photo; The Names And Numbers Go Into The Paste Box For You To Check.</p>
                    </div>
                    <label className="inline-flex items-center justify-center min-h-[44px] px-3 rounded-lg border border-[#5A7590] bg-[#132A42] text-xs font-semibold text-[#F2F7FF] cursor-pointer">
                      {ocrBusy ? 'Reading Photo...' : 'Take Or Choose Photo'}
                      <input
                        type="file"
                        accept="image/*"
                        capture="environment"
                        className="hidden"
                        disabled={ocrBusy}
                        data-testid="roster-photo-input"
                        onChange={handleRosterPhoto}
                      />
                    </label>
                  </div>

                  {fileSizeWarn && (
                    <div data-testid="file-size-guardrail" className="bg-[#1054AE]/15 border border-[#1054AE]/50 rounded-xl p-3 flex items-center gap-2 text-xs text-[#F2F7FF]">
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                      <span>{fileSizeWarn}</span>
                    </div>
                  )}

                  {stagedJobs.length > 0 && (
                    <StagedJobsPanel
                      jobs={stagedJobs}
                      activeFileSha={activeFileSha}
                      canStage={false}
                      staging={false}
                      onStageCurrent={handleStageForOwner}
                      onApproveJob={handleApproveStagedJob}
                      onRejectJob={handleRejectStagedJob}
                      onCancelJob={handleCancelStagedJob}
                      selectedApprovedJobId={selectedApprovedJob?.job_id || ''}
                      onSelectApprovedJob={setSelectedApprovedJob}
                      busyJobId={busyStagedJobId}
                      statusMsg={stagedJobMsg}
                    />
                  )}

                  {/* Direct Copy-Paste From Excel / Google Sheets / Numbers */}
                  <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-3.5 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <ClipboardPaste className="w-4 h-4 text-[#F2F7FF]" />
                        <span className="text-xs font-bold text-[#F2F7FF]">Copy &amp; Paste From Excel Or Google Sheets</span>
                      </div>
                      <SatinButton
                        variant="secondary"
                        size="sm"
                        type="button"
                        pressed={showPasteBox}
                        data-testid="toggle-paste-spreadsheet-btn"
                        onClick={() => setShowPasteBox((v) => !v)}
                        className="min-h-[44px] sm:min-h-[36px] px-3 text-xs font-semibold"
                      >
                        {showPasteBox ? 'Hide Paste Box' : 'Paste Spreadsheet Rows'}
                      </SatinButton>
                    </div>
                    {showPasteBox && (
                      <div className="space-y-2">
                        <div className={ocrPreviewUrl ? 'grid grid-cols-1 sm:grid-cols-2 gap-3' : ''}>
                          {ocrPreviewUrl && (
                            <div data-testid="ocr-photo-preview" className="rounded-xl overflow-hidden border border-[#445E77] bg-[#040D18] p-2 space-y-1">
                              <div className="flex items-center justify-between text-[11px] text-[#BDD0E2]">
                                <span>Sign-In Sheet Photo</span>
                                <SatinButton variant="ghost" size="sm" type="button" onClick={clearOcrPreview} className="text-[11px] px-1.5 py-0.5">
                                  Hide Photo
                                </SatinButton>
                              </div>
                              <img src={ocrPreviewUrl} alt="Photographed Sign-In Sheet" className="w-full max-h-56 object-contain rounded" />
                            </div>
                          )}
                          <textarea
                            value={pasteText}
                            onChange={(e) => setPasteText(e.target.value)}
                            rows={ocrPreviewUrl ? 8 : 5}
                            aria-label="Paste Spreadsheet Rows"
                            placeholder={'First Name\tLast Name\tPhone\tEmail\nJordan\tTaylor\t555-234-5678\tjordan@example.com\n\nOr Paste A Group Chat RSVP List:\n1. Chris M 512-555-0142'}
                            className="w-full p-3 rounded-xl bg-[#040D18] border border-[#445E77] text-xs font-mono text-[#F2F7FF] placeholder-[#9FB3C8] focus:outline-none focus:border-[#1054AE]"
                          />
                        </div>
                        <div className="flex justify-end gap-2">
                          <SatinButton
                            variant="secondary"
                            size="sm"
                            type="button"
                            disabled={!pasteText.trim()}
                            onClick={() => setPasteText('')}
                            className="min-h-[44px] sm:min-h-[36px] px-3 text-xs font-semibold"
                          >
                            Clear
                          </SatinButton>
                          <SatinButton
                            variant="primary"
                            size="sm"
                            type="button"
                            data-testid="load-pasted-rows-btn"
                            disabled={!pasteText.trim()}
                            onClick={handleLoadPastedSpreadsheet}
                            className="min-h-[44px] sm:min-h-[36px] px-4 text-xs font-semibold"
                          >
                            Load Pasted Rows
                          </SatinButton>
                        </div>
                      </div>
                    )}
                  </div>

                  {tdtPreview && (
                    <div
                      data-testid="tdt-structure-import-preview"
                      className="bg-[#0A1829] border border-[#1054AE] rounded-xl p-4 space-y-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <p className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
                            Auto-Detected Tournament Director (.tdt) Structure
                          </p>
                          <h3 className="text-base font-bold text-white mt-0.5">
                            {tdtPreview.tournamentName}
                          </h3>
                        </div>
                        <span className="text-xs font-bold px-2.5 py-1 rounded-full bg-[#1054AE]/25 border border-[#1054AE]/50 text-[#F2F7FF]">
                          {tdtPreview.parsedBlindLevels} Blind Levels
                          {tdtPreview.startingChips ? ` · ${tdtPreview.startingChips.toLocaleString()} Chips` : ''}
                        </span>
                      </div>
                      <div className="max-h-44 overflow-y-auto border border-[#445E77] rounded-lg">
                        <table className="w-full text-left text-xs">
                          <thead className="bg-[#132A42] text-[#F2F7FF]">
                            <tr>
                              <th className="p-2">Level</th>
                              <th className="p-2">Blinds</th>
                              <th className="p-2">Ante</th>
                              <th className="p-2">Duration</th>
                            </tr>
                          </thead>
                          <tbody>
                            {tdtPreview.blindStructure.slice(0, 20).map((lvl, idx) => (
                              <tr key={idx} className="border-t border-[#2A4560]">
                                <td className="p-2 font-semibold">{lvl.is_break ? (lvl.break_label || 'Break') : `Level ${lvl.level}`}</td>
                                <td className="p-2">{lvl.is_break ? '--' : `${lvl.small_blind}/${lvl.big_blind}`}</td>
                                <td className="p-2">{lvl.is_break ? '--' : (lvl.ante || 0)}</td>
                                <td className="p-2">{lvl.duration_minutes}m</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      {tdtSavedName && (
                        <p className="text-xs font-semibold text-[#F2F7FF] bg-[#1054AE]/20 border border-[#1054AE]/50 rounded-lg px-3 py-2">
                          Saved Tournament Template: {tdtSavedName}
                        </p>
                      )}
                      <div className="flex flex-wrap gap-2">
                        <SatinButton
                          variant="primary"
                          size="sm"
                          disabled={tdtSaving || Boolean(tdtSavedName)}
                          data-testid="save-tdt-template-btn"
                          onClick={handleSaveTdtTemplate}
                          className="min-h-[44px] sm:min-h-[36px] px-3 py-2 text-xs font-bold"
                        >
                          {tdtSaving ? 'Saving Template...' : (tdtSavedName ? 'Template Saved' : 'Save Tournament Template')}
                        </SatinButton>
                        <SatinButton
                          variant="secondary"
                          size="sm"
                          onClick={async () => {
                            try {
                              await navigator.clipboard.writeText(JSON.stringify(tdtPreview.blindStructure, null, 2));
                              setTdtCopied(true);
                            } catch {
                              setTdtCopied(false);
                            }
                          }}
                          className="min-h-[44px] sm:min-h-[36px] px-3 py-2 text-xs font-bold"
                        >
                          {tdtCopied ? 'Copied Blind Structure JSON' : 'Copy Commander Blind Structure JSON'}
                        </SatinButton>
                        <SatinButton
                          variant="secondary"
                          size="sm"
                          onClick={() => router.push('/commander/tournaments')}
                          className="min-h-[44px] sm:min-h-[36px] px-3 py-2 text-xs font-semibold"
                        >
                          Open Tournament Templates
                        </SatinButton>
                      </div>
                    </div>
                  )}

                  {pasteNotice && (
                    <p className="text-xs text-[#F2F7FF] bg-[#1054AE]/20 border border-[#1054AE]/50 rounded-lg px-3 py-2" role="status">{pasteNotice}</p>
                  )}

                  {fileError && (
                    <div className="bg-[#EF4444]/10 border border-[#EF4444]/40 rounded-xl p-3 flex items-center gap-2" role="alert">
                      <AlertTriangle className="w-5 h-5 text-[#EF4444] flex-shrink-0" />
                      <p className="text-sm text-[#EF4444]">{fileError}</p>
                    </div>
                  )}

                  <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-4 space-y-2">
                    <div className="flex items-center justify-between">
                      <p className="text-xs text-[#9FB3C8] uppercase tracking-wider font-semibold">Expected Format</p>
                      <SatinButton size="sm" onClick={downloadSampleCSV}>
                        <FileSpreadsheet className="w-3.5 h-3.5" /> Sample CSV Template
                      </SatinButton>
                    </div>
                    <p className="text-sm text-white">CSV Or Spreadsheet With Headers. Required: First &amp; Last Name (Or Full Name)</p>
                    <p className="text-xs text-[#BDD0E2]">
                      Optional: Phone, Email, Member Number, Old Card Barcode, Tier, Status (Including Self-Excluded / Banned), DOB, ID Details, Time And Comp Balances, Reward Points, Visits And Hours, Payment Holds, Waiver Date, Language, Household And Referral, Address, Notes
                    </p>
                  </div>

                  <ImportHistoryPanel venueId={venueId} refreshKey={historyRefresh} />
                  <ImportSafetyPanel venueId={venueId} />
                </>
              )}

              {/* STEP 2: Map Columns */}
              {step === 2 && (
                <>
                  <div className="flex items-center justify-between">
                    <div>
                      <h2 className="text-xl font-bold text-white">Map Columns</h2>
                      {fileName && <p className="text-xs text-[#9FB3C8] truncate max-w-xs">{fileName}</p>}
                    </div>
                    <span className="text-xs text-[#BDD0E2]">{csvData.rows.length} Rows Found</span>
                  </div>

                  {/* 1-Click Vendor Preset Re-Mapper */}
                  <div className="bg-[#0A1829] border border-[#2A4560] rounded-xl p-3 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider">
                        10-Minute Migration Wizard Preset
                      </span>
                      <span className="text-xs text-[#9FB3C8]">Click To Auto-Map All Columns</span>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {VENDOR_PRESET_LIST.map((preset) => {
                        const active = vendorPreset === preset.id;
                        return (
                          <SatinButton variant={active ? 'primary' : 'secondary'}
                            key={preset.id}
                            type="button"
                            onClick={() => handleSelectVendorPreset(preset.id)}
                            aria-pressed={active}
                            className={`min-h-[44px] px-3 py-1.5 rounded-lg border text-xs font-semibold transition-colors ${
                              active
                                ? 'border-[#1054AE] text-[#F2F7FF]'
                                : 'border-[#445E77] text-[#BDD0E2] hover:border-[#1054AE]'
                            }`}
                          >
                            {preset.label}
                          </SatinButton>
                        );
                      })}
                    </div>
                  </div>

                  <div className="space-y-2">
                    {csvData.headers.map((header, idx) => (
                      <div key={idx} className="flex items-center gap-3 bg-[#0A1829] border border-[#445E77] rounded-xl px-4 py-3">
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium text-white truncate">{header}</p>
                          <p className="text-[11px] text-[#BDD0E2] truncate">
                            Sample: {csvData.rows[0]?.[idx] || '--'}
                          </p>
                        </div>
                        <select
                          aria-label={`Map Column ${header}`}
                          value={mapping[idx] || ''}
                          onChange={(e) => setMapping({ ...mapping, [idx]: e.target.value })}
                          className="bg-[#132A42] border border-[#5A7590] rounded-lg px-3 py-2 text-sm text-[#F2F7FF] focus:outline-none focus:border-[#1054AE]"
                        >
                          <option value="">Skip</option>
                          {FIELD_OPTIONS.map((f) => (
                            <option key={f.key} value={f.key} disabled={mapping[idx] !== f.key && mappedFields.includes(f.key)}>{f.label}</option>
                          ))}
                        </select>
                      </div>
                    ))}
                  </div>

                  {!hasRequired && (
                    <div className="bg-[#EF4444]/10 border border-[#EF4444]/30 rounded-xl p-3 flex items-center gap-2" role="alert">
                      <AlertTriangle className="w-5 h-5 text-[#EF4444] flex-shrink-0" />
                      <p className="text-sm text-[#EF4444]">Map First Name And Last Name (Or Full Name) To Continue</p>
                    </div>
                  )}

                  {hasRequired && missingNameCount > 0 && (
                    <div className="bg-[#1054AE]/10 border border-[#1054AE]/30 rounded-xl p-3 flex items-center gap-2">
                      <AlertTriangle className="w-5 h-5 text-[#F2F7FF] flex-shrink-0" />
                      <p className="text-xs text-[#F2F7FF]">
                        {missingNameCount} Rows Are Missing First Name Or Last Name. You Can Fix Them In The Preview ({validRows.length} Valid Rows Ready)
                      </p>
                    </div>
                  )}

                  {/* Multi-File Join Wizard (Wave 3) */}
                  <MultiFileJoinPanel
                    primaryHeaders={csvData.headers}
                    secondaryTable={secondaryTable}
                    onPickSecondaryFile={handlePickSecondaryFile}
                    onApplyJoin={handleApplyMultiFileJoin}
                    onClearSecondary={() => { setSecondaryTable(null); setJoinStats(null); }}
                    joinStats={joinStats}
                  />

                  {/* Saved column mappings: files with the same columns map themselves next time */}
                  <div data-testid="saved-mapping-card" className="bg-[#0A1829] border border-[#2A4560] rounded-xl p-3 space-y-2">
                    {appliedTemplateName && (
                      <p className="text-xs text-[#F2F7FF]">Applied Saved Mapping: {appliedTemplateName}</p>
                    )}
                    <div className="flex flex-wrap gap-2">
                      <input
                        aria-label="Saved Mapping Name"
                        value={templateName}
                        maxLength={60}
                        placeholder="Name This Mapping (For Example Weekly Eventbrite)"
                        onChange={(e) => setTemplateName(e.target.value)}
                        className="flex-1 min-w-[180px] px-3 py-2 rounded-lg bg-[#132A42] border border-[#5A7590] text-sm text-[#F2F7FF] focus:outline-none focus:border-[#1054AE]"
                      />
                      <SatinButton
                        variant="secondary"
                        size="sm"
                        type="button"
                        disabled={!templateName.trim() || !hasRequired}
                        data-testid="save-mapping-template-btn"
                        onClick={saveMappingTemplate}
                        className="min-h-[44px] px-3 text-xs font-semibold"
                      >
                        Save This Mapping
                      </SatinButton>
                    </div>
                    {templateMsg && (
                      <p className={`text-xs ${templateMsg.ok ? 'text-[#F2F7FF]' : 'text-[#EF4444]'}`} role="status">{templateMsg.text}</p>
                    )}
                    {savedTemplates.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {savedTemplates.map((t) => (
                          <SatinButton
                            key={t.name}
                            variant="ghost"
                            size="sm"
                            type="button"
                            aria-label={`Delete Saved Mapping ${t.name}`}
                            onClick={() => deleteMappingTemplate(t.name)}
                            className="min-h-[44px] sm:min-h-[32px] px-2 text-[11px]"
                          >
                            Delete {t.name}
                          </SatinButton>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="flex gap-3">
                    <SatinButton variant="secondary"
                      type="button"
                      onClick={() => setStep(1)}
                      className="px-5 py-3.5 rounded-xl hover:bg-[#1B3753] text-[#F2F7FF] text-sm font-semibold inline-flex items-center gap-1.5"
                    >
                      <ChevronLeft className="w-4 h-4" /> Back
                    </SatinButton>
                    <SatinButton variant="primary"
                      type="button"
                      onClick={() => setStep(3)}
                      disabled={!hasRequired || validRows.length === 0}
                      className="flex-1 py-3.5 rounded-xl hover:bg-[#0A4AA8] text-white text-base font-semibold flex items-center justify-center gap-2 disabled:opacity-30"
                    >
                      Preview <ChevronRight className="w-5 h-5" />
                    </SatinButton>
                  </div>
                </>
              )}

              {/* STEP 3: Preview & Dedup Mode */}
              {step === 3 && (
                <>
                  <h2 className="text-xl font-bold text-white">Preview Import</h2>

                  {/* Duplicate Handling Mode */}
                  <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-4 space-y-2">
                    <p className="text-xs font-bold text-[#9FB3C8] uppercase tracking-wider">Duplicate Handling</p>
                    <div className="grid grid-cols-2 gap-2">
                      <SatinButton variant={dedupMode === 'skip' ? 'primary' : 'secondary'}
                        type="button"
                        onClick={() => setDedupMode('skip')}
                        aria-pressed={dedupMode === 'skip'}
                        className={`p-3 rounded-lg border text-left transition-colors ${
                          dedupMode === 'skip'
                            ? 'border-[#1054AE] text-white'
                            : 'border-[#445E77] text-[#BDD0E2]'
                        }`}
                      >
                        <p className="text-sm font-semibold">Skip Duplicates</p>
                        <p className="text-[11px] text-[#9FB3C8] mt-0.5">Keep Existing Member Records Untouched</p>
                      </SatinButton>
                      <SatinButton variant={dedupMode === 'update' ? 'primary' : 'secondary'}
                        type="button"
                        onClick={() => setDedupMode('update')}
                        aria-pressed={dedupMode === 'update'}
                        className={`p-3 rounded-lg border text-left transition-colors ${
                          dedupMode === 'update'
                            ? 'border-[#1054AE] text-white'
                            : 'border-[#445E77] text-[#BDD0E2]'
                        }`}
                      >
                        <p className="text-sm font-semibold">Update Existing</p>
                        <p className="text-[11px] text-[#9FB3C8] mt-0.5">Merge Mapped Fields Into Matching Members</p>
                      </SatinButton>
                    </div>
                  </div>

                  {/* Home Game Group Roster Sync Selector (when host manages a Home Game group) */}
                  {homeGroups.length > 0 && (
                    <div
                      data-testid="home-group-sync-card"
                      className="bg-[#0A1829] border border-[#1054AE]/50 rounded-xl p-3.5 space-y-2.5"
                    >
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2">
                          <Users className="w-4 h-4 text-[#F2F7FF]" />
                          <span className="text-xs font-bold text-[#F2F7FF]">Sync Roster To Home Game Group</span>
                        </div>
                        <SatinButton
                          variant={syncHomeGroup ? 'primary' : 'secondary'}
                          size="sm"
                          type="button"
                          pressed={syncHomeGroup}
                          onClick={() => setSyncHomeGroup((v) => !v)}
                          className="min-h-[44px] sm:min-h-[36px] px-3 text-xs font-semibold"
                        >
                          {syncHomeGroup ? 'Sync Enabled' : 'Sync Off'}
                        </SatinButton>
                      </div>
                      <p className="text-xs text-[#BDD0E2]">
                        Also Adds New Players To Your Home Game Group Roster For Game-Night Lineups And Invites.
                      </p>
                      {syncHomeGroup && homeGroups.length > 1 && (
                        <select
                          aria-label="Select Home Game Group For Roster Sync"
                          value={selectedHomeGroupId}
                          onChange={(e) => setSelectedHomeGroupId(e.target.value)}
                          className="w-full bg-[#132A42] border border-[#5A7590] rounded-lg px-3 py-2 text-xs text-[#F2F7FF] focus:outline-none focus:border-[#1054AE]"
                        >
                          {homeGroups.map((g) => (
                            <option key={g.id} value={g.id}>
                              {g.name}{g.city ? ` (${g.city})` : ''}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>
                  )}

                  {switcherSummary && (
                    <div
                      data-testid="switcher-reconciliation-banner"
                      className="bg-[#0A1829] border border-[#1054AE]/50 rounded-xl p-3.5 space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider">
                          Auto-Detected: {switcherSummary.sourceLabel}
                        </span>
                        <span className="text-xs text-[#BDD0E2]">
                          Dry-Run Reconciliation
                        </span>
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center text-xs">
                        <div className="bg-[#132A42] rounded-lg p-2">
                          <div className="text-[#9FB3C8]">Total Rows</div>
                          <div className="font-bold text-[#F2F7FF]">{switcherSummary.totalRows}</div>
                        </div>
                        <div className="bg-[#132A42] rounded-lg p-2">
                          <div className="text-[#9FB3C8]">Valid Members</div>
                          <div className="font-bold text-[#F2F7FF]">{switcherSummary.validMembers}</div>
                        </div>
                        <div className="bg-[#132A42] rounded-lg p-2">
                          <div className="text-[#9FB3C8]">Duplicate Phones</div>
                          <div className="font-bold text-[#F2F7FF]">{switcherSummary.duplicatePhones}</div>
                        </div>
                        <div className="bg-[#132A42] rounded-lg p-2">
                          <div className="text-[#9FB3C8]">Opening Comps</div>
                          <div className="font-bold text-[#F2F7FF]">${switcherSummary.totalCompBalanceDollars.toFixed(2)}</div>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Pre-import Dry-Run Summary */}
                  {dryRunLoading ? (
                    <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-4 flex items-center gap-3">
                      <Loader2 className="w-5 h-5 text-[#F2F7FF] animate-spin flex-shrink-0" />
                      <p className="text-sm text-[#BDD0E2]">Checking For Duplicates And Validation Warnings...</p>
                    </div>
                  ) : dryRunError ? (
                    <div className="bg-[#EF4444]/10 border border-[#EF4444]/40 rounded-xl p-3 flex items-center gap-2" role="alert">
                      <AlertTriangle className="w-5 h-5 text-[#EF4444] flex-shrink-0" />
                      <p className="text-xs text-[#EF4444]">{dryRunError}</p>
                    </div>
                  ) : dryRunData && (
                    <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-4 space-y-2.5">
                      <p className="text-xs font-bold text-[#9FB3C8] uppercase tracking-wider">
                        Pre-Import Check
                      </p>
                      <div className="grid grid-cols-4 gap-2 text-center">
                        <div className="bg-[#1054AE]/10 border border-[#1054AE]/30 rounded-lg p-2">
                          <p className="text-lg font-bold text-[#F2F7FF]">{dryRunData.would_import ?? 0}</p>
                          <p className="text-[10px] text-[#BDD0E2]">New</p>
                        </div>
                        <div className="bg-[#1054AE]/10 border border-[#1054AE]/30 rounded-lg p-2">
                          <p className="text-lg font-bold text-[#F2F7FF]">{dryRunData.would_update ?? 0}</p>
                          <p className="text-[10px] text-[#BDD0E2]">Update</p>
                        </div>
                        <div className="bg-[#1054AE]/10 border border-[#1054AE]/30 rounded-lg p-2">
                          <p className="text-lg font-bold text-[#F2F7FF]">{dryRunData.would_skip ?? 0}</p>
                          <p className="text-[10px] text-[#BDD0E2]">Skip</p>
                        </div>
                        <div className="bg-[#EF4444]/10 border border-[#EF4444]/30 rounded-lg p-2">
                          <p className="text-lg font-bold text-[#EF4444]">{dryRunData.invalid ?? 0}</p>
                          <p className="text-[10px] text-[#BDD0E2]">Invalid</p>
                        </div>
                      </div>
                      {((dryRunData.self_excluded_count || 0) > 0 || (dryRunData.banned_count || 0) > 0) && (
                        <div
                          data-testid="dry-run-compliance-carryover"
                          className="bg-[#132A42] border border-[#1054AE]/50 rounded-lg px-3 py-2 flex items-center gap-2 text-xs text-[#F2F7FF]"
                        >
                          <ShieldCheck className="w-4 h-4 text-[#F2F7FF] shrink-0" />
                          <span>
                            Compliance Locks Preserved: {dryRunData.self_excluded_count || 0} Self-Excluded · {dryRunData.banned_count || 0} Banned
                          </span>
                        </div>
                      )}
                      {asArray(dryRunData.errors).length > 0 && (
                        <div className="bg-[#EF4444]/10 border border-[#EF4444]/30 rounded-lg p-2.5 max-h-28 overflow-y-auto space-y-1">
                          {asArray(dryRunData.errors).slice(0, 10).map((e, i) => (
                            <p key={i} className="text-xs text-[#EF4444]">
                              Row {e.row ?? '--'}: {e.name} - {e.reason}
                            </p>
                          ))}
                        </div>
                      )}
                      {asArray(dryRunData.notices).length > 0 && (
                        <div className="bg-[#132A42] rounded-lg p-2.5 max-h-24 overflow-y-auto space-y-1">
                          {asArray(dryRunData.notices).slice(0, 10).map((n, i) => (
                            <p key={i} className="text-xs text-[#BDD0E2]">Row {n.row ?? '--'}: {n.reason}</p>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {dryRunData && (
                    <>
                      <TierRemapPanel unknownTiers={dryRunData.unknown_tiers} remap={tierRemap} onChange={setTierRemap} />
                      <UpdateDiffPanel diffs={dryRunData.update_diffs} />
                      <CompliancePreFlightPanel
                        complianceFlags={dryRunData.compliance_flags}
                        suspendExpiredIds={suspendExpiredIds}
                        onToggleSuspendExpired={setSuspendExpiredIds}
                        onDownloadPreFlightSummary={handleDownloadPreFlightSummary}
                      />
                      <NearDuplicatePanel
                        matches={dryRunData.possible_duplicates}
                        excludedRows={excludedRows}
                        onToggleRow={toggleExcludedRow}
                        mergeTargets={mergeTargets}
                        onToggleMerge={toggleMergeTarget}
                        rowLabel={(row) => {
                          const r = mappedRows[row - 1] || {};
                          return `${r.first_name || ''} ${r.last_name || ''}`.trim() || `Row ${row}`;
                        }}
                      />
                      <ScreeningPanel
                        flags={dryRunData.screening_flags}
                        unavailable={dryRunData.screening_unavailable}
                        acknowledged={screeningAck}
                        onAcknowledge={setScreeningAck}
                      />
                      <FixRowsPanel failedRows={failedRowsForFix} onApply={applyRowFixes} />
                      <RosterSyncPanel
                        enabled={syncMissingEnabled}
                        onToggleEnabled={setSyncMissingEnabled}
                        missingFromFile={dryRunData.missing_from_file}
                        approverPin={syncMissingPin}
                        onChangePin={setSyncMissingPin}
                        syncing={syncMissingBusy}
                        syncResult={syncMissingResult}
                        onExpireMissing={handleExpireMissing}
                      />
                      <StagedJobsPanel
                        jobs={stagedJobs}
                        activeFileSha={activeFileSha}
                        canStage={Boolean(dryRunData)}
                        staging={stagingJob}
                        onStageCurrent={handleStageForOwner}
                        onApproveJob={handleApproveStagedJob}
                        onRejectJob={handleRejectStagedJob}
                        onCancelJob={handleCancelStagedJob}
                        selectedApprovedJobId={selectedApprovedJob?.job_id || ''}
                        onSelectApprovedJob={setSelectedApprovedJob}
                        busyJobId={busyStagedJobId}
                        statusMsg={stagedJobMsg}
                      />
                    </>
                  )}

                  {/* Import options: practice batch and waiver handling */}
                  <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-4 space-y-2.5">
                    <p className="text-xs font-bold text-[#9FB3C8] uppercase tracking-wider">Import Options</p>
                    <label className="flex items-center gap-2 text-xs text-[#F2F7FF] min-h-[44px]">
                      <input
                        type="checkbox"
                        checked={trainingMode}
                        data-testid="training-import-checkbox"
                        onChange={(e) => setTrainingMode(e.target.checked)}
                        className="w-5 h-5"
                      />
                      Practice Import For Staff Training (Kept Out Of Reports, Retired Before Opening)
                    </label>
                    {trainingMode && (
                      <input
                        aria-label="Training Batch Name"
                        value={trainingBatchName}
                        maxLength={100}
                        placeholder={`member-import-training-${todayCompact()}`}
                        onChange={(e) => setTrainingBatchName(e.target.value.replace(/[^A-Za-z0-9_-]/g, ''))}
                        className="w-full px-3 py-2 rounded-lg bg-[#132A42] border border-[#5A7590] text-sm font-mono text-[#F2F7FF] focus:outline-none focus:border-[#1054AE]"
                      />
                    )}
                    <label className="flex items-center gap-2 text-xs text-[#F2F7FF] min-h-[44px]">
                      <input
                        type="checkbox"
                        checked={requireFreshWaiver}
                        onChange={(e) => setRequireFreshWaiver(e.target.checked)}
                        className="w-5 h-5"
                      />
                      Ignore Old Waiver Dates: Every Imported Member Signs Your Waiver At First Check-In
                    </label>
                  </div>

                  {resumeInfo && !importing && (
                    <div data-testid="resume-import-card" className="bg-[#0A1829] border border-[#1054AE] rounded-xl p-4 space-y-2">
                      <p className="text-xs font-bold text-[#F2F7FF]">This File Was Partly Imported Before</p>
                      <p className="text-xs text-[#BDD0E2]">
                        {resumeInfo.state.completedChunks.length} Of {Math.ceil(validRows.length / BATCH_SIZE)} Batches Finished. Resume Sends Only The Rest; A Batch Whose Answer Was Lost Is Checked, Never Imported Twice.
                      </p>
                      <div className="flex flex-wrap gap-2">
                        <SatinButton
                          variant="primary"
                          size="sm"
                          type="button"
                          data-testid="resume-import-btn"
                          disabled={importing || dryRunLoading || !dualCustodyPinReady || (screeningNeedsAck && !screeningAck)}
                          onClick={() => startImport({ resume: true })}
                          className="min-h-[44px] px-4 text-xs font-semibold"
                        >
                          Resume Import
                        </SatinButton>
                        <SatinButton
                          variant="secondary"
                          size="sm"
                          type="button"
                          onClick={() => { clearResumeState(typeof window !== 'undefined' ? window.localStorage : null, resumeInfo.key); setResumeInfo(null); }}
                          className="min-h-[44px] px-4 text-xs font-semibold"
                        >
                          Forget And Start Over
                        </SatinButton>
                      </div>
                    </div>
                  )}

                  {/* Supervisor Dual-Custody Co-Sign PIN for Opening Comp / Time Balances */}
                  {needsDualCustodyPin && (
                    <div
                      data-testid="dual-custody-import-card"
                      className="bg-[#0A1829] border border-[#1054AE] rounded-xl p-4 space-y-2.5"
                    >
                      <div className="flex items-center gap-2">
                        <ShieldCheck className="w-4 h-4 text-[#F2F7FF] shrink-0" />
                        <p className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider">
                          Dual-Custody Supervisor Co-Sign Required
                        </p>
                      </div>
                      <p className="text-xs text-[#BDD0E2]">
                        This Batch Carries Non-Zero Opening Balances ({dryRunData?.opening_balance_rows || 0} Rows · ${Number(dryRunData?.total_opening_comp_dollars || 0).toFixed(2)} Comps · {Number(dryRunData?.total_opening_time_minutes || 0)}m Card Time). {dryRunData?.owner_approval_required ? 'This Club Requires An Owner PIN To Approve Imported Balances.' : 'Enter A Second Distinct Manager Or Owner PIN To Approve.'}
                      </p>
                      <input
                        type="password"
                        inputMode="numeric"
                        autoComplete="off"
                        maxLength={6}
                        aria-label="Second Manager Or Owner PIN"
                        data-testid="dual-custody-approver-pin-input"
                        placeholder="Enter 4-6 Digit Second Manager / Owner PIN"
                        value={approverPin}
                        onChange={(e) => {
                          setApproverPin(e.target.value.replace(/\D/g, '').slice(0, 6));
                          if (dualCustodyPromptError) setDualCustodyPromptError('');
                        }}
                        className="w-full px-3.5 py-2.5 rounded-lg bg-[#132A42] border border-[#5A7590] text-sm font-mono tracking-widest text-[#F2F7FF] placeholder-[#9FB3C8] focus:outline-none focus:border-[#1054AE]"
                      />
                      {dualCustodyPromptError && (
                        <p className="text-xs text-[#EF4444]" role="alert">{dualCustodyPromptError}</p>
                      )}
                    </div>
                  )}

                  <p className="text-sm text-[#BDD0E2]">
                    {validRows.length} Valid Rows Ready To Import. Showing First {previewRows.length}:
                  </p>

                  <div className="space-y-2">
                    {previewRows.map((row, i) => (
                      <div key={i} className="bg-[#0A1829] border border-[#445E77] rounded-xl px-4 py-3">
                        <p className="text-sm font-medium text-white">{row.first_name} {row.last_name}</p>
                        <div className="flex flex-wrap gap-2 mt-1">
                          {row.member_number && <span className="text-[11px] font-mono text-[#F2F7FF] bg-[#132A42] px-2 py-0.5 rounded">#{row.member_number}</span>}
                          {row.phone && <span className="text-[11px] text-[#BDD0E2] bg-[#132A42] px-2 py-0.5 rounded">{row.phone}</span>}
                          {row.email && <span className="text-[11px] text-[#BDD0E2] bg-[#132A42] px-2 py-0.5 rounded">{row.email}</span>}
                          {row.membership_tier && <span className="text-[11px] text-[#BDD0E2] bg-[#132A42] px-2 py-0.5 rounded">{row.membership_tier}</span>}
                          {row.membership_status && <span className="text-[11px] text-[#BDD0E2] bg-[#132A42] px-2 py-0.5 rounded">Account Status: {row.membership_status}</span>}
                          {row.date_of_birth && <span className="text-[11px] text-[#BDD0E2] bg-[#132A42] px-2 py-0.5 rounded">DOB: {row.date_of_birth}</span>}
                          {row.comp_balance != null && String(row.comp_balance).trim() !== '' && (
                            <span className="text-[11px] text-[#F2F7FF] bg-[#132A42] px-2 py-0.5 rounded">
                              Comps: ${row.comp_balance}
                            </span>
                          )}
                          {row.time_balance_minutes != null && String(row.time_balance_minutes).trim() !== '' && (
                            <span className="text-[11px] text-[#F2F7FF] bg-[#132A42] px-2 py-0.5 rounded">
                              Time: {row.time_balance_minutes}m
                            </span>
                          )}
                          {row.starting_reward_points != null && String(row.starting_reward_points).trim() !== '' && (
                            <span className="text-[11px] font-semibold text-[#F2F7FF] bg-[#1054AE]/25 border border-[#1054AE]/40 px-2 py-0.5 rounded">
                              {Number.isFinite(Number(row.starting_reward_points))
                                ? `+${Number(row.starting_reward_points).toLocaleString()} Reward Pts`
                                : `Reward Pts: ${row.starting_reward_points}`}
                            </span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>

                  <div className="flex gap-3">
                    <SatinButton variant="secondary"
                      type="button"
                      onClick={() => setStep(2)}
                      className="px-5 py-3.5 rounded-xl hover:bg-[#1B3753] text-[#F2F7FF] text-sm font-semibold inline-flex items-center gap-1.5"
                    >
                      <ChevronLeft className="w-4 h-4" /> Back
                    </SatinButton>
                    <SatinButton variant="primary"
                      type="button"
                      onClick={() => startImport()}
                      disabled={importing || dryRunLoading || validRows.length === 0 || !dualCustodyPinReady || (screeningNeedsAck && !screeningAck)}
                      className="flex-1 py-3.5 rounded-xl hover:bg-[#22558D] text-white text-base font-semibold flex items-center justify-center gap-2 disabled:opacity-40"
                    >
                      <Upload className="w-5 h-5" /> Import {validRows.length} Members
                    </SatinButton>
                  </div>
                </>
              )}

              {/* STEP 4: Importing */}
              {step === 4 && (
                <div className="py-12 text-center">
                  <Loader2 className="w-12 h-12 text-[#F2F7FF] animate-spin mx-auto mb-6" />
                  <h2 className="text-xl font-bold text-white mb-2">Importing Members...</h2>
                  <div className="w-full bg-[#132A42] rounded-full h-3 mb-2">
                    <div className="bg-[#0C55C0] h-3 rounded-full transition-all duration-300" style={{ width: `${progress}%` }} />
                  </div>
                  <p className="text-sm text-[#BDD0E2]">
                    {progress}% Complete
                    {chunkStatus.total > 1 ? ` · Batch ${chunkStatus.current} Of ${chunkStatus.total}` : ''}
                    {chunkStatus.etaSeconds > 0 ? ` · About ${chunkStatus.etaSeconds}s Remaining` : ''}
                  </p>
                </div>
              )}

              {/* STEP 5: Done */}
              {step === 5 && (
                <div className="py-6 text-center space-y-4">
                  <div className="w-20 h-20 rounded-full bg-[#1054AE]/20 flex items-center justify-center mx-auto">
                    {results.errors.length ? <AlertTriangle className="w-10 h-10" /> : <Check className="w-10 h-10 text-[#F2F7FF]" />}
                  </div>
                  <h2 className="text-2xl font-bold text-white">{results.errors.length ? 'Import Results' : 'Import Complete'}</h2>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div className="bg-[#1054AE]/10 border border-[#1054AE]/30 rounded-xl p-3 text-center">
                      <p className="text-2xl font-bold text-[#F2F7FF]">{results.imported}</p>
                      <p className="text-[11px] text-[#BDD0E2]">Imported</p>
                    </div>
                    <div className="bg-[#1054AE]/10 border border-[#1054AE]/30 rounded-xl p-3 text-center">
                      <p className="text-2xl font-bold text-[#F2F7FF]">{results.updated}</p>
                      <p className="text-[11px] text-[#BDD0E2]">Updated</p>
                    </div>
                    <div className="bg-[#1054AE]/10 border border-[#1054AE]/30 rounded-xl p-3 text-center">
                      <p className="text-2xl font-bold text-[#F2F7FF]">{results.skipped}</p>
                      <p className="text-[11px] text-[#BDD0E2]">Skipped</p>
                    </div>
                    <div className="bg-[#EF4444]/10 border border-[#EF4444]/30 rounded-xl p-3 text-center">
                      <p className="text-2xl font-bold text-[#EF4444]">{results.errors.length}</p>
                      <p className="text-[11px] text-[#BDD0E2]">Errors</p>
                    </div>
                  </div>

                  {results.reward_points_imported > 0 && (
                    <p className="text-xs font-semibold text-[#F2F7FF] bg-[#1054AE]/15 border border-[#1054AE]/40 rounded-xl px-3 py-2">
                      {results.reward_points_imported.toLocaleString()} Starting Reward Point {results.reward_points_imported === 1 ? 'Balance' : 'Balances'} Imported
                    </p>
                  )}

                  {results.comp_log_entries_created > 0 && (
                    <p className="text-xs font-semibold text-[#F2F7FF] bg-[#1054AE]/15 border border-[#1054AE]/40 rounded-xl px-3 py-2">
                      {results.comp_log_entries_created.toLocaleString()} Opening Comp Ledger {results.comp_log_entries_created === 1 ? 'Entry' : 'Entries'} Recorded
                    </p>
                  )}

                  {results.self_exclusion_rows_created > 0 && (
                    <p className="text-xs font-semibold text-[#F2F7FF] bg-[#1054AE]/15 border border-[#1054AE]/40 rounded-xl px-3 py-2">
                      {results.self_exclusion_rows_created.toLocaleString()} Self-Exclusion Compliance {results.self_exclusion_rows_created === 1 ? 'Lock' : 'Locks'} Preserved
                    </p>
                  )}

                  {results.home_group_synced > 0 && (
                    <p className="text-xs font-semibold text-[#F2F7FF] bg-[#1054AE]/15 border border-[#1054AE]/40 rounded-xl px-3 py-2">
                      {results.home_group_synced.toLocaleString()} {results.home_group_synced === 1 ? 'Player' : 'Players'} Synced To Home Game Group Roster
                    </p>
                  )}

                  {linkSummary && (
                    <p className="text-xs font-semibold text-[#F2F7FF] bg-[#1054AE]/15 border border-[#1054AE]/40 rounded-xl px-3 py-2">{linkSummary}</p>
                  )}

                  {results.interrupted && resumeInfo && (
                    <div className="bg-[#0A1829] border border-[#1054AE] rounded-xl p-3 space-y-2 text-left">
                      <p className="text-xs text-[#F2F7FF]">The Connection Dropped During The Import. Resume Sends Only The Unfinished Batches And Checks The One That Was Cut Off.</p>
                      <SatinButton
                        variant="primary"
                        size="sm"
                        type="button"
                        data-testid="resume-after-interrupt-btn"
                        onClick={() => startImport({ resume: true })}
                        className="min-h-[44px] px-4 text-xs font-semibold"
                      >
                        Resume Import
                      </SatinButton>
                    </div>
                  )}

                  {importNotices.length > 0 && (
                    <div className="bg-[#132A42] rounded-xl p-3 max-h-32 overflow-y-auto space-y-1 text-left">
                      {importNotices.slice(0, 30).map((n, i) => (
                        <p key={i} className="text-xs text-[#BDD0E2]">{n.row ? `Row ${n.row}: ` : ''}{n.reason}</p>
                      ))}
                    </div>
                  )}

                  <ImportLaunchpad
                    venueId={venueId}
                    venueName={venueName}
                    createdMembers={createdMembers}
                    trainingBatch={results.training_batch || ''}
                    certificateData={lastSessionMeta}
                  />

                  {results.errors.length > 0 && (
                    <div className="space-y-2 text-left">
                      <div className="bg-[#EF4444]/10 border border-[#EF4444]/30 rounded-xl p-3 max-h-44 overflow-y-auto space-y-1">
                        {results.errors.slice(0, 30).map((e, i) => (
                          <p key={i} className="text-xs text-[#EF4444]">
                            Row {e.row}: {e.name} - {e.reason}
                          </p>
                        ))}
                        {results.errors.length > 30 && (
                          <p className="text-xs text-[#BDD0E2] pt-1">
                            And {results.errors.length - 30} More Errors - Download CSV Report For Full List
                          </p>
                        )}
                      </div>
                      <SatinButton variant="secondary"
                        type="button"
                        onClick={downloadErrorReportCSV}
                        className="w-full py-2.5 rounded-xl hover:bg-[#1B3753] border border-[#445E77] text-[#F2F7FF] text-sm font-semibold inline-flex items-center justify-center gap-2"
                      >
                        <Download className="w-4 h-4" /> Download Error Report CSV
                      </SatinButton>
                    </div>
                  )}

                  <div className="flex gap-3 pt-2">
                    <SatinButton variant="secondary"
                      type="button"
                      onClick={resetWizard}
                      className="flex-1 py-3.5 rounded-xl hover:bg-[#1B3753] text-[#F2F7FF] text-sm font-semibold inline-flex items-center justify-center gap-1.5"
                    >
                      <RotateCcw className="w-4 h-4" /> Import Another File
                    </SatinButton>
                    <SatinButton variant="primary"
                      type="button"
                      onClick={() => router.push('/commander/members')}
                      className="flex-1 py-3.5 rounded-xl hover:bg-[#0A4AA8] text-white text-sm font-semibold"
                    >
                      View Members
                    </SatinButton>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
        <InlineStyle css={`
`} />
      </>
    </CommanderLayout>
  );
}
