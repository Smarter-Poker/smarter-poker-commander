import dynamic from 'next/dynamic';
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import { commanderSignOut } from '../../../lib/commanderLogout';
import { useHeaderPortrait } from '../../../lib/commander/headerPortrait';
import GlobalHeader from './ApprovedWorldHubHeader';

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
      <style jsx global>{`
        .standalone-approved-menu-backdrop {
          position: fixed;
          inset: 0;
          z-index: 1090;
          border: 0;
          background: rgba(0,0,0,.62);
        }
        .standalone-approved-menu {
          position: fixed;
          top: 0;
          bottom: 0;
          left: 0;
          z-index: 1100;
          width: min(320px, 88vw);
          box-sizing: border-box;
          padding: max(18px, env(safe-area-inset-top, 0px)) 12px 18px;
          overflow-y: auto;
          border-right: 1px solid #46627d;
          background: var(--sd-navy);
          box-shadow: var(--sd-panel-depth), 16px 0 38px rgba(0,0,0,.7);
        }
        .standalone-approved-menu__close,
        .standalone-approved-menu__item {
          width: 100%;
          min-height: 48px;
          margin: 3px 0;
          border: 1px solid #46627d;
          border-radius: 7px;
          background: var(--sd-control);
          box-shadow: var(--sd-key-depth);
          color: #eef2f5;
          font: 700 14px/1.2 system-ui, sans-serif;
          text-align: left;
          cursor: pointer;
        }
        .standalone-approved-menu__close { padding: 0 16px; color: #f2f7ff; }
        .standalone-approved-menu__item { padding: 0 18px; }
        .standalone-approved-menu__signout { color: #ff8a8a; border-color: rgba(255,138,138,.42); }
      `}</style>

      <GlobalHeader profileAvatar={profileAvatar} onOpenMenu={() => setMenuOpen(true)} />

      {menuOpen && (
        <>
          <button type="button" className="standalone-approved-menu-backdrop" onClick={() => setMenuOpen(false)} aria-label="Close Menu" />
          <nav className="standalone-approved-menu" aria-label="Commander Menu">
            <button type="button" className="standalone-approved-menu__close" onClick={() => setMenuOpen(false)}>Close Menu</button>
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
