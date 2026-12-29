/**
 * Offline & Optimistic-Concurrency Conflict Resolution Drawer
 * Lazy-loaded inside CommanderPowerHost via next/dynamic({ ssr: false }).
 *
 * Subscribes to `conflictBus.js` for HTTP 409 CONFLICT writes from `resilientWrite.js`,
 * offering staff 3 clean actions per conflict:
 *  - Keep Local / Force Retry
 *  - Accept Server
 *  - Dismiss
 */
import { useState, useEffect } from 'react';
import { AlertTriangle, X, RefreshCw, Check, Trash2, Loader2 } from 'lucide-react';
import {
  listConflicts,
  resolveConflict,
  subscribeConflicts,
  CONFLICT_EVENT,
} from '../../lib/commander/conflictBus';
import { commanderFetch } from '../../lib/commander/commanderFetch';
import { broadcastChange } from '../../lib/commander/useCommanderSync';
import { SatinDialog } from './shared/Satin';

export default function ConflictResolutionDrawer() {
  const [conflicts, setConflicts] = useState([]);
  const [open, setOpen] = useState(false);
  const [retryingId, setRetryingId] = useState(null);
  const [feedback, setFeedback] = useState(null);

  useEffect(() => {
    setConflicts(listConflicts());
    const unsub = subscribeConflicts((next) => {
      setConflicts(Array.isArray(next) ? next : []);
    });
    const onEvent = () => setConflicts(listConflicts());
    window.addEventListener(CONFLICT_EVENT, onEvent);
    return () => {
      unsub();
      window.removeEventListener(CONFLICT_EVENT, onEvent);
    };
  }, []);

  if (conflicts.length === 0 && !open) return null;

  const handleForceRetry = async (item) => {
    setRetryingId(item.id);
    setFeedback(null);
    try {
      const res = await commanderFetch(item.url, {
        method: item.method || 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Force-Overwrite': 'true',
        },
        body: item.localPayload !== null && item.localPayload !== undefined
          ? JSON.stringify(item.localPayload)
          : undefined,
      });
      if (res.ok) {
        resolveConflict(item.id, 'force_retry');
        broadcastChange('all');
        setFeedback({ type: 'success', text: `Force Retry Succeeded For ${item.label}` });
      } else {
        setFeedback({ type: 'error', text: `Retry Failed (${res.status}) For ${item.label}` });
      }
    } catch {
      setFeedback({ type: 'error', text: 'Connection Error During Force Retry' });
    } finally {
      setRetryingId(null);
    }
  };

  const handleAcceptServer = (item) => {
    resolveConflict(item.id, 'accept_server');
    broadcastChange('all');
    setFeedback({ type: 'success', text: `Accepted Server State For ${item.label}` });
  };

  const handleDismiss = (item) => {
    resolveConflict(item.id, 'dismissed');
  };

  return (
    <>
      {conflicts.length > 0 && !open && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="fixed bottom-16 right-4 z-[84] px-3.5 py-2 rounded-xl bg-[#2A0A0A] border border-[#EF4444] text-xs font-bold text-[#F2F7FF] shadow-2xl flex items-center gap-2 print:hidden"
        >
          <AlertTriangle className="w-4 h-4 text-[#EF4444]" />
          {conflicts.length} Sync Conflict{conflicts.length === 1 ? '' : 's'}
        </button>
      )}

      <SatinDialog
        id="conflict-resolution-drawer"
        open={open}
        onDismiss={() => setOpen(false)}
        label="Offline Conflict Resolution Drawer"
        className="z-[90] justify-end p-0 print:hidden"
        sheetClassName="w-full max-w-lg h-full max-h-none rounded-none p-0 bg-[#0A1829] border-l border-[#445E77] flex flex-col"
      >
            <div className="p-4 border-b border-[#445E77] flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <AlertTriangle className="w-5 h-5 text-[#EF4444]" />
                <div>
                  <h2 className="text-sm font-bold text-white">Offline Conflict Resolution</h2>
                  <p className="text-xs text-[#BDD0E2]">
                    {conflicts.length} Pending Conflict{conflicts.length === 1 ? '' : 's'} Requiring Staff Review
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Close Conflict Drawer"
                className="p-2 rounded-lg bg-[#132A42] border border-[#445E77] text-[#BDD0E2] hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 flex-1 overflow-y-auto space-y-3">
              {feedback && (
                <div
                  className={`rounded-xl px-3 py-2 text-xs font-semibold border ${
                    feedback.type === 'success'
                      ? 'bg-[#0C55C0]/15 border-[#1054AE]/40 text-[#F2F7FF]'
                      : 'bg-[#2A0A0A] border-[#EF4444]/40 text-[#EF4444]'
                  }`}
                >
                  {feedback.text}
                </div>
              )}

              {conflicts.length === 0 ? (
                <p className="text-xs text-[#9FB3C8] text-center py-6">
                  All Offline Conflicts Have Been Resolved.
                </p>
              ) : (
                conflicts.map((item) => (
                  <div
                    key={item.id}
                    className="rounded-xl bg-[#040D18] border border-[#2A4560] p-3.5 space-y-2.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="text-sm font-bold text-white">{item.label}</p>
                        <p className="text-xs text-[#EF4444] mt-0.5">{item.error}</p>
                      </div>
                      <span className="px-2 py-0.5 rounded-full text-xs font-semibold bg-[#132A42] text-[#F2F7FF]">
                        409
                      </span>
                    </div>

                    {item.localPayload && (
                      <div className="rounded-lg bg-[#0A1829] border border-[#2A4560] p-2">
                        <p className="text-xs font-semibold text-[#9FB3C8] mb-1">Local Pending Change</p>
                        <pre className="text-xs font-mono text-[#BDD0E2] overflow-x-auto whitespace-pre-wrap break-all">
                          {JSON.stringify(item.localPayload, null, 2)}
                        </pre>
                      </div>
                    )}

                    {item.serverState && (
                      <div className="rounded-lg bg-[#0A1829] border border-[#2A4560] p-2">
                        <p className="text-xs font-semibold text-[#9FB3C8] mb-1">Latest Server State</p>
                        <pre className="text-xs font-mono text-[#F2F7FF] overflow-x-auto whitespace-pre-wrap break-all">
                          {JSON.stringify(item.serverState, null, 2)}
                        </pre>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="button"
                        disabled={retryingId === item.id}
                        onClick={() => handleForceRetry(item)}
                        className="px-3 py-1.5 rounded-lg bg-[#0C55C0] hover:bg-[#1054AE] text-white text-xs font-bold flex items-center gap-1.5 disabled:opacity-50"
                      >
                        {retryingId === item.id ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <RefreshCw className="w-3.5 h-3.5" />
                        )}
                        Keep Local / Force Retry
                      </button>
                      <button
                        type="button"
                        onClick={() => handleAcceptServer(item)}
                        className="px-3 py-1.5 rounded-lg bg-[#0C55C0] hover:bg-[#285681] text-white text-xs font-bold flex items-center gap-1"
                      >
                        <Check className="w-3.5 h-3.5" />
                        Accept Server
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDismiss(item)}
                        className="px-2.5 py-1.5 rounded-lg bg-[#132A42] border border-[#445E77] text-[#BDD0E2] hover:text-white text-xs font-semibold flex items-center gap-1"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Dismiss
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
      </SatinDialog>
    </>
  );
}
