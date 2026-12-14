/**
 * Per-desk preference for the M280v2 hands-free trigger: when on, placing an
 * ID on the flatbed glass scans it automatically (no Scan click, no button).
 *
 * Stored per browser (each desk terminal decides for itself). The key matches
 * the one Desk Station Profiles writes, so applying a station profile later
 * sets this same switch. Defaults to ON; only an explicit '0' turns it off.
 */
export const FLATBED_AUTO_TRIGGER_KEY = 'commander_flatbed_auto_trigger';

function safeStorage(storage) {
  if (storage !== undefined) return storage;
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage || null;
  } catch {
    return null;
  }
}

export function readFlatbedAutoTrigger(storage) {
  const ls = safeStorage(storage);
  if (!ls) return true;
  try {
    return ls.getItem(FLATBED_AUTO_TRIGGER_KEY) !== '0';
  } catch {
    return true;
  }
}

export function writeFlatbedAutoTrigger(enabled, storage) {
  const ls = safeStorage(storage);
  if (!ls) return;
  try {
    ls.setItem(FLATBED_AUTO_TRIGGER_KEY, enabled ? '1' : '0');
  } catch {
    // Private mode / quota: the in-memory scanner setting still applies.
  }
}

/** Applies the saved desk preference to a shared flatbed session (older sessions without setAutoTrigger are ignored). */
export function applyFlatbedAutoTrigger(flatbed, storage) {
  const enabled = readFlatbedAutoTrigger(storage);
  if (flatbed && typeof flatbed.setAutoTrigger === 'function') flatbed.setAutoTrigger(enabled);
  return enabled;
}
