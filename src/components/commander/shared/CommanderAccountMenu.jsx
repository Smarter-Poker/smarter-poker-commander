import { Shield, MessageCircle, Crown } from 'lucide-react';
import WatchTutorialLink from './WatchTutorialLink';

export default function CommanderAccountMenu({ closeMenu, dashboardVenueName, onTwoFactor }) {
  return (
    <>
      <WatchTutorialLink className="cmd-menu-item" closeMenu={closeMenu} />
      {dashboardVenueName && <>
        <a className="cmd-menu-item" href="https://smarter.poker/hub/messenger"><MessageCircle size={18} /> Messages</a>
        <a className="cmd-menu-item" href="https://smarter.poker/hub/vip-membership"><Crown size={18} /> VIP Membership</a>
      </>}
      <button type="button" className="cmd-menu-item" onClick={() => {
        closeMenu();
        onTwoFactor();
      }}>
        <Shield size={18} /> Two-Factor Sign In
      </button>
    </>
  );
}
