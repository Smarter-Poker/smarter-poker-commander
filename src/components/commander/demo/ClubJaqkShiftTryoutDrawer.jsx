/**
 * ClubJaqkShiftTryoutDrawer - 45-Second Interactive 3-Step GM Shift Tryout
 *
 * Lazy-loaded via next/dynamic ({ ssr: false }) inside ClubJaqkDemoSandboxBar
 * ONLY when the Club JAQK demo bar is expanded and active on venue 1996
 * (demo@clubjaqk.com), keeping /commander/tables initial First Load JS untouched.
 *
 * All demo telemetry pings route strictly same-origin through
 * POST /api/commander/demo/jaqk-heartbeat (never cross-origin to smarter.poker).
 * Zero emojis, zero em/en-dashes, Title Case labels.
 */
import { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { CheckCircle2, Users, Trophy, Sparkles, PhoneCall, X } from 'lucide-react';
import { readStaffSession, currentAccessToken } from '../../../lib/commander/staffSession';
import {
  SHIFT_TRYOUT_SESSION_KEY,
  JAQK_OUTREACH_TOKEN_RE,
  readTabProspectContext,
  readOutreachCookieToken,
} from '../../../lib/commander/clubJaqkDemoProspect';

export { SHIFT_TRYOUT_SESSION_KEY };

export const JAQK_DEMO_VENUE_ID = 1996;
export const JAQK_DEMO_EMAIL = 'demo@clubjaqk.com';
export const JAQK_REAL_OWNER_EMAIL = 'daniel@bekavactrading.com';

export const SHIFT_TRYOUT_STEPS = Object.freeze([
  {
    id: 'step_1',
    stepNumber: 1,
    title: 'Step 1: Call A Waitlist Seat',
    subtitle: 'Page A Waiting Cash Player To An Open Seat',
    ctaLabel: 'Try Waitlist Desk',
    href: '/commander/waitlist/desk',
    surface: 'shift_step_1_waitlist',
  },
  {
    id: 'step_2',
    stepNumber: 2,
    title: 'Step 2: Run 4K Tournament Blind Clock',
    subtitle: 'Inspect Live Blind Levels, Breaks, And Wall Clock Controls',
    ctaLabel: 'Open Tournament Clock',
    href: '/commander/tournaments',
    surface: 'shift_step_2_clock',
  },
  {
    id: 'step_3',
    stepNumber: 3,
    title: 'Step 3: Launch $1 First Month Or Book 10-Min Setup',
    subtitle: 'Activate Your Room Or Reserve A Guided 10-Minute Setup Slot',
    ctaLabel: 'Launch $1 First Month',
    secondaryCtaLabel: 'Book 10-Min Setup',
    surface: 'shift_step_3_completed',
    isCompletionStep: true,
  },
]);

const VALID_STEP_IDS = new Set(['step_1', 'step_2', 'step_3']);
const VALID_STEP_SURFACES = new Set([
  'shift_step_1_waitlist',
  'shift_step_2_clock',
  'shift_step_3_completed',
]);

export function isClubJaqkShiftTryoutAuthorized(staffOverride = null, localStoreOverride = null) {
  const staff = staffOverride || (typeof window !== 'undefined' ? readStaffSession() : null);
  if (!staff || Number(staff.venue_id) !== JAQK_DEMO_VENUE_ID) return false;

  const staffEmail = String(staff.email || '').trim().toLowerCase();
  if (staffEmail === JAQK_REAL_OWNER_EMAIL) return false;

  const staffRole = String(staff.role || '').trim().toLowerCase();
  if (staffRole === 'owner' && staff.is_demo !== true) return false;

  let demoFlag = false;
  try {
    const store =
      localStoreOverride
      || (typeof window !== 'undefined' ? window.localStorage : null);
    demoFlag = store?.getItem?.('commander_demo_mode') === 'jaqk';
  } catch {
    demoFlag = false;
  }

  return staffEmail === JAQK_DEMO_EMAIL || staff.is_demo === true || demoFlag;
}

export function resolveShiftTryoutStepFromPath(rawPathname) {
  if (!rawPathname || typeof rawPathname !== 'string') return null;
  const cleaned = rawPathname.split('?')[0].split('#')[0].trim().toLowerCase();
  if (!cleaned) return null;

  if (cleaned === '/commander/waitlist/desk' || cleaned.startsWith('/commander/waitlist/desk/')) {
    return 'step_1';
  }
  if (
    cleaned === '/commander/tournaments'
    || cleaned.startsWith('/commander/tournaments/')
    || cleaned === '/commander/tournament-controls'
    || cleaned.startsWith('/commander/td/')
  ) {
    return 'step_2';
  }
  return null;
}

function getSessionStore(storageOverride = null) {
  if (storageOverride) return storageOverride;
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage || null;
  } catch {
    return null;
  }
}

export function readShiftTryoutProgress(storageOverride = null) {
  const store = getSessionStore(storageOverride);
  const completedSteps = [];
  const pingedSurfaces = [];

  if (store) {
    try {
      const raw = store.getItem(SHIFT_TRYOUT_SESSION_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        const rawSteps = Array.isArray(parsed?.completedSteps)
          ? parsed.completedSteps
          : Array.isArray(parsed)
            ? parsed
            : [];
        for (const item of rawSteps) {
          if (typeof item === 'string' && VALID_STEP_IDS.has(item) && !completedSteps.includes(item)) {
            completedSteps.push(item);
          }
        }
        if (Array.isArray(parsed?.pingedSurfaces)) {
          for (const surf of parsed.pingedSurfaces) {
            if (typeof surf === 'string' && VALID_STEP_SURFACES.has(surf) && !pingedSurfaces.includes(surf)) {
              pingedSurfaces.push(surf);
            }
          }
        }
      }
    } catch {
      /* ignore malformed or restricted sessionStorage */
    }
  }

  return {
    completedSteps,
    pingedSurfaces,
    completedCount: completedSteps.length,
    totalSteps: 3,
    allCompleted:
      completedSteps.includes('step_1')
      && completedSteps.includes('step_2')
      && completedSteps.includes('step_3'),
  };
}

export function markShiftTryoutStepCompleted(stepId, storageOverride = null) {
  const current = readShiftTryoutProgress(storageOverride);
  if (!VALID_STEP_IDS.has(stepId)) {
    return { progress: current, surfacesToPing: [] };
  }

  const completedSteps = current.completedSteps.includes(stepId)
    ? [...current.completedSteps]
    : [...current.completedSteps, stepId];
  const pingedSurfaces = [...current.pingedSurfaces];
  const surfacesToPing = [];

  if (completedSteps.includes('step_1') && !pingedSurfaces.includes('shift_step_1_waitlist')) {
    pingedSurfaces.push('shift_step_1_waitlist');
    surfacesToPing.push('shift_step_1_waitlist');
  }

  if (completedSteps.includes('step_2') && !pingedSurfaces.includes('shift_step_2_clock')) {
    pingedSurfaces.push('shift_step_2_clock');
    surfacesToPing.push('shift_step_2_clock');
  }

  const allCompleted =
    completedSteps.includes('step_1')
    && completedSteps.includes('step_2')
    && completedSteps.includes('step_3');

  if (allCompleted && !pingedSurfaces.includes('shift_step_3_completed')) {
    pingedSurfaces.push('shift_step_3_completed');
    surfacesToPing.push('shift_step_3_completed');
  }

  const store = getSessionStore(storageOverride);
  if (store) {
    try {
      store.setItem(
        SHIFT_TRYOUT_SESSION_KEY,
        JSON.stringify({ completedSteps, pingedSurfaces }),
      );
    } catch {
      /* ignore sessionStorage write failure */
    }
  }

  return {
    progress: {
      completedSteps,
      pingedSurfaces,
      completedCount: completedSteps.length,
      totalSteps: 3,
      allCompleted,
    },
    surfacesToPing,
  };
}

function resolveActiveOutreachToken(prospectCtx = null) {
  const rawCtxToken =
    typeof prospectCtx?.outreachToken === 'string' ? prospectCtx.outreachToken.trim() : '';
  if (JAQK_OUTREACH_TOKEN_RE.test(rawCtxToken)) return rawCtxToken;

  const tabCtx = readTabProspectContext();
  const tabToken = typeof tabCtx?.outreachToken === 'string' ? tabCtx.outreachToken.trim() : '';
  if (JAQK_OUTREACH_TOKEN_RE.test(tabToken)) return tabToken;

  const cookieToken = readOutreachCookieToken();
  return JAQK_OUTREACH_TOKEN_RE.test(cookieToken) ? cookieToken : null;
}

/**
 * Fires a strictly same-origin POST to /api/commander/demo/jaqk-heartbeat
 * for shift step completion telemetry. Never calls https://smarter.poker cross-origin.
 */
export async function pingShiftTryoutHeartbeat(
  surface,
  {
    prospectCtx = null,
    outreachToken = null,
    fetchImpl = null,
    getAccessToken = currentAccessToken,
    getStaff = readStaffSession,
  } = {},
) {
  if (!VALID_STEP_SURFACES.has(surface)) {
    return { ok: false };
  }

  const targetFetch = fetchImpl || (typeof globalThis.fetch === 'function' ? globalThis.fetch : null);
  if (typeof targetFetch !== 'function') {
    return { ok: false };
  }

  const cleanToken =
    typeof outreachToken === 'string' && JAQK_OUTREACH_TOKEN_RE.test(outreachToken.trim())
      ? outreachToken.trim()
      : resolveActiveOutreachToken(prospectCtx);

  try {
    const jwt = typeof getAccessToken === 'function' ? await getAccessToken() : null;
    const staff = typeof getStaff === 'function' ? getStaff() : null;
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
    if (jwt) headers.Authorization = `Bearer ${jwt}`;
    if (staff) headers['x-staff-session'] = JSON.stringify(staff);

    const res = await targetFetch('/api/commander/demo/jaqk-heartbeat', {
      method: 'POST',
      headers,
      keepalive: true,
      body: JSON.stringify({
        surface,
        trackSurface: surface,
        ...(cleanToken ? { outreachToken: cleanToken } : {}),
      }),
    });

    if (!res || !res.ok) {
      return { ok: false };
    }
    return { ok: true, surface };
  } catch {
    return { ok: false };
  }
}

export default function ClubJaqkShiftTryoutDrawer({
  pathname = '',
  asPath = '',
  prospectCtx = null,
  selfServeTrialHref = '/commander/register?tier=club',
  useInMyRoomHref = 'https://smarter.poker/start/poker-club?demo=jaqk',
  onOpenSetupBooking = null,
  open: controlledOpen = undefined,
  onOpenChange = null,
}) {
  const [authorized, setAuthorized] = useState(false);
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const isControlled = typeof controlledOpen === 'boolean';
  const open = isControlled ? controlledOpen : uncontrolledOpen;

  const setDrawerOpen = useCallback(
    (nextOrUpdater) => {
      const resolved =
        typeof nextOrUpdater === 'function' ? Boolean(nextOrUpdater(open)) : Boolean(nextOrUpdater);
      if (!isControlled) {
        setUncontrolledOpen(resolved);
      }
      if (typeof onOpenChange === 'function') {
        onOpenChange(resolved);
      }
    },
    [isControlled, onOpenChange, open],
  );

  const completeAndDispatch = useCallback(
    (stepId) => {
      if (!isClubJaqkShiftTryoutAuthorized()) return;
      const { progress: nextProgress, surfacesToPing } = markShiftTryoutStepCompleted(stepId);
      setProgress(nextProgress);
      for (const surf of surfacesToPing) {
        void pingShiftTryoutHeartbeat(surf, { prospectCtx });
      }
    },
    [prospectCtx],
  );

  const [progress, setProgress] = useState(() => ({
    completedSteps: [],
    pingedSurfaces: [],
    completedCount: 0,
    totalSteps: 3,
    allCompleted: false,
  }));

  useEffect(() => {
    const isAuth = isClubJaqkShiftTryoutAuthorized();
    setAuthorized(isAuth);
    if (!isAuth) return;

    setProgress(readShiftTryoutProgress());
    const autoStep = resolveShiftTryoutStepFromPath(pathname);
    if (autoStep) {
      completeAndDispatch(autoStep);
    }
  }, [pathname, asPath, completeAndDispatch]);

  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setDrawerOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, setDrawerOpen]);

  if (!authorized) return null;

  const trialDestinationHref = selfServeTrialHref || useInMyRoomHref;

  return (
    <div
      data-testid="jaqk-shift-tryout-host"
      className="relative inline-flex shrink-0 items-center"
    >
      <button
        type="button"
        data-testid="jaqk-shift-tryout-toggle"
        onClick={() => setDrawerOpen((prev) => !prev)}
        aria-expanded={open}
        aria-label="Toggle 45-Second GM Shift Tryout Checklist"
        title="45-Second GM Shift Tryout Checklist"
        className={`inline-flex min-h-[32px] shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-bold whitespace-nowrap transition-colors ${
          progress.allCompleted
            ? 'border-[#1054AE] bg-[#1054AE]/30 text-[#F2F7FF]'
            : 'border-[#1054AE]/70 bg-[#1054AE]/15 text-[#F2F7FF] hover:border-blue-400 hover:text-white'
        }`}
      >
        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-blue-300" aria-hidden="true" />
        <span>{`Shift Tryout ${progress.completedCount}/${progress.totalSteps}`}</span>
      </button>

      {open && (
        <div
          data-testid="jaqk-shift-tryout-drawer"
          className="fixed bottom-[5.75rem] xl:bottom-[3.75rem] left-3 right-3 sm:left-auto sm:right-3 sm:w-96 max-w-[calc(100vw-1.5rem)] z-[9995] rounded-xl border border-slate-700 bg-slate-950/95 p-3.5 shadow-2xl backdrop-blur-md"
        >
          <div className="mb-2.5 flex items-center justify-between gap-2 border-b border-slate-800 pb-2">
            <div>
              <p className="text-xs font-extrabold tracking-wide text-white">
                45-Second GM Shift Tryout
              </p>
              <p className="text-[11px] font-medium text-slate-400">
                {`${progress.completedCount} Of ${progress.totalSteps} Shift Steps Checked`}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setDrawerOpen(false)}
              aria-label="Close GM Shift Tryout"
              title="Close GM Shift Tryout"
              className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-500 hover:text-white"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          <div className="space-y-2">
            {SHIFT_TRYOUT_STEPS.map((step) => {
              const isDone = progress.completedSteps.includes(step.id);

              if (step.isCompletionStep) {
                return (
                  <div
                    key={step.id}
                    data-testid="jaqk-shift-step-3"
                    className={`rounded-lg border p-2.5 transition-colors ${
                      isDone
                        ? 'border-[#1054AE] bg-[#1054AE]/20'
                        : 'border-slate-800 bg-slate-900/90'
                    }`}
                  >
                    <div className="mb-2 flex items-start gap-2">
                      {isDone ? (
                        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-blue-400" aria-hidden="true" />
                      ) : (
                        <span className="mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-blue-400/60 text-[10px] font-bold text-blue-200">
                          3
                        </span>
                      )}
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-bold text-white">{step.title}</p>
                        <p className="text-[11px] text-slate-400">{step.subtitle}</p>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                      <a
                        href={trialDestinationHref}
                        data-testid="jaqk-shift-step-3-trial-cta"
                        onClick={() => {
                          completeAndDispatch('step_3');
                          setDrawerOpen(false);
                        }}
                        className="inline-flex min-h-[34px] items-center justify-center gap-1.5 rounded-lg border border-blue-400/60 bg-blue-600 px-2.5 py-1.5 text-[11px] font-bold text-white transition-colors hover:bg-blue-500"
                      >
                        <Sparkles className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>{step.ctaLabel}</span>
                      </a>

                      <button
                        type="button"
                        data-testid="jaqk-shift-step-3-book-cta"
                        onClick={() => {
                          completeAndDispatch('step_3');
                          setDrawerOpen(false);
                          if (typeof onOpenSetupBooking === 'function') {
                            onOpenSetupBooking();
                          }
                        }}
                        className="inline-flex min-h-[34px] items-center justify-center gap-1.5 rounded-lg border border-[#1054AE]/70 bg-[#1054AE]/25 px-2.5 py-1.5 text-[11px] font-bold text-[#F2F7FF] transition-colors hover:border-[#1054AE] hover:text-white"
                      >
                        <PhoneCall className="h-3.5 w-3.5 shrink-0 text-blue-300" aria-hidden="true" />
                        <span>{step.secondaryCtaLabel}</span>
                      </button>
                    </div>
                  </div>
                );
              }

              const StepIcon = step.id === 'step_1' ? Users : Trophy;

              return (
                <div
                  key={step.id}
                  data-testid={`jaqk-shift-${step.id.replace('_', '-')}`}
                  className={`flex items-center justify-between gap-2 rounded-lg border p-2 transition-colors ${
                    isDone
                      ? 'border-[#1054AE]/70 bg-[#1054AE]/15'
                      : 'border-slate-800 bg-slate-900/90'
                  }`}
                >
                  <div className="flex min-w-0 items-start gap-2">
                    {isDone ? (
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-blue-400" aria-hidden="true" />
                    ) : (
                      <span className="mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-slate-600 text-[10px] font-bold text-slate-300">
                        {step.stepNumber}
                      </span>
                    )}
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-white">{step.title}</p>
                      <p className="text-[11px] text-slate-400">{step.subtitle}</p>
                    </div>
                  </div>

                  <Link
                    href={step.href}
                    data-testid={`jaqk-shift-${step.id.replace('_', '-')}-cta`}
                    onClick={() => {
                      completeAndDispatch(step.id);
                      setDrawerOpen(false);
                    }}
                    className={`inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-bold whitespace-nowrap transition-colors ${
                      isDone
                        ? 'border-[#1054AE]/60 bg-slate-900/80 text-blue-200 hover:border-blue-400 hover:text-white'
                        : 'border-blue-400/60 bg-blue-600/25 text-white hover:bg-blue-600/40'
                    }`}
                  >
                    <StepIcon className="h-3 w-3 shrink-0 text-blue-300" aria-hidden="true" />
                    <span>{isDone ? 'Checked' : step.ctaLabel}</span>
                  </Link>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
