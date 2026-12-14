import dynamic from 'next/dynamic';
import SharedCommanderLayout from '@smarter-poker/commander-shared/components/commander/shared/CommanderLayout';
import GlobalHeader from './GlobalHeader';

// Staff with no authenticator: a once-a-day, non-blocking "Protect Your Club"
// prompt (2026-12-11). Client only, and loaded after the page.
const StaffTwoFactorPrompt = dynamic(() => import('../security/StaffTwoFactorPrompt'), { ssr: false });
const GlobalFloorCallOverlay = dynamic(() => import('./GlobalFloorCallOverlay'), { ssr: false });
// VIP arrival and tier-up alerts for Floor, Brush and Host staff (2026-12-14).
const HostAlertsBar = dynamic(() => import('./HostAlertsBar'), { ssr: false });

const renderGlobalHeader = (props) => <GlobalHeader {...props} />;

export default function CommanderLayout({ dashboardCardIds: _unusedIds, dashboardOpenTools: _unusedOpen, ...props }) {
  return (
    <>
      <GlobalFloorCallOverlay positionMode="sticky" />
      <HostAlertsBar />
      <SharedCommanderLayout {...props} renderGlobalHeader={renderGlobalHeader} />
      <StaffTwoFactorPrompt />
    </>
  );
}
