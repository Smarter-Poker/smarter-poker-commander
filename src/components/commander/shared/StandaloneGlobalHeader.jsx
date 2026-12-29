import dynamic from 'next/dynamic';
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import { BarChart3, Clock, LayoutDashboard, LogOut, Settings, Shield, Table2, Trophy, Users, X } from 'lucide-react';
import { commanderSignOut } from '../../../lib/commanderLogout';
import { useHeaderPortrait } from '../../../lib/commander/headerPortrait';
import WatchTutorialLink from './WatchTutorialLink';
import GlobalHeader from './ApprovedWorldHubHeader';

const ThemeModeToggle = dynamic(() => import('@smarter-poker/commander-shared/components/commander/shared/ThemeModeToggle'), { ssr: false });
const AccountSwitcher = dynamic(() => import('@smarter-poker/commander-shared/components/commander/shared/AccountSwitcher'));
const StaffTwoFactorPrompt = dynamic(() => import('../security/StaffTwoFactorPrompt'), { ssr: false });
const PENDING_SUPABASE = {
  auth: {
    getSession: () => Promise.reject(new Error('pending')),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
  },
};
const MENU_ITEMS = [
  ['Dashboard', '/commander/dashboard', LayoutDashboard],
  ['Waitlist Desk', '/commander/waitlist/desk', Clock],
  ['Members', '/commander/members', Users],
  ['Tables', '/commander/tables', Table2],
  ['Tournaments', '/commander/tournaments', Trophy],
  ['Reports', '/commander/reports', BarChart3],
  ['Settings', '/commander/settings', Settings],
];

export default function StandaloneGlobalHeader() {
  const router = useRouter();
  const [menuOpen, setMenuOpen] = useState(false);
  const [openTwoFactorRequest, setOpenTwoFactorRequest] = useState(0);
  // The desk is the only authenticated staff workspace using this fallback
  // header. Login, registration, SSO and onboarding must not offer the action.
  const isStaffDesk = router.pathname === '/commander/waitlist/desk';
  useEffect(() => {
    // This app-level header survives navigation between standalone routes.
    // Never replay an old menu click when returning from sign-in or onboarding.
    if (!isStaffDesk) setOpenTwoFactorRequest(0);
  }, [isStaffDesk]);
  const [supabase, setSupabase] = useState(PENDING_SUPABASE);
  useEffect(() => {
    let alive = true;
    import('../../../lib/supabase')
      .then((m) => { if (alive && m?.supabase) setSupabase(m.supabase); })
      .catch(() => {});
    return () => { alive = false; };
  }, []);
  // Same profile row and rule as the hub header (2026-11-27) - see
  // lib/commander/headerPortrait.js for why the storage guesses were wrong.
  const profileAvatar = useHeaderPortrait(supabase);
  const closeButton = useRef(null);
  const signingOutRef = useRef(false);

  useEffect(() => {
    if (!menuOpen) return undefined;
    const opener = document.activeElement;
    closeButton.current?.focus({ preventScroll: true });
    const onKeyDown = (e) => { if (e.key === 'Escape') setMenuOpen(false); };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [menuOpen]);

  const handleSignOut = async () => {
    if (signingOutRef.current) return;
    signingOutRef.current = true;
    setMenuOpen(false);
    const client = supabase !== PENDING_SUPABASE
      ? supabase
      : (await import('../../../lib/supabase').then((m) => m?.supabase).catch(() => null));
    await commanderSignOut(client);
  };

  const go = (path) => {
    setMenuOpen(false);
    router.push(path);
  };

  return (
    <>
      <GlobalHeader profileAvatar={profileAvatar} onOpenMenu={() => setMenuOpen(true)} />

      {menuOpen && (
        <>
          <div className="standalone-approved-menu-backdrop" onClick={() => setMenuOpen(false)} aria-hidden="true" />
          <nav className="standalone-approved-menu" aria-label="Commander Menu">
            <div className="cmd-menu-header">
              <span className="cmd-menu-header-text">Club Commander</span>
              <button type="button" ref={closeButton} aria-label="Close Menu" className="standalone-approved-menu__close" onClick={() => setMenuOpen(false)}>
                <X size={20} aria-hidden="true" />
              </button>
            </div>
            <ThemeModeToggle />
            <AccountSwitcher itemClass="standalone-approved-menu__item" />
            <WatchTutorialLink className="standalone-approved-menu__item" closeMenu={() => setMenuOpen(false)} />
            {MENU_ITEMS.map(([label, href, Icon]) => (
              <button type="button" className="standalone-approved-menu__item" key={href} aria-current={router.pathname === href ? 'page' : undefined} onClick={() => go(href)}>
                <Icon size={22} aria-hidden="true" /> {label}
              </button>
            ))}
            {isStaffDesk && (
              <button type="button" className="standalone-approved-menu__item" onClick={() => {
                setMenuOpen(false);
                setOpenTwoFactorRequest((request) => request + 1);
              }}>
                <Shield size={18} aria-hidden="true" /> Two-Factor Sign In
              </button>
            )}
            <button type="button" className="standalone-approved-menu__item standalone-approved-menu__signout" onClick={handleSignOut}><LogOut size={22} aria-hidden="true" /> Sign Out</button>
          </nav>
        </>
      )}
      {isStaffDesk && openTwoFactorRequest > 0 && (
        <StaffTwoFactorPrompt openRequest={openTwoFactorRequest} reminderEnabled={false} />
      )}
    </>
  );
}
