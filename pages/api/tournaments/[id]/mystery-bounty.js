/**
 * Tournament Mystery Bounty Pool & Live Draw API
 * GET  /api/commander/tournaments/[id]/mystery-bounty - Read pool summary & draw history
 * POST /api/commander/tournaments/[id]/mystery-bounty - Configure envelopes or execute atomic draw
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff, guardManager } from '../../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { logAction } from '../../../../src/lib/commander/audit';
import {
  normalizeEnvelopeTiers, mysteryGate,
  summarizeMysteryBountyPool,
} from '../../../../src/lib/commander/mysteryBounty';
import {
  extractExpectedUpdatedAt,
} from '../../../../src/lib/commander/concurrencyAndSchema';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tournaments/[id]/mystery-bounty');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

import { summarizeMysteryBountyVault } from '../../../../src/lib/commander/tournamentAnalytics';
import { denyNonDirector } from '../../../../src/lib/commander/tournamentRoles';
import { publicChest } from '../../../../src/lib/commander/publicChest';

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  const fail = (status, message, code = 'DRAW_UNAVAILABLE') => res.status(status).json({success:false,error:{code,message}});
  const send = data => res.status(200).json({success:true,data});
  const tournamentId = req.query.id;
  const write = req.method === 'POST';
  const display = !write && req.query.display === '1';
  try {
    if (!write && req.method !== 'GET') {
      res.setHeader('Allow', ['GET','POST']);
      return fail(405,'Method Not Allowed');
    }
    // Wall displays share a public IP. They receive no staff fields, names or unrevealed amounts.
    if (!applyRateLimit(req,res,write ? LIMITS.write : display ? {max:3600,windowMs:60000} : LIMITS.read)) return;
    const body = req.body || {};
    const action = body.action;
    const toggle = action === 'lock_vault' || action === 'unlock_vault';
    const staff = display ? null : write && (action === 'configure' || toggle) ? await guardManager(req, res) : await guardStaff(req, res);
    if (!display && !staff) return;
    if (write && !toggle && !['open','pick','configure'].includes(action)) return fail(409,'Use A Recorded Knockout','CONFLICT');
    if (!display && denyNonDirector(res,staff)) return;
    if (!uuid.test(tournamentId)) return fail(400,'Invalid Tournament');
    const db = getSupabase();
    const stage = async () => {
      const {data,error} = await db.from('commander_chest_draws')
        .select('id,opened_at,revealed_at,table_number,seat_number,picked,choices')
        .eq('tournament_id',tournamentId).gte('opened_at',new Date(Date.now()-195000).toISOString())
        .order('opened_at',{ascending:false}).limit(1).maybeSingle();
      if (error) throw error;
      return publicChest(data);
    };
    if (display) return send({stage:await stage()});
    const {data:t,error} = await db.from('commander_tournaments')
      .select('id,name,venue_id,tournament_type,settings,updated_at,current_level,blind_structure,current_day,players_remaining,paying_places').eq('id',tournamentId).maybeSingle();
    if (error) throw error;
    if (!t || t.tournament_type !== 'mystery_bounty') return fail(404,'Mystery Bounty Event Required');
    if (denyCrossVenue(res, staff, t, 'Tournament')) return;
    const pool = t.settings?.mystery_bounty || {};
    const gate = mysteryGate(t);
    if (!write) {
      const summary = summarizeMysteryBountyPool(pool);
      if (req.query.floor !== '1') {
        const vault = summarizeMysteryBountyVault(summary.tiers.map(tier => ({
          ...tier, total:tier.total_count, drawn:tier.drawn_count
        })), summary.draws, gate);
        if (pool.vault_locked || !pool.enabled) {
          vault.isActivated=false;
          vault.activationLabel=pool.vault_locked ? 'Locked By Tournament Director' : 'Configure Prizes In Payouts';
        }
        return send({tournament_id:t.id,tournament_name:t.name,mystery_bounty:summary,vault,gate,updated_at:t.updated_at});
      }
      const [show,q] = await Promise.all([stage(), db.from('commander_chest_draws')
        .select('id,loser,winner,table_number,seat_number,opened_at').eq('tournament_id',tournamentId)
        .is('picked',null).order('opened_at',{ascending:true,nullsFirst:false}).order('created_at').limit(20)]);
      if (q.error) throw q.error;
      const names = new Map();
      if (q.data.length) {
        const players = await db.from('commander_tournament_entries').select('id,player_name')
          .eq('tournament_id',tournamentId).in('id',q.data.flatMap(d=>[d.winner,d.loser]));
        if (players.error) throw players.error;
        for (const e of players.data) names.set(e.id,e.player_name);
      }
      return send({stage:show,locked:pool.vault_locked===true,remaining:summary.remaining_envelopes,queue:q.data.map(d=>({
        id:d.id,winner:names.get(d.winner),loser:names.get(d.loser),table:d.table_number,seat:d.seat_number
      }))});
    }
    let config = null;
    const version = extractExpectedUpdatedAt(req)?.replace(/^"|"$/g, '');
    if (action === 'configure') {
      if (!version || version !== t.updated_at) return fail(409,'Refresh Before Saving','CONFLICT');
      const level = gate.managed ? gate.activationLevel : Number(body.active_from_level ?? pool.active_from_level ?? 1);
      if (!Number.isSafeInteger(level) || level < 1 || level > 10000 || !Array.isArray(body.tiers) ||
          !body.tiers.length || body.tiers.length > 500 || body.tiers.some(x => !Number.isSafeInteger(x?.amount) ||
            x.amount < 1 || x.amount > 100000000 || !Number.isInteger(x.total_count) || x.total_count < 1 || x.total_count > 10000)) {
        return fail(400,'Enter Positive Whole Dollar Prizes And Counts');
      }
      const tiers = normalizeEnvelopeTiers(body.tiers.map(({amount,total_count,label}) =>
        ({amount,total_count,label:String(label || '').slice(0,80)})));
      config = {enabled:true,tiers,draws:[],active_from_level:level};
    } else if (!toggle && (!uuid.test(body.draw_id) || (action === 'pick' && ![1,2,3].includes(body.pick)))) {
      return fail(400,'Choose A Verified Knockout And A Valid Chest');
    }
    const result = await db.rpc('commander_chest_action',{
      p_event:t.id,p_venue:t.venue_id,p_actor:String(staff.id),p_action:action,
      p_draw:config || toggle ? null : body.draw_id,p_pick:action === 'pick' ? body.pick : null,
      p_config:config,p_version:config ? version : toggle ? t.updated_at : null
    });
    if (result.error?.code === 'P0001') return fail(409,result.error.message,'CONFLICT');
    if (result.error) throw result.error;
    if (!result.data.replayed) await logAction('mystery_bounty_'+action,{
      staffId:staff.id,venueId:t.venue_id,entityType:'tournament',entityId:t.id,
      details:{draw_id:result.data.id,job_id:result.data.job_id},req
    }).catch(err=>reportApiError(err,req));
    if (toggle) return send(result.data);
    if (config) return send({mystery_bounty:summarizeMysteryBountyPool(config),updated_at:result.data.updated_at});
    return send({...result.data,stage:await stage()});
  } catch (err) {
    reportApiError(err,req);
    return fail(500,'Refresh To Confirm Draw Status');
  }
}
