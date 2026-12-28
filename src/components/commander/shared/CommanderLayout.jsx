import dynamic from 'next/dynamic';
import { useState } from 'react';
import SharedCommanderLayout from '@smarter-poker/commander-shared/components/commander/shared/CommanderLayout';
import GlobalHeader from './GlobalHeader';

// Staff with no authenticator: a once-a-day, non-blocking "Protect Your Club"
// prompt (2026-12-11). Client only, and loaded after the page.
const StaffTwoFactorPrompt = dynamic(() => import('../security/StaffTwoFactorPrompt'), { ssr: false });
const GlobalFloorCallOverlay = dynamic(() => import('./GlobalFloorCallOverlay'), { ssr: false });
// VIP arrival and tier-up alerts for Floor, Brush and Host staff (2026-12-14).
const HostAlertsBar = dynamic(() => import('./HostAlertsBar'), { ssr: false });
const CommanderAccountMenu = dynamic(() => import('./CommanderAccountMenu'), { ssr: false });
const PinLockoutHeaderPill = dynamic(() => import('../staff/PinLockoutHeaderPill'), { ssr: false });

export default function CommanderLayout({ dashboardCardIds: _unusedIds, dashboardOpenTools: _unusedOpen, dashboardVenueName, dashboardHelp, homeHost = false, ...props }) {
  const [openRequest, setOpenRequest] = useState(0);
  const renderAccountMenu = ({ closeMenu }) => (
    <CommanderAccountMenu
      closeMenu={closeMenu}
      dashboardVenueName={dashboardVenueName}
      onTwoFactor={() => setOpenRequest((request) => request + 1)}
    />
  );
  return (
    <>
      {!homeHost && <GlobalFloorCallOverlay positionMode="sticky" />}
      {!homeHost && <HostAlertsBar />}
      <SharedCommanderLayout {...props} PinLockoutHeaderPill={PinLockoutHeaderPill} renderGlobalHeader={headerProps => <GlobalHeader {...headerProps} dashboardVenueName={dashboardVenueName} dashboardHelp={dashboardHelp} />} renderAccountMenu={renderAccountMenu} />
      <StaffTwoFactorPrompt openRequest={openRequest} />
    </>
  );
}
