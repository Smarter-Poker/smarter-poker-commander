import SharedCommanderLayout from '@smarter-poker/commander-shared/components/commander/shared/CommanderLayout';
import GlobalHeader from './GlobalHeader';
import { useRegisterLayoutGlobalHeader } from '../../../lib/commander/globalHeaderRegistry';

const renderGlobalHeader = (props) => <GlobalHeader {...props} />;

export default function CommanderLayout({ dashboardCardIds, dashboardOpenTools, ...props }) {
  // The layout draws the approved global header, so _app must not draw a second one.
  useRegisterLayoutGlobalHeader();
  const renderHeader = dashboardCardIds
    ? (headerProps) => <GlobalHeader {...headerProps} showDashboardNav availableCardIds={dashboardCardIds} onOpenTools={dashboardOpenTools} />
    : renderGlobalHeader;
  return <SharedCommanderLayout {...props} renderGlobalHeader={renderHeader} />;
}
