/**
 * Table writes for the Commander Tables page (moved out of
 * pages/commander/tables.js on 2026-12-11 so they load on the first tap, not
 * in the page's first-load bundle). Same requests, toasts and refreshes as
 * before; the page passes its state setters in `ctx`.
 */

import { apiData, asArray } from './apiShape';

export function extractApiError(json, fallback = 'Action Failed. Please Try Again.') {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) {
    return json.error.message.trim();
  }
  if (typeof json.message === 'string' && json.message.trim()) return json.message.trim();
  return fallback;
}

export async function setTableStatus(ctx, status) {
  const { selectedTable, commanderFetch, setToast, setActionLoading, fetchTables, broadcastChange } = ctx;
  if (!selectedTable) return;
  setActionLoading(true);
  try {
    const updates = { status };
    if (status === 'available') {
      updates.game_type = null;
      updates.stakes = null;
    }
    const res = await commanderFetch(`/api/commander/tables/${selectedTable.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(updates),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.success === false) {
      setToast({ type: 'error', text: extractApiError(json, 'Failed To Update Table Status') });
      return;
    }
    setToast({ type: 'success', text: `Table ${selectedTable.table_number} Updated` });
    await fetchTables();
    broadcastChange('tables');
  } catch (err) {
    console.warn('Set status error:', err);
    setToast({ type: 'error', text: 'Action Failed: Set Status. Please Try Again.' });
  } finally {
    setActionLoading(false);
  }
}

export async function deleteTable(ctx) {
  const { selectedTable, commanderFetch, requestConfirm, setToast, setActionLoading, setSelectedTableId, fetchTables, broadcastChange } = ctx;
  if (!selectedTable) return;
  requestConfirm(`Delete Table ${selectedTable.table_number}? This Cannot Be Undone.`, async () => {
    setActionLoading(true);
    try {
      const res = await commanderFetch(`/api/commander/tables/${selectedTable.id}`, { method: 'DELETE' });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.success === false) {
        setToast({ type: 'error', text: extractApiError(json, 'Failed To Delete Table') });
        return;
      }
      setSelectedTableId(null);
      setToast({ type: 'success', text: `Deleted Table ${selectedTable.table_number}` });
      await fetchTables();
      broadcastChange('tables');
    } catch (err) {
      console.warn('Delete table error:', err);
      setToast({ type: 'error', text: 'Action Failed: Delete Table. Please Try Again.' });
    } finally {
      setActionLoading(false);
    }
  }, { confirmLabel: 'Delete Table', variant: 'danger' });
}

// Single or bulk table creation in one request
export async function addTables(ctx, payload) {
  const { venueId, commanderFetch, setToast, setActionLoading, setShowAddModal, fetchTables, broadcastChange } = ctx;
  setActionLoading(true);
  try {
    const body = Array.isArray(payload)
      ? { venue_id: venueId, tables: payload }
      : { ...payload, venue_id: venueId };
    const res = await commanderFetch('/api/commander/tables', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.success === false) {
      setToast({ type: 'error', text: extractApiError(data, 'Failed To Add Table') });
      return false;
    }
    setShowAddModal(false);
    const count = Array.isArray(payload) ? (data.data?.created ?? payload.length) : 1;
    setToast({ type: 'success', text: count > 1 ? `Added ${count} Tables` : `Added Table ${payload.table_number}` });
    await fetchTables();
    broadcastChange('tables');
    return true;
  } catch (err) {
    console.warn('Add table error:', err);
    setToast({ type: 'error', text: 'Action Failed: Add Table. Please Try Again.' });
    return false;
  } finally {
    setActionLoading(false);
  }
}

export async function setTablePurpose(ctx, purpose) {
  const { selectedTable, commanderFetch, setToast, setActionLoading, fetchTables, broadcastChange } = ctx;
  if (!selectedTable) return;
  setActionLoading(true);
  try {
    const mode = purpose === 'tournament' ? 'tournament' : 'cash';
    const res = await commanderFetch(`/api/commander/tables/${selectedTable.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ table_purpose: purpose, mode }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.success === false) {
      setToast({ type: 'error', text: extractApiError(json, 'Failed To Switch Table Mode') });
      return;
    }
    setToast({ type: 'success', text: `Table ${selectedTable.table_number} Set To ${purpose === 'tournament' ? 'Tournament' : 'Cash Game'}` });
    await fetchTables();
    broadcastChange('tables');
  } catch (err) {
    console.warn('Set purpose error:', err);
    setToast({ type: 'error', text: 'Action Failed: Set Purpose. Please Try Again.' });
  } finally {
    setActionLoading(false);
  }
}

export async function printOfflinePitSheet(ctx, venueName = '') {
  const { venueId, setToast } = ctx;
  try {
    const mod = await import('./pitSheetSnapshot');
    const snap = mod.loadPitSheetSnapshot(venueId);
    if (!snap) {
      setToast({ type: 'error', text: 'No Cached Pit Sheet Snapshot Available Yet' });
      return false;
    }
    mod.openPrintablePitSheet(snap, { venueName, offline: true });
    return true;
  } catch {
    setToast({ type: 'error', text: 'Could Not Open Printable Pit Sheet' });
    return false;
  }
}

export async function loadCommanderTablesRoom({
  venueId,
  signal,
  commanderFetch,
  commanderFetchJSON,
  sessionsBatchPrefix,
  floorCallsPath,
  fetchedAtRef,
  markLoaded,
  keepLastGood,
  setVenueLogoUrl,
  setVenue,
  setTables,
  setGames,
  setLoadError,
  setLoading,
  setSessions,
  setDealerMap,
  setFloorCallMap,
  setMissingFeeds,
}) {
  if (!venueId) return;
  const sigOpt = { signal };
  const outdated = () => signal.aborted;
  let tablesArr;
  try {
    const [tablesRes, gamesRes] = await Promise.all([
      commanderFetch(`/api/commander/tables?venue_id=${venueId}`, sigOpt),
      commanderFetch(`/api/commander/games/venue/${venueId}`, sigOpt),
    ]);
    const [tableFeed, gameFeed] = await Promise.all([tablesRes.json(), gamesRes.json()]);
    if (outdated()) return;
    if (!tablesRes.ok || !tableFeed.success || !gamesRes.ok || !gameFeed.success) {
      throw new Error('Could Not Refresh Tables And Games.');
    }
    const tableData = apiData(tableFeed);
    tablesArr = Array.isArray(tableFeed.data) ? tableFeed.data : asArray(tableData.tables);
    if (tableData.venue_logo_url) setVenueLogoUrl(tableData.venue_logo_url);
    if (tableData.venue_name) {
      setVenue((prev) => ({ ...(prev || {}), id: venueId, name: tableData.venue_name }));
    }
    const gamesArr = Array.isArray(gameFeed.data) ? gameFeed.data : asArray(apiData(gameFeed).games);
    setTables(tablesArr);
    setGames(gamesArr);
    setLoadError(null);
    markLoaded();
  } catch {
    if (!outdated()) {
      if (!keepLastGood()) setLoadError('Could Not Refresh Tables And Games. Tap To Retry.');
      setLoading(false);
    }
    return;
  }

  const unavailable = [];
  try {
    const activeNums = tablesArr
      .filter((t) => t.status === 'in_use')
      .map((t) => t.table_number ?? t.number)
      .filter((n) => n !== undefined && n !== null);
    if (activeNums.length > 0) {
      const batchJson = await commanderFetchJSON(
        `${sessionsBatchPrefix}${activeNums.join(',')}&venue_id=${venueId}`,
        sigOpt,
      );
      if (outdated()) return;
      if (batchJson?.success && batchJson.data && typeof batchJson.data === 'object') {
        fetchedAtRef.current = Date.now();
        setSessions(batchJson.data);
      } else unavailable.push('Seat Sessions');
    } else {
      setSessions({});
    }
  } catch {
    if (!outdated()) unavailable.push('Seat Sessions');
  }

  if (outdated()) return;

  try {
    const [rotRes, fcRes] = await Promise.all([
      commanderFetch(`/api/commander/dealers/rotations?venue_id=${venueId}`, sigOpt)
        .then((r) => r.json().catch(() => ({})))
        .catch(() => ({})),
      commanderFetch(`${floorCallsPath}?venue_id=${venueId}`, sigOpt)
        .then((r) => r.json().catch(() => ({})))
        .catch(() => ({})),
    ]);

    if (outdated()) return;
    if (rotRes?.success) {
      const rots = rotRes.data?.rotations || rotRes.data || [];
      const map = {};
      (Array.isArray(rots) ? rots : []).forEach((r) => {
        if (r.table_number && !r.ended_at) {
          map[r.table_number] = r.dealer_name || r.commander_dealers?.name || 'Dealer';
        }
      });
      setDealerMap(map);
    } else unavailable.push('Dealer Assignments');

    if (fcRes?.success) {
      const fcList = asArray(fcRes?.data);
      const fcMap = {};
      fcList.forEach((c) => {
        if (c.table_number && ['pending', 'acknowledged', 'en_route'].includes(c.status)) {
          fcMap[c.table_number] = (fcMap[c.table_number] || 0) + 1;
        }
      });
      setFloorCallMap(fcMap);
    } else unavailable.push('Floor Calls');
  } catch {
    if (!outdated()) unavailable.push('Dealer Assignments', 'Floor Calls');
  }
  if (!outdated()) {
    setMissingFeeds(unavailable);
    setLoading(false);
  }
}
