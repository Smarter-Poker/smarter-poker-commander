/**
 * Member Import
 * /commander/member-import
 *
 * Bulk import members from CSV files using server-side batch endpoint
 * POST /api/commander/members/import (chunks of up to 250 rows, manager-gated).
 * Supports RFC-4180 CSV parsing, drag-and-drop, sample CSV download,
 * Skip vs Update duplicate mode, dry-run validation preview, and error CSV export.
 * NO EMOJIS (per /no-emoji-commander)
 */
import { useState, useEffect, useRef, useMemo } from 'react';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import {
  Upload, Check, AlertTriangle, Loader2, ChevronRight,
  ChevronLeft, Download, RotateCcw, FileSpreadsheet, Sparkles,
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import { businessDateKey } from '../../src/lib/commander/businessDate';
import { broadcastChange } from '../../src/lib/commander/useCommanderSync';
import { busEmit } from '../../src/engine/EventBus';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { isManagerRole } from '../../src/lib/commander/roleGuard';
import { getStaffSession } from '../../src/lib/commander/clientAuth';
import PageBar from '../../src/components/commander/shared/PageBar';
import InlineStyle from '../../src/components/commander/shared/InlineStyle';
import { apiData, asArray, readJson } from '../../src/lib/commander/apiShape';
import { escapeCsvCell } from '../../src/lib/commander/reportExport';
import {
  MIGRATION_VENDOR_PRESETS,
  applyVendorPresetMapping,
  detectVendorPreset,
} from '../../src/lib/commander/sandboxMode';
import {
  parseSwitcherMigrationInput,
  detectMigrationSource,
} from '../../src/lib/commander/migrationParsers';
import { SatinButton } from '../../src/components/commander/shared/Satin';

const VENDOR_PRESET_LIST = Object.values(MIGRATION_VENDOR_PRESETS);

const REQUIRED_FIELDS = ['first_name', 'last_name'];
const FIELD_OPTIONS = [
  { key: 'first_name', label: 'First Name (Required)' },
  { key: 'last_name', label: 'Last Name (Required)' },
  { key: 'phone', label: 'Phone' },
  { key: 'email', label: 'Email' },
  { key: 'member_number', label: 'Member Number' },
  { key: 'membership_tier', label: 'Membership Tier' },
  { key: 'membership_expires', label: 'Membership Expires' },
  { key: 'membership_status', label: 'Account Status' },
  { key: 'date_of_birth', label: 'Date Of Birth (DOB)' },
  { key: 'time_balance_minutes', label: 'Time Balance (Minutes)' },
  { key: 'comp_balance', label: 'Comp Balance ($)' },
  { key: 'starting_reward_points', label: 'Starting Reward Points' },
  { key: 'notes', label: 'Notes' },
  { key: 'address', label: 'Street Address' },
  { key: 'city', label: 'City' },
  { key: 'state', label: 'State' },
  { key: 'zip', label: 'ZIP Code' },
];

const BATCH_SIZE = 250;

/**
 * RFC-4180 compliant CSV parser:
 * - Strips UTF-8 BOM
 * - Supports escaped quotes ("") inside quoted fields
 * - Supports embedded commas and embedded newlines inside quoted fields
 */
export function parseCSV(rawText) {
  const text = String(rawText || '').replace(/^\uFEFF/, '');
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
    } else if (ch === ',') {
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
  const h = String(header || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (h.includes('first') || h === 'fname') return 'first_name';
  if (h.includes('last') || h === 'lname') return 'last_name';
  if (h.includes('phone') || h.includes('mobile') || h.includes('cell')) return 'phone';
  if (h.includes('email') || h.includes('mail')) return 'email';
  if ((h.includes('member') && (h.includes('num') || h.includes('id'))) || h === 'memberno' || h === 'cardnumber') return 'member_number';
  if (/^(membership|member|plan)(expires|expiry|expiration)(date)?$/.test(h)) return 'membership_expires';
  if (h.includes('status')) return 'membership_status';
  if (h.includes('tier') || h.includes('level') || h.includes('plan')) return 'membership_tier';
  if (h.includes('dob') || h.includes('birth')) return 'date_of_birth';
  if (h.includes('time') || h.includes('minute')) return 'time_balance_minutes';
  if (h.includes('comp')) return 'comp_balance';
  if (h.includes('rewardpoint') || h.includes('loyaltypoint') || h.includes('startingpoint') || h === 'points' || h === 'rewardpts') return 'starting_reward_points';
  if (h.includes('note') || h.includes('comment')) return 'notes';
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

export default function MemberImport() {
  useEffect(() => { busEmit.sessionStart('commander-member-import'); }, []);
  const router = useRouter();
  const fileRef = useRef(null);

  const [venueId, setVenueId] = useState(null);
  const [authReady, setAuthReady] = useState(false);

  const [step, setStep] = useState(1); // 1: upload, 2: map, 3: preview, 4: importing, 5: done
  const [csvData, setCsvData] = useState({ headers: [], rows: [] });
  const [mapping, setMapping] = useState({});
  const [vendorPreset, setVendorPreset] = useState('generic_csv');
  const [dedupMode, setDedupMode] = useState('skip'); // 'skip' | 'update'
  const [dragging, setDragging] = useState(false);
  const [fileName, setFileName] = useState('');
  const [fileError, setFileError] = useState('');
  const [switcherSummary, setSwitcherSummary] = useState(null);
  const [tdtPreview, setTdtPreview] = useState(null);
  const [tdtCopied, setTdtCopied] = useState(false);

  // Dry-run preview state
  const [dryRunLoading, setDryRunLoading] = useState(false);
  const [dryRunData, setDryRunData] = useState(null);
  const [dryRunError, setDryRunError] = useState('');

  // Import progress & results
  const [importing, setImporting] = useState(false);
  const [progress, setProgress] = useState(0);
  const [results, setResults] = useState({ imported: 0, updated: 0, skipped: 0, reward_points_imported: 0, errors: [] });

  // Auth guard
  useEffect(() => {
    const toLogin = () => {
      router.push('/commander/login').catch((e) => console.warn('[App] Handled promise rejection:', e?.message || e));
    };
    const stored = getStaffSession();
    if (!stored) { toLogin(); return; }
    try {
      const sd = JSON.parse(stored);
      if (!sd?.venue_id) { toLogin(); return; }
      if (isManagerRole(sd)) setVenueId(sd.venue_id);
      setAuthReady(true);
    } catch {
      toLogin();
    }
  }, [router]);

  const processFile = (file) => {
    if (!file) return;
    setFileError('');
    setTdtPreview(null);
    setTdtCopied(false);
    setSwitcherSummary(null);
    setFileName(file.name);
    const reader = new FileReader();
    reader.onload = (evt) => {
      const text = evt.target?.result;
      const detectedSource = detectMigrationSource(text, file.name);
      if (detectedSource === 'tournament_director_tdt') {
        const tdtReport = parseSwitcherMigrationInput(text, { fileName: file.name });
        if (!tdtReport.blindStructure?.length) {
          setFileError('No Blind Structure Levels Found In Tournament Director (.tdt) File');
          return;
        }
        setTdtPreview(tdtReport);
        return;
      }

      const data = parseCSV(text);
      if (!data.headers.length || !data.rows.length) {
        setFileError('CSV File Must Contain A Header Row And At Least One Member Row');
        return;
      }
      const autoReport = parseSwitcherMigrationInput(text, { fileName: file.name });
      setSwitcherSummary(autoReport);
      setCsvData(data);
      // A PokerAtlas, Bravo or TableCaptain export picks its own preset on upload.
      const mappedPresetFromSource =
        detectedSource === 'bravo_csv'
          ? 'bravo_poker'
          : detectedSource === 'pokeratlas_csv'
            ? 'poker_atlas'
            : detectedSource === 'tablecaptain_csv'
              ? 'table_captain'
              : null;
      const detected = vendorPreset === 'generic_csv'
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
      setMapping(autoMap);
      setDryRunData(null);
      setDryRunError('');
      setStep(2);
    };
    reader.onerror = () => {
      setFileError('Could Not Read Selected File');
    };
    reader.readAsText(file);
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
    const headers = [
      'First Name', 'Last Name', 'Phone', 'Email', 'Member Number',
      'Membership Tier', 'Membership Expires', 'Account Status', 'DOB', 'Time Balance', 'Comp Balance', 'Starting Reward Points',
      'Address', 'City', 'State', 'ZIP', 'Notes',
    ];
    const sample1 = [
      'Jordan', 'Taylor', '555-234-5678', 'jordan.taylor@example.com', 'CLUB-10001',
      'monthly', '2027-01-31', 'active', '1988-05-14', '120', '25.00', '150',
      '100 Main St', 'Austin', 'TX', '78701', 'VIP Regular',
    ];
    const sample2 = [
      'Morgan', 'Reed', '555-987-6543', 'morgan.reed@example.com', 'CLUB-10002',
      'yearly', '2027-12-31', 'active', '1991-11-02', '60', '10.50', '500',
      '200 Oak Ave', 'Dallas', 'TX', '75201', 'Prefers 2/5 NLH',
    ];
    const csv = [headers, sample1, sample2].map((r) => r.map(escapeCsvCell).join(',')).join('\r\n');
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
  const hasRequired = REQUIRED_FIELDS.every((f) => mappedFields.includes(f));

  const { validRows, sourceRows, invalidCount, invalidRows } = useMemo(() => {
    const mapped = csvData.rows.map((row) => {
      const obj = {};
      Object.entries(mapping || {}).forEach(([colIdx, field]) => {
        const val = row[parseInt(colIdx, 10)];
        if (field && val !== undefined && val !== '') {
          obj[field] = val;
        }
      });
      return obj;
    });
    const valid = [];
    const sourceRows = [];
    // A row without a first or last name is not sent, but it is reported as
    // skipped with its reason; it used to vanish from the results (QA 2026-12-07).
    const invalid = [];
    mapped.forEach((r, idx) => {
      if (r.first_name && r.last_name) {
        valid.push(r);
        sourceRows.push(idx + 1);
        return;
      }
      invalid.push({
        row: idx + 1,
        name: `${r.first_name || ''} ${r.last_name || ''}`.trim() || `Row ${idx + 1}`,
        reason: `Skipped: ${!r.first_name && !r.last_name ? 'First And Last Name Are' : (!r.first_name ? 'First Name Is' : 'Last Name Is')} Missing`,
        raw: r,
      });
    });
    return { validRows: valid, sourceRows, invalidCount: invalid.length, invalidRows: invalid };
  }, [csvData.rows, mapping]);

  // Run server-side dry-run preview whenever entering Step 3 or switching dedupMode
  useEffect(() => {
    if (step !== 3 || !venueId || validRows.length === 0) return;
    let cancelled = false;
    const runPreview = async () => {
      setDryRunLoading(true);
      setDryRunError('');
      try {
        const totalChunks = Math.ceil(validRows.length / BATCH_SIZE);
        let would_import = 0;
        let would_update = 0;
        let would_skip = 0;
        let invalid = 0;
        const duplicates = [];
        const errors = [];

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
          for (const dup of asArray(chunkData.duplicates)) {
            if (duplicates.length < 50) duplicates.push(dup);
          }
          for (const errItem of asArray(chunkData.errors)) {
            errors.push(errItem);
          }
        }
        if (!cancelled) {
          setDryRunData({
            dry_run: true,
            would_import,
            would_update,
            would_skip,
            invalid,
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
  }, [step, venueId, validRows, dedupMode]);

  const startImport = async () => {
    if (!venueId || validRows.length === 0 || importing) return;
    setStep(4);
    setImporting(true);
    setProgress(0);

    let imported = 0;
    let updated = 0;
    let skipped = invalidRows.length;
    let rewardPointsImported = 0;
    const allErrors = [...invalidRows];

    const totalChunks = Math.ceil(validRows.length / BATCH_SIZE);

    for (let c = 0; c < totalChunks; c++) {
      const start = c * BATCH_SIZE;
      const chunk = validRows.slice(start, start + BATCH_SIZE);

      try {
        const res = await commanderFetch('/api/commander/members/import', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            venue_id: venueId,
            rows: chunk,
            on_duplicate: dedupMode,
            dry_run: false,
            row_offset: start,
          }),
        });
        const json = await readJson(res);
        if (res.status >= 500 || (res.ok && !json?.success)) throw new Error('Unconfirmed Batch');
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
          imported += Number(payload.imported || 0);
          updated += Number(payload.updated || 0);
          skipped += Number(payload.skipped || 0);
          rewardPointsImported += Number(payload.reward_points_imported || 0);
          const chunkErrs = asArray(payload.errors);
          for (const e of chunkErrs) {
            allErrors.push({ ...e, row: sourceRows[e.row - 1] });
          }
        }
      } catch {
        for (let i = start; i < validRows.length; i++) {
          const r = validRows[i];
          allErrors.push({
            row: sourceRows[i],
            name: `${r.first_name} ${r.last_name}`,
            reason: i < start + chunk.length
              ? 'Import Outcome Unknown. Check The Roster Before Retrying.'
              : 'Not Submitted After Interrupted Batch',
            raw: r,
          });
        }
        break;
      }

      setProgress(Math.round(((c + 1) / totalChunks) * 100));
    }

    setResults({ imported, updated, skipped, reward_points_imported: rewardPointsImported, errors: allErrors });
    setImporting(false);
    setStep(5);
    if (imported > 0 || updated > 0) broadcastChange('members');
  };

  const downloadErrorReportCSV = () => {
    if (!results.errors.length) return;
    const headers = ['Row', 'Name', 'Error Reason', 'Email', 'Phone', 'Member Number'];
    const lines = [headers.map(escapeCsvCell).join(',')];
    for (const err of results.errors) {
      const raw = err.raw || {};
      lines.push([
        err.row ?? '',
        err.name || '',
        err.reason || '',
        raw.email || '',
        raw.phone || '',
        raw.member_number || '',
      ].map(escapeCsvCell).join(','));
    }
    const blob = new Blob([`\uFEFF${lines.join('\r\n')}`], { type: 'text/csv;charset=utf-8;' });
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
    setVendorPreset(presetId);
    if (csvData.headers.length > 0) {
      // Same fill-in as upload: preset columns first, then the generic guess.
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
    setDryRunData(null);
    setDryRunError('');
    setProgress(0);
    setResults({ imported: 0, updated: 0, skipped: 0, reward_points_imported: 0, errors: [] });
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
          <h2 className="cmd-pin-gate-title">Access Restricted</h2>
        ) : (
          <div className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans">
            {/* Header */}
            <PageBar
              title="Import Members"
              summary="Bring Your Existing Member List Into Commander In Five Steps: Upload A CSV File, Match Columns, Choose Duplicate Handling, Batch Import Without Rate Limits, And Download Any Error Report."
              status={`Step ${step} Of 5`}
              className="bg-[#0A1829] border-b border-[#445E77] px-4 py-1.5"
            >
              <div className="flex flex-wrap items-center gap-2">
                <SatinButton
                  variant="primary"
                  type="button"
                  onClick={() => router.push('/commander/switchover')}
                  data-testid="open-competitor-switchover-btn"
                  className="min-h-[44px] inline-flex items-center gap-1.5 px-3 py-1.5 text-[#F2F7FF] rounded-lg text-xs font-semibold transition-colors"
                >
                  <Sparkles className="w-3.5 h-3.5" /> 1-Click Room Switchover
                </SatinButton>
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
              {/* STEP 1: Upload */}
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
                      Switching From Another System? Pick Your Export Format To Auto-Map Member Columns Instantly.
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
                      {dragging ? 'Drop CSV File Here' : 'Upload CSV File'}
                    </h2>
                    <p className="text-sm text-[#BDD0E2] mb-4">
                      Drag And Drop Or Tap To Select A CSV File With Member Data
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
                      accept=".csv,.txt,.tdt,text/csv,application/xml,text/xml"
                      className="hidden"
                      onChange={handleFileInput}
                    />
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
                      <div className="flex flex-wrap gap-2">
                        <SatinButton
                          variant="primary"
                          size="sm"
                          onClick={async () => {
                            try {
                              await navigator.clipboard.writeText(JSON.stringify(tdtPreview.blindStructure, null, 2));
                              setTdtCopied(true);
                            } catch {
                              setTdtCopied(false);
                            }
                          }}
                          className="px-3 py-2 text-xs font-bold"
                        >
                          {tdtCopied ? 'Copied Blind Structure JSON' : 'Copy Commander Blind Structure JSON'}
                        </SatinButton>
                        <SatinButton
                          variant="secondary"
                          size="sm"
                          onClick={() => router.push('/commander/tournaments')}
                          className="px-3 py-2 text-xs font-semibold"
                        >
                          Open Tournament Templates
                        </SatinButton>
                      </div>
                    </div>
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
                    <p className="text-sm text-white">CSV With Headers. Required: First Name, Last Name</p>
                    <p className="text-xs text-[#BDD0E2]">
                      Optional: Phone, Email, Member Number, Tier, Status, DOB, Time Balance, Comp Balance, Starting Reward Points, Address, Notes
                    </p>
                  </div>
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
                      <p className="text-sm text-[#EF4444]">Map Both First Name And Last Name To Continue</p>
                    </div>
                  )}

                  {hasRequired && invalidCount > 0 && (
                    <div className="bg-[#1054AE]/10 border border-[#1054AE]/30 rounded-xl p-3 flex items-center gap-2">
                      <AlertTriangle className="w-5 h-5 text-[#F2F7FF] flex-shrink-0" />
                      <p className="text-xs text-[#F2F7FF]">
                        {invalidCount} Rows Are Missing First Name Or Last Name And Will Be Excluded ({validRows.length} Valid Rows Ready)
                      </p>
                    </div>
                  )}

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
                    <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-4 space-y-2">
                      <p className="text-xs font-bold text-[#9FB3C8] uppercase tracking-wider">
                        Pre-Import Check {validRows.length > BATCH_SIZE ? `(First ${BATCH_SIZE} Rows)` : ''}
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
                      {asArray(dryRunData.errors).length > 0 && (
                        <div className="bg-[#EF4444]/10 border border-[#EF4444]/30 rounded-lg p-2.5 max-h-28 overflow-y-auto space-y-1">
                          {asArray(dryRunData.errors).slice(0, 10).map((e, i) => (
                            <p key={i} className="text-xs text-[#EF4444]">
                              Row {sourceRows[e.row - 1]}: {e.name} - {e.reason}
                            </p>
                          ))}
                        </div>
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
                      onClick={startImport}
                      disabled={importing || validRows.length === 0}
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
                  <p className="text-sm text-[#BDD0E2]">{progress}% Complete</p>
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
