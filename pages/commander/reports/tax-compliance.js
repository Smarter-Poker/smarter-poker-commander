/**
 * Tax Compliance / W-2G
 * /commander/reports/tax-compliance
 * Dark #SmarterDesign compliance console:
 *  - Dynamic hydration-safe tax year dropdown (never hardcoded)
 *  - Accurate W-2G Pending count (!w2g_generated, not gated on withholding_required)
 *  - Saved Payer EIN / Legal Business Name / Venue Address passed on Generate & Reprint
 *  - HTML-escaped W-2G Print sheet without premature win.close()
 *  - Wires PATCH /api/commander/tax/w2g (Player Acknowledgment, Notes, 24% Backup Withholding)
 *  - Manual Jackpot / High Hand Tax Event Entry + YTD Per-Player Summary + Annual 1096/W-2G CSV
 */
import { copyText } from '../../../src/lib/commander/copyText';
import CommanderMetricCard from '../../../src/components/commander/shared/CommanderMetricCard';
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import SEOHead from '../../../src/components/seo/SEOHead';
import {
  FileText, AlertTriangle, CheckCircle2, Loader2, Printer, ChevronDown, ChevronUp, Download,
  Plus, RefreshCw, Search, ShieldCheck, Save, X, Copy, Trophy,
} from 'lucide-react';
import CommanderLayout from '../../../src/components/commander/shared/CommanderLayout';
import CobaltWorkspace, { CobaltSection } from '../../../src/components/commander/shared/CobaltWorkspace';
import PageBar from '../../../src/components/commander/shared/PageBar';
import LoadError from '../../../src/components/commander/shared/LoadError';
import { SatinButton, SatinChip, SatinDialog } from '../../../src/components/commander/shared/Satin';
import ReportEmptyState from '../../../src/components/commander/reports/ReportEmptyState';
import { busEmit } from '../../../src/engine/EventBus';
import { getStaffData } from '../../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../../src/lib/commander/commanderFetch';
import { useCommanderSync } from '../../../src/lib/commander/useCommanderSync';
import { apiData, apiError, apiFailed, asArray, asNumber, asObject, readJson } from '../../../src/lib/commander/apiShape';
import { yearOfKey } from '../../../src/lib/commander/businessDate';
import { useBusinessToday } from '../../../src/hooks/useVenueTimeZone';
import { stripW2gInternalTags } from '../../../src/lib/commander/irsEfileExport';
import { buildRestrictedW2gWorksheet, closeRestrictedWorksheet, normalizeTaxpayerTin, printRestrictedWorksheet } from '../../../src/lib/commander/restrictedW2gWorksheet';
import { canDo } from '../../../src/lib/commander/promotionRoles';
import { parseLeaguePrizeTaxTag } from '../../../src/lib/commander/leagueEscrow';
import { HARDWARE_SCAN_EVENT, isMemberCardScan } from '../../../src/lib/commander/hardwareWedge';
import { playScanTone, recordScanTelemetry } from '../../../src/lib/commander/scanFeedback';

const W2gFilingQueuePanel = dynamic(
  () => import('../../../src/components/commander/promotions/W2gFilingQueuePanel'),
  { ssr: false }
);
const PaperlessW2gFirePanel = dynamic(
  () => import('../../../src/components/commander/tax/PaperlessW2gFirePanel'),
  { ssr: false }
);
const Promo1099MiscPanel = dynamic(
  () => import('../../../src/components/commander/tax/Promo1099MiscPanel'),
  { ssr: false }
);
const IrsFilingAnd8027Panel = dynamic(
  () => import('../../../src/components/commander/tax/IrsFilingAnd8027Panel'),
  { ssr: false }
);

const EVENT_TYPE_OPTIONS = [
  { value: 'tournament_win', label: 'Tournament Win' },
  { value: 'high_hand', label: 'High Hand Promotion' },
  { value: 'bad_beat_jackpot', label: 'Bad Beat Jackpot' },
  { value: 'cash_jackpot', label: 'Cash Game Jackpot' },
  { value: 'promotion', label: 'Poker Room Promotion' },
  { value: 'other', label: 'Other Reportable Win' },
];

function extractErrorMessage(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) return json.error.message.trim();
  return fallback;
}

function formatMoney(v) {
  return `$${asNumber(v, 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export default function TaxCompliance() {
  useEffect(() => { busEmit.sessionStart('commander-reports-tax-compliance'); }, []);
  const router = useRouter();
  const today = useBusinessToday();

  const [staff, setStaff] = useState(null);
  const [staffChecked, setStaffChecked] = useState(false);

  const [year, setYear] = useState(0);
  const [filter, setFilter] = useState('all'); // all | pending | generated
  const [viewMode, setViewMode] = useState('events'); // events | ytd
  const [search, setSearch] = useState('');

  // Scan Member Card QR -> Instant W-2G Tax Compliance Filter
  useEffect(() => {
    const vid = staff?.venue_id || getStaffData()?.venue_id || null;
    if (!vid) return undefined;
    const onHardwareScan = async (event) => {
      if (event?.defaultPrevented) return;
      const parsed = event?.detail;
      if (!isMemberCardScan(parsed)) return;
      const code = parsed.code || parsed.raw;
      if (!code) return;
      event.preventDefault();
      try {
        const res = await commanderFetch('/api/commander/members/scan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ qr_code: code, venue_id: vid, record_visit: false }),
        });
        const json = await readJson(res);
        const member = apiData(json).member;
        if (!res.ok || !json?.success || !member?.id) {
          playScanTone('error');
          return;
        }
        const fullName = `${member.first_name || ''} ${member.last_name || ''}`.trim();
        if (fullName) {
          playScanTone('success');
          setSearch(fullName);
          recordScanTelemetry({
            venueId: vid,
            eventType: 'report_qr_filter',
            message: `Tax Compliance QR Filter: ${fullName}`,
            memberId: member.id,
          });
        }
      } catch {
        playScanTone('error');
      }
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
  }, [staff?.venue_id]);

  const [events, setEvents] = useState([]);
  const [ytdPlayers, setYtdPlayers] = useState([]);
  const [promo1099Misc, setPromo1099Misc] = useState(null);
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  // Saved Payer EIN & Legal Info
  const [payerName, setPayerName] = useState('');
  const [payerEin, setPayerEin] = useState('');
  const [payerAddress, setPayerAddress] = useState('');
  const [showPayerConfig, setShowPayerConfig] = useState(false);
  const [savingPayer, setSavingPayer] = useState(false);

  // Per-row actions
  const [expandedId, setExpandedId] = useState(null);
  const [generating, setGenerating] = useState(null);
  const [updatingId, setUpdatingId] = useState(null);
  const [notesDraft, setNotesDraft] = useState({});
  const [restrictedPrint, setRestrictedPrint] = useState(null);
  const [printingRestricted, setPrintingRestricted] = useState(false);
  const printPanelRef = useRef(null);
  const tinInput = useRef(null);
  const birthInput = useRef(null);
  const winnerAddressInput = useRef(null);
  const firstIdentificationInput = useRef(null);
  const secondIdentificationInput = useRef(null);
  const generatingRef = useRef(false);
  const patchingRef = useRef(false);
  const creatingEventRef = useRef(false);

  // Manual Tax Event Modal
  const [showAddModal, setShowAddModal] = useState(false);
  const [creatingEvent, setCreatingEvent] = useState(false);
  const [newEvent, setNewEvent] = useState({
    player_name: '',
    event_type: 'high_hand',
    event_date: '',
    gross_amount: '',
    buy_in: '0',
    tin_status: '',
    notes: '',
  });

  const [toast, setToast] = useState(null);
  const [exportingPacketFormat, setExportingPacketFormat] = useState(null);
  const [exportingAuditPackFormat, setExportingAuditPackFormat] = useState(null);
  const [exportingEfileFormat, setExportingEfileFormat] = useState(null);
  const [irisFormType, setIrisFormType] = useState('W-2G');
  const [irisApproverPin, setIrisApproverPin] = useState('');
  const [exportingIrisXml, setExportingIrisXml] = useState(false);
  const [exportingForm8027, setExportingForm8027] = useState(false);
  const [downloadingRegulatoryFormat, setDownloadingRegulatoryFormat] = useState('');
  const [downloadingWitness, setDownloadingWitness] = useState(false);
  const [witnessSummary, setWitnessSummary] = useState(null);
  const [witnessLoading, setWitnessLoading] = useState(false);
  const [deliveryMethodDraft, setDeliveryMethodDraft] = useState({});
  const [auditPackReceipt, setAuditPackReceipt] = useState(null);

  useEffect(() => {
    if (!toast) return undefined;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  const currentYear = useMemo(() => {
    const y = yearOfKey(today);
    return Number.isFinite(y) ? y : new Date().getFullYear();
  }, [today]);

  const yearOptions = useMemo(
    () => [currentYear, currentYear - 1, currentYear - 2, currentYear - 3],
    [currentYear]
  );

  useEffect(() => {
    if (today) {
      const y = yearOfKey(today);
      if (Number.isFinite(y)) setYear((prev) => prev || y);
      setNewEvent((prev) => (prev.event_date ? prev : { ...prev, event_date: today }));
    }
  }, [today]);

  useEffect(() => {
    try {
      const s = getStaffData();
      if (s?.venue_id) {
        setStaff(s);
      } else {
        router.push('/commander/login').catch(() => {});
      }
    } catch {
      router.push('/commander/login').catch(() => {});
    }
    setStaffChecked(true);
  }, [router]);

  const fetchEvents = useCallback(async (signal) => {
    if (!staffChecked || !year) return;
    if (!staff?.venue_id) {
      setLoading(false);
      setLoadError('Missing Venue Context. Please Sign In Again.');
      return;
    }

    setLoading(true);
    try {
      // The whole tax year is loaded once. All / Pending / Generated only
      // narrows the list on screen, so the summary cards, the YTD table and the
      // annual 1096 export keep describing the full year.
      const params = new URLSearchParams({
        venue_id: String(staff.venue_id),
        year: String(year),
        limit: '5000',
      });

      const res = await commanderFetch(`/api/commander/tax/w2g?${params.toString()}`, { signal });
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (apiFailed(res, json)) {
        setEvents([]);
        setSummary(null);
        setYtdPlayers([]);
        setPromo1099Misc(null);
        setLoadError(apiError(res, json, 'Taxable Events'));
        return;
      }

      const payload = apiData(json);
      const list = asArray(payload.events);
      const venueInfo = asObject(payload.venue);
      setEvents(list);
      setSummary(asObject(payload.summary));
      setYtdPlayers(asArray(payload.ytd_by_player));
      setPromo1099Misc(payload.promo_1099_misc ? asObject(payload.promo_1099_misc) : null);

      // L-01: Seed payer info strictly from server API response (never cache plaintext EIN in localStorage)
      try { localStorage.removeItem(`commander_payer_ein_${staff.venue_id}`); } catch { /* ignore */ }
      setPayerName((prev) => prev || venueInfo.name || staff.venue_name || '');
      setPayerAddress((prev) => prev || venueInfo.address || '');
      setPayerEin((prev) => prev || venueInfo.payer_ein || '');

      const drafts = {};
      list.forEach((evt) => { drafts[evt.id] = stripW2gInternalTags(evt.notes || ''); });
      setNotesDraft(drafts);
      setLoadError('');
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setLoadError('Could Not Load Taxable Events');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [staffChecked, staff, year]);

  useEffect(() => {
    const controller = new AbortController();
    fetchEvents(controller.signal);
    return () => controller.abort();
  }, [fetchEvents]);

  const fetchChainWitness = useCallback(async (signal) => {
    if (!staffChecked || !staff?.venue_id || !year) return;
    setWitnessLoading(true);
    try {
      const params = new URLSearchParams({
        venue_id: String(staff.venue_id),
        startDate: `${year}-01-01`,
        endDate: `${year}-12-31`,
      });
      const res = await commanderFetch(`/api/commander/reports/audit-witness?${params.toString()}`, { signal });
      if (signal?.aborted) return;
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setWitnessSummary(null);
        return;
      }
      const payload = apiData(json);
      const witness = asObject(payload.witness);
      const verification = asObject(payload.verification);
      const anchorCount = asNumber(witness.anchor_count, 0);
      const chainStatus = witness.status === 'broken' || (anchorCount > 0 && (!witness.all_verified || verification.valid === false))
        ? 'broken'
        : (anchorCount > 0 && witness.all_verified && verification.valid !== false ? 'verified' : 'unanchored');
      setWitnessSummary({
        status: chainStatus,
        anchor_count: anchorCount,
        signed: Boolean(witness.signed),
        merkle_root: typeof witness.merkle_root === 'string' ? witness.merkle_root : '',
        start_date: `${year}-01-01`,
        end_date: `${year}-12-31`,
      });
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setWitnessSummary(null);
    } finally {
      if (!signal?.aborted) setWitnessLoading(false);
    }
  }, [staffChecked, staff, year]);

  useEffect(() => {
    const controller = new AbortController();
    fetchChainWitness(controller.signal);
    return () => controller.abort();
  }, [fetchChainWitness]);

  useCommanderSync(staff?.venue_id || '', () => fetchEvents(), {
    entities: ['tables', 'waitlist', 'cashier', 'tournaments'],
  });

  useEffect(() => { setRestrictedPrint(null); }, [staff?.venue_id]);

  useEffect(() => {
    if (restrictedPrint) printPanelRef.current?.scrollIntoView({ block: 'nearest' });
  }, [restrictedPrint]);

  const printW2G = async (event) => {
    event.preventDefault();
    if (!restrictedPrint?.w2g || printingRestricted) return;
    const enteredTin = tinInput.current?.value || '';
    if (enteredTin && !normalizeTaxpayerTin(enteredTin)) {
      setToast({ type: 'error', msg: 'Enter A Nine-Digit Taxpayer ID.' });
      return;
    }
    const win = window.open('', '_blank', 'width=820,height=1000');
    if (!win) {
      setToast({ type: 'error', msg: 'Allow Pop-Ups For This Site To Print The Restricted Copies.' });
      return;
    }
    const enteredDob = birthInput.current?.value;
    const winnerAddress = winnerAddressInput.current?.value;
    const firstIdentification = firstIdentificationInput.current?.value;
    const secondIdentification = secondIdentificationInput.current?.value;
    setPrintingRestricted(true);
    try {
      win.opener = null;
      const res = await commanderFetch('/api/commander/tax/w2g', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'read_print_worksheet', tax_event_id: restrictedPrint.id }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        closeRestrictedWorksheet(win);
        setRestrictedPrint(null);
        setToast({ type: 'error', msg: extractErrorMessage(json, 'Could Not Authorize Restricted Printing.') });
        return;
      }
      const html = buildRestrictedW2gWorksheet(apiData(json).w2g, {
        tin: enteredTin,
        dateOfBirth: enteredDob,
        winnerAddress,
        firstIdentification,
        secondIdentification,
        origin: window.location.origin,
        reprint: restrictedPrint.reprint,
      });
      setRestrictedPrint(null);
      await printRestrictedWorksheet(win, html);
    } catch {
      closeRestrictedWorksheet(win);
      setToast({ type: 'error', msg: 'Could Not Print The Restricted Copies.' });
    } finally {
      setPrintingRestricted(false);
    }
  };

  const handleSavePayer = async () => {
    if (!staff?.venue_id || savingPayer) return;
    setSavingPayer(true);
    try {
      const res = await commanderFetch('/api/commander/tax/w2g', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'save_payer',
          venue_id: staff.venue_id,
          payer_name: payerName.trim(),
          payer_ein: payerEin.trim(),
          payer_address: payerAddress.trim(),
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setToast({ type: 'error', msg: extractErrorMessage(json, 'Failed To Save Payer Details') });
        return;
      }
      const saved = asObject(apiData(json).venue);
      if (saved.payer_ein) setPayerEin(saved.payer_ein);
      setToast({ type: 'success', msg: 'Payer Details Saved' });
    } catch {
      setToast({ type: 'error', msg: 'Could Not Save Payer Details' });
    } finally {
      setSavingPayer(false);
    }
  };

  const handlePayerEinChange = (val) => {
    setPayerEin(val);
  };

  const handleGenerate = async (eventId) => {
    if (!eventId || generatingRef.current) return;
    generatingRef.current = true;
    setGenerating(eventId);
    try {
      const res = await commanderFetch('/api/commander/tax/w2g', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tax_event_id: eventId,
          payer_name: payerName.trim() || undefined,
          payer_ein: payerEin.trim() || undefined,
          payer_address: payerAddress.trim() || undefined,
          save_payer_info: Boolean(payerEin.trim() || payerName.trim() || payerAddress.trim()),
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setToast({ type: 'error', msg: extractErrorMessage(json, `Failed To Generate W-2G (${res.status})`) });
        return;
      }
      setRestrictedPrint({ w2g: apiData(json).w2g, reprint: false, id: eventId });
      setToast({ type: 'success', msg: 'Tax Worksheet Ready For Restricted Printing.' });
      fetchEvents();
    } catch {
      setToast({ type: 'error', msg: 'Could Not Connect To Server' });
    } finally {
      generatingRef.current = false;
      setGenerating(null);
    }
  };

  const handlePatchEvent = async (eventId, patchBody, successMessage) => {
    if (!eventId || patchingRef.current) return;
    patchingRef.current = true;
    setUpdatingId(eventId);
    try {
      const res = await commanderFetch('/api/commander/tax/w2g', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tax_event_id: eventId, ...patchBody }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setToast({ type: 'error', msg: extractErrorMessage(json, 'Failed To Update Tax Event') });
        return;
      }
      setToast({ type: 'success', msg: successMessage });
      fetchEvents();
    } catch {
      setToast({ type: 'error', msg: 'Could Not Update Tax Event' });
    } finally {
      patchingRef.current = false;
      setUpdatingId(null);
    }
  };

  const handleDownloadIrsEfile = async (format) => {
    if (!staff?.venue_id || exportingEfileFormat) return;
    const targetYear = year || currentYear;
    const safeFormat = format === 'fire-txt' ? 'fire-txt' : 'iris-csv';
    setExportingEfileFormat(safeFormat);
    try {
      const params = new URLSearchParams({
        venue_id: String(staff.venue_id),
        year: String(targetYear),
        format: safeFormat,
      });
      const res = await commanderFetch(`/api/commander/tax/w2g?${params.toString()}`);
      if (!res.ok) {
        const errJson = await readJson(res);
        setToast({
          type: 'error',
          msg: extractErrorMessage(errJson, `Failed To Download IRS Batch File (${res.status})`),
        });
        return;
      }
      const text = await res.text();
      const isFire = safeFormat === 'fire-txt';
      const blob = new Blob([isFire ? text : `\uFEFF${text}`], {
        type: isFire ? 'text/plain;charset=utf-8;' : 'text/csv;charset=utf-8;',
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = isFire ? `irs-fire-w2g-${targetYear}.txt` : `irs-iris-w2g-${targetYear}.csv`;
      link.style.display = 'none';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => { try { URL.revokeObjectURL(url); } catch { /* ignore */ } }, 1000);
      setToast({
        type: 'success',
        msg: isFire ? `IRS FIRE W-2G File Downloaded For ${targetYear}` : `IRS IRIS W-2G CSV Downloaded For ${targetYear}`,
      });
    } catch {
      setToast({ type: 'error', msg: 'Could Not Download IRS W-2G Batch File' });
    } finally {
      setExportingEfileFormat(null);
    }
  };

  const handleDownloadIrisXml = async () => {
    if (!staff?.venue_id || exportingIrisXml) return;
    const targetYear = year || currentYear;
    const pin = irisApproverPin.trim();
    setExportingIrisXml(true);
    try {
      const headers = { 'Content-Type': 'application/json' };
      if (pin) headers['x-approver-pin'] = pin;
      const res = await commanderFetch('/api/tax/iris-export', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          venue_id: staff.venue_id,
          year: targetYear,
          form_type: irisFormType,
          ...(pin ? { approver_pin: pin } : {}),
        }),
      });
      if (!res.ok) {
        const errJson = await readJson(res);
        setToast({
          type: 'error',
          msg: extractErrorMessage(errJson, `Failed To Export IRS IRIS ${irisFormType} XML (${res.status})`),
        });
        return;
      }
      const xmlText = await res.text();
      const blob = new Blob([xmlText], { type: 'application/xml;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `irs-iris-${irisFormType.toLowerCase()}-${staff.venue_id}-${targetYear}.xml`;
      link.style.display = 'none';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => { try { URL.revokeObjectURL(url); } catch { /* ignore */ } }, 1000);
      setIrisApproverPin('');
      setToast({ type: 'success', msg: `IRS IRIS ${irisFormType} XML Downloaded For ${targetYear}` });
    } catch {
      setToast({ type: 'error', msg: 'Could Not Export IRS IRIS XML' });
    } finally {
      setExportingIrisXml(false);
    }
  };

  const handleDownloadForm8027Csv = async () => {
    if (!staff?.venue_id || exportingForm8027) return;
    const targetYear = year || currentYear;
    setExportingForm8027(true);
    try {
      const qs = new URLSearchParams({
        venue_id: String(staff.venue_id),
        year: String(targetYear),
        format: 'csv',
      });
      const res = await commanderFetch(`/api/tax/form-8027?${qs.toString()}`);
      if (!res.ok) {
        const errJson = await readJson(res);
        setToast({
          type: 'error',
          msg: extractErrorMessage(errJson, `Failed To Export Form 8027 / GITCA CSV (${res.status})`),
        });
        return;
      }
      const csvText = await res.text();
      const blob = new Blob([`\uFEFF${csvText}`], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `form-8027-gitca-${staff.venue_id}-${targetYear}.csv`;
      link.style.display = 'none';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => { try { URL.revokeObjectURL(url); } catch { /* ignore */ } }, 1000);
      setToast({ type: 'success', msg: `Form 8027 / GITCA CSV Downloaded For ${targetYear}` });
    } catch {
      setToast({ type: 'error', msg: 'Could Not Export Form 8027 / GITCA CSV' });
    } finally {
      setExportingForm8027(false);
    }
  };

  const handleDownloadRegulatoryExport = async (format, ext, mimeType, okMessage) => {
    if (!staff?.venue_id || downloadingRegulatoryFormat) return;
    const targetYear = year || currentYear;
    setDownloadingRegulatoryFormat(format);
    try {
      const qs = new URLSearchParams({
        venue_id: String(staff.venue_id),
        format,
        tax_year: String(targetYear),
        days: '30',
      });
      const res = await commanderFetch(`/api/commander/compliance/efiling-export?${qs.toString()}`);
      if (!res.ok) {
        const errJson = await readJson(res);
        setToast({
          type: 'error',
          msg: extractErrorMessage(errJson, `Regulatory E-Filing Export Failed (${res.status})`),
        });
        return;
      }
      const text = await res.text();
      const blob = new Blob([text], { type: mimeType });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `commander-${format}-${staff.venue_id}-${targetYear}.${ext}`;
      link.style.display = 'none';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => { try { URL.revokeObjectURL(url); } catch { /* ignore */ } }, 1000);
      setToast({ type: 'success', msg: okMessage });
    } catch {
      setToast({ type: 'error', msg: 'Could Not Download Regulatory E-Filing Export' });
    } finally {
      setDownloadingRegulatoryFormat('');
    }
  };

  const handleRecordDelivery = async (eventId) => {
    if (!eventId || updatingId) return;
    const method = deliveryMethodDraft[eventId] || 'handed';
    setUpdatingId(eventId);
    try {
      const res = await commanderFetch('/api/commander/tax/w2g', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'record_delivery',
          tax_event_id: eventId,
          delivery_method: method,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setToast({ type: 'error', msg: extractErrorMessage(json, 'Failed To Record W-2G Delivery Receipt') });
        return;
      }
      setToast({ type: 'success', msg: 'W-2G Delivery Receipt Recorded' });
      fetchEvents();
    } catch {
      setToast({ type: 'error', msg: 'Could Not Record W-2G Delivery Receipt' });
    } finally {
      setUpdatingId(null);
    }
  };

  const handleDownloadChainWitness = async () => {
    if (!staff?.venue_id || downloadingWitness) return;
    const targetYear = year || currentYear;
    setDownloadingWitness(true);
    try {
      const params = new URLSearchParams({
        venue_id: String(staff.venue_id),
        startDate: `${targetYear}-01-01`,
        endDate: `${targetYear}-12-31`,
        download: '1',
      });
      const res = await commanderFetch(`/api/commander/reports/audit-witness?${params.toString()}`);
      if (!res.ok) {
        const errJson = await readJson(res);
        setToast({ type: 'error', msg: extractErrorMessage(errJson, 'Audit Chain Witness Unavailable') });
        return;
      }
      const json = await readJson(res);
      if (!json?.success) {
        setToast({ type: 'error', msg: extractErrorMessage(json, 'Audit Chain Witness Unavailable') });
        return;
      }
      const payload = apiData(json);
      const witness = asObject(payload.witness);
      const verification = asObject(payload.verification);
      const anchorCount = asNumber(witness.anchor_count, 0);
      const chainStatus = witness.status === 'broken' || (anchorCount > 0 && (!witness.all_verified || verification.valid === false))
        ? 'broken'
        : (anchorCount > 0 && witness.all_verified && verification.valid !== false ? 'verified' : 'unanchored');
      setWitnessSummary({
        status: chainStatus,
        anchor_count: anchorCount,
        signed: Boolean(witness.signed),
        merkle_root: typeof witness.merkle_root === 'string' ? witness.merkle_root : '',
        start_date: `${targetYear}-01-01`,
        end_date: `${targetYear}-12-31`,
      });
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `audit-chain-witness-${targetYear}.json`;
      link.style.display = 'none';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => { try { URL.revokeObjectURL(url); } catch { /* ignore */ } }, 1000);
      setToast({ type: 'success', msg: 'Signed Audit Chain Witness Receipt Downloaded' });
    } catch {
      setToast({ type: 'error', msg: 'Could Not Download Audit Chain Witness' });
    } finally {
      setDownloadingWitness(false);
    }
  };

  const handleCopyMerkleRoot = async () => {
    const root = witnessSummary?.merkle_root || '';
    if (!root) return;
    try {
      if (!await copyText(root)) throw new Error('Clipboard Unavailable');
      setToast({ type: 'success', msg: 'Merkle Root Copied To Clipboard' });
    } catch {
      setToast({ type: 'error', msg: 'Could Not Copy Merkle Root' });
    }
  };

  const handleCreateManualEvent = async (e) => {
    e.preventDefault();
    if (!staff?.venue_id || creatingEventRef.current || creatingEvent) return;
    creatingEventRef.current = true;
    setCreatingEvent(true);
    try {
      const res = await commanderFetch('/api/commander/tax/w2g', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'create_event',
          venue_id: staff.venue_id,
          player_name: newEvent.player_name.trim(),
          event_type: newEvent.event_type,
          event_date: newEvent.event_date || today,
          gross_amount: parseFloat(newEvent.gross_amount),
          buy_in: parseFloat(newEvent.buy_in || '0'),
          tin_status: newEvent.tin_status || null,
          notes: newEvent.notes.trim(),
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setToast({ type: 'error', msg: extractErrorMessage(json, 'Failed To Record Tax Event') });
        return;
      }
      setToast({ type: 'success', msg: 'Reportable Tax Event Recorded' });
      setShowAddModal(false);
      // An event dated in another tax year is saved there; switch to that year
      // so the new record is on screen instead of seeming to vanish.
      const savedYear = yearOfKey(newEvent.event_date || today);
      const switchingYear = Number.isFinite(savedYear) && savedYear !== year && yearOptions.includes(savedYear);
      if (switchingYear) setYear(savedYear);
      setNewEvent({
        player_name: '',
        event_type: 'high_hand',
        event_date: today || '',
        gross_amount: '',
        buy_in: '0',
        tin_status: '',
        notes: '',
      });
      // A year switch reloads through the year effect; a second read for the
      // old year could land last and put the wrong year back on screen.
      if (!switchingYear) fetchEvents();
    } catch {
      setToast({ type: 'error', msg: 'Failed To Record Tax Event' });
    } finally {
      creatingEventRef.current = false;
      setCreatingEvent(false);
    }
  };

  const reprintW2G = async (evt) => {
    if (generatingRef.current) return;
    generatingRef.current = true;
    try {
      const res = await commanderFetch('/api/commander/tax/w2g', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'read_print_worksheet', tax_event_id: evt.id }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setToast({ type: 'error', msg: extractErrorMessage(json, 'Could Not Load The Restricted Worksheet.') });
        return;
      }
      setRestrictedPrint({ w2g: apiData(json).w2g, reprint: true, id: evt.id });
    } catch {
      setToast({ type: 'error', msg: 'Could Not Load The Restricted Worksheet.' });
    } finally {
      generatingRef.current = false;
    }
  };

  const filteredEvents = useMemo(() => {
    const q = search.trim().toLowerCase();
    const byStatus = filter === 'pending'
      ? events.filter((e) => !e.w2g_generated)
      : filter === 'generated'
        ? events.filter((e) => e.w2g_generated)
        : filter === 'league'
          ? events.filter((e) => Boolean(parseLeaguePrizeTaxTag(e.notes)))
          : events;
    if (!q) return byStatus;
    return byStatus.filter((e) => {
      const leagueTag = parseLeaguePrizeTaxTag(e.notes);
      return String(e.player_name || '').toLowerCase().includes(q)
        || String(e.event_type || '').toLowerCase().includes(q)
        || String(e.notes || '').toLowerCase().includes(q)
        || (leagueTag && leagueTag.label.toLowerCase().includes(q));
    });
  }, [events, search, filter]);

  const filteredYtd = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return ytdPlayers;
    return ytdPlayers.filter((p) => String(p.player_name || '').toLowerCase().includes(q));
  }, [ytdPlayers, search]);

  const handleExport1096Csv = async () => {
    const { downloadCsv } = await import('../../../src/lib/commander/reportExport');
    downloadCsv({
      filename: `w2g-1096-summary-${year}.csv`,
      sections: [
        {
          title: `Form 1096 / Annual W-2G Filing Summary - Tax Year ${year}`,
          headers: ['Payer Name', 'Payer EIN', 'Payer Address', 'Total Events', 'Generated', 'Pending', 'Total Gross', 'Total Net Reportable', 'Total Federal Withheld'],
          rows: [[
            payerName || staff?.venue_name || '',
            payerEin || '',
            payerAddress || '',
            asNumber(summary?.total_events),
            asNumber(summary?.w2g_generated_count),
            asNumber(summary?.w2g_pending_count),
            formatMoney(summary?.total_gross),
            formatMoney(summary?.total_net),
            formatMoney(summary?.total_withholding),
          ]],
        },
        {
          title: 'Individual W-2G Events',
          headers: ['Date Won', 'Winner Name', 'Event Type', 'Gross Proceeds', 'Buy-In / Wager', 'Box 1 Net Reportable', 'Box 4 Federal Withheld', 'W-2G Status', 'Player Acknowledged', 'Notes'],
          rows: events.map((e) => [
            e.event_date,
            e.player_name,
            e.event_type,
            formatMoney(e.gross_amount),
            formatMoney(e.buy_in),
            formatMoney(e.net_amount),
            formatMoney(e.withholding_amount),
            e.w2g_generated ? 'Generated' : 'Pending',
            e.player_acknowledged ? 'Yes' : 'No',
            e.notes || '',
          ]),
        },
        {
          title: 'YTD Per-Player Summary',
          headers: ['Winner Name', 'Events', 'Total Gross', 'Total Buy-In', 'Total Net Reportable', 'Total Withheld', 'Generated', 'Pending'],
          rows: ytdPlayers.map((p) => [
            p.player_name,
            p.events_count,
            formatMoney(p.total_gross),
            formatMoney(p.total_buyin),
            formatMoney(p.total_net),
            formatMoney(p.total_withholding),
            p.filed_count,
            p.pending_count,
          ]),
        },
      ],
    });
  };

  const handleDownloadTaxPacket = async (format) => {
    if (!staff?.venue_id || exportingPacketFormat) return;
    const targetYear = year || currentYear;
    const safeFormat = format === 'json' ? 'json' : 'csv';
    setExportingPacketFormat(safeFormat);
    try {
      const params = new URLSearchParams({
        year: String(targetYear),
        venue_id: String(staff.venue_id),
        format: safeFormat,
      });
      const res = await commanderFetch(`/api/commander/reports/tax-packet?${params.toString()}`);
      if (!res.ok) {
        const errJson = await readJson(res);
        setToast({
          type: 'error',
          msg: extractErrorMessage(errJson, `Failed To Download Tax Packet (${res.status})`),
        });
        return;
      }

      if (safeFormat === 'csv') {
        const csvText = await res.text();
        const blob = new Blob([`\uFEFF${csvText}`], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `irs-w2g-tax-packet-${targetYear}.csv`;
        link.style.display = 'none';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        setTimeout(() => {
          try { URL.revokeObjectURL(url); } catch { /* ignore */ }
        }, 1000);
        setToast({ type: 'success', msg: `Tax Packet CSV Downloaded For ${targetYear}` });
      } else {
        const json = await readJson(res);
        if (!json?.success) {
          setToast({
            type: 'error',
            msg: extractErrorMessage(json, 'Failed To Export Tax Packet JSON'),
          });
          return;
        }
        const blob = new Blob([JSON.stringify(json.data || json, null, 2)], {
          type: 'application/json;charset=utf-8;',
        });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `irs-w2g-tax-packet-${targetYear}.json`;
        link.style.display = 'none';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        setTimeout(() => {
          try { URL.revokeObjectURL(url); } catch { /* ignore */ }
        }, 1000);
        setToast({ type: 'success', msg: `Tax Packet JSON Downloaded For ${targetYear}` });
      }
    } catch {
      setToast({ type: 'error', msg: 'Could Not Download Tax Packet. Please Try Again.' });
    } finally {
      setExportingPacketFormat(null);
    }
  };

  const handleDownloadAuditPack = async (format) => {
    if (!staff?.venue_id || exportingAuditPackFormat) return;
    const targetYear = year || currentYear;
    const safeFormat = format === 'csv' ? 'csv' : 'json';
    setExportingAuditPackFormat(safeFormat);
    try {
      const params = new URLSearchParams({
        venue_id: String(staff.venue_id),
        startDate: `${targetYear}-01-01`,
        endDate: `${targetYear}-12-31`,
        format: safeFormat,
      });
      const res = await commanderFetch(`/api/commander/reports/regulatory-audit-pack?${params.toString()}`);
      if (!res.ok) {
        const errJson = await readJson(res);
        setToast({
          type: 'error',
          msg: extractErrorMessage(errJson, `Failed To Download Regulatory Audit Pack (${res.status})`),
        });
        return;
      }

      if (safeFormat === 'csv') {
        const headerChecksum = res.headers.get('x-audit-pack-sha256') || '';
        const headerChainHead = res.headers.get('x-audit-chain-head') || 'GENESIS';
        const csvText = await res.text();
        const blob = new Blob([`\uFEFF${csvText}`], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `regulatory-audit-pack-${targetYear}.csv`;
        link.style.display = 'none';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        setTimeout(() => {
          try { URL.revokeObjectURL(url); } catch { /* ignore */ }
        }, 1000);
        setAuditPackReceipt({
          checksum: headerChecksum,
          chainHead: headerChainHead,
          chainValid: res.headers.get('x-audit-chain-valid') === 'true',
          chainBreak: res.headers.get('x-audit-chain-break') || '',
          truncated: res.headers.get('x-audit-pack-truncated') === 'true',
          format: 'CSV',
          year: targetYear,
        });
        setToast({ type: 'success', msg: `Regulatory Audit Pack CSV Downloaded For ${targetYear}` });
      } else {
        const json = await readJson(res);
        if (!json?.success) {
          setToast({
            type: 'error',
            msg: extractErrorMessage(json, 'Failed To Export Regulatory Audit Pack'),
          });
          return;
        }
        const payload = apiData(json);
        const blob = new Blob([JSON.stringify(payload, null, 2)], {
          type: 'application/json;charset=utf-8;',
        });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `regulatory-audit-pack-${targetYear}.json`;
        link.style.display = 'none';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        setTimeout(() => {
          try { URL.revokeObjectURL(url); } catch { /* ignore */ }
        }, 1000);
        setAuditPackReceipt({
          checksum: payload.pack_checksum_sha256 || '',
          chainHead: payload.chain_head_hash || 'GENESIS',
          chainValid: payload.chain_valid === true,
          chainBreak: payload.chain_break?.reason || '',
          truncated: Boolean(payload.summary?.audit_logs_truncated || payload.summary?.tax_events_truncated || payload.summary?.cash_transactions_truncated),
          auditCount: asNumber(payload.summary?.audit_log_count, 0),
          format: 'JSON',
          year: targetYear,
        });
        setToast({ type: 'success', msg: `Regulatory Audit Pack (SHA-256) Downloaded For ${targetYear}` });
      }
    } catch {
      setToast({ type: 'error', msg: 'Could Not Download Regulatory Audit Pack. Please Try Again.' });
    } finally {
      setExportingAuditPackFormat(null);
    }
  };

  const handlePrintLedger = async () => {
    const { openPrintReport } = await import('../../../src/lib/commander/reportExport');
    openPrintReport({
      title: `Annual W-2G / 1096 Tax Ledger - ${year}`,
      subtitle: `Payer EIN: ${payerEin || 'Not Set'}${filter !== 'all' || search.trim() ? ` - Showing ${filteredEvents.length} Of ${events.length} Events (Filtered)` : ''}`,
      venueName: payerName || staff?.venue_name || '',
      orientation: 'landscape',
      summaryPairs: [
        { label: 'Total Events', value: String(asNumber(summary?.total_events)) },
        { label: 'W-2G Pending', value: String(asNumber(summary?.w2g_pending_count)) },
        { label: 'Net Reportable', value: formatMoney(summary?.total_net) },
        { label: 'Total Withheld', value: formatMoney(summary?.total_withholding) },
      ],
      sections: [
        {
          title: 'Reportable Tax Events',
          headers: ['Date', 'Winner', 'Type', 'Gross', 'Buy-In', 'Net', 'Withheld', 'Status', 'Ack'],
          rows: filteredEvents.map((e) => [
            e.event_date,
            e.player_name,
            e.event_type,
            formatMoney(e.gross_amount),
            formatMoney(e.buy_in),
            formatMoney(e.net_amount),
            formatMoney(e.withholding_amount),
            e.w2g_generated ? 'Generated' : 'Pending',
            e.player_acknowledged ? 'Yes' : 'No',
          ]),
        },
      ],
    });
  };

  return (
    <CommanderLayout title="Tax Compliance / W-2G" backHref="/commander/reports">
      <CobaltWorkspace section="reports">
      <SEOHead
        title="Commander - Tax Compliance"
        description="Club Commander IRS Form W-2G And Annual 1096 Compliance Console."
        noindex={true}
      />
      <main className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans">
        <PageBar
          title="Tax Compliance / W-2G"
          summary="Manage Form W-2G Events And Manual Jackpots. Configure Your Payer EIN And Address, Generate Or Reprint Forms, Record Player Acknowledgment, And Export Annual 1096 CSV Reports."
          status={year ? `Tax Year ${year}` : ''}
          className="bg-[#0A1829] border-b border-[#445E77] px-4 py-1.5"
        >
          <div className="flex flex-wrap items-center gap-2 ml-auto">
            <SatinButton
              variant="primary"
              size="sm"
              onClick={() => setShowAddModal(true)}
              className="min-h-[44px] px-3 py-2 text-xs font-bold flex items-center gap-1.5"
            >
              <Plus className="w-4 h-4" aria-hidden="true" /> Log Jackpot / Event
            </SatinButton>
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={handleExport1096Csv}
              className="min-h-[44px] px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
            >
              <Download className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" /> 1096 / W-2G CSV
            </SatinButton>
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={() => window.print()}
              data-no-print=""
              style={{ minHeight: 44 }}
              className="print:hidden min-h-[44px] px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
            >
              <Printer className="w-4 h-4" aria-hidden="true" /> Print Report
            </SatinButton>
            <SatinButton
              variant="primary"
              size="sm"
              onClick={handlePrintLedger}
              className="min-h-[44px] px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
            >
              <Printer className="w-4 h-4" aria-hidden="true" /> Print Ledger
            </SatinButton>
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={() => fetchEvents()}
              className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center"
              aria-label="Refresh Tax Events"
            >
              <RefreshCw className={`w-4 h-4 text-[#BDD0E2] ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            </SatinButton>
          </div>
        </PageBar>

        {restrictedPrint && (
          <form key={restrictedPrint.id} ref={printPanelRef} aria-label="Restricted W-2G Printing"
            onSubmit={printW2G} autoComplete="off"
            className="mx-4 mt-3 p-4 rounded-xl border border-[#445E77] bg-[#0A1829] space-y-3">
            <h2 className="text-base font-bold">Restricted W-2G Printing</h2>
            <p className="text-sm">{restrictedPrint.w2g.winner_name}</p>
            <p className="text-sm">Use A Private Printer. Only The Club Copy Shows The Full Taxpayer ID And Date Of Birth.</p>
            <div className="flex flex-wrap gap-3">
              {restrictedPrint.w2g.tin_status === 'on_file' && (
                <label className="grid gap-1 text-sm">Optional Taxpayer ID
                  <input ref={tinInput} type="password" inputMode="numeric" maxLength={11} spellCheck={false}
                    autoComplete="off" className="p-2 rounded border border-[#445E77] bg-[#040D18]" />
                </label>
              )}
              <label className="grid gap-1 text-sm">Date Of Birth (Optional)
                <input ref={birthInput} type="date" max={today}
                  autoComplete="off" className="p-2 rounded border border-[#445E77] bg-[#040D18]" />
              </label>
              <label className="grid gap-1 text-sm">Winner Mailing Address
                <input ref={winnerAddressInput} maxLength={250} spellCheck={false}
                  className="p-2 rounded border border-[#445E77] bg-[#040D18]" />
              </label>
              <label className="grid gap-1 text-sm">First Identification Type And Number
                <input ref={firstIdentificationInput} type="password" maxLength={100} spellCheck={false}
                  className="p-2 rounded border border-[#445E77] bg-[#040D18]" />
              </label>
              <label className="grid gap-1 text-sm">Second Identification Type And Number
                <input ref={secondIdentificationInput} type="password" maxLength={100} spellCheck={false}
                  className="p-2 rounded border border-[#445E77] bg-[#040D18]" />
              </label>
            </div>
            <div className="flex flex-wrap gap-2">
              <SatinButton type="submit" variant="primary" disabled={printingRestricted}>Print Restricted Copies</SatinButton>
              <SatinButton type="button" variant="secondary" disabled={printingRestricted} onClick={() => setRestrictedPrint(null)}>Cancel</SatinButton>
            </div>
          </form>
        )}

        {toast && (
          <div
            role="status"
            className={`mx-4 mt-3 px-4 py-2.5 rounded-xl border text-xs font-semibold ${
              toast.type === 'success'
                ? 'bg-[#1054AE]/15 border-[#1054AE]/40 text-[#F2F7FF]'
                : 'bg-[#EF4444]/15 border-[#EF4444]/40 text-[#EF4444]'
            }`}
          >
            {toast.msg || toast.text}
          </div>
        )}

        <div className="p-4 space-y-4" data-print-unclip="">
          {/* Controls Strip */}
          <CobaltSection title="Tax Year & Event Filters" data-report-filters="">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={year || currentYear}
                onChange={(e) => setYear(parseInt(e.target.value, 10))}
                aria-label="Tax Year"
                className="px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-xs font-semibold text-white"
              >
                {yearOptions.map((y) => <option key={y} value={y}>{y}</option>)}
              </select>
              {[
                { key: 'all', label: 'all' },
                { key: 'pending', label: 'pending' },
                { key: 'generated', label: 'generated' },
                { key: 'league', label: 'League Season Prize' },
              ].map((f) => (
                <SatinChip
                  key={f.key}
                  selected={filter === f.key}
                  onClick={() => setFilter(f.key)}
                  className="min-h-[44px] px-3.5 py-2 text-xs font-semibold capitalize"
                >
                  {f.label}
                </SatinChip>
              ))}
              <SatinChip
                selected={viewMode === 'ytd'}
                onClick={() => setViewMode(viewMode === 'events' ? 'ytd' : 'events')}
                className="min-h-[44px] px-3.5 py-2 text-xs font-semibold"
              >
                {viewMode === 'ytd' ? 'Viewing: YTD By Player' : 'YTD By Player'}
              </SatinChip>
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={() => setShowPayerConfig(!showPayerConfig)}
                className="min-h-[44px] px-3 py-2 text-xs font-semibold"
              >
                Payer EIN & Address {payerEin ? `(${payerEin})` : '(Configure)'}
              </SatinButton>
            </div>
            <div className="relative">
              <Search className="w-4 h-4 text-[#BDD0E2] absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search Winner..."
                aria-label="Search Taxable Events"
                className="pl-9 pr-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-xs text-white placeholder-[#93A9C0] w-48"
              />
            </div>
          </div>
        </CobaltSection>

          {/* Payer EIN & Legal Address Config Drawer */}
          {showPayerConfig && (
            <div className="bg-[#0A1829] border border-[#1054AE]/50 rounded-xl p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">Payer Legal Details (Printed On All W-2G Forms)</h2>
                <SatinButton variant="ghost" size="sm" onClick={() => setShowPayerConfig(false)} className="min-h-[44px] min-w-[44px] p-2" aria-label="Close Payer Config">
                  <X className="w-4 h-4" aria-hidden="true" />
                </SatinButton>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <label className="text-xs text-[#BDD0E2] space-y-1">
                  <span>Legal Payer Name</span>
                  <input value={payerName} onChange={(e) => setPayerName(e.target.value)} placeholder="Club Legal Name" className="w-full px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-xs text-white" />
                </label>
                <label className="text-xs text-[#BDD0E2] space-y-1">
                  <span>Federal EIN (XX-XXXXXXX)</span>
                  <input value={payerEin} onChange={(e) => handlePayerEinChange(e.target.value)} placeholder="12-3456789" className="w-full px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-xs text-white" />
                </label>
                <label className="text-xs text-[#BDD0E2] space-y-1">
                  <span>Payer Street Address</span>
                  <input value={payerAddress} onChange={(e) => setPayerAddress(e.target.value)} placeholder="Street, City, State ZIP" className="w-full px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-xs text-white" />
                </label>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-xs text-[#93A9C0]">
                  Printed On Every W-2G Form And Reprint, And Used In The 1096 Export.
                </p>
                <SatinButton
                  variant="primary"
                  size="sm"
                  onClick={handleSavePayer}
                  disabled={savingPayer}
                  className="min-h-[44px] px-4 py-2 text-xs font-bold flex items-center gap-1.5"
                >
                  {savingPayer ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" aria-hidden="true" />}
                  Save Payer Details
                </SatinButton>
              </div>
            </div>
          )}

          {/* Summary KPIs */}
          {summary && (
            <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
              {[
                { label: 'Total Events', val: asNumber(summary.total_events) },
                { label: 'W-2G Pending', val: asNumber(summary.w2g_pending_count) },
                { label: 'W-2G Generated', val: asNumber(summary.w2g_generated_count) },
                { label: 'Net Reportable', val: formatMoney(summary.total_net) },
                { label: 'Backup Withheld', val: formatMoney(summary.total_withholding) },
              ].map((c) => (
                <CommanderMetricCard
                  key={c.label}
                  className="p-3.5 text-xl"
                  label={c.label}
                  value={c.val}
                  labelFirst
                />
              ))}
            </div>
          )}
          {summary?.year_truncated === true && (
            <p role="alert" data-year-truncated className="text-xs font-semibold text-[#EF4444]">
              This Tax Year Has More Events Than One Read Can Hold. The Totals Above Are Incomplete; Export By Tournament Or Member.
            </p>
          )}

          {/* 1-Click IRS W-2G & Annual Win/Loss Tax Packet Export Bar */}
          <div className="bg-[#0A1829] border border-[#1054AE]/50 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-[#FFFFFF] flex items-center gap-2">
                <FileText className="w-4 h-4 text-[#F2F7FF]" />
                1-Click IRS W-2G &amp; Annual Win/Loss Tax Packet
              </h2>
              <p className="text-xs text-[#BDD0E2] mt-0.5">
                Export Tax Year {year || currentYear} Reportable W-2G Wins And Per-Player Annual Win/Loss Statements For CPA Filing.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <SatinButton
                variant="primary"
                disabled={Boolean(exportingPacketFormat)}
                onClick={() => handleDownloadTaxPacket('csv')}
                className="min-h-[44px] px-4 py-2 text-xs font-bold flex items-center gap-1.5"
              >
                {exportingPacketFormat === 'csv' ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Download className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
                )}
                Download Tax Packet CSV
              </SatinButton>
              <SatinButton
                variant="secondary"
                disabled={Boolean(exportingPacketFormat)}
                onClick={() => handleDownloadTaxPacket('json')}
                className="min-h-[44px] px-4 py-2 text-xs font-bold flex items-center gap-1.5"
              >
                {exportingPacketFormat === 'json' ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Download className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
                )}
                Download Tax Packet JSON
              </SatinButton>
              <SatinButton
                variant="primary"
                disabled={Boolean(exportingEfileFormat)}
                onClick={() => handleDownloadIrsEfile('iris-csv')}
                className="min-h-[44px] px-4 py-2 text-xs font-bold flex items-center gap-1.5"
              >
                {exportingEfileFormat === 'iris-csv' ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Download className="w-4 h-4" aria-hidden="true" />
                )}
                Download IRS IRIS CSV
              </SatinButton>
              <SatinButton
                variant="secondary"
                disabled={Boolean(exportingEfileFormat)}
                onClick={() => handleDownloadIrsEfile('fire-txt')}
                className="min-h-[44px] px-4 py-2 text-xs font-bold flex items-center gap-1.5"
              >
                {exportingEfileFormat === 'fire-txt' ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Download className="w-4 h-4" aria-hidden="true" />
                )}
                Download IRS FIRE (.txt)
              </SatinButton>
            </div>
          </div>

          {/* Phase 6 (P6-07): Dual-Custody IRS IRIS XML (W-2G / 1099-MISC) & Form 8027 / GITCA Toke Export */}
          <div
            data-testid="irs-iris-xml-and-8027-bar"
            className="bg-[#0A1829] border border-[#445E77] rounded-xl p-4 flex flex-wrap items-center justify-between gap-3"
          >
            <div className="min-w-0">
              <div className="text-sm font-bold text-[#F2F7FF]">Dual-Custody IRS IRIS XML &amp; Form 8027 / GITCA</div>
              <p className="text-xs text-[#BDD0E2] mt-0.5">
                Export Decrypted IRS IRIS XML (W-2G Or 1099-MISC) With Two-Person Co-Sign, Or Download Form 8027 / GITCA Dealer Toke Allocation CSV.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="IRS IRIS Form Type"
                data-testid="iris-xml-form-type"
                value={irisFormType}
                onChange={(e) => setIrisFormType(e.target.value)}
                className="min-h-[44px] rounded-lg bg-[#132A42] border border-[#445E77] px-3 py-2 text-xs font-semibold text-[#F2F7FF]"
              >
                <option value="W-2G">W-2G (Gaming)</option>
                <option value="1099-MISC">1099-MISC (Promotions)</option>
              </select>
              <input
                type="password"
                inputMode="numeric"
                maxLength={6}
                aria-label="Co-Sign Manager PIN"
                data-testid="iris-xml-approver-pin"
                placeholder="Co-Sign Manager PIN"
                value={irisApproverPin}
                onChange={(e) => setIrisApproverPin(e.target.value)}
                className="min-h-[44px] w-40 rounded-lg bg-[#132A42] border border-[#445E77] px-3 py-2 text-xs text-[#F2F7FF]"
              />
              <SatinButton
                variant="primary"
                disabled={exportingIrisXml}
                data-testid="export-irs-iris-xml"
                onClick={handleDownloadIrisXml}
                className="min-h-[44px] px-4 py-2 text-xs font-bold flex items-center gap-1.5"
              >
                {exportingIrisXml ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Download className="w-4 h-4" aria-hidden="true" />
                )}
                Export IRS IRIS XML
              </SatinButton>
              <SatinButton
                variant="secondary"
                disabled={exportingForm8027}
                data-testid="export-form-8027-csv"
                onClick={handleDownloadForm8027Csv}
                className="min-h-[44px] px-4 py-2 text-xs font-bold flex items-center gap-1.5"
              >
                {exportingForm8027 ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Download className="w-4 h-4" aria-hidden="true" />
                )}
                Export Form 8027 / GITCA CSV
              </SatinButton>
            </div>
          </div>

          {/* Direct FinCEN BSA CTR XML 2.0, IRS FIRE Pub. 1220 & Form 5754 Split Schedule Bar */}
          <div className="bg-[#0A1829] border border-[#1054AE]/50 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-[#FFFFFF] flex items-center gap-2">
                <FileText className="w-4 h-4 text-[#F2F7FF]" />
                Direct FinCEN BSA &amp; IRS Regulatory E-Filing Exports
              </h2>
              <p className="text-xs text-[#BDD0E2] mt-0.5">
                Download Upload-Ready FinCEN CTR Batch XML 2.0, 750-Character IRS FIRE Pub. 1220 W-2G Files, And Multi-Entry Form 5754 Split Schedules.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <SatinButton
                variant="primary"
                disabled={Boolean(downloadingRegulatoryFormat)}
                onClick={() =>
                  handleDownloadRegulatoryExport(
                    'fincen_ctr_xml',
                    'xml',
                    'application/xml;charset=utf-8;',
                    'FinCEN CTR Batch XML 2.0 Downloaded'
                  )
                }
                data-testid="efiling-fincen-ctr-xml-btn"
                className="min-h-[44px] px-3.5 py-2 text-xs font-bold flex items-center gap-1.5"
              >
                {downloadingRegulatoryFormat === 'fincen_ctr_xml' ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Download className="w-4 h-4" aria-hidden="true" />
                )}
                FinCEN CTR Batch XML 2.0
              </SatinButton>
              <SatinButton
                variant="secondary"
                disabled={Boolean(downloadingRegulatoryFormat)}
                onClick={() =>
                  handleDownloadRegulatoryExport(
                    'irs_fire_1220',
                    'txt',
                    'text/plain;charset=us-ascii;',
                    `IRS FIRE Pub. 1220 W-2G Downloaded For ${year || currentYear}`
                  )
                }
                data-testid="efiling-irs-fire-1220-btn"
                className="min-h-[44px] px-3.5 py-2 text-xs font-bold flex items-center gap-1.5"
              >
                {downloadingRegulatoryFormat === 'irs_fire_1220' ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Download className="w-4 h-4" aria-hidden="true" />
                )}
                IRS FIRE Pub. 1220 W-2G
              </SatinButton>
              <SatinButton
                variant="secondary"
                disabled={Boolean(downloadingRegulatoryFormat)}
                onClick={() =>
                  handleDownloadRegulatoryExport(
                    'form_5754_csv',
                    'csv',
                    'text/csv;charset=utf-8;',
                    'IRS Form 5754 Split Schedule CSV Downloaded'
                  )
                }
                data-testid="efiling-form-5754-csv-btn"
                className="min-h-[44px] px-3.5 py-2 text-xs font-bold flex items-center gap-1.5"
              >
                {downloadingRegulatoryFormat === 'form_5754_csv' ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Download className="w-4 h-4" aria-hidden="true" />
                )}
                IRS Form 5754 Split CSV
              </SatinButton>
            </div>
          </div>

          <PaperlessW2gFirePanel
            venueId={staff?.venue_id}
            year={year || currentYear}
            events={events}
            payerName={payerName}
            payerEin={payerEin}
            payerAddress={payerAddress}
            onRefresh={() => fetchEvents()}
            onToast={setToast}
          />

          <Promo1099MiscPanel
            venueId={staff?.venue_id}
            year={year || currentYear}
            report={promo1099Misc}
            payerName={payerName}
            payerEin={payerEin}
            search={search}
            onToast={setToast}
          />

          <IrsFilingAnd8027Panel
            venueId={staff?.venue_id}
            year={year || currentYear}
            payerEin={payerEin}
            onToast={setToast}
          />

          {/* 1-Click Regulatory Audit Pack Export Bar (Tamper-Evident SHA-256 Chain) */}
          <div className="bg-[#0A1829] border border-[#1054AE]/50 rounded-xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-sm font-bold text-[#FFFFFF] flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
                  1-Click Regulatory Audit Pack Export
                </h2>
                <p className="text-xs text-[#BDD0E2] mt-0.5">
                  Export SHA-256 Signed Audit Hash Chain, Cage Ledger, And Tax Compliance Events For {year || currentYear}.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <SatinButton
                  variant="primary"
                  disabled={Boolean(exportingAuditPackFormat)}
                  onClick={() => handleDownloadAuditPack('json')}
                  className="min-h-[44px] px-4 py-2 text-xs font-bold flex items-center gap-1.5"
                >
                  {exportingAuditPackFormat === 'json' ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <ShieldCheck className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
                  )}
                  Download Regulatory Audit Pack (SHA-256)
                </SatinButton>
                <SatinButton
                  variant="secondary"
                  disabled={Boolean(exportingAuditPackFormat)}
                  onClick={() => handleDownloadAuditPack('csv')}
                  className="min-h-[44px] px-4 py-2 text-xs font-bold flex items-center gap-1.5"
                >
                  {exportingAuditPackFormat === 'csv' ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Download className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
                  )}
                  Download Audit Pack CSV
                </SatinButton>
                <SatinButton
                  variant="secondary"
                  disabled={downloadingWitness}
                  onClick={handleDownloadChainWitness}
                  className="min-h-[44px] px-4 py-2 text-xs font-bold flex items-center gap-1.5"
                >
                  {downloadingWitness ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <ShieldCheck className="w-4 h-4" />
                  )}
                  Download Signed Chain Witness
                </SatinButton>
              </div>
            </div>

            {/* Daily Chain Witness Verification Card */}
            <div
              data-chain-witness-card="true"
              className="p-3.5 rounded-lg bg-[#040D18] border border-[#445E77] flex flex-wrap items-center justify-between gap-3"
            >
              <div className="min-w-0 space-y-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-xs font-bold uppercase tracking-wider text-[#FFFFFF]">
                    Daily Chain Witness Verification
                  </span>
                  {witnessLoading ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#132A42] text-[#BDD0E2] text-xs font-semibold">
                      <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" /> Checking
                    </span>
                  ) : witnessSummary ? (
                    <span
                      data-witness-status={witnessSummary.status}
                      className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold ${
                        witnessSummary.status === 'verified'
                          ? 'bg-[#1054AE]/20 text-[#F2F7FF]'
                          : witnessSummary.status === 'broken'
                            ? 'bg-[#EF4444]/20 text-[#FCA5A5]'
                            : 'bg-[#1054AE]/20 text-[#F2F7FF]'
                      }`}
                    >
                      {witnessSummary.status === 'verified'
                        ? 'Verified'
                        : witnessSummary.status === 'broken'
                          ? 'Broken'
                          : 'Unanchored'}
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#132A42] text-[#BDD0E2] text-xs font-semibold">
                      Unanchored
                    </span>
                  )}
                  <span className="text-xs px-2 py-0.5 rounded-full bg-[#132A42] text-[#F2F7FF] font-semibold">
                    {witnessSummary?.signed ? 'Signed' : 'Unsigned'}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#BDD0E2]">
                  <span>
                    Anchors: <strong className="text-[#FFFFFF]">{witnessSummary ? witnessSummary.anchor_count : 0}</strong>
                  </span>
                  <span className="font-mono">
                    Merkle Root:{' '}
                    <strong className="text-[#F2F7FF]">
                      {witnessSummary?.merkle_root
                        ? `${witnessSummary.merkle_root.slice(0, 16)}...`
                        : 'None'}
                    </strong>
                  </span>
                </div>
              </div>
              {witnessSummary?.merkle_root && (
                <SatinButton
                  variant="secondary"
                  size="sm"
                  onClick={handleCopyMerkleRoot}
                  aria-label="Copy Merkle Root"
                  className="min-h-[44px] px-3 text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  <Copy className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
                  Copy Merkle Root
                </SatinButton>
              )}
            </div>

            {auditPackReceipt && (
              <div
                role="status"
                className="p-3 rounded-lg bg-[#040D18] border border-[#1054AE]/50 flex flex-wrap items-center justify-between gap-2 text-xs"
              >
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#1054AE]/20 text-[#F2F7FF] font-bold">
                    <ShieldCheck className="w-3.5 h-3.5" />
                    {auditPackReceipt.chainValid ? 'Tamper-Evident Chain Verified' : 'Chain Verification Warning'}
                  </span>
                  {!auditPackReceipt.chainValid && auditPackReceipt.chainBreak && (
                    <span className="text-[#FCA5A5] font-semibold">{auditPackReceipt.chainBreak}</span>
                  )}
                  {auditPackReceipt.truncated && (
                    <span className="text-[#FCA5A5] font-semibold">
                      Incomplete: A Source Passed 250,000 Rows. Export A Shorter Window.
                    </span>
                  )}
                  <span className="text-[#BDD0E2]">
                    Format: <strong className="text-[#FFFFFF]">{auditPackReceipt.format}</strong>
                  </span>
                  {auditPackReceipt.auditCount !== undefined && (
                    <span className="text-[#BDD0E2]">
                      Chained Logs: <strong className="text-[#F2F7FF]">{auditPackReceipt.auditCount}</strong>
                    </span>
                  )}
                </div>
                <div className="flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-3 font-mono text-xs">
                  {auditPackReceipt.checksum && (
                    <span className="text-[#F2F7FF]">
                      SHA-256: <strong className="text-[#FFFFFF]">{auditPackReceipt.checksum.slice(0, 16)}...</strong>
                    </span>
                  )}
                  {auditPackReceipt.chainHead && (
                    <span className="text-[#BDD0E2]">
                      Chain Head: <strong className="text-[#F2F7FF]">{auditPackReceipt.chainHead.slice(0, 12)}</strong>
                    </span>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* IRS Notice (Dark #SmarterDesign High Contrast) */}
          <div className="bg-[#0A1829] border border-[#1054AE]/40 rounded-xl p-3.5 text-xs text-[#BDD0E2] leading-relaxed">
            <strong className="text-[#F2F7FF]">Review Before Filing.</strong> Commander Prepares Worksheets And Forms. Confirm The Applicable Tax-Year Reporting Threshold, Withholding, And Filing Requirements With Your Tax Adviser And The{' '}
            <a href="https://www.irs.gov/instructions/iw2g" target="_blank" rel="noopener noreferrer" className="text-[#F2F7FF] underline">IRS Form W-2G Instructions</a>.
          </div>

          {staff?.venue_id && canDo(staff, 'report.tax') && (
            <W2gFilingQueuePanel
              venueId={staff.venue_id}
              year={year || currentYear}
              staff={staff}
              title="IRS W-2G Batch Filing Queue"
            />
          )}

          {loading ? (
            <div className="text-center py-16"><Loader2 className="w-7 h-7 text-[#F2F7FF] animate-spin mx-auto" /></div>
          ) : loadError ? (
            <LoadError message={loadError} onRetry={() => fetchEvents()} />
          ) : viewMode === 'ytd' ? (
            <div className="bg-[#0A1829] border border-[#445E77] rounded-xl overflow-hidden" data-print-unclip="">
              <div className="overflow-x-auto" data-print-unclip="">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-[#132A42] text-[#BDD0E2] uppercase">
                      <th className="p-3">Winner</th>
                      <th className="p-3 text-right">Events</th>
                      <th className="p-3 text-right">Gross Proceeds</th>
                      <th className="p-3 text-right">Buy-In</th>
                      <th className="p-3 text-right">Net Reportable</th>
                      <th className="p-3 text-right">Withheld</th>
                      <th className="p-3 text-right">Generated / Pending</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#445E77]/60">
                    {filteredYtd.map((p) => (
                      <tr key={p.player_id || p.player_name} className="hover:bg-[#132A42]/30">
                        <td className="p-3 font-semibold text-white">{p.player_name}</td>
                        <td className="p-3 text-right text-[#F2F7FF]">{p.events_count}</td>
                        <td className="p-3 text-right text-[#F2F7FF]">{formatMoney(p.total_gross)}</td>
                        <td className="p-3 text-right text-[#BDD0E2]">{formatMoney(p.total_buyin)}</td>
                        <td className="p-3 text-right font-semibold text-[#F2F7FF]">{formatMoney(p.total_net)}</td>
                        <td className="p-3 text-right text-[#EF4444]">{formatMoney(p.total_withholding)}</td>
                        <td className="p-3 text-right text-[#F2F7FF]">{p.filed_count} / {p.pending_count}</td>
                      </tr>
                    ))}
                    {filteredYtd.length === 0 && (
                      <tr><td colSpan={7} className="p-8 text-center text-[#BDD0E2]">No YTD Records For {year}</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          ) : filteredEvents.length === 0 ? (
            events.length === 0 ? (
              <ReportEmptyState
                id="tax-compliance-empty"
                icon={FileText}
                title={`No Taxable Events For ${year || currentYear}`}
                description="Reportable Tournament Wins, High Hand Promotions, And Bad Beat Jackpots Appear Here For Form W-2G Generation And Annual 1096 Filing."
                steps={[
                  'Configure Your Legal Payer Name, Federal EIN, And Venue Address Above.',
                  'Complete A Tournament Payout Above The IRS Threshold Or Log A Manual Jackpot.',
                  'Verify The Winner Taxpayer ID At The Cage And Print Or Deliver Copy B.',
                ]}
                actionLabel="Log Jackpot / Event"
                onAction={() => setShowAddModal(true)}
                secondaryActionLabel="Configure Payer EIN"
                onSecondaryAction={() => setShowPayerConfig(true)}
              />
            ) : (
              <ReportEmptyState
                id="tax-compliance-filtered-empty"
                icon={FileText}
                compact
                title="No Taxable Events Match This Filter Or Search"
                description="Try Clearing Your Filter Or Switching Back To All Events For This Tax Year."
                actionLabel="Show All Events"
                onAction={() => { setFilter('all'); setSearch(''); }}
              />
            )
          ) : (
            <div className="space-y-2.5" data-print-unclip="">
              {filteredEvents.map((evt) => {
                const isExpanded = expandedId === evt.id;
                const isPending = !evt.w2g_generated;
                const leaguePrizeTag = parseLeaguePrizeTaxTag(evt.notes);
                return (
                  <div
                    key={evt.id}
                    data-league-season-prize={leaguePrizeTag ? 'true' : undefined}
                    className={`bg-[#0A1829] rounded-xl border overflow-hidden ${
                      isPending ? 'border-[#1054AE]/60' : 'border-[#445E77]'
                    }`}
                  >
                    <SatinButton
                      variant="card"
                      onClick={() => setExpandedId(isExpanded ? null : evt.id)}
                      aria-expanded={isExpanded}
                      className="w-full px-4 py-3.5 flex items-center gap-3 text-left rounded-none border-0"
                    >
                      <div className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${
                        evt.w2g_generated ? 'bg-[#1054AE]/20 text-[#F2F7FF]' : 'bg-[#1054AE]/20 text-[#F2F7FF]'
                      }`}>
                        {evt.w2g_generated ? <CheckCircle2 className="w-5 h-5" aria-hidden="true" /> : <AlertTriangle className="w-5 h-5" aria-hidden="true" />}
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-semibold text-sm text-white">{evt.player_name}</span>
                          {leaguePrizeTag && (
                            <span
                              data-testid="tax-league-season-prize-badge"
                              className="text-xs px-2 py-0.5 rounded-full bg-[#1054AE]/30 border border-[#1054AE]/60 text-[#F2F7FF] font-bold inline-flex items-center gap-1"
                            >
                              <Trophy className="w-3 h-3" aria-hidden="true" />
                              League Season Prize{leaguePrizeTag.place ? ` · Place #${leaguePrizeTag.place}` : ''}
                            </span>
                          )}
                          {evt.player_acknowledged && (
                            <span className="text-xs px-2 py-0.5 rounded-full bg-[#1054AE]/20 text-[#F2F7FF] inline-flex items-center gap-1">
                              <ShieldCheck className="w-3 h-3" aria-hidden="true" /> Acknowledged
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-[#BDD0E2] mt-0.5">
                          {evt.event_date} - {leaguePrizeTag ? 'League Season Prize' : (EVENT_TYPE_OPTIONS.find((o) => o.value === evt.event_type)?.label || evt.event_type)}
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <div className="font-bold text-base text-[#F2F7FF]">{formatMoney(evt.net_amount ?? evt.gross_amount)}</div>
                        <div className={`text-xs font-semibold ${evt.w2g_generated ? 'text-[#F2F7FF]' : 'text-[#F2F7FF]'}`}>
                          {evt.w2g_generated ? 'W-2G Generated' : 'W-2G Pending'}
                        </div>
                      </div>
                      {isExpanded ? <ChevronUp className="w-4 h-4 text-[#BDD0E2]" aria-hidden="true" /> : <ChevronDown className="w-4 h-4 text-[#BDD0E2]" aria-hidden="true" />}
                    </SatinButton>

                    {isExpanded && (
                      <div className="px-4 pb-4 pt-3 border-t border-[#445E77] bg-[#040D18]/70 space-y-3">
                        <div className="grid grid-cols-3 gap-2">
                          <div className="p-2.5 bg-[#0A1829] border border-[#445E77]/60 rounded-lg text-center">
                            <div className="text-xs text-[#BDD0E2]">Gross Proceeds</div>
                            <div className="text-base font-bold text-white mt-0.5">{formatMoney(evt.gross_amount)}</div>
                          </div>
                          <div className="p-2.5 bg-[#0A1829] border border-[#445E77]/60 rounded-lg text-center">
                            <div className="text-xs text-[#BDD0E2]">Buy-In / Wager</div>
                            <div className="text-base font-bold text-white mt-0.5">{formatMoney(evt.buy_in)}</div>
                          </div>
                          <div className="p-2.5 bg-[#0A1829] border border-[#445E77]/60 rounded-lg text-center">
                            <div className="text-xs text-[#BDD0E2]">Box 1 Net</div>
                            <div className="text-base font-bold text-[#F2F7FF] mt-0.5">{formatMoney(evt.net_amount)}</div>
                          </div>
                        </div>

                        {/* Taxpayer ID Row (2026-12-11): the answer at the window decides backup withholding */}
                        <div className="p-3 rounded-lg bg-[#0A1829] border border-[#445E77] space-y-2" data-tin-status={evt.tin_status || 'unrecorded'}>
                          <div>
                            <p className="text-xs font-semibold text-white">Taxpayer ID</p>
                            <p className="text-xs text-[#93A9C0]">
                              {evt.tin_status === 'on_file' && 'Furnished At The Window. No Backup Withholding.'}
                              {evt.tin_status === 'refused' && `Refused. 24% Backup Withholding: ${formatMoney(evt.withholding_amount)}`}
                              {!evt.tin_status && 'Not Recorded Yet. Ask The Winner Before Generating The W-2G.'}
                            </p>
                          </div>
                          <div role="group" aria-label="Taxpayer ID" className="flex flex-wrap gap-2">
                            {[
                              { value: 'on_file', label: 'Furnished', toast: 'Taxpayer ID Recorded As Furnished' },
                              { value: 'refused', label: 'Refused', toast: 'Taxpayer ID Refused: 24% Backup Withholding Applied' },
                            ].map((opt) => (
                              <SatinChip
                                key={opt.value}
                                selected={evt.tin_status === opt.value}
                                tone={opt.value === 'refused' ? 'danger' : 'default'}
                                disabled={updatingId === evt.id || evt.w2g_generated}
                                onClick={() => handlePatchEvent(evt.id, { tin_status: opt.value }, opt.toast)}
                                className="min-h-[44px] px-3.5 py-1.5 text-xs font-semibold"
                              >
                                {opt.label}
                              </SatinChip>
                            ))}
                          </div>
                        </div>

                        {/* Compliance Notes Editor */}
                        <div className="space-y-1.5">
                          <label className="text-xs font-semibold text-[#BDD0E2] block">Compliance Notes</label>
                          <div className="flex gap-2">
                            <input
                              value={notesDraft[evt.id] ?? ''}
                              onChange={(e) => setNotesDraft((prev) => ({ ...prev, [evt.id]: e.target.value }))}
                              placeholder="TIN Verified At Cage, ID Type, Notes..."
                              aria-label="Compliance Notes"
                              className="flex-1 px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-xs text-white placeholder-[#93A9C0]"
                            />
                            <SatinButton
                              variant="secondary"
                              size="sm"
                              disabled={updatingId === evt.id}
                              onClick={() => handlePatchEvent(evt.id, { notes: notesDraft[evt.id] ?? '' }, 'Compliance Notes Saved')}
                              className="min-h-[44px] px-3 py-2 text-xs font-semibold flex items-center gap-1"
                            >
                              <Save className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" /> Save
                            </SatinButton>
                          </div>
                        </div>

                        {/* Action Buttons */}
                        <div className="flex flex-wrap gap-2 pt-1">
                          {!evt.w2g_generated ? (
                            <SatinButton
                              variant="primary"
                              onClick={() => handleGenerate(evt.id)}
                              disabled={generating === evt.id || !evt.tin_status}
                              title={!evt.tin_status ? 'Record The Taxpayer ID First' : undefined}
                              className="flex-1 min-w-[180px] min-h-[44px] py-2.5 px-4 text-xs font-bold flex items-center justify-center gap-2"
                            >
                              {generating === evt.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileText className="w-4 h-4" aria-hidden="true" />}
                              Generate & Print W-2G
                            </SatinButton>
                          ) : (
                            <SatinButton
                              variant="primary"
                              onClick={() => reprintW2G(evt)}
                              className="flex-1 min-w-[180px] min-h-[44px] py-2.5 px-4 text-xs font-bold flex items-center justify-center gap-2"
                            >
                              <Printer className="w-4 h-4" aria-hidden="true" /> Reprint W-2G
                            </SatinButton>
                          )}

                          <SatinButton
                            variant={evt.player_acknowledged ? 'ghost' : 'secondary'}
                            disabled={updatingId === evt.id || evt.player_acknowledged}
                            onClick={() => handlePatchEvent(evt.id, { player_acknowledged: true }, 'Player Acknowledgment Recorded')}
                            className="min-h-[44px] px-4 py-2.5 text-xs font-semibold flex items-center gap-1.5"
                          >
                            <ShieldCheck className="w-4 h-4" aria-hidden="true" />
                            {evt.player_acknowledged
                              ? `Acknowledged ${evt.acknowledged_at ? new Date(evt.acknowledged_at).toLocaleDateString('en-US') : ''}`
                              : 'Mark Player Acknowledged'}
                          </SatinButton>
                        </div>

                        {/* W-2G Player Receipt & Delivery Tracking (Item #11) */}
                        <div className="p-3 rounded-lg bg-[#0A1829] border border-[#445E77] flex flex-wrap items-center justify-between gap-2.5" data-w2g-delivery={evt.delivery_method || 'pending'}>
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-white">W-2G Delivery &amp; Player Receipt</p>
                            <p className="text-xs text-[#BDD0E2]">
                              {evt.delivery_method
                                ? `Delivered (${evt.delivery_method.charAt(0).toUpperCase() + evt.delivery_method.slice(1)})${evt.delivered_by_name ? ` By ${evt.delivered_by_name}` : ''}`
                                : (evt.player_acknowledged ? 'Player Acknowledged Receipt' : 'Select Delivery Method And Record Winner Receipt')}
                            </p>
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <select
                              aria-label="W-2G Delivery Method"
                              value={deliveryMethodDraft[evt.id] || evt.delivery_method || 'handed'}
                              onChange={(e) => setDeliveryMethodDraft((prev) => ({ ...prev, [evt.id]: e.target.value }))}
                              className="min-h-[44px] px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-xs font-semibold text-white"
                            >
                              <option value="handed">Handed In Person</option>
                              <option value="printed">Printed At Cage</option>
                              <option value="emailed">Emailed Copy B</option>
                            </select>
                            <SatinButton
                              variant="secondary"
                              size="sm"
                              disabled={updatingId === evt.id || !evt.w2g_generated}
                              title={!evt.w2g_generated ? 'Generate Form W-2G First' : undefined}
                              onClick={() => handleRecordDelivery(evt.id)}
                              className="min-h-[44px] px-3 text-xs font-bold inline-flex items-center gap-1.5"
                            >
                              <ShieldCheck className="w-4 h-4" />
                              Record Player Receipt / Delivery
                            </SatinButton>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Manual Tax Event Modal */}
        <SatinDialog
          id="tax-manual-event"
          open={showAddModal}
          onDismiss={() => { if (!creatingEvent) setShowAddModal(false); }}
          disableEscape={creatingEvent}
          labelledBy="tax-manual-event-title"
          sheetClassName="w-full max-w-md p-5"
        >
          <form onSubmit={handleCreateManualEvent} className="space-y-3">
            <div className="flex items-center justify-between border-b border-[#445E77] pb-3">
              <h2 id="tax-manual-event-title" className="text-base font-bold text-white">Log Reportable Tax Event</h2>
              <SatinButton variant="ghost" size="sm" disabled={creatingEvent} onClick={() => setShowAddModal(false)} className="min-h-[44px] min-w-[44px] p-2" aria-label="Close Modal">
                <X className="w-5 h-5" aria-hidden="true" />
              </SatinButton>
            </div>
            <label className="block text-xs text-[#BDD0E2] space-y-1">
              <span>Winner Full Name</span>
              <input required value={newEvent.player_name} onChange={(e) => setNewEvent({ ...newEvent, player_name: e.target.value })} placeholder="Player Legal Name" className="w-full px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-xs text-white" />
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="block text-xs text-[#BDD0E2] space-y-1">
                <span>Event Type</span>
                <select value={newEvent.event_type} onChange={(e) => setNewEvent({ ...newEvent, event_type: e.target.value })} className="w-full px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-xs text-white">
                  {EVENT_TYPE_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              </label>
              <label className="block text-xs text-[#BDD0E2] space-y-1">
                <span>Date Won</span>
                <input type="date" required value={newEvent.event_date} onChange={(e) => setNewEvent({ ...newEvent, event_date: e.target.value })} className="w-full px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-xs text-white" />
              </label>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <label className="block text-xs text-[#BDD0E2] space-y-1">
                <span>Gross Proceeds ($)</span>
                <input type="number" step="0.01" min="1" required value={newEvent.gross_amount} onChange={(e) => setNewEvent({ ...newEvent, gross_amount: e.target.value })} placeholder="5000.00" className="w-full px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-xs text-white" />
              </label>
              <label className="block text-xs text-[#BDD0E2] space-y-1">
                <span>Buy-In / Wager ($)</span>
                <input type="number" step="0.01" min="0" value={newEvent.buy_in} onChange={(e) => setNewEvent({ ...newEvent, buy_in: e.target.value })} placeholder="0.00" className="w-full px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-xs text-white" />
              </label>
            </div>
            <label className="block text-xs text-[#BDD0E2] space-y-1">
              <span>Taxpayer ID At The Window</span>
              <select value={newEvent.tin_status} onChange={(e) => setNewEvent({ ...newEvent, tin_status: e.target.value })} className="w-full px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-xs text-white">
                <option value="">Not Recorded Yet</option>
                <option value="on_file">Furnished (On File)</option>
                <option value="refused">Refused: 24% Backup Withholding</option>
              </select>
            </label>
            <label className="block text-xs text-[#BDD0E2] space-y-1">
              <span>Notes</span>
              <input value={newEvent.notes} onChange={(e) => setNewEvent({ ...newEvent, notes: e.target.value })} placeholder="Promo Name, Table, Or Payout Details" className="w-full px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-xs text-white" />
            </label>
            <div className="flex gap-2 pt-2">
              <SatinButton variant="secondary" disabled={creatingEvent} onClick={() => setShowAddModal(false)} className="flex-1 min-h-[44px] py-2.5 text-xs font-semibold">Cancel</SatinButton>
              <SatinButton variant="primary" type="submit" disabled={creatingEvent} className="flex-1 min-h-[44px] py-2.5 text-xs font-bold">
                {creatingEvent ? 'Saving...' : 'Save Tax Event'}
              </SatinButton>
            </div>
          </form>
        </SatinDialog>
      </main>
    </CobaltWorkspace>
    </CommanderLayout>
  );
}
