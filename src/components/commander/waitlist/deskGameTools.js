/**
 * Everything the waitlist desk loads after first paint to merge, name, split,
 * move and break games, as ONE lazy file.
 *
 * Each separate lazy file adds its name to the webpack runtime that every
 * page downloads, so seven dialogs and two rule modules on their own pushed
 * the dashboard over its first load budget (scripts/ci/first-load-budget.json,
 * 2026-12-23). Add the next desk game tool here, not as another import().
 */
export { default as MergeGameDialog } from './MergeGameDialog';
export { default as MergePrompt } from './MergePrompt';
export { default as UndoMergeBar } from './UndoMergeBar';
export { default as FeederMoveAlerts } from './FeederMoveAlerts';
export { default as SplitTableDialog } from './SplitTableDialog';
export { default as BreakFeederDialog } from './BreakFeederDialog';
export { default as RunningGameSheet } from './RunningGameSheet';
export { renamePlan, splitBody } from '../../../lib/commander/waitlistRename';
export { feederBreakConfirmBody, feederBreakPath, feederBreakPreviewBody } from '../../../lib/commander/feederBreak';

import { CLUB_CHANGED } from '../../../lib/commander/clubConfirmation';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, readJson } from '../../../lib/commander/apiShape';
import { titleCase } from '../../../lib/commander/formatters';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';

function extractErr(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error;
  if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) {
    return json.error.message;
  }
  if (typeof json.message === 'string' && json.message.trim()) return json.message;
  return fallback;
}

export async function saveDeskCustomizationAction({
  club,
  custom,
  initialCustomRef,
  newCustom,
  changedSettings = newCustom,
  setCustom,
  setShowSettings,
  setToast,
}) {
  if (!club.current()) {
    setToast({ type: 'error', text: CLUB_CHANGED });
    return false;
  }
  try {
    const baseline = initialCustomRef.current || custom;
    const deskChanges = { ...changedSettings };
    const expectedGames = baseline.gameTypes || [];
    if (initialCustomRef.current && JSON.stringify(deskChanges.gameTypes) === JSON.stringify(expectedGames)) {
      delete deskChanges.gameTypes;
    }
    const res = await commanderFetch('/api/commander/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        desk_customization: deskChanges,
        ...(Array.isArray(deskChanges.gameTypes) ? { expected_game_types: expectedGames } : {}),
      }),
    });
    const json = await res.json().catch(() => ({}));
    if (!club.current()) {
      setToast({ type: 'error', text: CLUB_CHANGED });
      return false;
    }
    if (!res.ok || !json.success) {
      if (res.status === 409 && json.code === 'INTEREST_LIST_CHANGED' && Array.isArray(json.current_game_types)) {
        setCustom({ ...baseline, gameTypes: json.current_game_types });
        if (initialCustomRef.current) {
          initialCustomRef.current = null;
          setShowSettings(false);
        }
      }
      setToast({ type: 'error', text: extractErr(json, 'Failed To Save Customization') });
      return false;
    }
    const savedGames = apiData(json).desk_customization?.gameTypes;
    setCustom(Array.isArray(savedGames) ? { ...newCustom, gameTypes: savedGames } : newCustom);
    return true;
  } catch (err) {
    console.warn('Failed to save customization:', err);
    setToast({ type: 'error', text: 'Failed To Save Customization. Please Try Again.' });
    return false;
  }
}

export async function retryWaitlistTextAction({
  entry,
  club,
  actionLock,
  actionLockRef,
  setDeskActionLock,
  setWaitlists,
  smsLabels,
  showBanner,
  fetchData,
}) {
  if (!club.current()) return showBanner('none', CLUB_CHANGED);
  const delivery = entry.call_delivery;
  if (actionLock || actionLockRef.current || !delivery?.retryable || !delivery.retry_key) return;
  setDeskActionLock(entry.id);
  const setRetryOutcome = (status) =>
    setWaitlists((rows) =>
      rows.map((row) =>
        row.id === entry.id && row.call_delivery?.notification_id === delivery.notification_id
          ? { ...row, call_delivery: { ...delivery, sms_status: status, retryable: false } }
          : row,
      ),
    );
  setRetryOutcome('pending');
  try {
    const res = await commanderFetch(`/api/commander/waitlist/${entry.id}/retry-text`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ notification_id: delivery.notification_id, retry_key: delivery.retry_key }),
    });
    const json = await res.json().catch(() => ({}));
    const status = res.ok && json.success ? apiData(json)?.sms_status : 'unknown';
    setRetryOutcome(smsLabels[status] ? status : 'unknown');
    if (!res.ok || !json.success) showBanner('none', extractErr(json, 'Could Not Retry Text'));
  } catch {
    setRetryOutcome('unknown');
    showBanner('none', 'Text Retry Status Unknown');
  } finally {
    await fetchData();
    setDeskActionLock(null);
  }
}

export async function extendWaitlistHoldAction({
  entry,
  extraMinutes = 5,
  club,
  actionLock,
  actionLockRef,
  setDeskActionLock,
  showBanner,
  fetchData,
}) {
  if (!club.current()) return showBanner('none', CLUB_CHANGED);
  if (actionLock || actionLockRef.current || !entry.call_expires_at) return;
  setDeskActionLock(entry.id);
  try {
    const res = await commanderFetch(`/api/commander/waitlist/${entry.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'extend_call', expected_call_expires_at: entry.call_expires_at }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json.success) {
      showBanner('none', extractErr(json, 'Failed To Extend Hold'));
      await fetchData();
      return;
    }
    await fetchData();
    showBanner('sent', `Hold Extended +${extraMinutes}m For ${titleCase(entry.player_name)}`);
    broadcastChange('waitlist');
  } catch (err) {
    console.warn('Hold error:', err);
    showBanner('none', 'Network Error Extending Hold');
  } finally {
    setDeskActionLock(null);
  }
}

export async function markWaitlistNoShowAction({
  entry,
  club,
  actionLock,
  actionLockRef,
  setDeskActionLock,
  setSelectedPlayer,
  setWaitlists,
  showBanner,
}) {
  if (!club.current()) return showBanner('none', CLUB_CHANGED);
  if (actionLock || actionLockRef.current) return;
  setDeskActionLock(entry.id);
  setSelectedPlayer(null);
  try {
    const res = await commanderFetch(`/api/commander/waitlist/${entry.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'no_show' }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json.success) {
      showBanner('none', extractErr(json, 'Failed To Mark No-Show'));
      return;
    }
    setWaitlists((prev) => prev.filter((e) => e.id !== entry.id));
    showBanner('none', `${titleCase(entry.player_name)} Marked No-Show`, entry);
    broadcastChange('waitlist');
  } catch (err) {
    console.warn('No-show error:', err);
    showBanner('none', 'Network Error Marking No-Show');
  } finally {
    setDeskActionLock(null);
  }
}

export async function undoWaitlistNoShowAction({
  entry,
  club,
  actionLock,
  actionLockRef,
  setDeskActionLock,
  setSmsStatus,
  setToast,
  showBanner,
  fetchData,
}) {
  if (!entry?.id || actionLock || actionLockRef.current) return;
  if (!club.current()) return showBanner('none', CLUB_CHANGED);
  setDeskActionLock(entry.id);
  try {
    const res = await commanderFetch(`/api/commander/waitlist/${entry.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'waiting', expected_status: 'passed' }),
    });
    const json = await res.json().catch(() => ({}));
    if (res.ok && json.success) {
      setSmsStatus(null);
      setToast({ type: 'success', text: `${titleCase(entry.player_name)} Restored To Waitlist` });
      await fetchData();
      broadcastChange('waitlist');
    } else {
      showBanner('none', extractErr(json, 'Could Not Restore Player'));
      await fetchData();
    }
  } catch (err) {
    console.warn('Undo no-show error:', err);
    showBanner('none', 'Restore Unconfirmed. Refresh The Waitlist.');
    await fetchData();
  } finally {
    setDeskActionLock(null);
  }
}

export async function openWaitlistGameAction({
  addGameRef,
  newGameType,
  newGameStakes,
  newGameTable,
  club,
  venueId,
  staffPin,
  requestId,
  setCustom,
  setNewGameType,
  setNewGameStakes,
  setNewGameTable,
  setShowAddGame,
  setToast,
  showBanner,
  fetchData,
}) {
  if (addGameRef.current) return;
  const gt = newGameType.trim().toUpperCase();
  const st = newGameStakes.trim();
  const tn = newGameTable.trim();
  if (!gt || !st) return;
  if (!club.current()) return setToast({ type: 'error', text: CLUB_CHANGED });
  const number = tn ? Number(tn) : null;
  if (tn && (!Number.isSafeInteger(number) || number < 1)) {
    return setToast({ type: 'error', text: 'Enter A Positive Whole Table Number' });
  }
  addGameRef.current = true;
  try {
    const response = await commanderFetch('/api/commander/waitlist/open-game', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        venue_id: venueId,
        game_type: gt,
        stakes: st,
        table_number: number,
        staff_pin: staffPin,
        request_id: requestId,
      }),
    });
    const json = await readJson(response);
    if (!club.current()) return setToast({ type: 'error', text: CLUB_CHANGED });
    const result = apiData(json);
    if (!response.ok || !json?.success || !Array.isArray(result.game_types)) {
      return setToast({ type: 'error', text: extractErr(json, 'Could Not Confirm Opening The Waitlist Game') });
    }
    setCustom((previous) => ({ ...previous, gameTypes: result.game_types }));
    setNewGameType('');
    setNewGameStakes('');
    setNewGameTable('');
    setShowAddGame(false);
    const displayLabel = gt + ' ' + st;
    showBanner(
      'sent',
      result.already_open
        ? displayLabel + ' Is Already Open'
        : tn
          ? displayLabel + ' Started At Table ' + tn
          : displayLabel + ' Added To Board',
    );
    broadcastChange('waitlist');
    broadcastChange('settings');
    if (tn) broadcastChange('tables');
    await fetchData();
  } catch {
    setToast({ type: 'error', text: 'Could Not Confirm Opening The Waitlist Game' });
  } finally {
    addGameRef.current = false;
  }
}

export async function submitCloseWaitlistGameAction({
  pin,
  removeGameRef,
  club,
  venueId,
  closeGame,
  setCloseGame,
  setCustom,
  fetchData,
  showBanner,
}) {
  if (removeGameRef.current) return;
  if (!club.current()) throw new Error(CLUB_CHANGED);
  removeGameRef.current = true;
  try {
    const { floorOperationKey, finishFloorOperation } = await import('../../../lib/commander/floorOperationKey');
    const key = floorOperationKey(venueId, 'waitlist-close', [closeGame.gameType, closeGame.stakes]);
    const response = await commanderFetch('/api/commander/waitlist/close-game', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        venue_id: venueId,
        game_type: closeGame.gameType,
        stakes: closeGame.stakes,
        staff_pin: pin,
        request_id: key,
      }),
    });
    const json = await readJson(response);
    if (!response.ok || !json?.success) {
      if (json?.error?.code === 'GAME_IN_PLAY') {
        setCloseGame((current) => current && { ...current, running: true });
        return;
      }
      throw new Error(extractErr(json, 'Could Not Close Game. Please Try Again.'));
    }
    finishFloorOperation(venueId, 'waitlist-close');
    const result = apiData(json);
    if (Array.isArray(result.game_types)) setCustom((prev) => ({ ...prev, gameTypes: result.game_types }));
    setCloseGame(null);
    broadcastChange('waitlist');
    broadcastChange('tables');
    await fetchData();
    showBanner('sent', 'Game Closed');
  } finally {
    removeGameRef.current = false;
  }
}

export async function submitUndoWaitlistMergeAction({
  pin,
  club,
  venueId,
  lastMerge,
  setCustom,
  setLastMerge,
  fetchData,
  loadSplitLists,
  showBanner,
}) {
  if (!club.current()) throw new Error(CLUB_CHANGED);
  const intent = { merge_request_id: lastMerge.request_id };
  const { floorOperationKey, finishFloorOperation } = await import('../../../lib/commander/floorOperationKey');
  const response = await commanderFetch('/api/commander/waitlist/undo-merge', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      venue_id: venueId,
      ...intent,
      staff_pin: pin,
      request_id: floorOperationKey(venueId, 'waitlist-undo-merge', intent),
    }),
  });
  const json = await readJson(response);
  if (!club.current()) throw new Error(CLUB_CHANGED);
  if (!response.ok || !json?.success) {
    throw new Error(extractErr(json, 'Could Not Undo The Merge. Please Try Again.'));
  }
  finishFloorOperation(venueId, 'waitlist-undo-merge');
  const result = apiData(json);
  if (Array.isArray(result.game_types)) setCustom((prev) => ({ ...prev, gameTypes: result.game_types }));
  setLastMerge(null);
  ['waitlist', 'tables', 'games', 'settings'].forEach(broadcastChange);
  await fetchData();
  loadSplitLists();
  showBanner('sent', 'Merge Undone');
}

export async function submitSplitWaitlistTableAction({
  table,
  gameType,
  stakes,
  pin,
  club,
  venueId,
  gameTools,
  setCustom,
  setSplitGame,
  fetchData,
  showBanner,
}) {
  if (!club.current()) throw new Error(CLUB_CHANGED);
  const { splitBody } = await gameTools();
  const intent = splitBody({ table, gameType, stakes });
  const { floorOperationKey, finishFloorOperation } = await import('../../../lib/commander/floorOperationKey');
  const response = await commanderFetch('/api/commander/waitlist/split-table', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      venue_id: venueId,
      ...intent,
      staff_pin: pin,
      request_id: floorOperationKey(venueId, 'waitlist-split', intent),
    }),
  });
  const json = await readJson(response);
  if (!club.current()) throw new Error(CLUB_CHANGED);
  if (!response.ok || !json?.success) {
    throw new Error(extractErr(json, 'Could Not Split The Table. Please Try Again.'));
  }
  finishFloorOperation(venueId, 'waitlist-split');
  const result = apiData(json);
  if (Array.isArray(result.game_types)) setCustom((prev) => ({ ...prev, gameTypes: result.game_types }));
  setSplitGame(null);
  ['waitlist', 'tables', 'games', 'settings'].forEach(broadcastChange);
  await fetchData();
  showBanner('sent', `T${result.table_number} Is Now ${String(result.label).replace('::', ' ')}`);
}

export async function previewWaitlistFeederBreakAction({ breakFeeder, gameTools }) {
  const { feederBreakPath, feederBreakPreviewBody } = await gameTools();
  const response = await commanderFetch(feederBreakPath(breakFeeder.feederGameId), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(feederBreakPreviewBody()),
  });
  const json = await readJson(response);
  if (!response.ok || !json?.success) {
    throw new Error(extractErr(json, 'Could Not Break The Table. Please Try Again.'));
  }
  return apiData(json);
}

export async function submitWaitlistFeederBreakAction({
  expected,
  club,
  venueId,
  breakFeeder,
  gameTools,
  setBreakFeeder,
  fetchData,
  showBanner,
}) {
  if (!club.current()) throw new Error(CLUB_CHANGED);
  const { feederBreakPath, feederBreakConfirmBody } = await gameTools();
  const { floorOperationKey, finishFloorOperation } = await import('../../../lib/commander/floorOperationKey');
  const reqBody = feederBreakConfirmBody(
    expected,
    floorOperationKey(venueId, 'waitlist-break-feeder', { game: breakFeeder.feederGameId, expected }),
  );
  const response = await commanderFetch(feederBreakPath(breakFeeder.feederGameId), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(reqBody),
  });
  const json = await readJson(response);
  if (!response.ok || !json?.success) {
    throw new Error(extractErr(json, 'Could Not Break The Table. Please Try Again.'));
  }
  const result = apiData(json);
  finishFloorOperation(venueId, 'waitlist-break-feeder');
  setBreakFeeder(null);
  ['waitlist', 'tables', 'games'].forEach(broadcastChange);
  await fetchData();
  showBanner('sent', `Table Broken: ${result.moved} Moved, ${result.listed} On The Waitlist`);
}
