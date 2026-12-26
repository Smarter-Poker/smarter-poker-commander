/**
 * Dealer Hand Count API
 * POST /api/commander/dealer/hand-count
 *
 * Actions:
 *   increment - +1 on commander_tables.hands_dealt AND active rotation hands_dealt
 *   reset     - set commander_tables.hands_dealt = 0 (rotation count preserved)
 *
 * Body: { table_number: number, action: 'increment' | 'reset' }
 * Returns: { success, hands_dealt }
 *
 * RACE CONDITION FIX: Uses atomic SQL increment via RPC to prevent
 * rapid clicks from losing counts. Two concurrent requests that read
 * the same value and write old+1 would cause count loss; now the
 * increment happens atomically in a single UPDATE statement.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import {
  resolveTableTabletCaller,
  denyWrongDeviceTable,
} from '../../../src/lib/commander/tableTabletAuth';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('dealer/hand-count');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

export default async function handler(req, res) {
  try {
    if (['POST','PUT','PATCH','DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

      if (req.method !== 'POST') {
          return res.status(405).json({ success: false, error: 'Method Not Allowed' });
      }

      try {
          res.setHeader('Cache-Control', 'private, no-store');
          const supabase = getSupabase();
          const caller = await resolveTableTabletCaller(req, res, supabase);
          if (!caller.ok) return;

          const { table_number, action } = req.body || {};
          if (table_number === undefined || table_number === null || table_number === '') {
              return res.status(400).json({ success: false, error: 'table_number required' });
          }
          if (!['increment', 'reset'].includes(action)) {
              return res.status(400).json({ success: false, error: 'action must be increment or reset' });
          }

          const tableNum = parseInt(table_number, 10);
          if (!Number.isInteger(tableNum) || tableNum <= 0) {
              return res.status(400).json({ success: false, error: 'table_number must be a positive integer' });
          }
          if (denyWrongDeviceTable(res, caller, tableNum)) return;

          // ── Locate table (needed for id + venue scoping) ──
          const { data: table, error: tblErr } = await supabase
              .from('commander_tables')
              .select('id')
              .eq('venue_id', caller.venueId)
              .eq('table_number', tableNum)
              .maybeSingle();

          if (tblErr || !table) {
              return res.status(404).json({ success: false, error: 'Table Not Found' });
          }

          let newCount;

          if (action === 'increment') {
              // ── ATOMIC INCREMENT ──
              const { data: updated, error: upErr } = await supabase.rpc('increment_table_hands', {
                  p_table_id: table.id,
              });

              if (upErr || updated === null || updated === undefined) {
                  let casDone = false;
                  for (let attempt = 0; attempt < 4 && !casDone; attempt += 1) {
                      const { data: current, error: curErr } = await supabase
                          .from('commander_tables')
                          .select('hands_dealt')
                          .eq('id', table.id)
                          .maybeSingle();
                      if (curErr) {
                          console.error('[dealer/hand-count] hands_dealt lookup failed:', curErr.message || curErr);
                          return res.status(500).json({ success: false, error: 'Failed To Update Hand Count' });
                      }
                      const prevRaw = current?.hands_dealt;
                      const prevVal = Number(prevRaw) || 0;
                      const candidate = prevVal + 1;
                      let casQuery = supabase
                          .from('commander_tables')
                          .update({ hands_dealt: candidate })
                          .eq('id', table.id);
                      casQuery = (prevRaw === null || prevRaw === undefined)
                          ? casQuery.is('hands_dealt', null)
                          : casQuery.eq('hands_dealt', prevVal);
                      const { data: casRows, error: fallbackErr } = await casQuery.select('id, hands_dealt');
                      if (fallbackErr) throw fallbackErr;
                      if (Array.isArray(casRows) && casRows.length > 0) {
                          newCount = Number(casRows[0].hands_dealt) || candidate;
                          casDone = true;
                      }
                  }
                  if (!casDone) {
                      return res.status(409).json({ success: false, error: 'Concurrent Hand Count Update Conflict - Retry' });
                  }
              } else {
                  newCount = updated;
              }

              // Also CAS-increment the active dealer rotation (non-blocking, no query-builder .catch())
              try {
                  for (let rotAttempt = 0; rotAttempt < 3; rotAttempt += 1) {
                      const { data: rotation, error: rotErr } = await supabase
                          .from('commander_dealer_rotations')
                          .select('id, hands_dealt')
                          .eq('venue_id', caller.venueId)
                          .eq('table_number', tableNum)
                          .is('ended_at', null)
                          .order('started_at', { ascending: false })
                          .limit(1)
                          .maybeSingle();
                      if (rotErr) {
                          console.error('[dealer/hand-count] rotation lookup failed:', rotErr.message || rotErr);
                          break;
                      }
                      if (!rotation) break;
                      const prevRotHands = rotation.hands_dealt;
                      const nextRotHands = (Number(prevRotHands) || 0) + 1;
                      let rotCas = supabase
                          .from('commander_dealer_rotations')
                          .update({ hands_dealt: nextRotHands })
                          .eq('id', rotation.id);
                      rotCas = (prevRotHands === null || prevRotHands === undefined)
                          ? rotCas.is('hands_dealt', null)
                          : rotCas.eq('hands_dealt', Number(prevRotHands) || 0);
                      const { data: rotRows, error: rotUpErr } = await rotCas.select('id');
                      if (rotUpErr) {
                          console.warn('[hand-count] rotation increment warning:', rotUpErr.message || rotUpErr);
                          break;
                      }
                      if (Array.isArray(rotRows) && rotRows.length > 0) break;
                  }
              } catch (e) {
                  console.warn('[App] Handled promise rejection:', e?.message || e);
              }
          } else {
              // ── RESET ──
              newCount = 0;
              const { error: upErr } = await supabase
                  .from('commander_tables')
                  .update({ hands_dealt: 0 })
                  .eq('id', table.id);

              if (upErr) throw upErr;
          }

          // Prevent caching - each request must hit the server
          res.setHeader('Cache-Control', 'private, no-store');
          return res.status(200).json({ success: true, hands_dealt: newCount });
      } catch (err) {
          try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
          console.error('[dealer/hand-count] error:', err);
          return res.status(500).json({ success: false, error: 'Internal Server Error' });
      }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
