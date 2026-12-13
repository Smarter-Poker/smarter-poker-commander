import { runPreludeInbound, normalizeSmsPhone, guardSnapshot, isActiveSmsEntry } from '../../../../src/lib/commander/preludeInbound';
import { checkPlayerSelfExclusion } from '../../../../src/lib/commander/selfExclusionGuard';
import { WAITLIST_FULL_MESSAGE } from '../../../../src/lib/commander/venueSettings';
import { readCashWaitlistContext } from '../../../../src/lib/commander/cashWaitlistAdmission';
import { isCashGame } from '../../../../src/lib/commander/cashWaitlist';
import { readAllPages } from '../../../../src/lib/commander/pagedRead';
const reply = text => ({ reply: text });
const changedReply = text => ({ reply: text, changed: true });
function normalizeStakes(stakes) {
  return String(stakes || '').replace(/\$/g, '').replace(/\s+/g, '').toLowerCase();
}

function formatGameLabel(gameType, stakes) {
  const st = String(stakes || '').trim();
  const gt = String(gameType || 'NLH').trim().toUpperCase();
  return [st, gt].filter(Boolean).join(' ') || 'Poker Waitlist';
}

export function parseInboundSmsCommand(bodyText) {
  const cleaned = String(bodyText ?? '').trim().replace(/\s+/g, ' ');
  if (!cleaned) return { action: 'help' };

  const upper = cleaned.toUpperCase();
  const token = upper.replace(/[!?.]+$/g, '').trim();

  if (token === '1' || token === 'YES' || token === 'CONFIRM') {
    return { action: 'confirm' };
  }
  if (token === '2' || token === 'PASS' || token === 'DELAY') {
    return { action: 'pass' };
  }
  if (token === 'STATUS' || token === 'POS' || token === 'POSITION') {
    return { action: 'status' };
  }
  if (token === 'LEAVE' || token === 'CANCEL' || token === 'STOP') {
    return { action: 'leave' };
  }

  const joinMatch = cleaned.match(/^JOIN(?:\s+(.+))?$/i);
  if (joinMatch) {
    return { action: 'join', rawGame: String(joinMatch[1] || '').trim() };
  }

  return { action: 'help' };
}

function matchActiveGame(games, rawGame) {
  const query = String(rawGame || '').trim().toLowerCase();
  if (!query || !Array.isArray(games) || games.length === 0) return null;

  const queryStakes = normalizeStakes(query.replace(/[a-z\s]+/gi, ''));
  const queryTokens = query.replace(/\$/g, '').split(/\s+/).filter(Boolean);

  for (const g of games) {
    const gt = String(g.game_type || '').toLowerCase();
    const st = normalizeStakes(g.stakes);
    const full = `${st} ${gt}`.trim();
    const reverse = `${gt} ${st}`.trim();
    if (query.replace(/\$/g, '') === full || query.replace(/\$/g, '') === reverse) {
      return g;
    }
    if (queryStakes && st && st === queryStakes) {
      const mentionsType = queryTokens.some((t) => t === gt || (gt === 'nlh' && (t === 'holdem' || t === 'nlhe')));
      if (mentionsType || queryTokens.length === 1) return g;
    }
  }

  // Relaxed match: every token appears in combined stakes + game_type
  for (const g of games) {
    const combined = `${normalizeStakes(g.stakes)} ${String(g.game_type || '').toLowerCase()}`;
    if (queryTokens.every((t) => combined.includes(t))) {
      return g;
    }
  }

  return null;
}

export async function processInbound({ supabase, venueId, fromPhone, bodyText }) {
    const cmd = parseInboundSmsCommand(bodyText);

    if (cmd.action === 'help') {
      return reply(

        'Club Commander Waitlist SMS: Reply 1 To Confirm Seat, 2 To Pass, STATUS For Queue Position, LEAVE To Cancel, Or JOIN <Stakes Game>.'
      );
    }

    if (!fromPhone) {
      return reply(

        'Could Not Identify Your Phone Number. Please Check In At The Poker Room Front Desk.'
      );
    }



    // Load active waitlist entries (waiting / called) and match by full normalized E.164 identity
    let activeRows;
    try { ({ rows: activeRows } = await readAllPages(() => supabase
      .from('commander_waitlist')
      .select('id, venue_id, player_id, player_name, player_phone, game_type, stakes, status, position, notes, pass_count, hold_expires_at, call_expires_at, created_at, last_called_at, call_count, checked_in_at, arrival_extension_used')
      .eq('venue_id', venueId)
      .in('status', ['waiting', 'called'])
      , { maxRows: 100000 })); } catch { throw new Error('Waitlist Command Failed'); }

    const matchedEntries = (activeRows || []).filter(row => isActiveSmsEntry(row)).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).filter(
      (row) => normalizeSmsPhone(row.player_phone) === fromPhone
    );
    const primaryEntry =
      matchedEntries.find((row) => row.status === 'called') || matchedEntries[0] || null;

    // ── CONFIRM (1 / YES / CONFIRM) ──────────────────────────────────────────
    if (cmd.action === 'confirm') {
      if (!primaryEntry) {
        return reply(

          'No Active Waitlist Entry Was Found For Your Number. Reply JOIN <Game> Or Visit The Front Desk.'
        );
      }

      const existingNotes = String(primaryEntry.notes || '').trim();
      const tag = '[SMS CONFIRMED]';
      const nextNotes = existingNotes.includes(tag)
        ? existingNotes
        : (existingNotes ? `${existingNotes} ${tag}` : tag);

      const updateQuery = supabase
        .from('commander_waitlist')
        .update({ notes: nextNotes })
        .eq('id', primaryEntry.id).eq('venue_id', venueId).eq('status', primaryEntry.status)
        .eq('created_at', primaryEntry.created_at);
      const { data: changed, error: writeErr } = await guardSnapshot(updateQuery, primaryEntry).select('id');

      if (writeErr || !changed?.length) {
        console.warn('[prelude-inbound] Confirm update error:', writeErr?.message);
        throw new Error('Waitlist Command Failed');
      }

      const label = formatGameLabel(primaryEntry.game_type, primaryEntry.stakes);
      return changedReply(
        `Seat Confirmed For ${label}! Please Report To The Poker Room Desk.`
      );
    }

    // ── PASS (2 / PASS / DELAY) ──────────────────────────────────────────────
    if (cmd.action === 'pass') {
      if (!primaryEntry) {
        return reply(

          'No Active Waitlist Entry Was Found For Your Number. Reply JOIN <Game> Or Visit The Front Desk.'
        );
      }

      const nextPassCount = (Number(primaryEntry.pass_count) || 0) + 1;
      const nowIso = new Date().toISOString();

      const updateQuery = supabase
        .from('commander_waitlist')
        .update({
          created_at: nowIso,
          pass_count: nextPassCount,
          status: 'waiting',
        })
        .eq('id', primaryEntry.id).eq('venue_id', venueId).eq('status', primaryEntry.status)
        .eq('created_at', primaryEntry.created_at);
      const { data: changed, error: writeErr } = await guardSnapshot(updateQuery, primaryEntry).select('id');

      if (writeErr || !changed?.length) {
        console.warn('[prelude-inbound] Pass update error:', writeErr?.message);
        throw new Error('Waitlist Command Failed');
      }

      const label = formatGameLabel(primaryEntry.game_type, primaryEntry.stakes);
      return changedReply(
        `Passed On ${label} (Pass #${nextPassCount}). You Have Been Moved Down The Waitlist.`
      );
    }

    // ── LEAVE (LEAVE / CANCEL / STOP) ────────────────────────────────────────
    if (cmd.action === 'leave') {
      if (matchedEntries.length === 0) {
        return reply(

          'You Have No Active Waitlist Entries To Cancel.'
        );
      }

      for (const entry of matchedEntries) {
        const query = supabase.from('commander_waitlist').update({ status: 'removed' })
          .eq('id', entry.id).eq('venue_id', venueId).eq('status', entry.status).eq('created_at', entry.created_at);
        const { data, error } = await guardSnapshot(query, entry).select('id');
        if (error || !data?.length) throw new Error('Waitlist Command Failed');
      }

      const label = formatGameLabel(primaryEntry.game_type, primaryEntry.stakes);
      return changedReply(
        `You Have Been Removed From The ${label} Waitlist. Reply JOIN <Game> Anytime To Rejoin.`
      );
    }

    // ── STATUS (STATUS / POS / POSITION) ─────────────────────────────────────
    if (cmd.action === 'status') {
      if (!primaryEntry) {
        return reply(

          'You Are Not Currently On An Active Waitlist. Reply JOIN <Stakes Game> To Join.'
        );
      }

      const { data: queueRows, error: queueErr } = await supabase
        .from('commander_waitlist')
        .select('id, stakes, position, created_at, status')
        .eq('venue_id', primaryEntry.venue_id)
        .ilike('game_type', primaryEntry.game_type || '')
        .eq('venue_id', venueId)
      .in('status', ['waiting', 'called'])
        .order('position', { ascending: true })
        .order('created_at', { ascending: true })
        .limit(500);

      if (queueErr) {
        console.warn('[prelude-inbound] Status queue lookup error:', queueErr.message);
        throw new Error('Waitlist Command Failed');
      }

      const targetStakes = normalizeStakes(primaryEntry.stakes);
      const sameGame = (queueRows || []).filter(
        (row) => normalizeStakes(row.stakes) === targetStakes
      );
      const idx = sameGame.findIndex((row) => String(row.id) === String(primaryEntry.id));
      const pos = idx >= 0 ? idx + 1 : 1;
      const total = Math.max(sameGame.length, pos);
      const label = formatGameLabel(primaryEntry.game_type, primaryEntry.stakes);
      const stateLabel = primaryEntry.status === 'called' ? 'Seat Called' : 'Waiting';

      return reply(

        `${label} Waitlist Status: Position #${pos} Of ${total} (${stateLabel}). Reply 1 To Confirm, 2 To Pass, Or LEAVE To Cancel.`
      );
    }

    // ── JOIN (JOIN <stakes/game>) ────────────────────────────────────────────
    if (cmd.action === 'join') {
      const resolvedVenueId = venueId;
      let resolvedPlayerName = primaryEntry?.player_name || '';

      if (!resolvedVenueId || !resolvedPlayerName) {
        const { data: members, error: membersErr } = await supabase
          .from('commander_members')
          .select('id, venue_id, first_name, last_name, phone').eq('venue_id', venueId)
          .limit(500);
        if (membersErr) {
          console.error('[prelude-inbound] member lookup error:', membersErr.message || membersErr);
        }

        const matchedMember = (members || []).find(
          (m) => normalizeSmsPhone(m.phone) === fromPhone
        );
        if (matchedMember) {

          const fullName = `${matchedMember.first_name || ''} ${matchedMember.last_name || ''}`.trim();
          resolvedPlayerName = resolvedPlayerName || fullName;
        }
      }

      let context;
      try { context = await readCashWaitlistContext(supabase,resolvedVenueId); }
      catch(error) {
        console.warn('[prelude-inbound] Cash game lookup failed:',error?.code || 'database_error');
        throw new Error('Waitlist Command Failed');
      }
      const byTable = new Map(context.tables.map(table=>[String(table.id),table]));
      // Filter before matching, so an earlier same-stakes tournament cannot
      // mask a valid cash game. The RPC rechecks the linked table atomically.
      const games = context.games.filter(game=>['running','waiting'].includes(game.status)
        && isCashGame(game,byTable.get(String(game.table_id))));
      const matchedGame = matchActiveGame(games, cmd.rawGame);

      if (!matchedGame) {
        const uniqueLabels = Array.from(
          new Set(games.map((g) => formatGameLabel(g.game_type, g.stakes)))
        ).slice(0, 8);
        if (uniqueLabels.length === 0) {
          return reply(

            'No Active Poker Games Were Found Right Now. Please Check In At The Front Desk.'
          );
        }
        return reply(

          `Active Games: ${uniqueLabels.join(', ')}. Reply JOIN <Stakes Game> To Join A Waitlist.`
        );
      }

      const alreadyOnSame = matchedEntries.find(
        (row) =>
          String(row.venue_id) === String(resolvedVenueId) &&
          String(row.game_type || '').toLowerCase() === String(matchedGame.game_type || '').toLowerCase() &&
          normalizeStakes(row.stakes) === normalizeStakes(matchedGame.stakes)
      );

      const gameLabel = formatGameLabel(matchedGame.game_type, matchedGame.stakes);
      if (alreadyOnSame) {
        return reply(

          `You Are Already On The ${gameLabel} Waitlist. Reply STATUS For Your Position Or LEAVE To Cancel.`
        );
      }

      // 2026-12-10 route audit: a text message put the sender straight onto
      // the list. A self-excluded or banned player joined by texting JOIN, and
      // the room's Max Waitlist Size did not apply. These are the two checks
      // the public join route runs (waitlist/public-join). The reply for an
      // excluded player says only to see the desk.
      // The member row is found by the last ten digits, as everywhere else in
      // this route: the stored phone is rarely in the format the carrier sends.
      let roomMembers;
      try {
        ({ rows: roomMembers } = await readAllPages(
          () => supabase
            .from('commander_members')
            .select('id, phone')
            .eq('venue_id', resolvedVenueId),
          { maxRows: 100000 }
        ));
      } catch (roomMembersErr) {
        console.warn('[prelude-inbound] Member lookup for exclusion check failed:', roomMembersErr?.message || roomMembersErr);
        return reply( 'We Could Not Add You To The Waitlist Right Now. Please See The Front Desk.');
      }
      const roomMember = (roomMembers || []).find((m) => normalizeSmsPhone(m.phone) === fromPhone) || null;
      const excl = await checkPlayerSelfExclusion(supabase, {
        venueId: resolvedVenueId,
        memberId: roomMember?.id || null,
        playerPhone: fromPhone,
      });
      // An exclusion record that could not be read is "could not check",
      // never "not excluded": the join is refused, as public-join does.
      if (!excl || excl.excluded || excl.unavailable) {
        return reply( 'We Could Not Add You To The Waitlist. Please See The Front Desk.');
      }
      const { data: joined, error: insertErr } = await supabase.rpc('commander_sms_join_waitlist', {
        p_venue: venueId, p_game: matchedGame.id, p_phone: fromPhone,
        p_name: resolvedPlayerName || `SMS Player ${fromPhone.slice(-4)}`,
      });
      if (insertErr || !joined) throw new Error('Waitlist Join Failed');
      if (!joined.joined) {
        if (joined.reason === 'full') return reply(WAITLIST_FULL_MESSAGE);
        if (joined.reason === 'already_waiting') return reply(`You Are Already On The ${gameLabel} Waitlist. Reply STATUS For Your Position Or LEAVE To Cancel.`);
        return reply('We Could Not Add You To The Waitlist Right Now. Please See The Front Desk.');
      }

      return changedReply(
        `Joined The ${gameLabel} Waitlist! Reply STATUS For Your Position Or LEAVE To Cancel.`
      );
    }

    return reply(

      'Club Commander Waitlist SMS: Reply 1 To Confirm, 2 To Pass, STATUS, LEAVE, Or JOIN <Game>.'
    );
}
export default (req, res) => runPreludeInbound(req, res, processInbound);
export const config = { api: { bodyParser: false } };
