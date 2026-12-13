/**
 * PrintStationPosControls
 *
 * Dynamically loaded (ssr: false) on /commander/print-station so First-Load JS
 * on budgeted floor routes remains untouched. Provides:
 *  1. 3-Choice Standard Casino Tournament Buy-In Receipt Template Picker with
 *     real black-on-white thermal paper previews + Print Sample / Print All 3
 *  2. Live Star TSP100III ASB Printer Health & Bridge Diagnostics
 *  3. Casino POS Calibration (80mm/58mm, Darkness, Bilingual EN/ES, Dual-Copy,
 *     Cash Drawer DK Kick, Multi-Desk Role Printer Routing)
 *  4. Failed-Receipt Recovery Queue & Local Print Audit History with *** REPRINT ***
 *  5. Collapsible First-Time Star TSP100IIIW Wi-Fi Setup Guide
 */
import { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import {
  Printer, CheckCircle2, AlertTriangle, RefreshCw, Sliders, ShieldCheck,
  History, RotateCcw, HelpCircle, ChevronDown, ChevronUp, ExternalLink,
  KeyRound, Trash2, Sparkles, Wifi,
} from 'lucide-react';
import { SatinButton, SatinChip } from '../shared/Satin';
import { useConfirmAction } from '../shared/ConfirmModal';
import { resolveConfiguredReceiptCopies } from '../../../lib/commander/receiptCopyPolicy';
import {
  TOURNAMENT_RECEIPT_TEMPLATES,
  STANDARD_TOURNAMENT_RECEIPT,
  buildBuyinReceiptHtml,
  buildBuyinReceiptsHtml,
  buildSeatChangeCardsHtml,
  buildThermalReceiptsForJob,
  buildBuyinThermalPayload,
  buildSampleTournamentReceipt,
  buildThermalPayloadFallbackHtml,
  autoPrintReceipt,
} from '../../../lib/commander/receiptTemplates';
import {
  getPosPrintSettings,
  setPosPrintSettings,
  isValidPrivateLanIpv4,
  getPrintHistory,
  clearPrintHistory,
  getFailedPrintQueue,
  dismissFailedPrint,
  getLanPrinterStatus,
  kickLanCashDrawer,
  getLocalPrintBridgeInfo,
  subscribePosPrintSettings,
} from '../../../lib/commander/escposPrinter';

const STAR_QUICK_SETUP_APP_URL = 'https://apps.apple.com/us/app/star-quick-setup-utility/id1549088652';

function compareSemver(a, b) {
  const pa = String(a || '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = String(b || '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}

function ThermalPaperPreview({ templateId, venueName }) {
  const venue = (venueName || 'SMARTER.POKER CARD ROOM').toUpperCase();

  if (templateId === 'championship-mspt') {
    return (
      <div
        className="rounded-lg border border-[#CBD5E1] bg-white text-black px-3.5 py-3 shadow-inner text-[11px] leading-snug select-none"
        style={{ fontFamily: "'Times New Roman', Georgia, serif" }}
      >
        <div className="text-center font-bold text-[13px] tracking-wider">{venue}</div>
        <div className="text-center text-[9px] tracking-[0.2em] text-[#334155]">MILWAUKEE, WI</div>
        <div className="border-t-[3px] border-double border-black my-1.5" />
        <div className="text-center font-bold text-[11px] tracking-wide">TOURNAMENT BUY-IN RECEIPT</div>
        <div className="text-center font-bold text-[11px]">MSPT Main Event Championship</div>
        <div className="text-center text-[10px] mb-1.5">Day 1A Flight</div>
        <div className="font-bold">Name: <span className="font-normal">DANIEL BEKAVAC JR</span></div>
        <div className="pl-3 text-[10px]">964959</div>
        <div><span className="font-bold">Entry Number:</span> 471</div>
        <div><span className="font-bold">Tournament Date:</span> 05/01/2026</div>
        <div className="border-t border-black my-1.5" />
        <div className="flex justify-end gap-2"><span>Buy In:</span><span className="w-16 text-right font-bold">$ 970.00</span></div>
        <div className="flex justify-end gap-2"><span>Dealer Add On:</span><span className="w-16 text-right font-bold">$ 40.00</span></div>
        <div className="flex justify-end gap-2"><span>House Fee:</span><span className="w-16 text-right font-bold">$ 100.00</span></div>
        <div className="flex justify-end gap-2 font-bold text-[12px]"><span>Buy In Amount:</span><span className="w-16 text-right">$ 1,110.00</span></div>
        <div className="flex justify-end gap-2"><span>Buy In Method:</span><span className="w-16 text-right font-bold">CHIPS</span></div>
        <div className="border-y border-black my-2 py-1 px-2 flex justify-between font-bold text-[13px]">
          <span>Alternate</span><span>162</span>
        </div>
        <div className="text-[10px]"><span className="font-bold">Received By:</span> 10921</div>
        <div className="text-[10px]">May 1, 2026  5:11 pm</div>
        <div className="border-t border-black my-1.5" />
        <div className="text-[8.5px] text-center text-[#334155]">
          Player Consents To Allow Venue And Partners Use Of Event Photo/Video Likeness.
        </div>
        <div className="border-b border-black h-3 mt-1.5" />
        <div className="text-center text-[8.5px] uppercase tracking-wider mt-0.5">Floor / Player Initials</div>
        <div className="text-center font-bold text-[10px] tracking-[0.18em] mt-1">CUSTOMER COPY</div>
      </div>
    );
  }

  if (templateId === 'modern-high-contrast') {
    return (
      <div
        className="rounded-lg border border-[#CBD5E1] bg-white text-black px-3.5 py-3 shadow-inner text-[11px] leading-snug select-none"
        style={{ fontFamily: 'Arial, Helvetica, sans-serif' }}
      >
        <div className="text-center font-black text-[13px] tracking-wide">{venue}</div>
        <div className="text-center text-[9px] tracking-[0.18em] text-[#334155] mb-1.5">MILWAUKEE, WI</div>
        <div className="border-y-[3px] border-black bg-[#F3F4F6] text-center font-black text-[10px] tracking-wider py-1 mb-1.5">
          TOURNAMENT BUY-IN RECEIPT
        </div>
        <div className="text-center font-bold text-[11px]">MSPT $265 Milestone Satellite</div>
        <div className="text-center my-1">
          <span className="inline-block border-2 border-black bg-[#F3F4F6] px-2 py-0.5 text-[9px] font-black tracking-wide">
            STARTING STACK: 20,000
          </span>
        </div>
        <div className="grid grid-cols-2 gap-2.5 my-2 px-3">
          <div className="border-2 border-black text-center">
            <div className="bg-[#E5E7EB] border-b border-black text-[9px] font-black tracking-widest py-0.5">TABLE</div>
            <div className="text-[22px] font-black leading-tight py-1">51</div>
          </div>
          <div className="border-2 border-black text-center">
            <div className="bg-[#E5E7EB] border-b border-black text-[9px] font-black tracking-widest py-0.5">SEAT</div>
            <div className="text-[22px] font-black leading-tight py-1">3</div>
          </div>
        </div>
        <div className="text-center font-black text-[12px]">DANIEL BEKAVAC JR</div>
        <div className="text-center text-[9.5px] text-[#334155] mb-1.5">Member ID: 1039684 | Ticket # 88</div>
        <div className="border-t border-black pt-1 space-y-0.5 text-[10px]">
          <div className="flex justify-between"><span>Buy In</span><span className="font-bold">$ 222.00</span></div>
          <div className="flex justify-between"><span>Entry Fee</span><span className="font-bold">$ 33.00</span></div>
          <div className="flex justify-between"><span>Dealer Add On</span><span className="font-bold">$ 10.00</span></div>
        </div>
        <div className="border-y-2 border-black bg-[#F3F4F6] flex justify-between font-black text-[11px] py-1 px-1 my-1.5">
          <span>TOTAL BUY IN</span><span>$ 265.00</span>
        </div>
        <div className="text-[9.5px]"><span className="font-bold">Received By:</span> C Everson</div>
        <div className="text-center font-bold text-[10px] tracking-[0.18em] mt-1.5">CUSTOMER COPY</div>
      </div>
    );
  }

  // Default: Classic Casino (Boxed) - Potawatomi / Wynn style
  return (
    <div
      className="rounded-lg border border-[#CBD5E1] bg-white text-black px-3.5 py-3 shadow-inner text-[11px] leading-snug select-none"
      style={{ fontFamily: "'Times New Roman', Georgia, serif" }}
    >
      <div className="text-center font-bold text-[13px] tracking-wider">{venue}</div>
      <div className="text-center text-[9px] tracking-[0.2em] text-[#334155]">MILWAUKEE, WI</div>
      <div className="text-center font-bold text-[11px] mt-1.5">TOURNAMENT BUY-IN RECEIPT</div>
      <div className="text-center font-bold text-[11px]">MSPT $265 Milestone Satellite</div>
      <div className="text-[10px] mt-1"><span className="font-bold">Tournament Date:</span> 05/01/2026  8:00 pm</div>
      <div className="text-[10.5px] font-bold mt-1">Name: <span className="font-normal">DANIEL BEKAVAC JR</span></div>
      <div className="pl-3 text-[10px] mb-1">1039684</div>
      <div className="border-t border-black my-1.5" />
      <div className="flex justify-end gap-2"><span>Buy In:</span><span className="w-16 text-right font-bold">$ 222.00</span></div>
      <div className="flex justify-end gap-2"><span>Entry Fee:</span><span className="w-16 text-right font-bold">$ 33.00</span></div>
      <div className="flex justify-end gap-2"><span>Dealer Add On:</span><span className="w-16 text-right font-bold">$ 10.00</span></div>
      <div className="flex justify-end gap-2 font-bold text-[12px]"><span>Total Buy In Amount:</span><span className="w-16 text-right">$ 265.00</span></div>
      <div className="border-t border-black my-1.5" />
      <div className="grid grid-cols-2 gap-3 my-2 px-4">
        <div className="text-center">
          <div className="font-bold text-[10.5px] mb-0.5">Table</div>
          <div className="border-2 border-black text-[22px] font-bold leading-tight py-1">51</div>
        </div>
        <div className="text-center">
          <div className="font-bold text-[10.5px] mb-0.5">Seat</div>
          <div className="border-2 border-black text-[22px] font-bold leading-tight py-1">3</div>
        </div>
      </div>
      <div className="text-[10px]"><span className="font-bold">Received By:</span> C Everson</div>
      <div className="text-[10px]">May 1, 2026  9:24 pm</div>
      <div className="border-t border-black my-1.5" />
      <div className="text-center font-bold text-[14px]">88</div>
      <div className="text-[8.5px] text-center text-[#334155] mt-0.5">
        Management Reserves The Right To Modify, Suspend, Or Cancel This Promotion.
      </div>
      <div className="text-center font-bold text-[10px] tracking-[0.18em] mt-1">CUSTOMER COPY</div>
    </div>
  );
}

export default function PrintStationPosControls({
  venueName = 'Club Commander',
  venueLogoUrl,
  printerInfo = null,
  desktopLanSupported = false,
  onToast,
}) {
  const { requestConfirm, ConfirmDialog } = useConfirmAction();
  const [posSettings, setPosSettingsState] = useState(() => getPosPrintSettings());
  const [roleDraft, setRoleDraft] = useState({ cage: '', tournament: '', floor: '' });
  const [printHistory, setPrintHistory] = useState([]);
  const [failedQueue, setFailedQueue] = useState([]);
  const [deskHealth, setDeskHealth] = useState({});
  const [checkingDesks, setCheckingDesks] = useState(false);
  const deskRoutes = [
    { role: 'cage', label: 'Cage' },
    { role: 'tournament', label: 'Tournament' },
    { role: 'floor', label: 'Floor' },
  ].map((desk) => ({ ...desk, host: posSettings.rolePrinters?.[desk.role] || printerInfo?.host || '' }));

  const checkDeskRoutes = async () => {
    setCheckingDesks(true);
    try {
      const hosts = [...new Set(deskRoutes.map(({ host }) => host).filter(Boolean))];
      const statuses = await Promise.all(hosts.map(async (host) => [host, await getLanPrinterStatus(host)]));
      setDeskHealth(Object.fromEntries(statuses));
    } finally {
      setCheckingDesks(false);
    }
  };

  const [healthStatus, setHealthStatus] = useState(null);
  const [healthBusy, setHealthBusy] = useState(false);
  const [sampleBusyId, setSampleBusyId] = useState('');
  const [drawerBusy, setDrawerBusy] = useState(false);
  const [setupGuideOpen, setSetupGuideOpen] = useState(false);
  const [bridgeMeta, setBridgeMeta] = useState(() => getLocalPrintBridgeInfo());
  const [latestDesktopVersion, setLatestDesktopVersion] = useState('');

  useEffect(() => {
    const s = getPosPrintSettings();
    setPosSettingsState(s);
    setRoleDraft({
      cage: s.rolePrinters?.cage || '',
      tournament: s.rolePrinters?.tournament || '',
      floor: s.rolePrinters?.floor || '',
    });
    setPrintHistory(getPrintHistory());
    setFailedQueue(getFailedPrintQueue());
    setBridgeMeta(getLocalPrintBridgeInfo());

    const unsub = subscribePosPrintSettings((snapshot) => {
      if (!snapshot) return;
      setPosSettingsState(snapshot.settings);
      if (snapshot.settings?.rolePrinters) {
        setRoleDraft({
          cage: snapshot.settings.rolePrinters.cage || '',
          tournament: snapshot.settings.rolePrinters.tournament || '',
          floor: snapshot.settings.rolePrinters.floor || '',
        });
      }
      setPrintHistory(snapshot.history || []);
      setFailedQueue(snapshot.failedQueue || []);
      setBridgeMeta(getLocalPrintBridgeInfo());
    });
    return () => { unsub(); };
  }, []);

  useEffect(() => {
    setBridgeMeta(getLocalPrintBridgeInfo());
  }, [desktopLanSupported, printerInfo]);

  // Check published Club Commander Desktop version so staff see an update pill if outdated
  useEffect(() => {
    if (!desktopLanSupported) return undefined;
    let cancelled = false;
    fetch('/api/commander/desktop-release')
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        if (cancelled || !json) return;
        const rawVer = String(json.release?.version || json.version || json.tag || '').replace(/^v/i, '').trim();
        if (rawVer) setLatestDesktopVersion(rawVer);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [desktopLanSupported]);

  const handlePrintSampleTemplate = async (templateId) => {
    setSampleBusyId(templateId);
    try {
      const sample = buildSampleTournamentReceipt({
        venueName,
        templateId,
      });
      const meta = TOURNAMENT_RECEIPT_TEMPLATES.find((t) => t.id === templateId);
      const html = buildBuyinReceiptHtml(sample, 'CUSTOMER COPY', { templateId });
      const thermal = buildBuyinThermalPayload(sample, 'CUSTOMER COPY', { templateId });
      const res = await autoPrintReceipt({
        html,
        thermalReceipts: [thermal],
        title: `Sample Receipt - ${meta?.shortName || templateId}`,
        role: 'tournament',
        receiptKind: 'buyin',
        playerName: sample.player_name,
        amount: templateId === 'championship-mspt' ? '$ 1,110.00' : '$ 265.00',
        forceDirect: true,
        disableDualCopy: true,
      });
      setPrintHistory(getPrintHistory());
      setFailedQueue(getFailedPrintQueue());
      onToast?.({
        type: res?.printed ? 'success' : 'error',
        text: res?.printed
          ? `Printed Sample (${meta?.name || templateId}) Via ${res.method === 'direct' ? (res.printer?.name || 'Star TSP100III') : res.method}.`
          : 'Could Not Print Sample Receipt. Check Printer Connection.',
      });
    } finally {
      setSampleBusyId('');
    }
  };

  const handlePrintAll3Samples = async () => {
    setSampleBusyId('all');
    try {
      let printedCount = 0;
      for (const tpl of TOURNAMENT_RECEIPT_TEMPLATES) {
        const sample = buildSampleTournamentReceipt({
          venueName,
          templateId: tpl.id,
        });
        const html = buildBuyinReceiptHtml(sample, 'CUSTOMER COPY', { templateId: tpl.id });
        const thermal = buildBuyinThermalPayload(sample, 'CUSTOMER COPY', { templateId: tpl.id });
        const res = await autoPrintReceipt({
          html,
          thermalReceipts: [thermal],
          title: `Sample Receipt - ${tpl.shortName}`,
          role: 'tournament',
          receiptKind: 'buyin',
          playerName: sample.player_name,
          amount: tpl.id === 'championship-mspt' ? '$ 1,110.00' : '$ 265.00',
          forceDirect: true,
          disableDualCopy: true,
        });
        if (res?.printed) printedCount += 1;
      }
      setPrintHistory(getPrintHistory());
      setFailedQueue(getFailedPrintQueue());
      onToast?.({
        type: printedCount === 3 ? 'success' : 'error',
        text: printedCount === 3
          ? 'Sent All 3 Casino Tournament Receipt Samples To Printer.'
          : `Printed ${printedCount} Of 3 Samples. Check Printer Connection.`,
      });
    } finally {
      setSampleBusyId('');
    }
  };

  const handlePrintAcceptancePack = async () => {
    setSampleBusyId('acceptance');
    try {
      const stamp = new Date().toISOString();
      const identity = {
        venue_name: venueName || 'Example Cardroom',
        venue_logo_url: venueLogoUrl,
        tournament_name: 'Sample Tournament - Not Valid For Play',
        player_name: 'Sample Player',
        timestamp: stamp,
      };
      const copies = resolveConfiguredReceiptCopies('tournament', ['CUSTOMER COPY', 'DEALER COPY']);
      const buyin = copies.flatMap((copyLabel) => [
        { ...buildSampleTournamentReceipt({ venueName }), ...identity, copyLabel },
        { ...buildSampleTournamentReceipt({ venueName }), ...identity, copyLabel, is_alternate: true, alternate_number: 17 },
      ]);
      const moves = [{ ...identity, from_table: 4, from_seat: 6, to_table: 12, to_seat: 3, chips: 25000 }];
      const packs = [
        {
          html: buildBuyinReceiptsHtml(buyin),
          thermalReceipts: buildThermalReceiptsForJob({ job_type: 'buyin', payload: { receipts: buyin } }),
          title: 'Sample Buy-In And Alternate',
        },
        {
          html: buildSeatChangeCardsHtml(moves),
          thermalReceipts: buildThermalReceiptsForJob({ job_type: 'table_break', payload: { receipts: moves } }),
          title: 'Sample Table Break',
        },
      ];
      for (const pack of packs) {
        const result = await autoPrintReceipt({ ...pack, disableDualCopy: true, forceDirect: true, openDrawer: false });
        if (!result.printed) {
          onToast?.({ type: 'error', text: result.error || 'Sample Pack Could Not Be Sent.' });
          return;
        }
      }
      onToast?.({ type: 'success', text: 'Club-Branded Samples Sent To Printer.' });
    } finally {
      setSampleBusyId('');
      setPrintHistory(getPrintHistory());
      setFailedQueue(getFailedPrintQueue());
    }
  };

  const handleCheckHealth = useCallback(async () => {
    setHealthBusy(true);
    try {
      const status = await getLanPrinterStatus(printerInfo?.host, printerInfo?.port);
      setHealthStatus(status);
      if (status.online) {
        const alert = status.paperOut
          ? 'Paper Out Detected On Star TSP100III.'
          : status.coverOpen
            ? 'Printer Cover Is Open.'
            : status.cutterError
              ? 'Cutter Error Reported By Printer.'
              : status.paperLow
                ? 'Paper Roll Is Low On Star TSP100III.'
                : `Star TSP100III Online And Ready (${status.host}:${status.port}).`;
        onToast?.({
          type: status.paperOut || status.coverOpen || status.cutterError ? 'error' : 'success',
          text: alert,
        });
      } else {
        onToast?.({ type: 'error', text: status.error || 'Printer Did Not Answer Diagnostic Check.' });
      }
    } finally {
      setHealthBusy(false);
    }
  }, [printerInfo?.host, printerInfo?.port, onToast]);

  const updatePosSetting = (patch, label) => {
    const next = setPosPrintSettings(patch);
    setPosSettingsState(next);
    if (label) {
      onToast?.({ type: 'success', text: label });
    }
  };

  const handleSaveDeskRouting = () => {
    const entries = [
      { key: 'cage', label: 'Cage Desk IP', value: String(roleDraft.cage || '').trim() },
      { key: 'tournament', label: 'Tournament Desk IP', value: String(roleDraft.tournament || '').trim() },
      { key: 'floor', label: 'Floor Desk IP', value: String(roleDraft.floor || '').trim() },
    ];
    for (const item of entries) {
      if (item.value && !isValidPrivateLanIpv4(item.value)) {
        onToast?.({
          type: 'error',
          text: `${item.label}: Enter A Valid Local Network IPv4 Address (e.g. 192.168.0.80) Or Leave Blank.`,
        });
        return;
      }
    }
    const next = setPosPrintSettings({
      rolePrinters: {
        cage: entries[0].value,
        tournament: entries[1].value,
        floor: entries[2].value,
      },
    });
    setPosSettingsState(next);
    setRoleDraft({ ...next.rolePrinters });
    onToast?.({ type: 'success', text: 'Desk Printer Routing Saved.' });
  };

  const handleTestDrawerKick = async () => {
    setDrawerBusy(true);
    try {
      const targetHost = posSettings.rolePrinters?.cage || printerInfo?.host || '';
      const res = await kickLanCashDrawer(targetHost, printerInfo?.port || 9100);
      onToast?.({
        type: res?.kicked ? 'success' : 'error',
        text: res?.kicked
          ? `Cash Drawer Kick Pulse Sent To ${res.host}:${res.port}.`
          : (res?.error || 'Could Not Kick Cash Drawer. Connect Star LAN Printer First.'),
      });
    } finally {
      setDrawerBusy(false);
    }
  };

  const handleReprintAuditRow = async (row) => {
    if (!row?.receiptPayload) {
      onToast?.({ type: 'error', text: 'Reprint Payload Unavailable For This Entry.' });
      return;
    }
    const reprintPayload = { ...row.receiptPayload, isReprint: true };
    const reprintTitle = `Reprint - ${row.title}`;
    const fallbackHtml = buildThermalPayloadFallbackHtml(reprintPayload, {
      title: reprintTitle,
      isReprint: true,
    });
    const derivedRole = row.kind === 'cashier' ? 'cage' : (row.kind === 'buyin' ? 'tournament' : '');
    const res = await autoPrintReceipt({
      html: fallbackHtml,
      thermalReceipts: [reprintPayload],
      title: reprintTitle,
      role: derivedRole,
      receiptKind: row.kind || '',
      playerName: row.playerName || '',
      amount: row.amount || '',
      isReprint: true,
      forceDirect: true,
    });
    setPrintHistory(getPrintHistory());
    onToast?.({
      type: res?.printed ? 'success' : 'error',
      text: res?.printed ? `Reprinted ${row.title} With Reprint Stamp.` : 'Reprint Failed. Check Printer Connection.',
    });
  };

  const handleRetryFailedRow = async (item) => {
    if (item.deliveryUnknown && !await requestConfirm({
      title: 'Confirm Missing Copy',
      message: 'Check The Printer. Reprint Only If This Copy Did Not Come Out.',
      confirmLabel: 'Reprint Missing Copy',
    })) return;
    const fallbackHtml = item.html || (item.receiptPayload
      ? buildThermalPayloadFallbackHtml(item.receiptPayload, {
          title: item.title || 'Retry Receipt',
          isReprint: true,
        })
      : '');
    const res = await autoPrintReceipt({
      html: fallbackHtml,
      thermalReceipts: item.receiptPayload ? [item.receiptPayload] : null,
      title: item.title || 'Retry Receipt',
      role: item.role || '',
      playerName: item.playerName || '',
      isReprint: true,
      forceDirect: true,
      openDrawer: false,
    });
    if (res?.printed) {
      dismissFailedPrint(item.id);
      setFailedQueue(getFailedPrintQueue());
      setPrintHistory(getPrintHistory());
      onToast?.({ type: 'success', text: `Sent ${item.title} To Printer.` });
    } else {
      onToast?.({ type: 'error', text: 'Printer Still Offline. Check Paper Roll And Wi-Fi.' });
    }
  };

  const updateAvailable = Boolean(
    bridgeMeta?.version &&
    latestDesktopVersion &&
    compareSemver(latestDesktopVersion, bridgeMeta.version) > 0
  );

  const healthLabel = !healthStatus
    ? 'Not Checked'
    : !healthStatus.online
      ? 'Offline'
      : healthStatus.paperOut
        ? 'Paper Out'
        : healthStatus.coverOpen
          ? 'Cover Open'
          : healthStatus.cutterError
            ? 'Cutter Error'
            : healthStatus.paperLow
              ? 'Paper Low'
              : 'Online And Ready';

  const healthTone = !healthStatus
    ? 'border-[#2A4560] bg-[#122338] text-[#BDD0E2]'
    : (!healthStatus.online || healthStatus.paperOut || healthStatus.coverOpen || healthStatus.cutterError)
      ? 'border-[#EF4444]/60 bg-[#EF4444]/15 text-[#FECACA]'
      : healthStatus.paperLow
        ? 'border-[#1054AE]/60 bg-[#1054AE]/15 text-[#FDE68A]'
        : 'border-[#1054AE]/60 bg-[#1054AE]/15 text-[#F2F7FF]';

  return (
    <div className="space-y-4">
      <ConfirmDialog />
      {/* Failed-Receipt Recovery Banner */}
      {failedQueue.length > 0 && (
        <div
          data-testid="failed-print-queue-banner"
          className="rounded-xl border border-[#EF4444]/50 bg-[#1B1118] p-4 space-y-2.5"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-bold text-[#FECACA]">
              <AlertTriangle className="w-4 h-4 text-[#EF4444]" />
              <span>Failed Receipts Waiting For Retry ({failedQueue.length})</span>
            </div>
          </div>
          <div className="space-y-2">
            {failedQueue.slice(0, 5).map((item) => (
              <div
                key={item.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#3B1D26] bg-[#130C12] px-3 py-2"
              >
                <div className="min-w-0">
                  <div className="text-xs font-bold text-[#F2F7FF] truncate">{item.title}</div>
                  <div className="text-[11px] text-[#FCA5A5]">{item.error}</div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <SatinButton
                    type="button"
                    variant="primary"
                    size="sm"
                    data-testid="retry-failed-print-btn"
                    onClick={() => handleRetryFailedRow(item)}
                  >
                    <RotateCcw className="w-3.5 h-3.5 mr-1 inline" /> {item.deliveryUnknown ? 'Review And Reprint' : 'Retry Print'}
                  </SatinButton>
                  <SatinButton
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      dismissFailedPrint(item.id);
                      setFailedQueue(getFailedPrintQueue());
                    }}
                  >
                    Dismiss
                  </SatinButton>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 1. Three Standard Casino Tournament Receipt Templates */}
      <section
        data-testid="tournament-template-picker"
        aria-label="Tournament Buy-In Receipt Templates"
        className="rounded-xl border border-[#223A58] bg-[#0B1726] p-4 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-[#F2F7FF] flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[#F2F7FF]" />
              Casino Tournament Buy-In Receipt Templates
            </h2>
            <p className="text-xs text-[#BDD0E2] mt-0.5">
              The Classic Casino Layout Is Standard Across Clubs. Other Layouts Are Available As Print Samples.
            </p>
          </div>
          <SatinButton type="button" variant="secondary" size="sm" disabled={Boolean(sampleBusyId)} onClick={handlePrintAcceptancePack}>
            Print Club-Branded Samples
          </SatinButton>
          <SatinButton
            type="button"
            variant="primary"
            size="sm"
            disabled={sampleBusyId !== ''}
            data-testid="print-all-3-samples-btn"
            onClick={handlePrintAll3Samples}
          >
            <Printer className="w-3.5 h-3.5 mr-1.5 inline" />
            {sampleBusyId === 'all' ? 'Printing All 3...' : 'Print All 3 Samples'}
          </SatinButton>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          {TOURNAMENT_RECEIPT_TEMPLATES.map((tpl) => {
            const isActive = STANDARD_TOURNAMENT_RECEIPT === tpl.id;
            return (
              <div
                key={tpl.id}
                data-testid={`template-card-${tpl.id}`}
                data-selected={isActive ? 'true' : 'false'}
                className={`rounded-xl border p-3.5 flex flex-col justify-between gap-3 transition-colors ${
                  isActive
                    ? 'border-[#1054AE] bg-[#10223A]'
                    : 'border-[#1E3554] bg-[#0E1D30]'
                }`}
              >
                <div className="space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="text-sm font-bold text-[#F2F7FF]">{tpl.name}</div>
                      <div className="text-[11px] font-semibold text-[#BDD0E2]">{tpl.badge}</div>
                    </div>
                    {isActive && (
                      <span
                        data-testid={`standard-badge-${tpl.id}`}
                        className="inline-flex items-center gap-1 rounded-full border border-[#1054AE]/60 bg-[#1054AE]/15 px-2.5 py-0.5 text-[11px] font-bold text-[#F2F7FF] shrink-0"
                      >
                        <CheckCircle2 className="w-3 h-3" /> Standard
                      </span>
                    )}
                  </div>

                  <ThermalPaperPreview templateId={tpl.id} venueName={venueName} />

                  <p className="text-xs text-[#BDD0E2] leading-relaxed">{tpl.description}</p>
                </div>

                <div className="pt-1">
                  <SatinButton
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={sampleBusyId !== ''}
                    data-testid={`print-sample-template-${tpl.id}`}
                    onClick={() => handlePrintSampleTemplate(tpl.id)}
                  >
                    <Printer className="w-3.5 h-3.5 mr-1 inline" />
                    {sampleBusyId === tpl.id ? 'Printing...' : 'Print Sample'}
                  </SatinButton>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* 2. Live Star Printer Health & Companion Bridge Diagnostics */}
      <section
        data-testid="star-health-diagnostics-card"
        aria-label="Star Printer Health And Diagnostics"
        className="rounded-xl border border-[#223A58] bg-[#0B1726] p-4 space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-[#F2F7FF] flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-[#F2F7FF]" />
              Star Printer Health And Diagnostics
            </h2>
            <p className="text-xs text-[#BDD0E2] mt-0.5">
              Real-Time Star ASB Paper, Cover, And Cutter Check Without Printing A Slip.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {bridgeMeta?.available && (
              <span
                data-testid="desktop-bridge-version-pill"
                className="rounded-full border border-[#2A4560] bg-[#122338] px-2.5 py-1 text-xs font-semibold text-[#F2F7FF]"
              >
                {bridgeMeta.version ? `Desktop Bridge Version ${bridgeMeta.version}` : 'Desktop Bridge Connected'}
              </span>
            )}
            <span
              data-testid="star-health-status-pill"
              className={`rounded-full border px-2.5 py-1 text-xs font-bold ${healthTone}`}
            >
              {healthLabel}
            </span>
            <SatinButton
              type="button"
              variant="secondary"
              size="sm"
              disabled={healthBusy}
              data-testid="check-star-health-btn"
              onClick={handleCheckHealth}
            >
              <RefreshCw className={`w-3.5 h-3.5 mr-1.5 inline ${healthBusy ? 'animate-spin' : ''}`} />
              {healthBusy ? 'Checking...' : 'Check Printer Health'}
            </SatinButton>
          </div>
        </div>

        {updateAvailable && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#1054AE]/50 bg-[#1054AE]/10 px-3 py-2 text-xs text-[#FDE68A]">
            <span>
              Club Commander Desktop Version {latestDesktopVersion} Is Available (Running Version {bridgeMeta.version}).
            </span>
            <Link
              href="/commander/downloads"
              className="font-bold underline text-[#F2F7FF] hover:text-[#FDE68A]"
            >
              Update Desktop App
            </Link>
          </div>
        )}
      </section>

      {/* 3. Casino POS Calibration, Dual-Copy, Cash Drawer & Desk Routing */}
      <section
        data-testid="pos-hardware-controls-card"
        aria-label="Casino POS Print Calibration"
        className="rounded-xl border border-[#223A58] bg-[#0B1726] p-4 space-y-4"
      >
        <div>
          <h2 className="text-sm font-bold text-[#F2F7FF] flex items-center gap-2">
            <Sliders className="w-4 h-4 text-[#F2F7FF]" />
            Casino POS Calibration, Copies, And Desk Routing
          </h2>
          <p className="text-xs text-[#BDD0E2] mt-0.5">
            Synced Automatically Across All Open Club Commander Tabs On This Workstation.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {/* Paper Width */}
          <div className="rounded-lg border border-[#1E3554] bg-[#0E1D30] p-3 space-y-2">
            <div className="text-xs font-bold text-[#F2F7FF]">Paper Roll Width</div>
            <div className="flex flex-wrap gap-1.5">
              {[
                { id: '80mm', label: '80mm Standard' },
                { id: '58mm', label: '58mm Compact' },
              ].map((opt) => (
                <SatinChip
                  key={opt.id}
                  type="button"
                  selected={posSettings.paperWidth === opt.id}
                  data-testid={`paper-width-${opt.id}`}
                  onClick={() => updatePosSetting({ paperWidth: opt.id }, `Paper Width Set To ${opt.label}.`)}
                >
                  {opt.label}
                </SatinChip>
              ))}
            </div>
          </div>

          {/* Thermal Darkness */}
          <div className="rounded-lg border border-[#1E3554] bg-[#0E1D30] p-3 space-y-2">
            <div className="text-xs font-bold text-[#F2F7FF]">Thermal Darkness</div>
            <div className="flex flex-wrap gap-1.5">
              {[
                { id: 'normal', label: 'Normal' },
                { id: 'dark', label: 'Dark' },
                { id: 'extra-dark', label: 'Extra Dark' },
              ].map((opt) => (
                <SatinChip
                  key={opt.id}
                  type="button"
                  selected={posSettings.density === opt.id}
                  data-testid={`density-${opt.id}`}
                  onClick={() => updatePosSetting({ density: opt.id }, `Print Darkness Set To ${opt.label}.`)}
                >
                  {opt.label}
                </SatinChip>
              ))}
            </div>
          </div>

          {/* Receipt Language */}
          <div className="rounded-lg border border-[#1E3554] bg-[#0E1D30] p-3 space-y-2">
            <div className="text-xs font-bold text-[#F2F7FF]">Receipt Language</div>
            <div className="flex flex-wrap gap-1.5">
              {[
                { id: 'auto', label: 'Auto' },
                { id: 'en', label: 'English' },
                { id: 'es', label: 'Spanish' },
              ].map((opt) => (
                <SatinChip
                  key={opt.id}
                  type="button"
                  selected={posSettings.receiptLang === opt.id}
                  data-testid={`receipt-lang-${opt.id}`}
                  onClick={() => updatePosSetting({ receiptLang: opt.id }, `Receipt Language Set To ${opt.label}.`)}
                >
                  {opt.label}
                </SatinChip>
              ))}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {[
            { kind: 'tournament', label: 'Tournament Buy-In Copies', legacyTwo: posSettings.dualCopyTournament },
            { kind: 'cashier', label: 'Cashier Receipt Copies', legacyTwo: posSettings.dualCopyCashier },
          ].map(({ kind, label, legacyTwo }) => (
            <label key={kind} className="rounded-lg border border-[#1E3554] bg-[#0E1D30] p-3 space-y-2">
              <span className="block text-xs font-bold text-[#F2F7FF]">{label}</span>
              <select
                className="w-full rounded border border-[#445E77] bg-[#0A1829] p-2 text-sm text-white"
                value={posSettings.receiptCopyCount?.[kind] ?? ''}
                onChange={(event) => updatePosSetting(
                  { receiptCopyCount: { [kind]: Number(event.target.value) } },
                  `${label} Updated.`
                )}
              >
                <option value="" disabled>{legacyTwo ? 'Existing Two-Copy Setting' : 'Existing Receipt Defaults'}</option>
                <option value="1">1 · Customer</option>
                <option value="2">2 · Customer + Dealer</option>
                <option value="3">3 · Customer + Dealer + Casino</option>
              </select>
            </label>
          ))}

          <div className="rounded-lg border border-[#1E3554] bg-[#0E1D30] p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="text-xs font-bold text-[#F2F7FF]">Cash Drawer Kick (DK)</div>
                <div className="text-[11px] text-[#BDD0E2]">Open Drawer On Cage Receipts</div>
              </div>
              <SatinButton
                type="button"
                variant={posSettings.cashDrawerKickCashier ? 'primary' : 'secondary'}
                size="sm"
                data-testid="toggle-cash-drawer-kick"
                aria-pressed={posSettings.cashDrawerKickCashier}
                onClick={() => updatePosSetting(
                  { cashDrawerKickCashier: !posSettings.cashDrawerKickCashier },
                  `Cash Drawer Kick ${!posSettings.cashDrawerKickCashier ? 'Enabled' : 'Disabled'}.`
                )}
              >
                {posSettings.cashDrawerKickCashier ? 'On' : 'Off'}
              </SatinButton>
            </div>
            <SatinButton
              type="button"
              variant="secondary"
              size="sm"
              disabled={drawerBusy}
              data-testid="test-cash-drawer-kick-btn"
              onClick={handleTestDrawerKick}
              className="w-full"
            >
              <KeyRound className="w-3.5 h-3.5 mr-1.5 inline" />
              {drawerBusy ? 'Sending Pulse...' : 'Test Cash Drawer Kick'}
            </SatinButton>
          </div>
        </div>

        <section aria-label="Receipt Station Readiness" className="rounded-lg border border-[#1E3554] bg-[#0E1D30] p-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-bold text-[#F2F7FF]">Receipt Station Readiness</h3>
              <p className="text-xs text-[#BDD0E2]">Configured Paper Width: {posSettings.paperWidth}. Match The Loaded Roll Before Printing.</p>
            </div>
            <SatinButton type="button" variant="secondary" size="sm" disabled={checkingDesks} onClick={checkDeskRoutes}>
              {checkingDesks ? 'Checking Desk Printers...' : 'Check Desk Printers'}
            </SatinButton>
          </div>
          <ul className="space-y-1 text-xs">
            {deskRoutes.map(({ role, label, host }) => {
              const status = deskHealth[host];
              const attention = status?.paperOut || status?.paperLow || status?.coverOpen || status?.cutterError;
              return (
                <li key={role} className="flex flex-wrap justify-between gap-2">
                  <span>{label} · {host || printerInfo?.name || 'Browser Print Service'}</span>
                  <span className={attention || (status?.ok && status.online === false) ? 'text-[#FCA5A5]' : 'text-[#BDD0E2]'}>
                    {attention ? 'Printer Needs Attention' : (status?.ok && status.online === false) ? 'Printer Offline'
                      : status?.online ? 'Printer Online' : 'Hardware Status Unverified'}
                  </span>
                </li>
              );
            })}
          </ul>
        </section>

        {/* Multi-Desk Role Printer Routing */}
        <div className="rounded-lg border border-[#1E3554] bg-[#0E1D30] p-3 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-xs font-bold text-[#F2F7FF]">Multi-Desk Printer Routing (Optional)</div>
              <div className="text-[11px] text-[#BDD0E2]">
                Assign Dedicated Star LAN IPs Per Desk, Or Leave Blank To Use Your Primary Connected Star Printer.
              </div>
            </div>
            <SatinButton
              type="button"
              variant="secondary"
              size="sm"
              data-testid="save-desk-routing-btn"
              onClick={handleSaveDeskRouting}
            >
              Save Desk Routing
            </SatinButton>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            {[
              { key: 'cage', label: 'Cage Desk IP', placeholder: '192.168.0.80' },
              { key: 'tournament', label: 'Tournament Desk IP', placeholder: '192.168.0.81' },
              { key: 'floor', label: 'Floor Desk IP', placeholder: '192.168.0.82' },
            ].map((field) => (
              <div key={field.key} className="space-y-1">
                <label
                  htmlFor={`desk-ip-${field.key}`}
                  className="block text-[11px] font-semibold text-[#BDD0E2]"
                >
                  {field.label}
                </label>
                <input
                  id={`desk-ip-${field.key}`}
                  type="text"
                  inputMode="decimal"
                  value={roleDraft[field.key]}
                  onChange={(e) => setRoleDraft((prev) => ({ ...prev, [field.key]: e.target.value }))}
                  placeholder={field.placeholder}
                  className="w-full rounded-lg border border-[#2A4560] bg-[#08111E] px-2.5 py-1.5 text-xs text-[#F2F7FF] placeholder-[#9FB3C8] focus:border-[#1054AE] focus:outline-none"
                />
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* 4. Local Print Audit History & 1-Click Reprint */}
      <section
        data-testid="print-audit-history-card"
        aria-label="Local Print Audit History"
        className="rounded-xl border border-[#223A58] bg-[#0B1726] p-4 space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold text-[#F2F7FF] flex items-center gap-2">
              <History className="w-4 h-4 text-[#BDD0E2]" />
              Recent Print Audit Log ({printHistory.length})
            </h2>
            <p className="text-xs text-[#BDD0E2] mt-0.5">
              1-Click Reprint Automatically Stamps Every Duplicate Slip With Reprint For Cage Control.
            </p>
          </div>
          {printHistory.length > 0 && (
            <SatinButton
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                clearPrintHistory();
                setPrintHistory([]);
              }}
            >
              <Trash2 className="w-3.5 h-3.5 mr-1 inline" /> Clear Log
            </SatinButton>
          )}
        </div>

        {printHistory.length === 0 ? (
          <p className="text-xs text-[#8FA8C2] py-2">
            No Receipts Printed On This Workstation Yet. Print A Sample Above To Verify.
          </p>
        ) : (
          <div className="space-y-1.5 max-h-64 overflow-y-auto pr-1">
            {printHistory.slice(0, 12).map((row) => (
              <div
                key={row.id}
                data-testid="print-audit-row"
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#1E3554] bg-[#0E1D30] px-3 py-2"
              >
                <div className="min-w-0">
                  <div className="text-xs font-bold text-[#F2F7FF] truncate">
                    {row.title}
                    {row.isReprint ? ' [REPRINT]' : ''}
                  </div>
                  <div className="text-[11px] text-[#BDD0E2]">
                    {[
                      row.playerName,
                      row.amount,
                      row.printerName || row.transport,
                      row.timestamp ? new Date(row.timestamp).toLocaleTimeString() : '',
                    ].filter(Boolean).join(' | ')}
                  </div>
                </div>
                {row.receiptPayload && (
                  <SatinButton
                    type="button"
                    variant="secondary"
                    size="sm"
                    data-testid="reprint-audit-btn"
                    onClick={() => handleReprintAuditRow(row)}
                  >
                    <RotateCcw className="w-3.5 h-3.5 mr-1 inline" /> Reprint
                  </SatinButton>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* 5. First-Time Star TSP100IIIW Wi-Fi Setup Guide */}
      <section
        data-testid="star-wifi-setup-guide"
        aria-label="First-Time Star TSP100IIIW Wi-Fi Setup Guide"
        className="rounded-xl border border-[#223A58] bg-[#0B1726] p-4"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Wifi className="w-4 h-4 text-[#F2F7FF]" />
            <h2 className="text-sm font-bold text-[#F2F7FF]">
              First-Time Star TSP100IIIW Wi-Fi Setup Guide
            </h2>
          </div>
          <SatinButton
            type="button"
            variant="secondary"
            size="sm"
            data-testid="toggle-star-setup-guide-btn"
            aria-expanded={setupGuideOpen}
            onClick={() => setSetupGuideOpen((v) => !v)}
          >
            <HelpCircle className="w-3.5 h-3.5 mr-1 inline" />
            {setupGuideOpen ? 'Hide Guide' : 'Show Setup Steps'}
            {setupGuideOpen
              ? <ChevronUp className="w-3.5 h-3.5 ml-1 inline" />
              : <ChevronDown className="w-3.5 h-3.5 ml-1 inline" />}
          </SatinButton>
        </div>

        {setupGuideOpen && (
          <div className="mt-3 pt-3 border-t border-[#1E3554] space-y-2.5 text-xs text-[#BDD0E2] leading-relaxed">
            <p className="rounded-lg border border-[#1054AE]/40 bg-[#1054AE]/10 px-3 py-2 text-[#FDE68A]">
              Note: The Rear USB-A Port On Star TSP100IIIW Is 5V iPad Charging Only And Does Not Carry Printer Data. Connect TSP100IIIW Over 2.4 GHz Router Wi-Fi Below.
            </p>
            <ol className="list-decimal list-inside space-y-1.5 text-[#F2F7FF]">
              <li>Power Off The Printer, Hold The Front FEED Button, And Turn Power ON To Print The 2-Page Self-Test IP Slip.</li>
              <li>On Your iPhone Or Mac, Join The Printer Setup Wi-Fi Network Named TSP100III-XXXXXX.</li>
              <li>Open http://192.168.10.1 In Safari, Tap Login, And Sign In With Username Root And Password Public.</li>
              <li>Open WLAN Settings, Choose Infrastructure Mode, Enter Your 2.4 GHz Router Wi-Fi Name And Password, And Leave DHCP Enabled.</li>
              <li>Tap Save, Then Open Save -&gt; Configuration Printing -&gt; Restart Device -&gt; Execute.</li>
              <li>Reconnect Your Mac To Your Room Wi-Fi And Click Scan Router For Star TSP100III Above.</li>
            </ol>
            <div className="pt-1">
              <a
                href={STAR_QUICK_SETUP_APP_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 text-xs font-bold text-[#F2F7FF] underline hover:text-[#BDD0E2]"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                Star Quick Setup Utility (iOS App Store)
              </a>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
