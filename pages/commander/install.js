/**
 * Club Commander - Install on iPad & Android (PWA)
 * /commander/install
 *
 * Wave 5E upgrades:
 *  - Links /manifest.json + Apple standalone meta tags
 *  - Native one-tap PWA install prompt (beforeinstallprompt) + standalone mode detection badge
 *  - Per-Station Kiosk/Tablet QR Launcher (Front Desk, Waitlist Desk, Kiosk, Table Tablet, TV Display)
 *  - Accurate commander.smarter.poker/commander/login + Email/SSO/Quick-PIN sign-in steps
 *  - Auto-selects iPad vs Android tab from navigator.userAgent; zero emojis (Lucide icons only)
 */
import { copyText } from '../../src/lib/commander/copyText';
import { useQrImage } from '../../src/lib/commander/useQrImage';
import { useState, useEffect } from 'react';
import Head from 'next/head';
import Link from 'next/link';
import SEOHead from '../../src/components/seo/SEOHead';
import {
  Smartphone, Tablet, Monitor, ArrowRight, CheckCircle2, Download,
  Compass, KeyRound, Share, PlusSquare, Check, Rocket, Globe,
  MoreVertical, QrCode, Copy, Users, Layout, Trophy,
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import { busEmit } from '../../src/engine/EventBus';
import { SatinButton } from '../../src/components/commander/shared/Satin';

const STATION_TARGETS = [
  { id: 'dashboard', label: 'Front Desk Dashboard', path: '/commander/dashboard', desc: 'Full Operations Hub & Controls' },
  { id: 'waitlist', label: 'Waitlist Desk', path: '/commander/waitlist/desk', desc: 'Brush Desk Call, Seat & Pass' },
  { id: 'kiosk', label: 'Player Check-In Kiosk', path: '/commander/kiosk', desc: 'Self-Service Walk-In & QR Scan' },
  { id: 'tablet', label: 'Table Tablets', path: '/commander/table-tablets', desc: 'Dealer Station & Time Clocks' },
  { id: 'displays', label: 'TV Displays', path: '/commander/displays', desc: 'Waitlist, Tables & High Hand Boards' },
];

const STEPS = {
  ipad: [
    {
      num: 1,
      title: 'Open Safari',
      desc: 'Navigate To commander.smarter.poker/commander/login In Safari. Use Safari On Apple Devices Because Chrome On iPadOS Does Not Support Full-Screen Home Screen Apps.',
      Icon: Compass,
      highlight: 'Safari Required On iPadOS',
    },
    {
      num: 2,
      title: 'Sign Into Commander',
      desc: 'Sign In Using Your Owner Email & Password, Smarter.Poker SSO, Or Tap "Staff Quick-PIN Login" For Shared Floor Tablets.',
      Icon: KeyRound,
      highlight: 'Email, SSO, Or Staff PIN',
    },
    {
      num: 3,
      title: 'Tap The Share Button',
      desc: 'Tap The Share Icon (Box With Arrow Pointing Up) In The Safari Toolbar In The Top-Right Corner.',
      Icon: Share,
      highlight: 'Safari Share Toolbar',
    },
    {
      num: 4,
      title: 'Tap "Add To Home Screen"',
      desc: 'Scroll Down In The Share Sheet And Tap "Add To Home Screen." The App Title Will Auto-Fill As "Club Commander."',
      Icon: PlusSquare,
      highlight: 'Add To Home Screen',
    },
    {
      num: 5,
      title: 'Tap "Add" To Confirm',
      desc: 'Tap "Add" In The Top-Right Corner. The Club Commander Icon Appears Directly On Your iPad Home Screen.',
      Icon: Check,
      highlight: 'Tap Add',
    },
    {
      num: 6,
      title: 'Launch Full-Screen',
      desc: 'Tap The Icon To Open Commander In Standalone Full-Screen Mode Without Browser Bars Or Tabs.',
      Icon: Rocket,
      highlight: 'Full-Screen Kiosk Mode',
    },
  ],
  android: [
    {
      num: 1,
      title: 'Open Google Chrome',
      desc: 'Navigate To commander.smarter.poker/commander/login In Google Chrome Or Microsoft Edge.',
      Icon: Globe,
      highlight: 'Chrome Recommended',
    },
    {
      num: 2,
      title: 'Sign Into Commander',
      desc: 'Sign In With Owner Email & Password, Smarter.Poker SSO, Or Staff Quick-PIN Login So Your Session Saves.',
      Icon: KeyRound,
      highlight: 'Email, SSO, Or Staff PIN',
    },
    {
      num: 3,
      title: 'Tap The Three-Dot Menu (Or Install Button)',
      desc: 'Use The One-Tap "Install Club Commander Now" Button Above If Available, Or Tap The Three-Dot Menu In The Top-Right Corner.',
      Icon: MoreVertical,
      highlight: 'One-Tap Install Or Menu',
    },
    {
      num: 4,
      title: 'Tap "Install App"',
      desc: 'Select "Install App" (Or "Add To Home Screen") From The Chrome Menu To Install The Progressive Web App.',
      Icon: Download,
      highlight: 'Install App',
    },
    {
      num: 5,
      title: 'Confirm Installation',
      desc: 'Tap "Install" To Confirm. Club Commander Appears On Your Home Screen And App Drawer.',
      Icon: Check,
      highlight: 'Tap Install',
    },
    {
      num: 6,
      title: 'Launch Full-Screen',
      desc: 'Open Club Commander From Your Home Screen For Full-Screen Standalone Tablet Management.',
      Icon: Rocket,
      highlight: 'Standalone App Mode',
    },
  ],
};

const USE_CASES = [
  { Icon: Monitor, title: 'Front Desk', desc: 'Check-In Kiosk, Waitlist, Cashier' },
  { Icon: Layout, title: 'Dealer Stations', desc: 'Seat Players, Manage Time Clocks' },
  { Icon: Users, title: 'Floor Manager', desc: 'Real-Time Table Overview, Reporting' },
  { Icon: Trophy, title: 'Tournament Desk', desc: 'Clock, Registration, Payouts' },
];

export default function CommanderInstall() {
  useEffect(() => { busEmit.sessionStart('commander-install'); }, []);
  const [tab, setTab] = useState('ipad');
  const [isStandalone, setIsStandalone] = useState(false);
  const [deferredPrompt, setDeferredPrompt] = useState(null);
  const [installOutcome, setInstallOutcome] = useState('');
  const [selectedStation, setSelectedStation] = useState(STATION_TARGETS[0]);
  const [origin, setOrigin] = useState('https://commander.smarter.poker');
  const [stationCopy, setStationCopy] = useState(null);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    setOrigin(window.location.origin);

    // Auto-select tab from userAgent
    const ua = navigator.userAgent || '';
    if (/Android/i.test(ua)) {
      setTab('android');
    } else if (/iPad|iPhone|iPod/i.test(ua)) {
      setTab('ipad');
    }

    // Detect standalone PWA mode
    const standalone =
      window.matchMedia?.('(display-mode: standalone)').matches ||
      window.navigator?.standalone === true;
    setIsStandalone(Boolean(standalone));

    // Listen for native PWA beforeinstallprompt
    const onBeforeInstallPrompt = (e) => {
      e.preventDefault();
      setDeferredPrompt(e);
    };
    const onAppInstalled = () => {
      setDeferredPrompt(null);
      setIsStandalone(true);
      setInstallOutcome('Club Commander Installed Successfully!');
    };

    window.addEventListener('beforeinstallprompt', onBeforeInstallPrompt);
    window.addEventListener('appinstalled', onAppInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstallPrompt);
      window.removeEventListener('appinstalled', onAppInstalled);
    };
  }, []);

  async function handleOneTapInstall() {
    if (!deferredPrompt) return;
    try {
      deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;
      if (choice?.outcome === 'accepted') {
        setInstallOutcome('Installation Accepted! Launching App...');
      } else {
        setInstallOutcome('Install Dismissed. You Can Install Anytime Below.');
      }
      setDeferredPrompt(null);
    } catch {
      setInstallOutcome('Use The Browser Menu Steps Below To Install.');
    }
  }

  const stationUrl = `${origin}${selectedStation.path}`;
  const qrImageUrl = useQrImage(stationUrl);
  const copiedStation = stationCopy?.url === stationUrl && stationCopy.ok;
  useEffect(() => {
    if (!stationCopy?.ok) return;
    const timer = setTimeout(() => setStationCopy(null), 2000);
    return () => clearTimeout(timer);
  }, [stationCopy]);

  const currentSteps = STEPS[tab];

  return (
    <CommanderLayout title="Install On Tablet" backHref="/commander/downloads">
      <Head>
        <link rel="manifest" href="/manifest.json" />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
        <meta name="apple-mobile-web-app-title" content="Club Commander" />
        <meta name="theme-color" content="#040D18" />
        <link rel="apple-touch-icon" href="/images/commander/icons/mg-floor-map.png" />
      </Head>
      <SEOHead
        title="Commander - Install On iPad & Android"
        description="Install Club Commander On Your iPad Or Android Tablet For A Full-Screen Poker Room Management Experience."
        noindex={true}
      />

      <div className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans">
        {/* Hero */}
        <div className="relative overflow-hidden">
          <div className="absolute inset-0 bg-gradient-to-b from-[#0C55C0]/10 via-transparent to-transparent" />
          <div className="relative px-4 pt-8 pb-4 text-center">
            {isStandalone ? (
              <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-[#1054AE]/20 border border-[#1054AE]/40 text-[#F2F7FF] text-xs font-semibold mb-4">
                <CheckCircle2 className="w-4 h-4" />
                Already Running In Full-Screen App Mode
              </div>
            ) : (
              <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-[#1054AE]/15 border border-[#1054AE]/30 text-[#F2F7FF] text-xs font-medium mb-4">
                <Tablet className="w-3.5 h-3.5" />
                Free - No App Store Required
              </div>
            )}

            <h2 className="text-2xl md:text-3xl font-extrabold text-white mb-2">Install Club Commander</h2>
            <p className="text-[#BDD0E2] text-sm max-w-md mx-auto">
              Add Commander To Your Tablet Home Screen For A Full-Screen, Standalone Management Experience.
            </p>

            {/* P1 #1: Native One-Tap PWA Install Button */}
            {deferredPrompt && !isStandalone && (
              <div className="mt-5">
                <SatinButton variant="primary"
                  type="button"
                  onClick={handleOneTapInstall}
                  className="inline-flex items-center gap-2 px-6 py-3.5 rounded-xl hover:bg-[#0C55C0] text-white font-bold text-sm shadow-lg transition-colors"
                >
                  <Download className="w-4 h-4" />
                  Install Club Commander Now
                </SatinButton>
              </div>
            )}
            {installOutcome && (
              <p role="status" aria-live="polite" className="text-xs text-[#F2F7FF] mt-3 font-medium">{installOutcome}</p>
            )}
          </div>
        </div>

        <div className="px-4 max-w-2xl mx-auto">
          {/* Platform Tabs */}
          <div className="flex gap-2 mb-6">
            <SatinButton variant={tab === 'ipad' ? 'primary' : 'secondary'}
              type="button"
              onClick={() => setTab('ipad')}
              className={`flex-1 py-3 rounded-xl font-bold text-sm flex items-center justify-center gap-2 transition-all ${
                tab === 'ipad'
                  ? 'text-white shadow-lg'
                  : 'text-[#BDD0E2] border border-[#445E77]'
              }`}
            >
              <Tablet className="w-4 h-4" />
              iPad / iPhone
            </SatinButton>
            <SatinButton variant={tab === 'android' ? 'primary' : 'secondary'}
              type="button"
              onClick={() => setTab('android')}
              className={`flex-1 py-3 rounded-xl font-bold text-sm flex items-center justify-center gap-2 transition-all ${
                tab === 'android'
                  ? 'text-white shadow-lg'
                  : 'text-[#BDD0E2] border border-[#445E77]'
              }`}
            >
              <Smartphone className="w-4 h-4" />
              Android
            </SatinButton>
          </div>

          {/* Steps (zero emoji - crisp Lucide icons) */}
          <div className="space-y-3 mb-8">
            {currentSteps.map((step) => {
              const Icon = step.Icon;
              return (
                <div
                  key={step.num}
                  className="bg-[#0A1829] border border-[#445E77] rounded-xl p-4 relative overflow-hidden"
                >
                  <div className="flex gap-3">
                    <div className="w-10 h-10 rounded-lg bg-[#132A42] border border-[#445E77]/60 flex items-center justify-center shrink-0">
                      <Icon className="w-5 h-5 text-[#F2F7FF]" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 mb-1 flex-wrap">
                        <span className="text-xs font-bold text-[#F2F7FF] bg-[#0C55C0]/15 px-2 py-0.5 rounded-full">
                          Step {step.num}
                        </span>
                        <h3 className="text-white font-bold text-sm">{step.title}</h3>
                      </div>
                      <p className="text-[#BDD0E2] text-xs leading-relaxed mb-2">{step.desc}</p>
                      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#1054AE]/10 border border-[#1054AE]/25 text-[#F2F7FF] text-xs font-medium">
                        <CheckCircle2 className="w-3 h-3" />
                        {step.highlight}
                      </span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* P1 #2: Per-Station Kiosk/Tablet QR Launcher */}
          <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-5 mb-6">
            <div className="flex items-center gap-2.5 mb-2">
              <QrCode className="w-5 h-5 text-[#F2F7FF]" />
              <h2 className="text-white font-bold text-base">Per-Station QR Launcher</h2>
            </div>
            <p className="text-xs text-[#BDD0E2] mb-4">
              Select A Floor Station Below And Scan The QR Code On Your iPad Or Android Tablet To Open Directly Before Adding To Home Screen.
            </p>
            <div className="flex flex-wrap gap-2 mb-4">
              {STATION_TARGETS.map((station) => (
                <SatinButton variant={selectedStation.id === station.id ? 'primary' : 'secondary'}
                  type="button"
                  key={station.id}
                  onClick={() => { setStationCopy(null); setSelectedStation(station); }}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                    selectedStation.id === station.id
                      ? 'border-[#1054AE] text-white'
                      : 'border-[#445E77] text-[#BDD0E2] hover:text-white'
                  }`}
                >
                  {station.label}
                </SatinButton>
              ))}
            </div>
            <div className="flex flex-col sm:flex-row items-center gap-4 p-4 rounded-xl bg-[#040D18] border border-[#445E77]">
              <div className="p-2 rounded-xl bg-white shrink-0">
                <img
                  src={qrImageUrl || undefined}
                  alt={`QR Code For ${selectedStation.label}`}
                  width={140}
                  height={140}
                  className="w-36 h-36 rounded"
                />
              </div>
              <div className="flex-1 text-center sm:text-left space-y-2 min-w-0">
                <p className="text-sm font-bold text-white">{selectedStation.label}</p>
                <p className="text-xs text-[#BDD0E2]">{selectedStation.desc}</p>
                <p className="text-xs text-[#F2F7FF] font-mono break-all">{stationUrl}</p>
                {stationCopy?.url === stationUrl && !stationCopy.ok && (
                  <p role="alert" className="text-sm">Copy Blocked. Select The Station URL Above.</p>
                )}
                <div className="flex flex-wrap justify-center sm:justify-start gap-2 pt-1">
                  <SatinButton variant="secondary"
                    type="button"
                    onClick={async () => setStationCopy({ url: stationUrl, ok: await copyText(stationUrl) })}
                    className="px-3 py-1.5 rounded-lg hover:bg-[#1B3753] text-white text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    {copiedStation ? <Check className="w-3.5 h-3.5 text-[#F2F7FF]" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedStation ? 'Copied URL' : 'Copy Station URL'}
                  </SatinButton>
                  <Link
                    href={selectedStation.path}
                    className="px-3 py-1.5 rounded-lg bg-[#0C55C0] hover:bg-[#0A4AA8] text-white text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    Open Station <ArrowRight className="w-3.5 h-3.5" />
                  </Link>
                </div>
              </div>
            </div>
          </div>

          {/* Use Cases */}
          <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-4 mb-6">
            <h3 className="text-white font-bold text-sm mb-3">Best For</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {USE_CASES.map((uc) => {
                const Icon = uc.Icon;
                return (
                  <div key={uc.title} className="bg-[#040D18] border border-[#445E77]/60 rounded-lg p-3 flex items-start gap-3">
                    <div className="w-9 h-9 rounded-lg bg-[#0C55C0]/15 flex items-center justify-center shrink-0">
                      <Icon className="w-4 h-4 text-[#F2F7FF]" />
                    </div>
                    <div>
                      <p className="text-white text-sm font-bold">{uc.title}</p>
                      <p className="text-[#9FB3C8] text-xs">{uc.desc}</p>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Desktop App CTA */}
          <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-4 mb-6">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-lg bg-[#0C55C0]/15 flex items-center justify-center shrink-0">
                <Monitor className="w-5 h-5 text-[#F2F7FF]" />
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-white text-sm font-bold">Need The Desktop App?</p>
                <p className="text-[#BDD0E2] text-xs">Download For Windows, macOS, Or Linux</p>
              </div>
              <Link
                href="/commander/downloads"
                className="px-3 py-2 rounded-lg bg-[#132A42] hover:bg-[#1B3753] text-white text-xs font-medium flex items-center gap-1"
              >
                <Download className="w-3.5 h-3.5" /> Desktop
              </Link>
            </div>
          </div>

          {/* Open Commander CTA */}
          <div className="text-center pb-12">
            <Link
              href="/commander/dashboard"
              className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-[#0C55C0] hover:bg-[#0A4AA8] text-white font-bold text-sm shadow-lg"
            >
              Open Commander <ArrowRight className="w-4 h-4" />
            </Link>
            <p className="text-[#9FB3C8] text-xs mt-3">
              Then Follow The Steps Above To Add It To Your Home Screen
            </p>
          </div>
        </div>
      </div>
    </CommanderLayout>
  );
}
