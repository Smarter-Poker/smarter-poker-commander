/**
 * Room-Wide TV Takeover Overlay & Remote Fleet Reload Listener
 * Mounts inside full-screen room TV displays (waitlist, tables, combined, promotions).
 *
 * - Syncs via useCommanderSync (displays, settings, announcements) + 20s visibility-guarded poll.
 * - Detects remote reload_nonce changes from initial mount and reloads cleanly.
 * - Plays soundEngine cue once per takeover ID and auto-dismisses at expires_at.
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import { Trophy, Sparkles, Clock, Megaphone } from 'lucide-react';
import { useCommanderSync } from '../../../lib/commander/useCommanderSync';
import { commanderFetchJSON } from '../../../lib/commander/commanderFetch';
import { apiData } from '../../../lib/commander/apiShape';
import { playUrgentFloorCall, playLevelEnd } from '../../../lib/commander/soundEngine';
import InlineStyle from '../shared/InlineStyle';
import { legibleText } from '../../../lib/commander/sdBlue';

const KIND_THEMES = {
  high_hand: {
    label: 'High Hand Winner',
    accent: '#2D53D3',
    border: '#2D53D3',
    badgeBg: 'rgba(45, 83, 211, 0.16)',
    glow: '0 0 80px rgba(45, 83, 211, 0.32)',
    Icon: Trophy,
  },
  bbj: {
    label: 'Bad Beat Jackpot',
    accent: '#EF4444',
    border: '#EF4444',
    badgeBg: 'rgba(239, 68, 68, 0.18)',
    glow: '0 0 80px rgba(239, 68, 68, 0.36)',
    Icon: Sparkles,
  },
  break: {
    label: 'Tournament Break',
    accent: '#2D53D3',
    border: '#2D53D3',
    badgeBg: 'rgba(45, 83, 211, 0.2)',
    glow: '0 0 80px rgba(45, 83, 211, 0.32)',
    Icon: Clock,
  },
  announcement: {
    label: 'Room Announcement',
    accent: '#2D53D3',
    border: '#2D53D3',
    badgeBg: 'rgba(45, 83, 211, 0.2)',
    glow: '0 0 80px rgba(45, 83, 211, 0.28)',
    Icon: Megaphone,
  },
};

const POLL_INTERVAL_MS = 20000;

export default function TvTakeoverOverlay({ venueId }) {
  const [takeover, setTakeover] = useState(null);
  const [remainingMs, setRemainingMs] = useState(0);
  const initialNonceRef = useRef(undefined);
  const playedIdRef = useRef(null);

  const checkTakeover = useCallback(async (signal) => {
    if (!venueId) return;
    try {
      const opts = signal ? { signal } : {};
      const json = await commanderFetchJSON(
        `/api/commander/displays/takeover?venue_id=${encodeURIComponent(venueId)}`,
        opts
      );
      if (!json?.success) return;

      const d = apiData(json);
      const nextNonce = d.reload_nonce ? String(d.reload_nonce) : null;

      if (initialNonceRef.current === undefined) {
        initialNonceRef.current = nextNonce;
      } else if (nextNonce && nextNonce !== initialNonceRef.current) {
        if (typeof window !== 'undefined' && window.location?.reload) {
          window.location.reload();
        }
        return;
      }

      const active = d.active_takeover;
      if (active && active.id && active.expires_at) {
        const expiresMs = new Date(active.expires_at).getTime();
        const left = Number.isFinite(expiresMs) ? expiresMs - Date.now() : 0;
        if (left > 0) {
          setTakeover(active);
          setRemainingMs(left);
          if (playedIdRef.current !== active.id) {
            playedIdRef.current = active.id;
            if (active.kind === 'break') {
              playLevelEnd();
            } else {
              playUrgentFloorCall();
            }
          }
          return;
        }
      }

      setTakeover(null);
      setRemainingMs(0);
    } catch (err) {
      if (err?.name !== 'AbortError') {
        // Non-fatal: display continues operating normally between polls
      }
    }
  }, [venueId]);

  useEffect(() => {
    if (!venueId) return undefined;
    const controller = new AbortController();
    checkTakeover(controller.signal);
    const poll = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      checkTakeover(controller.signal);
    }, POLL_INTERVAL_MS);
    return () => {
      controller.abort();
      clearInterval(poll);
    };
  }, [venueId, checkTakeover]);

  useCommanderSync(venueId, () => checkTakeover(), {
    entities: ['displays', 'settings', 'announcements'],
  });

  // Countdown tick + auto-dismiss at expires_at
  useEffect(() => {
    if (!takeover?.expires_at) return undefined;
    const expiresMs = new Date(takeover.expires_at).getTime();
    if (!Number.isFinite(expiresMs)) {
      setTakeover(null);
      return undefined;
    }

    const tick = () => {
      const left = expiresMs - Date.now();
      if (left <= 0) {
        setRemainingMs(0);
        setTakeover(null);
      } else {
        setRemainingMs(left);
      }
    };

    tick();
    const timer = setInterval(tick, 100);
    return () => clearInterval(timer);
  }, [takeover?.id, takeover?.expires_at]);

  if (!takeover || remainingMs <= 0) return null;

  const theme = KIND_THEMES[takeover.kind] || KIND_THEMES.announcement;
  const Icon = theme.Icon;
  const totalMs = Math.max(1000, (Number(takeover.duration_seconds) || 15) * 1000);
  const progressPct = Math.max(0, Math.min(100, (remainingMs / totalMs) * 100));
  const secondsLeft = Math.max(1, Math.ceil(remainingMs / 1000));

  return (
    <>
      <InlineStyle css={`
        @keyframes tvTakeoverIn {
          from { opacity: 0; transform: scale(0.96); }
          to { opacity: 1; transform: scale(1); }
        }
        .tv-takeover-card { animation: tvTakeoverIn 0.35s ease-out; }
      `} />
      <div
        role="alert"
        aria-live="assertive"
        onClick={(e) => e.stopPropagation()}
        className="fixed inset-0 z-[90] flex items-center justify-center p-6 sm:p-10 bg-[#040D18]/95 backdrop-blur-md font-sans select-none"
      >
        <div
          className="tv-takeover-card relative w-full max-w-5xl rounded-3xl bg-[#0A1829] overflow-hidden text-center"
          style={{
            border: `3px solid ${theme.border}`,
            boxShadow: theme.glow,
          }}
        >
          {/* Countdown Progress Bar */}
          <div className="w-full h-3 bg-[#132A42]">
            <div
              className="h-full transition-[width] duration-100 ease-linear"
              style={{
                width: `${progressPct}%`,
                backgroundColor: theme.accent,
              }}
            />
          </div>

          <div className="px-8 py-10 sm:px-14 sm:py-14 flex flex-col items-center">
            {/* Kind Badge */}
            <div
              className="inline-flex items-center gap-3 px-6 py-2.5 rounded-full mb-6"
              style={{
                backgroundColor: theme.badgeBg,
                border: `2px solid ${theme.accent}`,
              }}
            >
              <Icon className="w-6 h-6" style={{ color: legibleText(theme.accent) }} aria-hidden="true" />
              <span
                className="text-lg font-extrabold uppercase tracking-[0.2em]"
                style={{ color: legibleText(theme.accent) }}
              >
                {theme.label}
              </span>
            </div>

            {/* Headline */}
            <h1
              className="font-black text-[#F2F7FF] leading-tight mb-4 max-w-4xl break-words"
              style={{ fontSize: 'clamp(40px, 6vw, 84px)' }}
            >
              {takeover.headline}
            </h1>

            {/* Optional Amount Badge */}
            {takeover.amount && (
              <div
                className="inline-flex items-center justify-center px-10 py-3 rounded-2xl mb-5 bg-[#132A42]"
                style={{ border: `2px solid ${theme.accent}` }}
              >
                <span
                  className="font-black tabular-nums leading-none"
                  style={{
                    fontSize: 'clamp(44px, 7.5vw, 96px)',
                    color: legibleText(theme.accent),
                  }}
                >
                  {takeover.amount}
                </span>
              </div>
            )}

            {/* Optional Subtext */}
            {takeover.subtext && (
              <p
                className="text-[#BDD0E2] font-semibold max-w-3xl leading-relaxed mb-6"
                style={{ fontSize: 'clamp(20px, 2.5vw, 32px)' }}
              >
                {takeover.subtext}
              </p>
            )}

            {/* Footer Countdown Pill */}
            <div className="mt-2 inline-flex items-center gap-2.5 px-5 py-2 rounded-full bg-[#132A42] border border-[#445E77]">
              <Clock className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
              <span className="text-sm font-bold text-[#9FB3C8] tabular-nums">
                Returning To Live Board In {secondsLeft}s
              </span>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
