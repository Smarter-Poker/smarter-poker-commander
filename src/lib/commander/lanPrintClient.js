/**
 * Browser Client For Club Commander Universal Localhost LAN (:9100) Print & Cash-Drawer Bridge
 *
 * Communicates strictly with `http://127.0.0.1:18100` using the operator's
 * paired `X-Bridge-Token` header for direct ESC/POS TCP :9100 thermal printing
 * and RJ11 cash-drawer solenoid kick pulses (`ESC p 0 25 250`).
 */

import { isClubJaqkDemoBrowserSession } from './clubJaqkDemoSession';

export const LAN_BRIDGE_BASE_URL = 'http://127.0.0.1:18100';
export const LAN_BRIDGE_TOKEN_STORAGE_KEY = 'commander_lan_bridge_token';
export const LAN_BRIDGE_PRINTER_IP_KEY = 'commander_lan_bridge_printer_ip';

function getSafeLocalStorage() {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage || null;
  } catch {
    return null;
  }
}

export function isValidPrivateLanIpv4(value) {
  const raw = String(value || '').trim();
  if (!raw) return false;
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(raw);
  if (!match) return false;

  const octets = [];
  for (let i = 1; i <= 4; i += 1) {
    const part = match[i];
    if (part.length > 1 && part.startsWith('0')) return false;
    const num = Number(part);
    if (!Number.isInteger(num) || num < 0 || num > 255) return false;
    octets.push(num);
  }

  const [a, b, c, d] = octets;
  if (a === 192 && b === 168) return d >= 1 && d <= 254;
  if (a === 10) {
    if (b === 0 && c === 0 && d === 0) return false;
    if (b === 255 && c === 255 && d === 255) return false;
    return d >= 1 && d <= 254;
  }
  if (a === 172 && b >= 16 && b <= 31) {
    if (b === 16 && c === 0 && d === 0) return false;
    if (b === 31 && c === 255 && d === 255) return false;
    return d >= 1 && d <= 254;
  }
  return false;
}

export function getSavedLanBridgeConfig(storage = getSafeLocalStorage()) {
  if (!storage) return { printerIp: '', bridgeToken: '' };
  try {
    return {
      printerIp: String(storage.getItem(LAN_BRIDGE_PRINTER_IP_KEY) || '').trim(),
      bridgeToken: String(storage.getItem(LAN_BRIDGE_TOKEN_STORAGE_KEY) || '').trim(),
    };
  } catch {
    return { printerIp: '', bridgeToken: '' };
  }
}

export function saveLanBridgeConfig({ printerIp, bridgeToken } = {}, storage = getSafeLocalStorage()) {
  if (!storage) return false;
  try {
    if (printerIp !== undefined) {
      const cleanIp = String(printerIp || '').trim();
      if (cleanIp) storage.setItem(LAN_BRIDGE_PRINTER_IP_KEY, cleanIp);
      else storage.removeItem(LAN_BRIDGE_PRINTER_IP_KEY);
    }
    if (bridgeToken !== undefined) {
      const cleanTok = String(bridgeToken || '').trim();
      if (cleanTok) storage.setItem(LAN_BRIDGE_TOKEN_STORAGE_KEY, cleanTok);
      else storage.removeItem(LAN_BRIDGE_TOKEN_STORAGE_KEY);
    }
    return true;
  } catch {
    return false;
  }
}

function encodePayloadBase64(payloadBase64) {
  if (typeof payloadBase64 === 'string') return payloadBase64.trim();
  if (payloadBase64 instanceof Uint8Array) {
    if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
      return Buffer.from(payloadBase64.buffer, payloadBase64.byteOffset, payloadBase64.byteLength).toString('base64');
    }
    let binary = '';
    for (let i = 0; i < payloadBase64.length; i += 1) {
      binary += String.fromCharCode(payloadBase64[i]);
    }
    return btoa(binary);
  }
  return '';
}

function browserFetchOptions() {
  return typeof window !== 'undefined' ? { mode: 'cors', cache: 'no-store' } : {};
}

/**
 * Probes `http://127.0.0.1:18100/health` to verify whether the LAN Print Bridge
 * daemon is running locally and whether the stored `X-Bridge-Token` is paired.
 */
export async function probeLanPrintBridge({
  bridgeToken,
  baseUrl = LAN_BRIDGE_BASE_URL,
  timeoutMs = 1200,
  fetchImpl = typeof fetch === 'function' ? fetch : null,
} = {}) {
  if (baseUrl === LAN_BRIDGE_BASE_URL && typeof window !== 'undefined' && isClubJaqkDemoBrowserSession()) {
    return { available: false, paired: false, mode: 'demo-virtual', version: '', capabilities: null, error: 'Virtual Browser Print Preview Active' };
  }
  if (!fetchImpl) {
    return { available: false, paired: false, version: '', capabilities: null, error: 'Fetch Unavailable' };
  }
  const saved = getSavedLanBridgeConfig();
  const token = bridgeToken !== undefined ? String(bridgeToken || '').trim() : saved.bridgeToken;
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), Math.max(200, Number(timeoutMs) || 1200)) : null;

  try {
    const headers = { Accept: 'application/json' };
    if (token) headers['X-Bridge-Token'] = token;
    const res = await fetchImpl(`${String(baseUrl).replace(/\/+$/, '')}/health`, {
      method: 'GET',
      ...browserFetchOptions(),
      headers,
      ...(ctrl ? { signal: ctrl.signal } : {}),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.ok) {
      return {
        available: false,
        paired: false,
        version: '',
        capabilities: null,
        error: json?.error || `Bridge HTTP ${res.status}`,
      };
    }
    return {
      available: true,
      paired: Boolean(json.paired),
      mode: json.mode || 'lan-daemon',
      version: typeof json.version === 'string' ? json.version : '',
      tokenRequired: json.tokenRequired !== false,
      capabilities: json.capabilities && typeof json.capabilities === 'object' ? json.capabilities : null,
    };
  } catch (err) {
    return {
      available: false,
      paired: false,
      version: '',
      capabilities: null,
      error: err?.name === 'AbortError' ? 'Bridge Probe Timed Out' : 'LAN Print Bridge Offline',
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Streams raw base64 ESC/POS bytes through `127.0.0.1:18100/print` to a private
 * RFC1918 Ethernet receipt printer on TCP port 9100.
 */
export async function sendLanEscPosPrint({
  printerIp,
  payloadBase64,
  bridgeToken,
  openDrawer = false,
  baseUrl = LAN_BRIDGE_BASE_URL,
  timeoutMs = 5000,
  fetchImpl = typeof fetch === 'function' ? fetch : null,
} = {}) {
  if (baseUrl === LAN_BRIDGE_BASE_URL && typeof window !== 'undefined' && isClubJaqkDemoBrowserSession()) {
    return { ok: false, printed: false, code: 'DEMO_VIRTUAL_PREVIEW', error: 'Virtual Browser Print Preview Active' };
  }
  if (!fetchImpl) {
    return { ok: false, printed: false, error: 'Fetch Unavailable' };
  }
  const saved = getSavedLanBridgeConfig();
  const resolvedIp = String(printerIp || saved.printerIp || '').trim();
  const resolvedToken = String(bridgeToken ?? saved.bridgeToken ?? '').trim();
  const encoded = encodePayloadBase64(payloadBase64);

  if (!isValidPrivateLanIpv4(resolvedIp)) {
    return {
      ok: false,
      printed: false,
      code: 'INVALID_PRINTER_IP',
      error: 'Printer IP Must Be A Private LAN IPv4 Address',
    };
  }
  if (!resolvedToken) {
    return {
      ok: false,
      printed: false,
      code: 'BRIDGE_TOKEN_REQUIRED',
      error: 'LAN Bridge Pairing Token Is Required',
    };
  }
  if (!encoded) {
    return {
      ok: false,
      printed: false,
      code: 'MISSING_PAYLOAD',
      error: 'ESC/POS Print Payload Is Required',
    };
  }

  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), Math.max(500, Number(timeoutMs) || 5000)) : null;

  try {
    const res = await fetchImpl(`${String(baseUrl).replace(/\/+$/, '')}/print`, {
      method: 'POST',
      ...browserFetchOptions(),
      headers: {
        'Content-Type': 'application/json',
        'X-Bridge-Token': resolvedToken,
      },
      body: JSON.stringify({
        printerIp: resolvedIp,
        port: 9100,
        payloadBase64: encoded,
        ...(openDrawer ? { openDrawer: true } : {}),
      }),
      ...(ctrl ? { signal: ctrl.signal } : {}),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.ok) {
      return {
        ok: false,
        printed: false,
        status: res.status,
        code: json?.code || 'PRINT_FAILED',
        error: json?.error || `LAN Print Bridge Error (${res.status})`,
      };
    }
    return {
      ok: true,
      printed: true,
      printerIp: json.printerIp || resolvedIp,
      port: 9100,
      bytesWritten: Number(json.bytesWritten) || 0,
    };
  } catch (err) {
    return {
      ok: false,
      printed: false,
      code: err?.name === 'AbortError' ? 'BRIDGE_TIMEOUT' : 'BRIDGE_UNREACHABLE',
      error: err?.name === 'AbortError' ? 'LAN Print Request Timed Out' : 'Could Not Connect To Localhost LAN Print Bridge',
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Triggers an RJ11 cash-drawer solenoid kick pulse (`ESC p 0 25 250`) on a
 * private RFC1918 LAN receipt printer via `127.0.0.1:18100/kick-drawer`.
 */
export async function kickLanCashDrawer({
  printerIp,
  bridgeToken,
  pin = 0,
  baseUrl = LAN_BRIDGE_BASE_URL,
  timeoutMs = 4500,
  fetchImpl = typeof fetch === 'function' ? fetch : null,
} = {}) {
  if (baseUrl === LAN_BRIDGE_BASE_URL && typeof window !== 'undefined' && isClubJaqkDemoBrowserSession()) {
    return { ok: false, kicked: false, code: 'DEMO_VIRTUAL_PREVIEW', error: 'Virtual Browser Print Preview Active' };
  }
  if (!fetchImpl) {
    return { ok: false, kicked: false, error: 'Fetch Unavailable' };
  }
  const saved = getSavedLanBridgeConfig();
  const resolvedIp = String(printerIp || saved.printerIp || '').trim();
  const resolvedToken = String(bridgeToken ?? saved.bridgeToken ?? '').trim();
  const resolvedPin = Number(pin) === 1 ? 1 : 0;

  if (!isValidPrivateLanIpv4(resolvedIp)) {
    return {
      ok: false,
      kicked: false,
      code: 'INVALID_PRINTER_IP',
      error: 'Printer IP Must Be A Private LAN IPv4 Address',
    };
  }
  if (!resolvedToken) {
    return {
      ok: false,
      kicked: false,
      code: 'BRIDGE_TOKEN_REQUIRED',
      error: 'LAN Bridge Pairing Token Is Required',
    };
  }

  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), Math.max(500, Number(timeoutMs) || 4500)) : null;

  try {
    const res = await fetchImpl(`${String(baseUrl).replace(/\/+$/, '')}/kick-drawer`, {
      method: 'POST',
      ...browserFetchOptions(),
      headers: {
        'Content-Type': 'application/json',
        'X-Bridge-Token': resolvedToken,
      },
      body: JSON.stringify({
        printerIp: resolvedIp,
        port: 9100,
        pin: resolvedPin,
      }),
      ...(ctrl ? { signal: ctrl.signal } : {}),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.ok) {
      return {
        ok: false,
        kicked: false,
        status: res.status,
        code: json?.code || 'DRAWER_KICK_FAILED',
        error: json?.error || `Cash Drawer Kick Failed (${res.status})`,
      };
    }
    return {
      ok: true,
      kicked: true,
      pin: resolvedPin,
      printerIp: json.printerIp || resolvedIp,
      port: 9100,
    };
  } catch (err) {
    return {
      ok: false,
      kicked: false,
      code: err?.name === 'AbortError' ? 'BRIDGE_TIMEOUT' : 'BRIDGE_UNREACHABLE',
      error: err?.name === 'AbortError' ? 'Cash Drawer Kick Timed Out' : 'Could Not Connect To Localhost LAN Print Bridge',
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
