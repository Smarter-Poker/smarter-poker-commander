import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardUser } from '../../../src/lib/commander/auth';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { businessDateKey, venueTimeZone } from '../../../src/lib/commander/businessDate';
import { discoveryState, eventSummary } from '../../../src/lib/home-games/hostSummary';

const fields = 'id,title,format,status,scheduled_date,start_time,game_type,stakes,max_players,min_players,commander_home_rsvps(user_id,response,is_confirmed,bringing_guests,checked_in_at),commander_home_game_tables(max_seats,status,commander_home_seat_reservations(status,late_until,arrival_at))';
const read = async query => {
  const { data, error } = await query;
  if (error) throw error;
  return data;
};

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    _supabase = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co',
      requireServiceRoleKey('home-games/host-summary')
    );
  }
  return _supabase;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({error:'Method Not Allowed'});
  }
  if (!applyRateLimit(req, res, LIMITS.read)) return;
  try {
    const user = await guardUser(req, res);
    if (!user) return;
    const id = req.query.group_id;
    if (typeof id !== 'string' || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id))
      return res.status(400).json({error:'Select A Home Game'});
    const db = getSupabase();
    const group = await read(db.from('commander_home_groups')
      .select('owner_id,name,state,timezone,club_code,is_active,is_private,created_at,last_activity_at,visibility_override_until,requires_approval')
      .eq('id',id).maybeSingle());
    if (!group || (group.owner_id !== user.id && !await read(db.from('commander_home_members')
      .select('id').eq('group_id',id).eq('user_id',user.id).eq('status','approved').in('role',['owner','admin']).maybeSingle())))
      return res.status(403).json({error:'Host Access Required'});
    const zone = venueTimeZone(group);
    const today = businessDateKey(new Date(), zone);
    const games = () => db.from('commander_home_games').select(fields).eq('group_id', id)
      .order('scheduled_date').order('start_time').order('id').limit(12);
    const count = async status => {
      const result = await db.from('commander_home_members').select('id',{count:'exact',head:true}).neq('commander_unlisted', true).eq('group_id',id).eq('status',status);
      if (result.error || result.count == null) throw result.error || new Error('Missing Membership Count');
      return result.count;
    };
    const socialPage = db.from('social_pages').select('slug,is_public,follower_count')
      .eq('linked_entity_type','home_group').eq('linked_entity_id',id).maybeSingle();
    const [page, pending, active, next, approvedRes] = await Promise.all([
      read(socialPage),
      count('pending'),
      read(games().eq('status','in_progress')),
      read(games().in('status',['scheduled','confirmed']).gte('scheduled_date',today)),
      db.from('commander_home_members').select('user_id',{count:'exact'}).neq('commander_unlisted', true).eq('group_id',id)
        .eq('status','approved'),
    ]);
    if (approvedRes.error || approvedRes.count == null) {
      throw approvedRes.error || new Error('Missing Membership Count');
    }
    const approvedRows = Array.isArray(approvedRes.data) ? approvedRes.data : [];
    const members = approvedRes.count;
    // A capped roster must never produce an invented non-responder count.
    const roster = approvedRows.length === approvedRes.count
      ? new Set(approvedRows.filter(m => m && m.user_id != null).map(m => m.user_id))
      : null;
    return res.status(200).json({
      id, owner:group.owner_id === user.id, name:group.name, code:group.club_code, slug:page?.slug || null, zone,
      listing:discoveryState(group,page), approval:group.requires_approval !== false,
      followers:page?.follower_count ?? null, members, pending,
      events:[...active,...next].map(event=>eventSummary(event, roster))
    });
  } catch (error) {
    console.warn('[home-games/host-summary]', error?.code || 'Read failed');
    return res.status(503).json({error:'Unable To Load Home Game'});
  }
}
