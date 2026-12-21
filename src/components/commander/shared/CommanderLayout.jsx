import dynamic from 'next/dynamic';
import { useState } from 'react';
import { Shield, MessageCircle, Crown } from 'lucide-react';
import SharedCommanderLayout from '@smarter-poker/commander-shared/components/commander/shared/CommanderLayout';
import WatchTutorialLink from './WatchTutorialLink';
import GlobalHeader from './GlobalHeader';

// Staff with no authenticator: a once-a-day, non-blocking "Protect Your Club"
// prompt (2026-12-11). Client only, and loaded after the page.
const StaffTwoFactorPrompt = dynamic(() => import('../security/StaffTwoFactorPrompt'), { ssr: false });
const GlobalFloorCallOverlay = dynamic(() => import('./GlobalFloorCallOverlay'), { ssr: false });
// VIP arrival and tier-up alerts for Floor, Brush and Host staff (2026-12-14).
const HostAlertsBar = dynamic(() => import('./HostAlertsBar'), { ssr: false });



export default function CommanderLayout({ dashboardCardIds: _unusedIds, dashboardOpenTools: _unusedOpen, dashboardVenueName, dashboardHelp, homeHost = false, ...props }) {
  const [openRequest, setOpenRequest] = useState(0);
  const renderAccountMenu = ({ closeMenu }) => (
    <>
    <WatchTutorialLink className="cmd-menu-item" closeMenu={closeMenu} />
    {dashboardVenueName && <>
      <a className="cmd-menu-item" href="https://smarter.poker/hub/messenger"><MessageCircle size={18} /> Messages</a>
      <a className="cmd-menu-item" href="https://smarter.poker/hub/vip-membership"><Crown size={18} /> VIP Membership</a>
    </>}
    <button type="button" className="cmd-menu-item" onClick={() => {
      closeMenu();
      setOpenRequest((request) => request + 1);
    }}>
      <Shield size={18} /> Two-Factor Sign In
    </button>
    </>
  );
  return (
    <>
      {!homeHost && <GlobalFloorCallOverlay positionMode="sticky" />}
      {!homeHost && <HostAlertsBar />}
      <SharedCommanderLayout {...props} renderGlobalHeader={headerProps => <GlobalHeader {...headerProps} dashboardVenueName={dashboardVenueName} dashboardHelp={dashboardHelp} />} renderAccountMenu={renderAccountMenu} />
      <StaffTwoFactorPrompt openRequest={openRequest} />
    </>
  );
}
