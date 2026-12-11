import SharedCommanderLayout from '@smarter-poker/commander-shared/components/commander/shared/CommanderLayout';
import GlobalHeader from './GlobalHeader';

const renderGlobalHeader = (props) => <GlobalHeader {...props} />;

export default function CommanderLayout({ dashboardCardIds, dashboardOpenTools, ...props }) {
  const renderHeader = dashboardCardIds
    ? (headerProps) => <GlobalHeader {...headerProps} showDashboardNav availableCardIds={dashboardCardIds} onOpenTools={dashboardOpenTools} />
    : renderGlobalHeader;
  return <SharedCommanderLayout {...props} renderGlobalHeader={renderHeader} />;
}
