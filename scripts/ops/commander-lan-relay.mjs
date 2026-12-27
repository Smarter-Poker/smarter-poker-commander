#!/usr/bin/env node
/**
 * Standalone Zero-Dependency Local LAN Contingency Edge Relay Server (Phase 3 - Item #20)
 *
 * Runs on the cage / front-desk computer (`127.0.0.1` or building LAN subnet)
 * during a multi-hour fiber/ISP cut so desk, floor, and TV iPads on building Wi-Fi
 * can read & post local room state (`waitlist`, `seats`, `tables`), and exports an
 * HMAC-SHA256 signed causal replay batch for `POST /api/commander/system/lan-relay-sync`
 * once internet connectivity returns.
 *
 * Usage:
 *   COMMANDER_LAN_RELAY_SECRET=<secret> node scripts/ops/commander-lan-relay.mjs --venue 101 --port 8787
 *
 * Rule 0: Zero U+2014 em-dashes anywhere.
 */
import http from 'node:http';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  createLanRelayJournal,
  appendSignedLanEvent,
  exportSignedLanBatch,
} from '../../src/lib/commander/lanContingencyRelay.js';

const MAX_BODY_BYTES = 256 * 1024;

function applyMutationToLocalState(state, event) {
  const p = event.payload || {};
  if (event.event_type === 'waitlist_join') {
    const id = String(p.entry_id || event.event_id);
    state.waitlist.push({
      id,
      player_name: String(p.player_name || 'Walk-In Player').slice(0, 80),
      game_type: String(p.game_type || 'NLH').toUpperCase(),
      stakes: String(p.stakes || '1/3'),
      status: 'waiting',
      lamport_seq: event.lamport_seq,
      created_at: event.client_ts,
    });
  } else if (event.event_type === 'waitlist_call') {
    const target = state.waitlist.find((w) => String(w.id) === String(p.entry_id));
    if (target) target.status = 'called';
  } else if (event.event_type === 'waitlist_remove') {
    state.waitlist = state.waitlist.filter((w) => String(w.id) !== String(p.entry_id));
  } else if (event.event_type === 'seat_occupy') {
    const key = `${Number(p.table_number)}:${Number(p.seat_number)}`;
    state.seats[key] = {
      table_number: Number(p.table_number),
      seat_number: Number(p.seat_number),
      player_name: String(p.player_name || p.member_id || 'Seated Player'),
      member_id: p.member_id || null,
      status: 'active',
      seated_at: event.client_ts,
    };
  } else if (event.event_type === 'seat_vacate') {
    const key = `${Number(p.table_number)}:${Number(p.seat_number)}`;
    delete state.seats[key];
  } else if (event.event_type === 'time_pause' || event.event_type === 'time_resume') {
    const key = `${Number(p.table_number)}:${Number(p.seat_number)}`;
    if (state.seats[key]) {
      state.seats[key].status = event.event_type === 'time_pause' ? 'paused' : 'active';
    }
  } else if (event.event_type === 'table_status') {
    state.tables[String(p.table_number)] = {
      table_number: Number(p.table_number),
      status: String(p.status || 'in_use'),
      game_type: String(p.game_type || 'NLH').toUpperCase(),
      stakes: String(p.stakes || ''),
      updated_at: event.client_ts,
    };
  }
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'private, no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Lan-Relay-Token',
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(new Error('INVALID_JSON'));
      }
    });
    req.on('error', reject);
  });
}

export function createLanRelayHttpServer({
  venueId,
  relayNodeId = 'cage-lan-primary',
  signingSecret,
  persistPath = null,
} = {}) {
  const journal = createLanRelayJournal({
    venueId,
    relayNodeId,
    signingSecret,
  });

  const materializedState = {
    waitlist: [],
    seats: {},
    tables: {},
  };

  const persistSnapshotIfConfigured = () => {
    if (!persistPath) return;
    const batch = exportSignedLanBatch(journal, signingSecret);
    fs.writeFileSync(persistPath, JSON.stringify(batch, null, 2), 'utf8');
  };

  const server = http.createServer(async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, X-Lan-Relay-Token',
      });
      res.end();
      return;
    }

    const url = new URL(req.url || '/', 'http://127.0.0.1');

    if (req.method === 'GET' && url.pathname === '/health') {
      sendJson(res, 200, {
        ok: true,
        mode: 'lan_contingency_relay',
        venue_id: journal.venue_id,
        batch_id: journal.batch_id,
        relay_node_id: journal.relay_node_id,
        outage_started_at: journal.outage_started_at,
        event_count: journal.events.length,
        last_lamport_seq: journal.last_lamport_seq,
      });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/state') {
      sendJson(res, 200, {
        ok: true,
        venue_id: journal.venue_id,
        batch_id: journal.batch_id,
        last_lamport_seq: journal.last_lamport_seq,
        state: materializedState,
      });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/export-batch') {
      const signedBatch = exportSignedLanBatch(journal, signingSecret);
      sendJson(res, 200, {
        ok: true,
        batch: signedBatch,
      });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/events') {
      try {
        const body = await readJsonBody(req);
        const signed = appendSignedLanEvent(journal, body, signingSecret);
        applyMutationToLocalState(materializedState, signed);
        persistSnapshotIfConfigured();
        sendJson(res, 201, {
          ok: true,
          event: signed,
          manifest_sha256: journal.manifest_sha256,
        });
      } catch (err) {
        const status = err?.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400;
        sendJson(res, status, {
          ok: false,
          error: err?.message || 'Could Not Record LAN Event',
        });
      }
      return;
    }

    sendJson(res, 404, { ok: false, error: 'Route Not Found' });
  });

  return { server, journal, materializedState };
}

function parseCliArgs(argv) {
  const out = {
    venueId: Number(process.env.COMMANDER_VENUE_ID || 1),
    host: process.env.COMMANDER_LAN_HOST || '127.0.0.1',
    port: Number(process.env.COMMANDER_LAN_PORT || 8787),
    relayNodeId: process.env.COMMANDER_LAN_NODE_ID || 'cage-lan-primary',
    persistPath: process.env.COMMANDER_LAN_BATCH_FILE || null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--venue' && argv[i + 1]) out.venueId = Number(argv[(i += 1)]);
    else if (arg === '--host' && argv[i + 1]) out.host = String(argv[(i += 1)]);
    else if (arg === '--port' && argv[i + 1]) out.port = Number(argv[(i += 1)]);
    else if (arg === '--node-id' && argv[i + 1]) out.relayNodeId = String(argv[(i += 1)]);
    else if (arg === '--out' && argv[i + 1]) out.persistPath = String(argv[(i += 1)]);
  }
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const opts = parseCliArgs(process.argv.slice(2));
  const secret = process.env.COMMANDER_LAN_RELAY_SECRET || process.env.SUPABASE_JWT_SECRET || '';
  if (!secret) {
    console.error('[commander-lan-relay] COMMANDER_LAN_RELAY_SECRET is required to sign LAN outage events.');
    process.exit(1);
  }
  const { server, journal } = createLanRelayHttpServer({
    venueId: opts.venueId,
    relayNodeId: opts.relayNodeId,
    signingSecret: secret,
    persistPath: opts.persistPath,
  });
  server.listen(opts.port, opts.host, () => {
    console.log(
      `[commander-lan-relay] Listening on http://${opts.host}:${opts.port} (venue=${journal.venue_id}, batch=${journal.batch_id})`,
    );
  });
}
