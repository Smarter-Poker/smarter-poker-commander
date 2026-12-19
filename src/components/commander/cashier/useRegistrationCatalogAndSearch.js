import { useState, useEffect, useCallback, useRef } from 'react';
import useDebounce from '../../../hooks/useDebounce';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, readJson } from '../../../lib/commander/apiShape';
import { HARDWARE_SCAN_EVENT } from '../../../lib/commander/hardwareWedge';
import { splitTournamentsByStaleness, playerEntryIdBatches } from '../../../lib/commander/cashierDialogRules';
import {
  OPEN_REG_STATUSES,
  OPEN_REG_QUERY,
  sortOpenTournaments,
  NAME_SEARCH_DEBOUNCE_MS,
  NAME_SEARCH_MIN_CHARS,
  NAME_SEARCH_LIMIT,
} from './cashierRegistrationRules';
import { extractErrorMessage } from './cashierUtils';

export function useRegistrationCatalogAndSearch({
  mode,
  venueId,
  selectedPlayer,
  selectedTableNum,
  setSelectedTableNum,
  openedByUnpromptedScan,
  initialVoucherToken,
  voucherToken,
  onNoOpenTournaments,
  setErrorMsg,
  lookupByCodeRef,
}) {
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [tables, setTables] = useState([]);
  const [tournaments, setTournaments] = useState([]);
  const [listTruncated, setListTruncated] = useState(false);

  const [autoPrintSeatCard, setAutoPrintSeatCard] = useState(false);
  const [autoPrintSeatTicket, setAutoPrintSeatTicket] = useState(false);
  const userToggledSeatCardRef = useRef(false);
  const [venueDisplayName, setVenueDisplayName] = useState('');
  const [venueReceiptLogo, setVenueReceiptLogo] = useState('');

  const [playerEntryByTournament, setPlayerEntryByTournament] = useState({});
  const [entryLookupFailed, setEntryLookupFailed] = useState(false);
  const [entryLookupVersion, setEntryLookupVersion] = useState(0);

  const [cameraOn, setCameraOn] = useState(false);
  const videoRef = useRef(null);
  const streamRef = useRef(null);

  const [nameQuery, setNameQuery] = useState('');
  const [nameResults, setNameResults] = useState([]);
  const [nameLoading, setNameLoading] = useState(false);
  const [nameError, setNameError] = useState('');
  const [nameSearchedFor, setNameSearchedFor] = useState('');
  const debouncedNameQuery = useDebounce(nameQuery, NAME_SEARCH_DEBOUNCE_MS);
  const nameSearchSeqRef = useRef(0);

  // An unprompted scan on a day with no open tournament hands the player back
  // to the page instead of leaving an empty dialog open.
  const unpromptedExitRef = useRef({ armed: false, fired: false, notify: null });
  unpromptedExitRef.current.armed = Boolean(openedByUnpromptedScan) && !initialVoucherToken && !voucherToken;
  unpromptedExitRef.current.notify = onNoOpenTournaments;

  const loadData = useCallback(async () => {
    if (!venueId) return;
    setLoading(true);
    setLoadFailed(false);
    setErrorMsg('');
    try {
      if (mode === 'seat_cash') {
        const res = await commanderFetch(`/api/commander/tables?venue_id=${encodeURIComponent(venueId)}`);
        const json = await readJson(res);
        if (!res.ok || json?.success === false) {
          setLoadFailed(true);
          setErrorMsg(extractErrorMessage(json, 'Could Not Load Cash Tables'));
          return;
        }
        const list = asArray(apiData(json).tables).length > 0
          ? asArray(apiData(json).tables)
          : asArray(json?.data);
        const cashTables = list
          .filter((t) => t && t.status !== 'maintenance' && t.mode !== 'tournament' && t.table_purpose !== 'tournament' && !t.tournament_id)
          .sort((a, b) => Number(a.table_number || 0) - Number(b.table_number || 0));
        setTables(cashTables);
        if (cashTables.length > 0 && !selectedTableNum) {
          setSelectedTableNum(String(cashTables[0].table_number));
        }
      } else {
        const res = await commanderFetch(`/api/commander/tournaments?venue_id=${encodeURIComponent(venueId)}&${OPEN_REG_QUERY}`);
        const json = await readJson(res);
        if (!res.ok || json?.success === false) {
          setLoadFailed(true);
          setErrorMsg(extractErrorMessage(json, 'Could Not Load Tournaments'));
          return;
        }
        const list = asArray(apiData(json).tournaments).length > 0
          ? asArray(apiData(json).tournaments)
          : asArray(json?.data);
        const openList = list.filter((t) => t && OPEN_REG_STATUSES.has(String(t.status || '').toLowerCase()));
        const split = splitTournamentsByStaleness(sortOpenTournaments(openList));
        setTournaments([...split.open, ...split.stale]);
        setListTruncated(apiData(json).truncated === true);
        const exit = unpromptedExitRef.current;
        if (split.open.length === 0 && exit.armed && !exit.fired && typeof exit.notify === 'function') {
          exit.fired = true;
          exit.notify();
        }
      }
    } catch {
      setLoadFailed(true);
      setErrorMsg(mode === 'seat_cash' ? 'Could Not Load Cash Tables' : 'Could Not Load Tournaments');
    } finally {
      setLoading(false);
    }
  }, [mode, venueId, selectedTableNum, setSelectedTableNum, setErrorMsg]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Read venue tablet_ops.auto_print_seat_ticket preference (non-blocking)
  useEffect(() => {
    if (!venueId) return undefined;
    const controller = new AbortController();
    commanderFetch('/api/commander/settings', { signal: controller.signal })
      .then((res) => (res.ok ? readJson(res) : null))
      .then((json) => {
        if (controller.signal.aborted || !json?.success) return;
        const payload = apiData(json);
        const venueAutoPrint = payload?.desk_customization?.tablet_ops?.auto_print_seat_ticket === true;
        setAutoPrintSeatTicket(venueAutoPrint);
        if (!userToggledSeatCardRef.current && typeof payload?.desk_customization?.tablet_ops?.auto_print_seat_ticket === 'boolean') {
          setAutoPrintSeatCard(venueAutoPrint);
        }
        const vName = payload?.venue_profile?.name || payload?.venue_name || '';
        if (vName) setVenueDisplayName(vName);
        setVenueReceiptLogo(payload?.club_logo_url || '');
      })
      .catch(() => {});
    return () => controller.abort();
  }, [venueId]);

  // Existing tournament entries for Re-Entry / Add-On / Rebuy, matched by identity on the server.
  const entryLookupMemberId = selectedPlayer
    ? [selectedPlayer.member_id, selectedPlayer.id].map((v) => String(v || '')).find((v) => v && !v.startsWith('wl-')) || ''
    : '';
  const entryLookupUserId = selectedPlayer?.user_id && String(selectedPlayer.user_id) !== entryLookupMemberId
    ? String(selectedPlayer.user_id)
    : '';
  const entryLookupTournamentIds = playerEntryIdBatches(tournaments).map((ids) => ids.join(',')).join(';');

  useEffect(() => {
    setEntryLookupFailed(false);
    if (mode !== 'register_tournament' || !venueId || !entryLookupTournamentIds || (!entryLookupMemberId && !entryLookupUserId)) {
      setPlayerEntryByTournament({});
      return undefined;
    }
    let active = true;
    Promise.all(entryLookupTournamentIds.split(';').map((batch) => {
      const qs = new URLSearchParams({ venue_id: String(venueId), tournament_ids: batch });
      if (entryLookupMemberId) qs.set('member_id', entryLookupMemberId);
      if (entryLookupUserId) qs.set('player_id', entryLookupUserId);
      return commanderFetch(`/api/commander/tournaments/player-entries?${qs.toString()}`)
        .then((res) => readJson(res).then((json) => {
          if (!res.ok || !json?.success) return null;
          const entries = apiData(json).entries;
          return entries && typeof entries === 'object' && !Array.isArray(entries) ? entries : {};
        }));
    }))
      .then((answers) => {
        if (!active) return;
        if (answers.some((entries) => entries === null)) {
          setPlayerEntryByTournament({});
          setEntryLookupFailed(true);
          return;
        }
        setPlayerEntryByTournament(Object.assign({}, ...answers));
      })
      .catch(() => {
        if (!active) return;
        setPlayerEntryByTournament({});
        setEntryLookupFailed(true);
      });
    return () => {
      active = false;
    };
  }, [mode, venueId, entryLookupMemberId, entryLookupUserId, entryLookupTournamentIds, entryLookupVersion]);

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) videoRef.current.srcObject = null;
    setCameraOn(false);
  }, []);

  const startCamera = useCallback(async () => {
    setErrorMsg('');
    setCameraOn(true);
    try {
      const { startCardCamera, extractQrCodeValue } = await import('./cashierDeviceActions');
      await startCardCamera({
        streamRef,
        videoRef,
        handleScanResult: (raw) => {
          stopCamera();
          lookupByCodeRef.current?.(extractQrCodeValue(raw));
        },
      });
    } catch {
      stopCamera();
      setErrorMsg('Camera Access Denied Or Unavailable');
    }
  }, [stopCamera, setErrorMsg, lookupByCodeRef]);

  useEffect(() => () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (!venueId) return undefined;
    const onMemberCardScan = (event) => {
      if (event?.defaultPrevented) return;
      const parsed = event?.detail;
      if (!parsed || (parsed.kind !== 'member_card' && parsed.kind !== 'barcode_id')) return;
      const code = parsed.code || parsed.raw;
      if (!code || /^STAFF-/i.test(code)) return;
      event.preventDefault();
      stopCamera();
      lookupByCodeRef.current?.(code);
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onMemberCardScan);
    return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onMemberCardScan);
  }, [venueId, stopCamera, lookupByCodeRef]);

  useEffect(() => {
    const term = debouncedNameQuery.trim();
    nameSearchSeqRef.current += 1;
    const seq = nameSearchSeqRef.current;
    if (!venueId || term.length < NAME_SEARCH_MIN_CHARS) {
      setNameResults([]);
      setNameError('');
      setNameLoading(false);
      setNameSearchedFor('');
      return undefined;
    }
    setNameLoading(true);
    setNameError('');
    commanderFetch(`/api/commander/members/search?q=${encodeURIComponent(term)}&venue_id=${encodeURIComponent(venueId)}&limit=${NAME_SEARCH_LIMIT}`, {})
      .then((res) => readJson(res).then((json) => ({ res, json })))
      .then(({ res, json }) => {
        if (seq !== nameSearchSeqRef.current) return;
        if (!res.ok || json?.success === false) {
          setNameResults([]);
          setNameError(extractErrorMessage(json, 'Could Not Search Members'));
          return;
        }
        setNameResults(asArray(json?.data).slice(0, NAME_SEARCH_LIMIT));
        setNameError(typeof json?.error_notice === 'string' ? json.error_notice : '');
      })
      .catch(() => {
        if (seq !== nameSearchSeqRef.current) return;
        setNameResults([]);
        setNameError('Could Not Search Members');
      })
      .finally(() => {
        if (seq !== nameSearchSeqRef.current) return;
        setNameLoading(false);
        setNameSearchedFor(term);
      });
    return undefined;
  }, [debouncedNameQuery, venueId]);

  const resetNameSearch = useCallback(() => {
    nameSearchSeqRef.current += 1;
    setNameQuery('');
    setNameResults([]);
    setNameError('');
    setNameLoading(false);
    setNameSearchedFor('');
  }, []);

  return {
    loading,
    loadFailed,
    loadData,
    tables,
    tournaments,
    listTruncated,
    autoPrintSeatCard,
    setAutoPrintSeatCard,
    autoPrintSeatTicket,
    userToggledSeatCardRef,
    venueDisplayName,
    venueReceiptLogo,
    playerEntryByTournament,
    entryLookupFailed,
    setEntryLookupVersion,
    cameraOn,
    videoRef,
    startCamera,
    stopCamera,
    nameQuery,
    setNameQuery,
    nameResults,
    nameLoading,
    nameError,
    nameSearchedFor,
    resetNameSearch,
  };
}
