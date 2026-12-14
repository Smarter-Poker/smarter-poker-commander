/**
 * FlightMergeModal - Day 2 Flight Merge & Redraw + Satellite Ticket Issuance
 * Lazy-loaded #SMARTERDESIGN modal for Tournament Directors.
 */
import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  X,
  GitMerge,
  Ticket,
  Printer,
  Loader2,
  CheckCircle2,
  AlertTriangle,
  Users,
  Shuffle,
  Check,
  Upload,
  Globe,
} from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, extractErrorMessage, readJson } from '../../../lib/commander/apiShape';
import { openPrintReport } from '../../../lib/commander/reportExport';
import { getStaffData } from '../../../lib/commander/clientAuth';
import { reconcileMultiFlightBags } from '../../../lib/commander/tournamentOperationsWave3';
import { LIVE_ENTRY_STATUSES } from '../../../lib/commander/tournamentEntryStatus';

// Group bags exactly like the server merge (merge-flights.js playerMatchKey): player
// account, then member ID, then name + phone. Name alone never joins two people.
function withServerMatchKey(entry) {
  const pid = entry?.player_id ? String(entry.player_id).trim() : '';
  let key;
  if (pid) key = `pid:${pid}`;
  else if (entry?.metadata?.member_id) key = `member:${entry.metadata.member_id}`;
  else {
    const name = String(entry?.player_name || '').trim().toLowerCase();
    const phone = String(entry?.player_phone || '').replace(/\D+/g, '');
    key = `name:${name}|phone:${phone}`;
  }
  return { ...entry, player_id: key };
}

function resolveVenueContext(propVenueId) {
  let staff = {};
  try {
    staff = getStaffData() || {};
  } catch {
    staff = {};
  }
  let venue = {};
  try {
    if (typeof window !== 'undefined') {
      venue = JSON.parse(localStorage.getItem('commander_venue') || '{}') || {};
    }
  } catch {
    venue = {};
  }
  return {
    venueId: propVenueId || staff.venue_id || venue.id || null,
    venueName: staff.venue_name || venue.name || 'Club Commander',
  };
}

function formatMoney(n) {
  const num = Number(n);
  if (!Number.isFinite(num)) return '$0';
  return '$' + Math.round(num).toLocaleString();
}

function formatIssuedTime(ts) {
  if (!ts) return '--';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '--';
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function splitCsvLine(line) {
  const cells = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

function parseOnlineQualifierText(rawText) {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) return { rows: [], parseError: '' };

  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) return { rows: parsed, parseError: '' };
      if (Array.isArray(parsed?.online_qualifiers)) return { rows: parsed.online_qualifiers, parseError: '' };
      if (Array.isArray(parsed?.qualifiers)) return { rows: parsed.qualifiers, parseError: '' };
      return { rows: [], parseError: 'JSON Must Be An Array Of Qualifier Objects.' };
    } catch {
      return { rows: [], parseError: 'Invalid JSON Format. Check Brackets And Quotes.' };
    }
  }

  const lines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return { rows: [], parseError: '' };

  const firstCells = splitCsvLine(lines[0]).map((c) => c.toLowerCase().replace(/[\s-]+/g, '_'));
  const hasHeader = firstCells.some((c) =>
    ['player_name', 'name', 'chip_count', 'chips', 'stack', 'club_arena_player_id', 'flight_label', 'flight'].includes(c)
  );

  const headers = hasHeader
    ? firstCells
    : ['player_name', 'chip_count', 'club_arena_player_id', 'flight_label', 'email'];
  const dataLines = hasHeader ? lines.slice(1) : lines;

  const rows = dataLines.map((line) => {
    const cells = splitCsvLine(line);
    const obj = {};
    headers.forEach((h, idx) => {
      const val = cells[idx] ?? '';
      if (h === 'name') obj.player_name = val;
      else if (h === 'chips' || h === 'stack' || h === 'current_chips') obj.chip_count = val;
      else if (h === 'ca_player_id' || h === 'player_id' || h === 'online_player_id') obj.club_arena_player_id = val;
      else if (h === 'flight') obj.flight_label = val;
      else obj[h] = val;
    });
    return obj;
  });

  return { rows, parseError: '' };
}

function previewOnlineQualifiers(rows = [], mode = 'best_stack_forward') {
  const safeMode = mode === 'cumulative' ? 'cumulative' : 'best_stack_forward';
  const errors = [];
  const validRows = [];

  rows.forEach((raw, idx) => {
    const rowNum = idx + 1;
    if (!raw || typeof raw !== 'object') {
      errors.push({ row: rowNum, message: `Row ${rowNum}: Invalid Qualifier Record` });
      return;
    }
    const playerName = String(raw.player_name ?? raw.name ?? '').trim();
    if (!playerName) {
      errors.push({ row: rowNum, message: `Row ${rowNum}: Player Name Is Required` });
      return;
    }
    const chipRaw = raw.chip_count ?? raw.current_chips ?? raw.chips ?? raw.stack;
    const chips = Number(typeof chipRaw === 'string' ? chipRaw.replace(/,/g, '').trim() : chipRaw);
    if (!Number.isFinite(chips) || chips <= 0) {
      errors.push({ row: rowNum, message: `Row ${rowNum} (${playerName}): Chip Count Must Be Positive` });
      return;
    }
    const caId = String(raw.club_arena_player_id ?? raw.ca_player_id ?? '').trim();
    const flightLabel = String(raw.flight_label ?? raw.flight ?? 'Online Day 1').trim() || 'Online Day 1';
    const email = String(raw.email ?? '').trim().toLowerCase();
    const matchKey = caId
      ? `ca:${caId.toLowerCase()}`
      : email
        ? `email:${email}`
        : `name:${playerName.toLowerCase()}`;

    validRows.push({
      match_key: matchKey,
      player_name: playerName,
      chip_count: Math.round(chips),
      club_arena_player_id: caId || null,
      flight_label: flightLabel,
      email: email || null,
    });
  });

  const grouped = new Map();
  for (const row of validRows) {
    if (!grouped.has(row.match_key)) grouped.set(row.match_key, []);
    grouped.get(row.match_key).push(row);
  }

  const qualifiers = [];
  let forfeitedBags = 0;
  for (const [matchKey, bags] of grouped.entries()) {
    const sorted = [...bags].sort((a, b) => b.chip_count - a.chip_count);
    const best = sorted[0];
    const playerForfeited = safeMode === 'best_stack_forward' ? Math.max(0, sorted.length - 1) : 0;
    forfeitedBags += playerForfeited;
    const finalChips = safeMode === 'cumulative'
      ? sorted.reduce((sum, b) => sum + b.chip_count, 0)
      : best.chip_count;
    qualifiers.push({
      match_key: matchKey,
      player_name: best.player_name,
      chip_count: finalChips,
      club_arena_player_id: best.club_arena_player_id || sorted.find((b) => b.club_arena_player_id)?.club_arena_player_id || null,
      flight_labels: [...new Set(sorted.map((b) => b.flight_label).filter(Boolean))],
      bags_count: sorted.length,
      forfeited_bags: playerForfeited,
    });
  }

  qualifiers.sort((a, b) => b.chip_count - a.chip_count || a.player_name.localeCompare(b.player_name));

  return {
    qualifiers,
    errors,
    validCount: validRows.length,
    deduplicatedCount: Math.max(0, validRows.length - qualifiers.length),
    forfeitedBags,
    totalChips: qualifiers.reduce((sum, q) => sum + q.chip_count, 0),
  };
}

export default function FlightMergeModal({
  isOpen,
  onClose,
  tournamentId,
  tournament,
  entries = [],
  venueId: propVenueId,
  onMerged,
  onToast,
  write = commanderFetch,
}) {
  const [activeTab, setActiveTab] = useState('merge'); // 'merge' | 'online' | 'satellites'
  const [venueTournaments, setVenueTournaments] = useState([]);
  const [autoDiscoveredFlights, setAutoDiscoveredFlights] = useState([]);
  const [loadingTournaments, setLoadingTournaments] = useState(false);

  // ── Tab 1: Day 2 Flight Merge & Redraw ──
  const [selectedFlightIds, setSelectedFlightIds] = useState([]);
  const [mergeMode, setMergeMode] = useState('best_stack_forward'); // 'best_stack_forward' | 'cumulative'
  const [doubleBagBonus, setDoubleBagBonus] = useState('0');
  const [flightEntriesPreview, setFlightEntriesPreview] = useState([]);
  const [loadingBagPreview, setLoadingBagPreview] = useState(false);
  const [seatsPerTable, setSeatsPerTable] = useState(9);
  const [tableNumbersInput, setTableNumbersInput] = useState('');
  const [merging, setMerging] = useState(false);
  const [mergeResult, setMergeResult] = useState(null);
  const [mergeError, setMergeError] = useState('');

  // ── Tab 2: Import Club Arena Online Flight ──
  const [onlineRawInput, setOnlineRawInput] = useState('');
  const [onlineFileName, setOnlineFileName] = useState('');
  const [onlineMode, setOnlineMode] = useState('best_stack_forward'); // 'best_stack_forward' | 'cumulative'
  const [importingOnline, setImportingOnline] = useState(false);
  const [onlineResult, setOnlineResult] = useState(null);
  const [onlineError, setOnlineError] = useState('');

  // ── Tab 2: Satellite Ticket Issuance ──
  const [tickets, setTickets] = useState([]);
  const [loadingTickets, setLoadingTickets] = useState(false);
  const [selectedEntryId, setSelectedEntryId] = useState('');
  const [playerName, setPlayerName] = useState('');
  const [targetEventId, setTargetEventId] = useState('');
  const [seatValue, setSeatValue] = useState('');
  const [autoRegister, setAutoRegister] = useState(true);
  const [issuing, setIssuing] = useState(false);
  const [ticketError, setTicketError] = useState('');

  const { venueId, venueName } = useMemo(
    () => resolveVenueContext(propVenueId || tournament?.venue_id),
    [propVenueId, tournament?.venue_id]
  );

  const loadData = useCallback(
    async (signal) => {
      if (!tournamentId) return;
      const opts = signal ? { signal } : {};
      setLoadingTournaments(true);
      setLoadingTickets(true);
      try {
        const requests = [
          commanderFetch(`/api/commander/tournaments/${tournamentId}/satellite-tickets`, opts),
          commanderFetch(`/api/commander/tournaments/${tournamentId}/merge-flights`, opts).catch(() => null),
        ];
        if (venueId) {
          requests.push(
            commanderFetch(
              `/api/commander/tournaments?venue_id=${encodeURIComponent(venueId)}&limit=100`,
              opts
            )
          );
        }

        const [ticketsRes, discoveredRes, tournamentsRes] = await Promise.all(requests);
        const ticketsJson = await readJson(ticketsRes);
        if (ticketsRes.ok && ticketsJson?.success) {
          setTickets(asArray(apiData(ticketsJson).tickets));
        }

        let apiSiblings = [];
        if (discoveredRes && discoveredRes.ok) {
          const discJson = await readJson(discoveredRes);
          if (discJson?.success) {
            const dData = apiData(discJson);
            apiSiblings = asArray(
              dData.sibling_flights || dData.auto_discovered_flights || dData.source_flights || dData.flights
            ).filter((f) => f && String(f.id) !== String(tournamentId));
          }
        }

        const targetGroupId = tournament?.settings?.schedule_group_id || tournament?.schedule_group_id || null;

        if (tournamentsRes) {
          const tJson = await readJson(tournamentsRes);
          if (tournamentsRes.ok && tJson?.success) {
            // 2026-12-07 QA sweep: a finished one-day event was offered as a
            // Day 1 flight, and this Day 2's own flights were mixed in with
            // every other event. Multi-day events only, linked flights first.
            const others = asArray(apiData(tJson).tournaments).filter(
              (t) => String(t.id) !== String(tournamentId)
            );
            const multiDay = others.filter((t) => t.is_multi_day);
            const byId = new Map();
            for (const f of apiSiblings) byId.set(String(f.id), { ...f, _autoDiscovered: true });
            for (const t of multiDay) {
              const isParentLinked = String(t.parent_tournament_id || '') === String(tournamentId);
              const tGroupId = t.settings?.schedule_group_id || t.schedule_group_id || null;
              const isSameGroup = Boolean(targetGroupId && tGroupId && String(tGroupId) === String(targetGroupId));
              if (isParentLinked || isSameGroup || !t.parent_tournament_id) {
                const existing = byId.get(String(t.id));
                byId.set(String(t.id), {
                  ...t,
                  ...(existing || {}),
                  _autoDiscovered: Boolean(existing?._autoDiscovered || isParentLinked || isSameGroup),
                  _scheduleGroupId: tGroupId || existing?.schedule_group_id || null,
                });
              }
            }
            const mergedList = [...byId.values()].sort((a, b) => {
              const aAuto = a._autoDiscovered ? 0 : 1;
              const bAuto = b._autoDiscovered ? 0 : 1;
              if (aAuto !== bAuto) return aAuto - bAuto;
              return String(a.flight_label || a.name || '').localeCompare(String(b.flight_label || b.name || ''));
            });
            setVenueTournaments(mergedList);
            const siblings = mergedList.filter((f) => f._autoDiscovered);
            setAutoDiscoveredFlights(siblings);
            if (siblings.length > 0) {
              setSelectedFlightIds((prev) => (prev.length > 0 ? prev : siblings.map((s) => s.id)));
            }
          }
        } else if (apiSiblings.length > 0) {
          const tagged = apiSiblings.map((f) => ({ ...f, _autoDiscovered: true }));
          setVenueTournaments(tagged);
          setAutoDiscoveredFlights(tagged);
          setSelectedFlightIds((prev) => (prev.length > 0 ? prev : tagged.map((s) => s.id)));
        }
      } catch (err) {
        if (err?.name !== 'AbortError') {
          console.warn('[FlightMergeModal] load error:', err);
        }
      } finally {
        setLoadingTournaments(false);
        setLoadingTickets(false);
      }
    },
    [tournamentId, venueId, tournament?.schedule_group_id, tournament?.settings?.schedule_group_id]
  );

  useEffect(() => {
    if (!isOpen || !tournamentId) return;
    const controller = new AbortController();
    loadData(controller.signal);
    return () => {
      controller.abort();
    };
  }, [isOpen, tournamentId, loadData]);

  // Load survivor bags from selected flights for live Best-Stack-Forward reconciliation preview
  useEffect(() => {
    if (!isOpen || selectedFlightIds.length === 0) {
      setFlightEntriesPreview([]);
      return;
    }
    const controller = new AbortController();
    setLoadingBagPreview(true);
    (async () => {
      try {
        const flightMap = new Map(venueTournaments.map((f) => [String(f.id), f]));
        const responses = await Promise.all(
          selectedFlightIds.map((fid) =>
            commanderFetch(`/api/commander/tournaments/${fid}/entries`, { signal: controller.signal })
              .then((r) => readJson(r).then((j) => ({ fid, ok: r.ok, json: j })))
              .catch(() => ({ fid, ok: false, json: null }))
          )
        );
        if (controller.signal.aborted) return;
        const bags = [];
        for (const item of responses) {
          if (!item.ok || !item.json?.success) continue;
          const d = apiData(item.json);
          const rows = asArray(d.entries || d);
          const meta = flightMap.get(String(item.fid));
          const flightName = meta?.flight_label || meta?.name || `Flight ${String(item.fid).slice(0, 6)}`;
          for (const e of rows) {
            const st = String(e?.status || '').toLowerCase();
            // Same survivors as the server merge (merge-flights.js isSurvivingEntry).
            if (LIVE_ENTRY_STATUSES.includes(st) && Number(e?.current_chips ?? e?.chips ?? 0) > 0) {
              bags.push({ ...e, flight_label: e.flight_label || flightName });
            }
          }
        }
        setFlightEntriesPreview(bags);
      } catch {
        if (!controller.signal.aborted) setFlightEntriesPreview([]);
      } finally {
        if (!controller.signal.aborted) setLoadingBagPreview(false);
      }
    })();
    return () => controller.abort();
  }, [isOpen, selectedFlightIds, venueTournaments]);

  const bagReconciliation = useMemo(
    () =>
      reconcileMultiFlightBags(flightEntriesPreview.map(withServerMatchKey), {
        mode: mergeMode === 'cumulative' ? 'cumulative' : 'best_stack_forward',
        doubleBagBonus: Number(doubleBagBonus) || 0,
      }),
    [flightEntriesPreview, mergeMode, doubleBagBonus]
  );

  const toggleFlight = (id) => {
    setSelectedFlightIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleMergeFlights = async () => {
    if (selectedFlightIds.length === 0) {
      setMergeError('Select At Least One Source Flight To Merge.');
      return;
    }
    setMergeError('');
    setMerging(true);
    try {
      const parsedTables = tableNumbersInput
        .split(/[,\s]+/)
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isInteger(n) && n > 0);

      const res = await write(`/api/commander/tournaments/${tournamentId}/merge-flights`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source_tournament_ids: selectedFlightIds,
          mode: mergeMode === 'cumulative' ? 'cumulative' : 'best_stack_forward',
          double_bag_bonus: Math.max(0, Number(doubleBagBonus) || 0),
          seats_per_table: Number(seatsPerTable) || 9,
          table_numbers: parsedTables,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        const msg = extractErrorMessage(json, 'Flight Merge Failed. Please Try Again.');
        setMergeError(msg);
        onToast?.({ type: 'error', text: msg });
        return;
      }

      const data = apiData(json);
      setMergeResult(data);
      onToast?.({
        type: 'success',
        text: `Merged ${data.merged_count || 0} Players Across ${asArray(data.tables_used).length} Tables. Updated ${data.updated_stacks || 0} Existing Stacks.`,
      });
      if (onMerged) {
        await onMerged();
      }
    } catch (err) {
      console.warn('[FlightMergeModal] merge error:', err);
      const msg = 'Flight Merge Failed. Check Your Connection And Try Again.';
      setMergeError(msg);
      onToast?.({ type: 'error', text: msg });
    } finally {
      setMerging(false);
    }
  };

  const handlePrintMergeAssignments = () => {
    const assignments = asArray(mergeResult?.assignments);
    if (assignments.length === 0) return;
    const printed = openPrintReport({
      title: `Day 2 Seat Assignments - ${tournament?.name || 'Tournament'}`,
      subtitle: `${mergeMode === 'cumulative' ? 'Cumulative Stack' : 'Best Stack Forward'} | ${assignments.length} Players Seated`,
      venueName,
      summaryPairs: [
        { label: 'Merged Players', value: String(mergeResult?.merged_count || assignments.length) },
        { label: 'Surrendered Bags', value: String(mergeResult?.surrendered_bags || 0) },
        { label: 'Tables Used', value: asArray(mergeResult?.tables_used).join(', ') || '--' },
        { label: 'Seats Per Table', value: String(seatsPerTable) },
      ],
      sections: [
        {
          title: 'Day 2 Seat Redraw Batch',
          headers: ['Table', 'Seat', 'Player Name', 'Day 2 Chips', 'Source Flight'],
          rows: assignments.map((a) => [
            `Table ${a.table_number}`,
            `Seat ${a.seat_number}`,
            a.player_name || 'Player',
            Number(a.current_chips || 0).toLocaleString(),
            asArray(a.source_flight_names).join(', ') || '--',
          ]),
        },
      ],
      notice: 'Official Day 2 Redraw Sheet. Verify Bag Seal And Chip Count With Floor Staff Before Play.',
    });
    if (!printed) {
      onToast?.({ type: 'error', text: 'Popup Blocked. Allow Popups To Print Seat Assignments.' });
    }
  };

  const handlePickPlayerEntry = (entryId) => {
    setSelectedEntryId(entryId);
    const match = asArray(entries).find((e) => String(e.entry_id || e.id) === String(entryId));
    if (match) {
      setPlayerName(match.player_name || match.profiles?.display_name || '');
    }
  };

  const handlePickTargetEvent = (evId) => {
    setTargetEventId(evId);
    const match = venueTournaments.find((t) => String(t.id) === String(evId));
    if (match && match.buyin_amount != null) {
      setSeatValue(String(match.buyin_amount));
    }
  };

  const handleIssueTicket = async (e) => {
    e.preventDefault();
    const trimmedName = playerName.trim();
    if (!trimmedName) {
      setTicketError('Player Name Is Required.');
      return;
    }
    setTicketError('');
    setIssuing(true);
    try {
      const matchedEntry = asArray(entries).find(
        (item) => String(item.entry_id || item.id) === String(selectedEntryId)
      );
      const selectedTarget = venueTournaments.find((t) => String(t.id) === String(targetEventId));

      const res = await write(
        `/api/commander/tournaments/${tournamentId}/satellite-tickets`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            player_name: trimmedName,
            player_id: matchedEntry?.player_id || null,
            target_tournament_id: targetEventId || null,
            target_tournament_name: selectedTarget?.name || undefined,
            buyin_value: seatValue !== '' ? Number(seatValue) : undefined,
            auto_register: Boolean(autoRegister && targetEventId),
          }),
        }
      );

      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        const msg = extractErrorMessage(json, 'Could Not Issue Satellite Voucher.');
        setTicketError(msg);
        onToast?.({ type: 'error', text: msg });
        return;
      }

      const data = apiData(json);
      if (data.ticket) {
        setTickets((prev) => [...prev, data.ticket]);
      }
      setSelectedEntryId('');
      setPlayerName('');
      onToast?.({
        type: 'success',
        text: data.auto_registered
          ? `Voucher ${data.ticket?.voucher_code || ''} Issued And Player Auto-Registered.`
          : `Voucher ${data.ticket?.voucher_code || ''} Issued Successfully.`,
      });
    } catch (err) {
      console.warn('[FlightMergeModal] issue ticket error:', err);
      const msg = 'Could Not Issue Satellite Voucher. Check Your Connection.';
      setTicketError(msg);
      onToast?.({ type: 'error', text: msg });
    } finally {
      setIssuing(false);
    }
  };

  const handlePrintVoucher = (ticket) => {
    if (!ticket) return;
    const printed = openPrintReport({
      title: `Satellite Seat Voucher - ${ticket.voucher_code}`,
      subtitle: `Issued From ${tournament?.name || 'Satellite Event'}`,
      venueName,
      summaryPairs: [
        { label: 'Voucher Code', value: ticket.voucher_code || '--' },
        { label: 'Player', value: ticket.player_name || 'Player' },
        { label: 'Seat Value', value: formatMoney(ticket.buyin_value) },
        { label: 'Status', value: ticket.status === 'redeemed' ? 'Redeemed' : 'Issued' },
      ],
      sections: [
        {
          title: 'Voucher Details',
          headers: ['Field', 'Value'],
          rows: [
            ['Target Main Event', ticket.target_tournament_name || 'Main Event'],
            ['Voucher Code', ticket.voucher_code || '--'],
            ['Player Name', ticket.player_name || 'Player'],
            ['Buy-In Value', formatMoney(ticket.buyin_value)],
            ['Issued By', ticket.issued_by || 'Manager'],
            ['Issued At', formatIssuedTime(ticket.issued_at)],
            ['Status', ticket.status === 'redeemed' ? 'Redeemed (Registered)' : 'Issued (Valid For Redemption)'],
          ],
        },
      ],
      notice: 'Present This Voucher With Photo ID At The Tournament Registration Cage To Claim Your Seat.',
    });
    if (!printed) {
      onToast?.({ type: 'error', text: 'Popup Blocked. Allow Popups To Print This Voucher.' });
    }
  };

  const parsedOnlineInput = useMemo(
    () => parseOnlineQualifierText(onlineRawInput),
    [onlineRawInput]
  );
  const onlinePreview = useMemo(
    () => previewOnlineQualifiers(parsedOnlineInput.rows, onlineMode),
    [parsedOnlineInput.rows, onlineMode]
  );

  const handleOnlineFileUpload = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setOnlineFileName(file.name);
    setOnlineError('');
    setOnlineResult(null);
    const reader = new FileReader();
    reader.onload = () => {
      setOnlineRawInput(typeof reader.result === 'string' ? reader.result : '');
    };
    reader.onerror = () => {
      setOnlineError('Could Not Read Selected File.');
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleImportOnlineFlight = async () => {
    if (parsedOnlineInput.parseError) {
      setOnlineError(parsedOnlineInput.parseError);
      return;
    }
    if (parsedOnlineInput.rows.length === 0) {
      setOnlineError('Paste Or Upload Club Arena Day 1 Qualifier CSV Or JSON First.');
      return;
    }
    if (onlinePreview.errors.length > 0) {
      setOnlineError(onlinePreview.errors[0].message);
      return;
    }
    setOnlineError('');
    setImportingOnline(true);
    try {
      const parsedTables = tableNumbersInput
        .split(/[,\s]+/)
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isInteger(n) && n > 0);

      const res = await write(`/api/commander/tournaments/${tournamentId}/merge-flights`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'import_online_flight',
          mode: onlineMode,
          online_qualifiers: parsedOnlineInput.rows,
          seats_per_table: Number(seatsPerTable) || 9,
          table_numbers: parsedTables,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        const msg = extractErrorMessage(json, 'Online Flight Import Failed. Please Try Again.');
        setOnlineError(msg);
        onToast?.({ type: 'error', text: msg });
        return;
      }

      const data = apiData(json);
      setOnlineResult(data);
      onToast?.({
        type: 'success',
        text: `Imported ${data.imported_count || 0} Online Qualifiers (${Number(data.total_chips_imported || 0).toLocaleString()} Chips).`,
      });
      if (onMerged) {
        await onMerged();
      }
    } catch (err) {
      console.warn('[FlightMergeModal] online flight import error:', err);
      const msg = 'Online Flight Import Failed. Check Your Connection And Try Again.';
      setOnlineError(msg);
      onToast?.({ type: 'error', text: msg });
    } finally {
      setImportingOnline(false);
    }
  };

  const handlePrintOnlineAssignments = () => {
    const importedAssignments = asArray(onlineResult?.assignments);
    if (importedAssignments.length === 0) return;
    const printed = openPrintReport({
      title: `Club Arena Online Qualifiers Day 2 Seating - ${tournament?.name || 'Tournament'}`,
      subtitle: `${onlineMode === 'cumulative' ? 'Cumulative Stacks' : 'Best Stack Forward'} | ${importedAssignments.length} Online Qualifiers Seated`,
      venueName,
      summaryPairs: [
        { label: 'Imported Qualifiers', value: String(onlineResult?.imported_count || importedAssignments.length) },
        { label: 'Forfeited Bags', value: String(onlineResult?.forfeited_bags || 0) },
        { label: 'Total Chips Imported', value: Number(onlineResult?.total_chips_imported || 0).toLocaleString() },
        { label: 'Tables Used', value: asArray(onlineResult?.tables_used).join(', ') || '--' },
      ],
      sections: [
        {
          title: 'Day 2 Hybrid Online-To-Live Seat Assignments',
          headers: ['Table', 'Seat', 'Player Name', 'Day 2 Chips', 'Online Flight'],
          rows: importedAssignments.map((a) => [
            `Table ${a.table_number}`,
            `Seat ${a.seat_number}`,
            a.player_name || 'Player',
            Number(a.current_chips || 0).toLocaleString(),
            asArray(a.flight_labels).join(', ') || a.flight_label || 'Online Day 1',
          ]),
        },
      ],
      notice: 'Hybrid Online-To-Live Club Arena Day 2 Redraw Sheet. Verify Photo ID At Check-In.',
    });
    if (!printed) {
      onToast?.({ type: 'error', text: 'Popup Blocked. Allow Popups To Print Seat Assignments.' });
    }
  };

  if (!isOpen) return null;

  const assignments = asArray(mergeResult?.assignments);
  const playerOptions = asArray(entries).filter((e) => e && e.status !== 'cancelled');

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Flights And Satellites"
      onClick={onClose}
    >
      <div
        className="bg-[#0A1829] border border-[#445E77] rounded-2xl w-full max-w-2xl max-h-[90vh] overflow-hidden flex flex-col text-[#F2F7FF]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-[#445E77] flex items-center justify-between gap-3 bg-[#040D18]">
          <div className="min-w-0">
            <h2 className="text-lg font-bold text-[#F2F7FF] truncate">
              Flights &amp; Satellites
            </h2>
            <p className="text-xs text-[#9FB3C8] truncate">
              {tournament?.name || 'Tournament Operations'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Flights And Satellites"
            className="w-10 h-10 rounded-xl bg-[#132A42] border border-[#2A4560] flex items-center justify-center text-[#F2F7FF] active:bg-[#2A4560] flex-shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tabs */}
        <div className="px-5 pt-3 pb-2 border-b border-[#2A4560] bg-[#040D18] flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setActiveTab('merge')}
            className={`flex-1 min-w-[160px] min-h-[44px] px-3 py-2 rounded-xl text-xs font-bold flex items-center justify-center gap-2 border transition-colors ${
              activeTab === 'merge'
                ? 'bg-[#0C55C0] border-[#1054AE] text-[#F2F7FF]'
                : 'bg-[#0A1829] border-[#2A4560] text-[#BDD0E2] active:bg-[#132A42]'
            }`}
          >
            <GitMerge className="w-4 h-4" /> Day 2 Flight Merge
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('online')}
            className={`flex-1 min-w-[180px] min-h-[44px] px-3 py-2 rounded-xl text-xs font-bold flex items-center justify-center gap-2 border transition-colors ${
              activeTab === 'online'
                ? 'bg-[#0C55C0] border-[#1054AE] text-[#F2F7FF]'
                : 'bg-[#0A1829] border-[#2A4560] text-[#BDD0E2] active:bg-[#132A42]'
            }`}
          >
            <Globe className="w-4 h-4" /> Import Club Arena Online Flight
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('satellites')}
            className={`flex-1 min-w-[160px] min-h-[44px] px-3 py-2 rounded-xl text-xs font-bold flex items-center justify-center gap-2 border transition-colors ${
              activeTab === 'satellites'
                ? 'bg-[#0C55C0] border-[#1054AE] text-[#F2F7FF]'
                : 'bg-[#0A1829] border-[#2A4560] text-[#BDD0E2] active:bg-[#132A42]'
            }`}
          >
            <Ticket className="w-4 h-4" /> Satellite Tickets
            {tickets.length > 0 && (
              <span className="px-1.5 py-0.5 rounded-md bg-[#1054AE]/20 text-[#F2F7FF] text-xs font-bold">
                {tickets.length}
              </span>
            )}
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {activeTab === 'merge' ? (
            <>
              {/* Auto-Discovered Sibling Flights Banner */}
              {autoDiscoveredFlights.length > 0 && (
                <div className="p-3 rounded-xl bg-[#1054AE]/15 border border-[#1054AE]/50 flex items-center justify-between gap-2 flex-wrap">
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-white uppercase tracking-wider">
                      {autoDiscoveredFlights.length} Sibling {autoDiscoveredFlights.length === 1 ? 'Flight' : 'Flights'} Auto-Discovered (Ready For Best-Stack-Forward Merge)
                    </p>
                    <p className="text-[11px] text-[#A9BDD1] mt-0.5 truncate">
                      {autoDiscoveredFlights.map((f) => f.flight_label || f.name).join(' · ')}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelectedFlightIds(autoDiscoveredFlights.map((f) => f.id))}
                    className="px-2.5 py-1.5 rounded-lg bg-[#1054AE] text-white text-xs font-semibold flex-shrink-0"
                  >
                    Select All Siblings
                  </button>
                </div>
              )}

              {/* Source Flights Picker */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <label className="text-xs font-bold uppercase tracking-wider text-[#A9BDD1]">
                    Select Source Day 1 Flights
                  </label>
                  <span className="text-xs text-[#F2F7FF] font-semibold">
                    {selectedFlightIds.length} Selected
                  </span>
                </div>
                {loadingTournaments ? (
                  <div className="py-6 flex items-center justify-center gap-2 text-xs text-[#9FB3C8]">
                    <Loader2 className="w-4 h-4 animate-spin text-[#F2F7FF]" /> Loading Venue Flights...
                  </div>
                ) : venueTournaments.length === 0 ? (
                  <div className="p-4 rounded-xl bg-[#0D192E] border border-[#1E3A5F] text-xs text-[#9FB3C8] text-center">
                    No Other Venue Tournaments Available To Merge.
                  </div>
                ) : (
                  <div className="max-h-52 overflow-y-auto space-y-1.5 pr-1">
                    {venueTournaments.map((flight) => {
                      const checked = selectedFlightIds.includes(flight.id);
                      const groupId = flight._scheduleGroupId || flight.settings?.schedule_group_id || flight.schedule_group_id;
                      return (
                        <button
                          key={flight.id}
                          type="button"
                          onClick={() => toggleFlight(flight.id)}
                          className={`w-full px-3 py-2.5 rounded-xl border text-left flex items-center gap-3 transition-colors ${
                            checked
                              ? 'bg-[#0C55C0]/20 border-[#1054AE] text-[#F2F7FF]'
                              : 'bg-[#0D192E] border-[#1E3A5F] text-[#A9BDD1] active:bg-[#0D192E]'
                          }`}
                        >
                          <span
                            className={`w-5 h-5 rounded-md border flex items-center justify-center flex-shrink-0 ${
                              checked
                                ? 'bg-[#1054AE] border-[#1054AE] text-[#F2F7FF]'
                                : 'bg-[#0A1829] border-[#445E77]'
                            }`}
                          >
                            {checked && <Check className="w-3.5 h-3.5" />}
                          </span>
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <p className="text-sm font-semibold text-[#F2F7FF] truncate">
                                {flight.name}
                              </p>
                              {flight.flight_label && (
                                <span className="px-1.5 py-0.5 rounded bg-[#1054AE]/25 text-[10px] font-bold text-[#F2F7FF]">
                                  {flight.flight_label}
                                </span>
                              )}
                              {flight._autoDiscovered && (
                                <span className="px-1.5 py-0.5 rounded bg-[#0D192E] border border-[#1054AE]/40 text-[10px] font-semibold text-[#F2F7FF]">
                                  Sibling Flight
                                </span>
                              )}
                              {groupId && (
                                <span className="px-1.5 py-0.5 rounded bg-[#0A1829] border border-[#1E3A5F] text-[10px] font-mono text-[#9FB3C8]">
                                  Group {String(groupId).slice(0, 8)}
                                </span>
                              )}
                            </div>
                            <p className="text-xs text-[#9FB3C8] mt-0.5">
                              {Number(flight.current_entries ?? 0).toLocaleString()} {Number(flight.current_entries ?? 0) === 1 ? 'Entry' : 'Entries'} · {formatMoney(flight.buyin_amount)}{String(flight.parent_tournament_id || '') === String(tournamentId) ? ' · Linked Flight' : ''}
                            </p>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Merge Mode Selector */}
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-[#BDD0E2] mb-2">
                  Multi-Bag Rule
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setMergeMode('best_stack_forward')}
                    className={`p-3 rounded-xl border text-left transition-colors ${
                      mergeMode !== 'cumulative'
                        ? 'bg-[#0C55C0]/25 border-[#1054AE] text-[#F2F7FF]'
                        : 'bg-[#040D18] border-[#2A4560] text-[#BDD0E2]'
                    }`}
                  >
                    <p className="text-sm font-bold text-[#F2F7FF]">Best Stack Forward</p>
                    <p className="text-xs text-[#9FB3C8] mt-0.5">
                      Keeps Highest Bag And Surrenders Smaller Bags
                    </p>
                  </button>
                  <button
                    type="button"
                    onClick={() => setMergeMode('cumulative')}
                    className={`p-3 rounded-xl border text-left transition-colors ${
                      mergeMode === 'cumulative'
                        ? 'bg-[#0C55C0]/25 border-[#1054AE] text-[#F2F7FF]'
                        : 'bg-[#040D18] border-[#2A4560] text-[#BDD0E2]'
                    }`}
                  >
                    <p className="text-sm font-bold text-[#F2F7FF]">Cumulative Stack</p>
                    <p className="text-xs text-[#9FB3C8] mt-0.5">
                      Combines Chip Stacks Across All Qualified Flights
                    </p>
                  </button>
                </div>
              </div>

              {/* Best-Stack-Forward Multi-Bag Detection & Double-Bag Bonus */}
              <div className="p-3.5 rounded-xl bg-[#0D192E] border border-[#1E3A5F] space-y-3">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div>
                    <p className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
                      Best-Stack-Forward Multi-Bag Detection
                    </p>
                    <p className="text-[11px] text-[#A9BDD1]">
                      {loadingBagPreview
                        ? 'Scanning Selected Flight Bags...'
                        : `${bagReconciliation.totalInputBags} Bags Scanned · ${bagReconciliation.advancingCount} Advancing · ${bagReconciliation.multiBagPlayers.length} Multi-Bag Player${bagReconciliation.multiBagPlayers.length === 1 ? '' : 's'}`}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <label htmlFor="double-bag-bonus-input" className="text-[11px] font-semibold uppercase text-[#A9BDD1]">
                      Double-Bag Bonus ($)
                    </label>
                    <input
                      id="double-bag-bonus-input"
                      type="number"
                      min="0"
                      value={doubleBagBonus}
                      onChange={(e) => setDoubleBagBonus(e.target.value)}
                      className="w-24 px-2 py-1.5 rounded-lg bg-[#0A1829] border border-[#1E3A5F] text-xs text-[#F2F7FF] text-right"
                    />
                  </div>
                </div>

                {bagReconciliation.totalInputBags > 0 && (
                  <div className="grid grid-cols-3 gap-2 text-center">
                    <div className="p-2 rounded-lg bg-[#0A1829] border border-[#1E3A5F]">
                      <div className="text-[10px] uppercase text-[#A9BDD1]">Advancing Chips</div>
                      <div className="text-xs font-bold text-[#F2F7FF]">{bagReconciliation.totalChipsAdvancing.toLocaleString()}</div>
                    </div>
                    <div className="p-2 rounded-lg bg-[#0A1829] border border-[#1E3A5F]">
                      <div className="text-[10px] uppercase text-[#A9BDD1]">Surrendered Chips</div>
                      <div className="text-xs font-bold" style={{ color: bagReconciliation.totalChipsRemovedFromSurrender > 0 ? '#EF4444' : '#A9BDD1' }}>
                        {bagReconciliation.totalChipsRemovedFromSurrender.toLocaleString()} ({bagReconciliation.surrenderedCount})
                      </div>
                    </div>
                    <div className="p-2 rounded-lg bg-[#0A1829] border border-[#1E3A5F]">
                      <div className="text-[10px] uppercase text-[#A9BDD1]">Bonus Payouts</div>
                      <div className="text-xs font-bold text-[#F2F7FF]">
                        {formatMoney(bagReconciliation.totalDoubleBagBonuses)}
                      </div>
                    </div>
                  </div>
                )}

                {bagReconciliation.multiBagPlayers.length > 0 && (
                  <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                    {bagReconciliation.multiBagPlayers.map((mp) => (
                      <div
                        key={mp.identity_key}
                        className="p-2 rounded-lg bg-[#0A1829] border border-[#1054AE] flex items-center justify-between gap-2 text-xs"
                      >
                        <div className="min-w-0">
                          <span className="font-bold text-[#F2F7FF]">{mp.player_name}</span>
                          <span className="ml-2 px-1.5 py-0.5 rounded bg-[#1054AE] text-[10px] font-bold text-[#F2F7FF]">
                            {mp.bag_count} Bags
                          </span>
                          <div className="text-[11px] text-[#A9BDD1] mt-0.5">
                            Kept: <strong className="text-[#F2F7FF]">{mp.kept_chips.toLocaleString()}</strong>
                            {mp.kept_flight ? ` (${mp.kept_flight})` : ''}
                            {mp.surrendered_chips > 0 && (
                              <> · Surrendered: <strong className="text-[#EF4444]">{mp.surrendered_chips.toLocaleString()}</strong></>
                            )}
                          </div>
                        </div>
                        {mp.bonus_owed > 0 && (
                          <span className="px-2 py-0.5 rounded bg-[#132240] border border-[#F2F7FF] text-[#F2F7FF] font-bold flex-shrink-0">
                            +{formatMoney(mp.bonus_owed)} Bonus
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Table Configuration */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold uppercase tracking-wider text-[#BDD0E2] mb-1.5">
                    Seats Per Table
                  </label>
                  <select
                    value={seatsPerTable}
                    onChange={(e) => setSeatsPerTable(Number(e.target.value))}
                    aria-label="Seats Per Table"
                    className="w-full h-11 px-3 rounded-xl bg-[#040D18] border border-[#445E77] text-sm text-[#F2F7FF] focus:border-[#1054AE] focus:outline-none"
                  >
                    {[6, 7, 8, 9, 10].map((n) => (
                      <option key={n} value={n}>
                        {n}-Handed
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-bold uppercase tracking-wider text-[#BDD0E2] mb-1.5">
                    Table Numbers (Optional)
                  </label>
                  <input
                    type="text"
                    value={tableNumbersInput}
                    onChange={(e) => setTableNumbersInput(e.target.value)}
                    placeholder="Available Room Tables"
                    aria-label="Table Numbers"
                    className="w-full h-11 px-3 rounded-xl bg-[#040D18] border border-[#445E77] text-sm text-[#F2F7FF] placeholder-[#9FB3C8] focus:border-[#1054AE] focus:outline-none"
                  />
                </div>
              </div>

              {mergeError && (
                <div className="p-3 rounded-xl bg-[#EF4444]/15 border border-[#EF4444]/40 flex items-center gap-2 text-xs text-[#EF4444] font-semibold">
                  <AlertTriangle className="w-4 h-4 flex-shrink-0" />
                  <span>{mergeError}</span>
                </div>
              )}

              <button
                type="button"
                onClick={handleMergeFlights}
                disabled={merging || selectedFlightIds.length === 0}
                className="w-full min-h-[48px] px-4 py-3 rounded-xl bg-[#0C55C0] border border-[#1054AE] text-[#F2F7FF] text-sm font-bold flex items-center justify-center gap-2 active:bg-[#1054AE] disabled:opacity-50"
              >
                {merging ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" /> Merging Flights &amp; Drawing Seats...
                  </>
                ) : (
                  <>
                    <Shuffle className="w-4 h-4 text-[#F2F7FF]" /> Merge Flights &amp; Redraw Seats
                  </>
                )}
              </button>

              {/* Merge Result Table */}
              {mergeResult && (
                <div className="rounded-xl border border-[#1054AE]/40 bg-[#040D18] overflow-hidden">
                  <div className="px-4 py-3 border-b border-[#2A4560] flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-2">
                      <CheckCircle2 className="w-4 h-4 text-[#F2F7FF]" />
                      <span className="text-sm font-bold text-[#F2F7FF]">
                        Day 2 Redraw Complete ({mergeResult.merged_count || 0} Seated, {mergeResult.updated_stacks || 0} Stacks Updated)
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={handlePrintMergeAssignments}
                      disabled={assignments.length === 0}
                      className="min-h-[38px] px-3 py-1.5 rounded-lg bg-[#0C55C0] text-[#F2F7FF] text-xs font-bold flex items-center gap-1.5 active:opacity-90 disabled:opacity-50"
                    >
                      <Printer className="w-4 h-4" /> Print Seat Assignments
                    </button>
                  </div>

                  <div className="grid grid-cols-3 gap-2 p-3 border-b border-[#2A4560] text-center">
                    <div className="p-2 rounded-lg bg-[#0A1829] border border-[#2A4560]">
                      <p className="text-xs text-[#9FB3C8]">Merged Players</p>
                      <p className="text-base font-bold text-[#F2F7FF]">
                        {mergeResult.merged_count || 0}
                      </p>
                    </div>
                    <div className="p-2 rounded-lg bg-[#0A1829] border border-[#2A4560]">
                      <p className="text-xs text-[#9FB3C8]">Surrendered Bags</p>
                      <p className="text-base font-bold text-[#F2F7FF]">
                        {mergeResult.surrendered_bags || 0}
                      </p>
                    </div>
                    <div className="p-2 rounded-lg bg-[#0A1829] border border-[#2A4560]">
                      <p className="text-xs text-[#9FB3C8]">Tables Used</p>
                      <p className="text-base font-bold text-[#F2F7FF]">
                        {asArray(mergeResult.tables_used).length}
                      </p>
                    </div>
                  </div>

                  {assignments.length > 0 ? (
                    <div className="max-h-56 overflow-y-auto">
                      <table className="w-full text-xs">
                        <thead className="bg-[#132A42] text-[#BDD0E2] sticky top-0">
                          <tr>
                            <th className="px-3 py-2 text-left">Table</th>
                            <th className="px-3 py-2 text-left">Seat</th>
                            <th className="px-3 py-2 text-left">Player</th>
                            <th className="px-3 py-2 text-right">Chips</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#2A4560]">
                          {assignments.map((a, idx) => (
                            <tr key={a.entry_id || `${a.table_number}-${a.seat_number}-${idx}`}>
                              <td className="px-3 py-2 font-mono font-bold text-[#F2F7FF]">
                                T{a.table_number}
                              </td>
                              <td className="px-3 py-2 font-mono text-[#BDD0E2]">
                                S{a.seat_number}
                              </td>
                              <td className="px-3 py-2 font-semibold text-[#F2F7FF]">
                                {a.player_name}
                              </td>
                              <td className="px-3 py-2 text-right font-mono font-bold text-[#F2F7FF]">
                                {Number(a.current_chips || 0).toLocaleString()}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <p className="px-4 py-4 text-xs text-[#9FB3C8] text-center">
                      All Selected Survivors Are Already Seated In This Event.
                    </p>
                  )}
                </div>
              )}
            </>
          ) : activeTab === 'online' ? (
            <>
              {/* Hybrid Online-To-Live Club Arena Flight Import */}
              <div className="p-3.5 rounded-xl bg-[#040D18] border border-[#2A4560] space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold text-[#F2F7FF]">
                      Import Club Arena Online Day 1 Qualifiers
                    </h3>
                    <p className="text-xs text-[#9FB3C8] mt-0.5">
                      Paste Or Upload Club Arena Day 1 Qualifier CSV Or JSON To Deduplicate Stacks And Seat Players Into Live Day 2.
                    </p>
                  </div>
                  <label className="min-h-[40px] px-3 py-2 rounded-xl bg-[#132A42] border border-[#445E77] hover:border-[#1054AE] text-[#F2F7FF] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer shrink-0">
                    <Upload className="w-4 h-4" />
                    Upload CSV / JSON
                    <input
                      type="file"
                      accept=".csv,.json,text/csv,application/json"
                      onChange={handleOnlineFileUpload}
                      className="hidden"
                    />
                  </label>
                </div>

                {onlineFileName && (
                  <p className="text-xs text-[#F2F7FF] font-semibold">
                    Loaded File: {onlineFileName}
                  </p>
                )}

                <div>
                  <label className="block text-xs font-bold uppercase tracking-wider text-[#BDD0E2] mb-1.5">
                    Club Arena Qualifier CSV Or JSON Data
                  </label>
                  <textarea
                    rows={5}
                    value={onlineRawInput}
                    onChange={(e) => {
                      setOnlineRawInput(e.target.value);
                      setOnlineError('');
                      setOnlineResult(null);
                    }}
                    placeholder={'player_name,chip_count,club_arena_player_id,flight_label,email\nAlex Rivera,185000,CA-1042,Online Day 1A,alex@example.com\nAlex Rivera,240000,CA-1042,Online Day 1B,alex@example.com'}
                    aria-label="Club Arena Online Qualifier Data"
                    className="w-full p-3 rounded-xl bg-[#0A1829] border border-[#445E77] text-xs font-mono text-[#F2F7FF] placeholder-[#7F97B0] focus:border-[#1054AE] focus:outline-none"
                  />
                </div>

                {/* Multi-Flight Rule Toggle */}
                <div>
                  <label className="block text-xs font-bold uppercase tracking-wider text-[#BDD0E2] mb-2">
                    Multi-Flight Stack Rule
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setOnlineMode('best_stack_forward')}
                      className={`p-3 rounded-xl border text-left transition-colors ${
                        onlineMode === 'best_stack_forward'
                          ? 'bg-[#0C55C0]/25 border-[#1054AE] text-[#F2F7FF]'
                          : 'bg-[#0A1829] border-[#2A4560] text-[#BDD0E2]'
                      }`}
                    >
                      <p className="text-sm font-bold text-[#F2F7FF]">Best Stack Forward</p>
                      <p className="text-xs text-[#9FB3C8] mt-0.5">
                        Keeps Largest Online Bag And Marks Smaller Bags Forfeited
                      </p>
                    </button>
                    <button
                      type="button"
                      onClick={() => setOnlineMode('cumulative')}
                      className={`p-3 rounded-xl border text-left transition-colors ${
                        onlineMode === 'cumulative'
                          ? 'bg-[#0C55C0]/25 border-[#1054AE] text-[#F2F7FF]'
                          : 'bg-[#0A1829] border-[#2A4560] text-[#BDD0E2]'
                      }`}
                    >
                      <p className="text-sm font-bold text-[#F2F7FF]">Cumulative Stacks</p>
                      <p className="text-xs text-[#9FB3C8] mt-0.5">
                        Combines All Qualified Club Arena Day 1 Bags Together
                      </p>
                    </button>
                  </div>
                </div>

                {/* Day 2 Table Config */}
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-bold uppercase tracking-wider text-[#BDD0E2] mb-1.5">
                      Seats Per Table
                    </label>
                    <select
                      value={seatsPerTable}
                      onChange={(e) => setSeatsPerTable(Number(e.target.value))}
                      aria-label="Online Import Seats Per Table"
                      className="w-full h-11 px-3 rounded-xl bg-[#0A1829] border border-[#445E77] text-sm text-[#F2F7FF] focus:border-[#1054AE] focus:outline-none"
                    >
                      {[6, 7, 8, 9, 10].map((n) => (
                        <option key={n} value={n}>
                          {n}-Handed
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-bold uppercase tracking-wider text-[#BDD0E2] mb-1.5">
                      Table Numbers (Optional)
                    </label>
                    <input
                      type="text"
                      value={tableNumbersInput}
                      onChange={(e) => setTableNumbersInput(e.target.value)}
                      placeholder="Available Room Tables"
                      aria-label="Online Import Table Numbers"
                      className="w-full h-11 px-3 rounded-xl bg-[#0A1829] border border-[#445E77] text-sm text-[#F2F7FF] placeholder-[#9FB3C8] focus:border-[#1054AE] focus:outline-none"
                    />
                  </div>
                </div>
              </div>

              {/* Parse / Validation Errors */}
              {(parsedOnlineInput.parseError || onlinePreview.errors.length > 0 || onlineError) && (
                <div className="p-3 rounded-xl bg-[#2A0A0A] border border-[#DC2626]/60 space-y-1 text-xs text-[#F2F7FF]">
                  <div className="flex items-center gap-2 font-bold text-[#F2F7FF]">
                    <AlertTriangle className="w-4 h-4 text-[#DC2626] flex-shrink-0" />
                    <span>
                      {onlineError || parsedOnlineInput.parseError || `${onlinePreview.errors.length} Row Validation Error(s)`}
                    </span>
                  </div>
                  {onlinePreview.errors.slice(0, 4).map((err) => (
                    <p key={`${err.row}-${err.message}`} className="text-[#BDD0E2] pl-6">
                      {err.message}
                    </p>
                  ))}
                </div>
              )}

              {/* Live Deduplicated Preview */}
              {onlinePreview.qualifiers.length > 0 && (
                <div className="rounded-xl border border-[#1054AE]/50 bg-[#040D18] overflow-hidden">
                  <div className="px-4 py-2.5 bg-[#0A1829] border-b border-[#2A4560] flex items-center justify-between gap-2">
                    <span className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
                      Deduplicated Day 2 Preview
                    </span>
                    <span className="text-xs font-semibold text-[#F2F7FF]">
                      {onlinePreview.qualifiers.length} Players · {onlinePreview.totalChips.toLocaleString()} Total Chips
                    </span>
                  </div>

                  <div className="grid grid-cols-4 gap-2 p-3 border-b border-[#2A4560] text-center">
                    <div className="p-2 rounded-lg bg-[#0A1829] border border-[#2A4560]">
                      <p className="text-[11px] text-[#9FB3C8]">Qualifiers</p>
                      <p className="text-sm font-bold text-[#F2F7FF]">{onlinePreview.qualifiers.length}</p>
                    </div>
                    <div className="p-2 rounded-lg bg-[#0A1829] border border-[#2A4560]">
                      <p className="text-[11px] text-[#9FB3C8]">Deduplicated</p>
                      <p className="text-sm font-bold text-[#F2F7FF]">{onlinePreview.deduplicatedCount}</p>
                    </div>
                    <div className="p-2 rounded-lg bg-[#0A1829] border border-[#2A4560]">
                      <p className="text-[11px] text-[#9FB3C8]">Forfeited Bags</p>
                      <p className="text-sm font-bold text-[#F2F7FF]">{onlinePreview.forfeitedBags}</p>
                    </div>
                    <div className="p-2 rounded-lg bg-[#0A1829] border border-[#2A4560]">
                      <p className="text-[11px] text-[#9FB3C8]">Total Chips</p>
                      <p className="text-sm font-bold text-[#F2F7FF]">
                        {onlinePreview.totalChips.toLocaleString()}
                      </p>
                    </div>
                  </div>

                  <div className="max-h-48 overflow-y-auto">
                    <table className="w-full text-xs">
                      <thead className="bg-[#132A42] text-[#BDD0E2] sticky top-0">
                        <tr>
                          <th className="px-3 py-2 text-left">Player Name</th>
                          <th className="px-3 py-2 text-left">Online Flight(s)</th>
                          <th className="px-3 py-2 text-center">Bags</th>
                          <th className="px-3 py-2 text-right">Day 2 Stack</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#2A4560]">
                        {onlinePreview.qualifiers.map((q) => (
                          <tr key={q.match_key}>
                            <td className="px-3 py-2 font-semibold text-[#F2F7FF]">
                              {q.player_name}
                              {q.club_arena_player_id ? (
                                <span className="ml-1.5 text-[10px] font-mono text-[#9FB3C8]">
                                  ({q.club_arena_player_id})
                                </span>
                              ) : null}
                            </td>
                            <td className="px-3 py-2 text-[#BDD0E2]">
                              {q.flight_labels.join(', ')}
                            </td>
                            <td className="px-3 py-2 text-center font-mono text-[#F2F7FF]">
                              {q.bags_count}
                              {q.forfeited_bags > 0 ? ` (-${q.forfeited_bags})` : ''}
                            </td>
                            <td className="px-3 py-2 text-right font-mono font-bold text-[#F2F7FF]">
                              {q.chip_count.toLocaleString()}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              <button
                type="button"
                onClick={handleImportOnlineFlight}
                disabled={
                  importingOnline ||
                  onlinePreview.qualifiers.length === 0 ||
                  onlinePreview.errors.length > 0 ||
                  Boolean(parsedOnlineInput.parseError)
                }
                className="w-full min-h-[48px] px-4 py-3 rounded-xl bg-[#0C55C0] border border-[#1054AE] text-[#F2F7FF] text-sm font-bold flex items-center justify-center gap-2 active:bg-[#1054AE] disabled:opacity-50"
              >
                {importingOnline ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" /> Importing Online Qualifiers Into Day 2...
                  </>
                ) : (
                  <>
                    <Globe className="w-4 h-4 text-[#F2F7FF]" /> Import Online Flight Into Day 2
                  </>
                )}
              </button>

              {/* Import Result Summary */}
              {onlineResult && (
                <div className="rounded-xl border border-[#1054AE]/60 bg-[#040D18] overflow-hidden">
                  <div className="px-4 py-3 border-b border-[#2A4560] flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-2">
                      <CheckCircle2 className="w-4 h-4 text-[#F2F7FF]" />
                      <span className="text-sm font-bold text-[#F2F7FF]">
                        Online Flight Imported ({onlineResult.imported_count || 0} Seated)
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={handlePrintOnlineAssignments}
                      disabled={asArray(onlineResult.assignments).length === 0}
                      className="min-h-[38px] px-3 py-1.5 rounded-lg bg-[#0C55C0] text-[#FFFFFF] text-xs font-bold flex items-center gap-1.5 active:opacity-90 disabled:opacity-50"
                    >
                      <Printer className="w-4 h-4" /> Print Seat Assignments
                    </button>
                  </div>
                  <div className="grid grid-cols-4 gap-2 p-3 text-center">
                    <div className="p-2 rounded-lg bg-[#0A1829] border border-[#2A4560]">
                      <p className="text-[11px] text-[#9FB3C8]">Imported</p>
                      <p className="text-sm font-bold text-[#F2F7FF]">{onlineResult.imported_count || 0}</p>
                    </div>
                    <div className="p-2 rounded-lg bg-[#0A1829] border border-[#2A4560]">
                      <p className="text-[11px] text-[#9FB3C8]">Deduplicated</p>
                      <p className="text-sm font-bold text-[#F2F7FF]">{onlineResult.deduplicated_count || 0}</p>
                    </div>
                    <div className="p-2 rounded-lg bg-[#0A1829] border border-[#2A4560]">
                      <p className="text-[11px] text-[#9FB3C8]">Forfeited Bags</p>
                      <p className="text-sm font-bold text-[#F2F7FF]">{onlineResult.forfeited_bags || 0}</p>
                    </div>
                    <div className="p-2 rounded-lg bg-[#0A1829] border border-[#2A4560]">
                      <p className="text-[11px] text-[#9FB3C8]">Chips Imported</p>
                      <p className="text-sm font-bold text-[#F2F7FF]">
                        {Number(onlineResult.total_chips_imported || 0).toLocaleString()}
                      </p>
                    </div>
                  </div>
                </div>
              )}
            </>
          ) : (
            <>
              {/* Satellite Ticket Issuance Form */}
              <form onSubmit={handleIssueTicket} className="space-y-3 bg-[#040D18] border border-[#2A4560] rounded-xl p-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-bold uppercase tracking-wider text-[#BDD0E2] mb-1.5">
                      Pick Registered Player
                    </label>
                    <select
                      value={selectedEntryId}
                      onChange={(e) => handlePickPlayerEntry(e.target.value)}
                      aria-label="Pick Registered Player"
                      className="w-full h-11 px-3 rounded-xl bg-[#0A1829] border border-[#445E77] text-sm text-[#F2F7FF] focus:border-[#1054AE] focus:outline-none"
                    >
                      <option value="">Select Player Or Type Below</option>
                      {playerOptions.map((p) => {
                        const eid = p.entry_id || p.id;
                        const label = p.player_name || p.profiles?.display_name || 'Player';
                        return (
                          <option key={eid} value={eid}>
                            {label}
                          </option>
                        );
                      })}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-bold uppercase tracking-wider text-[#BDD0E2] mb-1.5">
                      Player Name
                    </label>
                    <input
                      type="text"
                      value={playerName}
                      onChange={(e) => setPlayerName(e.target.value)}
                      placeholder="Enter Winner Full Name"
                      aria-label="Player Name"
                      className="w-full h-11 px-3 rounded-xl bg-[#0A1829] border border-[#445E77] text-sm text-[#F2F7FF] placeholder-[#9FB3C8] focus:border-[#1054AE] focus:outline-none"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-bold uppercase tracking-wider text-[#BDD0E2] mb-1.5">
                      Target Main Event
                    </label>
                    <select
                      value={targetEventId}
                      onChange={(e) => handlePickTargetEvent(e.target.value)}
                      aria-label="Target Main Event"
                      className="w-full h-11 px-3 rounded-xl bg-[#0A1829] border border-[#445E77] text-sm text-[#F2F7FF] focus:border-[#1054AE] focus:outline-none"
                    >
                      <option value="">Open Seat Voucher (No Target)</option>
                      {venueTournaments.map((ev) => (
                        <option key={ev.id} value={ev.id}>
                          {ev.name} ({formatMoney(ev.buyin_amount)})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-bold uppercase tracking-wider text-[#BDD0E2] mb-1.5">
                      Seat Value ($)
                    </label>
                    <input
                      type="number"
                      min="0"
                      step="1"
                      value={seatValue}
                      onChange={(e) => setSeatValue(e.target.value)}
                      placeholder="500"
                      aria-label="Seat Value"
                      className="w-full h-11 px-3 rounded-xl bg-[#0A1829] border border-[#445E77] text-sm text-[#F2F7FF] placeholder-[#9FB3C8] focus:border-[#1054AE] focus:outline-none"
                    />
                  </div>
                </div>

                {/* Auto-Register Toggle */}
                <label className="flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl bg-[#0A1829] border border-[#2A4560] cursor-pointer">
                  <div>
                    <p className="text-sm font-semibold text-[#F2F7FF]">
                      Auto-Register In Target Event
                    </p>
                    <p className="text-xs text-[#9FB3C8]">
                      Automatically Adds Winner To The Selected Main Event Roster
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={autoRegister}
                    onChange={(e) => setAutoRegister(e.target.checked)}
                    disabled={!targetEventId}
                    className="w-5 h-5 accent-[#1054AE] flex-shrink-0"
                  />
                </label>

                {ticketError && (
                  <div className="p-3 rounded-xl bg-[#EF4444]/15 border border-[#EF4444]/40 flex items-center gap-2 text-xs text-[#EF4444] font-semibold">
                    <AlertTriangle className="w-4 h-4 flex-shrink-0" />
                    <span>{ticketError}</span>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={issuing || !playerName.trim()}
                  className="w-full min-h-[48px] px-4 py-3 rounded-xl bg-[#0C55C0] border border-[#1054AE] text-[#F2F7FF] text-sm font-bold flex items-center justify-center gap-2 active:bg-[#1054AE] disabled:opacity-50"
                >
                  {issuing ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" /> Issuing Voucher...
                    </>
                  ) : (
                    <>
                      <Ticket className="w-4 h-4 text-[#F2F7FF]" /> Issue Satellite Voucher
                    </>
                  )}
                </button>
              </form>

              {/* Issued Vouchers List */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-[#BDD0E2] flex items-center gap-1.5">
                    <Users className="w-4 h-4 text-[#F2F7FF]" /> Issued Vouchers ({tickets.length})
                  </h3>
                </div>

                {loadingTickets ? (
                  <div className="py-6 flex items-center justify-center gap-2 text-xs text-[#9FB3C8]">
                    <Loader2 className="w-4 h-4 animate-spin text-[#F2F7FF]" /> Loading Vouchers...
                  </div>
                ) : tickets.length === 0 ? (
                  <div className="p-5 rounded-xl bg-[#040D18] border border-[#2A4560] text-xs text-[#9FB3C8] text-center">
                    No Satellite Vouchers Issued For This Tournament Yet.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {[...tickets].reverse().map((tk) => (
                      <div
                        key={tk.id || tk.voucher_code}
                        className="p-3 rounded-xl bg-[#040D18] border border-[#2A4560] flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="px-2 py-0.5 rounded-md bg-[#0C55C0]/30 border border-[#1054AE]/50 text-[#F2F7FF] font-mono text-xs font-bold">
                              {tk.voucher_code}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded-md text-xs font-bold ${
                                tk.status === 'redeemed'
                                  ? 'bg-[#0C55C0]/20 text-[#F2F7FF]'
                                  : 'bg-[#1054AE]/20 text-[#F2F7FF]'
                              }`}
                            >
                              {tk.status === 'redeemed' ? 'Redeemed' : 'Issued'}
                            </span>
                          </div>
                          <p className="text-sm font-bold text-[#F2F7FF] mt-1 truncate">
                            {tk.player_name}
                          </p>
                          <p className="text-xs text-[#9FB3C8] truncate">
                            {tk.target_tournament_name || 'Main Event'} · {formatMoney(tk.buyin_value)}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => handlePrintVoucher(tk)}
                          className="min-h-[40px] px-3 py-2 rounded-xl bg-[#132A42] border border-[#445E77] text-[#F2F7FF] text-xs font-bold flex items-center gap-1.5 active:bg-[#2A4560] flex-shrink-0"
                        >
                          <Printer className="w-4 h-4 text-[#F2F7FF]" /> Print Voucher
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
