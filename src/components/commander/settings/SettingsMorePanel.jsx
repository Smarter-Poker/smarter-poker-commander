/**
 * SettingsMorePanel
 * Dynamically loaded (ssr: false) on the "Related Pages" tab of /commander/settings.
 */
import dynamic from 'next/dynamic';
import { ChevronRight } from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import { getStaffData } from '../../../lib/commander/clientAuth';
import { homeHostCanOpen } from '../../../lib/home-games/hostScope';

const ScannerHardwarePanel = dynamic(() => import('./ScannerHardwarePanel'), { ssr: false });
const DistributionHealthCard = dynamic(() => import('../DistributionHealthCard'), { ssr: false });
const VenueSnapshotsPanel = dynamic(() => import('../system/VenueSnapshotsPanel'), { ssr: false });

export const RELATED_PAGES = [
  { label: 'QR Code & Poster Kit', sub: 'Printable Lobby Standees, Waitlist QR And Poker Near Me Links', href: '/commander/qr-code' },
  { label: 'Membership Plans', sub: 'Pricing For Daily, Weekly, Monthly And Yearly Access', href: '/commander/membership-plans' },
  { label: '1-Click Competitor Switchover', sub: 'Migrate PokerAtlas, Bravo And CasinoTrack Rosters & Balances', href: '/commander/switchover' },
  { label: 'Game Types', sub: 'Games, Stakes, Buy-Ins And Rake', href: '/commander/game-types' },
  { label: 'Room Presets', sub: 'Saved Room Setups For A Quick Start', href: '/commander/room-presets' },
  { label: 'Tables', sub: 'Add, Rename And Arrange Tables', href: '/commander/tables' },
  { label: 'Staff', sub: 'Roles, PINs And Permissions', href: '/commander/staff' },
  { label: 'Dealers', sub: 'Dealer Roster And Rotation', href: '/commander/dealers' },
  { label: 'Dealer Self-Service Portal', sub: 'Dealer Shifts, Certified Swaps, Downs And Form 4070 Tokes', href: '/commander/dealer-portal' },
  { label: 'Members', sub: 'Player Directory And Memberships', href: '/commander/members' },
  { label: 'Member Import', sub: 'Upload Or Paste Player Lists From CSV, Excel Or Google Sheets', href: '/commander/member-import' },
  { label: 'Corporate & Charity Events', sub: 'B2B Event Packages, TV Takeovers And 501(c)(3) Split Receipts', href: '/commander/corporate-events' },
  { label: 'Promotions', sub: 'High Hands, Jackpots And Drawings', href: '/commander/promotions' },
  { label: 'TV Displays', sub: 'Screens, Layouts And Pairing', href: '/commander/displays' },
  { label: 'Reports', sub: 'Revenue, Activity And Compliance', href: '/commander/reports' },
  { label: 'Loss Prevention & Title 31', sub: 'Rolling 24h CTR Triggers, Structuring Watch And Safe Lockers', href: '/commander/reports/loss-prevention' },
  { label: 'Confidential FinCEN SAR Vault', sub: 'Owner & Manager 30-Day Form 111 Dossiers And OFAC Screener', href: '/commander/sar-vault', roles: ['owner', 'manager'] },
  { label: 'Multi-Club Enterprise HQ', sub: 'Chain-Wide Live Occupancy, Cage Flow And Ledger Invariants', href: '/commander/enterprise' },
  { label: 'Time Billing', sub: 'Live Sessions And Charges', href: '/commander/time-billing' },
  { label: 'System Info', sub: 'Version, Diagnostics And Health Checks', href: '/commander/system-info' },
];

// A Home Game host is offered only pages their plan opens, as in the sidebar
// and the command palette. Confidential role-gated routes (such as `/commander/sar-vault`)
// filter strictly to `owner` / `manager` when `staffRole` is supplied.
export const relatedPages = (homeHost, staffRole) => {
  if (!homeHost && staffRole === undefined) return RELATED_PAGES;
  const normRole = String(staffRole || '').trim().toLowerCase();
  return RELATED_PAGES.filter((item) => {
    if (homeHost && !homeHostCanOpen(item.href)) return false;
    if (Array.isArray(item.roles) && item.roles.length > 0 && !item.roles.includes(normRole)) return false;
    return true;
  });
};

export default function SettingsMorePanel({ router, linkGridClass, linkTileClass, homeHost = false, staffRole = undefined }) {
  const resolvedRole = staffRole !== undefined
    ? staffRole
    : String(getStaffData()?.role || '').trim().toLowerCase();

  return (
    <>
      <div className={linkGridClass}>
        {relatedPages(homeHost, resolvedRole).map((item) => (
          <SatinButton
            variant="secondary"
            key={item.href}
            onClick={() => router.push(item.href)}
            className={`min-h-[44px] ${linkTileClass}`}
          >
            <span className="min-w-0 text-left">
              <span className="block font-semibold text-white">{item.label}</span>
              <span className="block text-xs text-[#BDD0E2]">{item.sub}</span>
            </span>
            <ChevronRight className="w-5 h-5 shrink-0 text-[#F2F7FF]" aria-hidden="true" />
          </SatinButton>
        ))}
      </div>
      <DistributionHealthCard />
      {!homeHost && <VenueSnapshotsPanel staffRole={resolvedRole} />}
      <ScannerHardwarePanel />
    </>
  );
}
