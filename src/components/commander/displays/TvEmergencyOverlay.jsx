/**
 * Sticky Emergency Room Notice Overlay
 *
 * Renders at z-index 110 (ABOVE both TvDimOverlay z-88 and TvTakeoverOverlay z-90)
 * on every Wall TV screen whenever staff broadcast a priority: 'emergency' notice.
 * Stays pinned on screen until staff explicitly tap "Clear Emergency Notice" on
 * /commander/displays (DELETE /api/commander/displays/takeover?emergency=1).
 *
 * Shares the deduplicated venue takeover poller and listens for <1s Realtime
 * 'emergency' signals so it appears and clears immediately with zero leak.
 */
import { useState, useEffect, useRef } from 'react';
import { AlertTriangle, ShieldAlert, Clock } from 'lucide-react';
import { useCommanderSync } from '../../../lib/commander/useCommanderSync';
import { useTvRealtime } from '../../../lib/commander/tvRealtime';
import {
  subscribeTvTakeoverStore,
  refreshTvTakeoverStore,
} from '../../../lib/commander/tvTakeoverStore';
import { playUrgentFloorCall } from '../../../lib/commander/soundEngine';
import { triggerTvAudioAlert } from '../../../lib/commander/tvAudio';

export const TV_EMERGENCY_Z_INDEX = 110;
export const TV_TAKEOVER_Z_INDEX = 90;
export const TV_DIM_Z_INDEX = 88;

/** Pure check: true when an emergency notice object is active and unexpired. */
export function isEmergencyNoticeActive(notice, nowMs = Date.now()) {
  if (!notice || typeof notice !== 'object') return false;
  if (!notice.id) return false;
  const text = String(notice.headline || notice.title || '').trim();
  if (!text) return false;
  if (!notice.expires_at) return true;
  const exp = new Date(notice.expires_at).getTime();
  return Number.isFinite(exp) && exp > nowMs;
}

/** Pure precedence resolver: emergency > takeover > dim > normal board. */
export function resolveTvOverlayLayer({ emergency, takeover, dimmed = false, nowMs = Date.now() }) {
  if (isEmergencyNoticeActive(emergency, nowMs)) {
    return { layer: 'emergency', zIndex: TV_EMERGENCY_Z_INDEX, active: emergency };
  }
  const hasTakeover = Boolean(
    takeover && takeover.id && takeover.expires_at && new Date(takeover.expires_at).getTime() > nowMs
  );
  if (hasTakeover) {
    return { layer: 'takeover', zIndex: TV_TAKEOVER_Z_INDEX, active: takeover };
  }
  if (dimmed === true) {
    return { layer: 'dim', zIndex: TV_DIM_Z_INDEX, active: null };
  }
  return { layer: 'board', zIndex: 0, active: null };
}

function formatEmergencyTimestamp(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  try {
    return d.toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

export default function TvEmergencyOverlay({ venueId, venueName = '', notice: explicitNotice = null, deviceConfig = null }) {
  const [storeNotice, setStoreNotice] = useState(null);
  const [playedId, setPlayedId] = useState(null);
  const deviceConfigRef = useRef(deviceConfig);
  deviceConfigRef.current = deviceConfig;

  useEffect(() => {
    if (explicitNotice || !venueId) return undefined;
    const unsubscribe = subscribeTvTakeoverStore(venueId, (snap) => {
      setStoreNotice(snap.activeEmergency || null);
    });
    return () => unsubscribe();
  }, [venueId, explicitNotice]);

  useCommanderSync(venueId, () => refreshTvTakeoverStore(venueId), {
    entities: ['displays', 'settings'],
  });

  useTvRealtime(venueId, () => refreshTvTakeoverStore(venueId), {
    events: ['emergency', 'takeover'],
    enabled: Boolean(venueId && !explicitNotice),
  });

  const active = explicitNotice || storeNotice;
  const isLive = isEmergencyNoticeActive(active);

  useEffect(() => {
    if (!isLive || !active?.id) return;
    if (playedId !== active.id) {
      setPlayedId(active.id);
      try {
        if (deviceConfigRef.current) {
          triggerTvAudioAlert(
            'emergency',
            {
              headline: active.headline || active.title || 'Emergency Room Notice',
              message: active.message || active.subtext || '',
            },
            deviceConfigRef.current,
            { timeZone: deviceConfigRef.current?.time_zone }
          );
        } else {
          playUrgentFloorCall({ force: true });
        }
      } catch { /* ignore autoplay restriction */ }
    }
  }, [isLive, active?.id, active?.headline, active?.title, active?.message, active?.subtext, playedId]);

  if (!isLive) return null;

  const title = active.headline || active.title || 'Emergency Room Notice';
  const message = active.message || active.subtext || '';
  const roomName = venueName || active.venue_name || '';
  const timestamp = formatEmergencyTimestamp(active.triggered_at || active.created_at);

  return (
    <div
      role="alert"
      aria-live="assertive"
      aria-label="Emergency Room Notice"
      data-tv-emergency="true"
      onClick={(e) => e.stopPropagation()}
      className="cmd-tv-emergency fixed inset-0 flex items-center justify-center p-6 sm:p-12 select-none font-sans"
      style={{
        zIndex: TV_EMERGENCY_Z_INDEX,
        backgroundColor: '#040D18',
        backgroundImage: 'radial-gradient(ellipse 90% 60% at 50% 0%, rgba(239, 68, 68, 0.35), rgba(4, 13, 24, 0.98) 70%)',
      }}
    >
      <div
        className="w-full max-w-5xl rounded-3xl overflow-hidden text-center"
        style={{
          backgroundColor: '#2A0A0A',
          border: '4px solid #EF4444',
          boxShadow: '0 0 90px rgba(239, 68, 68, 0.45), 0 24px 64px rgba(0, 0, 0, 0.85)',
        }}
      >
        <div
          className="px-6 py-4 flex flex-wrap items-center justify-between gap-3"
          style={{ backgroundColor: '#EF4444' }}
        >
          <div className="inline-flex items-center gap-3 text-[#FFFFFF]">
            <ShieldAlert className="w-8 h-8 shrink-0" aria-hidden="true" />
            <span className="text-2xl font-black uppercase tracking-[0.2em]">
              Emergency Room Notice
            </span>
          </div>
          {roomName && (
            <span className="text-xl font-extrabold uppercase tracking-wider text-[#FFFFFF]">
              {roomName}
            </span>
          )}
        </div>

        <div className="px-8 py-12 sm:px-14 sm:py-16 flex flex-col items-center">
          <AlertTriangle className="w-16 h-16 text-[#EF4444] mb-6" aria-hidden="true" />

          <h2
            className="font-black text-[#FFFFFF] leading-tight mb-6 max-w-4xl break-words"
            style={{ fontSize: 'clamp(40px, 6vw, 84px)' }}
          >
            {title}
          </h2>

          {message && (
            <p
              className="text-[#F2F7FF] font-bold max-w-4xl leading-relaxed mb-8 break-words"
              style={{ fontSize: 'clamp(22px, 3vw, 38px)' }}
            >
              {message}
            </p>
          )}

          <div
            className="inline-flex flex-wrap items-center justify-center gap-4 px-6 py-3 rounded-2xl"
            style={{
              backgroundColor: '#040D18',
              border: '2px solid #EF4444',
            }}
          >
            {timestamp && (
              <span className="inline-flex items-center gap-2 text-xl font-bold text-[#F2F7FF] tabular-nums">
                <Clock className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" />
                Issued {timestamp}
              </span>
            )}
            <span className="text-xl font-bold text-[#BDD0E2]">
              Please Follow Floor Staff Instructions
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
