import dynamic from 'next/dynamic';
import { useRef, useState } from 'react';
import { useRouter } from 'next/router';
import { supabase } from '../../../lib/supabase';
import { commanderSignOut } from '../../../lib/commanderLogout';
import { useHeaderPortrait } from '../../../lib/commander/headerPortrait';
import GlobalHeader from '../dashboard/CobaltDashboardHeader';

const AccountSwitcher = dynamic(() => import('@smarter-poker/commander-shared/components/commander/shared/AccountSwitcher'));
const MENU_ITEMS = [
  ['Dashboard', '/commander/dashboard'],
  ['Waitlist Desk', '/commander/waitlist/desk'],
  ['Members', '/commander/members'],
  ['Tables', '/commander/tables'],
  ['Tournaments', '/commander/tournaments'],
  ['Reports', '/commander/reports'],
  ['Settings', '/commander/settings'],
];
// Player phone pages, sign-in and error pages wear this same bar (owner,
// 2026-12-11). Without a staff session the menu offers no staff screens and
// no account switching: it never leads a player onto a staff route.
const GUEST_MENU_ITEMS = [['Staff Sign In', '/commander/login']];

function hasStaffSession() {
  try {
    return Boolean(JSON.parse(window.localStorage.getItem('commander_staff') || 'null')?.venue_id);
  } catch {
    return false;
  }
}

export default function StandaloneGlobalHeader() {
  const router = useRouter();
  const [menuOpen, setMenuOpen] = useState(false);
  const [staffMenu, setStaffMenu] = useState(true);
  // Same profile row and rule as the hub header (2026-11-27) - see
  // lib/commander/headerPortrait.js for why the storage guesses were wrong.
  const profileAvatar = useHeaderPortrait(supabase);
  const signingOutRef = useRef(false);

  const handleSignOut = async () => {
    if (signingOutRef.current) return;
    signingOutRef.current = true;
    setMenuOpen(false);
    await commanderSignOut(supabase);
  };


  const openMenu = () => {
    setStaffMenu(hasStaffSession());
    setMenuOpen(true);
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
          border-right: 1px solid #a9afb5;
          background: linear-gradient(145deg, #22282e, #050607 10% 90%, #171b20);
          box-shadow: 16px 0 38px rgba(0,0,0,.7);
        }
        .standalone-approved-menu__close,
        .standalone-approved-menu__item {
          width: 100%;
          min-height: 48px;
          margin: 3px 0;
          border: 1px solid rgba(215,219,223,.32);
          background: linear-gradient(180deg, #181c21, #07090c);
          color: #eef2f5;
          font: 700 14px/1.2 system-ui, sans-serif;
          text-align: left;
          cursor: pointer;
        }
        .standalone-approved-menu__close { padding: 0 16px; color: #56bdff; }
        .standalone-approved-menu__item { padding: 0 18px; }
        .standalone-approved-menu__signout { color: #ff8a8a; border-color: rgba(255,138,138,.42); }
      `}</style>

      <GlobalHeader profileAvatar={profileAvatar} onOpenMenu={openMenu} />

      {menuOpen && (
        <>
          <button type="button" className="standalone-approved-menu-backdrop" onClick={() => setMenuOpen(false)} aria-label="Close Menu" />
          <nav className="standalone-approved-menu" aria-label="Commander Menu">
            <button type="button" className="standalone-approved-menu__close" onClick={() => setMenuOpen(false)}>Close Menu</button>
            {staffMenu && <AccountSwitcher itemClass="standalone-approved-menu__item" />}
            {(staffMenu ? MENU_ITEMS : GUEST_MENU_ITEMS).map(([label, href]) => (
              <button type="button" className="standalone-approved-menu__item" key={href} aria-current={router.pathname === href ? 'page' : undefined} onClick={() => go(href)}>{label}</button>
            ))}
            {staffMenu && <button type="button" className="standalone-approved-menu__item standalone-approved-menu__signout" onClick={handleSignOut}>Sign Out</button>}
          </nav>
        </>
      )}
    </>
  );
}
