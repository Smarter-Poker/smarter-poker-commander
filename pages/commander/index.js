/**
 * Club Commander - Marketing Landing Page
 * /commander
 *
 * Wave 5E fixes & upgrades:
 *  - Fixed dead /terms links -> https://smarter.poker/terms
 *  - Fixed email lead validation + inline error feedback + removed SyntheticEvent signal bug
 *  - Replaced overlapping fixed top-0 nav bar with clean sticky section nav + mobile links
 *  - Direct self-serve pricing CTAs (/commander/register?tier=home_game|charity|club) + Request Demo link
 *  - Factual COMMANDER_FREE_MODE-aware CTA copy (no invented room counts)
 *  - Interactive Demo Modal with product module tabs, Escape & backdrop close
 */
import React, { useState, useEffect } from 'react';
import SEOHead from '../../src/components/seo/SEOHead';
import Link from 'next/link';
import { useRouter } from 'next/router';
import {
  Users, Clock, Trophy, Monitor, Check, Play, ArrowRight, Zap, Shield,
  BarChart3, Bell, Gift, Home, X, DollarSign, Layout,
} from 'lucide-react';
import { TIERS, COMMANDER_FREE_MODE, COMMANDER_FREE_TAGLINE, displayTierPrice, displayTierTrialTagline } from '../../src/lib/commander/tierConfig';
import CommanderEntryShell from '../../src/components/commander/auth/CommanderEntryShell';
import entryStyles from '../../src/components/commander/auth/CommanderEntryShell.module.css';
import { SatinButton, SatinDialog } from '../../src/components/commander/shared/Satin';

const FEATURES = [
  { icon: Users, title: 'Digital Waitlist', description: 'Players Join From Their Phone. Staff Manage Everything From One Screen. No More Paper Lists.' },
  { icon: Clock, title: 'Smart Wait Times', description: 'AI-Powered Predictions Tell Players Exactly When Their Seat Will Be Ready.' },
  { icon: Bell, title: 'SMS & Push Notifications', description: 'Automatic Alerts When Seats Are Ready. Players Can Shop, Eat, Or Wait At The Bar.' },
  { icon: Trophy, title: 'Tournament Management', description: 'Full Tournament System With Clock, Blind Structures, Registration, And Hendon Mob Export.' },
  { icon: Gift, title: 'Promotions & Comps', description: 'High Hand Jackpots, Happy Hours, And Automated Comp Tracking Based On Play Time.' },
  { icon: BarChart3, title: 'Analytics Dashboard', description: 'Track Player Visits, Table Hours, Revenue Trends, And More In Real-Time.' },
  { icon: Home, title: 'Home Games', description: 'Let Players Organize And Discover Home Games. QR Codes And Invite Codes Make Joining Easy.' },
  { icon: Shield, title: 'Enterprise Security', description: 'Row-Level Security, Audit Logs, Rate Limiting, And API Key Management For Integrations.' },
];

const PRICING = [
  {
    tier: 'home_game',
    name: 'Home Game',
    price: displayTierPrice('home_game'),
    period: '',
    description: 'Perfect For Home Games & Small Private Events',
    features: [
      'Up To 5 Tables',
      'Digital Waitlist',
      'Tournament Management',
      'Free Member Cards',
      'Basic Analytics',
      'Social Hub Page',
      'Poker Near Me Listing', 'Player Invitations & Announcements',
    ],
    cta: 'Launch Home Game',
    highlighted: false,
  },
  {
    tier: 'charity',
    name: 'Charity',
    price: displayTierPrice('charity'),
    period: COMMANDER_FREE_MODE ? '' : '/Month',
    description: 'Full Operations Suite For Charity Poker Rooms',
    features: [
      'Everything In Home Game',
      'Up To 15 Tables',
      'Floor View & Map',
      'Dealer Rotation',
      'Player Kiosk & Displays',
      'Staff Accounts & Scheduling',
      'Promotions Engine',
      'Advanced Analytics & Reports',
      'SMS Notifications (500/Mo)',
    ],
    cta: COMMANDER_FREE_MODE ? 'Launch Charity Room Free' : 'Start For $1',
    highlighted: true,
  },
  {
    tier: 'club',
    name: 'Club',
    price: displayTierPrice('club'),
    period: COMMANDER_FREE_MODE ? '' : '/Month',
    description: 'Full Texas-Style Card Room With Revenue Tools',
    features: [
      'Everything In Charity',
      'Unlimited Tables & Staff',
      'Paid Memberships (Fees)',
      'Time-Based Seat Billing',
      'Unlimited SMS',
      'Priority Support',
    ],
    cta: COMMANDER_FREE_MODE ? 'Launch Card Room Free' : 'Start For $1',
    highlighted: false,
  },
];

const DEMO_TABS = [
  {
    id: 'waitlist',
    label: 'Waitlist Desk',
    icon: Users,
    headline: 'Real-Time Digital Waitlist & One-Tap Seat Calling',
    bullets: [
      'Players Join Online, At The Self-Service Kiosk, Or Via Front Desk Walk-In',
      'One-Tap SMS And Push Seat Alerts With Configurable Call Timeout Windows',
      'Multi-List Cross-Tracking, Must-Move Feeding, And Table Change Queues',
    ],
  },
  {
    id: 'floor',
    label: 'Floor Map',
    icon: Layout,
    headline: 'Live Table Grid, Dealer Rotation & Floor Calls',
    bullets: [
      'Instant Overview Of Every Open Table, Empty Seat, Stakes, And Active Dealer',
      'Drag-And-Drop Player Moves, Seat Locks, And Automated Dealer Push Rotation',
      'Live Floor Call Dispatch For Chip Runners, Brush, Security, And Cage',
    ],
  },
  {
    id: 'tournaments',
    label: 'Tournament Clock',
    icon: Trophy,
    headline: 'Full Tournament Director Suite & Hendon Mob Export',
    bullets: [
      'Synced TV Clock Displays With Custom Blind Structures, Breaks, And Color-Ups',
      'Fast Registration, Rebuys, Add-Ons, Table Balancing, And Payout Calculators',
      'Built-In W-2G Tax Threshold Flagging And One-Click Hendon Mob CSV Export',
    ],
  },
  {
    id: 'cashier',
    label: 'Cashier & Time',
    icon: DollarSign,
    headline: 'Time Billing, Bulk Packages, Comps & Close-Day Z-Reports',
    bullets: [
      'Texas Prepaid Table Time Clocks, Bulk Hour Packages, And Auto-Comp Accrual',
      'Shift Handoffs, Cage Reconciliation, And Business-Day Close-Out Summaries',
      'Full Audit Trail With Role-Based PIN Gates For Sensitive Financial Screens',
    ],
  },
  {
    id: 'displays',
    label: 'TV Displays',
    icon: Monitor,
    headline: 'Wireless HDMI Boards, Kiosks & Table Tablets',
    bullets: [
      'Dedicated Full-Screen Views For Waitlists, Open Tables, High Hands, And Clocks',
      'Self-Check-In Player Kiosk Mode With Member QR Scanning And PIN Exit Lock',
      'Live Display Heartbeat Monitoring From System Information',
    ],
  },
];

const COMMANDER_JSON_LD = {
  '@type': 'SoftwareApplication',
  name: 'Club Commander',
  alternateName: 'Club Commander By Smarter Poker',
  url: 'https://smarter.poker/commander',
  applicationCategory: 'BusinessApplication',
  operatingSystem: 'Web, iOS, Android, macOS, Windows',
  description: COMMANDER_FREE_MODE
    ? 'Free poker room management software for live venues, charity events and home games: digital waitlist, table tracking, tournament clock with Hendon Mob export, SMS and push seat alerts, promotions, comps and analytics.'
    : 'Poker room management software for live venues, charity events and home games: digital waitlist, table tracking, tournament clock with Hendon Mob export, SMS and push seat alerts, promotions, comps and analytics. Free for home games; rooms start their first month for $1.',
  offers: COMMANDER_FREE_MODE
    ? {
        '@type': 'Offer',
        price: '0',
        priceCurrency: 'USD',
      }
    : {
        '@type': 'AggregateOffer',
        lowPrice: String(TIERS.home_game.price),
        highPrice: displayTierPrice('club').slice(1),
        offerCount: 3,
        priceCurrency: 'USD',
      },
  publisher: {
    '@type': 'Organization',
    name: 'Smarter Software Inc.',
    url: 'https://smarter.poker',
  },
};

function FeatureCard({ icon: Icon, title, description }) {
  return (
    <div className="cmd-panel p-6 hover:border-[#1054AE]/40 transition-all">
      <div className="w-12 h-12 rounded-xl flex items-center justify-center mb-4 bg-[#1054AE]/15">
        <Icon size={24} className="text-[#F2F7FF]" />
      </div>
      <h3 className="text-lg font-semibold text-white mb-2">{title}</h3>
      <p className="text-[#BDD0E2] text-sm">{description}</p>
    </div>
  );
}

function PricingCard({ plan, highlighted, onAction }) {
  return (
    <div
      className={`cmd-device-sheet p-6 rounded-2xl border flex flex-col ${
        highlighted
          ? 'border-[#1054AE] ring-2 ring-[#1054AE]/50 bg-[#0F2A3E]'
          : 'border-[#445E77] bg-[#0F1D32]'
      }`}
    >
      {highlighted && (
        <span className="self-start inline-block px-3 py-1 text-xs font-medium rounded-full bg-[#0C55C0]/20 text-[#F2F7FF] mb-4">
          Most Popular
        </span>
      )}
      <h3 className="text-xl font-bold text-white">{plan.name}</h3>
      <div className="mt-2 mb-4">
        <span className="text-4xl font-bold text-white">{plan.price}</span>
        {plan.period && <span className="text-[#BDD0E2]">{plan.period}</span>}
        {!COMMANDER_FREE_MODE && <div className="text-sm font-semibold text-[#F2F7FF] mt-1">{displayTierTrialTagline(plan.tier)}</div>}
      </div>
      <p className="text-[#BDD0E2] mb-6 text-sm">{plan.description}</p>
      <ul className="space-y-3 mb-6 flex-1">
        {plan.features.map((feature, i) => (
          <li key={i} className="flex items-start gap-2 text-sm">
            <Check size={18} className="text-[#F2F7FF] flex-shrink-0 mt-0.5" />
            <span className="text-[#A9BDD1]">{feature}</span>
          </li>
        ))}
      </ul>
      <div className="space-y-2">
        <button
          type="button"
          onClick={() => onAction?.(plan)}
          className={`w-full py-3 rounded-xl font-medium transition-colors ${
            highlighted ? 'cmd-btn cmd-btn-primary' : 'cmd-btn cmd-btn-secondary'
          }`}
        >
          {plan.cta}
        </button>
        <Link
          href={`/commander/onboarding?plan=${encodeURIComponent(plan.tier)}`}
          className="block text-center text-xs text-[#F2F7FF] hover:underline py-1"
        >
          Or Request A Guided Demo
        </Link>
      </div>
    </div>
  );
}

export default function CommanderLanding() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [emailError, setEmailError] = useState('');
  const [showDemo, setShowDemo] = useState(false);
  const [demoTab, setDemoTab] = useState('waitlist');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!showDemo) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setShowDemo(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showDemo]);

  function handleGetStarted() {
    router.push('/commander/register');
  }

  function handleRequestDemo() {
    router.push('/commander/onboarding');
  }

  function handlePricingAction(plan) {
    router.push(`/commander/register?tier=${encodeURIComponent(plan.tier)}`);
  }

  async function handleEmailSubmit() {
    const cleaned = email.trim();
    if (!cleaned || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleaned)) {
      setEmailError('Please Enter A Valid Email Address');
      return;
    }
    setEmailError('');
    setSubmitting(true);
    try {
      const res = await fetch('/api/commander/leads', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: cleaned, source: 'landing_page' }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        setEmailError(typeof data?.error === 'string' ? data.error : 'Could Not Save Your Email. Please Try Again.');
        return;
      }
      router.push(`/commander/onboarding?email=${encodeURIComponent(cleaned)}`);
    } catch {
      setEmailError('Network Error. Please Try Again.');
    } finally {
      setSubmitting(false);
    }
  }

  const activeDemo = DEMO_TABS.find((t) => t.id === demoTab) || DEMO_TABS[0];

  return (
    <>
      <SEOHead
        title="Club Commander - Poker Room Management Software"
        description="Club Commander Is Poker Room Management Software From Smarter Poker: Digital Waitlist, Table Tracking, Tournament Clock With Hendon Mob Export, SMS And Push Seat Alerts, Promotions, Comps And Analytics For Live Venues, Charity Events And Home Games."
        canonical="https://smarter.poker/commander"
        jsonLd={COMMANDER_JSON_LD}
      />

      <div className="min-h-screen bg-[#040D18] font-sans">
        {/* Sticky Navigation (does not overlap StandaloneGlobalHeader) */}
        <nav className="sticky bg-[#0F1D32]/90 backdrop-blur-md z-30 border-b border-[#445E77]" style={{ top: 'var(--app-header-height, 0px)' }}>
          <div className="max-w-7xl mx-auto px-4 py-3.5 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <div className="w-9 h-9 rounded-xl flex items-center justify-center bg-[#0C55C0]">
                <Zap size={20} className="text-white" />
              </div>
              <span className="text-lg font-bold text-white">Club Commander</span>
            </div>
            <div className="flex items-center gap-4 sm:gap-6 text-sm overflow-x-auto">
              <a href="#features" className="text-[#BDD0E2] hover:text-white whitespace-nowrap">Features</a>
              <a href="#pricing" className="text-[#BDD0E2] hover:text-white whitespace-nowrap">Pricing</a>
              <Link href="/commander/downloads" className="text-[#BDD0E2] hover:text-white whitespace-nowrap">Downloads</Link>
              <Link href="/commander/docs" className="text-[#BDD0E2] hover:text-white whitespace-nowrap">Docs</Link>
            </div>
            <div className="flex items-center gap-3">
              <Link href="/commander/demo?fast=1" className="text-sm text-[#F2F7FF] hover:text-white font-semibold whitespace-nowrap">
                Live Sample Room
              </Link>
              <Link href="/commander/login" className="text-sm text-[#BDD0E2] hover:text-white font-medium whitespace-nowrap">
                Staff Login
              </Link>
              <button type="button" onClick={handleGetStarted} className="cmd-btn cmd-btn-primary text-sm">
                Get Started
              </button>
            </div>
          </div>
        </nav>

        {/* The marketing, sign-in, and SSO routes share the same branded entry. */}
        <main>
        <CommanderEntryShell
          asMain={false}
          variant="marketing"
          description="Digital Waitlists, Tournament Clocks, Player Comps, And Analytics. Everything You Need To Run A Modern Poker Room."
          footer={false}
          belowHero={
            <section aria-labelledby="commander-capabilities" className="cmd-device-sheet max-w-5xl mx-auto rounded-2xl overflow-hidden border border-[#445E77] bg-[#0F1D32]">
              <h2 id="commander-capabilities" className="sr-only">Club Commander Capabilities</h2>
              <div className="grid grid-cols-1 md:grid-cols-3 divide-y md:divide-y-0 md:divide-x divide-[#445E77]">
                <div className="p-8 text-center">
                  <div className="w-14 h-14 rounded-xl flex items-center justify-center mx-auto mb-4 bg-[#1054AE]/15">
                    <Users size={28} className="text-[#F2F7FF]" />
                  </div>
                  <h3 className="text-lg font-semibold text-white mb-2">Waitlist Management</h3>
                  <p className="text-sm text-[#BDD0E2]">
                    Players Join Digitally From Anywhere. Real-Time Position Updates And SMS Alerts When Seats Open.
                  </p>
                </div>
                <div className="p-8 text-center">
                  <div className="w-14 h-14 rounded-xl flex items-center justify-center mx-auto mb-4 bg-[#1054AE]/15">
                    <Monitor size={28} className="text-[#F2F7FF]" />
                  </div>
                  <h3 className="text-lg font-semibold text-white mb-2">Table Tracking</h3>
                  <p className="text-sm text-[#BDD0E2]">
                    Live View Of Every Table, Game Type, Stakes, And Seat Availability. One Dashboard For Your Entire Floor.
                  </p>
                </div>
                <div className="p-8 text-center">
                  <div className="w-14 h-14 rounded-xl flex items-center justify-center mx-auto mb-4 bg-[#1054AE]/15">
                    <Trophy size={28} className="text-[#F2F7FF]" />
                  </div>
                  <h3 className="text-lg font-semibold text-white mb-2">Tournament System</h3>
                  <p className="text-sm text-[#BDD0E2]">
                    Built-In Clock, Blind Structures, Registration, And One-Click Hendon Mob Export.
                  </p>
                </div>
              </div>
            </section>
          }
        >
          <div className={entryStyles.actions}>
            <button
              type="button"
              onClick={handleGetStarted}
              className={entryStyles.primaryAction}
            >
              {COMMANDER_FREE_MODE ? 'Get Started Free' : 'Get Started - First Month $1'}
              <ArrowRight size={20} aria-hidden="true" />
            </button>
            <Link
              href="/commander/demo?fast=1"
              className={entryStyles.secondaryAction}
            >
              <Play size={20} aria-hidden="true" />
              Explore Live Sample Room (Club JAQK 24/7)
            </Link>
            <button
              type="button"
              onClick={() => setShowDemo(true)}
              className={entryStyles.secondaryAction}
            >
              <Monitor size={20} aria-hidden="true" />
              Interactive Walkthrough
            </button>
          </div>
        </CommanderEntryShell>

        {/* Product Capabilities Strip */}
        <section className="py-12 border-y border-[#445E77] bg-[#0F1D32]">
          <div className="max-w-7xl mx-auto px-4">
            <div className="flex flex-col sm:flex-row items-center justify-center gap-8 sm:gap-16">
              <div className="text-center">
                <p className="text-3xl font-bold text-white">Real-Time</p>
                <p className="text-sm text-[#BDD0E2]">Waitlist And Table Management</p>
              </div>
              <div className="hidden sm:block w-px h-10 bg-[#445E77]" />
              <div className="text-center">
                <p className="text-3xl font-bold text-white">SMS Alerts</p>
                <p className="text-sm text-[#BDD0E2]">Players Notified When Seats Open</p>
              </div>
              <div className="hidden sm:block w-px h-10 bg-[#445E77]" />
              <div className="text-center">
                <p className="text-3xl font-bold text-white">Full Suite</p>
                <p className="text-sm text-[#BDD0E2]">Tournaments, Promotions, Analytics</p>
              </div>
            </div>
          </div>
        </section>

        {/* Features */}
        <section id="features" className="py-20 px-4 bg-[#0F1D32]">
          <div className="max-w-7xl mx-auto">
            <div className="text-center mb-16">
              <h2 className="text-3xl md:text-4xl font-bold text-white mb-4">Everything Your Poker Room Needs</h2>
              <p className="text-xl text-[#BDD0E2] max-w-2xl mx-auto">
                From Waitlist Management To Tournament Operations, Built For Live Poker Floors.
              </p>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
              {FEATURES.map((feature, i) => (
                <FeatureCard key={i} {...feature} />
              ))}
            </div>
          </div>
        </section>

        {/* Pricing */}
        <section id="pricing" className="py-20 px-4 bg-[#040D18]">
          <div className="max-w-7xl mx-auto">
            <div className="text-center mb-16">
              <h2 className="text-3xl md:text-4xl font-bold text-white mb-4">Simple, Transparent Pricing</h2>
              <p className="text-xl text-[#BDD0E2] max-w-2xl mx-auto">
                {COMMANDER_FREE_MODE
                  ? `${COMMANDER_FREE_TAGLINE}. Launch Self-Serve In Minutes With No Credit Card Required.`
                  : 'Home Games Are Free. Rooms Pay $1 For The First Month, Then One Flat Monthly Price. Cancel Anytime.'}
              </p>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-8 max-w-5xl mx-auto">
              {PRICING.map((plan) => (
                <PricingCard key={plan.tier} plan={plan} highlighted={plan.highlighted} onAction={handlePricingAction} />
              ))}
            </div>
          </div>
        </section>

        {/* CTA (factual copy, validated email capture) */}
        <section className="cmd-header-full py-20 px-4">
          <div className="max-w-3xl mx-auto text-center text-white">
            <h2 className="text-3xl md:text-4xl font-bold mb-4">Ready To Modernize Your Poker Room?</h2>
            <p className="text-lg sm:text-xl opacity-90 mb-8">
              {COMMANDER_FREE_MODE
                ? `Launch Club Commander For Your Room Today - ${COMMANDER_FREE_TAGLINE}.`
                : 'Enter Your Email To Schedule A Guided Demo, Or Start Today With Your First Month For $1.'}
            </p>
            <div className="flex flex-col sm:flex-row items-center justify-center gap-4">
              <input
                type="email"
                placeholder="Enter Your Email"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (emailError) setEmailError('');
                }}
                onKeyDown={(e) => e.key === 'Enter' && handleEmailSubmit()}
                className="cmd-input w-full sm:w-80"
              />
              <button
                type="button"
                onClick={() => handleEmailSubmit()}
                disabled={submitting}
                data-tone="primary" className="cmd-device-key w-full sm:w-auto px-8 py-3 rounded-xl font-semibold disabled:opacity-50 transition-colors"
              >
                {submitting ? 'Loading...' : 'Get Started'}
              </button>
            </div>
            {emailError && (
              <p role="alert" className="text-sm text-[#FCA5A5] mt-3 font-medium">
                {emailError}
              </p>
            )}
          </div>
        </section>
        </main>

        {/* Footer (P0 #1: valid external links to https://smarter.poker/terms) */}
        <footer className="py-12 px-4 bg-[#070D1A] text-[#BDD0E2] border-t border-[#445E77]/40">
          <div className="max-w-7xl mx-auto">
            <div className="flex flex-col md:flex-row items-center justify-between gap-4">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-lg flex items-center justify-center bg-[#0C55C0]">
                  <Zap size={18} className="text-white" />
                </div>
                <span className="font-bold text-white">Club Commander</span>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-6 text-sm">
                <a href="https://smarter.poker/privacy" target="_blank" rel="noopener noreferrer" className="hover:text-white">
                  Privacy
                </a>
                <a href="https://smarter.poker/terms" target="_blank" rel="noopener noreferrer" className="hover:text-white">
                  Terms
                </a>
                <a href="mailto:support@smarter.poker" className="hover:text-white">Support</a>
                <a href="mailto:contact@smarter.poker" className="hover:text-white">Contact</a>
              </div>
              <p className="text-sm">Part Of Smarter.Poker</p>
            </div>
          </div>
        </footer>

        {/* Interactive Walkthrough Modal */}
        <SatinDialog
          id="commander-landing-walkthrough"
          open={showDemo}
          onDismiss={() => setShowDemo(false)}
          labelledBy="commander-walkthrough-title"
          className="bg-black/75 z-50 p-4"
          sheetClassName="cmd-panel cmd-corner-lights cmd-device-form-sheet w-full max-w-4xl !p-0 overflow-x-hidden"
        >
              <div className="flex items-center justify-between p-4 border-b border-[#445E77]">
                <h3 id="commander-walkthrough-title" className="text-lg font-semibold text-white">Club Commander Interactive Walkthrough</h3>
                <button
                  type="button"
                  aria-label="Close Demo"
                  onClick={() => setShowDemo(false)}
                  className="p-2 hover:bg-[#132A42] rounded-lg text-[#BDD0E2]"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              <div className="p-6 space-y-6">
                <div className="flex gap-2 overflow-x-auto pb-1">
                  {DEMO_TABS.map((tab) => {
                    const Icon = tab.icon;
                    const active = demoTab === tab.id;
                    return (
                      <SatinButton variant={active ? 'primary' : 'secondary'}
                        type="button"
                        key={tab.id}
                        onClick={() => setDemoTab(tab.id)}
                        aria-pressed={active}
                        className={`px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-2 whitespace-nowrap border transition-colors ${
                          active
                            ? 'border-[#1054AE] text-white'
                            : 'border-[#445E77] text-[#BDD0E2] hover:text-white'
                        }`}
                      >
                        <Icon className="w-4 h-4" />
                        {tab.label}
                      </SatinButton>
                    );
                  })}
                </div>

                <div className="cmd-device-sheet p-5 rounded-xl border border-[#445E77] space-y-4">
                  <div className="flex items-center gap-3">
                    {(() => {
                      const ActiveIcon = activeDemo.icon;
                      return (
                        <div className="w-11 h-11 rounded-xl bg-[#0C55C0]/20 flex items-center justify-center">
                          <ActiveIcon className="w-6 h-6 text-[#F2F7FF]" />
                        </div>
                      );
                    })()}
                    <h4 className="text-lg font-bold text-white">{activeDemo.headline}</h4>
                  </div>
                  <ul className="space-y-2.5">
                    {activeDemo.bullets.map((bullet, idx) => (
                      <li key={idx} className="flex items-start gap-2.5 text-sm text-[#BDD0E2]">
                        <Check className="w-4 h-4 text-[#F2F7FF] shrink-0 mt-0.5" />
                        <span>{bullet}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="flex flex-col sm:flex-row items-center justify-center gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      setShowDemo(false);
                      handleGetStarted();
                    }}
                    className="cmd-btn cmd-btn-primary w-full sm:w-auto"
                  >
                    {COMMANDER_FREE_MODE ? 'Get Started Free' : 'Get Started - First Month $1'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowDemo(false);
                      handleRequestDemo();
                    }}
                    className="cmd-btn cmd-btn-secondary w-full sm:w-auto"
                  >
                    Schedule Live Demo
                  </button>
                </div>
              </div>
        </SatinDialog>
      </div>
    </>
  );
}
