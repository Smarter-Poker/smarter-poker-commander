/**
 * Commercial VIP & Streamed Feature-Table Curated Lineup Builder Panel
 * Phase 3 Wave 2 - Item #15
 *
 * Mounted via `next/dynamic(..., { ssr: false })` in `pages/commander/streaming.js`.
 * Curates 6-to-9 main seats + ordered standby alternates with minimum buy-in & hours
 * commitments, signed RSVP status updates, automatic alternate promotion, and public
 * FIFO waitlist seat-lock protection (`bypass_public_fifo_waitlist: true`).
 */
import { useState, useEffect, useCallback } from 'react';
import { Users, ChevronDown, ChevronUp, ShieldCheck, UserPlus, Lock, Copy, Check, CheckCircle2 } from 'lucide-react';
import { SatinPanel, SatinButton, SatinChip } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, asNumber, asObject, readJson } from '../../../lib/commander/apiShape';

export default function FeatureLineupBuilderPanel({ venueId, onNotify }) {
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [lineups, setLineups] = useState([]);
  const [selectedLineupId, setSelectedLineupId] = useState('');
  const [mintedRsvpTokens, setMintedRsvpTokens] = useState({});
  const [copiedSeatId, setCopiedSeatId] = useState('');

  // Create lineup form state
  const [title, setTitle] = useState('Friday Night Streamed Feature Game');
  const [tableNumber, setTableNumber] = useState('1');
  const [gameType, setGameType] = useState('NLH');
  const [stakes, setStakes] = useState('25/50');
  const [minBuyinDollars, setMinBuyinDollars] = useState('10000');
  const [minHours, setMinHours] = useState('5');

  // Add player form state
  const [playerName, setPlayerName] = useState('');
  const [playerRole, setPlayerRole] = useState('main');
  const [playerBuyinDollars, setPlayerBuyinDollars] = useState('10000');
  const [playerHours, setPlayerHours] = useState('5');

  const report = useCallback((type, text) => {
    if (typeof onNotify === 'function') onNotify({ type, text });
  }, [onNotify]);

  const loadLineups = useCallback(async () => {
    if (!venueId) return;
    try {
      const res = await commanderFetch(`/api/commander/streaming/feature-lineups?venue_id=${encodeURIComponent(venueId)}`);
      const json = await readJson(res);
      if (res.ok && json?.success) {
        const list = asArray(apiData(json).lineups);
        setLineups(list);
        setMintedRsvpTokens((prev) => {
          const merged = { ...prev };
          for (const l of list) {
            const tokMap = asObject(l?.rsvp_tokens);
            for (const [seatId, tok] of Object.entries(tokMap)) {
              if (tok) merged[`${l.id}:${seatId}`] = String(tok);
            }
          }
          return merged;
        });
        setSelectedLineupId((prev) => (prev && list.some((l) => l.id === prev) ? prev : (list[0]?.id || '')));
      }
    } catch { /* silent */ }
  }, [venueId]);

  useEffect(() => {
    if (expanded && venueId) {
      loadLineups();
    }
  }, [expanded, venueId, loadLineups]);

  const handleCreateLineup = async (e) => {
    e.preventDefault();
    if (!venueId || busy || !title.trim()) return;
    setBusy(true);
    try {
      const res = await commanderFetch('/api/commander/streaming/feature-lineups', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'create_lineup',
          title: title.trim(),
          table_number: Number(tableNumber) || 1,
          game_type: gameType.trim() || 'NLH',
          stakes: stakes.trim() || '5/10',
          min_buyin_cents: Math.round((Number(minBuyinDollars) || 0) * 100),
          min_hours_commitment: Number(minHours) || 4,
          scheduled_start: new Date(Date.now() + 2 * 3600 * 1000).toISOString(),
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        report('error', json?.error?.message || json?.error || 'Could Not Create Feature Lineup');
        return;
      }
      report('success', 'Curated VIP Feature-Table Lineup Created');
      await loadLineups();
    } catch {
      report('error', 'Network Error Creating Feature Lineup');
    } finally {
      setBusy(false);
    }
  };

  const handleAddPlayer = async (e) => {
    e.preventDefault();
    if (!venueId || busy || !selectedLineupId || !playerName.trim()) return;
    setBusy(true);
    try {
      const res = await commanderFetch('/api/commander/streaming/feature-lineups', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'add_player',
          lineup_id: selectedLineupId,
          player_name: playerName.trim(),
          role: playerRole,
          committed_buyin_cents: Math.round((Number(playerBuyinDollars) || 0) * 100),
          committed_hours: Number(playerHours) || 4,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        report('error', json?.error?.message || json?.error || 'Player Commitment Rejected');
        return;
      }
      const d = asObject(apiData(json));
      if (d.seat_entry_id && d.rsvp_token) {
        setMintedRsvpTokens((prev) => ({
          ...prev,
          [`${selectedLineupId}:${d.seat_entry_id}`]: String(d.rsvp_token),
        }));
      }
      setPlayerName('');
      report('success', 'Player Added With Signed RSVP Token');
      await loadLineups();
    } catch {
      report('error', 'Network Error Adding Lineup Player');
    } finally {
      setBusy(false);
    }
  };

  const handleRsvpUpdate = async (lineupId, seatEntryId, rsvpStatus) => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await commanderFetch('/api/commander/streaming/feature-lineups', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'rsvp_update',
          lineup_id: lineupId,
          seat_entry_id: seatEntryId,
          rsvp_status: rsvpStatus,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        report('error', json?.error?.message || json?.error || 'Could Not Update RSVP');
        return;
      }
      const promoted = apiData(json).promoted_alternate;
      report(
        'success',
        promoted
          ? `RSVP Updated - Promoted Alternate ${promoted.player_name} To Seat ${promoted.assigned_seat_number}`
          : `RSVP Updated (${rsvpStatus.toUpperCase()})`,
      );
      await loadLineups();
    } catch {
      report('error', 'Network Error Updating RSVP');
    } finally {
      setBusy(false);
    }
  };

  const handleSetLineupStatus = async (lineupId, nextStatus) => {
    if (!venueId || !lineupId || busy) return;
    setBusy(true);
    try {
      const res = await commanderFetch('/api/commander/streaming/feature-lineups', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'set_status',
          lineup_id: lineupId,
          status: nextStatus,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        report('error', json?.error?.message || json?.error || 'Could Not Update Feature Lineup Status');
        return;
      }
      report('success', `Feature Lineup Status Updated To ${String(nextStatus).toUpperCase()}`);
      await loadLineups();
    } catch {
      report('error', 'Network Error Updating Lineup Status');
    } finally {
      setBusy(false);
    }
  };

  const handleCopyVipRsvpLink = async (lineupId, seatEntryId) => {
    const token = mintedRsvpTokens[`${lineupId}:${seatEntryId}`] || '';
    const base = typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'https://commander.smarter.poker';
    const rsvpUrl = `${base}/hub/commander/vip-rsvp?lineup_id=${encodeURIComponent(lineupId)}&seat_entry_id=${encodeURIComponent(seatEntryId)}${token ? `&token=${encodeURIComponent(token)}` : ''}`;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(rsvpUrl);
        setCopiedSeatId(seatEntryId);
        setTimeout(() => setCopiedSeatId(''), 2000);
        report('success', 'Signed VIP RSVP Link Copied To Clipboard');
      } else {
        report('error', 'Clipboard Unavailable In This Browser');
      }
    } catch {
      report('error', 'Could Not Copy VIP RSVP Link');
    }
  };

  const activeLineup = lineups.find((l) => l.id === selectedLineupId) || lineups[0] || null;
  const seatLock = asObject(activeLineup?.seat_lock);
  const roster = asArray(activeLineup?.roster);

  return (
    <SatinPanel depth="raised" data-testid="feature-lineup-builder-panel" className="p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-lg bg-[#1054AE]/20 border border-[#1E3A5F] flex items-center justify-center shrink-0">
            <Users className="w-4 h-4 text-[#F2F7FF]" />
          </div>
          <div>
            <div className="text-sm font-bold text-[#F2F7FF]">VIP &amp; Streamed Feature-Table Curated Lineup Builder</div>
            <div className="text-xs text-[#9FB3C8]">
              6-To-9 Invited Main Seats, Ordered Standby Alternates, Signed RSVP Links, And Public FIFO Waitlist Seat Lock.
            </div>
          </div>
        </div>
        <SatinButton
          variant="secondary"
          size="sm"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
          className="min-h-[44px] px-3.5 text-xs font-semibold flex items-center gap-1.5"
        >
          {expanded ? 'Hide Lineup Studio' : 'Curate VIP Lineup'}
          {expanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
        </SatinButton>
      </div>

      {expanded && (
        <div className="pt-3 border-t border-[#1E3A5F] space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            {/* Create Curated Lineup */}
            <SatinPanel depth="inset" className="p-3.5 space-y-2.5">
              <div className="text-xs font-bold text-[#F2F7FF]">Create Curated Feature Lineup</div>
              <form onSubmit={handleCreateLineup} className="space-y-2">
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Broadcast / VIP Game Title"
                  className="w-full min-h-[44px] px-3 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                />
                <div className="grid grid-cols-3 gap-2">
                  <input
                    type="number"
                    min="1"
                    value={tableNumber}
                    onChange={(e) => setTableNumber(e.target.value)}
                    placeholder="Table #"
                    className="min-h-[44px] px-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                  />
                  <input
                    type="text"
                    value={gameType}
                    onChange={(e) => setGameType(e.target.value)}
                    placeholder="Game (NLH/PLO)"
                    className="min-h-[44px] px-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                  />
                  <input
                    type="text"
                    value={stakes}
                    onChange={(e) => setStakes(e.target.value)}
                    placeholder="Stakes"
                    className="min-h-[44px] px-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="number"
                    min="0"
                    value={minBuyinDollars}
                    onChange={(e) => setMinBuyinDollars(e.target.value)}
                    placeholder="Min Buy-In ($)"
                    className="min-h-[44px] px-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                  />
                  <input
                    type="number"
                    min="1"
                    value={minHours}
                    onChange={(e) => setMinHours(e.target.value)}
                    placeholder="Min Hours"
                    className="min-h-[44px] px-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                  />
                </div>
                <SatinButton
                  type="submit"
                  variant="primary"
                  size="sm"
                  disabled={busy}
                  className="w-full min-h-[44px] text-xs font-bold justify-center"
                >
                  Create Curated Feature Lineup
                </SatinButton>
              </form>
            </SatinPanel>

            {/* Invite Main Seat or Standby Alternate */}
            <SatinPanel depth="inset" className="p-3.5 space-y-2.5">
              <div className="text-xs font-bold text-[#F2F7FF]">Invite VIP Seat Or Standby Alternate</div>
              {lineups.length > 0 && (
                <select
                  value={selectedLineupId}
                  onChange={(e) => setSelectedLineupId(e.target.value)}
                  className="w-full min-h-[44px] px-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                >
                  {lineups.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.title} (T{l.table_number ?? '--'} · {l.game_type} {l.stakes})
                    </option>
                  ))}
                </select>
              )}
              <form onSubmit={handleAddPlayer} className="space-y-2">
                <input
                  type="text"
                  value={playerName}
                  onChange={(e) => setPlayerName(e.target.value)}
                  placeholder="Invited Player Name"
                  className="w-full min-h-[44px] px-3 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                />
                <div className="grid grid-cols-3 gap-2">
                  <select
                    value={playerRole}
                    onChange={(e) => setPlayerRole(e.target.value)}
                    className="min-h-[44px] px-2 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                  >
                    <option value="main">Main Lineup</option>
                    <option value="alternate">Standby Alt</option>
                  </select>
                  <input
                    type="number"
                    min="0"
                    value={playerBuyinDollars}
                    onChange={(e) => setPlayerBuyinDollars(e.target.value)}
                    placeholder="Buy-In ($)"
                    className="min-h-[44px] px-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                  />
                  <input
                    type="number"
                    min="1"
                    value={playerHours}
                    onChange={(e) => setPlayerHours(e.target.value)}
                    placeholder="Hours"
                    className="min-h-[44px] px-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                  />
                </div>
                <SatinButton
                  type="submit"
                  variant="primary"
                  size="sm"
                  disabled={busy || !activeLineup}
                  className="w-full min-h-[44px] text-xs font-bold flex items-center justify-center gap-1.5"
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  Add To Curated Roster
                </SatinButton>
              </form>
            </SatinPanel>
          </div>

          {activeLineup && (
            <SatinPanel depth="inset" className="p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-bold text-[#F2F7FF]">
                  {activeLineup.title} · Min ${(asNumber(activeLineup.min_buyin_cents, 0) / 100).toLocaleString()} · {activeLineup.min_hours_commitment}h Commitment · Status: {String(activeLineup.status || 'curating').toUpperCase()}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-[#102238] border border-[#0C55C0] text-[#F2F7FF]">
                    <Lock className="w-3 h-3" />
                    Public FIFO Waitlist Seat-Locked ({asNumber(seatLock.filled_main_seats, 0)}/{asNumber(seatLock.max_main_seats, 8)} Main · {asNumber(seatLock.standby_alternate_count, 0)} Standby)
                  </span>
                  {activeLineup.status !== 'completed' && activeLineup.status !== 'cancelled' && (
                    <>
                      <SatinButton
                        variant="primary"
                        size="sm"
                        disabled={busy}
                        onClick={() =>
                          handleSetLineupStatus(
                            activeLineup.id,
                            activeLineup.status === 'locked' ? 'live' : 'locked',
                          )
                        }
                        data-testid="lock-activate-lineup-btn"
                        className="min-h-[44px] px-3 text-xs font-bold flex items-center gap-1.5"
                      >
                        <Lock className="w-3.5 h-3.5" />
                        Lock &amp; Activate Lineup
                      </SatinButton>
                      <SatinButton
                        variant="secondary"
                        size="sm"
                        disabled={busy}
                        onClick={() => handleSetLineupStatus(activeLineup.id, 'completed')}
                        data-testid="complete-lineup-btn"
                        className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Complete Lineup
                      </SatinButton>
                    </>
                  )}
                </div>
              </div>

              {roster.length === 0 ? (
                <div className="text-xs text-[#9FB3C8] py-2">No Invited Players Added Yet.</div>
              ) : (
                <div className="space-y-1.5">
                  {roster.map((entry) => (
                    <div
                      key={entry.seat_entry_id}
                      className="p-2.5 rounded-lg bg-[#0D192E] border border-[#1E3A5F] flex flex-wrap items-center justify-between gap-2"
                    >
                      <div>
                        <div className="text-xs font-bold text-[#F2F7FF]">
                          {entry.role === 'main' && entry.seat_number
                            ? `Seat ${entry.seat_number}`
                            : `Alt #${entry.alternate_order || 1}`}{' '}
                          · {entry.player_name}
                        </div>
                        <div className="text-[11px] text-[#9FB3C8]">
                          ${(asNumber(entry.committed_buyin_cents, 0) / 100).toLocaleString()} · {entry.committed_hours}h · Status: {String(entry.rsvp_status).toUpperCase()}
                        </div>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        <SatinButton
                          variant="secondary"
                          size="sm"
                          onClick={() => handleCopyVipRsvpLink(activeLineup.id, entry.seat_entry_id)}
                          data-testid={`copy-vip-rsvp-${entry.seat_entry_id}`}
                          className="min-h-[44px] px-2.5 text-[11px] font-semibold flex items-center gap-1"
                        >
                          {copiedSeatId === entry.seat_entry_id ? (
                            <Check className="w-3 h-3" />
                          ) : (
                            <Copy className="w-3 h-3" />
                          )}
                          {copiedSeatId === entry.seat_entry_id ? 'Copied RSVP Link' : 'Copy VIP RSVP Link'}
                        </SatinButton>
                        <SatinChip
                          selected={entry.rsvp_status === 'confirmed'}
                          onClick={() => handleRsvpUpdate(activeLineup.id, entry.seat_entry_id, 'confirmed')}
                          className="min-h-[44px] px-2.5 text-[11px] font-semibold"
                        >
                          <ShieldCheck className="w-3 h-3 mr-1 inline" />
                          Confirm
                        </SatinChip>
                        <SatinChip
                          selected={entry.rsvp_status === 'declined'}
                          tone="danger"
                          onClick={() => handleRsvpUpdate(activeLineup.id, entry.seat_entry_id, 'declined')}
                          className="min-h-[44px] px-2.5 text-[11px] font-semibold"
                        >
                          Decline / Promote Alt
                        </SatinChip>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </SatinPanel>
          )}
        </div>
      )}
    </SatinPanel>
  );
}
