// A confirmed count feeds milestones. An unknown result must never trigger
// rewards, imply success, or cause the same operation to be submitted again.
export async function recordMemberVisit(db, member, visitedAt, { selfCheckin = false } = {}) {
  const { data, error } = await db.rpc('commander_record_member_visit', {
    p_venue_id: member.venue_id, p_member_id: member.id, p_visited_at: visitedAt, p_self_checkin: selfCheckin,
  });
  if (error) throw error;
  if (data?.recorded === false && selfCheckin) return null;
  if (data?.recorded !== true || !Number.isInteger(data.total_visits) || !data.last_visit) {
    throw new Error('Visit Update Could Not Be Confirmed');
  }
  return { ...member, total_visits: data.total_visits, last_visit: data.last_visit };
}
