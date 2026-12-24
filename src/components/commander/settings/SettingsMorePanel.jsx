/**
 * SettingsMorePanel
 * Dynamically loaded (ssr: false) on the "Related Pages" tab of /commander/settings.
 */
import dynamic from 'next/dynamic';
import { ChevronRight } from 'lucide-react';
import { homeHostCanOpen } from '../../../lib/home-games/hostScope';

const ScannerHardwarePanel = dynamic(() => import('./ScannerHardwarePanel'), { ssr: false });
const DistributionHealthCard = dynamic(() => import('../DistributionHealthCard'), { ssr: false });

export const RELATED_PAGES = [
  { label: 'QR Code & Poster Kit', sub: 'Printable Lobby Standees, Waitlist QR And Poker Near Me Links', href: '/commander/qr-code' },
  { label: 'Membership Plans', sub: 'Pricing For Daily, Weekly, Monthly And Yearly Access', href: '/commander/membership-plans' },
  { label: 'Game Types', sub: 'Games, Stakes, Buy-Ins And Rake', href: '/commander/game-types' },
  { label: 'Room Presets', sub: 'Saved Room Setups For A Quick Start', href: '/commander/room-presets' },
  { label: 'Tables', sub: 'Add, Rename And Arrange Tables', href: '/commander/tables' },
  { label: 'Staff', sub: 'Roles, PINs And Permissions', href: '/commander/staff' },
  { label: 'Dealers', sub: 'Dealer Roster And Rotation', href: '/commander/dealers' },
  { label: 'Members', sub: 'Player Directory And Memberships', href: '/commander/members' },
  { label: 'Promotions', sub: 'High Hands, Jackpots And Drawings', href: '/commander/promotions' },
  { label: 'TV Displays', sub: 'Screens, Layouts And Pairing', href: '/commander/displays' },
  { label: 'Reports', sub: 'Revenue, Activity And Compliance', href: '/commander/reports' },
  { label: 'Time Billing', sub: 'Live Sessions And Charges', href: '/commander/time-billing' },
  { label: 'System Info', sub: 'Version, Diagnostics And Health Checks', href: '/commander/system-info' },
];

// A Home Game host is offered only pages their plan opens, as in the sidebar
// and the command palette.
export const relatedPages = (homeHost) => (homeHost ? RELATED_PAGES.filter((item) => homeHostCanOpen(item.href)) : RELATED_PAGES);

export default function SettingsMorePanel({ router, linkGridClass, linkTileClass, homeHost = false }) {
  return (
    <>
      <div className={linkGridClass}>
        {relatedPages(homeHost).map((item) => (
          <button
            type="button"
            key={item.href}
            onClick={() => router.push(item.href)}
            className={`cmd-btn-secondary ${linkTileClass}`}
          >
            <span className="min-w-0">
              <span className="block font-semibold text-white">{item.label}</span>
              <span className="block text-xs text-[#BDD0E2]">{item.sub}</span>
            </span>
            <ChevronRight className="w-5 h-5 shrink-0 text-[#F2F7FF]" aria-hidden="true" />
          </button>
        ))}
      </div>
      <DistributionHealthCard />
      <ScannerHardwarePanel />
    </>
  );
}
