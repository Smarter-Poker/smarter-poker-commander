/**
 * Manual Player Search and Pending-Flow Lookup State Machine for Cashier Station.
 * Guarantees every completed or abandoned lookup returns cleanly to its originating flow.
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import useDebounce from '../../../hooks/useDebounce';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiFailed, asArray, readJson } from '../../../lib/commander/apiShape';
import { IDLE_LOOKUP, canOpenFlow, flowSurface, isLookupPending, settleLookup, startLookup } from '../../../lib/commander/cashierFlow';

export function useCashierPlayerSearch({
  venueId,
  showClubFeatures,
  setShowBuyIn,
  setCageOpMode,
  setShowAddTime,
  setSelectedTier,
  setShowMembership,
  setSeatOrTournMode,
}) {
  const [showPlayerSearch, setShowPlayerSearch] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [searchError, setSearchError] = useState(false);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchLoadedOnce, setSearchLoadedOnce] = useState(false);
  const debouncedSearchQuery = useDebounce(searchQuery, 300);
  // The flow a player lookup returns to. Owned by src/lib/commander/cashierFlow.js.
  const pendingModalRef = useRef(IDLE_LOOKUP);

  const openCashierFlow = useCallback((flow) => {
    if (!canOpenFlow(flow, { showClubFeatures })) return false;
    const target = flowSurface(flow);
    if (target.surface === 'buyin') setShowBuyIn(true);
    else if (target.surface === 'cage_op') setCageOpMode(target.value);
    else if (target.surface === 'addtime') setShowAddTime(true);
    else if (target.surface === 'membership') {
      setSelectedTier(null);
      setShowMembership(true);
    } else setSeatOrTournMode(target.value);
    return true;
  }, [showClubFeatures, setShowBuyIn, setCageOpMode, setShowAddTime, setSelectedTier, setShowMembership, setSeatOrTournMode]);

  const settlePendingLookup = useCallback((outcome) => {
    const settled = settleLookup(pendingModalRef.current, outcome, { showClubFeatures });
    pendingModalRef.current = settled.state;
    return settled.resume;
  }, [showClubFeatures]);

  /** Is a flow waiting for this lookup to name its player? A tournament receipt never answers one. */
  const lookupPending = () => isLookupPending(pendingModalRef.current);

  const resumePendingFlow = (outcome = 'cancelled') => {
    const flow = settlePendingLookup(outcome);
    return flow ? openCashierFlow(flow) : false;
  };

  const openPlayerSearch = useCallback((returnTo = null) => {
    pendingModalRef.current = startLookup(returnTo);
    setShowPlayerSearch(true);
  }, []);

  const closePlayerSearch = () => {
    setShowPlayerSearch(false);
    setSearchQuery('');
    setSearchResults([]);
    setSearchError(false);
    resumePendingFlow();
  };

  // Manual player search. A refused or failed search is an error state with a
  // retry, never an empty result list ("No Players Found" would be a lie).
  const searchSeqRef = useRef(0);
  const executeSearch = useCallback(async (query) => {
    if (!venueId) return;
    const seq = searchSeqRef.current + 1;
    searchSeqRef.current = seq;
    setSearchLoading(true);
    try {
      const params = query ? `q=${encodeURIComponent(query)}&` : '';
      const res = await commanderFetch(`/api/commander/members/search?${params}venue_id=${venueId}&limit=15`, {});
      const json = await readJson(res);
      if (seq !== searchSeqRef.current) return;
      if (apiFailed(res, json)) {
        setSearchResults([]);
        setSearchError(true);
        return;
      }
      setSearchResults(asArray(json?.data));
      setSearchError(false);
    } catch {
      if (seq !== searchSeqRef.current) return;
      setSearchResults([]);
      setSearchError(true);
    } finally {
      if (seq === searchSeqRef.current) {
        setSearchLoading(false);
        setSearchLoadedOnce(true);
      }
    }
  }, [venueId]);

  useEffect(() => {
    if (showPlayerSearch && venueId) {
      executeSearch(debouncedSearchQuery);
    }
  }, [debouncedSearchQuery, showPlayerSearch, venueId, executeSearch]);

  return {
    showPlayerSearch,
    setShowPlayerSearch,
    searchQuery,
    setSearchQuery,
    searchResults,
    setSearchResults,
    searchError,
    setSearchError,
    searchLoading,
    searchLoadedOnce,
    debouncedSearchQuery,
    pendingModalRef,
    openCashierFlow,
    settlePendingLookup,
    lookupPending,
    resumePendingFlow,
    openPlayerSearch,
    closePlayerSearch,
    executeSearch,
  };
}
