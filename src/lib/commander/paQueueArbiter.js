/**
 * Club Commander PA Priority Queue Arbiter, Ambient Audio Ducking & Closed-Caption Bus
 *
 * Coordinates overlapping tournament clock alerts, emergency room notices,
 * floor PA broadcasts, waitlist seat calls, and promotional chimes so lower-priority
 * calls never talk over critical floor or clock announcements.
 *
 * Features:
 *   - 5-tier strict priority preemption & FIFO queueing (`PA_PRIORITY`)
 *   - Synchronous zero-tick start when idle (preserves synchronous unit tests & user-gesture audio unlock)
 *   - Automatic preemption of lower-priority preemptible tasks (`EMERGENCY` / `CLOCK_CRITICAL`)
 *   - TTL expiration pruning (`ttlMs`) and inter-announcement breathing gap (`gapMs`)
 *   - Ambient `<audio data-commander-ambient="true">` ducking & `PA_DUCK_EVENT` dispatch
 *   - Cross-tab & local TV closed-caption bus (`PA_CAPTION_EVENT` + `BroadcastChannel`)
 */

export const PA_PRIORITY = Object.freeze({
  EMERGENCY: 100,
  CLOCK_CRITICAL: 80,
  CLOCK_LEVEL: 60,
  WAITLIST: 40,
  PROMO: 20,
});

export const PA_DUCK_EVENT = 'commander-pa-duck';
export const PA_CAPTION_EVENT = 'commander-pa-caption';
export const PA_BROADCAST_CHANNEL = 'commander_pa_arbiter_v1';

let activeTask = null;
let gapTimer = null;
let taskSeq = 0;
let captionSeq = 0;
let lastCaption = null;
let duckState = { active: false, gain: 1.0 };
const pendingQueue = [];
let ambientBaseVolumes = new WeakMap();

let broadcastChannel = null;
let broadcastChannelCtor = null;

function resolveBroadcastChannelCtor() {
  if (typeof window !== 'undefined' && typeof window.BroadcastChannel === 'function') {
    return window.BroadcastChannel;
  }
  if (typeof BroadcastChannel === 'function') {
    return BroadcastChannel;
  }
  return null;
}

export function ensurePaCaptionBridge() {
  if (typeof window === 'undefined') return null;
  const Ctor = resolveBroadcastChannelCtor();
  if (!Ctor) return null;
  if (broadcastChannel && broadcastChannelCtor === Ctor) {
    return broadcastChannel;
  }
  if (broadcastChannel) {
    try { broadcastChannel.close?.(); } catch { /* ignore */ }
    broadcastChannel = null;
  }
  try {
    const ch = new Ctor(PA_BROADCAST_CHANNEL);
    ch.onmessage = (evt) => {
      const msg = evt?.data;
      if (!msg || msg.type !== 'pa_caption' || !msg.detail || !msg.detail.text) return;
      if (lastCaption && lastCaption.id === msg.detail.id) return;
      lastCaption = msg.detail;
      if (typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
        try {
          window.dispatchEvent(new CustomEvent(PA_CAPTION_EVENT, { detail: msg.detail }));
        } catch { /* ignore */ }
      }
    };
    broadcastChannel = ch;
    broadcastChannelCtor = Ctor;
    return ch;
  } catch {
    broadcastChannel = null;
    broadcastChannelCtor = null;
    return null;
  }
}

export function getLastPaCaption() {
  return lastCaption;
}

export function emitPaCaption({
  text,
  clipKey = null,
  voiceId = null,
  priority = PA_PRIORITY.CLOCK_LEVEL,
  durationMs = 5500,
} = {}) {
  const cleanText = String(text || '').replace(/\s+/g, ' ').trim();
  if (!cleanText) return null;

  const parsedDuration = Number(durationMs);
  const safeDuration = Number.isFinite(parsedDuration) && parsedDuration > 0
    ? Math.min(30000, Math.round(parsedDuration))
    : 5500;
  const parsedPriority = Number(priority);
  const safePriority = Number.isFinite(parsedPriority) ? parsedPriority : PA_PRIORITY.CLOCK_LEVEL;

  captionSeq += 1;
  const detail = {
    id: `pa-cap-${Date.now()}-${captionSeq}`,
    text: cleanText,
    clipKey: clipKey ? String(clipKey) : null,
    voiceId: voiceId ? String(voiceId) : null,
    priority: safePriority,
    at: new Date().toISOString(),
    durationMs: safeDuration,
  };

  lastCaption = detail;

  if (typeof window !== 'undefined') {
    if (typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
      try {
        window.dispatchEvent(new CustomEvent(PA_CAPTION_EVENT, { detail }));
      } catch {
        // ignore event dispatch errors
      }
    }
    try {
      const ch = ensurePaCaptionBridge();
      if (ch && typeof ch.postMessage === 'function') {
        ch.postMessage({ type: 'pa_caption', detail });
      }
    } catch {
      // ignore BroadcastChannel errors in SSR/jsdom/sandboxed contexts
    }
  }

  return detail;
}

export function getPaDuckState() {
  return { ...duckState };
}

export function setPaDucking(active, gain = 0.2) {
  const isActive = Boolean(active);
  const parsedGain = Number(gain);
  const safeGain = Number.isFinite(parsedGain) ? Math.min(1, Math.max(0, parsedGain)) : 0.2;
  const effectiveGain = isActive ? safeGain : 1.0;

  duckState = { active: isActive, gain: effectiveGain };

  if (typeof document !== 'undefined' && typeof document.querySelectorAll === 'function') {
    try {
      const ambientEls = document.querySelectorAll('audio[data-commander-ambient="true"]');
      if (ambientEls && typeof ambientEls.forEach === 'function') {
        ambientEls.forEach((el) => {
          if (!el || typeof el !== 'object') return;
          if (isActive) {
            if (!ambientBaseVolumes.has(el)) {
              const curVol = Number(el.volume);
              ambientBaseVolumes.set(el, Number.isFinite(curVol) ? Math.min(1, Math.max(0, curVol)) : 1.0);
            }
            const baseVol = ambientBaseVolumes.get(el) ?? 1.0;
            try { el.volume = Math.min(baseVol, effectiveGain); } catch { /* ignore */ }
          } else {
            const restoreVol = ambientBaseVolumes.has(el) ? ambientBaseVolumes.get(el) : 1.0;
            ambientBaseVolumes.delete(el);
            try { el.volume = restoreVol; } catch { /* ignore */ }
          }
        });
      }
    } catch {
      // ignore DOM query errors
    }
  }

  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
    try {
      window.dispatchEvent(new CustomEvent(PA_DUCK_EVENT, {
        detail: { active: isActive, gain: effectiveGain },
      }));
    } catch {
      // ignore event dispatch errors
    }
  }

  return duckState;
}

function pruneExpiredQueue(nowMs = Date.now()) {
  for (let i = pendingQueue.length - 1; i >= 0; i -= 1) {
    const item = pendingQueue[i];
    if (nowMs - item.enqueuedAt > item.ttlMs) {
      pendingQueue.splice(i, 1);
      item.deferred?.resolve(false);
    }
  }
}

function insertIntoPriorityQueue(entry) {
  let idx = pendingQueue.length;
  for (let i = 0; i < pendingQueue.length; i += 1) {
    if (entry.priority > pendingQueue[i].priority) {
      idx = i;
      break;
    }
  }
  pendingQueue.splice(idx, 0, entry);
}

function scheduleNextAfterGap(gapMs) {
  pruneExpiredQueue(Date.now());
  if (activeTask || gapTimer || pendingQueue.length === 0) return;

  const safeGap = Number.isFinite(Number(gapMs)) && Number(gapMs) >= 0
    ? Math.round(Number(gapMs))
    : 400;

  if (safeGap === 0) {
    const next = pendingQueue.shift();
    if (next) executeQueueEntry(next);
    return;
  }

  gapTimer = setTimeout(() => {
    gapTimer = null;
    pruneExpiredQueue(Date.now());
    if (activeTask || pendingQueue.length === 0) return;
    const next = pendingQueue.shift();
    if (next) executeQueueEntry(next);
  }, safeGap);
}

function executeQueueEntry(entry) {
  const running = {
    id: entry.id,
    priority: entry.priority,
    preemptible: entry.preemptible,
    label: entry.label,
    gapMs: entry.gapMs,
    cancel: null,
    cancelled: false,
  };
  activeTask = running;

  const settleRunning = () => {
    if (activeTask === running) {
      activeTask = null;
      scheduleNextAfterGap(running.gapMs);
    }
  };

  let out;
  try {
    out = entry.runFn();
  } catch (err) {
    settleRunning();
    if (entry.deferred) {
      entry.deferred.resolve(false);
      return undefined;
    }
    throw err;
  }

  if (out && typeof out === 'object' && typeof out.promise?.then === 'function') {
    running.cancel = typeof out.cancel === 'function' ? out.cancel : null;
    if (running.cancelled && running.cancel) {
      try { running.cancel(); } catch { /* ignore */ }
    }
    out.promise.then(
      (val) => {
        settleRunning();
        entry.deferred?.resolve(val);
      },
      () => {
        settleRunning();
        entry.deferred?.resolve(false);
      }
    );
    if (entry.deferred) return entry.deferred.promise;
    return out.result !== undefined ? out.result : out.promise;
  }

  if (out && typeof out.then === 'function') {
    out.then(
      (val) => {
        settleRunning();
        entry.deferred?.resolve(val);
      },
      () => {
        settleRunning();
        entry.deferred?.resolve(false);
      }
    );
    return entry.deferred ? entry.deferred.promise : out;
  }

  settleRunning();
  entry.deferred?.resolve(out);
  return entry.deferred ? entry.deferred.promise : out;
}

export function isPaQueueBusy() {
  return Boolean(activeTask);
}

export function getPaQueueDepth() {
  pruneExpiredQueue(Date.now());
  return pendingQueue.length;
}

export function enqueuePaTask(
  runFn,
  {
    priority = PA_PRIORITY.CLOCK_LEVEL,
    ttlMs = 12000,
    gapMs = 400,
    preemptible = true,
    label = '',
  } = {}
) {
  if (typeof runFn !== 'function') return false;

  const nowMs = Date.now();
  pruneExpiredQueue(nowMs);

  const parsedPriority = Number(priority);
  const safePriority = Number.isFinite(parsedPriority) ? parsedPriority : PA_PRIORITY.CLOCK_LEVEL;
  const parsedTtl = Number(ttlMs);
  const safeTtl = Number.isFinite(parsedTtl) && parsedTtl > 0 ? Math.round(parsedTtl) : 12000;
  const parsedGap = Number(gapMs);
  const safeGap = Number.isFinite(parsedGap) && parsedGap >= 0 ? Math.round(parsedGap) : 400;

  taskSeq += 1;
  const entry = {
    id: `pa-task-${taskSeq}`,
    runFn,
    priority: safePriority,
    ttlMs: safeTtl,
    gapMs: safeGap,
    preemptible: preemptible !== false,
    label: String(label || ''),
    enqueuedAt: nowMs,
    deferred: null,
  };

  if (activeTask) {
    if (safePriority > activeTask.priority && activeTask.preemptible !== false) {
      if (gapTimer) {
        clearTimeout(gapTimer);
        gapTimer = null;
      }
      const preempted = activeTask;
      activeTask = null;
      preempted.cancelled = true;
      try {
        preempted.cancel?.();
      } catch {
        // ignore cancel callback errors
      }
      return executeQueueEntry(entry);
    }

    let resolveDeferred;
    const promise = new Promise((resolve) => {
      resolveDeferred = resolve;
    });
    entry.deferred = { promise, resolve: resolveDeferred };
    insertIntoPriorityQueue(entry);
    return promise;
  }

  if (gapTimer && pendingQueue.length > 0) {
    if (safePriority > pendingQueue[0].priority && safePriority >= PA_PRIORITY.CLOCK_CRITICAL) {
      clearTimeout(gapTimer);
      gapTimer = null;
      return executeQueueEntry(entry);
    }
    let resolveDeferred;
    const promise = new Promise((resolve) => {
      resolveDeferred = resolve;
    });
    entry.deferred = { promise, resolve: resolveDeferred };
    insertIntoPriorityQueue(entry);
    return promise;
  }

  if (gapTimer) {
    clearTimeout(gapTimer);
    gapTimer = null;
  }

  return executeQueueEntry(entry);
}

export function resetPaQueueArbiter() {
  if (gapTimer) {
    clearTimeout(gapTimer);
    gapTimer = null;
  }
  if (activeTask) {
    const prev = activeTask;
    activeTask = null;
    prev.cancelled = true;
    try { prev.cancel?.(); } catch { /* ignore */ }
  }
  while (pendingQueue.length > 0) {
    const item = pendingQueue.shift();
    item?.deferred?.resolve(false);
  }
  lastCaption = null;
  duckState = { active: false, gain: 1.0 };
  ambientBaseVolumes = new WeakMap();
  if (broadcastChannel) {
    try { broadcastChannel.close?.(); } catch { /* ignore */ }
    broadcastChannel = null;
    broadcastChannelCtor = null;
  }
}

const paQueueArbiter = {
  PA_PRIORITY,
  PA_DUCK_EVENT,
  PA_CAPTION_EVENT,
  PA_BROADCAST_CHANNEL,
  emitPaCaption,
  getLastPaCaption,
  ensurePaCaptionBridge,
  setPaDucking,
  getPaDuckState,
  enqueuePaTask,
  isPaQueueBusy,
  getPaQueueDepth,
  resetPaQueueArbiter,
};

export default paQueueArbiter;
