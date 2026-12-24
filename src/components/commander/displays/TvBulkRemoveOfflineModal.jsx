/**
 * Bulk Remove Offline TVs & Devices Modal (Dynamically loaded ssr: false)
 *
 * Lets Owners and Managers remove multiple offline or stale TV sticks / devices
 * in one verified batch via DELETE /api/commander/displays.
 */
import { useEffect, useMemo, useState } from 'react';
import { Trash2, WifiOff, Loader2, X, CheckSquare, Square } from 'lucide-react';
import { SatinButton, SatinDialog } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray } from '../../../lib/commander/apiShape';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import { broadcastTvSignal } from '../../../lib/commander/tvRealtime';

export default function TvBulkRemoveOfflineModal({
  open = false,
  venueId = null,
  devices = [],
  formatSeen,
  onClose,
  onRemoved,
  onToast,
}) {
  const offlineDevices = useMemo(
    () => (Array.isArray(devices) ? devices : []).filter((d) => d && !d.is_online),
    [devices]
  );

  const [choices, setSelectedIds] = useState([]);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    if (!open) return;
    setErrorMsg('');
    setSelectedIds([]);
  }, [open, venueId]);

  useEffect(() => {
    const offline = new Set(offlineDevices.map(d => d.device_id));
    setSelectedIds(prev => prev.every(id => offline.has(id)) ? prev : prev.filter(id => offline.has(id)));
  }, [offlineDevices]);

  if (!open) return null;

  const selectedIds = choices.filter(id => offlineDevices.some(d => d.device_id === id));
  const selectedSet = new Set(selectedIds);
  const toggleOne = (id) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };
  const selectAll = () => setSelectedIds(offlineDevices.map((d) => d.device_id));
  const clearAll = () => setSelectedIds([]);

  const handleBulkRemove = async () => {
    if (!venueId || selectedIds.length === 0 || busy) return;
    setBusy(true);
    setErrorMsg('');
    try {
      const res = await commanderFetch('/api/commander/displays', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId, device_ids: selectedIds }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        const msg = typeof json?.error === 'string'
          ? json.error
          : (json?.error?.message || 'Failed To Remove Selected Devices');
        setErrorMsg(msg);
        onToast?.({ type: 'error', text: msg });
        return;
      }
      const apiRemoved = asArray(apiData(json).removed_ids);
      const removedIds = apiRemoved.filter(id => selectedIds.includes(id));
      if (!removedIds.length) {
        setErrorMsg('Removal Unconfirmed. Refresh Devices Before Trying Again.');
        return;
      }
      broadcastChange('displays');
      for (const did of removedIds) {
        broadcastTvSignal(venueId, 'config', { device_id: did, removed: true, unpaired: true });
      }
      onToast?.({
        type: 'success',
        text: `${removedIds.length} ${removedIds.length === 1 ? 'Offline Device' : 'Offline Devices'} Removed${removedIds.length < selectedIds.length ? " · Recently Active Or Changed Devices Kept" : ""}`,
      });
      await onRemoved?.(removedIds);
      onClose?.();
    } catch {
      setErrorMsg('Network Error Removing Selected Devices');
      onToast?.({ type: 'error', text: 'Network Error Removing Selected Devices' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <SatinDialog
      id="tv-bulk-remove-modal"
      open={open}
      onDismiss={busy ? undefined : onClose}
      label="Remove Offline TVs And Devices"
      tone="danger"
      sheetClassName="max-w-xl w-full p-0 overflow-hidden"
    >
      <div data-testid="tv-bulk-remove-modal" className="bg-[#0A1829] text-[#F2F7FF]">
        <div className="px-5 py-4 bg-[#040D18] border-b border-[#445E77]/70 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-base font-bold text-[#FFFFFF] flex items-center gap-2">
              <Trash2 className="w-4 h-4 text-[#EF4444] shrink-0" aria-hidden="true" />
              Remove Offline TVs &amp; Devices
            </h3>
            <p className="text-xs text-[#9FB3C8] mt-0.5">
              Only Remove Retired Devices. Removal Erases Settings And Requires Pairing Again. For A Missing TV, Reopen Commander TV On The Stick First.
            </p>
          </div>
          <SatinButton
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={onClose}
            aria-label="Close Remove Offline TVs"
            className="min-h-[44px] sm:min-h-[36px] px-2"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </SatinButton>
        </div>

        <div className="p-5 space-y-3 max-h-[65vh] overflow-y-auto">
          {errorMsg && (
            <p role="alert" className="rounded-xl border border-[#EF4444]/60 bg-[#2A0A0A] px-3.5 py-2.5 text-xs font-semibold text-[#EF4444]">
              {errorMsg}
            </p>
          )}

          {offlineDevices.length === 0 ? (
            <p className="text-sm text-[#BDD0E2] py-4 text-center">
              All Paired TVs And Devices Are Currently Online.
            </p>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[#BDD0E2]">
                  {selectedIds.length} Of {offlineDevices.length} Offline Selected
                </span>
                <div className="flex items-center gap-2">
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    disabled={busy}
                    onClick={selectAll}
                    className="min-h-[44px] sm:min-h-[32px] px-2.5 text-xs font-semibold"
                  >
                    Select All Offline
                  </SatinButton>
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    disabled={busy}
                    onClick={clearAll}
                    className="min-h-[44px] sm:min-h-[32px] px-2.5 text-xs font-semibold"
                  >
                    Clear Selection
                  </SatinButton>
                </div>
              </div>

              <div className="space-y-2">
                {offlineDevices.map((dev) => {
                  const checked = selectedSet.has(dev.device_id);
                  const isTv = ['tv', 'monitor', 'projector'].includes(String(dev.device_type || '').toLowerCase());
                  const seenText = typeof formatSeen === 'function' ? formatSeen(dev.last_heartbeat) : '';
                  return (
                    <label
                      key={dev.device_id}
                      data-testid={`bulk-remove-row-${dev.device_id}`}
                      className={`flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 cursor-pointer transition-colors ${
                        checked
                          ? 'bg-[#2A0A0A]/40 border-[#EF4444]/60'
                          : 'bg-[#040D18] border-[#445E77]/60'
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={busy}
                          onChange={() => toggleOne(dev.device_id)}
                          aria-label={`Select ${dev.device_name || dev.device_id} For Removal`}
                          className="sr-only"
                        />
                        {checked
                          ? <CheckSquare className="w-4 h-4 text-[#EF4444] shrink-0" aria-hidden="true" />
                          : <Square className="w-4 h-4 text-[#7F97B0] shrink-0" aria-hidden="true" />}
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-xs font-bold text-[#FFFFFF] truncate">
                              {dev.device_name || dev.device_id}
                            </span>
                            <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-[#132A42] text-[#BDD0E2]">
                              {isTv ? 'Wall TV' : 'Tablet'}
                            </span>
                          </div>
                          <p className="text-[11px] text-[#9FB3C8] flex flex-wrap items-center gap-1.5 mt-0.5">
                            <WifiOff className="w-3 h-3 text-[#EF4444]" aria-hidden="true" />
                            <span>{seenText ? `Last Seen ${seenText}` : 'Offline: Never Connected'}</span>
                            <span>&middot;</span>
                            <span className="font-mono">{dev.device_id}</span>
                          </p>
                        </div>
                      </div>
                    </label>
                  );
                })}
              </div>
            </>
          )}
        </div>

        <div className="px-5 py-3.5 bg-[#040D18] border-t border-[#445E77]/70 flex flex-wrap items-center justify-end gap-2">
          <SatinButton
            variant="secondary"
            size="sm"
            disabled={busy}
            onClick={onClose}
            className="min-h-[44px] sm:min-h-[40px] px-4 text-xs font-semibold"
          >
            Cancel
          </SatinButton>
          <SatinButton
            variant="danger"
            size="sm"
            disabled={busy || selectedIds.length === 0}
            data-testid="confirm-bulk-remove-btn"
            onClick={handleBulkRemove}
            className="min-h-[44px] sm:min-h-[40px] px-4 text-xs font-bold inline-flex items-center gap-1.5"
          >
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />}
            {busy ? 'Removing...' : `Remove Selected (${selectedIds.length})`}
          </SatinButton>
        </div>
      </div>
    </SatinDialog>
  );
}
