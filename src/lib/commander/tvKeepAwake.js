/**
 * Dual-Layer TV Keep-Awake Engine (Fire TV Stick / Silk / Smart TVs / Tablets)
 *
 * Prevents poker-room TV displays from dimming, launching a screensaver, or
 * dropping into sleep mode while visible on screen.
 *
 * Strictly event-driven (zero polling intervals, zero background repair loops):
 *  - Layer 1: Screen Wake Lock API (`navigator.wakeLock.request('screen')`)
 *    with automatic bounded re-acquisition on sentinel `release`,
 *    `visibilitychange`, `focus`, `pageshow`, `fullscreenchange`, and
 *    remote/pointer user gestures.
 *  - Layer 2: Silent looping micro H.264 MP4 + VP8 WebM `<video>` element
 *    that holds Fire OS / Amazon Silk's native media playback wake-lock on
 *    devices where static web pages still trigger Fire OS screensaver/sleep
 *    or where `navigator.wakeLock` is missing or silently dropped.
 *
 * Observable state is exposed on `document.documentElement.dataset.tvWakeLock`
 * as `'screen+video' | 'screen' | 'video' | 'pending'`.
 */

export const KEEP_AWAKE_VIDEO_MP4_PATH = '/media/tv-keepawake.mp4';
export const KEEP_AWAKE_VIDEO_WEBM_PATH = '/media/tv-keepawake.webm';

export function resolveKeepAwakeMediaUrls(assetPrefix) {
  const raw = typeof assetPrefix === 'string'
    ? assetPrefix
    : (typeof process !== 'undefined' ? (process.env.NEXT_PUBLIC_COMMANDER_ASSET_PREFIX || '') : '');
  const prefix = raw.replace(/\/+$/, '');
  return {
    mp4: `${prefix}${KEEP_AWAKE_VIDEO_MP4_PATH}`,
    webm: `${prefix}${KEEP_AWAKE_VIDEO_WEBM_PATH}`,
  };
}

function computeWakeMode(screenLock, videoActive) {
  if (screenLock && videoActive) return 'screen+video';
  if (screenLock) return 'screen';
  if (videoActive) return 'video';
  return 'pending';
}

export function createTvKeepAwake({
  doc = typeof document !== 'undefined' ? document : null,
  win = typeof window !== 'undefined' ? window : null,
  nav = typeof navigator !== 'undefined' ? navigator : null,
  videoEl = null,
  onStateChange = null,
} = {}) {
  let started = false;
  let destroyed = false;
  let sentinel = null;
  let screenLock = false;
  let videoActive = false;
  let screenInFlight = false;
  let videoInFlight = false;
  let screenReleaseRetries = 0;
  let videoPauseRetries = 0;
  let lastEmittedMode = null;

  const isVisible = () => !doc || doc.visibilityState !== 'hidden';

  const getState = () => ({
    screenLock,
    videoActive,
    mode: computeWakeMode(screenLock, videoActive),
  });

  const syncState = () => {
    const state = getState();
    if (!destroyed && doc?.documentElement?.dataset) {
      doc.documentElement.dataset.tvWakeLock = state.mode;
    }
    if (state.mode !== lastEmittedMode) {
      lastEmittedMode = state.mode;
      if (typeof onStateChange === 'function') {
        try {
          onStateChange(state);
        } catch {
          // observer errors must never break wake-lock maintenance
        }
      }
    }
    return state;
  };

  const detachSentinel = (target) => {
    if (!target) return;
    try {
      target.removeEventListener?.('release', onSentinelRelease);
    } catch {
      // ignore
    }
  };

  const acquireScreenLock = () => {
    if (destroyed || !isVisible() || sentinel || screenInFlight) return;
    const req = nav?.wakeLock?.request;
    if (typeof req !== 'function') return;

    screenInFlight = true;
    let promise;
    try {
      promise = Promise.resolve(req.call(nav.wakeLock, 'screen'));
    } catch {
      screenInFlight = false;
      screenLock = false;
      syncState();
      return;
    }

    promise
      .then((acquired) => {
        screenInFlight = false;
        if (!acquired) {
          screenLock = false;
          syncState();
          return;
        }
        if (destroyed || !isVisible()) {
          try {
            Promise.resolve(acquired.release?.()).catch(() => {});
          } catch {
            // ignore
          }
          screenLock = false;
          syncState();
          return;
        }
        sentinel = acquired;
        try {
          acquired.addEventListener?.('release', onSentinelRelease);
        } catch {
          // ignore
        }
        screenLock = true;
        syncState();
      })
      .catch(() => {
        screenInFlight = false;
        screenLock = false;
        syncState();
      });
  };

  function onSentinelRelease() {
    const prev = sentinel;
    sentinel = null;
    detachSentinel(prev);
    screenLock = false;
    if (destroyed) return;
    syncState();
    // Bounded single auto-reacquire if the OS dropped the lock while still visible.
    if (isVisible() && screenReleaseRetries < 1) {
      screenReleaseRetries += 1;
      acquireScreenLock();
    }
  }

  const configureVideoElement = () => {
    if (!videoEl) return;
    try {
      videoEl.muted = true;
      videoEl.defaultMuted = true;
      videoEl.loop = true;
      videoEl.playsInline = true;
      if ('disableRemotePlayback' in videoEl) {
        videoEl.disableRemotePlayback = true;
      }
    } catch {
      // ignore read-only properties in restricted DOM shims
    }
  };

  const ensureVideoPlaying = () => {
    if (destroyed || !isVisible() || !videoEl || videoInFlight) return;
    if (typeof videoEl.play !== 'function') return;

    configureVideoElement();
    if (videoEl.paused === false && !videoEl.ended) {
      videoActive = true;
      syncState();
      return;
    }

    videoInFlight = true;
    let playResult;
    try {
      playResult = videoEl.play();
    } catch {
      videoInFlight = false;
      videoActive = false;
      syncState();
      return;
    }

    Promise.resolve(playResult)
      .then(() => {
        videoInFlight = false;
        if (destroyed || !isVisible()) {
          try {
            videoEl.pause?.();
          } catch {
            // ignore
          }
          videoActive = false;
          syncState();
          return;
        }
        videoActive = true;
        videoPauseRetries = 0;
        syncState();
      })
      .catch(() => {
        videoInFlight = false;
        videoActive = false;
        syncState();
      });
  };

  const onVideoPlaying = () => {
    if (destroyed) return;
    videoActive = true;
    videoPauseRetries = 0;
    syncState();
  };

  const onVideoPause = () => {
    if (destroyed) return;
    videoActive = false;
    syncState();
    if (isVisible() && !videoEl?.ended && videoPauseRetries < 1) {
      videoPauseRetries += 1;
      ensureVideoPlaying();
    }
  };

  const onVideoEnded = () => {
    if (destroyed || !videoEl) return;
    videoActive = false;
    if (isVisible() && videoPauseRetries < 1) {
      videoPauseRetries += 1;
      try {
        videoEl.currentTime = 0;
      } catch {
        // ignore
      }
      ensureVideoPlaying();
    } else {
      syncState();
    }
  };

  const onVideoError = () => {
    if (destroyed) return;
    videoInFlight = false;
    videoActive = false;
    syncState();
  };

  const engage = ({ resetRetries = false } = {}) => {
    if (destroyed) return;
    if (!isVisible()) {
      syncState();
      return;
    }
    if (resetRetries) {
      screenReleaseRetries = 0;
      videoPauseRetries = 0;
    }
    acquireScreenLock();
    ensureVideoPlaying();
    syncState();
  };

  const onVisibilityChange = () => {
    if (destroyed) return;
    if (isVisible()) {
      engage({ resetRetries: true });
    } else {
      screenLock = false;
      syncState();
    }
  };

  const onRecoveryEvent = () => {
    if (destroyed || !isVisible()) return;
    if (!screenLock || !videoActive) {
      engage({ resetRetries: true });
    }
  };

  const start = () => {
    if (started || destroyed) return;
    started = true;
    configureVideoElement();

    doc?.addEventListener?.('visibilitychange', onVisibilityChange);
    doc?.addEventListener?.('fullscreenchange', onRecoveryEvent);
    doc?.addEventListener?.('webkitfullscreenchange', onRecoveryEvent);
    doc?.addEventListener?.('click', onRecoveryEvent, { capture: true, passive: true });
    doc?.addEventListener?.('keydown', onRecoveryEvent, { capture: true, passive: true });
    doc?.addEventListener?.('pointerdown', onRecoveryEvent, { capture: true, passive: true });
    win?.addEventListener?.('focus', onRecoveryEvent);
    win?.addEventListener?.('pageshow', onRecoveryEvent);

    if (videoEl) {
      videoEl.addEventListener?.('playing', onVideoPlaying);
      videoEl.addEventListener?.('pause', onVideoPause);
      videoEl.addEventListener?.('ended', onVideoEnded);
      videoEl.addEventListener?.('error', onVideoError);
    }

    engage({ resetRetries: true });
  };

  const nudge = () => {
    if (!started || destroyed) return;
    engage({ resetRetries: true });
  };

  const destroy = () => {
    if (destroyed) return;
    destroyed = true;

    doc?.removeEventListener?.('visibilitychange', onVisibilityChange);
    doc?.removeEventListener?.('fullscreenchange', onRecoveryEvent);
    doc?.removeEventListener?.('webkitfullscreenchange', onRecoveryEvent);
    doc?.removeEventListener?.('click', onRecoveryEvent, true);
    doc?.removeEventListener?.('keydown', onRecoveryEvent, true);
    doc?.removeEventListener?.('pointerdown', onRecoveryEvent, true);
    win?.removeEventListener?.('focus', onRecoveryEvent);
    win?.removeEventListener?.('pageshow', onRecoveryEvent);

    if (videoEl) {
      videoEl.removeEventListener?.('playing', onVideoPlaying);
      videoEl.removeEventListener?.('pause', onVideoPause);
      videoEl.removeEventListener?.('ended', onVideoEnded);
      videoEl.removeEventListener?.('error', onVideoError);
      try {
        videoEl.pause?.();
      } catch {
        // ignore
      }
    }

    const activeSentinel = sentinel;
    sentinel = null;
    detachSentinel(activeSentinel);
    if (activeSentinel) {
      try {
        Promise.resolve(activeSentinel.release?.()).catch(() => {});
      } catch {
        // ignore
      }
    }

    screenLock = false;
    videoActive = false;
    if (doc?.documentElement?.dataset) {
      delete doc.documentElement.dataset.tvWakeLock;
    }
  };

  return { start, nudge, destroy, getState };
}
