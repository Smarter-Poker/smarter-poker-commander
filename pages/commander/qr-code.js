/**
 * Venue QR Code Generator, Fullscreen Display & Printable Lobby Poster
 * /commander/qr-code
 * Supports Multi-Mode QR (Venue Check-In, Public Waitlist Join, Live Lobby),
 * reliable Blob/SVG download, high-contrast #SMARTERDESIGN fullscreen mode,
 * Copy URL, and @media print 8.5x11" branded lobby standee poster.
 */
import { useState, useEffect, useMemo } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import { QrCode, Download, Maximize2, Copy, CheckCircle2, Printer, Users, Monitor, UserCheck, Code2, ExternalLink, Armchair, Wrench, Globe, Calendar } from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import { busEmit } from '../../src/engine/EventBus';
import { getStaffSession } from '../../src/lib/commander/clientAuth';
import { useCommanderSync } from '../../src/lib/commander/useCommanderSync';
import useClubBranding from '../../src/lib/commander/useClubBranding';
import { qrImageUrl } from '../../src/lib/commander/qrSymbol';
import {
  buildPnmVenueUrl,
  buildPnmWaitlistUrl,
  buildPnmCalendarFeedUrl,
} from '../../src/lib/commander/publicEmbedUrls';
import PageBar from '../../src/components/commander/shared/PageBar';
import InlineStyle from '../../src/components/commander/shared/InlineStyle';
import { SatinButton } from '../../src/components/commander/shared/Satin';

const VenueCalibrationSheetPanel = dynamic(
  () => import('../../src/components/commander/qr/VenueCalibrationSheetPanel'),
  { ssr: false }
);

const QR_STEPS = [
  {
    title: 'Pick A QR Mode',
    body: 'Switch Between Venue Check-In, Mobile Waitlist Join, Or Live Lobby Board QR Codes.',
    target: '[data-tour="qr-modes"]',
  },
  {
    title: 'Download, Print, Or Fullscreen',
    body: 'Download Saves A High-Res PNG File. Print Poster Formats An 8.5x11 Lobby Standee. Fullscreen Displays High-Contrast Signage For A Tablet Or TV.',
    target: '[data-tour="qr-actions"]',
  },
  {
    title: 'Where To Place It',
    body: 'Mount On A Tablet Near The Entrance, Or Print The Lobby Standee For The Front Desk.',
  },
  {
    title: 'Embed On Your Website',
    body: 'Toggle Compact Mode And Copy The Live Iframe Snippet To Display Running Games On Your Room Website.',
    target: '[data-tour="embed-generator"]',
  },
];

const QR_MODES = [
  {
    id: 'checkin',
    label: 'Venue Check-In',
    headline: 'Scan To Check In',
    subtitle: 'Instant Player Check-In And Time Balance',
    icon: UserCheck,
    buildUrl: (vid) => (vid ? `https://smarter.poker/hub/commander/check-in/${encodeURIComponent(String(vid))}?ref=qr_${encodeURIComponent(String(vid))}` : ''),
    fileSuffix: 'checkin-qr',
  },
  {
    id: 'waitlist',
    label: 'Join Waitlist',
    headline: 'Scan To Join Waitlist',
    subtitle: 'Add Your Name To Live Cash Games From Your Phone',
    icon: Users,
    buildUrl: (vid) => (vid ? (buildPnmWaitlistUrl(vid, { ref: `qr_${vid}` }) || '') : ''),
    fileSuffix: 'waitlist-qr',
  },
  {
    id: 'lobby',
    label: 'Live Lobby',
    headline: 'Scan For Live Games',
    subtitle: 'View Running Tables, Open Seats, And Tournament Clocks',
    icon: Monitor,
    buildUrl: (vid) => (vid ? `https://smarter.poker/hub/commander/venues/${encodeURIComponent(String(vid))}?ref=qr_${encodeURIComponent(String(vid))}` : ''),
    fileSuffix: 'lobby-qr',
  },
  {
    id: 'table_seat',
    label: 'Seat Plaques',
    headline: 'Scan For Seat Concierge',
    subtitle: 'Order Food, Drinks, Chips, Or Floor Service Directly From Your Seat',
    icon: Armchair,
    buildUrl: (vid, opts = {}) => {
      const t = Math.max(1, parseInt(opts.tableNumber || '1', 10) || 1);
      const s = Math.max(1, Math.min(10, parseInt(opts.seatNumber || '1', 10) || 1));
      const vPart = vid ? `venue=${encodeURIComponent(String(vid))}&` : '';
      return `https://commander.smarter.poker/commander/player/${t}?${vPart}seat=${s}`;
    },
    fileSuffix: 'seat-plaque-qr',
  },
  {
    id: 'pnm_listing',
    label: 'Poker Near Me',
    headline: 'Scan For Room Profile',
    subtitle: 'View Hours, Reviews, Live Games And Tournaments On Poker Near Me',
    icon: Globe,
    buildUrl: (vid) => (vid ? (buildPnmVenueUrl(vid, { ref: `qr_${vid}` }) || '') : ''),
    fileSuffix: 'poker-near-me-qr',
  },
  {
    id: 'calendar_feed',
    label: 'Calendar Feed',
    headline: 'Subscribe To Schedule',
    subtitle: 'Sync Live Daily Tournaments Directly To Apple, Google Or Outlook Calendar',
    icon: Calendar,
    buildUrl: (vid) => {
      if (!vid) return '';
      const base = buildPnmCalendarFeedUrl(vid);
      return base ? `${base}&ref=qr_${encodeURIComponent(String(vid))}` : '';
    },
    fileSuffix: 'calendar-feed-qr',
  },
  {
    id: 'calibration_sheet',
    label: 'Calibration & Emergency',
    headline: 'Venue Emergency & Scanner Calibration Sheet',
    subtitle: 'Socket Mobile S740 Command Barcodes, Test QRs, And Offline Fallback Kit',
    icon: Wrench,
    buildUrl: (vid) => `https://commander.smarter.poker/commander/kiosk?mode=lobby_checkin&lock=1&venue=${encodeURIComponent(String(vid || '1'))}`,
    fileSuffix: 'calibration-emergency-sheet',
  },
];

function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function buildEmbedUrl(venueId, { compact = false } = {}) {
  if (!venueId) return '';
  const theme = compact ? 'compact' : 'dark';
  return `https://commander.smarter.poker/commander/displays/embed?venue_id=${encodeURIComponent(String(venueId))}&theme=${theme}`;
}

export function buildEmbedIframeSnippet(venueId, { compact = false, title = 'Live Poker Room Board' } = {}) {
  const url = buildEmbedUrl(venueId, { compact });
  if (!url) return '';
  const height = compact ? 440 : 680;
  const safeTitle = escapeXml(title || 'Live Poker Room Board');
  return `<iframe src="${url}" title="${safeTitle}" width="100%" height="${height}" style="border:0;border-radius:12px;overflow:hidden;" loading="lazy"></iframe>`;
}

export default function VenueQRCodePage() {
  useEffect(() => { busEmit.sessionStart('commander-qr-code'); }, []);
  const router = useRouter();
  const { clubName, logoUrl: clubLogoUrl, invalidateCache } = useClubBranding();

  const [staff, setStaff] = useState(null);
  const [venue, setVenue] = useState(null);
  const [venueId, setVenueId] = useState(null);
  const [modeId, setModeId] = useState('checkin');

  // Honor deep links such as /commander/qr-code?mode=waitlist or ?mode=pnm_listing
  useEffect(() => {
    if (!router.isReady) return;
    const rawMode = Array.isArray(router.query?.mode) ? router.query.mode[0] : router.query?.mode;
    if (rawMode && QR_MODES.some((m) => m.id === rawMode)) {
      setModeId(rawMode);
    }
  }, [router.isReady, router.query?.mode]);
  const [plaqueTableNum, setPlaqueTableNum] = useState('1');
  const [plaqueSeatNum, setPlaqueSeatNum] = useState('1');
  const [fullscreen, setFullscreen] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [copied, setCopied] = useState(false);
  const [embedCompact, setEmbedCompact] = useState(false);
  const [embedUrlCopied, setEmbedUrlCopied] = useState(false);
  const [embedCodeCopied, setEmbedCodeCopied] = useState(false);
  const [toast, setToast] = useState(null);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    const storedStaff = getStaffSession();
    if (!storedStaff) {
      router.push('/commander/login').catch(e => console.warn('[qr-code]', e?.message || e));
      return;
    }

    try {
      const staffData = JSON.parse(storedStaff);
      setStaff(staffData);
      setVenueId(staffData.venue_id);
      if (staffData.venue_name) {
        setVenue({ id: staffData.venue_id, name: staffData.venue_name });
      }
    } catch {
      router.push('/commander/login').catch(e => console.warn('[qr-code]', e?.message || e));
    }
  }, [router]);

  useCommanderSync(venueId || '', () => invalidateCache(), { entities: ['settings'] });

  const activeMode = useMemo(
    () => QR_MODES.find(m => m.id === modeId) || QR_MODES[0],
    [modeId]
  );

  const qrUrl = useMemo(() => {
    if (!venueId) return '';
    return activeMode.buildUrl(venueId, {
      tableNumber: plaqueTableNum,
      seatNumber: plaqueSeatNum,
    });
  }, [venueId, activeMode, plaqueTableNum, plaqueSeatNum]);

  const qrImage = useMemo(() => qrImageUrl(qrUrl), [qrUrl]);
  const displayName = clubName || venue?.name || 'Poker Room';

  const embedUrl = useMemo(
    () => buildEmbedUrl(venueId, { compact: embedCompact }),
    [venueId, embedCompact]
  );

  const embedPreviewHref = useMemo(() => {
    if (!venueId) return '';
    return `/commander/displays/embed?venue_id=${encodeURIComponent(String(venueId))}&theme=${embedCompact ? 'compact' : 'dark'}`;
  }, [venueId, embedCompact]);

  const embedSnippet = useMemo(
    () => buildEmbedIframeSnippet(venueId, { compact: embedCompact, title: `${displayName} Live Poker Room Board` }),
    [venueId, embedCompact, displayName]
  );

  // Local PNG download via Blob / ObjectURL (never navigates tab away)
  async function handleDownload() {
    if (!qrUrl) return;
    setDownloading(true);
    const filename = `${displayName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${activeMode.fileSuffix}.png`;
    try {
      const blob = await new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => {
          try {
            const canvas = document.createElement('canvas');
            canvas.width = img.naturalWidth || 600;
            canvas.height = img.naturalHeight || 600;
            canvas.getContext('2d').drawImage(img, 0, 0);
            canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Empty Image'))), 'image/png');
          } catch (err) {
            reject(err);
          }
        };
        img.onerror = () => reject(new Error('QR Image Failed To Load'));
        img.src = qrImage;
      });
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
      setToast({ type: 'success', text: 'QR Code Image Saved' });
    } catch {
      // Fallback: generate valid XML-escaped local SVG wrapper so download still succeeds offline/restricted
      try {
        const svgMarkup = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="680" viewBox="0 0 600 680"><rect width="600" height="680" fill="#ffffff"/><text x="300" y="52" text-anchor="middle" font-family="Arial,sans-serif" font-size="26" font-weight="bold" fill="#040D18">${escapeXml(displayName)}</text><text x="300" y="88" text-anchor="middle" font-family="Arial,sans-serif" font-size="18" fill="#334155">${escapeXml(activeMode.headline)}</text><image href="${escapeXml(qrImage)}" x="60" y="110" width="480" height="480"/><text x="300" y="635" text-anchor="middle" font-family="monospace" font-size="14" fill="#334155">${escapeXml(qrUrl)}</text></svg>`;
        const svgBlob = new Blob([svgMarkup], { type: 'image/svg+xml;charset=utf-8' });
        const objectUrl = URL.createObjectURL(svgBlob);
        const link = document.createElement('a');
        link.href = objectUrl;
        link.download = filename.replace(/\.png$/, '.svg');
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
        setToast({ type: 'success', text: 'QR Code SVG Saved' });
      } catch {
        setToast({ type: 'error', text: 'Could Not Download QR Image - Use Print Poster Instead' });
      }
    } finally {
      setDownloading(false);
    }
  }

  async function handleCopyUrl() {
    if (!qrUrl) return;
    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(qrUrl);
        setCopied(true);
        setToast({ type: 'success', text: 'URL Copied To Clipboard' });
        setTimeout(() => setCopied(false), 2000);
        return;
      }
      throw new Error('Clipboard Unavailable');
    } catch {
      setToast({ type: 'error', text: 'Clipboard Unavailable - Copy URL From Box' });
    }
  }

  async function handleCopyEmbedUrl() {
    if (!embedUrl) return;
    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(embedUrl);
        setEmbedUrlCopied(true);
        setToast({ type: 'success', text: 'Embed URL Copied To Clipboard' });
        setTimeout(() => setEmbedUrlCopied(false), 2000);
        return;
      }
      throw new Error('Clipboard Unavailable');
    } catch {
      setToast({ type: 'error', text: 'Clipboard Unavailable - Copy Embed URL From Box' });
    }
  }

  async function handleCopyEmbedSnippet() {
    if (!embedSnippet) return;
    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(embedSnippet);
        setEmbedCodeCopied(true);
        setToast({ type: 'success', text: 'Embed Code Copied To Clipboard' });
        setTimeout(() => setEmbedCodeCopied(false), 2000);
        return;
      }
      throw new Error('Clipboard Unavailable');
    } catch {
      setToast({ type: 'error', text: 'Clipboard Unavailable - Copy Code From Box' });
    }
  }

  function handlePrintPoster() {
    if (typeof window !== 'undefined' && typeof window.print === 'function') {
      window.print();
    }
  }

  function toggleFullscreen() {
    try {
      if (!fullscreen) {
        setFullscreen(true);
        const p = document.documentElement?.requestFullscreen?.();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      } else {
        setFullscreen(false);
        if (document.fullscreenElement) {
          const p = document.exitFullscreen?.();
          if (p && typeof p.catch === 'function') p.catch(() => {});
        }
      }
    } catch {
      setFullscreen(f => !f);
    }
  }

  useEffect(() => {
    function handleFullscreenChange() {
      if (!document.fullscreenElement) {
        setFullscreen(false);
      }
    }
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', handleFullscreenChange);
  }, []);

  if (!staff) {
    return (
      <CommanderLayout title={`QR Code | ${displayName}`} backHref="/commander/dashboard?card=waitlist">
        <div className="cmd-page flex items-center justify-center min-h-screen bg-[#040D18]">
          <div className="animate-pulse text-[#BDD0E2] text-base font-semibold">Loading...</div>
        </div>
      </CommanderLayout>
    );
  }

  // High-Contrast #SMARTERDESIGN Dark Fullscreen + Crisp White QR Card
  function handlePrintFullTablePlaques() {
    if (typeof window === 'undefined') return;
    const tNum = Math.max(1, parseInt(plaqueTableNum || '1', 10) || 1);
    const cards = Array.from({ length: 9 }, (_, idx) => {
      const seat = idx + 1;
      const vPart = venueId ? `venue=${encodeURIComponent(String(venueId))}&` : '';
      const url = `https://commander.smarter.poker/commander/player/${tNum}?${vPart}seat=${seat}`;
      const imgSrc = qrImageUrl(url, { quietZone: 2 });
      return `<div class="plaque"><div class="club">${escapeXml(displayName)}</div><div class="seat">TABLE ${tNum} · SEAT ${seat}</div><img src="${escapeXml(imgSrc)}" alt="Table ${tNum} Seat ${seat} QR" /><div class="hint">Scan For Food, Chips &amp; Floor</div></div>`;
    }).join('');
    const win = window.open('', '_blank', 'width=900,height=960');
    if (!win) {
      setToast({ type: 'error', text: 'Pop-Up Blocked. Allow Pop-Ups To Print Seat Plaque Sheet.' });
      return;
    }
    win.document.write(`<!DOCTYPE html><html><head><title>Table ${tNum} Seat Plaques</title><style>@page{size:letter portrait;margin:0.35in}body{font-family:Arial,sans-serif;background:#fff;color:#040D18;margin:0}.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:12px}.plaque{border:2px dashed #040D18;border-radius:10px;padding:12px;text-align:center;page-break-inside:avoid}.club{font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.6px}.seat{font-size:15px;font-weight:900;margin:4px 0 8px}.plaque img{width:140px;height:140px;display:block;margin:0 auto 6px}.hint{font-size:10px;color:#334155}</style></head><body><div class="grid">${cards}</div></body></html>`);
    win.document.close();
    win.focus();
    win.print();
  }

  if (fullscreen) {
    return (
      <div
        className="min-h-screen bg-[#040D18] text-[#F2F7FF] flex flex-col items-center justify-center p-8 cursor-pointer select-none"
        onClick={toggleFullscreen}
      >
        {clubLogoUrl && (
          <img
            src={clubLogoUrl}
            alt={displayName}
            className="w-20 h-20 rounded-2xl object-contain mb-4 border border-[#445E77] bg-[#0A1829] p-2"
          />
        )}
        <h1 className="text-4xl font-black text-[#F2F7FF] tracking-wide text-center mb-2">
          {displayName}
        </h1>
        <p className="text-2xl font-bold text-[#F2F7FF] mb-8 text-center">
          {activeMode.headline}
        </p>
        <div className="bg-white rounded-3xl p-8 shadow-2xl border-4 border-[#1054AE]">
          <img
            src={qrImage}
            alt={`${activeMode.label} QR Code`}
            className="w-80 h-80 sm:w-96 sm:h-96 block"
          />
        </div>
        <p className="text-base font-mono text-[#BDD0E2] mt-6 text-center break-all max-w-xl">
          {qrUrl}
        </p>
        <p className="text-sm text-[#7F97B0] mt-6 font-semibold">
          Tap Anywhere To Exit Fullscreen
        </p>
      </div>
    );
  }

  return (
    <CommanderLayout title={`QR Code | ${displayName}`} backHref="/commander/dashboard?card=waitlist">
      <>
        <SEOHead
          title="Commander - Venue QR Code"
          description="Club Commander Poker Room Management Tool."
          noindex={true}
        />

        <InlineStyle css={`
          @media print {
            body * { visibility: hidden !important; }
            #qr-print-poster, #qr-print-poster * { visibility: visible !important; }
            #qr-print-poster {
              position: fixed !important;
              inset: 0 !important;
              width: 100% !important;
              height: 100% !important;
              background: #FFFFFF !important;
              color: #040D18 !important;
              display: flex !important;
              flex-direction: column !important;
              align-items: center !important;
              justify-content: center !important;
              padding: 0.75in !important;
              box-sizing: border-box !important;
            }
            @page { size: letter portrait; margin: 0.5in; }
          }
        `} />

        <div className="cmd-page min-h-screen bg-[#040D18] text-[#F2F7FF]">
          <PageBar
            title="Venue QR Codes"
            summary="Display Or Print High-Contrast QR Codes For Check-In, Mobile Waitlist, And Live Lobby Boards."
            steps={QR_STEPS}
            status={displayName}
            className="cmd-header-bar px-4 py-1.5"
            innerClassName="max-w-2xl mx-auto"
          />

          <main className="max-w-2xl mx-auto px-4 py-6 space-y-4">
            {toast && (
              <div className={`rounded-xl px-4 py-3 text-sm font-semibold border ${
                toast.type === 'success'
                  ? 'bg-[#1054AE]/15 border-[#1054AE]/40 text-[#F2F7FF]'
                  : 'bg-[#EF4444]/15 border-[#EF4444]/40 text-[#EF4444]'
              }`}>
                {toast.text}
              </div>
            )}

            {/* Multi-Mode Selector */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2" data-tour="qr-modes">
              {QR_MODES.map(m => {
                const Icon = m.icon;
                const active = m.id === activeMode.id;
                return (
                  <SatinButton variant={active ? 'primary' : 'secondary'}
                    key={m.id}
                    onClick={() => setModeId(m.id)}
                    className={`min-w-0 min-h-[48px] px-1 sm:px-3 py-2.5 rounded-xl border text-xs sm:text-sm font-bold flex flex-col sm:flex-row items-center justify-center gap-1 sm:gap-2 transition-colors ${
                      active
                        ? 'border-[#1054AE] text-white'
                        : 'border-[#445E77] text-[#BDD0E2] hover:bg-[#132A42]'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="leading-tight text-center">{m.label}</span>
                  </SatinButton>
                );
              })}
            </div>

            {activeMode.id === 'table_seat' && (
              <div
                data-testid="qr-seat-plaque-controls"
                className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-4 flex flex-wrap items-end justify-between gap-3"
              >
                <div className="flex flex-wrap items-end gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-[#BDD0E2] mb-1">Table Number</label>
                    <input
                      type="number"
                      min="1"
                      max="99"
                      value={plaqueTableNum}
                      onChange={(e) => setPlaqueTableNum(e.target.value)}
                      className="w-24 px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-sm text-[#F2F7FF]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[#BDD0E2] mb-1">Seat Number</label>
                    <select
                      value={plaqueSeatNum}
                      onChange={(e) => setPlaqueSeatNum(e.target.value)}
                      className="w-28 px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-sm text-[#F2F7FF]"
                    >
                      {Array.from({ length: 10 }, (_, idx) => String(idx + 1)).map((s) => (
                        <option key={s} value={s}>Seat {s}</option>
                      ))}
                    </select>
                  </div>
                </div>
                <SatinButton
                  type="button"
                  variant="primary"
                  size="sm"
                  onClick={handlePrintFullTablePlaques}
                  data-testid="qr-print-seat-plaques-btn"
                  className="inline-flex items-center gap-1.5"
                >
                  <Printer className="w-4 h-4" /> Print Full Table Sheet (Seats 1-9)
                </SatinButton>
              </div>
            )}

            {activeMode.id === 'calibration_sheet' ? (
              <VenueCalibrationSheetPanel venueId={venueId} venueName={displayName} />
            ) : (
            <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-6 sm:p-8 text-center">
              <div className="w-16 h-16 bg-[#0C55C0]/20 border border-[#1054AE]/40 rounded-2xl flex items-center justify-center mx-auto mb-3">
                <QrCode className="w-8 h-8 text-[#F2F7FF]" />
              </div>

              <h2 className="text-2xl font-extrabold text-white mb-1">
                {activeMode.headline}
              </h2>
              <p className="text-sm text-[#BDD0E2] mb-6">
                {activeMode.subtitle}
              </p>

              {/* High-Contrast White QR Container */}
              <div className="bg-white rounded-2xl p-5 mb-6 inline-block border-2 border-[#1054AE]/50 shadow-lg">
                {qrUrl ? (
                  <img
                    src={qrImage}
                    alt={`${activeMode.label} QR Code`}
                    className="w-64 h-64 mx-auto block"
                  />
                ) : (
                  <div className="w-64 h-64 bg-[#132A42] animate-pulse rounded-lg" />
                )}
              </div>

              {/* URL Display + Copy */}
              <div className="bg-[#040D18] border border-[#445E77] rounded-xl p-3 mb-6 flex items-center gap-3 text-left">
                <div className="flex-1 min-w-0">
                  <p className="text-xs text-[#F2F7FF] font-semibold mb-0.5">{activeMode.label} URL</p>
                  <p className="text-xs sm:text-sm text-white font-mono break-all">{qrUrl}</p>
                </div>
                <SatinButton variant="secondary"
                  onClick={handleCopyUrl}
                  aria-label="Copy URL"
                  className="shrink-0 min-h-[44px] sm:min-h-[40px] px-3 rounded-lg border border-[#445E77] text-xs font-bold text-[#F2F7FF] flex items-center gap-1.5 active:bg-[#1B3753]"
                >
                  {copied ? <CheckCircle2 className="w-4 h-4 text-[#F2F7FF]" /> : <Copy className="w-4 h-4 text-[#F2F7FF]" />}
                  {copied ? 'Copied' : 'Copy'}
                </SatinButton>
              </div>

              {/* Action Buttons */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3" data-tour="qr-actions">
                <SatinButton variant="secondary"
                  onClick={handleDownload}
                  disabled={downloading || !qrUrl}
                  className="min-h-[46px] rounded-xl border border-[#445E77] text-white text-sm font-bold flex items-center justify-center gap-2 active:scale-[0.98] disabled:opacity-50"
                >
                  <Download className="w-4 h-4 text-[#F2F7FF]" />
                  {downloading ? 'Saving...' : 'Download PNG'}
                </SatinButton>
                <SatinButton variant="secondary"
                  onClick={handlePrintPoster}
                  disabled={!qrUrl}
                  className="min-h-[46px] rounded-xl border border-[#445E77] text-white text-sm font-bold flex items-center justify-center gap-2 active:scale-[0.98] disabled:opacity-50"
                >
                  <Printer className="w-4 h-4 text-[#F2F7FF]" />
                  Print Poster
                </SatinButton>
                <SatinButton variant="primary"
                  onClick={toggleFullscreen}
                  disabled={!qrUrl}
                  className="min-h-[46px] rounded-xl text-white text-sm font-bold flex items-center justify-center gap-2 active:scale-[0.98] disabled:opacity-50"
                >
                  <Maximize2 className="w-4 h-4" />
                  Fullscreen
                </SatinButton>
              </div>
            </div>
            )}

            {/* Live Website Embed Generator Card */}
            <section
              aria-label="Live Website Embed Generator"
              data-tour="embed-generator"
              className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-6 space-y-4"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-start gap-3 min-w-0">
                  <div className="w-11 h-11 rounded-xl bg-[#132240] border border-[#1054AE]/50 flex items-center justify-center shrink-0">
                    <Code2 className="w-5 h-5 text-[#F2F7FF]" />
                  </div>
                  <div className="min-w-0">
                    <h2 className="text-lg font-extrabold text-[#F2F7FF]">
                      Live Website Embed Generator
                    </h2>
                    <p className="text-xs sm:text-sm text-[#A9BDD1] mt-0.5">
                      Display Live Cash Games, Waitlist Counts, Tournaments, And Promos On Your Website.
                    </p>
                  </div>
                </div>

                {/* Compact Mode Toggle */}
                <SatinButton variant={embedCompact ? 'primary' : 'secondary'}
                  type="button"
                  role="switch"
                  aria-checked={embedCompact}
                  aria-label="Toggle Compact Mode"
                  onClick={() => setEmbedCompact((prev) => !prev)}
                  className={`shrink-0 min-h-[44px] sm:min-h-[40px] px-3.5 py-2 rounded-xl border text-xs font-bold flex items-center gap-2.5 transition-colors ${
                    embedCompact
                      ? 'border-[#1054AE] text-[#F2F7FF]'
                      : 'border-[#445E77] text-[#A9BDD1]'
                  }`}
                >
                  <span>Compact Mode</span>
                  <span
                    className={`w-9 h-5 rounded-full p-0.5 flex items-center transition-colors ${
                      embedCompact ? 'bg-[#1054AE] justify-end' : 'bg-[#1E3A5F] justify-start'
                    }`}
                  >
                    <span className="w-4 h-4 rounded-full bg-[#F2F7FF] block" />
                  </span>
                </SatinButton>
              </div>

              {/* Embed URL Preview */}
              <div className="bg-[#0D192E] border border-[#1E3A5F] rounded-xl p-3 flex flex-wrap sm:flex-nowrap items-center gap-3">
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-bold text-[#F2F7FF] mb-0.5">
                    {embedCompact ? 'Compact Embed URL' : 'Standard Dark Embed URL'}
                  </p>
                  <p className="text-xs sm:text-sm text-[#F2F7FF] font-mono break-all">
                    {embedUrl}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <SatinButton variant="secondary"
                    type="button"
                    onClick={handleCopyEmbedUrl}
                    disabled={!embedUrl}
                    aria-label="Copy Embed URL"
                    className="min-h-[44px] sm:min-h-[38px] px-3 rounded-lg border border-[#445E77] text-xs font-bold text-[#F2F7FF] flex items-center gap-1.5 disabled:opacity-50"
                  >
                    {embedUrlCopied ? <CheckCircle2 className="w-4 h-4 text-[#F2F7FF]" /> : <Copy className="w-4 h-4 text-[#F2F7FF]" />}
                    {embedUrlCopied ? 'Copied' : 'Copy URL'}
                  </SatinButton>
                  {embedPreviewHref && (
                    <a
                      href={embedPreviewHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="min-h-[38px] px-3 rounded-lg bg-[#132240] border border-[#1054AE]/60 text-xs font-bold text-[#F2F7FF] flex items-center gap-1.5"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      Preview
                    </a>
                  )}
                </div>
              </div>

              {/* Ready-To-Paste Iframe Snippet */}
              <div className="bg-[#0D192E] border border-[#1E3A5F] rounded-xl p-3 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-bold text-[#F2F7FF]">
                    Ready-To-Paste Embed Code
                  </p>
                  <SatinButton variant="primary"
                    type="button"
                    onClick={handleCopyEmbedSnippet}
                    disabled={!embedSnippet}
                    aria-label="Copy Embed Code"
                    className="min-h-[44px] sm:min-h-[36px] px-3.5 rounded-lg text-xs font-bold text-white flex items-center gap-1.5 active:scale-[0.98] disabled:opacity-50"
                  >
                    {embedCodeCopied ? <CheckCircle2 className="w-4 h-4 text-[#F2F7FF]" /> : <Copy className="w-4 h-4 text-[#F2F7FF]" />}
                    {embedCodeCopied ? 'Copied Snippet' : 'Copy Embed Code'}
                  </SatinButton>
                </div>
                <pre className="bg-[#0A1829] border border-[#1E3A5F] rounded-lg p-3 overflow-x-auto text-xs font-mono text-[#A9BDD1] whitespace-pre-wrap break-all">
                  <code>{embedSnippet}</code>
                </pre>
              </div>
            </section>
          </main>

          {/* Dedicated 8.5x11" High-Contrast Printable Lobby Standee Poster (hidden on screen, shown on @media print) */}
          <div id="qr-print-poster" className="hidden">
            {clubLogoUrl && (
              <img src={clubLogoUrl} alt={displayName} style={{ width: 96, height: 96, objectFit: 'contain', marginBottom: 16 }} />
            )}
            <h2 style={{ fontSize: 42, fontWeight: 900, color: '#040D18', margin: '0 0 8px', textAlign: 'center', textTransform: 'uppercase' }}>
              {displayName}
            </h2>
            <p style={{ fontSize: 24, fontWeight: 700, color: '#0C55C0', margin: '0 0 8px', textAlign: 'center' }}>
              {activeMode.headline}
            </p>
            <p style={{ fontSize: 16, color: '#334155', margin: '0 0 28px', textAlign: 'center' }}>
              {activeMode.subtitle}
            </p>
            <div style={{ border: '4px solid #040D18', borderRadius: 20, padding: 20, background: '#FFFFFF', marginBottom: 24 }}>
              {qrUrl && <img src={qrImage} alt={`${activeMode.label} Poster QR`} style={{ width: 380, height: 380, display: 'block' }} />}
            </div>
            <p style={{ fontSize: 14, fontFamily: 'monospace', color: '#334155', margin: '0 0 12px', textAlign: 'center', wordBreak: 'break-all', maxWidth: '100%' }}>
              {qrUrl}
            </p>
            <p style={{ fontSize: 12, fontWeight: 700, color: '#475569', letterSpacing: 2, textTransform: 'uppercase', margin: 0 }}>
              Powered By Club Commander · Smarter.Poker
            </p>
          </div>
        </div>
      </>
    </CommanderLayout>
  );
}
