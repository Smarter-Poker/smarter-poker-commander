#!/usr/bin/env node
/**
 * Club Commander Universal Localhost LAN Ethernet (:9100) Print & RJ11 Cash-Drawer Bridge
 *
 * Clean, zero-dependency Node 20+ companion daemon for cage PCs, Mac Minis, and
 * dedicated print stations. Binds strictly to 127.0.0.1:18100 (never 0.0.0.0).
 *
 * Security Guarantees:
 *   1. Loopback-only bind (127.0.0.1:18100) so LAN peers cannot invoke HTTP routes.
 *   2. Strict CORS Origin allowlist + Private Network Access headers.
 *   3. Timing-safe X-Bridge-Token shared pairing token required on all mutating
 *      endpoints (/print, /print-raw, /kick-drawer) to block cross-site / SSRF abuse.
 *   4. Strict RFC1918 private IPv4 target validation on TCP port 9100 only
 *      (blocks loopback, link-local 169.254.x.x cloud metadata, public IPs, DNS
 *      hostnames, and non-9100 ports).
 */
import http from 'node:http';
import net from 'node:net';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const BRIDGE_HOST = '127.0.0.1';
export const DEFAULT_BRIDGE_PORT = 18100;
export const PRINTER_TCP_PORT = 9100;
export const SOCKET_TIMEOUT_MS = 4000;
export const MAX_BODY_BYTES = 2 * 1024 * 1024;
export const BRIDGE_VERSION = '2.0.0';

// Standard ESC/POS RJ11 solenoid kick pulses: ESC p m t1 t2 (25 * 2ms = 50ms on, 250 * 2ms = 500ms off)
export const DRAWER_KICK_PIN0 = Buffer.from([0x1b, 0x70, 0x00, 0x19, 0xfa]);
export const DRAWER_KICK_PIN1 = Buffer.from([0x1b, 0x70, 0x01, 0x19, 0xfa]);

export const ALLOWED_ORIGINS = Object.freeze([
  'https://commander.smarter.poker',
  'https://smarter.poker',
  'http://localhost:3001',
  'http://localhost:3000',
]);

const ALLOWED_ORIGIN_SET = new Set(ALLOWED_ORIGINS);

/**
 * Validates that an IP string is a literal RFC1918 private LAN IPv4 host address
 * (10.x.x.x, 172.16-31.x.x, 192.168.x.1-254) — never loopback, link-local,
 * broadcast, unspecified, public IP, or DNS hostname.
 */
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
  if (a === 192 && b === 168) {
    return d >= 1 && d <= 254;
  }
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

/**
 * Validates printer IP and strict TCP port 9100 target.
 */
export function validatePrinterTarget(rawIp, rawPort = PRINTER_TCP_PORT) {
  const printerIp = String(rawIp || '').trim();
  if (!isValidPrivateLanIpv4(printerIp)) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_PRINTER_IP',
      error: 'Printer IP Must Be A Valid RFC1918 Private LAN IPv4 Address',
    };
  }
  const port = rawPort === undefined || rawPort === null || rawPort === ''
    ? PRINTER_TCP_PORT
    : Number(rawPort);
  if (!Number.isInteger(port) || port !== PRINTER_TCP_PORT) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_PRINTER_PORT',
      error: 'Printer Port Must Be TCP 9100',
    };
  }
  return { ok: true, printerIp, port: PRINTER_TCP_PORT };
}

/**
 * Constant-time comparison of presented X-Bridge-Token against configured secret.
 */
export function verifyBridgeToken(presentedToken, expectedToken) {
  if (typeof expectedToken !== 'string' || expectedToken.trim().length < 12) return false;
  if (typeof presentedToken !== 'string' || !presentedToken.trim()) return false;
  const hashA = crypto.createHash('sha256').update(presentedToken.trim(), 'utf8').digest();
  const hashB = crypto.createHash('sha256').update(expectedToken.trim(), 'utf8').digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

/**
 * Resolve or persist a local machine pairing token (mode 0600) when not supplied via env/CLI.
 */
export function resolveOrCreateBridgeToken({ env = process.env, argv = process.argv, tokenFilePath = null } = {}) {
  for (const arg of argv || []) {
    if (typeof arg === 'string' && arg.startsWith('--token=')) {
      const cliToken = arg.slice('--token='.length).trim();
      if (cliToken.length >= 12) return { token: cliToken, source: 'cli' };
    }
  }
  const envToken = String(env?.COMMANDER_BRIDGE_TOKEN || '').trim();
  if (envToken.length >= 12) {
    return { token: envToken, source: 'env' };
  }

  const filePath = tokenFilePath || path.join(os.homedir(), '.commander-lan-bridge-token');
  try {
    if (fs.existsSync(filePath)) {
      const stored = fs.readFileSync(filePath, 'utf8').trim();
      if (stored.length >= 16) {
        return { token: stored, source: 'file', filePath };
      }
    }
  } catch {
    // Fall through to generate ephemeral token if home file is unreadable
  }

  const generated = crypto.randomBytes(24).toString('hex');
  try {
    fs.writeFileSync(filePath, `${generated}\n`, { encoding: 'utf8', mode: 0o600 });
    return { token: generated, source: 'generated_file', filePath };
  } catch {
    return { token: generated, source: 'ephemeral' };
  }
}

/**
 * Streams raw bytes over TCP to an RFC1918 printer on port 9100 with a hard 4s timeout.
 */
export function writeRawTcp9100({
  printerIp,
  port = PRINTER_TCP_PORT,
  payloadBuffer,
  timeoutMs = SOCKET_TIMEOUT_MS,
  connectImpl = net.createConnection,
}) {
  const check = validatePrinterTarget(printerIp, port);
  if (!check.ok) {
    const err = new Error(check.error);
    err.code = check.code;
    err.status = check.status;
    return Promise.reject(err);
  }
  if (!Buffer.isBuffer(payloadBuffer) || payloadBuffer.length === 0) {
    const err = new Error('Print Payload Must Not Be Empty');
    err.code = 'EMPTY_PAYLOAD';
    err.status = 400;
    return Promise.reject(err);
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    const socket = connectImpl({ host: check.printerIp, port: check.port });

    const finish = (err, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(hardTimer);
      try {
        socket.destroy();
      } catch {
        // ignore socket cleanup errors
      }
      if (err) reject(err);
      else resolve(result);
    };

    const hardTimer = setTimeout(() => {
      const err = new Error(`Printer Connection Timed Out After ${timeoutMs}ms`);
      err.code = 'PRINTER_TIMEOUT';
      err.status = 504;
      finish(err);
    }, timeoutMs);

    if (typeof socket.setTimeout === 'function') {
      socket.setTimeout(timeoutMs, () => {
        const err = new Error(`Printer Socket Timed Out After ${timeoutMs}ms`);
        err.code = 'PRINTER_TIMEOUT';
        err.status = 504;
        finish(err);
      });
    }

    socket.once('error', (sockErr) => {
      const err = new Error(`Printer Socket Error (${sockErr?.code || 'UNREACHABLE'})`);
      err.code = sockErr?.code || 'PRINTER_UNREACHABLE';
      err.status = 502;
      finish(err);
    });

    socket.once('connect', () => {
      socket.write(payloadBuffer, (writeErr) => {
        if (writeErr) {
          const err = new Error('Failed To Write Bytes To Printer');
          err.code = writeErr.code || 'PRINTER_WRITE_FAILED';
          err.status = 502;
          finish(err);
          return;
        }
        socket.end(() => {
          finish(null, {
            ok: true,
            printerIp: check.printerIp,
            port: check.port,
            bytesWritten: payloadBuffer.length,
          });
        });
      });
    });
  });
}

function readJsonBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        const err = new Error('Payload Too Large');
        err.status = 413;
        err.code = 'PAYLOAD_TOO_LARGE';
        req.destroy();
        reject(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          const err = new Error('JSON Object Body Required');
          err.status = 400;
          err.code = 'INVALID_JSON';
          reject(err);
          return;
        }
        resolve(parsed);
      } catch {
        const err = new Error('Malformed JSON Request Body');
        err.status = 400;
        err.code = 'INVALID_JSON';
        reject(err);
      }
    });
    req.on('error', (err) => reject(err));
  });
}

function applyCorsHeaders(req, res) {
  const origin = req.headers?.origin ? String(req.headers.origin).trim() : '';
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (!origin) {
    // Non-browser local CLI / Node fetch check; cross-site browser requests always send Origin (or Sec-Fetch-Site: cross-site).
    if (req.headers?.['sec-fetch-site'] === 'cross-site') {
      return { allowed: false, origin: 'missing' };
    }
    return { allowed: true, origin: null };
  }
  if (!ALLOWED_ORIGIN_SET.has(origin)) {
    return { allowed: false, origin };
  }
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Bridge-Token');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
  res.setHeader('Access-Control-Max-Age', '600');
  return { allowed: true, origin };
}

function sendJson(res, status, body) {
  const payload = Buffer.from(JSON.stringify(body), 'utf8');
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Length', String(payload.length));
  res.end(payload);
}

/**
 * Create an HTTP bridge server instance (testable with injectable `writeTcpImpl` & `bridgeToken`).
 */
export function createLanPrintBridgeServer({
  bridgeToken,
  timeoutMs = SOCKET_TIMEOUT_MS,
  writeTcpImpl = writeRawTcp9100,
} = {}) {
  if (typeof bridgeToken !== 'string' || bridgeToken.trim().length < 12) {
    throw new Error('Bridge Token Must Be At Least 12 Characters');
  }
  const expectedToken = bridgeToken.trim();

  const server = http.createServer(async (req, res) => {
    const cors = applyCorsHeaders(req, res);
    if (!cors.allowed) {
      sendJson(res, 403, {
        ok: false,
        code: 'ORIGIN_FORBIDDEN',
        error: 'Origin Is Not Authorized To Access Club Commander LAN Print Bridge',
      });
      return;
    }

    if (req.method === 'OPTIONS') {
      res.statusCode = 204;
      res.end();
      return;
    }

    const urlObj = new URL(req.url || '/', `http://${BRIDGE_HOST}:${DEFAULT_BRIDGE_PORT}`);
    const pathname = urlObj.pathname;

    if (req.method === 'GET' && pathname === '/health') {
      const tokenHeader = req.headers?.['x-bridge-token'];
      const paired = typeof tokenHeader === 'string' && tokenHeader.trim()
        ? verifyBridgeToken(tokenHeader, expectedToken)
        : false;
      sendJson(res, 200, {
        ok: true,
        service: 'club-commander-print-bridge',
        mode: 'lan-daemon',
        version: BRIDGE_VERSION,
        host: BRIDGE_HOST,
        tokenRequired: true,
        paired,
        capabilities: {
          lanDiscovery: false,
          rawTcp9100: true,
          cashDrawerKick: true,
        },
      });
      return;
    }

    if (req.method === 'POST' && (pathname === '/print' || pathname === '/print-raw' || pathname === '/kick-drawer')) {
      const presentedToken = Array.isArray(req.headers?.['x-bridge-token'])
        ? req.headers['x-bridge-token'][0]
        : req.headers?.['x-bridge-token'];

      if (!verifyBridgeToken(presentedToken, expectedToken)) {
        sendJson(res, 401, {
          ok: false,
          code: 'BRIDGE_TOKEN_REQUIRED',
          error: 'Valid X-Bridge-Token Pairing Header Is Required',
        });
        return;
      }

      let body;
      try {
        body = await readJsonBody(req);
      } catch (bodyErr) {
        sendJson(res, bodyErr.status || 400, {
          ok: false,
          code: bodyErr.code || 'INVALID_BODY',
          error: bodyErr.message || 'Invalid Request Body',
        });
        return;
      }

      const rawIp = body.printerIp ?? body.host ?? '';
      const rawPort = body.port ?? PRINTER_TCP_PORT;
      const targetCheck = validatePrinterTarget(rawIp, rawPort);
      if (!targetCheck.ok) {
        sendJson(res, targetCheck.status, {
          ok: false,
          code: targetCheck.code,
          error: targetCheck.error,
        });
        return;
      }

      if (pathname === '/kick-drawer') {
        const pin = Number(body.pin) === 1 ? 1 : 0;
        const pulse = pin === 1 ? DRAWER_KICK_PIN1 : DRAWER_KICK_PIN0;
        try {
          const out = await writeTcpImpl({
            printerIp: targetCheck.printerIp,
            port: targetCheck.port,
            payloadBuffer: pulse,
            timeoutMs,
          });
          sendJson(res, 200, {
            ok: true,
            kicked: true,
            pin,
            printerIp: out.printerIp,
            port: out.port,
            bytesWritten: out.bytesWritten,
          });
        } catch (err) {
          sendJson(res, err.status || 502, {
            ok: false,
            kicked: false,
            code: err.code || 'DRAWER_KICK_FAILED',
            error: err.message || 'Could Not Trigger Cash Drawer Kick',
          });
        }
        return;
      }

      const rawB64 = body.payloadBase64 ?? body.bytesBase64 ?? '';
      if (typeof rawB64 !== 'string' || !rawB64.trim()) {
        sendJson(res, 400, {
          ok: false,
          code: 'MISSING_PAYLOAD',
          error: 'Base64 ESC/POS Payload Is Required',
        });
        return;
      }

      const cleanB64 = rawB64.trim();
      if (!/^[A-Za-z0-9+/=\r\n]+$/.test(cleanB64)) {
        sendJson(res, 400, {
          ok: false,
          code: 'INVALID_BASE64',
          error: 'Payload Must Be Valid Base64',
        });
        return;
      }

      const decoded = Buffer.from(cleanB64, 'base64');
      if (decoded.length === 0) {
        sendJson(res, 400, {
          ok: false,
          code: 'EMPTY_PAYLOAD',
          error: 'Decoded Print Payload Is Empty',
        });
        return;
      }

      const finalPayload = body.openDrawer === true
        ? Buffer.concat([decoded, DRAWER_KICK_PIN0])
        : decoded;

      try {
        const out = await writeTcpImpl({
          printerIp: targetCheck.printerIp,
          port: targetCheck.port,
          payloadBuffer: finalPayload,
          timeoutMs,
        });
        sendJson(res, 200, {
          ok: true,
          printed: true,
          printerIp: out.printerIp,
          port: out.port,
          bytesWritten: out.bytesWritten,
        });
      } catch (err) {
        sendJson(res, err.status || 502, {
          ok: false,
          printed: false,
          code: err.code || 'PRINT_FAILED',
          error: err.message || 'Could Not Reach LAN Thermal Printer',
        });
      }
      return;
    }

    sendJson(res, 404, {
      ok: false,
      code: 'NOT_FOUND',
      error: 'Bridge Endpoint Not Found',
    });
  });

  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const requestedHost = String(process.env.COMMANDER_BRIDGE_HOST || BRIDGE_HOST).trim();
  if (requestedHost !== BRIDGE_HOST) {
    console.error(`[commander-lan-print-bridge] Refusing non-loopback bind host "${requestedHost}". Must be 127.0.0.1.`);
    process.exit(1);
  }
  const port = Number(process.env.COMMANDER_BRIDGE_PORT || DEFAULT_BRIDGE_PORT);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    console.error('[commander-lan-print-bridge] Invalid COMMANDER_BRIDGE_PORT.');
    process.exit(1);
  }
  const resolved = resolveOrCreateBridgeToken();
  const server = createLanPrintBridgeServer({ bridgeToken: resolved.token });
  server.listen(port, BRIDGE_HOST, () => {
    console.log(`Club Commander LAN Print Bridge v${BRIDGE_VERSION} Listening On http://${BRIDGE_HOST}:${port}`);
    console.log(`Allowed Origins: ${ALLOWED_ORIGINS.join(', ')}`);
    if (resolved.filePath) {
      console.log(`Pairing Token File: ${resolved.filePath} (Source: ${resolved.source})`);
    } else {
      console.log(`Pairing Token Source: ${resolved.source}`);
    }
    if (resolved.source === 'generated_file' || resolved.source === 'ephemeral') {
      console.log('Enter The Pairing Token From Your Token File Into Print Station / Cashier Settings To Pair This Browser.');
    }
  });
}
