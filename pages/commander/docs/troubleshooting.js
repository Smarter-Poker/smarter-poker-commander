/**
 * Troubleshooting Guide
 * /commander/docs/troubleshooting
 *
 * Wave 5E fixes & upgrades:
 *  - Fixed factually wrong session timeout docs (24h Owner / 12h PIN Terminal / 30m Admin PIN)
 *  - Fixed export formats (CSV & JSON only, removed non-existent Excel XLSX claim)
 *  - Responsive flex-col md:flex-row layout, backHref="/commander/docs", Clear Search empty state
 *  - Clickable mailto:support@smarter.poker and Open System Info CTA (status.smarter.poker does not exist)
 *  - Inline "Run Quick Self-Check" Diagnostics Bar (Online, System-Info API latency, Staff Session, Realtime)
 *  - Capitalized severity badges using #SMARTERDESIGN compliant palette (zero amber/yellow)
 */
import { useState, useEffect } from 'react';
import Link from 'next/link';
import SEOHead from '../../../src/components/seo/SEOHead';
import {
  ChevronDown, AlertTriangle, Wifi, Smartphone, Server, Bell, Shield,
  Clock, Search, CheckCircle, XCircle, Activity, Loader2, Sun,
} from 'lucide-react';
import CommanderLayout from '../../../src/components/commander/shared/CommanderLayout';
import { busEmit } from '../../../src/engine/EventBus';
import { getStaffSession } from '../../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../../src/lib/commander/commanderFetch';
import { supabase } from '../../../src/lib/supabase';
import { SatinButton } from '../../../src/components/commander/shared/Satin';

const TROUBLESHOOTING_SECTIONS = [
  {
    id: 'connectivity',
    title: 'Connection Issues',
    icon: Wifi,
    issues: [
      {
        title: 'Dashboard Not Loading Or Shows Blank Page',
        severity: 'high',
        symptoms: ['Page Stays Blank', 'Loading Spinner Never Finishes', 'Error Message Displayed'],
        causes: ['Network Connectivity Issue', 'Browser Cache Corruption', 'Server Outage'],
        solutions: [
          { step: 'Check Internet Connection', details: 'Verify WiFi Is Connected And Has Internet Access. Try Loading Another Website.' },
          { step: 'Force Refresh The Page', details: 'Press Ctrl+Shift+R (Windows) Or Cmd+Shift+R (Mac) To Bypass Cache.' },
          { step: 'Clear Browser Cache', details: 'Open Browser Settings > Privacy > Clear Browsing Data For Cached Files.' },
          { step: 'Check System Status', details: 'Run Quick Self-Check Above Or Open System Info.' },
        ],
      },
      {
        title: 'Real-Time Updates Not Working',
        severity: 'medium',
        symptoms: ['Waitlist Not Updating Automatically', 'Need To Refresh To See Changes', 'Tournament Clock Frozen'],
        causes: ['WebSocket Connection Lost', 'Firewall Blocking', 'Network Instability'],
        solutions: [
          { step: 'Refresh The Page', details: 'Reloading Re-Establishes The Supabase Realtime WebSocket Connection.' },
          { step: 'Run System Info Probe', details: 'Open /commander/system-info And Check The Supabase Realtime WebSocket Latency.' },
          { step: 'Disable VPN Or Proxy', details: 'VPNs Can Interfere With WebSocket Connections. Test With VPN Disabled.' },
          { step: 'Check Firewall Rules', details: 'Allow Outbound WSS Traffic To *.supabase.co On Port 443.' },
        ],
      },
      {
        title: 'Slow Performance',
        severity: 'low',
        symptoms: ['Pages Take Long To Load', 'Actions Feel Sluggish', 'Timeouts Occurring'],
        causes: ['Poor Network Connection', 'Device Overload', 'Too Many Browser Tabs'],
        solutions: [
          { step: 'Test Network Speed', details: 'Run A Speed Test. Minimum Recommended Is 5 Mbps Download.' },
          { step: 'Close Unnecessary Tabs', details: 'Keep Dedicated Kiosk Or Display Tablets On One Full-Screen PWA Window.' },
          { step: 'Restart The Browser', details: 'Restarting Clears Memory And Resets Stale Connections.' },
        ],
      },
    ],
  },
  {
    id: 'notifications',
    title: 'Notification Issues',
    icon: Bell,
    issues: [
      {
        title: 'SMS Notifications Not Being Delivered',
        severity: 'high',
        symptoms: ['Players Not Receiving Seat Calls', 'Tournament Reminders Not Arriving', 'Sent Status Without Delivery'],
        causes: ['Incorrect Phone Number', 'Carrier Filtering', 'Prelude Not Configured', 'Player Opted Out'],
        solutions: [
          { step: 'Verify Phone Number Format', details: 'Ensure The Phone Number Includes Country Code In E.164 Format (+1XXXXXXXXXX).' },
          { step: 'Send Test SMS From Settings', details: 'Open /commander/settings > Text Messages & Alerts And Run "Send Test SMS".' },
          { step: 'Check Prelude Status Badge', details: 'Review Texting Connection Status In Settings And SMS Configuration In System Info. Prelude Notify Requires An Approved Transactional Template; Signed Delivery Updates Require Its Webhook Verification Key.' },
          { step: 'Offer Manual Call Backup', details: 'Announce Over PA Or Call The Player Directly If Carrier Delay Persists.' },
        ],
      },
      {
        title: 'Push Notifications Not Appearing',
        severity: 'medium',
        symptoms: ['App Notifications Not Showing', 'Works On Some Devices But Not Others'],
        causes: ['Device Permissions Denied', 'Do Not Disturb Enabled'],
        solutions: [
          { step: 'Check Device Permissions', details: 'Ensure Browser Or Smarter.Poker Notifications Are Allowed In OS Settings.' },
          { step: 'Disable Do Not Disturb', details: 'Verify Focus Mode Or Do Not Disturb Is Off On The Device.' },
        ],
      },
      {
        title: 'Duplicate Notifications Being Sent',
        severity: 'low',
        symptoms: ['Players Receiving Multiple Identical Messages', 'Same Alert Appearing Twice'],
        causes: ['Double-Tap On Call Button', 'Low Cooldown Setting'],
        solutions: [
          { step: 'Verify SMS Cooldown Setting', details: 'Check SMS Cooldown Minutes In /commander/settings (Recommended: 5 Minutes).' },
          { step: 'Review Audit Logs', details: 'Inspect /commander/admin > Audit Logs For Duplicate Notification Events.' },
        ],
      },
    ],
  },
  {
    id: 'authentication',
    title: 'Login & Authentication',
    icon: Shield,
    issues: [
      {
        title: 'Staff Cannot Log In',
        severity: 'high',
        symptoms: ['Login Fails With Error', 'Redirected Back To Login Page'],
        causes: ['Wrong Credentials', 'Account Deactivated', 'Missing Staff Row'],
        solutions: [
          { step: 'Verify Email & Staff Role', details: 'Confirm The Staff Member Is Active Under /commander/staff.' },
          { step: 'Use Staff Quick-PIN Login', details: 'On Shared Floor Tablets, Tap "Staff Quick-PIN Login" On /commander/login.' },
          { step: 'Reset Password', details: 'Tap "Forgot Password" On /commander/login To Send A Password Reset Email.' },
        ],
      },
      {
        title: 'Session Expired Or Frequent Re-Authentication',
        severity: 'medium',
        symptoms: ['Prompted To Sign In Again', 'Admin PIN Asked Again After 30 Minutes'],
        causes: ['Standard Security Session TTLs', 'Blocked Local Storage', 'Private Browsing Mode'],
        solutions: [
          {
            step: 'Understand Official Session Lifetimes',
            details: 'Owner Logins Last 24 Hours (Auto-Renewed While Active), PIN Terminals Last 12 Hours, And Admin PIN Sessions Last 30 Minutes.',
          },
          { step: 'Re-Authenticate Cleanly', details: 'Re-Enter Your Staff PIN On Floor Terminals Or Sign In Via Smarter.Poker SSO.' },
          { step: 'Avoid Private/Incognito Windows', details: 'Private Mode Clears Local Storage Between Reloads, Forcing Re-Login.' },
        ],
      },
      {
        title: 'Access Denied (403 Forbidden) Errors',
        severity: 'medium',
        symptoms: ['Forbidden Error When Accessing Pages', 'Save Button Disabled On Settings'],
        causes: ['Insufficient Role Permissions', 'Owner-Only Security Gate Setting', 'Cross-Venue Request'],
        solutions: [
          { step: 'Verify Role Assignment', details: 'Confirm Role Under /commander/staff (Settings Requires Owner Or Manager; Security Gate Requires Owner).' },
          { step: 'Verify Active Venue', details: 'Confirm The Club Switcher In The Top Menu Matches The Intended Venue.' },
        ],
      },
    ],
  },
  {
    id: 'data',
    title: 'Data & Export Issues',
    icon: Server,
    issues: [
      {
        title: 'Waitlist Or Table Data Not Updating',
        severity: 'high',
        symptoms: ['Added Players Disappear', 'Changes Not Persisting'],
        causes: ['Network Interruption', 'Expired Staff Session'],
        solutions: [
          { step: 'Check For Error Banners', details: 'Look For Red Error Banners Or 401 Session Prompts At The Top Of The Screen.' },
          { step: 'Verify Network & Refresh', details: 'Run Quick Self-Check Above And Reload The Page.' },
          { step: 'Check Audit Logs', details: 'Review /commander/admin > Audit Logs To Verify Recorded Mutations.' },
        ],
      },
      {
        title: 'Export Failing Or Incomplete',
        severity: 'low',
        symptoms: ['Export Times Out', 'Downloaded File Is Empty'],
        causes: ['Large Date Range', 'No Matching Records In Selected Range'],
        solutions: [
          { step: 'Reduce Date Range', details: 'Export Shorter Date Windows When Pulling High-Volume Session History.' },
          { step: 'Choose Supported Formats', details: 'Commander Exports Cleanly In CSV (Fastest For Spreadsheets) And JSON.' },
          { step: 'Verify Active Venue', details: 'Ensure The Correct Venue Is Selected Under /commander/admin > Data Exports.' },
        ],
      },
    ],
  },
  {
    id: 'devices',
    title: 'Display & Print Devices',
    icon: Smartphone,
    issues: [
      {
        title: 'TV Display Showing Offline Or Wrong Content',
        severity: 'medium',
        symptoms: ['Device Shows Offline On System Info', 'Outdated Waitlist Displayed'],
        causes: ['Lost WiFi', 'Heartbeat Stale (>2 Minutes)', 'Browser Suspended'],
        solutions: [
          { step: 'Check Display Fleet Health', details: 'Inspect Live 2-Minute Heartbeats On /commander/system-info And /commander/displays.' },
          { step: 'Reload Display Browser', details: 'Refresh The Display Screen And Confirm Auto-Sleep Is Disabled On The Device.' },
          { step: 'Use Standalone PWA Mode', details: 'Follow /commander/install To Launch Tablets In Full-Screen Standalone Mode.' },
        ],
      },
      {
        title: 'Print Jobs Stuck Or Failing',
        severity: 'medium',
        symptoms: ['Pending Print Count Growing', 'Receipts Or Cards Not Printing'],
        causes: ['Print Station Tab Closed', 'USB/Network Printer Offline'],
        solutions: [
          { step: 'Open Print Station', details: 'Keep /commander/print-station Open On The Connected Printer Workstation.' },
          { step: 'Check Print Queue On System Info', details: 'Review Pending And Failed Job Counts On /commander/system-info.' },
        ],
      },
    ],
  },
  {
    id: 'tournaments',
    title: 'Tournament Issues',
    icon: Clock,
    issues: [
      {
        title: 'Tournament Clock Not Syncing',
        severity: 'high',
        symptoms: ['Different Displays Show Different Times', 'Clock Pauses Unexpectedly'],
        causes: ['WebSocket Blocked', 'Device Clock Skew'],
        solutions: [
          { step: 'Refresh Clock Displays', details: 'Reload All Connected TV Clock Displays Simultaneously.' },
          { step: 'Check Venue Timezone', details: 'Confirm Your IANA Timezone Matches Local Time Under /commander/settings.' },
          { step: 'Verify Realtime Connectivity', details: 'Run The Live WebSocket Probe On /commander/system-info.' },
        ],
      },
      {
        title: 'Cannot Register Players',
        severity: 'high',
        symptoms: ['Registration Disabled', 'Error When Adding Entry'],
        causes: ['Late Registration Ended', 'Tournament Full', 'Player Self-Excluded'],
        solutions: [
          { step: 'Check Late Registration Level', details: 'Verify Current Blind Level Against Late Registration Cutoff.' },
          { step: 'Check Responsible Gaming Exclusions', details: 'Self-Excluded Players Are Automatically Blocked From Tournament Entry.' },
        ],
      },
    ],
  },
  {
    id: 'appearance',
    title: 'Appearance, Light Mode & Wall TVs',
    icon: Sun,
    issues: [
      {
        title: 'Shared Tablet Stuck In Light Or Dark Mode (Ignoring Room Schedule)',
        severity: 'low',
        symptoms: ['Tablet Stays Light At Night', 'Room Auto Day/Night Schedule Does Not Switch This Device'],
        causes: ['Local Manual Override Saved On This Tablet', 'Room Timezone Mismatch In Settings'],
        solutions: [
          { step: 'Tap Use Room Default', details: 'Open The Hamburger Menu And Tap "Use Room Default" Under The Dark / Light / Auto Switcher.' },
          { step: 'Or Open With ?theme=reset', details: 'Append ?theme=reset To Any Club Commander URL To Clear The Local Device Override Immediately.' },
          { step: 'Confirm Room Time Zone', details: 'Open /commander/settings > Hours & Business Day And Verify Your Room IANA Time Zone Matches Local Time.' },
        ],
      },
      {
        title: 'Wall TV Stays Dark While Staff Tablets Are In Light Mode',
        severity: 'low',
        symptoms: ['Floor Tablets Are Light Mode But Wall TVs Stay Dark', 'One Bright-Window TV Needs Light Mode'],
        causes: ['Wall TVs Default Dark To Prevent Felt Glare', 'Per-TV Screen Theme Set To Dark Or Room Default'],
        solutions: [
          { step: 'Change Room-Wide TV Policy', details: 'Open /commander/settings > Waitlist & Floor > Room TV Displays To Choose Dark, Light, Or Follow.' },
          { step: 'Override An Individual TV', details: 'Open /commander/displays And Set Screen Theme (Room Default / Dark / Light) On That Specific Paired TV.' },
          { step: 'Quick Preview Or Shortcut', details: 'Add ?theme=light Or ?theme=dark To A Display URL, Or Press Alt+Shift+T On Staff Computers To Flip Modes.' },
        ],
      },
      {
        title: 'Player Check-In Kiosk Stays Dark In Light Mode',
        severity: 'low',
        symptoms: ['Check-In Kiosk Keeps Dark Metallic Cards When Room Is Light'],
        causes: ['Approved Dark Obsidian Kiosk Artwork Lock'],
        solutions: [
          { step: 'Expected Behavior', details: 'The Approved Player Kiosk Flow Board Uses High-Contrast Dark Obsidian Artwork So Lobby Players Always See Crisp Buttons And QR Codes.' },
        ],
      },
    ],
  },
];

export default function TroubleshootingPage() {
  useEffect(() => { busEmit.sessionStart('commander-docs-troubleshooting'); }, []);
  const [activeSection, setActiveSection] = useState('connectivity');
  const [expandedIssue, setExpandedIssue] = useState(null);
  const [searchTerm, setSearchTerm] = useState('');

  // P1 #1: Inline Quick Self-Check Diagnostics Bar
  const [diagRunning, setDiagRunning] = useState(false);
  const [diagResult, setDiagResult] = useState(null);

  async function runQuickSelfCheck() {
    setDiagRunning(true);
    const online = typeof navigator !== 'undefined' ? navigator.onLine : true;
    const hasStaffSession = Boolean(getStaffSession());

    let apiStatus = 'warning';
    let apiDetail = 'Not Signed In';
    if (hasStaffSession) {
      const t0 = performance.now();
      try {
        const res = await commanderFetch('/api/commander/system-info');
        const ms = Math.max(1, Math.round(performance.now() - t0));
        if (res.ok) {
          apiStatus = 'healthy';
          apiDetail = `OK (${ms}ms)`;
        } else {
          apiStatus = 'error';
          apiDetail = `HTTP ${res.status}`;
        }
      } catch {
        apiStatus = 'error';
        apiDetail = 'Unreachable';
      }
    }

    let realtimeStatus = 'warning';
    let realtimeDetail = 'Skipped';
    if (typeof window !== 'undefined' && supabase?.channel) {
      realtimeDetail = await new Promise((resolve) => {
        const started = performance.now();
        let done = false;
        const ch = supabase.channel(`cmd-ts-probe-${Date.now()}`);
        const timer = setTimeout(() => {
          if (done) return;
          done = true;
          realtimeStatus = 'error';
          try { supabase.removeChannel(ch); } catch { /* ignore */ }
          resolve('Timed Out');
        }, 5000);
        ch.subscribe((st) => {
          if (done) return;
          if (st === 'SUBSCRIBED') {
            done = true;
            clearTimeout(timer);
            realtimeStatus = 'healthy';
            const rtt = Math.max(1, Math.round(performance.now() - started));
            try { supabase.removeChannel(ch); } catch { /* ignore */ }
            resolve(`Connected (${rtt}ms)`);
          } else if (st === 'CHANNEL_ERROR' || st === 'TIMED_OUT') {
            done = true;
            clearTimeout(timer);
            realtimeStatus = 'error';
            try { supabase.removeChannel(ch); } catch { /* ignore */ }
            resolve(st);
          }
        });
      });
    }

    setDiagResult({
      online,
      hasStaffSession,
      apiStatus,
      apiDetail,
      realtimeStatus,
      realtimeDetail,
    });
    setDiagRunning(false);
  }

  const query = searchTerm.trim().toLowerCase();
  const currentSection = TROUBLESHOOTING_SECTIONS.find((s) => s.id === activeSection);

  const filteredSections = query
    ? TROUBLESHOOTING_SECTIONS.map((section) => ({
        ...section,
        issues: section.issues.filter(
          (issue) =>
            issue.title.toLowerCase().includes(query) ||
            issue.symptoms.some((s) => s.toLowerCase().includes(query)) ||
            issue.causes.some((c) => c.toLowerCase().includes(query))
        ),
      })).filter((section) => section.issues.length > 0)
    : TROUBLESHOOTING_SECTIONS;

  // #SMARTERDESIGN compliant severity colors (crimson, bright cyan, cobalt blue — zero amber/yellow)
  const getSeverityColor = (severity) => {
    switch (severity) {
      case 'high':
        return 'bg-[#EF4444]/15 text-[#EF4444] border-[#EF4444]/40';
      case 'medium':
        return 'bg-[#1054AE]/15 text-[#F2F7FF] border-[#1054AE]/40';
      case 'low':
        return 'bg-[#0C55C0]/20 text-[#F2F7FF] border-[#1054AE]/40';
      default:
        return 'bg-[#132A42] text-[#BDD0E2] border-[#445E77]';
    }
  };

  const totalMatches = filteredSections.reduce((sum, s) => sum + s.issues.length, 0);

  return (
    <CommanderLayout title="Troubleshooting Guide" backHref="/commander/docs">
      <SEOHead
        title="Commander - Troubleshooting"
        description="Club Commander Poker Room Management Tool."
        noindex={true}
      />

      <div className="cmd-page min-h-screen font-sans">
        <div className="max-w-6xl mx-auto px-4 py-6 space-y-6">
          {/* P1 #1: Inline Quick Self-Check Diagnostics Bar */}
          <div className="cmd-panel p-4 flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-lg bg-[#0C55C0]/15 flex items-center justify-center shrink-0">
                  <Activity className="w-5 h-5 text-[#F2F7FF]" />
                </div>
                <div>
                  <h2 className="text-sm font-bold text-white">Quick System Self-Check</h2>
                  <p className="text-xs text-[#BDD0E2]">
                    Test Network Status, API Latency, Staff Session, And Live Realtime WebSocket
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <SatinButton variant="primary"
                  type="button"
                  onClick={runQuickSelfCheck}
                  disabled={diagRunning}
                  className="px-4 py-2 rounded-lg hover:bg-[#0A4AA8] text-white text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
                >
                  {diagRunning ? <Loader2 className="w-4 h-4 animate-spin" /> : <Activity className="w-4 h-4" />}
                  {diagRunning ? 'Checking...' : 'Run Quick Self-Check'}
                </SatinButton>
                <Link
                  href="/commander/system-info"
                  className="px-3.5 py-2 rounded-lg bg-[#132A42] hover:bg-[#1B3753] border border-[#445E77] text-xs font-semibold text-[#F2F7FF]"
                >
                  Open System Info
                </Link>
              </div>
            </div>

            {diagResult && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-[#445E77]">
                <DiagPill label="Browser Network" ok={diagResult.online} text={diagResult.online ? 'Online' : 'Offline'} />
                <DiagPill label="Staff Session" ok={diagResult.hasStaffSession} text={diagResult.hasStaffSession ? 'Active' : 'Signed Out'} />
                <DiagPill label="API Health" ok={diagResult.apiStatus === 'healthy'} text={diagResult.apiDetail} />
                <DiagPill label="Realtime WS" ok={diagResult.realtimeStatus === 'healthy'} text={diagResult.realtimeDetail} />
              </div>
            )}
          </div>

          {/* Inline Search Row */}
          <div className="flex items-center justify-between gap-3">
            <div className="relative flex-1 max-w-md">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#BDD0E2]" />
              <input
                type="text"
                placeholder="Search Issues, Symptoms, Or Causes..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="cmd-input w-full pl-10 h-10 text-sm"
              />
            </div>
            {searchTerm && (
              <button
                type="button"
                onClick={() => setSearchTerm('')}
                className="text-xs text-[#F2F7FF] hover:underline font-medium"
              >
                Clear Search
              </button>
            )}
          </div>

          <div className="flex flex-col md:flex-row gap-6">
            {/* Responsive Sidebar Navigation */}
            <nav className="w-full md:w-60 flex-shrink-0">
              <div className="cmd-panel p-4 md:sticky md:top-20">
                <h2 className="font-semibold text-white mb-3 text-sm">Categories</h2>
                <ul className="space-y-1">
                  {TROUBLESHOOTING_SECTIONS.map((section) => {
                    const Icon = section.icon;
                    return (
                      <li key={section.id}>
                        <SatinButton variant={activeSection === section.id && !query ? 'primary' : 'secondary'}
                          type="button"
                          onClick={() => {
                            setActiveSection(section.id);
                            setExpandedIssue(null);
                            setSearchTerm('');
                          }}
                          className={`w-full flex items-center gap-3 px-3 py-2 rounded-lg text-left transition-colors ${
                            activeSection === section.id && !query
                              ? 'text-[#F2F7FF] font-medium'
                              : 'text-[#BDD0E2] hover:text-white hover:bg-[#132A42]'
                          }`}
                        >
                          <Icon className="w-4 h-4 shrink-0" />
                          <span className="text-sm">{section.title}</span>
                          <span className="ml-auto text-xs bg-[#132A42] px-2 py-0.5 rounded">
                            {section.issues.length}
                          </span>
                        </SatinButton>
                      </li>
                    );
                  })}
                </ul>
              </div>
            </nav>

            {/* Main Content */}
            <main className="flex-1 min-w-0">
              {query ? (
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <p className="text-sm text-[#BDD0E2]">
                      Found {totalMatches} Issues Matching &quot;{searchTerm}&quot;
                    </p>
                  </div>
                  {totalMatches === 0 ? (
                    <div className="cmd-panel p-8 text-center space-y-3">
                      <p className="text-[#BDD0E2]">No Troubleshooting Articles Match Your Search.</p>
                      <button
                        type="button"
                        onClick={() => setSearchTerm('')}
                        className="cmd-btn cmd-btn-primary text-sm"
                      >
                        Clear Search
                      </button>
                    </div>
                  ) : (
                    filteredSections.flatMap((section) =>
                      section.issues.map((issue, idx) => (
                        <IssueCard
                          key={`${section.id}-${idx}`}
                          issue={issue}
                          isExpanded={expandedIssue === `${section.id}-${idx}`}
                          onToggle={() =>
                            setExpandedIssue(
                              expandedIssue === `${section.id}-${idx}` ? null : `${section.id}-${idx}`
                            )
                          }
                          getSeverityColor={getSeverityColor}
                        />
                      ))
                    )
                  )}
                </div>
              ) : currentSection ? (
                <div className="space-y-4">
                  <div className="flex items-center gap-3 mb-4">
                    {(() => {
                      const Icon = currentSection.icon;
                      return (
                        <div className="w-10 h-10 bg-[#1054AE]/10 rounded-lg flex items-center justify-center">
                          <Icon className="w-5 h-5 text-[#F2F7FF]" />
                        </div>
                      );
                    })()}
                    <h2 className="text-2xl font-bold text-white">{currentSection.title}</h2>
                  </div>

                  {currentSection.issues.map((issue, idx) => (
                    <IssueCard
                      key={idx}
                      issue={issue}
                      isExpanded={expandedIssue === idx}
                      onToggle={() => setExpandedIssue(expandedIssue === idx ? null : idx)}
                      getSeverityColor={getSeverityColor}
                    />
                  ))}
                </div>
              ) : null}

              {/* Emergency Contact (P0 #2: clickable links + Open System Info CTA) */}
              <div className="mt-8 cmd-panel p-6 border-l-4 border-[#EF4444]">
                <h3 className="font-semibold text-white mb-2 flex items-center gap-2">
                  <AlertTriangle className="w-5 h-5 text-[#EF4444]" />
                  Emergency Support
                </h3>
                <p className="text-[#A9BDD1] text-sm mb-4">
                  For Critical Issues Affecting Active Games Or Tournaments, Copy Your Support Diagnostics From System Info And Contact Us:
                </p>
                <div className="flex flex-wrap gap-3">
                  <a
                    href="mailto:support@smarter.poker"
                    className="px-4 py-2 rounded-lg bg-[#0C55C0] hover:bg-[#0A4AA8] text-white text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    Email support@smarter.poker
                  </a>
                  <Link
                    href="/commander/system-info"
                    className="px-4 py-2 rounded-lg bg-[#132A42] hover:bg-[#1B3753] border border-[#445E77] text-white text-xs font-semibold"
                  >
                    Open System Info
                  </Link>
                </div>
              </div>
            </main>
          </div>
        </div>
      </div>
    </CommanderLayout>
  );
}

function DiagPill({ label, ok, text }) {
  return (
    <div className="p-2.5 rounded-lg bg-[#040D18] border border-[#445E77]/70 flex items-center justify-between gap-2">
      <div>
        <p className="text-xs text-[#9FB3C8]">{label}</p>
        <p className={`text-xs font-semibold ${ok ? 'text-[#F2F7FF]' : 'text-[#F2F7FF]'}`}>{text}</p>
      </div>
      {ok ? (
        <CheckCircle className="w-4 h-4 text-[#F2F7FF] shrink-0" />
      ) : (
        <AlertTriangle className="w-4 h-4 text-[#F2F7FF] shrink-0" />
      )}
    </div>
  );
}

function IssueCard({ issue, isExpanded, onToggle, getSeverityColor }) {
  const severityLabel = issue.severity
    ? issue.severity.charAt(0).toUpperCase() + issue.severity.slice(1)
    : 'Info';

  return (
    <div className="cmd-panel overflow-hidden">
      <button
        type="button"
        onClick={onToggle}
        className="w-full flex items-center justify-between p-4 text-left"
      >
        <div className="flex items-center gap-3">
          <span className={`px-2 py-0.5 text-xs font-semibold rounded border ${getSeverityColor(issue.severity)}`}>
            {severityLabel}
          </span>
          <span className="font-medium text-white">{issue.title}</span>
        </div>
        <ChevronDown
          className={`w-5 h-5 text-[#BDD0E2] flex-shrink-0 transition-transform ${
            isExpanded ? 'rotate-180' : ''
          }`}
        />
      </button>

      {isExpanded && (
        <div className="px-4 pb-4 border-t border-[#445E77]">
          <div className="mt-4">
            <h4 className="text-sm font-medium text-white mb-2 flex items-center gap-2">
              <XCircle className="w-4 h-4 text-[#EF4444]" />
              Symptoms
            </h4>
            <ul className="list-disc list-inside text-sm text-[#A9BDD1] space-y-1 ml-4">
              {issue.symptoms.map((symptom, idx) => (
                <li key={idx}>{symptom}</li>
              ))}
            </ul>
          </div>

          <div className="mt-4">
            <h4 className="text-sm font-medium text-white mb-2 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-[#F2F7FF]" />
              Possible Causes
            </h4>
            <ul className="list-disc list-inside text-sm text-[#A9BDD1] space-y-1 ml-4">
              {issue.causes.map((cause, idx) => (
                <li key={idx}>{cause}</li>
              ))}
            </ul>
          </div>

          <div className="mt-4">
            <h4 className="text-sm font-medium text-white mb-3 flex items-center gap-2">
              <CheckCircle className="w-4 h-4 text-[#F2F7FF]" />
              Solutions
            </h4>
            <ol className="space-y-3">
              {issue.solutions.map((solution, idx) => (
                <li key={idx} className="flex gap-3">
                  <span className="flex-shrink-0 w-6 h-6 bg-[#0C55C0]/20 rounded-full flex items-center justify-center text-xs text-[#F2F7FF] font-medium">
                    {idx + 1}
                  </span>
                  <div>
                    <div className="font-medium text-white text-sm">{solution.step}</div>
                    <div className="text-sm text-[#A9BDD1]">{solution.details}</div>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </div>
      )}
    </div>
  );
}
