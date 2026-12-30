/**
 * ClubJaqkDemoSandboxBar - Sleek Single-Row Collapsible 8-Surface Sample Switcher Dock
 *
 * Renders ONLY post-mount on `/commander/*` surfaces (excluding `/commander/login`
 * and `/commander/demo`) when the active signed staff session is on Club JAQK
 * (`venue_id === 1996`), is NOT the real venue owner (`daniel@bekavactrading.com`),
 * and either `commander_demo_mode === 'jaqk'` or `staff.email === 'demo@clubjaqk.com'`.
 *
 * Single-row horizontal layout (`overflow-x-auto` surface pills so it never wraps
 * into multiple tall stacked rows) with a clearly labeled `Hide` collapse toggle
 * (`Escape` shortcut + persisted in `localStorage` and `sessionStorage`), collapsing
 * cleanly to a compact bottom-right floating pill. Zero emojis (Lucide icons only,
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

export const JAQK_VENUE_ID = 1996;
export const JAQK_DEMO_EMAIL = 'demo@clubjaqk.com';
export const JAQK_OWNER_EMAIL = 'daniel@bekavactrading.com';
export const COLLAPSED_STORAGE_KEY = 'jaqk_demo_bar_collapsed';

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

export function evaluateDemoBarVisibility(pathname) {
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

function readSavedCollapsedState(pathname) {
  if (typeof window === 'undefined') return false;
  try {
    const localVal = window.localStorage?.getItem(COLLAPSED_STORAGE_KEY);
    if (localVal === '1') return true;
    if (localVal === '0') return false;
  } catch {
    /* ignore localStorage restriction */
  }
  try {
    const sessionVal = window.sessionStorage?.getItem(COLLAPSED_STORAGE_KEY);
    if (sessionVal === '1') return true;
    if (sessionVal === '0') return false;
  } catch {
    /* ignore sessionStorage restriction */
  }
  return Boolean(pathname && pathname.startsWith('/commander/displays/'));
}

function persistCollapsedState(nextValue) {
  const serialized = nextValue ? '1' : '0';
  try {
    window.localStorage?.setItem(COLLAPSED_STORAGE_KEY, serialized);
  } catch {
    /* ignore */
  }
  try {
    window.sessionStorage?.setItem(COLLAPSED_STORAGE_KEY, serialized);
  } catch {
    /* ignore */
  }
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
    setCollapsed(readSavedCollapsedState(router.pathname));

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
    persistCollapsedState(nextValue);
  }, []);

  // Allow pressing Escape to collapse the dock whenever no modal dialog is open
  useEffect(() => {
    if (!visible || collapsed) return undefined;
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return;
      if (typeof document !== 'undefined' && document.querySelector('[role="dialog"], dialog[open]')) {
        return;
      }
      toggleCollapsed(true);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [visible, collapsed, toggleCollapsed]);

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
          aria-expanded="false"
          aria-label="Expand Club JAQK 24/7 Sample Switcher"
          title="Expand Club JAQK 24/7 Sample Switcher"
          className="inline-flex min-h-[38px] items-center gap-2 rounded-full border border-blue-400/50 bg-slate-950/95 px-3.5 py-1.5 text-xs font-bold tracking-wide text-slate-100 shadow-2xl backdrop-blur-md hover:border-blue-300"
        >
          <span className="h-2 w-2 rounded-full bg-blue-400 animate-pulse" aria-hidden="true" />
          <span>CLUB JAQK SAMPLE</span>
          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[11px] font-mono text-blue-300">
            PIN: 1234
          </span>
          <span className="inline-flex items-center gap-0.5 text-blue-300">
            <span>Show</span>
            <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
          </span>
        </button>
      </div>
    );
  }

  return (
    <aside
      data-testid="jaqk-demo-sandbox-bar"
      aria-label="Club JAQK 24/7 Sample Surface Switcher"
      className="fixed inset-x-0 bottom-0 z-[9990] pointer-events-none px-2 pb-2 sm:px-3 sm:pb-2.5"
    >
      <div className="pointer-events-auto mx-auto max-w-7xl rounded-xl border border-slate-700/90 bg-slate-950/95 px-2.5 py-1.5 shadow-2xl backdrop-blur-md">
        {toastMsg && (
          <div
            role="status"
            className="mb-1.5 rounded-lg border border-blue-500/40 bg-blue-500/15 px-3 py-1 text-xs font-semibold text-blue-200"
          >
            {toastMsg}
          </div>
        )}

        {/* Single sleek horizontal row: badge + horizontally scrollable surface pills + actions + explicit Hide toggle */}
        <div className="flex flex-nowrap items-center gap-2">
          {/* Left Compact Identity Badge */}
          <div className="hidden md:flex shrink-0 items-center gap-1.5">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-blue-500/40 bg-blue-500/15 px-2.5 py-1 text-[11px] font-extrabold tracking-wider text-blue-300 whitespace-nowrap">
              <span className="h-2 w-2 rounded-full bg-blue-400 animate-pulse" aria-hidden="true" />
              <span>JAQK 24/7</span>
            </span>
            <span className="rounded-md border border-slate-700 bg-slate-800/90 px-2 py-1 text-[11px] font-mono font-bold text-blue-300 whitespace-nowrap">
              PIN: 1234
            </span>
          </div>

          {/* Center 8-Surface Horizontal Strip (scrolls smoothly on smaller viewports instead of wrapping into 3 rows) */}
          <nav
            aria-label="Sample Poker Room Surfaces"
            className="flex min-w-0 flex-1 flex-nowrap items-center gap-1.5 overflow-x-auto py-0.5"
            style={{ scrollbarWidth: 'none' }}
          >
            {DEMO_SURFACES.map(({ label, href, Icon }) => {
              const isActive = router.pathname === href;
              return (
                <Link
                  key={href}
                  href={href}
                  className={`inline-flex min-h-[32px] shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-semibold whitespace-nowrap transition-colors ${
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

          {/* Right Reset + CTA + Labeled Collapse Button */}
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={handleResetFloor}
              disabled={resetting}
              title="Reset Sample Floor"
              className="inline-flex min-h-[32px] shrink-0 items-center gap-1.5 rounded-lg border border-slate-600 bg-slate-800 px-2.5 py-1 text-xs font-semibold text-slate-200 whitespace-nowrap hover:border-slate-400 hover:text-white disabled:opacity-60"
            >
              <RotateCcw className={`h-3.5 w-3.5 ${resetting ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span className="hidden lg:inline">{resetting ? 'Resetting...' : 'Reset Floor'}</span>
            </button>

            <a
              href="https://smarter.poker/start/poker-club?demo=jaqk"
              className="hidden sm:inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-lg border border-blue-500/50 bg-blue-600/30 px-2.5 py-1 text-xs font-bold text-blue-200 whitespace-nowrap hover:border-blue-400 hover:text-white"
            >
              <span>Use In My Room</span>
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </a>

            <button
              type="button"
              data-testid="jaqk-demo-collapse-btn"
              onClick={() => toggleCollapsed(true)}
              aria-expanded="true"
              aria-label="Hide Sample Bar"
              title="Collapse Sample Bar (Esc)"
              className="inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-lg border border-slate-600 bg-slate-900 px-2.5 py-1 text-xs font-bold text-slate-200 whitespace-nowrap hover:border-blue-400 hover:text-white"
            >
              <ChevronDown className="h-3.5 w-3.5 text-blue-300" aria-hidden="true" />
              <span>Hide</span>
            </button>
          </div>
        </div>
      </div>
    </aside>
  );
}
