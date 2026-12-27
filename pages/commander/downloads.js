/**
 * Downloads
 * /commander/downloads
 * Club Commander Desktop for this computer, read from the latest published
 * release, plus the floor station links and the tablet install guide.
 */
import { useState, useEffect, useCallback } from 'react';
import SEOHead from '../../src/components/seo/SEOHead';
import Link from 'next/link';
import {
  Check, Tablet, Copy, ExternalLink, Download, ShieldCheck, RefreshCw, Loader2,
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import CobaltWorkspace from '../../src/components/commander/shared/CobaltWorkspace';
import { SatinButton, SatinChip } from '../../src/components/commander/shared/Satin';
import { busEmit } from '../../src/engine/EventBus';
import {
  PLATFORMS, RELEASES_PAGE_URL, platformFromUserAgent, isMobileUserAgent,
} from '../../src/lib/commander/desktopRelease';
import { probeLanPrintBridge } from '../../src/lib/commander/lanPrintClient';
import { readJson } from '../../src/lib/commander/apiShape';
import styles from '../../styles/CommanderDownloads.module.css';

const ASSET_PREFIX = process.env.NEXT_PUBLIC_COMMANDER_ASSET_PREFIX || '';
const TOOL_ART = `${ASSET_PREFIX}/images/commander/poker-tools`;

const PLATFORM_NAMES = { windows: 'Windows', mac: 'macOS', linux: 'Linux' };

const MAC_XATTR_CMD = 'xattr -cr /Applications/Club\\ Commander.app';

const FLOOR_STATIONS = [
  { label: 'Player Kiosk', path: '/commander/kiosk', desc: 'Self-Service Check-In And Waitlist Signup', art: `${TOOL_ART}/kiosk.webp` },
  { label: 'Waitlist Desk', path: '/commander/waitlist/desk', desc: 'Brush Desk Call, Seat, And Pass Board', art: `${TOOL_ART}/waitlist-desk.webp` },
  { label: 'Table Tablets', path: '/commander/table-tablets', desc: 'Dealer Station And Time-Clock Tablets', art: `${TOOL_ART}/table-tablets.webp` },
  { label: 'TV Displays', path: '/commander/displays', desc: 'Waitlist, Tables, High Hands And Clock TVs', art: `${TOOL_ART}/displays.webp` },
  { label: 'Print Station', path: '/commander/print-station', desc: 'Dedicated Card And Receipt Printer Hub', art: `${ASSET_PREFIX}/images/smarterdesign/headers/receipts-seal.webp` },
];

const HIGHLIGHTS = ['Automatic Updates', 'Direct Printing', 'One-Click Launch'];

function requirementsFor(platform, release) {
  if (platform === 'windows') return ['Windows 10 Or Later', '4GB RAM Minimum', '200MB Disk Space'];
  if (platform === 'linux') return ['Ubuntu 20.04+ Or Equivalent', '4GB RAM Minimum', '200MB Disk Space'];
  const arches = (release && release.macArches) || [];
  const chip =
    arches.includes('arm64') && arches.includes('x64')
      ? 'Apple Silicon Or Intel Mac'
      : arches.includes('x64')
        ? 'Intel Mac'
        : 'Apple Silicon (M1 And Later)';
  return ['macOS 11 (Big Sur) Or Later', chip, '4GB RAM Minimum', '200MB Disk Space'];
}

function releasedOn(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'America/Chicago' });
}

/** Numeric compare of dotted versions; null when either side is not one. */
function compareVersions(a, b) {
  const parse = (v) => (/^\d+(\.\d+)*$/.test(String(v || '')) ? String(v).split('.').map(Number) : null);
  const pa = parse(a);
  const pb = parse(b);
  if (!pa || !pb) return null;
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

export default function DownloadsPage() {
  useEffect(() => { busEmit.sessionStart('commander-downloads'); }, []);
  const [platform, setPlatform] = useState('windows');
  const [detected, setDetected] = useState(null);
  const [onMobile, setOnMobile] = useState(false);
  const [status, setStatus] = useState('loading');
  const [release, setRelease] = useState(null);
  const [stale, setStale] = useState(false);
  const [desktopRuntime, setDesktopRuntime] = useState(null);
  const [localBridge, setLocalBridge] = useState(null);
  const [lanDaemonBridge, setLanDaemonBridge] = useState(null);
  const [copyFeedback, setCopyFeedback] = useState(null);
  const copiedId = copyFeedback?.copied ? copyFeedback.id : '';

  useEffect(() => {
    const ua = navigator.userAgent || '';
    const mobile = isMobileUserAgent(ua);
    setOnMobile(mobile);
    const found = platformFromUserAgent(ua);
    setPlatform(found);
    if (!mobile) setDetected(found);
    const bridgeVer = typeof window !== 'undefined'
      ? String(
          window.clubCommanderDesktop?.appVersion ||
          (typeof window.electronAPI?.getVersion === 'function' ? window.electronAPI.getVersion() : '') ||
          ''
        ).trim()
      : '';
    const appMatch = ua.match(/ClubCommander\/([\d.]+)/i);
    if (bridgeVer) setDesktopRuntime({ version: bridgeVer });
    else if (appMatch) setDesktopRuntime({ version: appMatch[1] });
    else if (/Electron\//i.test(ua)) setDesktopRuntime({ version: '' });

    let cancelled = false;
    import('../../src/lib/commander/escposPrinter')
      .then((mod) => mod.probeLocalPrintBridge?.())
      .then((info) => {
        if (!cancelled && info?.available) {
          setLocalBridge(info);
          if (info.version) {
            setDesktopRuntime((prev) => (prev && !prev.version ? { version: info.version } : prev));
          }
        }
      })
      .catch(() => {});
    probeLanPrintBridge()
      .then((info) => {
        if (!cancelled && info?.available) {
          setLanDaemonBridge(info);
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  const load = useCallback(async (opts) => {
    const signal = opts instanceof AbortSignal ? opts : (opts?.signal instanceof AbortSignal ? opts.signal : undefined);
    setStatus('loading');
    try {
      const res = await fetch('/api/commander/desktop-release', {
        headers: { Accept: 'application/json' },
        ...(signal ? { signal } : {}),
      });
      const body = await readJson(res);
      if (signal?.aborted) return;
      if (res.ok && body && body.available && body.release) {
        setRelease(body.release);
        setStale(Boolean(body.stale));
        setStatus('ready');
      } else {
        setStatus('unavailable');
      }
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setStatus('unavailable');
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    load({ signal: controller.signal });
    return () => controller.abort();
  }, [load]);

  useEffect(() => {
    if (!copyFeedback) return undefined;
    const timer = setTimeout(() => setCopyFeedback(null), 4000);
    return () => clearTimeout(timer);
  }, [copyFeedback]);

  async function copyText(id, text) {
    try {
      await navigator.clipboard.writeText(text);
      setCopyFeedback({ id, copied: true });
    } catch {
      setCopyFeedback({ id, copied: false });
    }
  }

  const files = (release && release.platforms && release.platforms[platform]) || [];
  const primary = files[0] || null;
  // A browser cannot be trusted to say which processor a Mac has, so the
  // Apple Silicon build leads and the Intel build sits right beside it.
  const intelTwin = primary && primary.arch === 'arm64'
    ? files.find((f) => f.kind === primary.kind && f.arch === 'x64') || null
    : null;
  const others = files.filter((f) => f !== primary && f !== intelTwin);
  const releasesUrl = (release && release.releaseUrl) || RELEASES_PAGE_URL;
  const releaseNotes = release?.notes || release?.body || '';
  const runtimeCompare = desktopRuntime?.version && release?.version
    ? compareVersions(desktopRuntime.version, release.version)
    : null;

  const tabletCard = (
    <section className={styles.well} aria-label="Tablet And Phone Install">
      <div className={styles.station} style={{ boxShadow: 'none', border: 0, background: 'none', padding: 0 }}>
        <span className={styles.artWell} aria-hidden="true">
          <img src={`${TOOL_ART}/table-tablets.webp`} width={52} height={52} alt="" />
        </span>
        <div className="min-w-0">
          <h2 className={styles.sectionTitle}>iPad &amp; Android</h2>
          <p className={styles.stationDesc}>Add Commander To The Home Screen. No App Store Needed.</p>
        </div>
      </div>
      <Link
        href="/commander/install"
        className="w-full min-h-[48px] py-3 rounded-xl bg-[#0C55C0] text-white font-bold text-sm flex items-center justify-center gap-2"
      >
        <Tablet className="w-4 h-4" aria-hidden="true" />
        View iPad &amp; Android Install Guide
      </Link>
    </section>
  );

  return (
    <CommanderLayout title="Download Club Commander - Desktop App" backHref="/commander/dashboard?card=reports">
      <CobaltWorkspace section="reports">
      <main className="min-h-screen bg-[#040D18] font-sans">
        <SEOHead
          title="Commander - Downloads"
          description="Club Commander Poker Room Management Tool."
          noindex={true}
        />

        <div className={styles.page}>
          {/* Emblem, wordmark and release identity */}
          <section className={`${styles.hero} ${styles.wide}`} aria-label="Club Commander Desktop">
            <div className={styles.emblem} aria-hidden="true" data-commander-desktop-emblem="">
              <span className={styles.emblemSheen} />
              <span className={styles.emblemBezel} />
              <span className={styles.emblemLed} />
              <span className={styles.emblemGlass}>
                <img src={`${TOOL_ART}/poker-room.webp`} width={160} height={160} alt="" draggable={false} />
              </span>
            </div>
            <div className={styles.heroCopy}>
              <h2 className={styles.wordmark}>Club Commander</h2>
              <span className={styles.edition}>Desktop</span>
              <div className={styles.meta}>
                {status === 'ready' && release && (
                  <span className={`${styles.chip} ${styles.chipLive}`} data-desktop-release-version>
                    <Check className="w-3.5 h-3.5" aria-hidden="true" />
                    Version {release.version}
                    {releasedOn(release.publishedAt) ? ` - Released ${releasedOn(release.publishedAt)}` : ''}
                  </span>
                )}
                {desktopRuntime && (
                  <span className={styles.chip} data-desktop-runtime="">
                    <Check className="w-3.5 h-3.5" aria-hidden="true" />
                    {runtimeCompare === null
                      ? `You Are Using The Desktop App${desktopRuntime.version ? ` (${desktopRuntime.version})` : ''}`
                      : runtimeCompare < 0
                        ? `Update Available: You Have ${desktopRuntime.version}`
                        : `Up To Date (${desktopRuntime.version})`}
                  </span>
                )}
                {localBridge?.available && (
                  <Link
                    href="/commander/print-station"
                    className={`${styles.chip} ${styles.chipLive}`}
                    data-testid="downloads-print-bridge-badge"
                  >
                    <Check className="w-3.5 h-3.5" aria-hidden="true" />
                    Print Bridge Connected{localBridge.version ? ` (v${localBridge.version})` : ''}
                  </Link>
                )}
                {HIGHLIGHTS.map((h) => <span key={h} className={styles.chip}>{h}</span>)}
              </div>
            </div>
          </section>

          <div role="status" className={styles.wide}>
            {copyFeedback && !copyFeedback.copied && (
              <p className="px-4 py-2.5 rounded-xl text-sm font-medium bg-[#EF4444]/15 text-[#FCA5A5] border border-[#EF4444]/30">
                Could Not Copy. Select And Copy The Text Or Link Manually.
              </p>
            )}
          </div>

          {onMobile && <div className={styles.wide}>{tabletCard}</div>}

          {/* The download */}
          <section className={styles.well} aria-label="Desktop Download">
            {status === 'loading' && (
              <div className="flex items-center justify-center gap-3 py-10 text-[#BDD0E2]" data-desktop-downloads-state="loading">
                <Loader2 className="w-5 h-5 animate-spin text-[#F2F7FF]" aria-hidden="true" />
                Loading Downloads...
              </div>
            )}

            {status === 'unavailable' && (
              <div className="text-center py-4" data-desktop-downloads-state="unavailable" role="alert">
                <h3 className="text-[#F2F7FF] font-bold text-xl mb-2">Downloads Unavailable, Try Again</h3>
                <p className="text-[#BDD0E2] text-sm mb-5">
                  The Latest Release Could Not Be Loaded. Every Installer Is Also On The Releases Page.
                </p>
                <div className="flex flex-col sm:flex-row gap-3 justify-center">
                  <SatinButton
                    variant="primary"
                    size="lg"
                    onClick={load}
                    className="min-h-[48px] px-6 py-3 font-bold flex items-center justify-center gap-2"
                  >
                    <RefreshCw className="w-4 h-4" aria-hidden="true" />
                    Try Again
                  </SatinButton>
                  <a
                    href={RELEASES_PAGE_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="min-h-[48px] px-6 py-3 rounded-xl bg-[#132A42] text-[#F2F7FF] font-bold flex items-center justify-center gap-2"
                  >
                    Open Releases Page
                    <ExternalLink className="w-4 h-4" aria-hidden="true" />
                  </a>
                </div>
              </div>
            )}

            {status === 'ready' && release && (
              <div className="grid gap-4" data-desktop-downloads-state="ready">
                {stale && (
                  <p className="px-3 py-2 rounded-lg text-xs font-medium bg-[#1054AE]/10 text-[#F2F7FF] border border-[#1054AE]/30" data-desktop-release-stale="">
                    Showing The Last Release We Could Confirm. Check The Releases Page For Anything Newer.
                  </p>
                )}

                <div className={styles.segments} role="group" aria-label="Operating System">
                  {PLATFORMS.map((key) => (
                    <SatinChip
                      key={key}
                      selected={platform === key}
                      onClick={() => setPlatform(key)}
                      className={styles.segment}
                    >
                      {PLATFORM_NAMES[key]}
                    </SatinChip>
                  ))}
                </div>
                {detected && (
                  <p className={styles.fileLine} data-desktop-detected={detected}>
                    {detected === platform
                      ? `This Computer Runs ${PLATFORM_NAMES[detected]}.`
                      : `This Computer Runs ${PLATFORM_NAMES[detected]}. You Are Viewing ${PLATFORM_NAMES[platform]}.`}
                  </p>
                )}

                {primary ? (
                  <>
                    <a
                      href={primary.url}
                      rel="noopener noreferrer"
                      data-desktop-download={primary.kind}
                      className={styles.primary}
                    >
                      <Download className="w-6 h-6 shrink-0" aria-hidden="true" />
                      Download {primary.label}
                    </a>
                    <p className={styles.fileLine}>
                      {primary.fileName}{primary.sizeLabel ? ` (${primary.sizeLabel})` : ''}
                    </p>

                    {intelTwin && (
                      <a
                        href={intelTwin.url}
                        rel="noopener noreferrer"
                        data-desktop-download={intelTwin.kind}
                        data-desktop-intel=""
                        className={styles.secondary}
                      >
                        <Download className="w-4 h-4 shrink-0" aria-hidden="true" />
                        <span>Intel Mac? Download {intelTwin.label}</span>
                      </a>
                    )}

                    {others.length > 0 && (
                      <details className={styles.fold}>
                        <summary>Other {PLATFORM_NAMES[platform]} Downloads ({others.length})</summary>
                        <div className={styles.foldBody}>
                          {others.map((file) => (
                            <div key={file.fileName} className={styles.altRow}>
                              <a
                                href={file.url}
                                rel="noopener noreferrer"
                                data-desktop-download={file.kind}
                                className={styles.altLink}
                              >
                                Download {file.label}
                              </a>
                              <span className="text-[#9FB3C8] text-xs break-all">
                                {file.fileName}{file.sizeLabel ? ` (${file.sizeLabel})` : ''}
                              </span>
                            </div>
                          ))}
                        </div>
                      </details>
                    )}

                    {primary.sha256 && (
                      <details className={styles.fold}>
                        <summary>
                          <span className="flex items-center gap-2">
                            <ShieldCheck className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
                            Verify This Download
                          </span>
                        </summary>
                        <div className={styles.foldBody}>
                          <div className={styles.altRow}>
                            <code className={styles.mono}>SHA-256: {String(primary.sha256)}</code>
                            <SatinButton
                              variant="secondary"
                              size="sm"
                              onClick={() => copyText('sha', String(primary.sha256))}
                              className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1 shrink-0"
                            >
                              {copiedId === 'sha' ? <Check className="w-3.5 h-3.5 text-[#F2F7FF]" /> : <Copy className="w-3.5 h-3.5" />}
                              {copiedId === 'sha' ? 'Copied' : 'Copy Checksum'}
                            </SatinButton>
                          </div>
                        </div>
                      </details>
                    )}
                  </>
                ) : (
                  <div className="text-center py-3">
                    <p className="text-[#BDD0E2] mb-3">
                      This Release Has No {PLATFORM_NAMES[platform]} Download. See The Releases Page For Earlier Builds.
                    </p>
                    <a
                      href={releasesUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex min-h-[44px] items-center gap-2 px-5 py-2 rounded-xl bg-[#132A42] text-[#F2F7FF] font-bold"
                    >
                      Open Releases Page
                      <ExternalLink className="w-4 h-4" aria-hidden="true" />
                    </a>
                  </div>
                )}

                {platform === 'mac' && primary && (
                  <details className={styles.fold}>
                    <summary>macOS Says The App Cannot Be Opened?</summary>
                    <div className={styles.foldBody}>
                      <p className="text-[#BDD0E2] text-sm">
                        Run This Command In Terminal To Clear The Quarantine Flag, Then Open The App Again.
                      </p>
                      <div className={styles.altRow}>
                        <code className={styles.mono}>{MAC_XATTR_CMD}</code>
                        <SatinButton
                          variant="secondary"
                          size="sm"
                          onClick={() => copyText('mac-cmd', MAC_XATTR_CMD)}
                          className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1 shrink-0"
                        >
                          {copiedId === 'mac-cmd' ? <Check className="w-3.5 h-3.5 text-[#F2F7FF]" /> : <Copy className="w-3.5 h-3.5" />}
                          {copiedId === 'mac-cmd' ? 'Copied' : 'Copy Command'}
                        </SatinButton>
                      </div>
                    </div>
                  </details>
                )}

                <details className={styles.fold}>
                  <summary>System Requirements</summary>
                  <div className={styles.foldBody}>
                    <ul className="text-[#BDD0E2] text-sm space-y-1.5">
                      {requirementsFor(platform, release).map((req) => (
                        <li key={req} className="flex items-center gap-2">
                          <Check className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" aria-hidden="true" /> {req}
                        </li>
                      ))}
                    </ul>
                  </div>
                </details>

                {releaseNotes && (
                  <details className={styles.fold}>
                    <summary>What Is New In Version {release.version}</summary>
                    <div className={styles.foldBody}>
                      <div className="p-3 rounded-lg bg-[#040D18] border border-[#445E77] text-sm text-[#BDD0E2] whitespace-pre-wrap max-h-60 overflow-y-auto" data-desktop-release-notes="">
                        {releaseNotes}
                      </div>
                    </div>
                  </details>
                )}

                <a
                  href={releasesUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="justify-self-center inline-flex min-h-[44px] items-center gap-1.5 text-[#F2F7FF] text-sm font-semibold"
                >
                  View All Releases On GitHub
                  <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                </a>
              </div>
            )}
          </section>

          {/* Floor station links */}
          <div className={styles.side}>
          <section className={styles.well} aria-label="Floor Stations">
            <h2 className={styles.sectionTitle}>Floor Stations</h2>
            <div className={styles.stationGrid}>
              {FLOOR_STATIONS.map((station) => (
                <div key={station.path} className={styles.station} data-floor-station={station.path}>
                  <span className={styles.artWell} aria-hidden="true">
                    <img src={station.art} width={52} height={52} alt="" loading="lazy" />
                  </span>
                  <div className="min-w-0">
                    <p className={styles.stationName}>{station.label}</p>
                    <p className={styles.stationDesc}>{station.desc}</p>
                  </div>
                  <div className={styles.stationActions}>
                    <SatinButton
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        const origin = typeof window !== 'undefined' ? window.location.origin : 'https://commander.smarter.poker';
                        copyText(station.path, `${origin}${station.path}`);
                      }}
                      aria-label={copiedId === station.path ? `Copied ${station.label} URL` : `Copy URL For ${station.label}`}
                      className="min-h-[44px] px-2.5 text-sm font-semibold flex items-center justify-center gap-1.5"
                    >
                      {copiedId === station.path ? <Check className="w-4 h-4 text-[#F2F7FF]" /> : <Copy className="w-4 h-4" />}
                      {copiedId === station.path ? 'Copied' : 'Copy URL'}
                    </SatinButton>
                    <Link
                      href={station.path}
                      aria-label={`Open ${station.label}`}
                      className="min-h-[44px] px-2.5 py-1.5 rounded-lg bg-[#0C55C0] text-sm font-semibold text-white flex items-center justify-center gap-1.5"
                    >
                      Open
                      <ExternalLink className="w-4 h-4" aria-hidden="true" />
                    </Link>
                  </div>
                </div>
              ))}
            </div>
          </section>

          {!onMobile && tabletCard}

          <section
            className={styles.well}
            aria-label="Universal LAN Ethernet Print Bridge"
            data-testid="downloads-lan-print-bridge-card"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className={styles.sectionTitle}>LAN Ethernet (:9100) Print &amp; Cash-Drawer Bridge</h2>
              {lanDaemonBridge?.available && (
                <span className={`${styles.chip} ${styles.chipLive}`} data-testid="lan-daemon-active-badge">
                  <Check className="w-3.5 h-3.5" aria-hidden="true" />
                  Bridge Active{lanDaemonBridge.version ? ` (v${lanDaemonBridge.version})` : ''}
                </span>
              )}
            </div>
            <p className={styles.stationDesc}>
              Zero-Dependency Node 20+ Companion Daemon (<code className={styles.mono}>localhost:18100</code>) For Direct Ethernet TCP <code className={styles.mono}>:9100</code> ESC/POS Thermal Printing And RJ11 Cash-Drawer Solenoid Kick Pulses From Chrome, Safari, Or Edge.
            </p>
            <a
              href="/downloads/commander-lan-print-bridge.mjs"
              download="commander-lan-print-bridge.mjs"
              data-testid="download-lan-print-bridge-mjs"
              className="w-full min-h-[48px] py-3 px-4 rounded-xl bg-[#0C55C0] text-white font-bold text-sm flex items-center justify-center gap-2"
            >
              <Download className="w-4 h-4 shrink-0" aria-hidden="true" />
              Download LAN Print Bridge Script
            </a>
            <details className={styles.fold}>
              <summary>Quick Setup &amp; Pairing Instructions</summary>
              <div className={styles.foldBody}>
                <p className="text-[#BDD0E2] text-xs">
                  1. Save <code className={styles.mono}>commander-lan-print-bridge.mjs</code> On The Cage Or Print-Station Computer And Run With Node 20+.
                </p>
                <div className={styles.altRow}>
                  <code className={styles.mono}>node commander-lan-print-bridge.mjs</code>
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    onClick={() => copyText('lan-bridge-cmd', 'node commander-lan-print-bridge.mjs')}
                    className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1 shrink-0"
                  >
                    {copiedId === 'lan-bridge-cmd' ? <Check className="w-3.5 h-3.5 text-[#F2F7FF]" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedId === 'lan-bridge-cmd' ? 'Copied' : 'Copy Command'}
                  </SatinButton>
                </div>
                <p className="text-[#BDD0E2] text-xs">
                  2. Copy The Generated Pairing Token From <code className={styles.mono}>~/.commander-lan-bridge-token</code> Into Print Station (<code className={styles.mono}>X-Bridge-Token</code>) And Enter Your Printer Private LAN IP Address On Port <code className={styles.mono}>:9100</code>.
                </p>
              </div>
            </details>
          </section>
          </div>
        </div>
      </main>
    </CobaltWorkspace>
    </CommanderLayout>
  );
}
