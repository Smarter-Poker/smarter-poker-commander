import dynamic from 'next/dynamic';
import SharedCommanderLayout from '@smarter-poker/commander-shared/components/commander/shared/CommanderLayout';
import GlobalHeader from './GlobalHeader';

// Staff with no authenticator: a once-a-day, non-blocking "Protect Your Club"
// prompt (2026-12-11). Client only, and loaded after the page.
const StaffTwoFactorPrompt = dynamic(() => import('../security/StaffTwoFactorPrompt'), { ssr: false });

const renderGlobalHeader = (props) => <GlobalHeader {...props} />;

export default function CommanderLayout({ dashboardCardIds, dashboardOpenTools, ...props }) {
  const renderHeader = dashboardCardIds
    ? (headerProps) => <GlobalHeader {...headerProps} showDashboardNav availableCardIds={dashboardCardIds} onOpenTools={dashboardOpenTools} />
    : renderGlobalHeader;
  return (
    <>
      <SharedCommanderLayout {...props} renderGlobalHeader={renderHeader} />
      <StaffTwoFactorPrompt />
    </>
  );
}
