/**
 * Local LAN Contingency Edge Relay Cloud Replay Sync API (Phase 3 - Item #20)
 * POST /api/commander/system/lan-relay-sync
 *
 * Manager-guarded cloud reconciliation endpoint for replaying a signed local LAN
 * relay batch (`commander-lan-relay.mjs`) after a multi-hour fiber/ISP outage:
 *   1. Verifies HMAC-SHA256 `manifest_sha256` & per-event signatures via `verifyAndOrderLanBatch`
 *   2. Checks `commander_lan_relay_batches` `(venue_id, batch_id)` for idempotent replay
 *   3. Applies causally ordered non-conflicting waitlist/seat/table mutations
 *   4. Records the audit journal row in `commander_lan_relay_batches`
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { deriveSessionSubkey, guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, MANAGER_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { verifyAndOrderLanBatch } from '../../../src/lib/commander/lanContingencyRelay';
import { verifyFailoverReconcilePayload } from '../../../scripts/lan-print-bridge/lan-failover-relay.mjs';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('system/lan-relay-sync');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function resolveLanRelaySigningSecret() {
  if (process.env.COMMANDER_LAN_RELAY_SECRET) {
    return process.env.COMMANDER_LAN_RELAY_SECRET;
  }
  return deriveSessionSubkey('lan-contingency-relay-v1').toString('hex');
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;

      const staff = await guardStaff(req, res);
      if (!staff) return;
      if (denyUnlessRole(res, staff, MANAGER_ROLES, 'View LAN Contingency Relay Batches')) return;

      const venueId = Number(req.query?.venue_id ?? staff.venue_id);
      if (!Number.isInteger(venueId) || venueId <= 0) {
        return res.status(400).json({ success: false, error: 'Valid Positive venue_id Is Required' });
      }
      if (denyCrossVenue(res, staff, { venue_id: venueId }, 'LAN Contingency Relay Batches')) return;

      const limit = Math.min(100, Math.max(1, Math.trunc(Number(req.query?.limit) || 25)));
      const sb = getSupabase();
      const { data: batches, error: listErr } = await sb
        .from('commander_lan_relay_batches')
        .select('id, venue_id, batch_id, relay_node_id, outage_started_at, replayed_at, event_count, applied_count, conflict_count, manifest_sha256, events_digest, replayed_by_staff_id, created_at')
        .eq('venue_id', venueId)
        .order('replayed_at', { ascending: false })
        .limit(limit);

      if (listErr) {
        return res.status(500).json({ success: false, error: 'Could Not Load LAN Contingency Relay Batches' });
      }

      return res.status(200).json({
        success: true,
        data: {
          venue_id: venueId,
          batches: batches || [],
        },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, MANAGER_ROLES, 'Replay LAN Contingency Relay Batch')) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};

    // Phase 5 (P5-16): Local-LAN tournament clock & waitlist failover reconciliation
    if (body.action === 'failover_reconcile') {
      const venueId = Number(body.venue_id ?? staff.venue_id);
      if (!Number.isInteger(venueId) || venueId <= 0) {
        return res.status(400).json({ success: false, error: 'Valid Positive venue_id Is Required' });
      }
      if (denyCrossVenue(res, staff, { venue_id: venueId }, 'LAN Failover Reconcile')) return;

      const batchId = String(body.batch_id || '').trim();
      if (!batchId) {
        return res.status(400).json({ success: false, error: 'batch_id Is Required' });
      }

      const sb = getSupabase();
      const { data: existingReconcile, error: exErr } = await sb
        .from('commander_lan_relay_batches')
        .select('id, venue_id, batch_id, relay_node_id, event_count, applied_count, conflict_count, manifest_sha256, replayed_at')
        .eq('venue_id', venueId)
        .eq('batch_id', batchId)
        .maybeSingle();

      if (exErr) throw exErr;
      if (existingReconcile) {
        return res.status(200).json({
          success: true,
          mode: 'failover_reconcile',
          idempotent_replay: true,
          data: {
            batch_record: existingReconcile,
            applied_count: existingReconcile.applied_count,
            conflict_count: existingReconcile.conflict_count,
          },
        });
      }

      const signingSecret = resolveLanRelaySigningSecret();
      const check = verifyFailoverReconcilePayload({ ...body, venue_id: venueId }, signingSecret);
      if (!check.valid) {
        return res.status(422).json({
          success: false,
          code: check.code || 'FAILOVER_RECONCILE_INVALID',
          error: check.error || 'Failover Reconcile Verification Failed',
        });
      }

      let appliedCount = 0;
      const conflicts = [];
      const clockSnapshot = body.clock_snapshot && typeof body.clock_snapshot === 'object' ? body.clock_snapshot : null;

      if (clockSnapshot?.tournament_id) {
        const { error: clkErr } = await sb
          .from('commander_tournaments')
          .update({
            current_level: Number(clockSnapshot.current_level) || 1,
            status: clockSnapshot.paused ? 'paused' : String(clockSnapshot.status || 'running'),
          })
          .eq('venue_id', venueId)
          .eq('id', String(clockSnapshot.tournament_id));
        if (clkErr) {
          conflicts.push({ target: 'tournament_clock', tournament_id: clockSnapshot.tournament_id, reason: 'DB_WRITE_CONFLICT' });
        } else {
          appliedCount += 1;
        }
      }

      const wlEvents = Array.isArray(body.waitlist_events) ? body.waitlist_events : [];
      for (const ev of wlEvents) {
        const p = ev?.payload || {};
        if (ev?.event_type === 'waitlist_join') {
          const { error: joinErr } = await sb
            .from('commander_waitlist')
            .insert({
              venue_id: venueId,
              player_name: String(p.player_name || 'LAN Walk-In').slice(0, 80),
              game_type: String(p.game_type || 'nlh').toLowerCase(),
              stakes: String(p.stakes || '1/3').slice(0, 32),
              position: Math.max(1, Math.trunc(Number(p.position) || 1)),
              status: 'waiting',
              signup_method: 'kiosk',
              notes: `[LAN-FAILOVER:${batchId}]`,
            });
          if (joinErr) conflicts.push({ event_id: ev.event_id, reason: 'DB_WRITE_CONFLICT' });
          else appliedCount += 1;
        } else if ((ev?.event_type === 'waitlist_call' || ev?.event_type === 'waitlist_remove') && p.entry_id) {
          const nextStatus = ev.event_type === 'waitlist_call' ? 'called' : 'removed';
          const { error: updErr } = await sb
            .from('commander_waitlist')
            .update({ status: nextStatus })
            .eq('venue_id', venueId)
            .eq('id', String(p.entry_id));
          if (updErr) conflicts.push({ event_id: ev.event_id, reason: 'DB_WRITE_CONFLICT' });
          else appliedCount += 1;
        }
      }

      const reconcileRow = {
        venue_id: venueId,
        batch_id: batchId,
        relay_node_id: String(body.relay_node_id || 'lan-failover-bridge'),
        outage_started_at: String(body.outage_started_at || new Date().toISOString()),
        replayed_at: new Date().toISOString(),
        event_count: wlEvents.length + (clockSnapshot?.tournament_id ? 1 : 0),
        applied_count: appliedCount,
        conflict_count: conflicts.length,
        manifest_sha256: check.manifest_sha256,
        events_digest: check.manifest_sha256,
        replayed_by_staff_id: staff.id && /^[0-9a-fA-F-]{36}$/.test(String(staff.id)) ? staff.id : null,
      };

      const { data: savedRow, error: saveErr } = await sb
        .from('commander_lan_relay_batches')
        .insert(reconcileRow)
        .select('id, venue_id, batch_id, relay_node_id, outage_started_at, replayed_at, event_count, applied_count, conflict_count, manifest_sha256')
        .maybeSingle();

      if (saveErr) throw saveErr;

      return res.status(200).json({
        success: true,
        mode: 'failover_reconcile',
        idempotent_replay: false,
        data: {
          batch_record: savedRow || reconcileRow,
          applied_count: appliedCount,
          conflict_count: conflicts.length,
          conflicts,
          clock_reconciled: Boolean(clockSnapshot?.tournament_id),
        },
      });
    }

    const batch = body.batch && typeof body.batch === 'object' ? body.batch : body;

    const venueId = Number(batch.venue_id ?? staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({ success: false, error: 'Valid Positive venue_id Is Required' });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'LAN Contingency Relay Sync')) return;

    const batchId = String(batch.batch_id || '').trim();
    if (!batchId) {
      return res.status(400).json({ success: false, error: 'batch_id Is Required' });
    }

    const sb = getSupabase();

    // 1. Idempotency check on `(venue_id, batch_id)` before verifying/applying side effects
    const { data: existingBatch, error: existingErr } = await sb
      .from('commander_lan_relay_batches')
      .select('id, venue_id, batch_id, relay_node_id, event_count, applied_count, conflict_count, manifest_sha256, replayed_at')
      .eq('venue_id', venueId)
      .eq('batch_id', batchId)
      .maybeSingle();

    if (existingErr) throw existingErr;

    if (existingBatch) {
      return res.status(200).json({
        success: true,
        idempotent_replay: true,
        data: {
          batch_record: existingBatch,
          applied_count: existingBatch.applied_count,
          conflict_count: existingBatch.conflict_count,
        },
      });
    }

    // 2. Load current active occupied table seats so conflicting double-seat events are quarantined
    const { data: liveSessions, error: sessErr } = await sb
      .from('commander_table_sessions')
      .select('id, table_number, seat_number, member_id, player_name, status')
      .eq('venue_id', venueId)
      .in('status', ['active', 'paused', 'meal_break'])
      .limit(500);

    if (sessErr) {
      console.warn('[lan-relay-sync] active sessions lookup warning:', sessErr.message || sessErr);
    }

    const initialOccupiedSeats = {};
    for (const s of Array.isArray(liveSessions) ? liveSessions : []) {
      if (s?.table_number != null && s?.seat_number != null) {
        initialOccupiedSeats[`${s.table_number}:${s.seat_number}`] = String(
          s.member_id || s.player_name || s.id,
        );
      }
    }

    // 3. Verify HMAC-SHA256 manifest & per-event signatures + order causally
    const signingSecret = resolveLanRelaySigningSecret();
    const verified = verifyAndOrderLanBatch(
      { ...batch, venue_id: venueId },
      signingSecret,
      { initialOccupiedSeats },
    );

    if (!verified.valid) {
      return res.status(422).json({
        success: false,
        code: verified.code || 'BATCH_VERIFICATION_FAILED',
        error: verified.error || 'LAN Relay Batch Verification Failed',
      });
    }

    // 4. Apply non-conflicting causal events scoped strictly to `venueId`
    let appliedCount = 0;
    const runtimeConflicts = [...verified.quarantined_conflicts];

    for (const ev of verified.ordered_events) {
      const p = ev.payload || {};
      if (ev.event_type === 'waitlist_join') {
        const { error: wlJoinErr } = await sb
          .from('commander_waitlist')
          .insert({
            venue_id: venueId,
            player_name: String(p.player_name || 'LAN Walk-In').slice(0, 80),
            player_phone: p.player_phone ? String(p.player_phone).slice(0, 32) : null,
            game_type: String(p.game_type || 'nlh').toLowerCase(),
            stakes: String(p.stakes || '1/3').slice(0, 32),
            position: Math.max(1, Math.trunc(Number(p.position) || 1)),
            status: 'waiting',
            signup_method: 'kiosk',
            notes: `[LAN-RELAY:${batchId}]`,
          });
        if (wlJoinErr) {
          runtimeConflicts.push({
            event_id: ev.event_id,
            event_type: ev.event_type,
            reason: 'DB_WRITE_CONFLICT',
          });
        } else {
          appliedCount += 1;
        }
      } else if (ev.event_type === 'waitlist_call' || ev.event_type === 'waitlist_remove') {
        if (p.entry_id) {
          const nextStatus = ev.event_type === 'waitlist_call' ? 'called' : 'removed';
          const { error: wlUpdErr } = await sb
            .from('commander_waitlist')
            .update({ status: nextStatus })
            .eq('venue_id', venueId)
            .eq('id', String(p.entry_id));
          if (wlUpdErr) {
            runtimeConflicts.push({
              event_id: ev.event_id,
              event_type: ev.event_type,
              reason: 'DB_WRITE_CONFLICT',
            });
          } else {
            appliedCount += 1;
          }
        }
      } else if (ev.event_type === 'table_status' && p.table_number != null) {
        const { error: tblErr } = await sb
          .from('commander_tables')
          .update({ status: String(p.status || 'in_use') })
          .eq('venue_id', venueId)
          .eq('table_number', Number(p.table_number));
        if (tblErr) {
          runtimeConflicts.push({
            event_id: ev.event_id,
            event_type: ev.event_type,
            reason: 'DB_WRITE_CONFLICT',
          });
        } else {
          appliedCount += 1;
        }
      } else if (
        (ev.event_type === 'time_pause' || ev.event_type === 'time_resume')
        && p.table_number != null
        && p.seat_number != null
      ) {
        const nextStatus = ev.event_type === 'time_pause' ? 'paused' : 'active';
        const { error: timeErr } = await sb
          .from('commander_table_sessions')
          .update({ status: nextStatus })
          .eq('venue_id', venueId)
          .eq('table_number', Number(p.table_number))
          .eq('seat_number', Number(p.seat_number))
          .in('status', ['active', 'paused']);
        if (timeErr) {
          runtimeConflicts.push({
            event_id: ev.event_id,
            event_type: ev.event_type,
            reason: 'DB_WRITE_CONFLICT',
          });
        } else {
          appliedCount += 1;
        }
      } else if (ev.event_type === 'seat_occupy' || ev.event_type === 'seat_vacate') {
        appliedCount += 1;
      }
    }

    // 5. Persist replay audit journal row in `commander_lan_relay_batches`
    const batchRow = {
      venue_id: venueId,
      batch_id: verified.batch_id,
      relay_node_id: verified.relay_node_id,
      outage_started_at: verified.outage_started_at,
      replayed_at: new Date().toISOString(),
      event_count: verified.total_received,
      applied_count: appliedCount,
      conflict_count: runtimeConflicts.length,
      manifest_sha256: verified.manifest_sha256,
      events_digest: verified.events_digest,
      replayed_by_staff_id: staff.id && /^[0-9a-fA-F-]{36}$/.test(String(staff.id)) ? staff.id : null,
    };

    const { data: recordedBatch, error: recordErr } = await sb
      .from('commander_lan_relay_batches')
      .insert(batchRow)
      .select('id, venue_id, batch_id, relay_node_id, outage_started_at, replayed_at, event_count, applied_count, conflict_count, manifest_sha256')
      .maybeSingle();

    if (recordErr) throw recordErr;

    return res.status(200).json({
      success: true,
      idempotent_replay: false,
      data: {
        batch_record: recordedBatch || batchRow,
        applied_count: appliedCount,
        conflict_count: runtimeConflicts.length,
        duplicates_dropped: verified.duplicates_dropped,
        quarantined_conflicts: runtimeConflicts,
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch { /* ignore */ }
    console.warn('[api/system/lan-relay-sync] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
