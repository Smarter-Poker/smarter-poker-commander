/**
 * Staff Training Guide
 * /commander/docs/staff-guide
 *
 * Wave 5E fixes & upgrades:
 *  - Fixed broken emerald Tailwind utility class on Tip banner
 *  - Updated Getting Started to match live Email/SSO + Staff Quick-PIN login & Dashboard Card navigation
 *  - Responsive flex-col md:flex-row layout, working search with auto-select + empty state, backHref="/commander/docs"
 *  - Role filter pills (All, Brush, Floor, Dealer, Cashier) + deep route links + Printable Shift Cheat Sheet
 */
import { useState, useEffect } from 'react';
import Link from 'next/link';
import SEOHead from '../../../src/components/seo/SEOHead';
import {
  ChevronLeft, ChevronRight, Users, Bell, Table, Trophy, Shield,
  HelpCircle, CheckCircle, AlertCircle, Play, Search, Printer, ArrowRight,
} from 'lucide-react';
import CommanderLayout from '../../../src/components/commander/shared/CommanderLayout';
import { busEmit } from '../../../src/engine/EventBus';
import { SatinButton } from '../../../src/components/commander/shared/Satin';

const ROLE_FILTERS = ['All', 'Brush', 'Floor', 'Dealer', 'Cashier'];

const GUIDE_SECTIONS = [
  {
    id: 'getting-started',
    title: 'Getting Started',
    roles: ['All', 'Brush', 'Floor', 'Dealer', 'Cashier'],
    action: { label: 'Open Dashboard', href: '/commander/dashboard' },
    icon: Play,
    content: [
      {
        title: 'Signing In (Owner/Staff Account Or Quick-PIN)',
        steps: [
          'Navigate To /commander/login On Your Desk Computer Or Floor Tablet',
          'For Personal Accounts: Sign In With Email & Password, Google, Or "Continue As Smarter.Poker"',
          'For Shared Floor Tablets: Tap "Staff Quick-PIN Login" At The Bottom And Enter Your Venue ID And 4-6 Digit Staff PIN',
          'Forgot Your Password? Tap "Forgot Password" On The Login Screen To Receive A Reset Link',
        ],
        note: 'Staff PINs Are Assigned By Your Manager Under /commander/staff. Contact Them If You Need A PIN Reset.',
      },
      {
        title: 'Dashboard Cards & Navigation',
        steps: [
          'Commander Uses Six Main Dashboard Cards (Floor, Waitlist, Tournaments, Staff, Displays, Reports)',
          'Use The Top Menu Or Quick-Switch Club Selector To Jump Directly To Any Operational Screen',
          'Tap The Painted "?" Icon In The Upper Right Of Any Page To Open Built-In Help And Walkthroughs',
        ],
      },
    ],
  },
  {
    id: 'waitlist-management',
    title: 'Waitlist Management',
    roles: ['All', 'Brush', 'Floor'],
    action: { label: 'Open Waitlist Desk', href: '/commander/waitlist/desk' },
    icon: Users,
    content: [
      {
        title: 'Adding A Walk-In Player',
        steps: [
          'Open Waitlist Desk At /commander/waitlist/desk And Click "Add Walk-In"',
          'Enter The Player Name And Phone Number (Required For SMS Seat Calls)',
          'Select One Or More Game Types And Stakes (NLH, PLO, 1/3, 2/5)',
          'Click "Add To Waitlist" - App And Kiosk Signups Appear Automatically',
        ],
        note: 'Players With Smarter.Poker Accounts Can Join From Their Phone Or Self-Service Check-In Kiosk At /commander/kiosk.',
      },
      {
        title: 'Calling, Seating & Passing Players',
        steps: [
          'Click "Call" Next To The Next Eligible Player To Trigger SMS / Push Seat Alert',
          'When The Player Arrives, Click "Seat" And Pick The Open Table & Seat Number',
          'If A Player Misses The Call Timeout Window, Click "Pass" To Move Down Or Remove',
        ],
        tip: 'SMS Alerts Send To The Phone Number On File. Verify It With The Player At Sign-In.',
      },
    ],
  },
  {
    id: 'game-operations',
    title: 'Floor & Game Operations',
    roles: ['All', 'Floor', 'Dealer'],
    action: { label: 'Open Floor Map', href: '/commander/floor' },
    icon: Table,
    content: [
      {
        title: 'Needs Attention: Where To Go First',
        steps: [
          'Open The Tables & Floor Card On The Dashboard: Needs Attention Lists Only What Needs A Person Now',
          'Urgent Unclaimed Calls, Tables With No Dealer, Dealers Due A Push (30 Minutes Down), Must-Move Seats, Overdue Seat Holds And Meal Breaks, Overdue Chip Fills, Offline Or Low-Battery (< 15% Unplugged) Tablets, Open Table Maintenance Issues And Clocks Left Running',
          'Use One-Tap Inline Actions (Claim Call, Advance Push, Extend 15 Min, Pick Up Seat, Open Transfer) Directly From Alert Rows Or Tap A Row To Land On The Exact Table, Call Or Seat',
          'If A Line Says Unavailable, That Feed Could Not Be Read: Tap Retry. Unavailable Never Means Zero',
        ],
        tip: 'A Screen That Cannot Refresh Keeps Its Last Data And Shows "Not Updated Since" With The Time. If A Write Drops Mid-Action On Weak Wi-Fi, The Reconnect Recovery Banner Automatically Confirms Whether Your Action Landed When Connectivity Returns.',
      },
      {
        title: 'Opening Games, Presets, Maintenance And The Floor Map',
        steps: [
          'Open Cash Game Includes Quick-Open Presets And Recently Opened Games For One-Tap Setup. An Unavailable Table Shows Its Reason Beside It',
          'When A Game And Stakes Has A Long Waiting List, Tables And Open Cash Game Suggest Opening Another Table With One-Tap Waitlist Prefill And Optional Auto-Notify Of Top Waiting Players',
          'Tap Any Open Seat On The Floor Map Or Fill Open Seat On Tables To Call Or Seat The Next Matching Waitlist Player Directly, Or Use Cash Table Balance Suggestions To Even Out Tables',
          'Log Hardware Issues (Shuffler Jam, Felt Damage, Tablet Mount, Power / USB) Through Maintenance Log On Tables So The Next Shift Never Opens A Broken Table',
          'On The Floor Map Each Seat State Has Its Own Shape And Letter: S Seated, O Open, H Held, B Break, ! Expired Or Alert, ? Unconfirmed',
          'Use Pinch-To-Zoom, Room Landmarks (Cage, Brush Desk, Entrance, Stage, Bar), Named Pit Zones, Multi-Select Align And Distribute, Multi-Step Undo/Redo, Saved Layout Templates And Print Pit Sheet (Cached Offline)',
          'Press Cmd+K Or Ctrl+K On Any Floor Console To Open Quick Floor Jump, Open Pit Boss Wallboard (With TV Display Density And Urgent Visual Flash) Or Inspect Room-Wide Floor Audit Logs',
        ],
      },
      {
        title: 'Must-Move Games And Table-Change Requests',
        steps: [
          'Tables And Floor Map Link Straight To Must-Move And The Room-Wide Table-Change Queue',
          'Review Whole Chain Lists Every Player Move In Order Before Anyone Moves. Reorder Multi-Feeder Chains With Move Up And Move Down',
          'Tap Notify Player To Alert The Moving Player (Optional SMS) And Start A Live Grace Countdown Before Flagging A Stalled Move',
          'Track Seated Players Requesting A Move Between Tables Of The Same Stakes Under Table-Change Requests And Tap Move Seat To Pick An Open Destination Seat And Transfer The Player And Live Time Session Atomically',
          'If A Seat Or Player Changed While You Were Reviewing, Nothing Moves: The Page Shows What Changed And Rebuilds The Preview',
        ],
      },
      {
        title: 'Dealer Rotation, Break Queue And Table Tablets',
        steps: [
          'Clock In At Shift Start On Time Clock At /commander/time-clock. Open Room Wizard Checks Clocked-In Certified Dealers Before Launching Presets',
          'Advance Entire String Checks Dealer Game Certifications Before Pushing And Highlights Any Mismatch With A One-Tap Swap To Certified Dealer Action. Push String Cards Display Each Dealer\'s Downs Today And Time Since Last Break',
          'Use Atomic Swap Dealers To Exchange Two Active Tables, Atomic Undo Last Push Within 5 Minutes, And Enable The 30-Min Audio Chime',
          'Use The Break Queue & Relief Planner To Track Consecutive Downs Worked And Switch Between Cash, Tournament And Combined Dealer Pools',
          'Table Tablets Shows Each Table\'s Paired Tablet, Live Battery Level, Online Status, Sync Mode Telemetry, Last Check-In, Remote Ping (Flashes Identify This Tablet On The Table), Silent Floor-To-Table Directives With Dealer Got It Acknowledge, Single-Tablet Revoke Recovery And The 10-Second Test Floor Readiness Diagnostic',
          'Scan A Dealer Badge At Any Mounted Table Tablet For Instant Dealer Push-In With A Live Table Handoff Strip Showing Outgoing And Incoming Dealer Coverage',
          'Waitlist And Must-Move Seat Holds Surface Directly On Cash Table Tablets With One-Tap Arrived Seating Or Hold Release Controls',
          'Dealer Tablets Keep Screen Wake Lock Active Mid-Down, Show A Live Connection And Offline Queue Pill (Live, Polling, Or Offline With Queued Count), Switch Languages Instantly With The EN / ES Toggle, And Provide A Staff-PIN Table Audit Drawer For The Last 25 Table Events',
        ],
      },
    ],
  },
  {
    id: 'cashier-time',
    title: 'Cashier, Time Billing & Comps',
    roles: ['All', 'Cashier', 'Floor'],
    action: { label: 'Open Cashier', href: '/commander/cashier' },
    icon: Shield,
    content: [
      {
        title: 'Time Billing & Bulk Packages',
        steps: [
          'Open Time Billing At /commander/time-billing Or Cashier At /commander/cashier',
          'Add Prepaid Hours Or Sell Discounted Bulk Time Packages Configured In Settings',
          'Auto-Comps Accrue Automatically Based On Active Seated Play Time',
          'Complete Shift Handoff At /commander/shift-handoff: Open Floor Work Lists Unresolved Calls, Dealers Due Relief And Pending Moves, Each Linked To The Action That Clears It',
          'Close Day At /commander/close-day Shows Still Open Before Close: Required Items Must Be Cleared, Review Items Are For Your Attention',
        ],
      },
    ],
  },
  {
    id: 'notifications',
    title: 'Notifications',
    roles: ['All', 'Brush', 'Floor'],
    action: { label: 'Open Floor Calls', href: '/commander/floor-calls' },
    icon: Bell,
    content: [
      {
        title: 'Seat Calls & Floor Call Dispatch',
        steps: [
          'Automatic Seat Alerts Fire When You Click "Call" On Waitlist Desk',
          'Monitor Incoming Table Floor Calls (Chip Runner, Brush, Cage, Security) At /commander/floor-calls With Sub-Second Sync, Loud-Room Visual Edge Flash Plus Opt-In Audio Chime, Per-Runner Dispatch And Workload Tracking, And Cage Chip Fill Handoff Tracking (Requested To Delivered)',
          'Tap Get Phone Alerts On Floor Calls To Receive Urgent Call Pushes And Set Personal Quiet Hours Or Mute A Venue',
          'Claim A Call Before Walking To The Table So Nobody Else Is Sent. A Resolved Call Can Be Undone From The Same Screen For A Short Time',
          'If A Player Did Not Receive An SMS, Verify Their Phone Number Format And Opt-In Status',
        ],
      },
    ],
  },
  {
    id: 'tournaments',
    title: 'Tournament Support',
    roles: ['All', 'Floor', 'Dealer', 'Cashier'],
    action: { label: 'Open Tournaments', href: '/commander/tournaments' },
    icon: Trophy,
    content: [
      {
        title: 'Registration, Seating & Payouts',
        steps: [
          'Register Walk-Ins And Collect Buy-Ins Inside The Active Tournament Console',
          'Generate Random Table/Seat Assignments And Project The Live Clock To TV Displays',
          'Record Rebuys, Add-Ons, Eliminations, And Final Payouts (W-2G Thresholds Flag Automatically)',
        ],
      },
      {
        title: 'Unified Sit Player Scanner & Rapid-Seat Mode',
        steps: [
          'Tap Sit Player Or Any Open Seat On A Cash Or Tournament Table Tablet To Open The Unified QR, NFC, And USB Wedge Scanner',
          'Scan A Member QR Card Using The Tablet Camera, Web NFC Tap, USB Barcode Wedge, Or Manual Card Entry',
          'Toggle Rapid Seat Mode Inside Sit Player To Keep The Scanner Open And Auto-Advance Through Open Seats During Opening Rush Or Late Registration',
          'Cash Tables Seat The Player And Start Their Live Time Session In One Scan While Tournament Tables Register, Seat, And Activate The Player With Starting Chips',
        ],
        tip: 'Scanning A Player QR Code Directly At A Tournament Table Activates And Verifies Their Seat Immediately.',
      },
      {
        title: 'Batch Roster Verification, Move Orders & Break Chip Counts',
        steps: [
          'Register Players At Cashier (/commander/cashier) Or Tournament Registration To Auto-Assign Their Table And Seat As Pending Verify On The Assigned Table Tablet',
          'Tap Verify On Any Pending Verify Seat, Or Open Verify Roster To Check Off Present Players With Verify All Present And Flag No-Shows As Blinded Off',
          'Cross-Table Player Moves Display A Live Move Order Banner On The Source Table (With Printable Move Slips) And An Incoming Move Badge With One-Tap Verify On The Destination Table',
          'Submit In-Seat Rebuy Or Add-On Runner Tickets Directly From A Tournament Seat And Record Bounty Knockouts During Elimination',
          'At Scheduled Breaks, Open Break Chip Count On The Dealer Tablet To Step Through Seats 1 To 9 Using The Touch Keypad (Including K And 000 Shortcuts) With Live Table Chip Totals',
        ],
        note: 'Offline Dealer Verifications Queue Automatically With Syncing Status And Replay In Order With Idempotency Protection As Soon As Connectivity Returns.',
      },
    ],
  },
  {
    id: 'promotions',
    title: 'High Hands & Promotions',
    roles: ['All', 'Floor', 'Dealer'],
    action: { label: 'Open High Hands', href: '/commander/high-hands' },
    icon: Shield,
    content: [
      {
        title: 'Recording & Verifying High Hands',
        steps: [
          'Open High Hands At /commander/high-hands And Select The Active Promotion Period',
          'Enter Player Name, Table Number, Hole Cards, Board Cards, And Prize Amount',
          'Have A Second Floor Staff Member Verify Both Hole Cards And Board Before Submitting',
        ],
        note: 'Verified High Hand Leaders Update Automatically On All Connected Promotion TV Displays.',
      },
    ],
  },
  {
    id: 'troubleshooting',
    title: 'Common Floor Issues',
    roles: ['All', 'Brush', 'Floor', 'Dealer', 'Cashier'],
    action: { label: 'Open Troubleshooting', href: '/commander/docs/troubleshooting' },
    icon: HelpCircle,
    content: [
      {
        title: 'Quick Floor Recovery',
        steps: [
          'Screen Looks Stale? Refresh The Browser Or Check Live WebSocket Status On /commander/system-info',
          'Player Cannot Sign In? Have Them Use "Forgot Password" On /commander/login Or Add Them As A Walk-In',
          'Terminal Timed Out? Re-Enter Your 4-6 Digit Staff PIN (PIN Terminals Stay Signed In For 12 Hours)',
        ],
      },
    ],
  },
];

export default function StaffGuidePage() {
  useEffect(() => { busEmit.sessionStart('commander-docs-staff-guide'); }, []);
  const [activeSection, setActiveSection] = useState('getting-started');
  const [roleFilter, setRoleFilter] = useState('All');
  const [searchTerm, setSearchTerm] = useState('');

  const query = searchTerm.trim().toLowerCase();
  const filteredSections = GUIDE_SECTIONS.filter((section) => {
    const matchesRole = roleFilter === 'All' || section.roles.includes(roleFilter);
    if (!matchesRole) return false;
    if (!query) return true;
    return (
      section.title.toLowerCase().includes(query) ||
      section.content.some(
        (item) =>
          item.title.toLowerCase().includes(query) ||
          item.steps.some((step) => step.toLowerCase().includes(query))
      )
    );
  });

  const displayedSection =
    filteredSections.find((s) => s.id === activeSection) || filteredSections[0] || null;
  const currentIndex = displayedSection
    ? filteredSections.findIndex((s) => s.id === displayedSection.id)
    : -1;

  return (
    <CommanderLayout title="Staff Training Guide" backHref="/commander/docs">
      <SEOHead
        title="Commander - Staff Guide"
        description="Club Commander Poker Room Management Tool."
        noindex={true}
      />

      <div className="cmd-page min-h-screen font-sans">
        <div className="max-w-6xl mx-auto px-4 py-6">
          {/* Role Filter Pills + Search + Print Cheat Sheet */}
          <div className="flex flex-wrap items-center justify-between gap-3 mb-6 print:hidden">
            <div className="flex flex-wrap gap-1.5">
              {ROLE_FILTERS.map((role) => (
                <SatinButton variant={roleFilter === role ? 'primary' : 'secondary'}
                  type="button"
                  key={role}
                  onClick={() => setRoleFilter(role)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                    roleFilter === role
                      ? 'text-white'
                      : 'text-[#BDD0E2] hover:text-white'
                  }`}
                >
                  {role}
                </SatinButton>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto justify-end">
              <div className="relative w-full sm:w-64">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#BDD0E2]" />
                <input
                  type="text"
                  aria-label="Search Staff Guide"
                  placeholder="Search Staff Guide..."
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="cmd-input w-full pl-10 h-9 text-sm"
                />
              </div>
              <SatinButton variant="secondary"
                type="button"
                onClick={() => window.print()}
                className="px-3.5 py-2 rounded-lg hover:bg-[#1B3753] border border-[#445E77] text-xs font-semibold text-[#F2F7FF] flex items-center gap-1.5"
              >
                <Printer className="w-4 h-4 text-[#F2F7FF]" />
                Print Shift Cheat Sheet
              </SatinButton>
            </div>
          </div>

          <div className="flex flex-col md:flex-row gap-6">
            {/* Responsive Sidebar Navigation */}
            <nav className="w-full md:w-64 flex-shrink-0 print:hidden">
              <div className="cmd-panel p-4 md:sticky md:top-20">
                <h2 className="font-semibold text-white mb-3 text-sm">Contents</h2>
                {filteredSections.length === 0 ? (
                  <p className="text-xs text-[#9FB3C8]">No Matching Topics</p>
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
                  <p className="text-[#BDD0E2]">No Staff Guide Topics Match Your Filter.</p>
                  <button
                    type="button"
                    onClick={() => {
                      setSearchTerm('');
                      setRoleFilter('All');
                    }}
                    className="cmd-btn cmd-btn-primary text-sm"
                  >
                    Clear Filters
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
                          <div className="flex items-start gap-2 p-3 bg-[#0C55C0]/10 border border-[#1054AE]/30 rounded-lg">
                            <AlertCircle className="w-5 h-5 text-[#F2F7FF] flex-shrink-0 mt-0.5" />
                            <p className="text-sm text-[#F2F7FF]">{item.note}</p>
                          </div>
                        )}

                        {item.tip && (
                          <div className="flex items-start gap-2 p-3 bg-[#1054AE]/10 border border-[#1054AE]/30 rounded-lg mt-3">
                            <CheckCircle className="w-5 h-5 text-[#F2F7FF] flex-shrink-0 mt-0.5" />
                            <p className="text-sm text-[#F2F7FF]">{item.tip}</p>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>

                  {/* Navigation */}
                  <div className="flex items-center justify-between mt-8 pt-6 border-t border-[#445E77] print:hidden">
                    {currentIndex > 0 ? (
                      <button
                        type="button"
                        onClick={() => setActiveSection(filteredSections[currentIndex - 1].id)}
                        className="min-h-11 flex items-center gap-2 text-sm text-[#BDD0E2] hover:text-white transition-colors"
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
                        className="min-h-11 flex items-center gap-2 text-sm text-[#F2F7FF] hover:text-white transition-colors"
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
