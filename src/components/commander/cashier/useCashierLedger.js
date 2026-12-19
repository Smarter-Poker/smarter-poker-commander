/**
 * Live Cashier Ledger, Shift Status, Active Drawers, and Operational Alert Counts.
 * Keeps data loading, pagination, and real-time bus sync out of pages/commander/cashier.js.
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { useCommanderSync } from '../../../lib/commander/useCommanderSync';
import { apiData, apiError, apiFailed, asArray, asObject, readJson } from '../../../lib/commander/apiShape';
import { mergeLedgerPages } from '../../../lib/commander/cashierFlow';
import { practiceOn } from './cashierPageBasics';

export function useCashierLedger({
  venueId,
  loadPricing,
  selectedPlayerIdRef,
  setSelectedPlayer,
  setMessage,
}) {
  const [transactions, setTransactions] = useState([]);
  const [transactionTotal, setTransactionTotal] = useState(0);
  const [loadingMoreTransactions, setLoadingMoreTransactions] = useState(false);
  // True once Load More has added older rows; a refresh then merges instead of replacing.
  const olderPagesLoadedRef = useRef({ date: '', loaded: false });
  const [summary, setSummary] = useState(null);
  const [businessDate, setBusinessDate] = useState('');
  const [dayClosed, setDayClosed] = useState(false);
  const [roomOpen, setRoomOpen] = useState(true);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [title31AlertCount, setTitle31AlertCount] = useState(0);
  const [preorderCount, setPreorderCount] = useState(0);
  const [runnerFillCount, setRunnerFillCount] = useState(0);
  const [drawerOverview, setDrawerOverview] = useState({ openCount: 0, drawers: [], mainBank: null });

  const fetchData = useCallback(async () => {
    if (!venueId) return;
    setRefreshing(true);
    try {
      const txRes = await commanderFetch(
        `/api/commander/cashier?venue_id=${venueId}&date=today&limit=200`,
        {}
      );
      const txJson = await readJson(txRes);
      if (apiFailed(txRes, txJson)) {
        setLoadError(apiError(txRes, txJson, 'Cashier'));
        return;
      }

      const today = txJson.business_date;
      setBusinessDate(today || '');
      setDayClosed(Boolean(txJson?.day_closed));
      setRoomOpen(txJson?.room_open === undefined ? true : Boolean(txJson.room_open));
      setLoadError(null);
      const firstPage = asArray(txJson?.data);
      const older = olderPagesLoadedRef.current;
      if (older.loaded && older.date === (today || '')) {
        // Older pages are on screen: keep them, one row per id, newest first.
        setTransactions(prev => mergeLedgerPages(prev, firstPage));
      } else {
        olderPagesLoadedRef.current = { date: today || '', loaded: false };
        setTransactions(firstPage);
      }
      setTransactionTotal(Number(txJson?.total_count) || 0);
      setSummary(asObject(txJson?.summary));
      setLoading(false);

      // Non-blocking operational badges: Title 31, waiting Chip Pre-Orders, active Runner Fills, and Cashier Drawers
      const isPractice = practiceOn();
      void Promise.allSettled([
        (async () => {
          const t31Res = await commanderFetch(
            `/api/commander/cashier/title31?venue_id=${venueId}&date=${today}`,
            {}
          );
          const t31Json = await readJson(t31Res);
          if (t31Res.ok && t31Json?.success) {
            const t31Data = apiData(t31Json);
            setTitle31AlertCount((Number(t31Data.ctr_count) || 0) + (Number(t31Data.mtl_count) || 0));
          }
        })(),
        ...(!isPractice ? [
          (async () => {
            const preRes = await commanderFetch(
              `/api/commander/cashier/chip-preorder?venue_id=${encodeURIComponent(venueId)}`,
              {}
            );
            const preJson = await readJson(preRes);
            if (preRes.ok && preJson?.success) {
              const preSummary = apiData(preJson)?.summary;
              setPreorderCount((Number(preSummary?.requested_count) || 0) + (Number(preSummary?.racked_count) || 0));
            }
          })(),
          (async () => {
            const fillRes = await commanderFetch(
              `/api/commander/cashier/fills?venue_id=${encodeURIComponent(venueId)}`,
              {}
            );
            const fillJson = await readJson(fillRes);
            if (fillRes.ok && fillJson?.success) {
              const tickets = asArray(apiData(fillJson)?.tickets);
              const activeCount = tickets.filter((ticket) =>
                ['requested', 'dispatched', 'in_transit'].includes(String(ticket?.status || '').toLowerCase())
              ).length;
              setRunnerFillCount(activeCount);
            }
          })(),
        ] : []),
        (async () => {
          const dRes = await commanderFetch(
            `/api/commander/cashier/drawers?venue_id=${encodeURIComponent(venueId)}`,
            {}
          );
          const dJson = await readJson(dRes);
          if (dRes.ok && dJson?.success) {
            const payload = apiData(dJson);
            const drawers = asArray(payload?.drawers);
            const openDrawers = drawers.filter((d) => d.status === 'open' || d.status === 'counting');
            setDrawerOverview({
              openCount: openDrawers.length,
              drawers: openDrawers,
              mainBank: payload?.room?.main_bank ?? null,
            });
          }
        })(),
      ]);

      // Refresh selectedPlayer with latest server balances (outside React state updater)
      const activePlayerId = selectedPlayerIdRef.current;
      if (activePlayerId && !String(activePlayerId).startsWith('wl-')) {
        try {
          const mRes = await commanderFetch(
            `/api/commander/members/${encodeURIComponent(activePlayerId)}?venue_id=${venueId}`,
            {}
          );
          const mJson = await readJson(mRes);
          if (mRes.ok && mJson?.success) {
            const payload = apiData(mJson);
            const m = payload.member || payload;
            if (m?.id) {
              setSelectedPlayer(p => p?.id === m.id ? {
                ...p,
                qr_code: m.qr_code || p.qr_code || null,
                member_number: m.member_number || p.member_number || null,
                time_balance_minutes: m.time_balance_minutes || 0,
                comp_balance: m.comp_balance || 0,
                comp_lifetime_earned: m.comp_lifetime_earned || 0,
                membership_tier: m.membership_tier,
                membership_status: m.membership_status,
                membership_expires: m.membership_expires,
                id_expiry: m.id_expiry ?? p.id_expiry ?? null,
                ...(typeof m.id_expired === 'boolean' ? { id_expired: m.id_expired } : {}),
              } : p);
            }
          }
        } catch {
          /* ignore background refresh failure */
        }
      }
    } catch (err) {
      console.warn('[Cashier] Fetch error:', err);
      setLoadError('Could Not Load Cashier Transactions');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [venueId, selectedPlayerIdRef, setSelectedPlayer]);

  // Transaction Log paging: the next page of the same business day, after the
  // rows already on screen (GET /cashier `offset`). Rows are merged by id.
  const loadMoreTransactions = async () => {
    if (!venueId || !businessDate || loadingMoreTransactions) return;
    setLoadingMoreTransactions(true);
    try {
      const qs = new URLSearchParams({
        venue_id: String(venueId), date: businessDate, limit: '200', offset: String(transactions.length),
      });
      const res = await commanderFetch(`/api/commander/cashier?${qs.toString()}`, {});
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setMessage({ type: 'error', text: apiError(res, json, 'Cashier') });
        return;
      }
      if (json.business_date && json.business_date !== businessDate) {
        // The business day rolled over while this screen was open.
        olderPagesLoadedRef.current = { date: '', loaded: false };
        fetchData();
        return;
      }
      olderPagesLoadedRef.current = { date: businessDate, loaded: true };
      setTransactions(prev => mergeLedgerPages(prev, asArray(json?.data)));
      const total = Number(json?.page?.total ?? json?.total_count);
      if (Number.isFinite(total)) setTransactionTotal(total);
    } catch {
      setMessage({ type: 'error', text: 'Could Not Load More Transactions' });
    } finally {
      setLoadingMoreTransactions(false);
    }
  };

  useEffect(() => { fetchData(); }, [fetchData]);
  useEffect(() => { loadPricing(); }, [loadPricing]);

  // Commander Data Bus - C-P0-8: wrapped callback + includes 'settings' for live price sync
  useCommanderSync(
    practiceOn() ? null : venueId,
    () => {
      fetchData();
      loadPricing();
    },
    { entities: ['members', 'tables', 'games', 'settings'] }
  );

  return {
    transactions,
    transactionTotal,
    loadingMoreTransactions,
    summary,
    businessDate,
    dayClosed,
    roomOpen,
    loading,
    setLoading,
    refreshing,
    loadError,
    setLoadError,
    title31AlertCount,
    setTitle31AlertCount,
    preorderCount,
    runnerFillCount,
    drawerOverview,
    fetchData,
    loadMoreTransactions,
  };
}
