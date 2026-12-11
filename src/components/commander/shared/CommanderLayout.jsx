import dynamic from 'next/dynamic';
import SharedCommanderLayout from '@smarter-poker/commander-shared/components/commander/shared/CommanderLayout';

const GlobalHeader = dynamic(() => import('../dashboard/CobaltDashboardHeader'));
const renderGlobalHeader = (props) => <GlobalHeader {...props} />;

export default function CommanderLayout({ renderGlobalHeader: customHeader, ...props }) {
  return <SharedCommanderLayout {...props} renderGlobalHeader={customHeader || renderGlobalHeader} />;
}
