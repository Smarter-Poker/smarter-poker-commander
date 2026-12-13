import dynamic from 'next/dynamic';
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import { commanderSignOut } from '../../../lib/commanderLogout';
import { useHeaderPortrait } from '../../../lib/commander/headerPortrait';
import GlobalHeader from './ApprovedWorldHubHeader';

const ThemeModeToggle = dynamic(() => import('@smarter-poker/commander-shared/components/commander/shared/ThemeModeToggle'), { ssr: false });
const AccountSwitcher = dynamic(() => import('@smarter-poker/commander-shared/components/commander/shared/AccountSwitcher'));
const PENDING_SUPABASE = {
  auth: {
    getSession: () => Promise.reject(new Error('pending')),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
  },
};
const MENU_ITEMS = [
  ['Dashboard', '/commander/dashboard'],
  ['Waitlist Desk', '/commander/waitlist/desk'],
  ['Members', '/commander/members'],
  ['Tables', '/commander/tables'],
  ['Tournaments', '/commander/tournaments'],
  ['Reports', '/commander/reports'],
  ['Settings', '/commander/settings'],
];

export default function StandaloneGlobalHeader() {
  const router = useRouter();
  const [menuOpen, setMenuOpen] = useState(false);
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
  const signingOutRef = useRef(false);

  useEffect(() => {
    if (!menuOpen) return undefined;
    const onKeyDown = (e) => { if (e.key === 'Escape') setMenuOpen(false); };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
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
          <button type="button" className="standalone-approved-menu-backdrop" onClick={() => setMenuOpen(false)} aria-label="Close Menu" />
          <nav className="standalone-approved-menu" aria-label="Commander Menu">
            <button type="button" className="standalone-approved-menu__close" onClick={() => setMenuOpen(false)}>Close Menu</button>
            <ThemeModeToggle />
            <AccountSwitcher itemClass="standalone-approved-menu__item" />
            {MENU_ITEMS.map(([label, href]) => (
              <button type="button" className="standalone-approved-menu__item" key={href} aria-current={router.pathname === href ? 'page' : undefined} onClick={() => go(href)}>{label}</button>
            ))}
            <button type="button" className="standalone-approved-menu__item standalone-approved-menu__signout" onClick={handleSignOut}>Sign Out</button>
          </nav>
        </>
      )}
    </>
  );
}
