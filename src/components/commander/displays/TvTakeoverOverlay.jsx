/**
 * Room-Wide TV Takeover Overlay, Visual PA Closed-Caption Banner & Remote Fleet Reload Listener
 * Mounts inside full-screen room TV displays.
 *
 * - Shares the deduplicated venue takeover poller (tvTakeoverStore) + <1s
 *   Realtime broadcast sync (useTvRealtime) so there is only ONE poll per tab.
 * - Detects remote reload_nonce changes from initial mount and reloads cleanly.
 * - Plays soundEngine cue once per takeover ID, optionally fires per-TV
 *   voice callouts when enabled, and auto-dismisses at expires_at.
 * - Displays a sleek, high-contrast closed-caption bar across ALL room TVs
 *   (including muted secondary screens) on PA_CAPTION_EVENT or fresh pa_callout.
 */
import { useState, useEffect, useRef, useCallback } from 'react';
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
import { PA_CAPTION_EVENT, ensurePaCaptionBridge } from '../../../lib/commander/paQueueArbiter';
import { getAnnouncementCaptionText } from '../../../lib/commander/announcementVoices';
import { commanderFetchJSON } from '../../../lib/commander/commanderFetch';
import { apiData } from '../../../lib/commander/apiShape';
import { validateSponsorLogoHttpsUrl } from '../../../lib/commander/corporateCharityMode';
import InlineStyle from '../shared/InlineStyle';
import TvAudioUnlockBanner from './TvAudioUnlockBanner';

export const TV_TAKEOVER_EMERGENCY_Z_INDEX = 110;
export const PA_CAPTION_FRESH_WINDOW_MS = 7000;
export const PA_CAPTION_DISPLAY_MS = 5500;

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

export default function TvTakeoverOverlay({
  venueId,
  deviceConfig = null,
  captionLocale = 'en',
  audioBlocked = false,
  onAudioUnlocked,
  corporateSponsorBanner: corporateSponsorBannerProp = null,
  emergencyActive: emergencyActiveProp = false,
}) {
  const [takeover, setTakeover] = useState(null);
  const [emergencyFromStore, setEmergencyFromStore] = useState(null);
  const [fetchedSponsorBanner, setFetchedSponsorBanner] = useState(null);
  const [remainingMs, setRemainingMs] = useState(0);
  const [paCaption, setPaCaption] = useState(null);
  const isSpanishCaption = String(captionLocale || 'en').trim().toLowerCase().startsWith('es');
  const initialNonceRef = useRef(undefined);
  const playedIdRef = useRef(null);
  const lastActiveSnapRef = useRef(null);
  const captionTimerRef = useRef(null);
  const shownCaptionKeysRef = useRef(new Set());
  const deviceConfigRef = useRef(deviceConfig);
  deviceConfigRef.current = deviceConfig;
  const currentDeviceZone = String(deviceConfig?.config?.zone || deviceConfig?.zone || '').trim().toLowerCase();

  const showPaCaption = useCallback((text, id = null, durationMs = PA_CAPTION_DISPLAY_MS) => {
    const cleanText = String(text || '').replace(/\s+/g, ' ').trim();
    if (!cleanText) return;
    const safeDuration = Number.isFinite(Number(durationMs)) && Number(durationMs) > 0
      ? Math.min(20000, Math.round(Number(durationMs)))
      : PA_CAPTION_DISPLAY_MS;
    if (captionTimerRef.current) {
      clearTimeout(captionTimerRef.current);
      captionTimerRef.current = null;
    }
    setPaCaption({ id: id || `cap-${Date.now()}`, text: cleanText });
    captionTimerRef.current = setTimeout(() => {
      captionTimerRef.current = null;
      setPaCaption(null);
    }, safeDuration);
  }, []);

  const maybeShowPaCalloutCaption = useCallback((callout, devCfg) => {
    if (!callout || typeof callout !== 'object') return;
    const targetZone = String(callout.target_zone || '').trim();
    if (targetZone && devCfg && !matchesTvZone(devCfg, targetZone)) return;

    const nowMs = getSyncedServerNowMs();
    if (callout.expires_at) {
      const expMs = new Date(callout.expires_at).getTime();
      if (!Number.isFinite(expMs) || expMs <= nowMs) return;
    }
    const trigMs = callout.triggered_at ? new Date(callout.triggered_at).getTime() : NaN;
    if (!Number.isFinite(trigMs)) return;
    const ageMs = nowMs - trigMs;
    if (ageMs > PA_CAPTION_FRESH_WINDOW_MS || ageMs < -30000) return;

    const voiceHint = String(callout.voice_id || devCfg?.config?.zone_voice || '').trim().toLowerCase();
    const effectiveCaptionVoice = isSpanishCaption ? 'mateo' : voiceHint;
    const clipText = callout.clip_key ? getAnnouncementCaptionText(callout.clip_key, effectiveCaptionVoice) : '';
    const rawMsg = typeof callout.message === 'string' && callout.message.trim()
      ? callout.message.trim()
      : (typeof callout.text === 'string' && callout.text.trim() ? callout.text.trim() : '');
    const resolvedText = ((effectiveCaptionVoice === 'mateo' && clipText) ? clipText : (rawMsg || clipText))
      .replace(/\s+/g, ' ')
      .trim();
    if (!resolvedText) return;

    const dedupeKey = String(callout.id || `${callout.triggered_at}|${resolvedText}`);
    if (shownCaptionKeysRef.current.has(dedupeKey)) return;
    if (shownCaptionKeysRef.current.size >= 64) {
      shownCaptionKeysRef.current.clear();
    }
    shownCaptionKeysRef.current.add(dedupeKey);
    showPaCaption(resolvedText, dedupeKey, PA_CAPTION_DISPLAY_MS);
  }, [showPaCaption, isSpanishCaption]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    ensurePaCaptionBridge();

    const onPaCaptionEvent = (evt) => {
      const detail = evt?.detail;
      if (!detail || !detail.text) return;
      showPaCaption(detail.text, detail.id || null, detail.durationMs || PA_CAPTION_DISPLAY_MS);
    };
    const onRemotePaCallout = (evt) => {
      if (evt?.detail) {
        maybeShowPaCalloutCaption(evt.detail, deviceConfigRef.current);
      }
    };

    window.addEventListener(PA_CAPTION_EVENT, onPaCaptionEvent);
    window.addEventListener('commander-tv-pa-callout', onRemotePaCallout);
    return () => {
      window.removeEventListener(PA_CAPTION_EVENT, onPaCaptionEvent);
      window.removeEventListener('commander-tv-pa-callout', onRemotePaCallout);
      if (captionTimerRef.current) {
        clearTimeout(captionTimerRef.current);
        captionTimerRef.current = null;
      }
    };
  }, [showPaCaption, maybeShowPaCalloutCaption]);

  useEffect(() => {
    const cfgCallout = deviceConfig?.config?.pa_callout;
    if (cfgCallout && typeof cfgCallout === 'object') {
      maybeShowPaCalloutCaption(cfgCallout, deviceConfig);
    }
  }, [
    deviceConfig,
    deviceConfig?.config?.pa_callout?.id,
    deviceConfig?.config?.pa_callout?.triggered_at,
    deviceConfig?.config?.pa_callout?.message,
    maybeShowPaCalloutCaption,
  ]);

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
        maybeShowPaCalloutCaption(snap.activePaCallout, deviceConfigRef.current);
        playZonePaCallout(snap.activePaCallout, deviceConfigRef.current, {
          now: getSyncedServerNowMs(),
          timeZone: deviceConfigRef.current?.time_zone,
        });
      }

      if (snap.activeEmergency !== undefined) {
        setEmergencyFromStore(snap.activeEmergency || null);
      }
      if (snap.corporateSponsorBanner !== undefined) {
        setFetchedSponsorBanner(snap.corporateSponsorBanner || null);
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
  }, [venueId, maybeShowPaCalloutCaption]);

  const syncCorporateBanner = useCallback(async (signal) => {
    if (!venueId) return;
    try {
      const json = await commanderFetchJSON(
        `/api/commander/displays/takeover?venue_id=${encodeURIComponent(venueId)}`,
        signal ? { signal } : {},
      );
      if (signal?.aborted || !json?.success) return;
      const d = apiData(json);
      setFetchedSponsorBanner(
        d?.corporate_sponsor_banner && typeof d.corporate_sponsor_banner === 'object'
          ? d.corporate_sponsor_banner
          : null,
      );
      if (d?.active_emergency !== undefined || d?.emergency_notice !== undefined) {
        setEmergencyFromStore(d.active_emergency || d.emergency_notice || null);
      }
    } catch {
      /* non-fatal TV ribbon poll */
    }
  }, [venueId]);

  useEffect(() => {
    if (!venueId || corporateSponsorBannerProp) return undefined;
    const ctrl = new AbortController();
    syncCorporateBanner(ctrl.signal);
    return () => ctrl.abort();
  }, [venueId, corporateSponsorBannerProp, syncCorporateBanner]);

  useCommanderSync(venueId, () => {
    refreshTvTakeoverStore(venueId);
    syncCorporateBanner();
  }, {
    entities: ['displays', 'settings', 'announcements'],
  });

  useTvRealtime(venueId, () => refreshTvTakeoverStore(venueId), {
    events: ['takeover', 'force_reload', 'pa_callout'],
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

  const hasActiveTakeover = Boolean(takeover && remainingMs > 0);
  const isTakeoverEmergency = Boolean(hasActiveTakeover && isEmergencyTakeover(takeover));
  const hasAnyEmergency = Boolean(
    emergencyActiveProp
    || (emergencyFromStore && emergencyFromStore.id)
    || isTakeoverEmergency,
  );
  const activeCorporateBanner = corporateSponsorBannerProp || fetchedSponsorBanner || null;
  const verifiedSponsorLogo = activeCorporateBanner?.sponsor_logo_url
    ? validateSponsorLogoHttpsUrl(activeCorporateBanner.sponsor_logo_url)
    : { ok: false, url: null };
  const safeSponsorLogoUrl = verifiedSponsorLogo.ok ? verifiedSponsorLogo.url : null;
  const showCorporateRibbon = Boolean(
    activeCorporateBanner
    && !hasAnyEmergency
    && (
      activeCorporateBanner.sponsor_name
      || activeCorporateBanner.organization_name
      || activeCorporateBanner.tv_banner_headline
      || activeCorporateBanner.event_name
    ),
  );

  if (!hasActiveTakeover && !paCaption && !audioBlocked && !showCorporateRibbon) return null;

  const theme = hasActiveTakeover
    ? (isTakeoverEmergency ? KIND_THEMES.emergency : (KIND_THEMES[takeover.kind] || KIND_THEMES.announcement))
    : KIND_THEMES.announcement;
  const Icon = theme.Icon;
  const badgeLabel = hasActiveTakeover
    ? (isTakeoverEmergency
      ? (EMERGENCY_CATEGORY_LABELS[String(takeover.category || 'general').toLowerCase()] || theme.label)
      : theme.label)
    : theme.label;
  const totalMs = hasActiveTakeover ? Math.max(1000, (Number(takeover.duration_seconds) || 15) * 1000) : 15000;
  const progressPct = hasActiveTakeover ? Math.max(0, Math.min(100, (remainingMs / totalMs) * 100)) : 0;
  const secondsLeft = hasActiveTakeover ? Math.max(1, Math.ceil(remainingMs / 1000)) : 0;

  return (
    <>
      <InlineStyle css={`
        @keyframes tvTakeoverIn {
          from { opacity: 0; transform: scale(0.96); }
          to { opacity: 1; transform: scale(1); }
        }
        @keyframes tvPaCaptionIn {
          from { opacity: 0; transform: translateY(12px); }
          to { opacity: 1; transform: translateY(0); }
        }
        .tv-takeover-card { animation: tvTakeoverIn 0.35s ease-out; }
        .tv-pa-caption-bar { animation: tvPaCaptionIn 0.24s ease-out; }
      `} />
      {hasActiveTakeover && (
        <div
          role="alert"
          aria-live="assertive"
          data-tv-emergency={isTakeoverEmergency ? 'true' : undefined}
          onClick={(e) => e.stopPropagation()}
          style={isTakeoverEmergency ? { zIndex: TV_TAKEOVER_EMERGENCY_Z_INDEX } : undefined}
          className={`fixed inset-0 ${isTakeoverEmergency ? 'z-[110] bg-[#040D18]' : 'z-[90] bg-[#040D18]/95 backdrop-blur-md'} flex items-center justify-center p-6 sm:p-10 font-sans select-none`}
        >
          <div
            className={`tv-takeover-card relative w-full max-w-5xl rounded-3xl ${isTakeoverEmergency ? 'bg-[#2A0A0A]' : 'bg-[#0A1829]'} overflow-hidden text-center`}
            style={{
              border: `${isTakeoverEmergency ? 4 : 3}px solid ${theme.border}`,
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
      )}

      {paCaption && (
        <div
          data-testid="tv-pa-closed-caption"
          role="status"
          aria-live="polite"
          className="fixed inset-x-0 bottom-6 z-[115] flex justify-center px-6 pointer-events-none font-sans select-none"
        >
          <div
            className="tv-pa-caption-bar w-full max-w-5xl rounded-2xl bg-[#040D18]/95 px-6 py-4 flex items-center gap-4"
            style={{
              border: '2px solid #1054AE',
              boxShadow: '0 12px 40px rgba(4, 13, 24, 0.88)',
            }}
          >
            <span
              className="inline-flex items-center gap-2 shrink-0 px-3.5 py-1.5 rounded-full bg-[#0A1829] text-sm font-extrabold uppercase tracking-[0.14em] text-[#F2F7FF]"
              style={{ border: '1.5px solid #1054AE' }}
            >
              <Megaphone className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
              {isSpanishCaption ? 'Anuncio De Sala' : 'PA Announcement'}
            </span>
            <p
              className="font-bold text-[#F2F7FF] leading-snug break-words"
              style={{ fontSize: 'clamp(20px, 2.2vw, 30px)' }}
            >
              {paCaption.text}
            </p>
          </div>
        </div>
      )}

      {showCorporateRibbon && (
        <div
          data-testid="tv-corporate-sponsor-ribbon"
          role="region"
          aria-label="Event Sponsor Banner"
          className="fixed inset-x-0 top-0 z-[80] flex justify-center px-6 pt-3 pointer-events-none font-sans select-none"
        >
          <div
            className="w-full max-w-6xl rounded-2xl bg-[#040D18]/95 px-5 py-3 flex items-center justify-between gap-4"
            style={{
              border: '2px solid #1054AE',
              boxShadow: '0 10px 32px rgba(4, 13, 24, 0.85)',
            }}
          >
            <div className="flex items-center gap-3.5 min-w-0">
              {safeSponsorLogoUrl && (
                <img
                  src={safeSponsorLogoUrl}
                  alt={activeCorporateBanner.sponsor_name || activeCorporateBanner.organization_name || 'Event Sponsor'}
                  className="h-10 w-auto max-w-[140px] object-contain rounded bg-[#0D192E] px-2 py-1 border border-[#1E3A5F] shrink-0"
                />
              )}
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="px-2.5 py-0.5 rounded-full bg-[#1054AE] text-[11px] font-extrabold uppercase tracking-wider text-[#F2F7FF]">
                    {activeCorporateBanner.mode === 'charity_501c3' ? '501(c)(3) Charity Night' : 'Corporate Event'}
                  </span>
                  {(activeCorporateBanner.sponsor_name || activeCorporateBanner.organization_name) && (
                    <span className="text-sm sm:text-base font-extrabold text-[#F2F7FF] truncate">
                      {[activeCorporateBanner.sponsor_name, activeCorporateBanner.organization_name]
                        .filter(Boolean)
                        .filter((v, idx, arr) => arr.indexOf(v) === idx)
                        .join(' · ')}
                    </span>
                  )}
                </div>
                {(activeCorporateBanner.tv_banner_headline || activeCorporateBanner.event_name) && (
                  <p className="text-xs sm:text-sm font-semibold text-[#BDD0E2] truncate mt-0.5">
                    {activeCorporateBanner.tv_banner_headline || activeCorporateBanner.event_name}
                  </p>
                )}
              </div>
            </div>
            {activeCorporateBanner.event_name && activeCorporateBanner.tv_banner_headline && (
              <span className="hidden md:inline-flex px-3 py-1 rounded-xl bg-[#0D192E] border border-[#1E3A5F] text-xs font-bold text-[#F2F7FF] shrink-0">
                {activeCorporateBanner.event_name}
              </span>
            )}
          </div>
        </div>
      )}

      {audioBlocked && (
        <TvAudioUnlockBanner
          visible={audioBlocked}
          position="top"
          onUnlocked={onAudioUnlocked}
        />
      )}
    </>
  );
}
