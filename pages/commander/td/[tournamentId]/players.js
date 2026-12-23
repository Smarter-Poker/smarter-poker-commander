import { useDirectorTables } from '../../../../src/hooks/useDirectorTables';
import styles from '../../../../styles/Director.module.css';
import { DirectorNav, PhotoKey } from '../../../../src/components/commander/td/DirectorUI';
import dynamic from 'next/dynamic';
const MysteryChestOverlay = dynamic(() => import('../../../../src/components/commander/MysteryChestOverlay'), { ssr: false });
import useClubBranding from '../../../../src/lib/commander/useClubBranding';
import { CLUB_CHANGED, useConfirmationClub } from '../../../../src/lib/commander/clubConfirmation';
/**
 * Tournament Director - Players Management
 * /commander/td/[tournamentId]/players
 * Searchable player list with filter tabs (All/Active/Eliminated/Registered)
 * Tap player -> action sheet: Move, Eliminate, Rebuy, Add-on, Update Chips, Seat Change
 */
import { useRef, useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/router';
import SEOHead from '../../../../src/components/seo/SEOHead';
import CommanderLayout from '../../../../src/components/commander/shared/CommanderLayout';
import useTournamentRealtime from '../../../../src/hooks/useTournamentRealtime';
import { broadcastChange } from '../../../../src/lib/commander/useCommanderSync';
import { Trophy, LayoutGrid, Users, Monitor, Search, X, Loader2, ChevronDown, ArrowRightLeft, UserX, RotateCcw, Star, Coins, DollarSign, FileText, UserPlus, Undo2, Package, Bell, Printer, AlertTriangle, Zap, CheckCircle2 } from 'lucide-react';
import { busEmit } from '../../../../src/engine/EventBus';
import { commanderFetch } from '../../../../src/lib/commander/commanderFetch';
import {
  buildActionReceiptsHtml,
  buildBuyinReceiptsHtml,
  buildSeatChangeCardsHtml,
  buildThermalReceiptsForJob,
  formatSeatAssignmentSlip,
  autoPrintReceipt,
  autoPrintSeatChangeCards,
} from '../../../../src/lib/commander/receiptTemplates';
import { resolveConfiguredReceiptCopies } from '../../../../src/lib/commander/receiptCopyPolicy';
import { pickNextAlternateToSeat } from '../../../../src/lib/commander/tournamentMath';
import PageBar from '../../../../src/components/commander/shared/PageBar';
import { useDirectorFloorSafety } from '../../../../src/hooks/useDirectorFloorSafety';
import DirectorActionSheet from '../../../../src/components/commander/tournaments/DirectorActionSheet';
import DirectorSeatingRecovery from '../../../../src/components/commander/tournaments/DirectorSeatingRecovery';
import LoadError from '../../../../src/components/commander/shared/LoadError';
import { apiData, asArray, apiError, readJson } from '../../../../src/lib/commander/apiShape';

import { ticketNumber, assignmentLabel, registrationAttempt } from '../../../../src/lib/commander/tournamentTicket';
import { SatinPanel, SatinButton, SatinChip } from '../../../../src/components/commander/shared/Satin';
import { detectMilestoneQualifiers } from '../../../../src/lib/commander/tournamentOperationsWave3';
import { buildBustToCashConversionOffer } from '../../../../src/lib/commander/tournamentAnalytics';
import { openPrintReport } from '../../../../src/lib/commander/reportExport';
import { getVenueId } from '../../../../src/lib/commander/clientAuth';
import {
  HARDWARE_SCAN_EVENT,
  isBountyEnvelopeScan,
  isMemberCardScan,
} from '../../../../src/lib/commander/hardwareWedge';
import { playScanTone, recordScanTelemetry } from '../../../../src/lib/commander/scanFeedback';
import { ticketRefusal } from '../../../../src/lib/commander/ticketScan';
const FloorDesk = dynamic(() => import('../../../../src/components/commander/td/FloorDesk'), { ssr: false });
const TdLeagueContextStrip = dynamic(
  () => import('../../../../src/components/commander/leagues/TdLeagueContextStrip'),
  { ssr: false }
);
const Wave4TdOperationsPanels = dynamic(
  () => import('../../../../src/components/commander/td/Wave4TdOperationsPanels'),
  { ssr: false }
);

const WINDOW_CHUNK_SIZE = 80;
const WINDOW_ACTIVATION_THRESHOLD = 100;

const extractErrorMessage = (err, fallback = 'Action Failed. Please Try Again.') =>
  typeof err === 'string' ? err : err?.message || fallback;


const FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'active', label: 'Active' },
  { key: 'pending_verify', label: 'Pending Verify' },
  // Multi-day: players who bagged their chips at the end of a day. They are
  // still in the tournament, they just hold no seat until the day resumes.
  { key: 'bagged', label: 'Bagged' },
  { key: 'eliminated', label: 'Out' },
  { key: 'registered', label: 'Registered' },
  { key: 'alternate', label: 'Alternates' },
];

function formatChips(n) {
  if (!n) return '0';
  if (n >= 1000000) return (n / 1000000).toFixed(1) + 'M';
  if (n >= 1000) return (n / 1000).toFixed(n >= 10000 ? 0 : 1) + 'K';
  return n.toLocaleString();
}

const isLiveSeatedStatus = (status) => status === 'active' || status === 'seated';

function normalizePlayerEntry(e, fallbackTableNumber = null) {
  const rawStatus = e?.status || 'active';
  const tableNumber = e?.table_number ?? fallbackTableNumber;
  const verifiedAt = e?.verified_at ?? e?.metadata?.verified_at ?? null;
  const verified = typeof e?.verified === 'boolean'
    ? e.verified
    : (rawStatus === 'active' || Boolean(verifiedAt));
  const pendingVerification = typeof e?.pending_verification === 'boolean'
    ? e.pending_verification
    : ((rawStatus === 'seated' || (rawStatus === 'registered' && tableNumber != null)) && !verifiedAt);
  const incomingMove = Boolean(e?.incoming_move || e?.metadata?.incoming_move);
  const absentMarked = Boolean(e?.absent_marked || e?.is_absent || e?.blinded_off || e?.metadata?.absent_marked);
  const bountiesCollected = Number(e?.bounties_collected ?? e?.knockouts ?? 0) || 0;
  return {
    ...e,
    table_number: tableNumber,
    status: rawStatus,
    raw_status: rawStatus,
    verified,
    verified_at: verifiedAt,
    pending_verification: pendingVerification,
    incoming_move: incomingMove,
    absent_marked: absentMarked,
    bounties_collected: bountiesCollected,
  };
}

// Only publish the roster after all pages have been verified.
const ENTRY_PAGE_SIZE = 1000;
const MAX_ENTRY_PAGES = 21;

function appendRosterPage(data, offset, total, entries, seen) {
  const rows = data.entries;
  const page = data.entries_page;
  if (!Array.isArray(rows) || !page || !Number.isSafeInteger(page.total) ||
      page.total < 0 || (total != null && page.total !== total) ||
      page.offset !== offset || page.returned !== rows.length || rows.length > ENTRY_PAGE_SIZE ||
      offset + rows.length > page.total) return false;
  const next = offset + rows.length;
  const more = next < page.total;
  if (page.has_more !== more || (more && (next <= offset || page.next_offset !== next))) return false;
  for (const row of rows) {
    if (typeof row?.entry_id !== 'string' || !row.entry_id || seen.has(row.entry_id)) return false;
    seen.add(row.entry_id);
    entries.push(row);
  }
  return true;
}

export default function TDPlayers() {
  const { clubName: receiptClubName, logoUrl: receiptClubLogo } = useClubBranding();
  const club = useConfirmationClub();

  useEffect(() => { busEmit.sessionStart('commander-td-tournamentId-players'); }, []);
  const router = useRouter();
  const [task, setTask] = useState(null);
  const { tournamentId, move: moveEntryId, tab: tabParam } = router.query;
  const safety = useDirectorFloorSafety(tournamentId);
  const { confirmFloor, forgetFloor } = safety;
  const [floor, setFloor] = useState(null);
  const mysteryEvent = floor?.tournament?.tournament_type === 'mystery_bounty';
  const knockoutId = router.query.knockout;
  const room = useDirectorTables(tournamentId, floor);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');
  const [selectedPlayer, setSelectedPlayer] = useState(null);
  const [actionLoading, setActionLoading] = useState(null);
  const [chipModal, setChipModal] = useState(null);
  const [chipValue, setChipValue] = useState('');
  const [ticketName, setTicketName] = useState(null);
  const [rapidKoMode, setRapidKoMode] = useState(false);
  const [koEliminatedEntry, setKoEliminatedEntry] = useState(null);
  const [koLastWinnerEntry, setKoLastWinnerEntry] = useState(null);
  const [qrBanner, setQrBanner] = useState(null);
  const [moveModal, setMoveModal] = useState(null);
  const [moveTable, setMoveTable] = useState('');
  const [moveSeat, setMoveSeat] = useState('');
  // 'move'   -> POST /move-player, keeps the player's current status
  // 'assign' -> PUT  /entries/[entryId]/seat, promotes 'registered' to 'seated'
  const [moveMode, setMoveMode] = useState('move');
  const [confirmAction, setConfirmAction] = useState(null); // { type, player, message }
  const [eliminatorId, setEliminatorId] = useState('');
  // Floor advisory banner when an undo-elimination discovers an alternate
  // already filled the busted player's seat (restore.js data.replaced_by).
  const [replacedByAlert, setReplacedByAlert] = useState(null);
  // Post-bustout 1-tap prompt offering to seat the next waiting alternate
  // whenever an elimination frees a seat without server auto-promotion.
  const [bustoutAlternatePrompt, setBustoutAlternatePrompt] = useState(null);
  const [claimingMilestoneId, setClaimingMilestoneId] = useState(null);
  const [bustBridgeState, setBustBridgeState] = useState(null);
  const [windowOffset, setWindowOffset] = useState(0);
  const [visibleLimit, setVisibleLimit] = useState(WINDOW_CHUNK_SIZE);

  useEffect(() => {
    setWindowOffset(0);
    setVisibleLimit(WINDOW_CHUNK_SIZE);
  }, [filter, search]);

  // ── Toast notification state ──
  const [toast, setToast] = useState(null);

  // ── Toast auto-dismiss ──
  useEffect(() => {
    if (!toast) return;
    const ms = toast.type === 'warning' ? 7000 : 4000;
    const t = setTimeout(() => setToast(null), ms);
    return () => clearTimeout(t);
  }, [toast]);

  const floorRead = useRef(0);
  const fetchFloor = useCallback(async (signal) => {
    const sequence = ++floorRead.current;
    const current = () => sequence === floorRead.current && !signal?.aborted;
    if (!router.isReady) return null;
    if (!tournamentId) return;
    try {
      const base = `/api/commander/tournaments/${tournamentId}/floor-view`;
      const opts = { ...(signal ? { signal } : {}) };
      const res = await commanderFetch(`${base}?include=tournament,stats,tables,entries,eliminated&entries_limit=${ENTRY_PAGE_SIZE}`, opts);
      const json = await readJson(res);
      if (!current()) return false;
      if (!res.ok || !json?.success) {
        if ([401, 403, 404].includes(res.status)) { forgetFloor(); setFloor(null); }
        setLoadError(apiError(res, json, 'Tournament Players'));
        return;
      }
      const firstData = apiData(json);
      const entries = [];
      const seen = new Set();
      const incomplete = () => {
        setLoadError('Tournament Roster Is Incomplete');
        return false;
      };
      if (!appendRosterPage(firstData, 0, null, entries, seen)) return incomplete();
      const total = firstData.entries_page.total;
      let requests = 1;
      // Do not replace a prior confirmed roster or confirm seating while any
      // continuation is pending. Shifted, duplicate or failed pages force a retry.
      while (entries.length < total) {
        if (++requests > MAX_ENTRY_PAGES) return incomplete();
        const offset = entries.length;
        const nextRes = await commanderFetch(
          `${base}?include=entries&entries_limit=${ENTRY_PAGE_SIZE}&entries_offset=${offset}`,
          opts
        );
        const nextJson = await readJson(nextRes);
        if (!current()) return false;
        if (!nextRes.ok || !nextJson?.success) {
          if ([401, 403, 404].includes(nextRes.status)) { forgetFloor(); setFloor(null); }
          setLoadError('Could Not Verify The Remaining Tournament Entries');
          return false;
        }
        if (!appendRosterPage(apiData(nextJson), offset, total, entries, seen)) return incomplete();
      }
      const completeFloor = { ...firstData, entries };
      if (!confirmFloor(completeFloor)) {
        setLoadError('Could Not Verify Tournament Seating');
        return false;
      }
      setFloor(completeFloor);
      setLoadError(null);
      return true;
    } catch (err) {
      if (current() && err?.name !== 'AbortError') {
        console.warn(err);
        setLoadError('Could Not Load Tournament Players');
      }
    }
    finally { if (current()) setLoading(false); }
  }, [router.isReady, tournamentId, confirmFloor, forgetFloor]);

  // Realtime first: the 30s fallback poll is unchanged while the channel is
  // unproven, and stretches to 5 minutes once it has proved itself.
  useTournamentRealtime(tournamentId, () => fetchFloor(), { poll: true });
  useEffect(() => { const _c = new AbortController(); fetchFloor(_c.signal); return () => { _c.abort(); }; }, [fetchFloor]);

  // 2026-08-04 audit fix: the tables page deep-links here with ?move=<entry_id>
  // but the param was read and never used - open the move modal for that entry
  // once floor data arrives.
  useEffect(() => {
    if (!moveEntryId || !floor?.entries?.length || moveModal) return;
    const entry = floor.entries.find(e => e.entry_id === moveEntryId);
    // Only a player who currently holds a seat can be "moved" to another one.
    // 'bagged' excluded on purpose: they have no seat to move from, and the
    // action sheet offers Assign Exact Seat for them instead.
    if (entry && ['active', 'seated', 'registered'].includes(entry.status)) {
      setMoveMode(entry.status === 'registered' ? 'assign' : 'move');
      setMoveModal(normalizePlayerEntry(entry));
    }
    // Clear the param so closing the modal doesn't reopen it
    router.replace(`/commander/td/${tournamentId}/players`, undefined, { shallow: true });
  }, [moveEntryId, floor, moveModal, router, tournamentId]);

  // Deep link support: the Control Center links here with ?tab=alternate so the
  // TD lands directly on the waiting list instead of hunting for the tab.
  useEffect(() => {
    if (!tabParam) return;
    if (FILTERS.some(f => f.key === tabParam)) setFilter(tabParam);
  }, [tabParam]);

  // Build flat player list from full entries array (all statuses)
  const allPlayers = [];
  if (floor) {
    // Use the full entries array from API (includes all statuses)
    if (floor.entries?.length > 0) {
      floor.entries.forEach(e => {
        allPlayers.push(normalizePlayerEntry(e));
      });
    } else {
      // Fallback to old table-based approach
      floor.tables?.forEach(t => {
        t.players.forEach(p => {
          allPlayers.push(normalizePlayerEntry(p, t.table_number));
        });
      });
      floor.eliminated?.forEach(e => {
        allPlayers.push(normalizePlayerEntry({ ...e, status: 'eliminated', current_chips: 0 }));
      });
    }
  }

  const liveSeatedCount = allPlayers.filter(p => isLiveSeatedStatus(p.status)).length;
  const pendingVerifyCount = allPlayers.filter(p => p.pending_verification).length;
  const alternateCount = allPlayers.filter(p => p.status === 'alternate' || p.status === 'waitlist').length;
  const baggedCount = allPlayers.filter(p => p.status === 'bagged').length;
  const nextAlternate = pickNextAlternateToSeat(allPlayers);
  const allPlayersRef = useRef(allPlayers);
  allPlayersRef.current = allPlayers;

  // In-Place QR Roster Jump + 2-Scan Rapid PKO Knockout + BOUNTY- Mystery Envelope Reveal
  useEffect(() => {
    if (!tournamentId) return undefined;
    const onHardwareScan = async (event) => {
      if (event?.defaultPrevented) return;
      const parsed = event?.detail;
      if (!parsed) return;
      const vid = floor?.tournament?.venue_id || getVenueId();

      if (isBountyEnvelopeScan(parsed)) {
        const bountyTok = parsed.token || parsed.code || parsed.raw;
        if (!bountyTok) return;
        event.preventDefault();
        const winnerEntry = selectedPlayer || koLastWinnerEntry;
        if (!winnerEntry?.entry_id) {
          playScanTone('error');
          setQrBanner({ tone: 'error', text: 'Select Or Scan The Winning Player First Before Revealing A Mystery Bounty Envelope' });
          return;
        }
        const winnerName = winnerEntry.player_name || 'Bounty Winner';
        try {
          const res = await commanderFetch(`/api/commander/tournaments/${encodeURIComponent(tournamentId)}/mystery-bounty`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'draw',
              envelope_token: bountyTok,
              winner_name: winnerName,
              winner_entry_id: winnerEntry?.entry_id || null,
              table_number: winnerEntry?.table_number ?? null,
              override_activation: true,
            }),
          });
          const json = await readJson(res);
          if (!res.ok || !json?.success) {
            playScanTone('error');
            setQrBanner({ tone: 'error', text: apiError(json, 'Could Not Reveal Mystery Bounty Envelope') });
            return;
          }
          const d = apiData(json);
          const draw = d.draw || json.draw || {};
          const amt = Number(draw.amount_usd ?? d.latest_reveal?.amount ?? 0);
          const msg = `Mystery Bounty Revealed: $${amt.toLocaleString()} Credited To ${winnerName}`;
          playScanTone('vip');
          setQrBanner({ tone: 'success', text: msg });
          recordScanTelemetry({
            venueId: vid,
            eventType: 'bounty_envelope_qr_reveal',
            message: msg,
            metadata: { tournament_id: tournamentId, amount_usd: amt },
          });
          broadcastChange('tournaments');
          fetchFloor();
        } catch {
          playScanTone('error');
          setQrBanner({ tone: 'error', text: 'Network Error Revealing Mystery Bounty Envelope' });
        }
        return;
      }

      if (!isMemberCardScan(parsed)) return;
      const code = parsed.code || parsed.raw;
      if (!code || !vid) return;
      event.preventDefault();
      try {
        const scanRes = await commanderFetch('/api/commander/members/scan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ qr_code: code, venue_id: vid, record_visit: false, accept_ticket: true }),
        });
        const scanJson = await readJson(scanRes);
        const ticket = apiData(scanJson).ticket || null;
        const wrongEvent = ticketRefusal(ticket, tournamentId);
        if (wrongEvent) {
          playScanTone('error');
          setQrBanner({ tone: 'error', text: wrongEvent });
          return;
        }
        // A walk-up's receipt names an entry but no player card.
        const member = apiData(scanJson).member || (ticket ? { id: `entry:${ticket.entry_id}`, first_name: ticket.player_name, last_name: '' } : null);
        if (!scanRes.ok || !scanJson?.success || !member?.id) {
          playScanTone('error');
          setQrBanner({ tone: 'error', text: apiError(scanJson, 'Member Card Not Found') });
          return;
        }
        const fullName = `${member.first_name || ''} ${member.last_name || ''}`.trim();
        const normName = fullName.toLowerCase();
        const targetIds = new Set([member.id, member.user_id].filter(Boolean).map(String));
        const roster = allPlayersRef.current || [];
        const matches = roster.filter((p) => {
          if (ticket) return String(p.entry_id) === String(ticket.entry_id);
          const pUid = p.user_id || p.player_id;
          if (pUid && targetIds.has(String(pUid))) return true;
          if (p.member_id && targetIds.has(String(p.member_id))) return true;
          return normName && String(p.player_name || '').trim().toLowerCase() === normName;
        });
        const liveMatch = matches.find((p) => !['eliminated', 'cancelled', 'voided'].includes(String(p.status || '').toLowerCase()));
        const matchedEntry = liveMatch || matches[0] || null;
        if (!matchedEntry) {
          playScanTone('alert');
          setQrBanner({ tone: 'error', text: `${fullName} Is Not Entered In This Tournament` });
          return;
        }

        if (rapidKoMode) {
          if (!koEliminatedEntry) {
            if (String(matchedEntry.status || '').toLowerCase() === 'eliminated') {
              playScanTone('error');
              setQrBanner({ tone: 'error', text: `${matchedEntry.player_name} Is Already Eliminated` });
              return;
            }
            playScanTone('alert');
            setKoEliminatedEntry(matchedEntry);
            setQrBanner({
              tone: 'info',
              text: `Step 1/2 Locked Bust: ${matchedEntry.player_name} - Now Scan Killer's Card To Credit Bounty`,
            });
            return;
          }
          if (
            String(koEliminatedEntry.entry_id) === String(matchedEntry.entry_id)
            || ['eliminated', 'cancelled', 'voided'].includes(String(matchedEntry.status || '').toLowerCase())
          ) {
            playScanTone('error');
            setQrBanner({ tone: 'error', text: 'Scan A Different Active Player As The Knockout Winner' });
            return;
          }
          const koRes = await commanderFetch(`/api/commander/tournaments/${encodeURIComponent(tournamentId)}/eliminate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              entry_id: koEliminatedEntry.entry_id,
              eliminated_by_entry_id: matchedEntry.entry_id,
              eliminated_by_id: matchedEntry.user_id || matchedEntry.player_id || null,
            }),
          });
          const koJson = await readJson(koRes);
          if (!koRes.ok || !koJson?.success) {
            playScanTone('error');
            setQrBanner({ tone: 'error', text: apiError(koJson, 'Could Not Record PKO Knockout') });
            return;
          }
          const msg = `Knockout Recorded: ${matchedEntry.player_name} Eliminated ${koEliminatedEntry.player_name}`;
          playScanTone('success');
          setKoLastWinnerEntry(matchedEntry);
          setKoEliminatedEntry(null);
          setQrBanner({ tone: 'success', text: msg });
          recordScanTelemetry({
            venueId: vid,
            eventType: 'td_pko_qr_knockout',
            message: msg,
            memberId: member.id,
            metadata: { tournament_id: tournamentId },
          });
          broadcastChange('tournaments');
          broadcastChange('tables');
          fetchFloor();
          return;
        }

        playScanTone('success');
        setFilter('all');
        setSearch(matchedEntry.player_name || '');
        setSelectedPlayer(matchedEntry);
        setQrBanner({
          tone: 'success',
          text: `Focused ${matchedEntry.player_name}${matchedEntry.table_number ? ` (Table ${matchedEntry.table_number} Seat ${matchedEntry.seat_number || '-'})` : ''}`,
        });
      } catch {
        playScanTone('error');
        setQrBanner({ tone: 'error', text: 'Could Not Resolve Scanned Tournament Card' });
      }
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
  }, [tournamentId, floor?.tournament?.venue_id, rapidKoMode, koEliminatedEntry, koLastWinnerEntry, selectedPlayer]);

  const filtered = allPlayers.filter(p => {
    if (filter === 'active') {
      if (!isLiveSeatedStatus(p.status)) return false;
    } else if (filter === 'pending_verify') {
      if (!p.pending_verification) return false;
    } else if (filter === 'alternate') {
      if (p.status !== 'alternate' && p.status !== 'waitlist') return false;
    } else if (filter !== 'all' && p.status !== filter) {
      return false;
    }
    if (search && ![p.player_name, p.entry_id, assignmentLabel(p.table_number, p.seat_number)].some(value => value?.toLowerCase().includes(search.trim().toLowerCase()))) return false;
    return true;
  }).sort((a, b) => {
    // Alternates are a queue, not a name list: first registered is next up.
    const aAlt = a.status === 'alternate' || a.status === 'waitlist';
    const bAlt = b.status === 'alternate' || b.status === 'waitlist';
    if (aAlt && bAlt) {
      return (a.queue_position || 9999) - (b.queue_position || 9999);
    }
    // Bagged players are read as a chip-count sheet, biggest stack first,
    // which is the order the overnight leader board is announced in.
    if (a.status === 'bagged' && b.status === 'bagged') {
      return (Number(b.current_chips) || 0) - (Number(a.current_chips) || 0);
    }
    const aLive = isLiveSeatedStatus(a.status);
    const bLive = isLiveSeatedStatus(b.status);
    if (aLive && !bLive) return -1;
    if (!aLive && bLive) return 1;
    return (a.player_name || '').localeCompare(b.player_name || '');
  });

  const apiCall = async (url, body) => {
    // 2026-07-25 audit fix: bare fetch omitted auth headers (x-staff-session),
    // so every action 401'd; use commanderFetch which injects them.
    const res = await safety.write(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    // 2026-08-20 audit fix: a non-2xx response threw the server's
    // { code, message } envelope away and substituted the bare string
    // 'API Error', so every rejected action (add-on already taken, player not
    // active, seat conflict) reached the TD with no reason attached. Parse the
    // body either way and let the caller read error.message.
    const json = await readJson(res);
    if (json && typeof json === 'object') {
      return { ...json, success: res.ok && Boolean(json.success) };
    }
    return {
      success: false,
      error: { code: 'API_ERROR', message: `Request Failed (${res.status}).` }
    };
  };

  const confirmEliminate = useCallback((player) => {
    setEliminatorId('');
    setConfirmAction({
      type: 'eliminate', player,
      message: `Eliminate ${player.player_name}?`,
      detail: `Position #${floor?.stats?.players_remaining || '?'}. This Cannot Be Undone.`,
      color: '#EF4444' });
  }, [floor?.stats?.players_remaining]);

  // The Tables and QR shortcuts open a confirmation only. Never eliminate
  // from a URL or take a winner from the query string.
  useEffect(() => {
    if (!knockoutId || !floor || loadError || floor.tournament?.id !== tournamentId) return;
    const entry = floor.entries?.find(e => e.entry_id === knockoutId);
    if (mysteryEvent && entry && isLiveSeatedStatus(entry.status)) {
      confirmEliminate(normalizePlayerEntry(entry));
    } else {
      setToast({ type: 'error', text: 'Select A Live Player From The Updated Roster.' });
    }
    router.replace(`/commander/td/${encodeURIComponent(tournamentId)}/players`, undefined, { shallow: true });
  }, [knockoutId, floor, loadError, tournamentId, mysteryEvent, confirmEliminate, router]);

  const confirmRebuy = (player) => {
    setConfirmAction({
      type: 'rebuy', player,
      message: `Rebuy For ${player.player_name}?`,
      detail: floor?.tournament?.rebuy_cost ? `Cost: $${floor.tournament.rebuy_cost}, Chips: ${formatChips(floor.tournament.rebuy_chips || floor.tournament.starting_chips)}` : 'Process Rebuy For This Player.',
      color: '#F2F7FF' });
  };

  // Rebuy / add-on receipt auto-print (Star TSP100III direct -> hidden iframe fallback).
  const printBluetoothReceipt = async (player, actionType, cost, chips) => {
    const receipt = {
      venue_name: receiptClubName,
      venue_logo_url: receiptClubLogo,
      tournamentName: floor?.tournament?.name || 'Tournament',
      actionType,
      playerName: player?.player_name || 'Player',
      cost,
      chips
    };
    const html = buildActionReceiptsHtml([receipt], { title: `${actionType} Receipt` });
    const thermalReceipts = buildThermalReceiptsForJob({
      job_type: String(actionType || 'custom').toLowerCase().replace(/[^a-z]/g, '') === 'addon' ? 'addon' : 'rebuy',
      payload: { receipts: [receipt] }
    });
    const res = await autoPrintReceipt({
      html,
      thermalReceipts,
      title: `${actionType} Receipt`
    });
    if (!res.printed) {
      setToast({ type: 'error', text: `Could Not Auto-Print The ${actionType} Receipt.` });
    }
    return res.printed;
  };

  // Seat change cards auto-print (Star TSP100III direct -> hidden iframe fallback).
  // The server already queued these for the floor print station.
  const printAutoBreakReceipts = async (autoBreakResult) => {
    const receipts = autoBreakResult?.receipts || [];
    if (receipts.length === 0) return false;
    const res = await autoPrintSeatChangeCards(receipts);
    if (!res.printed) {
      setToast({ type: 'error', text: 'Seat Change Cards Are Waiting At The Print Station.' });
    }
    return res.printed;
  };

  // One-tap seat verification for cage-registered / auto-seated entries
  const performVerifySeat = async (player) => {
    if (!club.current()) return setToast({ type: 'error', text: CLUB_CHANGED });
    const entryId = player?.entry_id || player?.id;
    if (!entryId) return;
    setActionLoading('verify');
    try {
      const res = await safety.write(`/api/commander/tournaments/${tournamentId}/entries/${entryId}/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(player.table_number != null ? { table_number: player.table_number } : {}),
          ...(player.seat_number != null ? { seat_number: player.seat_number } : {}),
        })
      });
      const json = await readJson(res);
      if (res.ok && json?.success) {
        const seatLabel = player.table_number && player.seat_number
          ? ` At Table ${player.table_number}, Seat ${player.seat_number}`
          : '';
        setToast({ type: 'success', text: `${player.player_name} Verified Active${seatLabel}.` });
        setSelectedPlayer(null);
        await fetchFloor();
        broadcastChange('tournaments');
        broadcastChange('tables');
      } else {
        setToast({ type: 'error', text: extractErrorMessage(json?.error, 'Failed To Verify Seat.') });
      }
    } catch (err) {
      console.warn(err);
      setToast({ type: 'error', text: 'Failed To Verify Seat. Check Console.' });
    } finally {
      setActionLoading(null);
    }
  };

  // Seat a waiting alternate into a random open seat via the promote endpoint
  const performPromote = async (player) => {
    if (!club.current()) return setToast({ type: 'error', text: CLUB_CHANGED });
    setActionLoading('promote');
    try {
      const res = await safety.write(`/api/commander/tournaments/${tournamentId}/entries/${player.entry_id}/promote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({})
      });
      const json = await readJson(res);
      if (res.ok && json?.success) {
        setToast({ type: 'success', text: apiData(json).message || 'Alternate Seated.' });
        setSelectedPlayer(null);
        await fetchFloor();
        broadcastChange('tournaments');
      } else {
        setToast({ type: 'error', text: extractErrorMessage(json?.error, 'Failed To Seat Alternate.') });
      }
    } catch (err) { console.warn(err); setToast({ type: 'error', text: 'Failed To Seat Alternate. Check Console.' }); }
    finally { setActionLoading(null); }
  };

  // 1-Tap Auto-Seat Next Alternate (FIFO via pickNextAlternateToSeat).
  // Uses convert-waitlist for cash-waitlist rows ({ waitlist_ids }) and
  // entries/[entryId]/promote for tournament alternate rows.
  const handleAutoSeatNextAlternate = async (candidateOverride = null) => {
    if (!club.current()) return setToast({ type: 'error', text: CLUB_CHANGED });
    const candidate = candidateOverride || nextAlternate;
    if (!candidate?.id) {
      setToast({ type: 'error', text: 'No Alternates Waiting To Seat.' });
      return;
    }
    setActionLoading('auto-seat-alternate');
    try {
      const isCashWaitlist = candidate.status === 'waitlist';
      const url = isCashWaitlist
        ? `/api/commander/tournaments/${tournamentId}/convert-waitlist`
        : `/api/commander/tournaments/${tournamentId}/entries/${candidate.id}/promote`;
      const body = isCashWaitlist
        ? { waitlist_ids: [candidate.id] }
        : {};
      const res = await safety.write(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      const json = await readJson(res);
      if (res.ok && json?.success) {
        const d = apiData(json);
        const seatedEntry = d.entry || asArray(d.converted)[0] || null;
        const seatLabel = seatedEntry?.table_number && seatedEntry?.seat_number
          ? ` At Table ${seatedEntry.table_number}, Seat ${seatedEntry.seat_number}`
          : '';
        setToast({
          type: 'success',
          text: d.message || `${candidate.player_name} Seated${seatLabel}.`
        });
        setBustoutAlternatePrompt(null);
        setSelectedPlayer(null);
        await fetchFloor();
        broadcastChange('tournaments');
      } else {
        setToast({
          type: 'error',
          text: extractErrorMessage(json?.error, 'Failed To Seat Next Alternate.')
        });
      }
    } catch (err) {
      console.warn(err);
      setToast({ type: 'error', text: 'Failed To Seat Next Alternate. Check Console.' });
    } finally {
      setActionLoading(null);
    }
  };

  // Push every waiting alternate their current queue position plus an
  // estimated wait. The positions have always existed in this payload; this is
  // what actually reaches the player standing in the bar.
  const performNotifyAlternates = async () => {
    setActionLoading('notify-alternates');
    try {
      const res = await safety.write(`/api/commander/tournaments/${tournamentId}/notify-alternates`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({})
      });
      const json = await readJson(res);
      if (res.ok && json?.success) {
        setToast({ type: 'success', text: apiData(json).message || 'Alternates Notified.' });
      } else {
        setToast({ type: 'error', text: extractErrorMessage(json?.error, 'Failed To Notify Alternates.') });
      }
    } catch (err) { console.warn(err); setToast({ type: 'error', text: 'Failed To Notify Alternates. Check Console.' }); }
    finally { setActionLoading(null); }
  };

  const performQueuePayoutReceipt = async (player) => {
    setActionLoading('payout-slip');
    try {
      const response = await apiCall(`/api/commander/tournaments/${tournamentId}/eliminate`, {
        entry_id: player.entry_id,
        retry_payout_receipt: true,
      });
      const receipt = apiData(response)?.payout_receipt;
      if (!response.success || !receipt) {
        setToast({ type: 'error', text: extractErrorMessage(response.error, 'Could Not Queue The Payout Due Slip.') });
        return;
      }
      setToast({
        type: 'success',
        text: ['printed', 'voided'].includes(receipt.status)
          ? 'Use Print Station To Reprint This Payout Due Slip.'
          : 'Payout Due Slip Queued At The Print Station.',
      });
    } catch {
      setToast({ type: 'error', text: 'Could Not Queue The Payout Due Slip.' });
    } finally {
      setActionLoading(null);
    }
  };

  // Undo an elimination. On 409 PAYOUT_RECORDED, ask for confirmation before
  // retrying with force:true (the recorded payout will be cleared).
  const performRestore = async (player, force = false) => {
    setActionLoading('restore');
    try {
      const res = await safety.write(`/api/commander/tournaments/${tournamentId}/entries/${player.entry_id}/restore`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(force ? { force: true } : {})
      });
      const json = await readJson(res);
      if (res.ok && json?.success) {
        const d = apiData(json);
        if (d.replaced_by) {
          setReplacedByAlert({
            restoredPlayer: player.player_name,
            alternateName: d.replaced_by.player_name || 'Alternate',
            tableNumber: d.replaced_by.table_number,
            seatNumber: d.replaced_by.seat_number
          });
          setToast({
            type: 'warning',
            text: d.message || `Elimination Undone. Alternate ${d.replaced_by.player_name || 'Player'} Already Took The Seat.`
          });
        } else {
          setToast({
            type: 'success',
            text: `${d.message || 'Elimination Undone.'}${d.bounty_reversed ? ' Bounty Reversed.' : ''}`
          });
        }
        setSelectedPlayer(null);
        await fetchFloor();
        broadcastChange('tournaments');
      } else if (res.status === 409 && json?.error?.code === 'PAYOUT_RECORDED' && !force) {
        setConfirmAction({
          type: 'restore_force', player,
          message: `Void Payout And Force Restore ${player.player_name}?`,
          detail: 'A Payout Is Already Recorded For This Player. Forcing The Undo Will Clear That Payout. Continue?',
          color: '#F2F7FF' });
      } else {
        setToast({ type: 'error', text: extractErrorMessage(json?.error, 'Failed To Undo Elimination.') });
      }
    } catch (err) { console.warn(err); setToast({ type: 'error', text: 'Failed To Undo Elimination. Check Console.' }); }
    finally { setActionLoading(null); }
  };

  // One-tap re-entry directly from an eliminated player row
  const performQuickReentry = async (player) => {
    if (!club.current()) return setToast({ type: 'error', text: CLUB_CHANGED });
    setActionLoading('reentry');
    try {
      const attempt = await registrationAttempt(tournamentId, player.user_id || player.player_name.trim().toLowerCase(), player.entry_id);
      const res = await safety.write(`/api/commander/tournaments/${tournamentId}/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          player_id: player.user_id || null,
          player_name: player.player_name,
          is_reentry: true, registration_id: attempt.id,
          reentry_of: player.entry_id
        })
      });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.success) {
        const d = apiData(json);
        const seat = d.seat_assignment;
        const entry = d.entry || {};
        let staffMeta = {};
        let venueMeta = {};
        try { staffMeta = JSON.parse(localStorage.getItem('commander_staff') || '{}') || {}; } catch { /* ignore */ }
        try { venueMeta = JSON.parse(localStorage.getItem('commander_venue') || '{}') || {}; } catch { /* ignore */ }
        const recNum = ticketNumber(entry.id);
        const resolvedVenueName = staffMeta.venue_name || venueMeta.name || floor?.tournament?.venue_name || floor?.venue?.name || club?.name || 'Poker Room';
        const reentryReceipt = {
          venue_name: receiptClubName || resolvedVenueName,
          venueName: receiptClubName || resolvedVenueName,
          venue_logo_url: receiptClubLogo || venueMeta.logo_url || staffMeta.venue_logo_url || '',
          venue_city: staffMeta.venue_city || venueMeta.city || '',
          venue_state: staffMeta.venue_state || venueMeta.state || '',
          tournament_name: floor?.tournament?.name || 'Tournament',
          flight_name: floor?.tournament?.flight_label || floor?.tournament?.flight_name || '',
          scheduled_start: floor?.tournament?.scheduled_start || null,
          starting_chips: floor?.tournament?.starting_chips || 0,
          player_name: player.player_name || 'Player',
          player_id: player.member_number || player.user_id || '',
          buyin_amount: floor?.tournament?.buyin_amount || 0,
          buyin_fee: floor?.tournament?.buyin_fee || 0,
          dealer_addon: floor?.tournament?.dealer_addon || floor?.tournament?.staff_bonus || 0,
          buyin_method: 'CASH',
          table_number: seat?.table_number ?? entry.table_number ?? '',
          seat_number: seat?.seat_number ?? entry.seat_number ?? '',
          is_alternate: Boolean(d.is_alternate),
          alternate_number: entry.queue_position ?? d.alternate_number ?? '',
          entry_number: recNum,
          staff_name: staffMeta.name || staffMeta.display_name || '',
          receipt_num: recNum,
          seat_ticket: d.seat_ticket || '',
          timestamp: new Date().toISOString()
        };
        const cfg = floor?.tournament?.settings?.receipts || { player: true, dealer: true, cage: true };
        const copyLabels = resolveConfiguredReceiptCopies('tournament', [
          ...(cfg.player !== false ? ['CUSTOMER COPY'] : []),
          ...(cfg.dealer !== false ? ['DEALER COPY'] : []),
          ...(cfg.cage !== false ? ['CASINO COPY'] : []),
        ]);
        if (copyLabels.length > 0) {
          const receipts = copyLabels.map(copyLabel => ({ ...reentryReceipt, copyLabel }));
          const html = buildBuyinReceiptsHtml(receipts, {
            title: `Re-Entry Receipt, ${player.player_name}`,
            copies: ['CUSTOMER COPY']
          });
          const thermalReceipts = buildThermalReceiptsForJob({ job_type: 'buyin', payload: { receipts } });
          autoPrintReceipt({
            html,
            thermalReceipts,
            title: `Re-Entry Receipt, ${player.player_name}`,
            role: 'tournament',
            receiptKind: 'buyin',
            disableDualCopy: true,
            playerName: player.player_name || '',
            dedupeKey: entry.id ? `reentry:${entry.id}` : '',
          }).catch(() => {});
        }
        setToast({
          type: 'success',
          text: d.is_alternate
            ? `${player.player_name} Re-Entered On The Alternates List.`
            : seat?.table_number && seat?.seat_number
              ? `${player.player_name} Re-Entered At Table ${seat.table_number} Seat ${seat.seat_number}.`
              : `${player.player_name} Re-Entered.`
        });
        setSelectedPlayer(null);
        await fetchFloor();
        broadcastChange('tournaments');
      } else {
        setToast({ type: 'error', text: extractErrorMessage(json?.error, 'Re-Entry Failed.') });
      }
    } catch (err) {
      console.warn(err);
      setToast({ type: 'error', text: 'Re-Entry Failed. Check Console.' });
    } finally {
      setActionLoading(null);
    }
  };

  // Reprint / queue thermal seat ticket for an active seated player
  const performPrintSeatCard = async (player) => {
    setActionLoading('print-seat');
    try {
      const resolvedVenueName = floor?.tournament?.venue_name || floor?.venue?.name || club?.name || 'Poker Room';
      // The signed code that seats this entry at its table. The card still
      // prints without it, with the player card code instead.
      let seatTicket = '';
      try {
        const ticketRes = await commanderFetch(`/api/commander/tournaments/${tournamentId}/entries/${player.entry_id}/seat-ticket`);
        const ticketJson = await readJson(ticketRes);
        if (ticketRes.ok && ticketJson?.success) seatTicket = apiData(ticketJson).seat_ticket || '';
      } catch (ticketErr) {
        console.warn('[td/players] seat ticket code unavailable:', ticketErr?.message || ticketErr);
      }
      const slip = formatSeatAssignmentSlip({
        venueName: resolvedVenueName,
        tournamentName: floor?.tournament?.name || 'Tournament',
        playerName: player.player_name || 'Player',
        tableNumber: player.table_number || '',
        seatNumber: player.seat_number || '',
        startingChips: player.current_chips ?? floor?.tournament?.starting_chips ?? null,
        buyinAmount: (Number(floor?.tournament?.buyin_amount) || 0) + (Number(floor?.tournament?.buyin_fee) || 0),
        qrCode: player.qr_code || '',
        seatTicket,
        registeredAt: player.registered_at || new Date().toISOString(),
      });
      const localRes = await autoPrintReceipt({
        html: slip.html,
        thermalReceipts: slip.thermalReceipts,
        title: slip.title || `Seat Ticket, ${player.player_name}`,
      });
      if (localRes.printed) {
        setToast({ type: 'success', text: `Seat Ticket Auto-Printed For ${player.player_name}.` });
        return;
      }
      const receipts = [{
        venue_name: receiptClubName || resolvedVenueName,
        venue_logo_url: receiptClubLogo,
        tournament_name: floor?.tournament?.name || 'Tournament',
        buyin_amount: floor?.tournament?.buyin_amount ?? null,
        player_name: player.player_name || 'Player',
        from_table: player.table_number || null,
        from_seat: player.seat_number || null,
        to_table: player.table_number || '',
        to_seat: player.seat_number || '',
        chips: player.current_chips ?? null,
        seat_ticket: seatTicket,
        timestamp: new Date().toISOString()
      }];
      const res = await safety.write('/api/commander/print-jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          job_type: 'seat_change',
          tournament_id: tournamentId,
          table_number: player.table_number || null,
          title: `Seat Card, ${player.player_name}`,
          receipts,
          source: 'td_players'
        })
      });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.success) {
        setToast({ type: 'success', text: `Seat Card Queued For ${player.player_name}.` });
      } else {
        setToast({ type: 'error', text: extractErrorMessage(json?.error, 'Could Not Queue Seat Card.') });
      }
    } catch (err) {
      console.warn(err);
      setToast({ type: 'error', text: 'Could Not Queue Seat Card.' });
    } finally {
      setActionLoading(null);
    }
  };

  const executeConfirmedAction = async () => {
    if (!confirmAction) return;
    const { type, player } = confirmAction;
    setActionLoading(type);
    setConfirmAction(null);
    let success = false;
    try {
      if (type === 'eliminate') {
        const res = await apiCall(`/api/commander/tournaments/${tournamentId}/eliminate`, {
          entry_id: player.entry_id, finish_position: floor?.stats?.players_remaining || 0,
          eliminated_by_id: eliminatorId || null,
          ...(mysteryEvent && player.table_number && player.seat_number
            ? { expected_seat: { table: player.table_number, seat: player.seat_number } } : {}),
        });
        if (res.success) {
          success = true;
          const elimData = apiData(res);
          // Auto-print receipts if the elimination triggered an auto table break
          if (elimData.auto_break?.executed) {
            printAutoBreakReceipts(elimData.auto_break);
          }
          // An alternate may have been auto-seated into the freed seat
          if (elimData.promoted_alternate) {
            const pa = elimData.promoted_alternate;
            setBustoutAlternatePrompt(null);
            setToast({ type: 'success', text: `Alternate ${pa.player_name || 'Player'} Seated At Table ${pa.table_number}, Seat ${pa.seat_number}` });
          } else {
            const nextWaiting = pickNextAlternateToSeat(
              allPlayers.filter(p => p.entry_id !== player.entry_id)
            );
            if (nextWaiting) {
              setBustoutAlternatePrompt({
                bustedPlayerName: player.player_name || 'Player',
                tableNumber: player.table_number || null,
                seatNumber: player.seat_number || null,
                nextAlternate: nextWaiting
              });
            }
            if (elimData.bounty?.awarded) {
              // Tell the TD exactly what the cage owes on this knockout, and in
              // a PKO what the eliminator's own head is now worth.
              const b = elimData.bounty;
              setToast({
                type: 'success',
                text: b.mode === 'pko'
                  ? `Knockout Paid $${Number(b.cash).toLocaleString()} In Cash. $${Number(b.to_head).toLocaleString()} Added To The Eliminator, Their Bounty Is Now $${Number(b.eliminator_bounty_value).toLocaleString()}.`
                  : `Bounty Paid $${Number(b.cash).toLocaleString()}.`
              });
            } else if (elimData.wonSeat) {
              setToast({
                type: 'success',
                text: `${player.player_name || 'Player'} Won A Seat Worth $${Number(elimData.payoutAmount || 0).toLocaleString()}.`
              });
            } else {
              setToast({
                type: 'success',
                text: `${player.player_name || 'Player'} Eliminated.`
              });
            }
          }
          if (elimData.payout_receipt_warning || elimData.payoutWriteFailure?.message) {
            setToast({ type: 'warning', text: elimData.payout_receipt_warning || elimData.payoutWriteFailure.message });
          } else if (elimData.payout_receipt || elimData.winner_payout_receipt) {
            setToast({ type: 'success', text: 'Payout Due Slip Queued At The Print Station.' });
          }
          setBustBridgeState({
            player: {
              ...player,
              finish_position: elimData.finish_position ?? floor?.stats?.players_remaining ?? player.finish_position,
              payout_amount: elimData.payoutAmount ?? elimData.payout_amount ?? player.payout_amount ?? 0,
            },
            serverOffer: elimData.bust_conversion_offer || null,
          });
        } else {
          // The vault can unlock between the last roster read and this click.
          // A missing winner is allowed pre-activation. The locked claim decides.
          if (mysteryEvent && res.error?.code === 'MYSTERY_WINNER_REQUIRED') {
            setConfirmAction({ ...confirmAction, detail: 'Mystery Bounties Are Live. Choose The Knockout Winner.' });
          } else {
            setToast({ type: 'error', text: extractErrorMessage(res.error, 'Elimination Failed.') });
          }
        }
      } else if (type === 'rebuy') {
        const res = await apiCall(`/api/commander/tournaments/${tournamentId}/entries/${player.entry_id}/rebuy`, {
          idempotency_key: `rebuy-${player.entry_id}-${player.rebuy_count || 0}`
        });
        if (res.success) {
          success = true;
          const printed = await printBluetoothReceipt(player, 'Rebuy', floor?.tournament?.rebuy_cost, floor?.tournament?.rebuy_chips || floor?.tournament?.starting_chips);
          if (printed) {
            setToast({ type: 'success', text: `Rebuy Processed For ${player.player_name}.` });
          }
        } else {
          setToast({ type: 'error', text: extractErrorMessage(res.error, 'Rebuy Failed.') });
        }
      } else if (type === 'addon') {
        const res = await apiCall(`/api/commander/tournaments/${tournamentId}/entries/${player.entry_id}/addon`, {
          idempotency_key: `addon-${player.entry_id}`
        });
        if (res.success) {
          success = true;
          const printed = await printBluetoothReceipt(player, 'Add-On', floor?.tournament?.addon_cost, floor?.tournament?.addon_chips || floor?.tournament?.starting_chips);
          const addonData = apiData(res);
          if (addonData.outside_addon_window) {
            setToast({
              type: 'warning',
              text: addonData.addon_window_note || 'Add-On Sold Outside The Scheduled Add-On Break.'
            });
          } else if (printed) {
            setToast({ type: 'success', text: `Add-On Processed For ${player.player_name}.` });
          }
        } else {
          setToast({ type: 'error', text: extractErrorMessage(res.error, 'Add-On Failed.') });
        }
      } else if (type === 'restore_force') {
        // performRestore handles toast, refetch, and closing the sheet itself
        await performRestore(player, true);
      }

      if (success) {
        setSelectedPlayer(null);
        await fetchFloor();
        broadcastChange('tournaments');
      }
    } catch (err) { console.warn(err); setToast({ type: 'error', text: 'Action Failed. Check Console.' }); }
    finally { setActionLoading(null); }
  };

  const handleEliminate = (player) => confirmEliminate(player);
  const handleRebuy = (player) => confirmRebuy(player);

  const handleAddon = (player) => {
    setConfirmAction({
      type: 'addon', player,
      message: `Add-On For ${player.player_name}?`,
      detail: floor?.tournament?.addon_cost ? `Cost: $${floor.tournament.addon_cost}, Chips: ${formatChips(floor.tournament.addon_chips || floor.tournament.starting_chips)}` : 'Process Add-On For This Player.',
      color: '#F2F7FF' });
  };

  const handleUpdateChips = async () => {
    if (!chipModal || chipValue === '') return;
    const parsedChips = Number(chipValue);
    if (!Number.isInteger(parsedChips) || parsedChips < 0) {
      setToast({ type: 'error', text: 'Enter A Valid Non-Negative Chip Count.' });
      return;
    }
    setActionLoading('chips');
    try {
      const res = await safety.write(`/api/commander/tournaments/${tournamentId}/entries/${chipModal.entry_id}/chips`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chips: parsedChips, expected_chips: chipModal.current_chips ?? null })
      });
      const json = await readJson(res);
      if (res.ok && json?.success) {
        const playerName = chipModal.player_name;
        setChipModal(null);
        setChipValue('');
        setSelectedPlayer(null);
        setToast({ type: 'success', text: `Updated ${playerName} To ${parsedChips.toLocaleString()} Chips.` });
        await fetchFloor();
        broadcastChange('tournaments');
      } else {
        setToast({ type: 'error', text: extractErrorMessage(json?.error, 'Failed To Update Chips.') });
        if (res.status === 409) {
          setChipModal(null);
          setSelectedPlayer(null);
          await fetchFloor();
        }
      }
    } catch (err) { console.warn(err); setToast({ type: 'error', text: 'Failed To Update Chips. Check Console.' }); }
    finally { setActionLoading(null); }
  };

  const closeMoveModal = () => {
    setMoveModal(null);
    setMoveTable('');
    setMoveSeat('');
    setMoveMode('move');
  };

  // Same picker, two endpoints. Opening it always clears the previous choice
  // so a stale table or seat cannot be submitted for the next player.
  const openMovePlayer = (player) => {
    setMoveMode('move');
    setMoveTable('');
    setMoveSeat('');
    setMoveModal(player);
  };

  const openAssignSeat = (player) => {
    setMoveMode('assign');
    setMoveTable('');
    setMoveSeat('');
    setMoveModal(player);
  };

  const dismissStaleSelection = async () => {
    closeMoveModal();
    setSelectedPlayer(null);
    setTicketName(null);
    await fetchFloor();
  };

  const saveTicketName = async () => {
    if (!club.current()) return setToast({ type: 'error', text: CLUB_CHANGED });
    setActionLoading('ticket');
    try {
      const res = await safety.write(`/api/commander/tournaments/${tournamentId}/entries/${selectedPlayer.entry_id}/ticket`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expected_name: selectedPlayer.player_name, ticket_name: ticketName.trim() })
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        if (res.status === 409) await dismissStaleSelection();
        throw new Error(extractErrorMessage(json?.error, 'Could Not Save Ticket.'));
      }
      const correction = apiData(json);
      setToast({ type: 'success', text: `Ticket ${ticketNumber(selectedPlayer.entry_id)} Changed From ${correction.from} To ${correction.to}.` });
      await dismissStaleSelection();
      broadcastChange('tournaments');
    } catch (err) {
      setToast({ type: 'error', text: err.message });
    } finally { setActionLoading(null); }
  };

  const handleMove = async () => {
    if (!club.current()) return setToast({ type: 'error', text: CLUB_CHANGED });
    if (!moveModal || !moveTable || !moveSeat || actionLoading) return;
    const destination = room.destinations.find(t => t.table_number === Number(moveTable) && t.open.includes(Number(moveSeat)));
    if (!destination) {
      setMoveSeat('');
      setMoveTable('');
      return;
    }
    setActionLoading('move');
    const assign = moveMode === 'assign';
    const table = Number(moveTable);
    const seat = Number(moveSeat);
    const expected = { table: moveModal.table_number ?? null, seat: moveModal.seat_number ?? null };
    const path = assign ? `entries/${moveModal.entry_id}/seat` : 'move-player';
    const body = assign ? { table_number: table, seat_number: seat } :
      { entry_id: moveModal.entry_id, to_table: table, to_seat: seat };
    try {
      const res = await safety.write(`/api/commander/tournaments/${tournamentId}/${path}`, {
        method: assign ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, expected_seat: expected, expected_table_id: destination.id })
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        if (res.status === 409) await dismissStaleSelection();
        throw new Error(extractErrorMessage(json?.error, 'Could Not Save The Assignment.'));
      }
      const result = apiData(json);
      const move = assign ? result : result.move;
      setToast({ type: 'success', text: `${moveModal.player_name}: ${assignmentLabel(move.from_table, move.from_seat)} → ${assignmentLabel(move.to_table, move.to_seat)}.` });
      await dismissStaleSelection();
      broadcastChange('tournaments');
    } catch (err) {
      setToast({ type: 'error', text: err.message });
    } finally { setActionLoading(null); }
  };

  const navigateTo = (path) => router.push(`/commander/td/${tournamentId}${path}`);

  const milestoneChipTarget = Number(
    floor?.tournament?.settings?.milestone_chip_target
    ?? floor?.tournament?.settings?.satellite?.milestone_chips
    ?? floor?.tournament?.settings?.milestone_chips
    ?? 0
  ) || 0;
  const milestoneQualifiers = detectMilestoneQualifiers(
    asArray(floor?.entries).map((e) => ({ ...e, id: e.entry_id || e.id })),
    milestoneChipTarget
  );

  const handleClaimMilestoneSeat = async (qualifier) => {
    if (!tournamentId || !qualifier?.entry_id || claimingMilestoneId) return;
    setClaimingMilestoneId(qualifier.entry_id);
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/payout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'claim_milestone_seat',
          entry_id: qualifier.entry_id,
          milestone_chips: qualifier.milestone_chips,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        setToast({ type: 'error', text: extractErrorMessage(json?.error, 'Failed To Claim Milestone Seat.') });
        return;
      }
      const d = apiData(json);
      setToast({
        type: 'success',
        text: `Awarded Milestone Seat To ${qualifier.player_name} (${qualifier.current_chips.toLocaleString()} Chips).`,
      });
      openPrintReport({
        title: `Milestone Satellite Seat Voucher: ${qualifier.player_name}`,
        subtitle: floor?.tournament?.name || 'Milestone Satellite',
        venueName: receiptClubName || 'Club Commander',
        summaryPairs: [
          { label: 'Player', value: qualifier.player_name },
          { label: 'Milestone Target', value: `${qualifier.milestone_chips.toLocaleString()} Chips` },
          { label: 'Verified Stack', value: `${qualifier.current_chips.toLocaleString()} Chips` },
          { label: 'Voucher Code', value: d.voucher_code || d.ticket?.voucher_code || 'AWARDED' },
        ],
        sections: [],
        notice: 'Milestone Chip Threshold Verified. Chips Removed From Play And Target Seat Awarded.',
      });
      broadcastChange('tournaments');
      fetchFloor();
    } catch {
      setToast({ type: 'error', text: 'Failed To Claim Milestone Seat.' });
    } finally {
      setClaimingMilestoneId(null);
    }
  };

  if (safety.offline || safety.uncertain || (loadError && safety.snapshot)) {
    return (
      <CommanderLayout title="Commander - Seating Review" backHref={`/commander/td/${tournamentId}`}>
        <DirectorSeatingRecovery snapshot={safety.snapshot} uncertain={safety.uncertain}
          offline={safety.offline || Boolean(loadError)} refresh={fetchFloor}
          acknowledge={() => { safety.acknowledge(); router.reload(); }} />
      </CommanderLayout>
    );
  }
  if (loading) {
    return (
      <CommanderLayout title="Commander - Players" backHref={`/commander/td/${tournamentId}`}>
        <div className="min-h-[50vh] bg-[#040D18] flex items-center justify-center">
          <Loader2 className="w-8 h-8 text-[#F2F7FF] animate-spin" />
        </div>
      </CommanderLayout>
    );
  }

  return (
    <CommanderLayout title="Commander - Players" backHref={`/commander/td/${tournamentId}`}>
      {floor?.tournament?.tournament_type === 'mystery_bounty' && <MysteryChestOverlay tournamentId={tournamentId} role="director" request={commanderFetch} />}
      <SEOHead
        title="Commander - Players"
        description="Club Commander Poker Room Management Tool."
        noindex={true}
      />
      <div className={styles.root}>
        <DirectorNav active="players" id={tournamentId} />

        {/* Header */}
        <PageBar
          title="Players"
          summary="Everyone Entered In This Tournament With Their Table, Seat, Chips And Status. Search By Name Or Filter By Status, Then Tap A Player To Move Them, Assign A Seat, Update Chips, Rebuy, Add On, Eliminate Or Re-Enter."
          status={`${floor?.tournament?.name || 'Tournament'} · ${liveSeatedCount} Active${pendingVerifyCount > 0 ? `, ${pendingVerifyCount} Pending Verify` : ''}${baggedCount > 0 ? `, ${baggedCount} Bagged` : ''}, ${allPlayers.length} Total`}
          className="bg-[#0A1829] border-b border-[#445E77] px-4 py-1.5"
        />

        {loadError && (
          <div className="px-4">
            <LoadError message={loadError} onRetry={() => fetchFloor()} />
          </div>
        )}

        {floor?.tournament && (
          <div className="px-4 pt-3">
            <TdLeagueContextStrip
              tournament={floor.tournament}
              mode="players"
              fieldSize={floor?.stats?.total_entries ?? allPlayers.length}
              playersRemaining={liveSeatedCount}
            />
          </div>
        )}

        {/* Milestone Satellite Auto-Claim Banner */}
        {milestoneQualifiers.length > 0 && (
          <div className="px-4 pt-3">
            <div className="bg-[#0D192E] border-2 border-[#F2F7FF] rounded-xl p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2">
                  <Zap className="w-5 h-5 text-[#F2F7FF] flex-shrink-0" />
                  <div>
                    <p className="text-sm font-bold text-[#F2F7FF]">
                      Milestone Satellite Qualifier{milestoneQualifiers.length === 1 ? '' : 's'} Ready ({milestoneChipTarget.toLocaleString()} Chip Target)
                    </p>
                    <p className="text-xs text-[#A9BDD1]">
                      Award Target Seat Immediately And Print Official Voucher.
                    </p>
                  </div>
                </div>
              </div>
              <div className="space-y-1.5">
                {milestoneQualifiers.map((q) => (
                  <div key={q.entry_id} className="p-2.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F] flex items-center justify-between gap-2 flex-wrap">
                    <div className="text-xs text-[#F2F7FF]">
                      <strong>{q.player_name}</strong>
                      {q.table_number ? ` · T${q.table_number}${q.seat_number ? `-S${q.seat_number}` : ''}` : ''}
                      <span className="ml-2 font-mono font-bold text-[#F2F7FF]">{q.current_chips.toLocaleString()} Chips</span>
                    </div>
                    <SatinButton
                      variant="primary"
                      size="sm"
                      disabled={claimingMilestoneId === q.entry_id}
                      onClick={() => handleClaimMilestoneSeat(q)}
                    >
                      <Printer className="w-3.5 h-3.5" />
                      {claimingMilestoneId === q.entry_id ? 'Awarding...' : 'Award Seat & Print Voucher'}
                    </SatinButton>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* Floor Advisory: Alternate Already Replaced Restored Player */}
        {replacedByAlert && (
          <div className="px-4 pt-3">
            <div className="bg-[#1054AE]/15 border-2 border-[#1054AE]/50 rounded-xl p-3 flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-[#F2F7FF] flex-shrink-0 mt-0.5" />
              <div className="flex-1 min-w-0">
                <p className="text-sm font-bold text-[#F2F7FF]">Alternate Seat Advisory</p>
                <p className="text-xs text-[#F2F7FF] mt-0.5">
                  {replacedByAlert.restoredPlayer} Was Restored, But Alternate {replacedByAlert.alternateName} Already Took
                  {replacedByAlert.tableNumber && replacedByAlert.seatNumber
                    ? ` Table ${replacedByAlert.tableNumber} Seat ${replacedByAlert.seatNumber}`
                    : ' The Seat'}. Resolve Which Player Keeps The Seat.
                </p>
              </div>
              <SatinButton variant="secondary" onClick={() => setReplacedByAlert(null)} aria-label="Dismiss Advisory"
                className="p-1.5 rounded-lg text-[#BDD0E2]">
                <X className="w-4 h-4" />
              </SatinButton>
            </div>
          </div>
        )}

        {/* Post-Bustout 1-Tap Seat Next Alternate Prompt Banner */}
        {bustoutAlternatePrompt && nextAlternate && (
          <div className="px-4 pt-3">
            <div className="bg-[#1054AE]/15 border-2 border-[#1054AE]/50 rounded-xl p-3.5 flex items-center justify-between gap-3 flex-wrap">
              <div className="flex items-start gap-2.5 min-w-0 flex-1">
                <Zap className="w-5 h-5 text-[#F2F7FF] flex-shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <p className="text-sm font-bold text-[#F2F7FF]">
                    Seat Open After Bustout: {bustoutAlternatePrompt.bustedPlayerName}
                  </p>
                  <p className="text-xs text-[#F2F7FF] mt-0.5">
                    {bustoutAlternatePrompt.tableNumber && bustoutAlternatePrompt.seatNumber
                      ? `Table ${bustoutAlternatePrompt.tableNumber} Seat ${bustoutAlternatePrompt.seatNumber} Freed · `
                      : ''}
                    Next Alternate: #{nextAlternate.position} {nextAlternate.player_name} ({alternateCount} Waiting)
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 flex-shrink-0">
                <SatinButton variant="primary"
                  type="button"
                  onClick={() => handleAutoSeatNextAlternate(nextAlternate)}
                  disabled={actionLoading === 'auto-seat-alternate'}
                  className="min-h-[44px] px-4 rounded-xl text-[#FFFFFF] text-xs font-bold flex items-center gap-1.5 active:opacity-90 disabled:opacity-50"
                >
                  {actionLoading === 'auto-seat-alternate'
                    ? <Loader2 className="w-4 h-4 animate-spin" />
                    : <UserPlus className="w-4 h-4" />}
                  Seat Next Alternate
                </SatinButton>
                <SatinButton variant="secondary"
                  type="button"
                  onClick={() => setBustoutAlternatePrompt(null)}
                  aria-label="Dismiss Seat Next Alternate Prompt"
                  className="w-11 h-11 rounded-xl text-[#BDD0E2] flex items-center justify-center"
                >
                  <X className="w-4 h-4" />
                </SatinButton>
              </div>
            </div>
          </div>
        )}

        {/* 1-Tap Auto-Seat Next Alternate Action Bar */}
        {nextAlternate && !bustoutAlternatePrompt && (
          <div className="px-4 pt-3">
            <div className="bg-[#0A1829] border border-[#1054AE]/50 rounded-xl px-4 py-3 flex items-center justify-between gap-3 flex-wrap">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-9 h-9 rounded-lg bg-[#1054AE]/15 border border-[#1054AE]/40 flex items-center justify-center flex-shrink-0">
                  <UserPlus className="w-4 h-4 text-[#F2F7FF]" />
                </div>
                <div className="min-w-0">
                  <p className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider">
                    {alternateCount} Alternate{alternateCount === 1 ? '' : 's'} Waiting In Queue
                  </p>
                  <p className="text-sm font-semibold text-[#F2F7FF] truncate">
                    #{nextAlternate.position} Next Up: {nextAlternate.player_name}
                  </p>
                </div>
              </div>
              <SatinButton variant="primary"
                type="button"
                onClick={() => handleAutoSeatNextAlternate(nextAlternate)}
                disabled={actionLoading === 'auto-seat-alternate'}
                className="min-h-[44px] px-4 rounded-xl text-[#FFFFFF] text-xs font-bold flex items-center gap-1.5 active:opacity-90 disabled:opacity-50 flex-shrink-0"
              >
                {actionLoading === 'auto-seat-alternate'
                  ? <Loader2 className="w-4 h-4 animate-spin" />
                  : <Zap className="w-4 h-4" />}
                {actionLoading === 'auto-seat-alternate' ? 'Seating...' : 'Auto-Seat Next Alternate'}
              </SatinButton>
            </div>
          </div>
        )}

        {task && floor.tournament && <FloorDesk key={tournamentId} tournament={floor.tournament} task={task}
          onClose={() => setTask(null)} onChange={fetchFloor} />}
        <div className={styles.quick}>
          <PhotoKey art="players" title="In Play" value={liveSeatedCount} pressed={filter === 'active'} onClick={() => setFilter(filter === 'active' ? 'all' : 'active')} />
          <PhotoKey art="commander-waitlist-desk" title="Alternates" value={alternateCount} pressed={filter === 'alternate'} onClick={() => setFilter(filter === 'alternate' ? 'all' : 'alternate')} />
          <PhotoKey art="commander-chip-counts" title="Add Player" detail="Entry & Re-Entry" onClick={() => navigateTo('/register')} />
          <PhotoKey art="cashier" title="Print Receipt" detail="Find A Ticket" onClick={() => setTask({mode:'print'})} />
        </div>
        {/* Rapid 2-Scan PKO Knockout & Mystery Bounty QR Strip */}
        <div
          data-testid="td-players-qr-ko-strip"
          className="rounded-xl border border-[#2A4560] bg-[#0A1829] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
        >
          <div className="flex flex-wrap items-center gap-2">
            <SatinChip
              selected={rapidKoMode}
              onClick={() => {
                setRapidKoMode((prev) => !prev);
                setKoEliminatedEntry(null);
              }}
              data-testid="td-players-rapid-ko-toggle"
            >
              {rapidKoMode ? '2-Scan PKO Mode: Active' : '2-Scan PKO Mode'}
            </SatinChip>
            <span className="text-[#BDD0E2]">
              {rapidKoMode
                ? (koEliminatedEntry
                    ? `1/2 Bust Locked: ${koEliminatedEntry.player_name} -> Scan Killer Card`
                    : 'Scan Busted Player Card First, Then Killer Card (Or Scan BOUNTY- Envelope)')
                : 'Scan Any Player QR To Open Action Sheet Or Scan BOUNTY- Envelope To Reveal'}
            </span>
          </div>
          {(koEliminatedEntry || qrBanner) && (
            <button
              type="button"
              onClick={() => { setKoEliminatedEntry(null); setQrBanner(null); }}
              className="text-[#BDD0E2] hover:text-white underline"
            >
              Clear
            </button>
          )}
        </div>
        {qrBanner && (
          <div
            role={qrBanner.tone === 'error' ? 'alert' : 'status'}
            data-testid="td-players-qr-banner"
            className={`rounded-xl border px-3.5 py-2.5 text-xs font-semibold ${
              qrBanner.tone === 'error'
                ? 'bg-[#EF4444]/15 border-[#EF4444]/50 text-[#EF4444]'
                : 'bg-[#1054AE]/20 border-[#1054AE] text-[#F2F7FF]'
            }`}
          >
            {qrBanner.text}
          </div>
        )}
        {/* Search */}
        <div className="min-w-0">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-[#BDD0E2]" />
            <input
              type="text"
              value={search}
              onChange={e => setSearch(e.target.value)}
              aria-label="Search Players Or Ticket Number"
              placeholder="Player Or Ticket No."
              className="w-full bg-[#132A42] border border-[#5A7590] rounded-xl pl-10 pr-10 py-3 text-[#F2F7FF] text-base placeholder-[#BDD0E2]/50 focus:outline-none focus:border-[#1054AE]"
            />
            {search && (
              <button onClick={() => setSearch('')} className="absolute right-3 top-1/2 -translate-y-1/2">
                <X className="w-5 h-5 text-[#BDD0E2]" />
              </button>
            )}
          </div>
        </div>

        {/* Filter Tabs */}
        <div className={styles.filters}>
          {FILTERS.map(f => (
            f.key === 'pending_verify' ? (
              <SatinChip
                key={f.key}
                selected={filter === f.key}
                tone={pendingVerifyCount > 0 ? 'danger' : 'default'}
                onClick={() => setFilter(f.key)}
                data-testid="td-players-pending-verify-chip"
                className="px-4 py-2 rounded-full text-sm font-medium flex items-center gap-1.5 whitespace-nowrap flex-shrink-0"
              >
                {f.label}
                {pendingVerifyCount > 0 && (
                  <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded-full ${filter === f.key ? 'bg-white/25 text-white' : 'bg-[#EF4444]/20 text-[#FCA5A5]'}`}>
                    {pendingVerifyCount}
                  </span>
                )}
              </SatinChip>
            ) : (
              <SatinButton variant={filter === f.key ? 'primary' : 'secondary'} key={f.key} onClick={() => setFilter(f.key)}
                className={`px-4 py-2 rounded-full text-sm font-medium flex items-center gap-1.5 whitespace-nowrap flex-shrink-0 ${filter === f.key
                  ? 'text-white'
                  : 'text-[#BDD0E2] active:bg-[#1B3753]'
                  }`}>
                {f.label}
                {f.key === 'alternate' && alternateCount > 0 && (
                  <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded-full ${filter === f.key ? 'bg-white/25 text-white' : 'bg-[#1054AE]/20 text-[#F2F7FF]'}`}>
                    {alternateCount}
                  </span>
                )}
                {f.key === 'bagged' && baggedCount > 0 && (
                  <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded-full ${filter === f.key ? 'bg-white/25 text-white' : 'bg-[#1054AE]/20 text-[#F2F7FF]'}`}>
                    {baggedCount}
                  </span>
                )}
              </SatinButton>
            )
          ))}
        </div>

        {/* Alternates: tell the queue where it stands.
            Only shown on the Alternates tab, where the positions are visible,
            so the TD can see exactly who is about to be messaged. */}
        {filter === 'alternate' && alternateCount > 0 && (
          <div className="px-4 pb-3">
            <SatinButton variant="primary"
              onClick={performNotifyAlternates}
              disabled={actionLoading === 'notify-alternates'}
              className="w-full min-h-[44px] rounded-xl border border-[#1054AE]/30 text-[#F2F7FF] text-sm font-semibold flex items-center justify-center gap-2 active:bg-[#0C55C0]/20 disabled:opacity-50">
              {actionLoading === 'notify-alternates'
                ? <Loader2 className="w-4 h-4 animate-spin" />
                : <Bell className="w-4 h-4" />}
              {actionLoading === 'notify-alternates'
                ? 'Sending...'
                : `Notify All ${alternateCount.toLocaleString()} Alternate${alternateCount === 1 ? '' : 's'} Of Their Position`}
            </SatinButton>
          </div>
        )}

        {/* Wave 4: 1,500-Entry High-Speed Windowed Pagination (activates when filtered > 100 entries) */}
        {filtered.length > WINDOW_ACTIVATION_THRESHOLD && (
          <div
            data-testid="td-players-virtual-window-bar"
            className="mx-4 mb-2 p-2.5 rounded-xl bg-[#0D192E] border border-[#1E3A5F] flex items-center justify-between gap-2 flex-wrap"
          >
            <div className="text-xs text-[#F2F7FF]">
              <span className="font-bold">High-Speed Virtual Window:</span>{' '}
              <span className="text-[#A9BDD1]">
                Showing {Math.min(filtered.length, windowOffset + 1).toLocaleString()}-{Math.min(filtered.length, windowOffset + visibleLimit).toLocaleString()} Of {filtered.length.toLocaleString()} Entries
              </span>
            </div>
            <div className="flex items-center gap-1.5 flex-wrap">
              <SatinButton
                type="button"
                size="sm"
                variant="secondary"
                disabled={windowOffset <= 0}
                onClick={() => {
                  setWindowOffset((prev) => Math.max(0, prev - WINDOW_CHUNK_SIZE));
                  setVisibleLimit(WINDOW_CHUNK_SIZE);
                }}
              >
                Previous {WINDOW_CHUNK_SIZE}
              </SatinButton>
              <SatinButton
                type="button"
                size="sm"
                variant="secondary"
                disabled={windowOffset + visibleLimit >= filtered.length}
                onClick={() => {
                  setWindowOffset((prev) => Math.min(Math.max(0, filtered.length - WINDOW_CHUNK_SIZE), prev + WINDOW_CHUNK_SIZE));
                  setVisibleLimit(WINDOW_CHUNK_SIZE);
                }}
              >
                Next {WINDOW_CHUNK_SIZE}
              </SatinButton>
              {windowOffset + visibleLimit < filtered.length && (
                <SatinButton
                  type="button"
                  size="sm"
                  variant="primary"
                  onClick={() => setVisibleLimit((prev) => prev + WINDOW_CHUNK_SIZE)}
                >
                  Show More (+{WINDOW_CHUNK_SIZE})
                </SatinButton>
              )}
              {(windowOffset > 0 || visibleLimit > WINDOW_CHUNK_SIZE) && (
                <SatinButton
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setWindowOffset(0);
                    setVisibleLimit(WINDOW_CHUNK_SIZE);
                  }}
                >
                  Top Of List
                </SatinButton>
              )}
            </div>
          </div>
        )}

        {/* Player List */}
        <div className={styles.roster}>
          {(filtered.length > WINDOW_ACTIVATION_THRESHOLD
            ? filtered.slice(windowOffset, windowOffset + visibleLimit)
            : filtered
          ).map(player => (
            <SatinButton variant="secondary"
              key={player.entry_id}
              onClick={() => { setTicketName(null); setSelectedPlayer(player); }}
              className={styles.player}
            >
              {player.avatar_url ? (
                <img src={player.avatar_url} alt="" width={36} height={36} loading="lazy" decoding="async" className="w-9 h-9 rounded-full object-cover flex-shrink-0 border-2 border-[#445E77]" />
              ) : (
                <div className={`w-9 h-9 rounded-full flex items-center justify-center text-xs font-bold flex-shrink-0 ${player.pending_verification ? 'bg-[#EF4444]/15 border border-[#EF4444]/50 text-[#FCA5A5]' :
                  isLiveSeatedStatus(player.status) ? 'bg-[#1054AE]/20 text-[#F2F7FF]' :
                    player.status === 'eliminated' ? 'bg-[#EF4444]/20 text-[#EF4444]' :
                      player.status === 'alternate' || player.status === 'bagged' ? 'bg-[#1054AE]/20 text-[#F2F7FF]' :
                        'bg-[#BDD0E2]/20 text-[#BDD0E2]'
                  }`}>
                  {player.player_name?.split(' ').map(n => n[0]).join('').toUpperCase().slice(0, 2) || '??'}
                </div>
              )}
              <div className="flex-1 min-w-0">
                <p className="text-base font-bold text-white break-words">{player.player_name}</p>
                <small>{assignmentLabel(player.table_number, player.seat_number)} · {ticketNumber(player.entry_id)}</small>
                <p className="text-xs text-[#BDD0E2]">
                  {isLiveSeatedStatus(player.status)
                    ? `${formatChips(player.current_chips)} Chips${player.rebuy_count > 0 ? ` - ${player.rebuy_count}R` : ''}${player.addon_taken ? ' - A' : ''}`
                    : player.status === 'eliminated'
                      ? `Eliminated${player.finish_position ? ` #${player.finish_position}` : ''}`
                      : player.status === 'alternate'
                        ? 'Alternate, Waiting For Seat'
                        : player.status === 'bagged'
                          // The bagged stack is the whole point of this row, so
                          // it is spelled out in full rather than abbreviated.
                          ? `Bagged ${(Number(player.current_chips) || 0).toLocaleString()} Chips`
                          : 'Registered'
                  }
                </p>
              </div>
              <div className={styles.flags}>
                {player.bounties_collected > 0 && (
                  <span className="flex-shrink-0 px-2 py-0.5 rounded-full text-[11px] font-bold whitespace-nowrap bg-[#1054AE]/20 border border-[#1054AE]/60 text-[#F2F7FF]">
                    Bounties: {player.bounties_collected}
                  </span>
                )}
                {player.incoming_move && (
                  <span className="flex-shrink-0 px-2 py-0.5 rounded-full text-[11px] font-bold whitespace-nowrap bg-[#1054AE]/25 border border-[#1054AE] text-[#F2F7FF]">
                    Incoming Move
                  </span>
                )}
                {player.absent_marked && (
                  <span className="flex-shrink-0 px-2 py-0.5 rounded-full text-[11px] font-bold whitespace-nowrap bg-[#EF4444]/20 border border-[#EF4444]/60 text-[#FCA5A5]">
                    Blinded Off
                  </span>
                )}
                {player.pending_verification && (
                  <span className="flex-shrink-0 px-2 py-0.5 rounded-full text-[11px] font-bold whitespace-nowrap bg-[#EF4444]/15 border border-[#EF4444]/50 text-[#FCA5A5]">
                    Pending Verify
                  </span>
                )}
                {!player.pending_verification && isLiveSeatedStatus(player.status) && player.verified && (
                  <span className="flex-shrink-0 px-2 py-0.5 rounded-full text-[11px] font-bold whitespace-nowrap bg-[#1054AE]/25 border border-[#1054AE] text-[#F2F7FF]">
                    Verified
                  </span>
                )}
              </div>
              {player.status === 'alternate' && player.queue_position && (
                <span className={`flex-shrink-0 px-2 py-1 rounded-full text-[11px] font-bold whitespace-nowrap border ${player.queue_position === 1
                  ? 'bg-[#1054AE]/20 border-[#1054AE]/50 text-[#F2F7FF]'
                  : 'bg-[#1054AE]/10 border-[#1054AE]/30 text-[#F2F7FF]'
                  }`}>
                  {player.queue_position === 1 ? '#1 Next Up' : `#${player.queue_position}`}
                </span>
              )}
              <ChevronDown className="w-4 h-4 text-[#BDD0E2] rotate-[-90deg]" />
            </SatinButton>
          ))}
          {filtered.length === 0 && (
            <div className="text-center py-12">
              <Users className="w-10 h-10 text-[#7F97B0] mx-auto mb-2" />
              <p className="text-[#BDD0E2]">{search ? 'No Players Found' : 'No Players In This Category'}</p>
            </div>
          )}
        </div>

        {filtered.length > WINDOW_ACTIVATION_THRESHOLD && windowOffset + visibleLimit < filtered.length && (
          <div className="px-4 pt-2 pb-3 flex items-center justify-center gap-2">
            <SatinButton
              type="button"
              variant="primary"
              size="sm"
              onClick={() => setVisibleLimit((prev) => prev + WINDOW_CHUNK_SIZE)}
            >
              Show More Entries ({(filtered.length - (windowOffset + visibleLimit)).toLocaleString()} Remaining)
            </SatinButton>
          </div>
        )}

        {/* ===== PLAYER ACTION SHEET ===== */}
        {selectedPlayer && !chipModal && !moveModal && (
          <DirectorActionSheet label="Player Actions" onClose={() => setSelectedPlayer(null)} busy={Boolean(actionLoading)}>
              <div className="flex items-center gap-3 mb-4">
                <div className={`w-10 h-10 rounded-full flex items-center justify-center ${['alternate', 'bagged'].includes(selectedPlayer.status) ? 'bg-[#1054AE]/20' : 'bg-[#0C55C0]/20'}`}>
                  {selectedPlayer.status === 'bagged'
                    ? <Package className="w-5 h-5 text-[#F2F7FF]" />
                    : <Users className={`w-5 h-5 ${selectedPlayer.status === 'alternate' ? 'text-[#F2F7FF]' : 'text-[#F2F7FF]'}`} />}
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="text-lg font-bold text-white truncate">{selectedPlayer.player_name}</h3>
                    {selectedPlayer.bounties_collected > 0 && (
                      <span className="flex-shrink-0 px-2 py-0.5 rounded-full bg-[#1054AE]/20 border border-[#1054AE]/60 text-[#F2F7FF] text-[11px] font-bold whitespace-nowrap">
                        Bounties: {selectedPlayer.bounties_collected}
                      </span>
                    )}
                    {selectedPlayer.incoming_move && (
                      <span className="flex-shrink-0 px-2 py-0.5 rounded-full bg-[#1054AE]/25 border border-[#1054AE] text-[#F2F7FF] text-[11px] font-bold whitespace-nowrap">
                        Incoming Move
                      </span>
                    )}
                    {selectedPlayer.absent_marked && (
                      <span className="flex-shrink-0 px-2 py-0.5 rounded-full bg-[#EF4444]/20 border border-[#EF4444]/60 text-[#FCA5A5] text-[11px] font-bold whitespace-nowrap">
                        Blinded Off
                      </span>
                    )}
                    {selectedPlayer.pending_verification && (
                      <span className="flex-shrink-0 px-2 py-0.5 rounded-full bg-[#EF4444]/15 border border-[#EF4444]/50 text-[#FCA5A5] text-[11px] font-bold whitespace-nowrap">
                        Pending Verify
                      </span>
                    )}
                    {!selectedPlayer.pending_verification && isLiveSeatedStatus(selectedPlayer.status) && selectedPlayer.verified && (
                      <span className="flex-shrink-0 px-2 py-0.5 rounded-full bg-[#1054AE]/25 border border-[#1054AE] text-[#F2F7FF] text-[11px] font-bold whitespace-nowrap">
                        Verified
                      </span>
                    )}
                    {selectedPlayer.status === 'alternate' && selectedPlayer.queue_position && (
                      <span className="flex-shrink-0 px-2 py-0.5 rounded-full bg-[#1054AE]/20 border border-[#1054AE]/50 text-[#F2F7FF] text-[11px] font-bold whitespace-nowrap">
                        {selectedPlayer.queue_position === 1 ? '#1 Next Up' : `#${selectedPlayer.queue_position}`}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-[#BDD0E2]">
                    {selectedPlayer.status === 'alternate'
                      ? selectedPlayer.queue_position
                        ? `Alternate, Position ${selectedPlayer.queue_position} In Line`
                        : 'Alternate, Waiting For Seat'
                      : selectedPlayer.status === 'bagged'
                        ? 'Bagged, No Seat Until The Day Resumes'
                        : selectedPlayer.table_number
                          ? `Table ${selectedPlayer.table_number} Seat ${selectedPlayer.seat_number}`
                          : 'No Seat Assigned'}
                    {selectedPlayer.current_chips > 0 && ` - ${formatChips(selectedPlayer.current_chips)}`}
                  </p>
                </div>
              </div>

              <p className="text-sm text-[#BDD0E2] mb-2">{floor?.tournament?.name} · Ticket {ticketNumber(selectedPlayer.entry_id)}</p>
              {selectedPlayer.previous_ticket_name && <p className="text-sm mb-2">Ticket Corrected From {selectedPlayer.previous_ticket_name}</p>}
              {selectedPlayer.last_moved_from && <p className="text-sm mb-2">Moved From {assignmentLabel(selectedPlayer.last_moved_from.table, selectedPlayer.last_moved_from.seat)}</p>}
              {!selectedPlayer.user_id && ['registered','seated','active','alternate','bagged'].includes(selectedPlayer.status) && (
                ticketName === null
                  ? <button onClick={() => setTicketName(selectedPlayer.player_name)} className="py-2 text-[#F2F7FF]">Correct Ticket Name</button>
                  : <div className="space-y-2 mb-3">
                    <label className="block text-sm">Ticket Name
                      <input value={ticketName} maxLength={80} onChange={e => setTicketName(e.target.value)}
                        className="block w-full rounded-lg p-2 bg-[#132A42] text-white" />
                    </label>
                    <p className="normal-case">{club.name}</p>
                    <p>{selectedPlayer.player_name} → {ticketName.trim()}</p>
                    <SatinButton variant="primary" disabled={actionLoading === 'ticket' || !ticketName.trim() || ticketName.trim() === selectedPlayer.player_name}
                      onClick={saveTicketName} className="rounded-lg p-2 disabled:opacity-50">Confirm Ticket Correction</SatinButton>
                  </div>
              )}
              <div className="space-y-2">
                {selectedPlayer.status !== 'cancelled' && <ActionBtn icon={Printer} label="Print Buy-In Receipt" color="#F2F7FF"
                  onClick={() => { setTask({ mode:'print', player: selectedPlayer }); setSelectedPlayer(null); }} />}
                {selectedPlayer.pending_verification && (
                  <ActionBtn icon={CheckCircle2} label="Verify Seat" color="#F2F7FF"
                    loading={actionLoading === 'verify'}
                    onClick={() => performVerifySeat(selectedPlayer)} />
                )}
                {isLiveSeatedStatus(selectedPlayer.status) && (
                  <>
                    <ActionBtn icon={ArrowRightLeft} label="Move Player" color="#F2F7FF"
                      onClick={() => openMovePlayer(selectedPlayer)} />
                    <ActionBtn icon={UserPlus} label="Assign Exact Seat" color="#F2F7FF"
                      onClick={() => openAssignSeat(selectedPlayer)} />
                    <ActionBtn icon={Coins} label="Update Chips" color="#F2F7FF"
                      onClick={() => { setChipModal(selectedPlayer); setChipValue(String(selectedPlayer.current_chips || '')); }} />
                    <ActionBtn icon={RotateCcw} label="Rebuy" color="#F2F7FF"
                      loading={actionLoading === 'rebuy'}
                      onClick={() => handleRebuy(selectedPlayer)} />
                    <ActionBtn icon={Star} label="Add-On" color="#BDD0E2"
                      loading={actionLoading === 'addon'}
                      onClick={() => handleAddon(selectedPlayer)} />
                    <ActionBtn icon={Printer} label="Print Seat Card" color="#F2F7FF"
                      loading={actionLoading === 'print-seat'}
                      onClick={() => performPrintSeatCard(selectedPlayer)} />
                    <ActionBtn icon={UserX} label="Eliminate" color="#EF4444" danger
                      loading={actionLoading === 'eliminate'}
                      onClick={() => handleEliminate(selectedPlayer)} />
                  </>
                )}
                {selectedPlayer.status === 'eliminated' && (
                  <>
                    <ActionBtn icon={ArrowRightLeft} label="Bust-To-Cash Waitlist & Express QR" color="#F2F7FF"
                      onClick={() => {
                        const targetPlayer = selectedPlayer;
                        setSelectedPlayer(null);
                        setBustBridgeState({ player: targetPlayer, serverOffer: null });
                      }} />
                    <ActionBtn icon={RotateCcw} label="Quick Re-Enter Now" color="#F2F7FF"
                      loading={actionLoading === 'reentry'}
                      onClick={() => performQuickReentry(selectedPlayer)} />
                    <ActionBtn icon={UserPlus} label="Re-Enter With Payment Options" color="#F2F7FF"
                      onClick={() => navigateTo(`/register?reentry=${selectedPlayer.entry_id}`)} />
                    <ActionBtn icon={Undo2} label="Undo Elimination" color="#F2F7FF"
                      loading={actionLoading === 'restore'}
                      onClick={() => performRestore(selectedPlayer)} />
                  </>
                )}
                {['eliminated', 'winner'].includes(selectedPlayer.status) && Number(selectedPlayer.payout_amount) > 0 && !selectedPlayer.metadata?.won_seat &&
                  !selectedPlayer.paid_at && selectedPlayer.payout_status !== 'paid' && (
                    <ActionBtn icon={Printer} label="Queue Payout Due Slip" color="#F2F7FF"
                      loading={actionLoading === 'payout-slip'}
                      onClick={() => performQueuePayoutReceipt(selectedPlayer)} />
                )}
                {/* Registered but unseated. The bulk seat draw and the late-reg
                    auto-claim both pick the chair at random, so this is the only
                    way the floor can put a named player in a named seat
                    (accessibility, a feature table, or fixing a manual mistake). */}
                {selectedPlayer.status === 'registered' && (
                  <ActionBtn icon={UserPlus} label="Assign Seat" color="#F2F7FF"
                    loading={actionLoading === 'move'}
                    onClick={() => openAssignSeat(selectedPlayer)} />
                )}
                {selectedPlayer.status === 'alternate' && (
                  <ActionBtn icon={UserPlus} label="Seat Alternate" color="#F2F7FF"
                    loading={actionLoading === 'promote'}
                    onClick={() => performPromote(selectedPlayer)} />
                )}
                {/* Bagged (multi-day). The whole field is normally brought back
                    by Start Day on the Control Center, which redraws seats and
                    restores every bagged stack in one action. These two cover
                    the exceptions: a late arrival who needs a specific chair,
                    and a player who forfeits without returning. */}
                {selectedPlayer.status === 'bagged' && (
                  <>
                    <ActionBtn icon={UserPlus} label="Assign Exact Seat" color="#F2F7FF"
                      loading={actionLoading === 'move'}
                      onClick={() => openAssignSeat(selectedPlayer)} />
                    <ActionBtn icon={Coins} label="Correct Bagged Chips" color="#F2F7FF"
                      onClick={() => { setChipModal(selectedPlayer); setChipValue(String(selectedPlayer.current_chips || '')); }} />
                    <ActionBtn icon={UserX} label="Eliminate" color="#EF4444" danger
                      loading={actionLoading === 'eliminate'}
                      onClick={() => handleEliminate(selectedPlayer)} />
                  </>
                )}
              </div>

              <SatinButton variant="secondary" onClick={() => setSelectedPlayer(null)}
                className="w-full mt-3 py-3 rounded-xl text-[#F2F7FF] text-base font-medium active:bg-[#1B3753]">
                Cancel
              </SatinButton>
          </DirectorActionSheet>
        )}

        {/* ===== CHIP UPDATE MODAL ===== */}
        {chipModal && (
          <DirectorActionSheet label="Update Chip Count" onClose={() => setChipModal(null)} busy={Boolean(actionLoading)}>
              <h3 className="text-lg font-bold text-white mb-1">Update Chip Count</h3>
              <p className="text-sm text-[#BDD0E2] mb-4">{chipModal.player_name} · {floor?.tournament?.name} · Ticket {ticketNumber(chipModal.entry_id)}<br />
                {Number(chipModal.current_chips || 0).toLocaleString()} → {(Number(chipValue) || 0).toLocaleString()} Chips
              </p>
              <input
                type="number"
                value={chipValue}
                onChange={e => setChipValue(e.target.value)}
                placeholder="Enter Chip Count"
                className="w-full bg-[#132A42] border border-[#5A7590] rounded-xl px-4 py-3 text-white text-2xl font-mono text-center focus:outline-none focus:border-[#1054AE] mb-4"
                autoFocus
              />
              <div className="flex gap-2 flex-wrap mb-4">
                {[1000, 5000, 10000, 25000, 50000, 100000].map(v => (
                  <SatinButton variant="secondary" key={v} onClick={() => setChipValue(String(v))}
                    className="px-3 py-2 rounded-lg text-[#BDD0E2] text-sm active:bg-[#1B3753]">
                    {formatChips(v)}
                  </SatinButton>
                ))}
              </div>
              <div className="flex gap-3">
                <SatinButton variant="secondary" onClick={() => setChipModal(null)}
                  className="flex-1 py-3 rounded-xl text-[#F2F7FF] font-medium active:bg-[#1B3753]">Cancel</SatinButton>
                <SatinButton variant="primary" onClick={handleUpdateChips}
                  disabled={!chipValue || actionLoading === 'chips'}
                  className="flex-1 py-3 rounded-xl text-white font-medium active:bg-[#0A4AA8] disabled:opacity-50">
                  {actionLoading === 'chips' ? 'Saving...' : 'Save'}
                </SatinButton>
              </div>
          </DirectorActionSheet>
        )}

        {/* ===== MOVE PLAYER MODAL ===== */}
        {moveModal && (
          <DirectorActionSheet label="Seat Assignment" onClose={closeMoveModal} busy={Boolean(actionLoading)}>
              <h3 className="text-lg font-bold text-white mb-1">
                {moveMode === 'assign' ? 'Assign Seat' : 'Move Player'}
              </h3>
              <p className="text-sm text-[#BDD0E2] mb-4">
                {floor?.tournament?.name} · Ticket {ticketNumber(moveModal.entry_id)}<br />
                {moveModal.player_name}
                {moveModal.table_number
                  ? `, Currently Table ${moveModal.table_number} Seat ${moveModal.seat_number}`
                  : ', No Seat Assigned Yet'}
              </p>
              {/* Quick table buttons */}
              {floor?.tables && (
                <div className="flex gap-2 flex-wrap mb-3">
                  {room.destinations.filter(t => t.available_seats > 0).map(t => (
                    <SatinButton variant={moveTable === String(t.table_number) ? 'primary' : 'secondary'} key={t.table_number} onClick={() => {
                      setMoveTable(String(t.table_number));
                      setMoveSeat('');
                    }}
                      className={`px-3 py-2 rounded-lg text-sm ${moveTable === String(t.table_number) ? 'text-white' : 'text-[#BDD0E2] active:bg-[#1B3753]'
                        }`}>
                      T{t.table_number} ({t.available_seats} Open)
                    </SatinButton>
                  ))}
                </div>
              )}
              {/* Visual seat grid */}
              {moveTable && (() => {
                const t = room.destinations.find(tbl => tbl.table_number === Number(moveTable));
                if (!t) return <p role="alert">Table No Longer Available. Select Another Table.</p>;
                const occupied = t.players.map(p => p.seat_number);
                return (
                  <div className="mb-4">
                    <p className="text-xs text-[#BDD0E2] mb-2">Tap An Open Seat On Table {t.table_number}</p>
                    <div className="grid grid-cols-5 gap-2">
                      {Array.from({ length: t.max_seats }, (_, i) => i + 1).map(s => {
                        const isOccupied = occupied.includes(s) || !t.open.includes(s);
                        const player = t.players.find(p => p.seat_number === s);
                        const isSelected = moveSeat === String(s);
                        return (
                          <SatinButton pressed={isSelected} key={s} onClick={() => !isOccupied && setMoveSeat(String(s))}
                            disabled={isOccupied}
                            className={`relative rounded-xl p-2 text-center border-2 transition-all ${isSelected ? 'border-[#1054AE] text-[#F2F7FF]' :
                              isOccupied ? 'border-[#445E77] text-[#9FB3C8]/50 cursor-not-allowed' :
                                'border-[#1054AE]/40 text-[#F2F7FF] active:bg-[#1054AE]/20'
                              }`}>
                            <div className="text-lg font-bold">{s}</div>
                            <div className="text-[9px] truncate">
                              {isOccupied ? (player?.player_name?.split(' ')[0] || 'Taken') : 'Open'}
                            </div>
                          </SatinButton>
                        );
                      })}
                    </div>
                  </div>
                );
              })()}
              {room.failed && <p role="status">Room List Unavailable. Refresh Before Moving A Player.</p>}
              {room.loading && <p role="status">Checking Table Assignments...</p>}
              {!room.loading && !room.failed && !room.destinations.some(t => t.open.length) && <p role="status">No Open Seats. Assign A Table From The Control Center.</p>}
              {moveTable && moveSeat && <p aria-live="polite" className="mb-3 text-sm font-semibold">
                {assignmentLabel(moveModal.table_number, moveModal.seat_number)} → {assignmentLabel(moveTable, moveSeat)}
              </p>}
              <div className="flex gap-3 sticky bottom-0 bg-[#0A1829] py-1">
                <SatinButton variant="secondary" onClick={closeMoveModal}
                  className="flex-1 py-3 rounded-xl text-[#F2F7FF] font-medium active:bg-[#1B3753]">Cancel</SatinButton>
                <p className="normal-case">{club.name}</p><SatinButton variant="primary" onClick={handleMove}
                  disabled={!room.destinations.some(t => t.table_number === Number(moveTable) && t.open.includes(Number(moveSeat))) || actionLoading === 'move'}
                  className="flex-1 py-3 rounded-xl text-white font-medium active:bg-[#0A4AA8] disabled:opacity-50">
                  {actionLoading === 'move'
                    ? (moveMode === 'assign' ? 'Seating...' : 'Moving...')
                    : (moveMode === 'assign' ? 'Confirm Assignment' : 'Confirm Move')}
                </SatinButton>
              </div>
          </DirectorActionSheet>
        )}

        {/* ===== CONFIRMATION MODAL ===== */}
        {confirmAction && (
          <DirectorActionSheet label="Confirm Player Action" onClose={() => setConfirmAction(null)} busy={Boolean(actionLoading)}>
              <div className="text-center mb-4">
                <div className="w-14 h-14 rounded-full mx-auto mb-3 flex items-center justify-center" style={{ backgroundColor: `${confirmAction.color}20` }}>
                  {confirmAction.type === 'eliminate'
                    ? <UserX className="w-7 h-7" style={{ color: confirmAction.color }} />
                    : confirmAction.type === 'addon'
                      ? <Coins className="w-7 h-7" style={{ color: confirmAction.color }} />
                      : <RotateCcw className="w-7 h-7" style={{ color: confirmAction.color }} />
                  }
                </div>
                <h3 className="text-lg font-bold text-white">{confirmAction.message}</h3><p className="normal-case">{club.name}</p>
                <p className="text-sm text-[#BDD0E2] mt-1">{confirmAction.detail}</p>
              </div>
              {confirmAction.type === 'eliminate' && (mysteryEvent || floor?.stats?.bounty_per_entry > 0) && (
                <div className="mb-4 text-left">
                  {/* PKO: the head is worth whatever the busted player has
                      accumulated, and half of it goes onto the eliminator. */}
                  <label htmlFor="td-knockout-winner" className="text-xs text-[#BDD0E2] mb-1 block">
                    {mysteryEvent ? 'Knockout Winner · Required When Mystery Bounties Are Live'
                      : String(floor?.tournament?.tournament_type || '').toLowerCase() === 'pko'
                      ? `Eliminated By, Takes Half Of A $${(
                          Number(confirmAction.player?.bounty_value) > 0
                            ? Number(confirmAction.player.bounty_value)
                            : Number(floor.stats.bounty_per_entry)
                        ).toLocaleString()} Bounty In Cash And Adds The Other Half To Their Own`
                      : `Eliminated By, Awards $${Number(floor.stats.bounty_per_entry).toLocaleString()} Bounty`}
                  </label>
                  <select id="td-knockout-winner" value={eliminatorId} onChange={e => setEliminatorId(e.target.value)}
                    className="w-full bg-[#132A42] border border-[#5A7590] rounded-xl px-4 py-3 text-white text-sm focus:outline-none focus:border-[#1054AE]">
                    <option value="">{mysteryEvent ? 'Select A Player At This Table' : 'Unknown, No Bounty Awarded'}</option>
                    {allPlayers
                      .filter(p => isLiveSeatedStatus(p.status) && p.entry_id !== confirmAction.player.entry_id)
                      .filter(p => !mysteryEvent || (p.table_number && p.seat_number && !p.absent_marked && !p.incoming_move
                        && Number(p.table_number) === Number(confirmAction.player.table_number)
                        && Number(p.seat_number) !== Number(confirmAction.player.seat_number)))
                      .sort((a, b) => {
                        const aSame = a.table_number && a.table_number === confirmAction.player?.table_number ? 0 : 1;
                        const bSame = b.table_number && b.table_number === confirmAction.player?.table_number ? 0 : 1;
                        if (aSame !== bSame) return aSame - bSame;
                        return (a.player_name || '').localeCompare(b.player_name || '');
                      })
                      .map(p => (
                        <option key={p.entry_id} value={p.entry_id}>
                          {mysteryEvent ? `Seat ${p.seat_number} · ${p.player_name}`
                            : p.table_number ? `${p.player_name} (T${p.table_number}${p.table_number === confirmAction.player.table_number ? ' - Same Table' : ''})` : p.player_name}
                        </option>
                      ))}
                  </select>
                </div>
              )}
              <div className="flex gap-3">
                <SatinButton variant="secondary" onClick={() => setConfirmAction(null)}
                  className="flex-1 py-3 rounded-xl text-[#F2F7FF] font-medium active:bg-[#1B3753]">Cancel</SatinButton>
                <SatinButton
                  variant={confirmAction.type === 'eliminate' || confirmAction.color === '#EF4444' ? 'danger' : 'primary'}
                  onClick={executeConfirmedAction}
                  className="flex-1 py-3 rounded-xl font-bold active:opacity-80"
                >
                  Confirm
                </SatinButton>
              </div>
          </DirectorActionSheet>
        )}

        {/* Wave 4: 1-Tap Busted -> Cash Game Waitlist & Express Re-Entry QR Modal */}
        <Wave4TdOperationsPanels
          mode="players-bust-bridge"
          open={Boolean(bustBridgeState)}
          onClose={() => setBustBridgeState(null)}
          tournament={floor?.tournament}
          bustedPlayer={bustBridgeState?.player}
          serverOffer={bustBridgeState?.serverOffer}
          lateRegOpen={Boolean(floor?.stats?.late_reg_open)}
          venueId={floor?.tournament?.venue_id}
          onQuickReentry={performQuickReentry}
          onToast={setToast}
        />

      </div>

      {/* TOAST */}
      {toast && (
        <div style={{
          position: 'fixed', top: 18, right: 16, left: 'auto', width: 'calc(100% - 32px)', zIndex: 9999,
          padding: '12px 20px', borderRadius: 12,
          // 'warning' (cyan) is used for advisories such as an add-on sold
          // outside the scheduled add-on break: the action DID succeed, so
          // painting it error-red would read as a failed sale.
          background: toast.type === 'success' ? '#1054AE'
            : toast.type === 'warning' ? '#1054AE'
              : '#EF4444',
          color: '#FFFFFF', fontSize: 13, fontWeight: 600,
          boxShadow: '0 8px 32px rgba(0,0,0,0.4)',
          display: 'flex', alignItems: 'center', gap: 8,

          maxWidth: 360,
        }}>
          <span>{toast.text}</span>
          <button onClick={() => setToast(null)} style={{
            background: 'none', border: 'none', color: '#FFFFFF',
            cursor: 'pointer', fontSize: 16, lineHeight: 1, padding: 0, marginLeft: 8,
          }}>×</button>
        </div>
      )}
    </CommanderLayout>
  );
}

function ActionBtn({ icon: Icon, label, color, danger, onClick, loading }) {
  return (
    <SatinButton variant={danger ? 'danger' : 'secondary'} onClick={onClick} disabled={loading}
      className={`w-full flex items-center gap-3 px-4 py-4 rounded-xl active:scale-[0.98] transition-transform disabled:opacity-50 ${danger ? 'border border-[#EF4444]/30' : 'border border-[#445E77]'
        }`}>
      {loading
        ? <Loader2 className="w-5 h-5 animate-spin" style={{ color }} />
        : <Icon className="w-5 h-5" style={{ color }} />
      }
      <span className="text-base font-medium text-[#F2F7FF]">{label}</span>
    </SatinButton>
  );
}
