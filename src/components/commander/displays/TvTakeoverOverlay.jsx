/**
 * Room-Wide TV Takeover Overlay & Remote Fleet Reload Listener
 * Mounts inside full-screen room TV displays.
 *
 * - Shares the deduplicated venue takeover poller (tvTakeoverStore) + <1s
 *   Realtime broadcast sync (useTvRealtime) so there is only ONE poll per tab.
 * - Detects remote reload_nonce changes from initial mount and reloads cleanly.
 * - Plays soundEngine cue once per takeover ID, optionally fires per-TV
 *   voice callouts when enabled, and auto-dismisses at expires_at.
 */
import { useState, useEffect, useRef } from 'react';
import { Trophy, Sparkles, Clock, Megaphone, ShieldAlert } from 'lucide-react';
import { useCommanderSync } from '../../../lib/commander/useCommanderSync';
import { useTvRealtime } from '../../../lib/commander/tvRealtime';
import {
  subscribeTvTakeoverStore,
  refreshTvTakeoverStore,
} from '../../../lib/commander/tvTakeoverStore';
import { playUrgentFloorCall, playLevelEnd } from '../../../lib/commander/soundEngine';
import { triggerTvAudioAlert, playZonePaCallout } from '../../../lib/commander/tvAudio';
import { matchesTvZone } from '../../../lib/commander/tvZones';
import { getSyncedServerNowMs } from '../../../lib/commander/tvClockSync';
import InlineStyle from '../shared/InlineStyle';

export const TV_TAKEOVER_EMERGENCY_Z_INDEX = 110;

export function isEmergencyTakeover(takeover) {
  if (!takeover || typeof takeover !== 'object') return false;
  const priority = String(takeover.priority || '').trim().toLowerCase();
  const type = String(takeover.type || '').trim().toLowerCase();
  const kind = String(takeover.kind || '').trim().toLowerCase();
  return priority === 'emergency' || type === 'emergency' || kind === 'emergency';
}

const EMERGENCY_CATEGORY_LABELS = {
  weather: 'Severe Weather Alert',
  evacuation: 'Evacuation Notice',
  security: 'Security Alert',
  power: 'Power Outage Notice',
  general: 'Emergency Room Override',
};

const KIND_THEMES = {
  emergency: {
    label: 'Emergency Room Override',
    accent: '#EF4444',
    border: '#EF4444',
    badgeBg: 'rgba(239, 68, 68, 0.25)',
    glow: '0 0 96px rgba(239, 68, 68, 0.5)',
    Icon: ShieldAlert,
  },
  high_hand: {
    label: 'High Hand Winner',
    accent: '#1054AE',
    border: '#1054AE',
    badgeBg: 'rgba(16, 84, 174, 0.16)',
    glow: '0 0 80px rgba(16, 84, 174, 0.32)',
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
    accent: '#1054AE',
    border: '#1054AE',
    badgeBg: 'rgba(16, 84, 174, 0.2)',
    glow: '0 0 80px rgba(16, 84, 174, 0.32)',
    Icon: Clock,
  },
  announcement: {
    label: 'Room Announcement',
    accent: '#1054AE',
    border: '#1054AE',
    badgeBg: 'rgba(16, 84, 174, 0.2)',
    glow: '0 0 80px rgba(16, 84, 174, 0.28)',
    Icon: Megaphone,
  },
};

export default function TvTakeoverOverlay({ venueId, deviceConfig = null }) {
  const [takeover, setTakeover] = useState(null);
  const [remainingMs, setRemainingMs] = useState(0);
  const initialNonceRef = useRef(undefined);
  const playedIdRef = useRef(null);
  const lastActiveSnapRef = useRef(null);
  const deviceConfigRef = useRef(deviceConfig);
  deviceConfigRef.current = deviceConfig;
  const currentDeviceZone = String(deviceConfig?.config?.zone || deviceConfig?.zone || '').trim().toLowerCase();

  useEffect(() => {
    if (!venueId) return undefined;
    const unsubscribe = subscribeTvTakeoverStore(venueId, (snap) => {
      const nextNonce = snap.reloadNonce ? String(snap.reloadNonce) : null;
      if (initialNonceRef.current === undefined) {
        initialNonceRef.current = nextNonce;
      } else if (nextNonce && nextNonce !== initialNonceRef.current) {
        if (typeof window !== 'undefined' && window.location?.reload) {
          window.location.reload();
        }
        return;
      }

      if (snap.activePaCallout && snap.activePaCallout.id) {
        playZonePaCallout(snap.activePaCallout, deviceConfigRef.current, {
          now: getSyncedServerNowMs(),
          timeZone: deviceConfigRef.current?.time_zone,
        });
      }

      const active = snap.activeTakeover;
      lastActiveSnapRef.current = active || null;
      if (active && active.id && active.expires_at) {
        const isEmerg = isEmergencyTakeover(active);
        if (isEmerg && typeof window !== 'undefined' && typeof window.CommanderNativeKiosk?.setClosedHoursWakeLock === 'function') {
          try { window.CommanderNativeKiosk.setClosedHoursWakeLock(false); } catch { /* ignore */ }
        }
        const zoneMatched = !active.target_zone
          || !deviceConfigRef.current
          || matchesTvZone(deviceConfigRef.current, active.target_zone, { isEmergency: isEmerg });
        if (!zoneMatched) {
          setTakeover(null);
          setRemainingMs(0);
          return;
        }
        const expiresMs = new Date(active.expires_at).getTime();
        const left = Number.isFinite(expiresMs) ? expiresMs - getSyncedServerNowMs() : 0;
        if (left > 0) {
          setTakeover(active);
          setRemainingMs(left);
          if (playedIdRef.current !== active.id) {
            playedIdRef.current = active.id;
            if (deviceConfigRef.current) {
              const audioEvent = isEmergencyTakeover(active)
                ? 'emergency'
                : active.kind === 'bbj'
                  ? 'bbj'
                  : active.kind === 'high_hand'
                    ? 'high_hand'
                    : (active.kind === 'break' || active.kind === 'table_break')
                      ? 'table_break'
                      : 'announcement';
              triggerTvAudioAlert(
                audioEvent,
                {
                  hand: active.headline,
                  prizeAmount: active.amount,
                  headline: active.headline,
                  amount: active.amount,
                  message: active.subtext,
                },
                deviceConfigRef.current,
                { timeZone: deviceConfigRef.current?.time_zone }
              );
            } else if (active.kind === 'break') {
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
    });
    return () => unsubscribe();
  }, [venueId]);

  useCommanderSync(venueId, () => refreshTvTakeoverStore(venueId), {
    entities: ['displays', 'settings', 'announcements'],
  });

  useTvRealtime(venueId, () => refreshTvTakeoverStore(venueId), {
    events: ['takeover', 'force_reload'],
    enabled: Boolean(venueId),
  });

  // Re-evaluate zone targeting if deviceConfig arrives or changes while a takeover is active.
  useEffect(() => {
    const active = lastActiveSnapRef.current;
    if (!active || !active.id || !active.target_zone || !deviceConfig) return;
    const isEmerg = isEmergencyTakeover(active);
    const matched = matchesTvZone(deviceConfig, active.target_zone, { isEmergency: isEmerg });
    if (!matched) {
      setTakeover(null);
      setRemainingMs(0);
    } else if (active.expires_at) {
      const expiresMs = new Date(active.expires_at).getTime();
      const left = Number.isFinite(expiresMs) ? expiresMs - getSyncedServerNowMs() : 0;
      if (left > 0) {
        setTakeover((prev) => (prev?.id === active.id ? prev : active));
        setRemainingMs(left);
      }
    }
  }, [currentDeviceZone, deviceConfig]);

  // Countdown tick + auto-dismiss at expires_at (immune to Fire TV local clock drift)
  useEffect(() => {
    if (!takeover?.expires_at) return undefined;
    const expiresMs = new Date(takeover.expires_at).getTime();
    if (!Number.isFinite(expiresMs)) {
      setTakeover(null);
      return undefined;
    }

    const tick = () => {
      const left = expiresMs - getSyncedServerNowMs();
      if (left <= 0) {
        setRemainingMs(0);
        setTakeover(null);
      } else {
        setRemainingMs(left);
      }
    };

    tick();
    const timer = setInterval(tick, 200);
    return () => clearInterval(timer);
  }, [takeover?.id, takeover?.expires_at]);

  if (!takeover || remainingMs <= 0) return null;

  const isEmergency = isEmergencyTakeover(takeover);
  const theme = isEmergency ? KIND_THEMES.emergency : (KIND_THEMES[takeover.kind] || KIND_THEMES.announcement);
  const Icon = theme.Icon;
  const badgeLabel = isEmergency
    ? (EMERGENCY_CATEGORY_LABELS[String(takeover.category || 'general').toLowerCase()] || theme.label)
    : theme.label;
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
        data-tv-emergency={isEmergency ? 'true' : undefined}
        onClick={(e) => e.stopPropagation()}
        style={isEmergency ? { zIndex: TV_TAKEOVER_EMERGENCY_Z_INDEX } : undefined}
        className={`fixed inset-0 ${isEmergency ? 'z-[110] bg-[#040D18]' : 'z-[90] bg-[#040D18]/95 backdrop-blur-md'} flex items-center justify-center p-6 sm:p-10 font-sans select-none`}
      >
        <div
          className={`tv-takeover-card relative w-full max-w-5xl rounded-3xl ${isEmergency ? 'bg-[#2A0A0A]' : 'bg-[#0A1829]'} overflow-hidden text-center`}
          style={{
            border: `${isEmergency ? 4 : 3}px solid ${theme.border}`,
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
              <Icon className="w-6 h-6 text-[#F2F7FF]" aria-hidden="true" />
              <span
                className="text-lg font-extrabold uppercase tracking-[0.2em] text-[#F2F7FF]"
              >
                {badgeLabel}
              </span>
            </div>

            {/* Headline */}
            <h2
              className="font-black text-[#F2F7FF] leading-tight mb-4 max-w-4xl break-words"
              style={{ fontSize: 'clamp(40px, 6vw, 84px)' }}
            >
              {takeover.headline}
            </h2>

            {/* Optional Amount Badge */}
            {takeover.amount && (
              <div
                className="inline-flex items-center justify-center px-10 py-3 rounded-2xl mb-5 bg-[#132A42]"
                style={{ border: `2px solid ${theme.accent}` }}
              >
                <span
                  className="font-black tabular-nums leading-none text-[#FFFFFF]"
                  style={{
                    fontSize: 'clamp(44px, 7.5vw, 96px)',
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
              <span className="text-lg font-bold text-[#DCE8F5] tabular-nums">
                Returning To Live Board In {secondsLeft}s
              </span>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
