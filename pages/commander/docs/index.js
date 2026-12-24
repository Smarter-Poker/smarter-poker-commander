/**
 * Documentation Index
 * /commander/docs
 *
 * Wave 5E upgrades:
 *  - Unified Cross-Guide Search bar searching topics across Staff Guide, Manager Guide & Troubleshooting
 *  - In-app Operations Quick Links (/commander/system-info, /commander/downloads, /commander/install)
 *    alongside Status Page & Contact Support
 *  - Interactive Role-Based Quick-Start Checklists (Owner, Floor, Brush, Dealer, Cashier)
 *  - Removed unused FileText import & normalized Title Case
 */
import { useState, useEffect, useMemo } from 'react';
import SEOHead from '../../../src/components/seo/SEOHead';
import Link from 'next/link';
import CommanderLayout from '../../../src/components/commander/shared/CommanderLayout';
import {
  Users, Settings, HelpCircle, AlertTriangle, ExternalLink, Search,
  Server, Download, Tablet, CheckCircle2, ArrowRight,
} from 'lucide-react';
import { busEmit } from '../../../src/engine/EventBus';
import { SatinButton } from '../../../src/components/commander/shared/Satin';

const DOCUMENTATION = [
  {
    id: 'staff-guide',
    title: 'Staff Training Guide',
    description: 'Learn How To Manage Waitlists, Seat Players, Handle Notifications, And Support Tournaments As Floor Staff.',
    icon: Users,
    href: '/commander/docs/staff-guide',
    audience: 'Floor Staff, Brush',
    sections: ['Getting Started', 'Waitlist Management', 'Game Operations', 'Notifications', 'Tournament Support', 'Promotions'],
  },
  {
    id: 'manager-guide',
    title: 'Manager Admin Guide',
    description: 'Configure Your Venue, Manage Staff, Set Up Promotions, And Access Analytics And Reports.',
    icon: Settings,
    href: '/commander/docs/manager-guide',
    audience: 'Managers, Owners',
    sections: ['Venue Setup', 'Staff Management', 'Analytics', 'Promotions', 'Tournaments', 'Security'],
  },
  {
    id: 'faq',
    title: 'Player FAQ',
    description: 'Answers To Common Questions About Using Club Commander As A Player.',
    icon: HelpCircle,
    href: '/hub/commander/faq',
    audience: 'Players',
    sections: ['Waitlist', 'Notifications', 'Tournaments', 'Home Games', 'Rewards', 'Account'],
  },
  {
    id: 'troubleshooting',
    title: 'Troubleshooting Guide',
    description: 'Diagnose And Resolve Common Technical Issues With Step-By-Step Solutions.',
    icon: AlertTriangle,
    href: '/commander/docs/troubleshooting',
    audience: 'All Staff',
    sections: ['Connectivity', 'Notifications', 'Authentication', 'Data Issues', 'Devices', 'Tournaments'],
  },
];

const CROSS_GUIDE_INDEX = [
  { guide: 'Staff Guide', title: 'Owner SSO & Staff Quick-PIN Login', href: '/commander/docs/staff-guide', keywords: 'login pin sso password forgot sign in' },
  { guide: 'Staff Guide', title: 'Adding Walk-Ins, Calling & Seating Players', href: '/commander/docs/staff-guide', keywords: 'waitlist walk-in call seat pass brush desk' },
  { guide: 'Staff Guide', title: 'Opening Games, Seat Locks & Must-Move', href: '/commander/docs/staff-guide', keywords: 'table game open close seats must-move floor' },
  { guide: 'Staff Guide', title: 'Recording & Verifying High Hands', href: '/commander/docs/staff-guide', keywords: 'high hand promotion jackpot winner' },
  { guide: 'Manager Guide', title: 'Venue Profile, Timezone & Rollover Hour', href: '/commander/docs/manager-guide', keywords: 'settings timezone business day rollover hard stop logo' },
  { guide: 'Manager Guide', title: 'Staff Roles, Permissions & Security Gate', href: '/commander/docs/manager-guide', keywords: 'staff pin owner manager permissions security gate' },
  { guide: 'Manager Guide', title: 'Data Exports (CSV, JSON & Hendon Mob)', href: '/commander/docs/manager-guide', keywords: 'export csv json hendon mob reports analytics' },
  { guide: 'Manager Guide', title: 'API Keys, Audit Logs & Multi-Venue Admin', href: '/commander/docs/manager-guide', keywords: 'api keys audit logs admin multi-venue' },
  { guide: 'Troubleshooting', title: 'Realtime WebSocket & Display Sync Issues', href: '/commander/docs/troubleshooting', keywords: 'websocket realtime offline display tv frozen clock' },
  { guide: 'Troubleshooting', title: 'Twilio SMS & Push Delivery Issues', href: '/commander/docs/troubleshooting', keywords: 'sms twilio push notification phone e164' },
  { guide: 'Troubleshooting', title: 'Session Expiry (24h Owner / 12h PIN / 30m Admin)', href: '/commander/docs/troubleshooting', keywords: 'session expired 401 token timeout pin logout' },
];

const QUICK_LINKS = [
  { label: 'System Information', href: '/commander/system-info', icon: Server, external: false },
  { label: 'Desktop Downloads', href: '/commander/downloads', icon: Download, external: false },
  { label: 'iPad & Android Install', href: '/commander/install', icon: Tablet, external: false },
  { label: 'Contact Support', href: 'mailto:support@smarter.poker', icon: ExternalLink, external: true },
];

const ROLE_CHECKLISTS = {
  owner: {
    label: 'Owner',
    items: [
      { text: 'Set Room Profile, Timezone, Business-Day Rollover, And Club Logo', href: '/commander/settings' },
      { text: 'Configure Physical Tables & Default Game Types / Stakes', href: '/commander/tables' },
      { text: 'Add Managers, Floor, Brush, And Dealers With Individual PINs', href: '/commander/staff' },
      { text: 'Verify Security Gate And Admin PIN Enrollment', href: '/commander/admin' },
    ],
  },
  floor: {
    label: 'Floor',
    items: [
      { text: 'Open Active Cash Games And Assign Dealers On The Floor Map', href: '/commander/floor' },
      { text: 'Monitor Floor Calls (Chip Runner, Cage, Security) And Must-Move Tables', href: '/commander/floor-calls' },
      { text: 'Verify High Hand Winners And Promotion Awards', href: '/commander/high-hands' },
      { text: 'Complete Shift Handoff Notes Before Clocking Out', href: '/commander/shift-handoff' },
    ],
  },
  brush: {
    label: 'Brush',
    items: [
      { text: 'Launch Waitlist Desk And Verify Player Check-In Kiosk Status', href: '/commander/waitlist/desk' },
      { text: 'Add Walk-In Players With Verified Phone Numbers For SMS Calls', href: '/commander/waitlist/desk' },
      { text: 'Call Next Player When Seats Open And Seat Or Pass Within Timeout', href: '/commander/waitlist/desk' },
      { text: 'Check Lobby TV Displays Match Active Tables', href: '/commander/displays' },
    ],
  },
  dealer: {
    label: 'Dealer',
    items: [
      { text: 'Clock In On The Time Clock At Shift Start', href: '/commander/time-clock' },
      { text: 'Check Current Table Assignment & Dealer Push Rotation', href: '/commander/dealers' },
      { text: 'Track Active Table Time Clocks And Seat Changes On Table Tablet', href: '/commander/table-tablets' },
    ],
  },
  cashier: {
    label: 'Cashier',
    items: [
      { text: 'Review Active Time-Billing Balances & Bulk Hour Packages', href: '/commander/time-billing' },
      { text: 'Process Buy-Ins, Cash-Outs, And Comp Redemptions', href: '/commander/cashier' },
      { text: 'Verify W-2G Tax Reporting Thresholds & Close-Day Summary', href: '/commander/close-day' },
    ],
  },
};

export default function DocumentationIndexPage() {
  useEffect(() => { busEmit.sessionStart('commander-docs-index'); }, []);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeRole, setActiveRole] = useState('owner');

  const searchResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];
    return CROSS_GUIDE_INDEX.filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        item.guide.toLowerCase().includes(q) ||
        item.keywords.includes(q)
    );
  }, [searchQuery]);

  const activeChecklist = ROLE_CHECKLISTS[activeRole] || ROLE_CHECKLISTS.owner;

  return (
    <CommanderLayout title="Documentation | Commander" backHref="/commander/dashboard">
      <SEOHead
        title="Commander - Documentation"
        description="Club Commander Documentation Hub."
        noindex={true}
      />

      <div className="cmd-page min-h-screen font-sans">
        <div className="max-w-5xl mx-auto px-4 py-8 space-y-10">
          {/* Hero + Cross-Guide Search */}
          <div className="text-center space-y-4">
            <h2 className="text-3xl font-bold text-white">Club Commander Documentation</h2>
            <p className="text-[#A9BDD1] max-w-2xl mx-auto">
              Everything You Need To Know About Running Club Commander. Search Across All Guides Or Select One Below.
            </p>
            <div className="max-w-xl mx-auto relative">
              <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-[#BDD0E2]" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                aria-label="Search All Guides"
                placeholder="Search All Guides"
                className="cmd-input w-full pl-10 h-11 text-sm"
              />
            </div>

            {searchQuery.trim() && (
              <div className="max-w-xl mx-auto text-left cmd-panel p-4 space-y-2">
                {searchResults.length === 0 ? (
                  <div className="flex items-center justify-between text-sm text-[#BDD0E2]">
                    <span>No Topics Matching &quot;{searchQuery}&quot;</span>
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      className="text-xs text-[#F2F7FF] hover:underline"
                    >
                      Clear Search
                    </button>
                  </div>
                ) : (
                  searchResults.map((item) => (
                    <Link
                      key={item.title}
                      href={item.href}
                      className="flex items-center justify-between gap-3 p-2.5 rounded-lg bg-[#132A42] hover:bg-[#1B3753] transition-colors"
                    >
                      <div>
                        <span className="text-xs text-[#F2F7FF] font-semibold block">{item.guide}</span>
                        <span className="text-sm text-white font-medium">{item.title}</span>
                      </div>
                      <ArrowRight className="w-4 h-4 text-[#BDD0E2] shrink-0" />
                    </Link>
                  ))
                )}
              </div>
            )}
          </div>

          {/* Documentation Cards */}
          <div className="grid md:grid-cols-2 gap-6">
            {DOCUMENTATION.map((doc) => {
              const Icon = doc.icon;
              return (
                <Link
                  key={doc.id}
                  href={doc.href}
                  className="cmd-panel p-6 hover:border-[#1054AE]/50 transition-colors group"
                >
                  <div className="flex items-start gap-4">
                    <div className="w-12 h-12 bg-[#0C55C0]/15 rounded-lg flex items-center justify-center group-hover:bg-[#0C55C0]/25 transition-colors shrink-0">
                      <Icon className="w-6 h-6 text-[#F2F7FF]" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <h3 className="text-lg font-semibold text-white mb-1 group-hover:text-[#F2F7FF] transition-colors">
                        {doc.title}
                      </h3>
                      <p className="text-[#BDD0E2] text-sm mb-3">{doc.description}</p>
                      <div className="flex items-center gap-2 mb-3">
                        <span className="text-xs bg-[#132A42] border border-[#445E77] text-[#A9BDD1] px-2 py-0.5 rounded">
                          {doc.audience}
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {doc.sections.slice(0, 4).map((section) => (
                          <span key={section} className="text-xs text-[#BDD0E2] bg-[#132A42] px-2 py-0.5 rounded">
                            {section}
                          </span>
                        ))}
                        {doc.sections.length > 4 && (
                          <span className="text-xs text-[#F2F7FF]">+{doc.sections.length - 4} More</span>
                        )}
                      </div>
                    </div>
                  </div>
                </Link>
              );
            })}
          </div>

          {/* Role-Based First-Shift Quick-Start Checklists */}
          <div className="cmd-panel p-6">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
              <div>
                <h3 className="font-semibold text-white text-lg">Role-Based Quick-Start Checklists</h3>
                <p className="text-xs text-[#BDD0E2]">Opening-Day &amp; First-Shift Steps Tailored By Floor Role</p>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {Object.entries(ROLE_CHECKLISTS).map(([key, role]) => (
                  <SatinButton variant={activeRole === key ? 'primary' : 'secondary'}
                    type="button"
                    key={key}
                    onClick={() => setActiveRole(key)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                      activeRole === key
                        ? 'text-white'
                        : 'text-[#BDD0E2] hover:text-white'
                    }`}
                  >
                    {role.label}
                  </SatinButton>
                ))}
              </div>
            </div>
            <div className="space-y-2">
              {activeChecklist.items.map((item) => (
                <Link
                  key={item.text}
                  href={item.href}
                  className="flex items-center justify-between gap-3 p-3 rounded-lg bg-[#040D18] border border-[#445E77]/60 hover:border-[#1054AE] transition-colors"
                >
                  <div className="flex items-center gap-3">
                    <CheckCircle2 className="w-4 h-4 text-[#F2F7FF] shrink-0" />
                    <span className="text-sm text-[#F2F7FF]">{item.text}</span>
                  </div>
                  <ArrowRight className="w-4 h-4 text-[#F2F7FF] shrink-0" />
                </Link>
              ))}
            </div>
          </div>

          {/* Quick Links (In-App Tools + Status + Support) */}
          <div className="cmd-panel p-6">
            <h3 className="font-semibold text-white mb-4">Quick Links</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {QUICK_LINKS.map((link) => {
                const Icon = link.icon;
                if (link.external) {
                  return (
                    <a
                      key={link.label}
                      href={link.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center gap-3 p-3 bg-[#132A42] rounded-lg hover:bg-[#1B3753] transition-colors"
                    >
                      <Icon className="w-5 h-5 text-[#F2F7FF]" />
                      <span className="text-sm text-[#F2F7FF] font-medium">{link.label}</span>
                      <ExternalLink className="w-4 h-4 text-[#BDD0E2] ml-auto" />
                    </a>
                  );
                }
                return (
                  <Link
                    key={link.label}
                    href={link.href}
                    className="flex items-center gap-3 p-3 bg-[#132A42] rounded-lg hover:bg-[#1B3753] transition-colors"
                  >
                    <Icon className="w-5 h-5 text-[#F2F7FF]" />
                    <span className="text-sm text-[#F2F7FF] font-medium">{link.label}</span>
                    <ArrowRight className="w-4 h-4 text-[#BDD0E2] ml-auto" />
                  </Link>
                );
              })}
            </div>
          </div>

          {/* Need Help */}
          <div className="text-center pt-2">
            <p className="text-[#BDD0E2] mb-4">Cannot Find What You Are Looking For?</p>
            <a
              href="mailto:support@smarter.poker"
              className="cmd-btn cmd-btn-primary inline-flex items-center gap-2"
            >
              Contact Support
            </a>
          </div>
        </div>
      </div>
    </CommanderLayout>
  );
}
