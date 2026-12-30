/**
 * ClubJaqkDemoSandboxBar - Floating 8-Surface Sample Switcher Dock
 *
 * Renders ONLY post-mount on `/commander/*` surfaces (excluding `/commander/login`
 * and `/commander/demo`) when the active signed staff session is on Club JAQK
 * (`venue_id === 1996`), is NOT the real venue owner (`daniel@bekavactrading.com`),
 * and either `commander_demo_mode === 'jaqk'` or `staff.email === 'demo@clubjaqk.com'`.
 *
 * Collapsible to a compact non-blocking corner pill so full-screen TV displays
 * and mobile screens are never obscured. Zero emojis (Lucide icons only,
 * #SMARTERDESIGN Cobalt palette).
 */
import { useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/router';
import Link from 'next/link';
import {
  LayoutDashboard,
  Users,
  Activity,
  Trophy,
  Tv,
  Tablet,
  DollarSign,
  Monitor,
  RotateCcw,
  ExternalLink,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import { readStaffSession, currentAccessToken } from '../../../lib/commander/staffSession';

const JAQK_VENUE_ID = 1996;
const JAQK_DEMO_EMAIL = 'demo@clubjaqk.com';
const JAQK_OWNER_EMAIL = 'daniel@bekavactrading.com';
const COLLAPSED_STORAGE_KEY = 'jaqk_demo_bar_collapsed';

const DEMO_SURFACES = Object.freeze([
  { label: 'Main Menu', href: '/commander/dashboard', Icon: LayoutDashboard },
  { label: 'Waitlist Desk', href: '/commander/waitlist/desk', Icon: Users },
  { label: 'Cash Floor', href: '/commander/tables', Icon: Activity },
  { label: 'Tournaments', href: '/commander/tournaments', Icon: Trophy },
  { label: 'Lobby TV', href: '/commander/displays/waitlist', Icon: Tv },
  { label: 'Table iPad', href: '/commander/table-tablets', Icon: Tablet },
  { label: 'Cashier', href: '/commander/cashier', Icon: DollarSign },
  { label: 'Player Kiosk', href: '/commander/kiosk', Icon: Monitor },
]);

function evaluateDemoBarVisibility(pathname) {
  if (typeof window === 'undefined') return false;
  if (!pathname || !pathname.startsWith('/commander')) return false;
  if (pathname === '/commander/login' || pathname === '/commander/demo') return false;

  const staff = readStaffSession();
  if (!staff || Number(staff.venue_id) !== JAQK_VENUE_ID) return false;

  const staffEmail = String(staff.email || '').trim().toLowerCase();
  if (staffEmail === JAQK_OWNER_EMAIL) return false;
  if (String(staff.role || '').trim().toLowerCase() === 'owner' && staff.is_demo !== true) {
    return false;
  }

  let demoFlag = false;
  try {
    demoFlag = localStorage.getItem('commander_demo_mode') === 'jaqk';
  } catch {
    demoFlag = false;
  }

  return demoFlag || staffEmail === JAQK_DEMO_EMAIL || staff.is_demo === true;
}

export default function ClubJaqkDemoSandboxBar() {
  const router = useRouter();
  const [visible, setVisible] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [toastMsg, setToastMsg] = useState(null);

  const syncVisibility = useCallback(() => {
    setVisible(evaluateDemoBarVisibility(router.pathname));
  }, [router.pathname]);

  useEffect(() => {
    syncVisibility();
    try {
      const savedCollapsed = sessionStorage.getItem(COLLAPSED_STORAGE_KEY);
      if (savedCollapsed === '1') {
        setCollapsed(true);
      } else if (savedCollapsed === null && router.pathname.startsWith('/commander/displays/')) {
        // Default collapsed on full-screen wall TV displays so signage stays unobstructed
        setCollapsed(true);
      }
    } catch {
      /* ignore sessionStorage restriction */
    }

    const onRefresh = () => syncVisibility();
    window.addEventListener('storage', onRefresh);
    window.addEventListener('commander:staff-session-refreshed', onRefresh);
    return () => {
      window.removeEventListener('storage', onRefresh);
      window.removeEventListener('commander:staff-session-refreshed', onRefresh);
    };
  }, [router.pathname, router.asPath, syncVisibility]);

  const toggleCollapsed = useCallback((nextValue) => {
    setCollapsed(nextValue);
    try {
      sessionStorage.setItem(COLLAPSED_STORAGE_KEY, nextValue ? '1' : '0');
    } catch {
      /* ignore */
    }
  }, []);

  const handleResetFloor = useCallback(async () => {
    if (resetting) return;
    setResetting(true);
    setToastMsg(null);

    try {
      const token = await currentAccessToken();
      const staff = readStaffSession();
      const headers = { 'Content-Type': 'application/json' };
      if (token) headers.Authorization = `Bearer ${token}`;
      if (staff) headers['x-staff-session'] = JSON.stringify(staff);

      const res = await fetch('/api/commander/demo/jaqk-heartbeat', {
        method: 'POST',
        headers,
        body: JSON.stringify({ forceReset: true }),
      });
      const data = await res.json().catch(() => ({}));

      if (!res.ok || !data?.ok) {
        setToastMsg(data?.error || 'Could Not Reset Sample Floor. Try Again Shortly.');
        setResetting(false);
        return;
      }

      setToastMsg('Sample Floor Reset To 6 Cash Games, Active Waitlist, And Live Clock');
      setTimeout(() => {
        if (typeof window !== 'undefined') {
          window.location.reload();
        }
      }, 700);
    } catch {
      setToastMsg('Network Error Resetting Sample Floor');
      setResetting(false);
    }
  }, [resetting]);

  if (!visible) return null;

  if (collapsed) {
    return (
      <div
        data-testid="jaqk-demo-sandbox-pill"
        className="fixed bottom-3 right-3 z-[9990]"
      >
        <button
          type="button"
          onClick={() => toggleCollapsed(false)}
          aria-label="Expand Club JAQK 24/7 Sample Switcher"
          title="Expand Club JAQK 24/7 Sample Switcher"
          className="inline-flex min-h-[40px] items-center gap-2 rounded-full border border-blue-400/50 bg-slate-950/95 px-3.5 py-1.5 text-xs font-bold tracking-wide text-slate-100 shadow-2xl backdrop-blur-md hover:border-blue-300"
        >
          <span className="h-2 w-2 rounded-full bg-blue-400 animate-pulse" aria-hidden="true" />
          <span>CLUB JAQK 24/7 SAMPLE</span>
          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[11px] font-mono text-blue-300">
            PIN: 1234
          </span>
          <ChevronUp className="h-3.5 w-3.5 text-slate-300" aria-hidden="true" />
        </button>
      </div>
    );
  }

  return (
    <aside
      data-testid="jaqk-demo-sandbox-bar"
      aria-label="Club JAQK 24/7 Sample Surface Switcher"
      className="fixed inset-x-0 bottom-0 z-[9990] pointer-events-none px-2 pb-2 sm:px-4 sm:pb-3"
    >
      <div className="pointer-events-auto mx-auto max-w-7xl rounded-2xl border border-slate-700/90 bg-slate-950/95 px-3 py-2.5 shadow-2xl backdrop-blur-md">
        {toastMsg && (
          <div
            role="status"
            className="mb-2 rounded-lg border border-blue-500/40 bg-blue-500/15 px-3 py-1.5 text-xs font-semibold text-blue-200"
          >
            {toastMsg}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2">
          {/* Left Identity Badge */}
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-blue-500/40 bg-blue-500/15 px-2.5 py-1 text-[11px] font-extrabold tracking-wider text-blue-300">
              <span className="h-2 w-2 rounded-full bg-blue-400 animate-pulse" aria-hidden="true" />
              <span>CLUB JAQK 24/7 SAMPLE</span>
            </span>
            <span className="rounded-md border border-slate-700 bg-slate-800/90 px-2 py-1 text-[11px] font-mono font-bold text-blue-300">
              PIN: 1234
            </span>
          </div>

          {/* Center 8-Surface Quick-Jump Pills */}
          <nav
            aria-label="Sample Poker Room Surfaces"
            className="flex flex-wrap items-center gap-1.5"
          >
            {DEMO_SURFACES.map(({ label, href, Icon }) => {
              const isActive = router.pathname === href;
              return (
                <Link
                  key={href}
                  href={href}
                  className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-semibold transition-colors ${
                    isActive
                      ? 'border-blue-400 bg-blue-500/20 text-white'
                      : 'border-slate-700/80 bg-slate-900/80 text-slate-300 hover:border-slate-500 hover:text-white'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0 text-blue-400" aria-hidden="true" />
                  <span>{label}</span>
                </Link>
              );
            })}
          </nav>

          {/* Right Reset + CTA + Collapse */}
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleResetFloor}
              disabled={resetting}
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-slate-600 bg-slate-800 px-2.5 py-1 text-xs font-semibold text-slate-200 hover:border-slate-400 hover:text-white disabled:opacity-60"
            >
              <RotateCcw className={`h-3.5 w-3.5 ${resetting ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span>{resetting ? 'Resetting...' : 'Reset Sample Floor'}</span>
            </button>

            <a
              href="https://smarter.poker/start/poker-club?demo=jaqk"
              className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-blue-500/50 bg-blue-600/30 px-2.5 py-1 text-xs font-bold text-blue-200 hover:border-blue-400 hover:text-white"
            >
              <span>Use In My Room</span>
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </a>

            <button
              type="button"
              onClick={() => toggleCollapsed(true)}
              aria-label="Minimize Sample Bar"
              title="Minimize Sample Bar"
              className="inline-flex min-h-[34px] min-w-[34px] items-center justify-center rounded-lg border border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-500 hover:text-white"
            >
              <ChevronDown className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>
    </aside>
  );
}
