/**
 * ISP-Outage Cage & Brush-Desk Degraded-Mode Outbox Banner (P4-16)
 *
 * Lazy-loaded via `next/dynamic(..., { ssr: false })` inside `/commander/waitlist/desk`
 * and `/commander/cashier`. Warms the bounded per-venue member lookup cache when idle,
 * offers instant offline cached member lookup during ISP drops, and replays the
 * SHA-256 hash-chained mutation outbox sequentially with deterministic `Idempotency-Key`
 * headers once connectivity returns.
 */
import { useCallback, useEffect, useState } from 'react';
import { Loader2, RefreshCw, Search, ShieldCheck, WifiOff } from 'lucide-react';
import { SatinButton, SatinPanel } from './Satin';
import { SatinInput } from './SatinForms';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, readJson } from '../../../lib/commander/apiShape';
import {
  OUTBOX_CHANGED_EVENT,
  cacheVenueMembersSnapshot,
  getVenueMembersCacheMeta,
  listDeskCageOfflineActions,
  purgeOfflineDeskCageState,
  replayDeskCageOfflineOutbox,
  searchOfflineCachedMembers,
} from '../../../lib/commander/offlineDeskCageOutbox';

export default function OfflineDeskOutboxBanner({
  venueId,
  surface = 'desk',
  onSelectCachedMember,
  onNotify,
  onReplayed,
}) {
  const [isOffline, setIsOffline] = useState(() => (
    typeof navigator !== 'undefined' ? navigator.onLine === false : false
  ));
  const [queuedActions, setQueuedActions] = useState([]);
  const [cacheMeta, setCacheMeta] = useState({ cached: false, count: 0 });
  const [replaying, setReplaying] = useState(false);
  const [lookupQuery, setLookupQuery] = useState('');
  const [lookupMatches, setLookupMatches] = useState([]);

  const refreshOutboxState = useCallback(() => {
    if (!venueId || String(venueId) === 'practice') return;
    setQueuedActions(listDeskCageOfflineActions(venueId));
    setCacheMeta(getVenueMembersCacheMeta(venueId));
  }, [venueId]);

  useEffect(() => {
    refreshOutboxState();
    if (typeof window === 'undefined') return undefined;

    const onOnline = () => {
      setIsOffline(false);
      refreshOutboxState();
    };
    const onOffline = () => {
      setIsOffline(true);
      refreshOutboxState();
    };
    const onOutboxChanged = () => refreshOutboxState();
    const onStorage = (e) => {
      if (e && (e.key === 'commander_staff' || e.key === null) && !e.newValue) {
        purgeOfflineDeskCageState();
      }
    };
    const onLogout = () => purgeOfflineDeskCageState();

    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    window.addEventListener(OUTBOX_CHANGED_EVENT, onOutboxChanged);
    window.addEventListener('storage', onStorage);
    window.addEventListener('commander:logout', onLogout);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener(OUTBOX_CHANGED_EVENT, onOutboxChanged);
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('commander:logout', onLogout);
    };
  }, [refreshOutboxState]);

  // Warm bounded per-venue member cache when online and idle
  useEffect(() => {
    if (!venueId || String(venueId) === 'practice' || isOffline) return undefined;
    const meta = getVenueMembersCacheMeta(venueId);
    if (meta.cached && !meta.expired && meta.count > 0) return undefined;

    let cancelled = false;
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      commanderFetch(`/api/commander/members/offline-cache?venue_id=${encodeURIComponent(venueId)}`, {
        signal: ctrl.signal,
      })
        .then((res) => (res.ok ? readJson(res) : null))
        .then((json) => {
          if (cancelled || !json?.success) return;
          const entries = asArray(apiData(json).entries);
          if (entries.length > 0) {
            cacheVenueMembersSnapshot(venueId, entries);
            refreshOutboxState();
          }
        })
        .catch(() => {});
    }, 2200);

    return () => {
      cancelled = true;
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [venueId, isOffline, refreshOutboxState]);

  useEffect(() => {
    if (!venueId || !lookupQuery.trim()) {
      setLookupMatches([]);
      return;
    }
    setLookupMatches(searchOfflineCachedMembers(venueId, lookupQuery, { limit: 6 }));
  }, [venueId, lookupQuery]);

  const handleReplayOutbox = async () => {
    if (!venueId || replaying || isOffline) return;
    setReplaying(true);
    try {
      const outcome = await replayDeskCageOfflineOutbox(venueId, {
        fetchImpl: commanderFetch,
      });
      refreshOutboxState();
      if (outcome.ok) {
        onNotify?.({
          type: 'success',
          text: `Replayed ${outcome.replayed} Queued Offline Action(s)`,
        });
        onReplayed?.(outcome);
      } else {
        onNotify?.({
          type: 'error',
          text: outcome.code === 'OUTBOX_CHAIN_TAMPERED'
            ? 'Offline Outbox Hash-Chain Integrity Failure'
            : `Replayed ${outcome.replayed} Action(s); ${outcome.remaining} Remaining`,
        });
      }
    } catch {
      onNotify?.({ type: 'error', text: 'Unable To Replay Offline Outbox' });
    } finally {
      setReplaying(false);
    }
  };

  if (!isOffline && queuedActions.length === 0) {
    return null;
  }

  const surfaceTitle = surface === 'cashier' ? 'Cashier Cage' : 'Brush Desk';

  return (
    <SatinPanel
      depth="inset"
      role="status"
      data-testid="offline-desk-outbox-banner"
      className="mx-3 my-2 p-3 space-y-2.5 text-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          {isOffline ? (
            <WifiOff className="w-4 h-4 text-[#EF4444] shrink-0" aria-hidden="true" />
          ) : (
            <ShieldCheck className="w-4 h-4 text-[#1054AE] shrink-0" aria-hidden="true" />
          )}
          <div className="min-w-0">
            <span className="font-bold text-[#F2F7FF]">
              {isOffline
                ? `${surfaceTitle} Degraded Offline Mode`
                : `${surfaceTitle} Connection Restored`}
            </span>
            <span className="text-[#BDD0E2] ml-2">
              {queuedActions.length} Hash-Chained Action{queuedActions.length === 1 ? '' : 's'} Queued
              {' · '}
              {cacheMeta.count} Cached Member{cacheMeta.count === 1 ? '' : 's'} Ready
            </span>
          </div>
        </div>

        {!isOffline && queuedActions.length > 0 && (
          <SatinButton
            variant="primary"
            size="sm"
            disabled={replaying}
            onClick={handleReplayOutbox}
            data-testid="replay-offline-outbox-btn"
            className="min-h-[44px] px-3.5 py-2 text-xs font-bold flex items-center gap-1.5"
          >
            {replaying ? (
              <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            ) : (
              <RefreshCw className="w-4 h-4" aria-hidden="true" />
            )}
            {replaying ? 'Replaying Outbox...' : 'Replay Queued Actions'}
          </SatinButton>
        )}
      </div>

      {isOffline && cacheMeta.count > 0 && (
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <Search className="w-4 h-4 text-[#BDD0E2] shrink-0" aria-hidden="true" />
            <SatinInput
              type="search"
              value={lookupQuery}
              onChange={(e) => setLookupQuery(e.target.value)}
              aria-label="Search Offline Cached Members"
              placeholder="Lookup Offline Member By Name, Card Number, Or QR"
              className="w-full min-h-[40px] px-3 py-1.5 text-xs"
            />
          </div>
          {lookupMatches.length > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
              {lookupMatches.map((m) => (
                <SatinPanel
                  key={m.id}
                  depth="row"
                  className="p-2 flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="font-bold text-[#F2F7FF] truncate">{m.name || 'Member'}</div>
                    <div className="text-[#BDD0E2] truncate">
                      {m.member_number ? `#${m.member_number} · ` : ''}
                      {m.is_banned || m.is_self_excluded
                        ? 'Restricted / Excluded'
                        : String(m.membership_tier || 'Standard').toUpperCase()}
                    </div>
                  </div>
                  {typeof onSelectCachedMember === 'function' && !m.is_banned && !m.is_self_excluded && (
                    <SatinButton
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        onSelectCachedMember(m);
                        setLookupQuery('');
                      }}
                      className="min-h-[38px] px-2.5 py-1 text-xs font-semibold shrink-0"
                    >
                      Select
                    </SatinButton>
                  )}
                </SatinPanel>
              ))}
            </div>
          )}
        </div>
      )}
    </SatinPanel>
  );
}
