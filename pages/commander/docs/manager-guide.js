/**
 * Manager Admin Guide
 * /commander/docs/manager-guide
 *
 * Wave 5E fixes & upgrades:
 *  - Accurate live Commander routes (/commander/settings, /commander/game-types, /commander/room-presets,
 *    /commander/comps, /commander/displays, /commander/system-info, /commander/admin, /commander/exports)
 *  - Accurate CSV & JSON export formats (removed non-existent Excel/Webhooks/Security Audit claims)
 *  - Working search (auto-selects matching section + Clear Search empty state)
 *  - Responsive flex-col md:flex-row layout, backHref="/commander/docs"
 *  - Deep-linked route action buttons + Print Manager Guide SOP button
 */
import { useState, useEffect } from 'react';
import Link from 'next/link';
import SEOHead from '../../../src/components/seo/SEOHead';
import {
  ChevronLeft, ChevronRight, BarChart3, Shield, Trophy, Key, Search,
  AlertTriangle, DollarSign, UserCog, Building2, Printer, ArrowRight,
} from 'lucide-react';
import CommanderLayout from '../../../src/components/commander/shared/CommanderLayout';
import { busEmit } from '../../../src/engine/EventBus';
import { SatinButton } from '../../../src/components/commander/shared/Satin';

const GUIDE_SECTIONS = [
  {
    id: 'venue-setup',
    title: 'Venue Setup',
    icon: Building2,
    action: { label: 'Open Settings', href: '/commander/settings' },
    content: [
      {
        title: 'Room Profile, Timezone & Branding',
        steps: [
          'Sign In At /commander/login With Owner Email, Google, Or Smarter.Poker SSO',
          'Open Settings At /commander/settings And Complete Room Profile & Operating Hours',
          'Upload Your Club Logo (PNG, JPG, WebP, Or SVG - Recommended 200x200px)',
          'Set Your IANA Timezone And Business-Day Rollover Hour (Default 4:00 AM)',
          'Configure Overnight Hard-Stop Timer Or Manage Saved Room Presets At /commander/room-presets',
          'Click Save Changes To Broadcast Updates Across All Connected Floor Devices',
        ],
      },
      {
        title: 'Table Configuration',
        steps: [
          'Open Tables At /commander/tables From The Commander Dashboard',
          'Click "Add Table" For Each Physical Table On Your Floor',
          'Enter Table Number, Optional Display Name, And Max Seats (Default: 9)',
          'Use Table Assignments At /commander/table-assignments To Assign Cash Or Tournament Tables',
        ],
      },
      {
        title: 'Game Types & Stakes',
        steps: [
          'Open Game Types At /commander/game-types From Settings Or The Dashboard',
          'Configure Supported Games (NLH, PLO, PLO8, Limit HE, Stud, Mixed) And Stakes',
          'Set Minimum And Maximum Buy-Ins Plus Must-Move Rules At /commander/must-move',
          'Set Default Room Game Type & Stakes Under Settings > Room Profile',
        ],
      },
      {
        title: 'SMS & Push Notifications',
        steps: [
          'Open Settings At /commander/settings > Notifications & Twilio SMS',
          'Check The Live Twilio Connection Badge And Toggle SMS / Push Alerts',
          'Configure SMS Cooldown Minutes And Customize Seat-Call / Timeout Templates',
          'Use "Send Test SMS" To Verify Carrier Delivery Directly To Your Phone',
        ],
      },
    ],
  },
  {
    id: 'staff-management',
    title: 'Staff Management',
    icon: UserCog,
    action: { label: 'Open Staff', href: '/commander/staff' },
    content: [
      {
        title: 'Adding Staff Members',
        steps: [
          'Open Staff At /commander/staff From The Commander Dashboard',
          'Click "Add Staff Member" And Enter Their Display Name And Smarter.Poker Email',
          'Assign Role: Owner, Manager, Dual-Rate, Floor, Brush, Or Dealer',
          'Assign A 4-6 Digit Staff PIN For Quick Terminal Unlock',
        ],
      },
      {
        title: 'Role Permissions & Security Gate',
        steps: [
          'Owner: Full Access Including Billing, Security Gate Toggle, And Admin PIN',
          'Manager: Staff Management, Reports, Settings, And Venue Operations',
          'Floor / Dual-Rate: Waitlist, Floor Map, Games, Tournaments, And High Hands',
          'Brush: Waitlist Desk, Check-In Kiosk, And Seating Operations',
          'Dealer: Time Clock, Dealer Rotation, And Table Tablet Controls',
        ],
        note: 'Owners Can Toggle The Security Gate In Settings At /commander/settings To Require PIN Verification On Sensitive Pages.',
      },
      {
        title: 'Deactivating Staff',
        steps: [
          'Open Staff At /commander/staff And Select The Staff Member',
          'Click "Deactivate" To Immediately Revoke Terminal And Login Access',
          'Historical Actions Remain Permanently In Audit Logs',
        ],
      },
    ],
  },
  {
    id: 'floor-alerts',
    title: 'Floor Alerts, Rewards & Floor Reports',
    roles: ['Owner', 'Manager'],
    action: { label: 'Open Settings', href: '/commander/settings' },
    icon: AlertTriangle,
    content: [
      {
        title: 'Needs Attention, Phone Alerts, SMS Escalation And Floor Permissions',
        steps: [
          'Settings, Waitlist & Floor, Needs Attention Alerts: Turn Push Due, Table Tablets, Clocks Running, Overdue Seat Holds & Meal Breaks (Configurable Pickup Minutes), Overdue Chip Fill SLA Minutes, Urgent Call Phone Alerts, SMS Fallback On Escalation And Delegate Escalations To On-Duty Managers First On Or Off For This Room',
          'Floor Calls, Dealer Coverage, Open Maintenance Issues And Must-Move Surface Automatically. Run Test Floor Readiness From Settings Or Table Tablets Before Opening To Verify API Latency, Realtime WebSocket, Web Push And Paired Tablet Health In 10 Seconds',
          'Urgent Call Phone Alerts Page On-Shift Floor Staff After 1 Minute And Escalate After 3 Minutes (To Clocked-In Managers First Before Off-Shift Owners, With Optional SMS Fallback If No Push Reaches Anyone). Staff Can Set Personal Quiet Hours On Floor Calls',
          'Use Floor Role Permissions In Settings To Customize Which Floor Actions Brush / Runner, Floor Lead, Dual-Rate And Manager Roles Can Perform',
          'Send Silent Floor-To-Table Directives With Dealer Acknowledge, Ping Any Tablet To Flash Its Screen, Or Revoke / Reassign A Single Lost Or Broken Tablet On Table Tablets With Immediate Re-Pair Recovery',
          'Launch Pit Boss Wallboard Directly From Tables, Floor Map Or TV Displays (With Compact / Standard / Large Density And Loud-Room Urgent Visual Flash), Or Print An Offline-Cached Emergency Pit Sheet Anytime',
        ],
        tip: 'Staff Only Receive Phone Alerts After Tapping Get Phone Alerts On Floor Calls On Their Own Phone (iPhones Require Adding The Site To The Home Screen First).',
      },
      {
        title: 'Earned Rewards Tiers',
        steps: [
          'Paid Membership Plans Are Daily, Weekly, Monthly And Yearly Access',
          'Standard, Gold, Platinum And VIP Are Earned From Recorded Play, Not Sold: Set Points Per Hour And Each Tier Threshold In Settings',
          'Longest Sitting Counted (Hours) Caps Any Single Sitting, So A Clock Left Running Cannot Earn A Tier By Itself',
        ],
      },
      {
        title: 'Floor Shift Report, Table History Export And Closing',
        steps: [
          'Staff Activity, Floor Shift Report: Calls, Time To Claim And Resolve, Dealer Pushes On Time, Per-Dealer Breakdown, 4-Week Same-Weekday Trends, Must-Move Fill Times And Occupancy By Hour, With CSV And Print Export',
          'Table History Shows Everything That Happened At One Table In Time Order (Games, Dealers, Calls, Holds, Moves, Maintenance And Sessions) With One-Click CSV And Printable Dispute Export; Unified Floor Audit Filters Across All Staff, Tables And Floor Actions With CSV Export',
          'Open Room Wizard Verifies Presets, Tablets And Clocked-In Certified Dealers; Close Day Lists Everything Still Open Before The Room Closes',
        ],
      },
    ],
  },
  {
    id: 'analytics-reports',
    title: 'Analytics & Reports',
    icon: BarChart3,
    action: { label: 'Open Exports', href: '/commander/exports' },
    content: [
      {
        title: 'Daily & Historical Reports',
        steps: [
          'Open Reports At /commander/reports For Daily Summary, Revenue, Table Utilization, And Waitlist Metrics',
          'Review Tax Compliance At /commander/reports/tax-compliance For W-2G Threshold Tracking',
          'Run Close Day At /commander/close-day Using Your Venue Timezone And Rollover Hour',
        ],
      },
      {
        title: 'Exporting Data (CSV & JSON)',
        steps: [
          'Navigate To Exports At /commander/exports Or Admin Data Exports At /commander/admin',
          'Choose Export Type (Players, Sessions, Waitlist, Tournaments, Analytics, Or Promotions)',
          'Select Date Range And Format (CSV Or JSON)',
          'Click "Generate Export" And Download Immediately Once Completed',
        ],
        note: 'Club Commander Exports In CSV And JSON Formats, Plus One-Click Hendon Mob CSV For Completed Tournaments.',
      },
    ],
  },
  {
    id: 'promotions',
    title: 'Promotions & High Hands',
    icon: Trophy,
    action: { label: 'Open Promotions', href: '/commander/promotions' },
    content: [
      {
        title: 'Creating High Hands & Promotions',
        steps: [
          'Open Promotions At /commander/promotions Or High Hands At /commander/high-hands',
          'Create A New High Hand, Splash Pot, Bad Beat, Or Happy Hour Promotion',
          'Configure Qualifying Games, Minimum Hand, Prize Payouts, And Active Schedule',
          'Verify Winners With A Second Staff Member And Display Live On TV Boards At /commander/displays/promotions',
        ],
      },
    ],
  },
  {
    id: 'tournaments',
    title: 'Tournament Management',
    icon: Trophy,
    action: { label: 'Open Tournaments', href: '/commander/tournaments' },
    content: [
      {
        title: 'Creating & Running Tournaments',
        steps: [
          'Open Tournaments At /commander/tournaments And Click "Create Tournament"',
          'Configure Buy-In, House Fee, Starting Chips, Blind Levels, And Breaks',
          'Launch The Tournament Director Console For Live Clock, Seating, Rebuys, And Payouts',
          'Project The Live Clock On Room TVs Via Displays At /commander/displays',
        ],
      },
      {
        title: 'Unified Sit Player Scanner & Free-Roll Walk-Up Policy',
        steps: [
          'Pair Table Tablets Under Table Tablets (/commander/table-tablets) Or Print A Bulk 15-Minute Pairing QR Wall Sheet For Rapid Multi-Table Deployment',
          'On Cash And Tournament Tables, Dealers Use The Single Unified Sit Player Scanner (Camera QR, Web NFC, USB Wedge, Or Manual Entry) With Rapid-Seat Auto-Advance Between Open Seats',
          'Configure The Free-Roll $0 Walk-Up Policy Under Settings (/commander/settings) To Decide Whether Mounted Tablets May Walk-Up Register $0 Free-Roll Entrants Without A Manager PIN',
          'All Scan-Ins Enforce Venue Isolation, Seat Collision Guards, And Self-Exclusion Checks Before Seating',
        ],
        tip: 'Use Rapid Seat Mode During Opening Flights And Late Registration To Seat A Full Nine-Handed Table Without Closing The Scanner.',
      },
      {
        title: 'Roster Verification, Move Orders, Runner Tickets & Break Chip Counts',
        steps: [
          'Auto-Seated Cage Entries Appear On Assigned Table And Dealer Tablets As Pending Verify Until Confirmed Individually Or In Batch Via Verify Roster (Verify All Present Or Mark Absent As Blinded Off)',
          'Cross-Table Balancing And Table Breaks Display Move Order Banners On Source Tables With Printable Move Slips And Incoming Move Arrival Badges With One-Tap Verify On Destination Tables',
          'Enable In-Seat Rebuy And Add-On Runner Tickets From Table Tablets To Dispatch Chip Runners And Track Bounty Knockouts Automatically On Bust-Out',
          'Dealers Record Break Chip Counts Using The Touch Keypad Stepper (With K And 000 Multipliers) While Floor Staff Inspect Recent Table Actions Inside The Staff-PIN Table Audit Drawer',
          'Waitlist And Must-Move Seat Holds Appear On Cash Table Tablets With Arrived And Release Actions Alongside Dealer Badge Push-In And Table Handoff Strips',
        ],
        note: 'Pending Verify And Offline Queued Verifications Sync Automatically With Idempotency Keys So Dual-Operator Taps Never Duplicate Entries Or Lose Unverified Alerts.',
      },
    ],
  },
  {
    id: 'comps-rewards',
    title: 'Comps & Time Billing',
    icon: DollarSign,
    action: { label: 'Open Comps', href: '/commander/comps' },
    content: [
      {
        title: 'Configuring Time Rates, Bulk Packages & Comps',
        steps: [
          'Open Settings At /commander/settings > Time Billing & Comps',
          'Select Venue Type (Texas For Prepaid Time Billing, Charity For No Time Billing)',
          'Set Hourly Time Rate, Auto-Comp Rate, And Optional Per-Game Rate Overrides',
          'Add Discounted Bulk Time Packages For Regular Players',
          'Issue And Redeem Player Comps From Comps At /commander/comps Or Cashier At /commander/cashier',
        ],
      },
    ],
  },
  {
    id: 'security-compliance',
    title: 'Security, Admin & Compliance',
    icon: Shield,
    action: { label: 'Open Admin', href: '/commander/admin' },
    content: [
      {
        title: 'Multi-Venue Admin & Audit Logs',
        steps: [
          'Open Admin At /commander/admin And Unlock With Your Owner Or Platform Admin PIN',
          'Filter Audit Logs By Category, Search Keyword, Venue, And Date Range',
          'Click "Export Filtered CSV" To Save Compliance Logs',
          'Use "Lock Admin" In The Top Bar Whenever Leaving A Shared Workstation',
        ],
      },
      {
        title: 'Scoped API Keys',
        steps: [
          'Go To Admin At /commander/admin > Settings > Manage API Keys',
          'Select The Target Venue, Enter Key Name, Rate Limit, Optional Expiration Date, And Scoped Permissions',
          'Copy The Generated Key Immediately - Only The SHA-256 Hash Is Stored Server-Side',
          'Revoke Any Compromised Or Unused Key Instantly',
        ],
      },
      {
        title: 'Responsible Gaming',
        steps: [
          'Open Responsible Gaming At /commander/responsible-gaming To Manage Self-Exclusions And Cooling-Off Periods',
          'Active Exclusions Automatically Block Check-In And Seating Across Your Venue',
        ],
      },
    ],
  },
  {
    id: 'displays-diagnostics',
    title: 'Displays, Kiosks & System Health',
    icon: Key,
    action: { label: 'Open System Info', href: '/commander/system-info' },
    content: [
      {
        title: 'Displays, Tablets, Telemetry & Pairing QR Wall Sheets',
        steps: [
          'Manage Lobby Waitlist, Open Tables, And High Hand Screens At /commander/displays And Monitor Paired Table Tablets At /commander/table-tablets',
          'Inspect Live Battery Percentage, Charging Status, Sync Mode (Live, Polling, Or Offline), And Camera Permission Telemetry For Every Table Tablet On The Fleet Console',
          'Generate A Printable 15-Minute Pairing QR Wall Sheet From Table Tablets To Pair Or Re-Pair Multiple Floor Tablets In Minutes, Or Instantly Revoke A Lost Tablet Credential',
          'Set Default Tablet Language (EN / ES), Idle Dim Timer, Unverified Alert Minutes, Kiosk Exit PIN, And Free-Roll Walk-Up Policy Under Settings At /commander/settings',
          'Use Install Guide At /commander/install For Per-Station Tablet QR Codes And Full-Screen PWA Setup',
        ],
      },
      {
        title: 'Monitoring Live System Health',
        steps: [
          'Open System Information At /commander/system-info To Inspect Version, Commit SHA, And Database Latency',
          'Verify Live Supabase Realtime WebSocket RTT, Display Fleet Heartbeats, And Print Queue Status',
          'Click "Copy Support Diagnostics" To Share A Redacted JSON Bundle With Smarter.Poker Support',
        ],
      },
    ],
  },
];

export default function ManagerGuidePage() {
  useEffect(() => { busEmit.sessionStart('commander-docs-manager-guide'); }, []);
  const [activeSection, setActiveSection] = useState('venue-setup');
  const [searchTerm, setSearchTerm] = useState('');

  const query = searchTerm.trim().toLowerCase();
  const filteredSections = query
    ? GUIDE_SECTIONS.filter(
        (section) =>
          section.title.toLowerCase().includes(query) ||
          section.content.some(
            (item) =>
              item.title.toLowerCase().includes(query) ||
              item.steps.some((step) => step.toLowerCase().includes(query))
          )
      )
    : GUIDE_SECTIONS;

  // Auto-select first matching section when searching so main panel never stays stale
  const displayedSection =
    filteredSections.find((s) => s.id === activeSection) || filteredSections[0] || null;
  const currentIndex = displayedSection
    ? filteredSections.findIndex((s) => s.id === displayedSection.id)
    : -1;

  return (
    <CommanderLayout title="Manager Admin Guide" backHref="/commander/docs">
      <SEOHead
        title="Commander - Manager Guide"
        description="Club Commander Poker Room Management Tool."
        noindex={true}
      />

      <div className="cmd-page min-h-screen font-sans">
        <div className="max-w-6xl mx-auto px-4 py-6">
          {/* Top Search & Print Toolbar (no duplicate sticky header) */}
          <div className="flex flex-wrap items-center justify-between gap-3 mb-6 print:hidden">
            <div className="relative flex-1 min-w-[220px] max-w-md">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#BDD0E2]" />
              <input
                type="text"
                placeholder="Search Manager Guide..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="cmd-input w-full pl-10 h-10 text-sm"
              />
            </div>
            <SatinButton variant="secondary"
              type="button"
              onClick={() => window.print()}
              className="px-4 py-2 rounded-lg hover:bg-[#1B3753] border border-[#445E77] text-xs font-semibold text-[#F2F7FF] flex items-center gap-2"
            >
              <Printer className="w-4 h-4 text-[#F2F7FF]" />
              Print Manager Guide
            </SatinButton>
          </div>

          <div className="flex flex-col md:flex-row gap-6">
            {/* Responsive Sidebar / TOC */}
            <nav className="w-full md:w-64 flex-shrink-0 print:hidden">
              <div className="cmd-panel p-4 md:sticky md:top-20">
                <h2 className="font-semibold text-white mb-3 text-sm">Contents</h2>
                {filteredSections.length === 0 ? (
                  <p className="text-xs text-[#9FB3C8]">No Matching Sections</p>
                ) : (
                  <ul className="space-y-1">
                    {filteredSections.map((section) => {
                      const Icon = section.icon;
                      const isActive = displayedSection?.id === section.id;
                      return (
                        <li key={section.id}>
                          <SatinButton variant={isActive ? 'primary' : 'secondary'}
                            type="button"
                            onClick={() => setActiveSection(section.id)}
                            className={`w-full flex items-center gap-3 px-3 py-2 rounded-lg text-left transition-colors ${
                              isActive
                                ? 'text-[#F2F7FF] font-medium'
                                : 'text-[#BDD0E2] hover:text-white hover:bg-[#132A42]'
                            }`}
                          >
                            <Icon className="w-4 h-4 shrink-0" />
                            <span className="text-sm">{section.title}</span>
                          </SatinButton>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </nav>

            {/* Main Content */}
            <main className="flex-1 min-w-0">
              {!displayedSection ? (
                <div className="cmd-panel p-8 text-center space-y-3">
                  <p className="text-[#BDD0E2]">No Guide Sections Match &quot;{searchTerm}&quot;.</p>
                  <button
                    type="button"
                    onClick={() => setSearchTerm('')}
                    className="cmd-btn cmd-btn-primary text-sm"
                  >
                    Clear Search
                  </button>
                </div>
              ) : (
                <div className="cmd-panel p-6">
                  <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
                    <div className="flex items-center gap-3">
                      {(() => {
                        const Icon = displayedSection.icon;
                        return (
                          <div className="w-10 h-10 bg-[#0C55C0]/15 rounded-lg flex items-center justify-center">
                            <Icon className="w-5 h-5 text-[#F2F7FF]" />
                          </div>
                        );
                      })()}
                      <h2 className="text-2xl font-bold text-white">{displayedSection.title}</h2>
                    </div>
                    {displayedSection.action && (
                      <Link
                        href={displayedSection.action.href}
                        className="px-3.5 py-2 rounded-lg bg-[#0C55C0] hover:bg-[#0A4AA8] text-white text-xs font-semibold inline-flex items-center gap-1.5 print:hidden"
                      >
                        {displayedSection.action.label}
                        <ArrowRight className="w-3.5 h-3.5" />
                      </Link>
                    )}
                  </div>

                  <div className="space-y-8">
                    {displayedSection.content.map((item, idx) => (
                      <div key={idx} className="border-b border-[#445E77] pb-6 last:border-0">
                        <h3 className="text-lg font-semibold text-white mb-4">{item.title}</h3>
                        <ol className="space-y-3 mb-4">
                          {item.steps.map((step, stepIdx) => (
                            <li key={stepIdx} className="flex items-start gap-3">
                              <span className="flex-shrink-0 w-6 h-6 bg-[#132A42] rounded-full flex items-center justify-center text-xs text-white font-medium">
                                {stepIdx + 1}
                              </span>
                              <span className="text-[#A9BDD1] text-sm pt-0.5">{step}</span>
                            </li>
                          ))}
                        </ol>
                        {item.note && (
                          <div className="flex items-start gap-2 p-3 bg-[#0C55C0]/10 border border-[#1054AE]/30 rounded-lg mt-4">
                            <AlertTriangle className="w-5 h-5 text-[#F2F7FF] flex-shrink-0 mt-0.5" />
                            <p className="text-sm text-[#F2F7FF]">{item.note}</p>
                          </div>
                        )}
                        {item.tip && (
                          <div className="flex items-start gap-2 p-3 bg-[#1054AE]/10 border border-[#1054AE]/30 rounded-lg mt-4">
                            <AlertTriangle className="w-5 h-5 text-[#F2F7FF] flex-shrink-0 mt-0.5" />
                            <p className="text-sm text-[#F2F7FF]">{item.tip}</p>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>

                  {/* Prev / Next Navigation */}
                  <div className="flex items-center justify-between mt-8 pt-6 border-t border-[#445E77] print:hidden">
                    {currentIndex > 0 ? (
                      <button
                        type="button"
                        onClick={() => setActiveSection(filteredSections[currentIndex - 1].id)}
                        className="flex items-center gap-2 min-h-[44px] text-sm text-[#BDD0E2] hover:text-white transition-colors"
                      >
                        <ChevronLeft className="w-4 h-4" />
                        <span>{filteredSections[currentIndex - 1].title}</span>
                      </button>
                    ) : (
                      <div />
                    )}

                    {currentIndex >= 0 && currentIndex < filteredSections.length - 1 ? (
                      <button
                        type="button"
                        onClick={() => setActiveSection(filteredSections[currentIndex + 1].id)}
                        className="flex items-center gap-2 min-h-[44px] text-sm text-[#F2F7FF] hover:text-white transition-colors"
                      >
                        <span>{filteredSections[currentIndex + 1].title}</span>
                        <ChevronRight className="w-4 h-4" />
                      </button>
                    ) : (
                      <div />
                    )}
                  </div>
                </div>
              )}
            </main>
          </div>
        </div>
      </div>
    </CommanderLayout>
  );
}
