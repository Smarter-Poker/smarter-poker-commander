import { useState, useEffect, useCallback } from 'react';
import Image from 'next/image';
import SEOHead from '../../src/components/seo/SEOHead';
import Link from 'next/link';
import {
  Check, Tablet, Copy, ExternalLink, Monitor, Printer, Users, Layout, Shield, Terminal,
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import { busEmit } from '../../src/engine/EventBus';
import { PLATFORMS, RELEASES_PAGE_URL, platformFromUserAgent } from '../../src/lib/commander/desktopRelease';

const PLATFORM_NAMES = { windows: 'Windows', mac: 'macOS', linux: 'Linux' };

const MAC_XATTR_CMD = 'xattr -cr /Applications/Club\\ Commander.app';

const FLOOR_STATIONS = [
  { label: 'Player Kiosk', path: '/commander/kiosk', desc: 'Self-Service Check-In & Waitlist Signup', icon: Tablet },
  { label: 'Waitlist Desk', path: '/commander/waitlist/desk', desc: 'Brush Desk Call, Seat, And Pass Board', icon: Users },
  { label: 'Table Tablets', path: '/commander/table-tablets', desc: 'Dealer Station & Time-Clock Tablets', icon: Layout },
  { label: 'TV Displays', path: '/commander/displays', desc: 'Waitlist, Tables, High Hands & Clock TVs', icon: Monitor },
  { label: 'Print Station', path: '/commander/print-station', desc: 'Dedicated Card & Receipt Printer Hub', icon: Printer },
];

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

export default function DownloadsPage() {
  useEffect(() => { busEmit.sessionStart('commander-downloads'); }, []);
  const [platform, setPlatform] = useState('windows');
  const [status, setStatus] = useState('loading');
  const [release, setRelease] = useState(null);
  const [desktopRuntime, setDesktopRuntime] = useState(null);
  const [copyFeedback, setCopyFeedback] = useState(null);
  const copiedId = copyFeedback?.copied ? copyFeedback.id : '';

  useEffect(() => {
    const ua = navigator.userAgent || '';
    setPlatform(platformFromUserAgent(ua));
    const electronMatch = ua.match(/ClubCommander\/([\d.]+)|Electron\/([\d.]+)/i);
    if (electronMatch) {
      setDesktopRuntime(electronMatch[1] || electronMatch[2] || 'Active');
    }
  }, []);

  const load = useCallback(async (opts) => {
    const signal = opts instanceof AbortSignal ? opts : (opts?.signal instanceof AbortSignal ? opts.signal : undefined);
    setStatus('loading');
    try {
      const res = await fetch('/api/commander/desktop-release', {
        headers: { Accept: 'application/json' },
        ...(signal ? { signal } : {}),
      });
      const body = await res.json().catch(() => null);
      if (res.ok && body && body.available && body.release) {
        setRelease(body.release);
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
    if (!copyFeedback) return;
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
  const others = files.slice(1);
  const releasesUrl = (release && release.releaseUrl) || RELEASES_PAGE_URL;
  const releaseNotes = release?.body || release?.notes || '';

  const features = [
    { title: 'Native Desktop Experience', desc: 'Faster Performance And Offline Capabilities' },
    { title: 'Auto-Updates', desc: 'Always Stay On The Latest Version Automatically' },
    { title: 'Print Support', desc: 'Print Player Lists, Reports, And Receipts Directly' },
    { title: 'Quick Launch', desc: 'Launch From Your Desktop Or Taskbar Instantly' },
  ];

  return (
    <CommanderLayout title="Download Club Commander - Desktop App" backHref="/commander/dashboard?card=reports">
      <div className="min-h-screen bg-[#040D18] font-['Inter']">
        <SEOHead
          title="Commander - Downloads"
          description="Club Commander Poker Room Management Tool."
          noindex={true}
        />

        <div className="container mx-auto px-4 py-5">
          <div className="mx-auto mb-5 flex max-w-2xl items-center gap-4">
            <Image src="/images/commander/desktop-mark.svg" alt="" width={80} height={80} className="h-16 w-16 shrink-0 sm:h-20 sm:w-20" unoptimized />
            <div className="min-w-0">
              <h1 className="text-xl font-bold text-[#F2F7FF] sm:text-3xl">Club Commander Desktop</h1>
              <p className="text-sm text-[#BDD0E2]">Choose Your Operating System To Get The Installer.</p>
              {desktopRuntime && (
                <div className="inline-flex items-center gap-2 mt-3 px-3.5 py-1.5 rounded-full bg-[#5AA9FF]/15 border border-[#5AA9FF]/40 text-[#5AA9FF] text-xs font-semibold">
                  <Check className="w-4 h-4" />
                  Running Club Commander Desktop ({desktopRuntime})
                </div>
              )}
              {status === 'ready' && release && (
                <p className="text-[#5AA9FF] text-sm mt-2 flex flex-wrap items-center gap-1" data-desktop-release-version>
                  <Check className="w-4 h-4" /> Version {release.version}
                  {releasedOn(release.publishedAt) ? ` - Released ${releasedOn(release.publishedAt)}` : ''}
                </p>
              )}
            </div>
          </div>
          <div role="status" className="mx-auto max-w-2xl">
            {copyFeedback && !copyFeedback.copied && <p className="mb-3 text-sm text-[#FCA5A5]">Could Not Copy. Select And Copy The Text Or Link Manually.</p>}
          </div>

          {/* Main Download Card */}
          <div className="max-w-2xl mx-auto bg-[#0A1829] rounded-xl p-6 sm:p-8 border border-[#445E77] mb-8">
            {status === 'loading' && (
              <div className="text-center py-10" data-desktop-downloads-state="loading">
                <p className="text-[#BDD0E2]">Loading Downloads...</p>
              </div>
            )}

            {status === 'unavailable' && (
              <div className="text-center py-6" data-desktop-downloads-state="unavailable">
                <h3 className="text-[#F2F7FF] font-bold text-lg mb-2">Downloads Unavailable, Try Again</h3>
                <p className="text-[#BDD0E2] text-sm mb-5">
                  The Latest Release Could Not Be Loaded Right Now. Every Installer Is Also On The Releases Page.
                </p>
                <div className="flex flex-col sm:flex-row gap-3 justify-center">
                  <button
                    type="button"
                    onClick={load}
                    className="px-6 py-3 rounded-xl bg-[#0C55C0] hover:bg-[#0A4AA8] text-white font-bold"
                  >
                    Try Again
                  </button>
                  <a
                    href={RELEASES_PAGE_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-6 py-3 rounded-xl bg-[#132A42] text-[#F2F7FF] font-bold"
                  >
                    Open Releases Page
                  </a>
                </div>
              </div>
            )}

            {status === 'ready' && release && (
              <div data-desktop-downloads-state="ready">
                {/* Platform Tabs */}
                <div className="grid grid-cols-3 gap-2 mb-5">
                  {PLATFORMS.map((key) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setPlatform(key)}
                      aria-pressed={platform === key}
                      className={`min-h-[44px] px-2 py-2.5 rounded-lg font-medium transition-colors ${
                        platform === key
                          ? 'bg-[#0C55C0] text-white'
                          : 'bg-[#132A42] text-[#BDD0E2] hover:bg-[#1B3753]'
                      }`}
                    >
                      {PLATFORM_NAMES[key]}
                    </button>
                  ))}
                </div>

                {/* Download Button */}
                <div className="text-center mb-8">
                  {primary ? (
                    <>
                      <a
                        href={primary.url}
                        rel="noopener noreferrer"
                        data-desktop-download={primary.kind}
                        className="w-full max-w-md mx-auto bg-[#0C55C0] hover:bg-[#0A4AA8] text-white font-bold py-3 px-3 rounded-xl text-sm sm:text-base transition-colors flex items-center justify-center gap-2"
                      >
                        <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                        </svg>
                        Download {primary.label}
                      </a>
                      <p className="text-[#BDD0E2] text-sm mt-3 break-all">
                        {primary.fileName}{primary.sizeLabel ? ` (${primary.sizeLabel})` : ''}
                      </p>
                      {primary.sha256 && (
                        <div className="mt-2 inline-flex items-center gap-2 px-3 py-1 rounded-lg bg-[#040D18] border border-[#445E77] text-xs text-[#9FB3C8] font-mono">
                          <Shield className="w-3.5 h-3.5 text-[#5AA9FF]" />
                          SHA-256: {String(primary.sha256).slice(0, 24)}...
                          <button
                            type="button"
                            onClick={() => copyText('sha', String(primary.sha256))}
                            className="text-[#86DAFF] hover:underline font-sans font-semibold"
                          >
                            {copiedId === 'sha' ? 'Copied' : 'Copy'}
                          </button>
                        </div>
                      )}
                      {others.length > 0 && (
                        <ul className="mt-4 space-y-2">
                          {others.map((file) => (
                            <li key={file.fileName}>
                              <a
                                href={file.url}
                                rel="noopener noreferrer"
                                data-desktop-download={file.kind}
                                className="text-[#86DAFF] hover:underline text-sm"
                              >
                                Or Download {file.label}
                              </a>
                              <span className="text-[#9FB3C8] text-xs ml-2 break-all">
                                {file.fileName}{file.sizeLabel ? ` (${file.sizeLabel})` : ''}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </>
                  ) : (
                    <p className="text-[#BDD0E2]">
                      This Release Has No {PLATFORM_NAMES[platform]} Download. See The Releases Page For Earlier Builds.
                    </p>
                  )}
                </div>

                {/* Release Notes (when provided by release metadata) */}
                {releaseNotes && (
                  <div className="border-t border-[#445E77] pt-5 mb-5">
                    <h3 className="text-[#F2F7FF] font-medium mb-2">Release Notes</h3>
                    <div className="p-3 rounded-lg bg-[#040D18] border border-[#445E77] text-xs text-[#BDD0E2] whitespace-pre-wrap max-h-40 overflow-y-auto">
                      {releaseNotes}
                    </div>
                  </div>
                )}

                {/* Requirements */}
                <details className="border-t border-[#445E77] pt-4">
                  <summary className="cursor-pointer text-[#F2F7FF] font-medium mb-3">System Requirements</summary>
                  <ul className="text-[#BDD0E2] text-sm space-y-1">
                    {requirementsFor(platform, release).map((req) => (
                      <li key={req} className="flex items-center gap-2">
                        <Check className="w-4 h-4 text-[#5AA9FF] flex-shrink-0" /> {req}
                      </li>
                    ))}
                  </ul>
                </details>

                {/* macOS Quarantine Note with Copyable Terminal Block */}
                {platform === 'mac' && (
                  <div className="border-t border-[#445E77] pt-6 mt-4 space-y-3">
                    <h3 className="text-[#F2F7FF] font-medium flex items-center gap-2">
                      <Terminal className="w-5 h-5 text-[#22D3EE]" />
                      macOS Installation Note
                    </h3>
                    <p className="text-[#BDD0E2] text-sm">
                      If macOS Says The App Cannot Be Opened, Run This Command In Terminal To Clear The Quarantine Flag:
                    </p>
                    <div className="flex items-center justify-between gap-2 p-3 rounded-lg bg-[#040D18] border border-[#445E77]">
                      <code className="text-xs text-[#86DAFF] font-mono break-all">{MAC_XATTR_CMD}</code>
                      <button
                        type="button"
                        onClick={() => copyText('mac-cmd', MAC_XATTR_CMD)}
                        className="px-3 py-1.5 rounded-lg bg-[#132A42] hover:bg-[#1B3753] text-white text-xs font-semibold flex items-center gap-1 shrink-0"
                      >
                        {copiedId === 'mac-cmd' ? <Check className="w-3.5 h-3.5 text-[#5AA9FF]" /> : <Copy className="w-3.5 h-3.5" />}
                        {copiedId === 'mac-cmd' ? 'Copied' : 'Copy'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Features Grid (responsive 1 -> 2 cols) */}
          <div className="max-w-2xl mx-auto grid grid-cols-1 sm:grid-cols-2 gap-4 mb-8">
            {features.map((feature, i) => (
              <div key={i} className="bg-[#0A1829] rounded-lg p-4 border border-[#445E77]">
                <h4 className="text-[#F2F7FF] font-medium mb-1">{feature.title}</h4>
                <p className="text-[#BDD0E2] text-sm">{feature.desc}</p>
              </div>
            ))}
          </div>

          {/* P1 #2: Floor Station Quick-Launch */}
          <div className="max-w-2xl mx-auto bg-[#0A1829] rounded-xl p-6 border border-[#445E77] mb-8">
            <h3 className="text-[#F2F7FF] font-bold text-lg mb-1">Floor Station Quick-Launch</h3>
            <p className="text-[#BDD0E2] text-sm mb-4">
              Copy Or Open Dedicated Station URLs For Kiosks, Brush Desks, Dealer Tablets, TV Displays, And Printers.
            </p>
            <div className="space-y-2">
              {FLOOR_STATIONS.map((station) => {
                const Icon = station.icon;
                return (
                  <div
                    key={station.path}
                    className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-lg bg-[#040D18] border border-[#445E77]/70"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-9 h-9 rounded-lg bg-[#0C55C0]/15 flex items-center justify-center shrink-0">
                        <Icon className="w-4 h-4 text-[#86DAFF]" />
                      </div>
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-white">{station.label}</p>
                        <p className="text-xs text-[#9FB3C8] truncate">{station.desc}</p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          const origin = typeof window !== 'undefined' ? window.location.origin : 'https://commander.smarter.poker';
                          copyText(station.path, `${origin}${station.path}`);
                        }}
                        className="px-2.5 py-1.5 rounded-lg bg-[#132A42] hover:bg-[#1B3753] text-xs font-medium text-[#BDD0E2] flex items-center gap-1"
                      >
                        {copiedId === station.path ? <Check className="w-3.5 h-3.5 text-[#5AA9FF]" /> : <Copy className="w-3.5 h-3.5" />}
                        {copiedId === station.path ? 'Copied' : 'Copy URL'}
                      </button>
                      <Link
                        href={station.path}
                        className="px-2.5 py-1.5 rounded-lg bg-[#0C55C0] hover:bg-[#0A4AA8] text-xs font-semibold text-white flex items-center gap-1"
                      >
                        Open
                        <ExternalLink className="w-3.5 h-3.5" />
                      </Link>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Tablet / Phone Install (P0 #1: crisp Lucide Tablet icon) */}
          <div className="max-w-2xl mx-auto bg-[#0A1829] rounded-xl p-6 border border-[#445E77] mb-8">
            <div className="flex items-center gap-4">
              <div className="w-14 h-14 rounded-xl bg-[#5AA9FF]/15 flex items-center justify-center shrink-0">
                <Tablet className="w-7 h-7 text-[#5AA9FF]" />
              </div>
              <div className="flex-1">
                <h3 className="text-[#F2F7FF] font-bold text-lg mb-1">iPad &amp; Android</h3>
                <p className="text-[#BDD0E2] text-sm">
                  Add Commander To Your Tablet Home Screen, No App Store Needed. Perfect For Front-Desk Kiosks And Dealer Stations.
                </p>
              </div>
            </div>
            <Link
              href="/commander/install"
              className="mt-4 w-full py-3 rounded-xl bg-[#0C55C0] text-white font-bold text-sm flex items-center justify-center gap-2 hover:bg-[#0C55C0] transition-colors"
            >
              View iPad &amp; Android Install Guide
            </Link>
          </div>

          {/* All Downloads Link */}
          <div className="text-center">
            <a
              href={releasesUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="text-[#86DAFF] hover:underline text-sm font-medium"
            >
              View All Releases On GitHub
            </a>
          </div>
        </div>
      </div>
    </CommanderLayout>
  );
}
