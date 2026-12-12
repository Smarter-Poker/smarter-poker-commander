/**
 * Shared hook for Multi-Venue / Group Consolidated Reporting across Reports Hub,
 * Revenue Report, and Table Utilization Report.
 *
 * - Discovers whether the signed-in manager/owner has >1 authorized venue.
 * - Fetches `/api/commander/reports/group-summary` when in 'group' scope.
 * - Never fires requests when a custom date range is incomplete or reversed.
 * - Provides a one-click Consolidated Group Accounting Journal CSV download.
 */
import { useState, useEffect, useCallback } from 'react';
import { commanderFetch } from '../lib/commander/commanderFetch';
import { apiData, apiError, apiFailed, asNumber, readJson } from '../lib/commander/apiShape';
import { triggerTextDownload } from '../lib/commander/accountingExport';
import { isDateKey } from '../lib/commander/businessDate';

export default function useGroupSummary({
  enabled = true,
  range = 'month',
  customStart = '',
  customEnd = '',
  rangeError = '',
} = {}) {
  const [scope, setScope] = useState('venue'); // 'venue' | 'group'
  const [authorizedVenueCount, setAuthorizedVenueCount] = useState(1);
  const [rolloverHour, setRolloverHour] = useState(0);
  const [primaryTimeZone, setPrimaryTimeZone] = useState('');
  const [groupData, setGroupData] = useState(null);
  const [groupLoading, setGroupLoading] = useState(false);
  const [groupError, setGroupError] = useState('');
  const [downloadingCsv, setDownloadingCsv] = useState(false);

  // One-time lightweight metadata-only check on mount (zero transaction/session table scans)
  useEffect(() => {
    if (!enabled) return undefined;
    const controller = new AbortController();
    (async () => {
      try {
        const res = await commanderFetch('/api/commander/reports/group-summary?meta_only=1', { signal: controller.signal });
        const json = await readJson(res);
        if (controller.signal.aborted || apiFailed(res, json)) return;
        const d = apiData(json);
        const count = asNumber(d.authorized_venue_count, 0);
        if (count > 0) setAuthorizedVenueCount(count);
        if (Number.isFinite(Number(d.primary_rollover_hour))) {
          setRolloverHour(Number(d.primary_rollover_hour));
        }
        if (d.primary_timezone) setPrimaryTimeZone(String(d.primary_timezone));
      } catch {
        // Non-fatal: single-venue view stays default
      }
    })();
    return () => controller.abort();
  }, [enabled]);

  const fetchGroupSummary = useCallback(async (signal) => {
    if (!enabled || scope !== 'group') return;
    if (rangeError) {
      setGroupData(null);
      setGroupError('');
      setGroupLoading(false);
      return;
    }
    if (range === 'custom' && (!isDateKey(customStart) || !isDateKey(customEnd) || customStart > customEnd)) {
      setGroupData(null);
      setGroupLoading(false);
      return;
    }

    setGroupLoading(true);
    try {
      const params = new URLSearchParams({ range });
      if (range === 'custom') {
        params.set('start', customStart);
        params.set('end', customEnd);
      }
      const res = await commanderFetch(`/api/commander/reports/group-summary?${params.toString()}`, { signal });
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (apiFailed(res, json)) {
        setGroupData(null);
        setGroupError(apiError(res, json, 'Group Summary'));
        return;
      }
      const d = apiData(json);
      setGroupData(d);
      const count = asNumber(d.authorized_venue_count, 0);
      if (count > 0) setAuthorizedVenueCount(count);
      if (Number.isFinite(Number(d.primary_rollover_hour))) {
        setRolloverHour(Number(d.primary_rollover_hour));
      }
      if (d.primary_timezone) setPrimaryTimeZone(String(d.primary_timezone));
      setGroupError('');
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setGroupData(null);
      setGroupError('Could Not Load Group Summary');
    } finally {
      if (!signal?.aborted) setGroupLoading(false);
    }
  }, [enabled, scope, range, customStart, customEnd, rangeError]);

  useEffect(() => {
    if (scope !== 'group') return undefined;
    const controller = new AbortController();
    fetchGroupSummary(controller.signal);
    return () => controller.abort();
  }, [scope, fetchGroupSummary]);

  const downloadGroupJournalCsv = useCallback(async () => {
    if (downloadingCsv || rangeError) return;
    if (range === 'custom' && (!isDateKey(customStart) || !isDateKey(customEnd) || customStart > customEnd)) return;
    setDownloadingCsv(true);
    try {
      const params = new URLSearchParams({ range, format: 'accounting-csv' });
      if (range === 'custom') {
        params.set('start', customStart);
        params.set('end', customEnd);
      }
      const res = await commanderFetch(`/api/commander/reports/group-summary?${params.toString()}`);
      if (!res.ok) {
        setGroupError('Could Not Download Group Accounting Journal');
        return;
      }
      const csvText = await res.text();
      const stamp = range === 'custom' ? `${customStart}-to-${customEnd}` : range;
      triggerTextDownload(`group-accounting-journal-${stamp}.csv`, csvText, 'text/csv;charset=utf-8;');
    } catch {
      setGroupError('Could Not Download Group Accounting Journal');
    } finally {
      setDownloadingCsv(false);
    }
  }, [downloadingCsv, range, customStart, customEnd, rangeError]);

  return {
    scope,
    setScope,
    authorizedVenueCount,
    rolloverHour,
    primaryTimeZone,
    groupData,
    groupLoading,
    groupError,
    refreshGroup: () => fetchGroupSummary(),
    downloadingCsv,
    downloadGroupJournalCsv,
  };
}
