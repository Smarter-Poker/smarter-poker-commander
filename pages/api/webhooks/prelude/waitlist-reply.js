import { readAllPages } from '../../../../src/lib/commander/pagedRead';
import { runPreludeInbound, normalizeSmsPhone, guardSnapshot, isActiveSmsEntry } from '../../../../src/lib/commander/preludeInbound';
import { parseSmsReplyCommand } from '../../../../src/lib/commander/smsReplyParser';
import { waitlistDeadline } from '../../../../src/lib/commander/waitlistDeadline';
const EXTENDED_MARKER = '[Extended +15m]';
const EXTENSION_MINUTES = 15;
const reply = (text, data = {}) => ({ reply: text, ...data });
export async function processWaitlistReply({ supabase, venueId, fromPhone, bodyText }) {
    const parsed = parseSmsReplyCommand(bodyText);
    if (parsed.command === 'unknown') {
      return reply(
        'Reply YES To Check In, 15 For +15m Hold, STATUS For Position, Or CANCEL To Leave Waitlist.',
        { command: 'unknown' }
      );
    }



    // Find active waitlist entries matching this phone number (bounded query)
    let candidates;
    try { ({ rows: candidates } = await readAllPages(() => supabase
      .from('commander_waitlist')
      .select(
        'id, venue_id, player_id, player_name, player_phone, game_type, stakes, status, signup_method, position, checked_in_at, estimated_wait_minutes, notes, pass_count, hold_expires_at, call_expires_at, created_at, last_called_at, call_count, arrival_extension_used'
      )
      .eq('venue_id', venueId).in('status', ['waiting', 'called'])
      , { maxRows: 100000 })); } catch { throw new Error('Waitlist Reply Failed'); }

    const entry = (candidates || []).filter(row => isActiveSmsEntry(row)).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).find(
      (row) => normalizeSmsPhone(row.player_phone) === fromPhone
    );

    if (!entry) {
      return reply(
        'No Active Waitlist Entry Found For This Phone Number.',
        { command: parsed.command, matched: false }
      );
    }

    const gameLabel = `${entry.stakes || ''} ${String(entry.game_type || 'NLH').toUpperCase()}`.trim();
    const existingNotes = typeof entry.notes === 'string' ? entry.notes.trim() : '';
    const nowIso = new Date().toISOString();

    if (parsed.command === 'checkin') {
      const currentMethod = String(entry.signup_method || 'web').toLowerCase();
      const nextSignupMethod = ['web', 'online', 'app', 'remote', ''].includes(currentMethod)
        ? 'checked_in'
        : entry.signup_method;
      const nextNotes = existingNotes.includes('[Checked In:')
        ? existingNotes
        : existingNotes
          ? `${existingNotes} [Checked In: SMS]`
          : '[Checked In: SMS]';

      const updateQuery = supabase
        .from('commander_waitlist')
        .update({
          signup_method: nextSignupMethod,
          checked_in_at: entry.checked_in_at || nowIso,
          notes: nextNotes,
        })
        .eq('id', entry.id)
        .eq('venue_id', entry.venue_id).eq('status', entry.status);
      const { data: changed, error: writeErr } = await guardSnapshot(updateQuery, entry).select('id');

      if (writeErr || !changed?.length) {
        console.error('[waitlist/sms-reply] Check-in update error:', writeErr?.message || writeErr);
        throw new Error('Waitlist Reply Failed');
      }

      return reply(
        `Checked In For ${gameLabel}! The Brush Desk Has Marked You Here.`,
        { command: 'checkin', entry_id: entry.id, signup_method: nextSignupMethod }
      );
    }

    if (parsed.command === 'extend') {
      if (entry.arrival_extension_used || existingNotes.includes(EXTENDED_MARKER)) {
        return reply(
          `Your +15 Minute Extension Was Already Applied For ${gameLabel}. Please Check In At The Desk.`,
          { command: 'extend', entry_id: entry.id, already_extended: true }
        );
      }

      const deadline = waitlistDeadline(entry);
      if (!deadline || entry.checked_in_at) return reply(
        `No Arrival Hold Is Available To Extend For ${gameLabel}. Please Check In At The Desk.`,
        { command: 'extend', entry_id: entry.id, matched: false }
      );
      const deadlineColumn = entry.status === 'called' ? 'call_expires_at' : 'hold_expires_at';
      const extendedDeadline = new Date(Date.parse(deadline) + EXTENSION_MINUTES * 60000).toISOString();

      const nextNotes = existingNotes
        ? `${existingNotes} [On My Way +15m] ${EXTENDED_MARKER}`
        : `[On My Way +15m] ${EXTENDED_MARKER}`;
      const updateQuery = supabase
        .from('commander_waitlist')
        .update({
          notes: nextNotes,
          [deadlineColumn]: extendedDeadline,
          arrival_extension_used: true,
        })
        .eq('id', entry.id)
        .eq('venue_id', entry.venue_id).eq('status', entry.status)
        .eq('arrival_extension_used', false).is('checked_in_at', null);
      const { data: changed, error: writeErr } = await guardSnapshot(updateQuery, entry).select('id');

      if (writeErr || !changed?.length) {
        console.error('[waitlist/sms-reply] Extend update error:', writeErr?.message || writeErr);
        throw new Error('Waitlist Reply Failed');
      }

      return reply(
        `Extended Your ${gameLabel} Waitlist Hold By 15 Minutes. Reply YES When You Arrive.`,
        { command: 'extend', entry_id: entry.id, extended_minutes: EXTENSION_MINUTES }
      );
    }

    if (parsed.command === 'cancel') {
      const updateQuery = supabase
        .from('commander_waitlist')
        .update({ status: 'removed' })
        .eq('id', entry.id)
        .eq('venue_id', entry.venue_id).eq('status', entry.status);
      const { data: changed, error: writeErr } = await guardSnapshot(updateQuery, entry).select('id');

      if (writeErr || !changed?.length) {
        console.error('[waitlist/sms-reply] Cancel update error:', writeErr?.message || writeErr);
        throw new Error('Waitlist Reply Failed');
      }

      return reply(
        `Removed You From The ${gameLabel} Waitlist. Hope To See You Next Session!`,
        { command: 'cancel', entry_id: entry.id, status: 'removed' }
      );
    }

    // command === 'status'
    const { data: queueRows, error: queueErr } = await supabase
      .from('commander_waitlist')
      .select('id, position, created_at')
      .eq('venue_id', entry.venue_id)
      .eq('game_type', entry.game_type)
      .eq('stakes', entry.stakes)
      .eq('venue_id', venueId).in('status', ['waiting', 'called'])
      .order('position', { ascending: true })
      .order('created_at', { ascending: true })
      .limit(200);

    if (queueErr) {
      console.error('[waitlist/sms-reply] Queue status error:', queueErr.message || queueErr);
      throw new Error('Waitlist Reply Failed');
    }

    const idx = (queueRows || []).findIndex((r) => r.id === entry.id);
    const position = idx >= 0 ? idx + 1 : Number(entry.position) || 1;
    const totalInQueue = Array.isArray(queueRows) ? queueRows.length : position;

    return reply(
      `You Are #${position} Of ${totalInQueue} On The ${gameLabel} Waitlist (Status: ${entry.status}).`,
      { command: 'status', entry_id: entry.id, position, total_in_queue: totalInQueue }
    );
}
export default (req, res) => runPreludeInbound(req, res, processWaitlistReply);
export const config = { api: { bodyParser: false } };
