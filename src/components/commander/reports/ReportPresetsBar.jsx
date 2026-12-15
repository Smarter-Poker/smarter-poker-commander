/**
 * ReportPresetsBar
 *
 * Compact toolbar for Saved Report Filter Presets (GET/POST/DELETE /api/commander/reports/presets)
 * and the Owner Board Packet (Print / PDF) executive export (/api/commander/reports/board-packet).
 * Uses only SatinButton / SatinChip primitives with 44px minimum touch targets.
 */
import { useState, useEffect, useCallback } from 'react';
import { Bookmark, FileText, Loader2, Plus, Trash2, Check } from 'lucide-react';
import { SatinButton, SatinChip, SatinPanel } from '../shared/Satin';
import styles from './CobaltReports.module.css';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiError, apiFailed, asArray, readJson } from '../../../lib/commander/apiShape';

export default function ReportPresetsBar({
  venueId,
  reportKey,
  currentFilters = {},
  onApplyPreset,
  boardPacketParams = null,
  showBoardPacket = true,
  className = '',
}) {
  const [presets, setPresets] = useState([]);
  const [activePresetId, setActivePresetId] = useState('');
  const [adding, setAdding] = useState(false);
  const [presetName, setPresetName] = useState('');
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState('');
  const [loadingPacket, setLoadingPacket] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');

  const loadPresets = useCallback(async (signal) => {
    if (!venueId || !reportKey) return;
    try {
      const params = new URLSearchParams({
        venue_id: String(venueId),
        report_key: String(reportKey),
      });
      const res = await commanderFetch(`/api/commander/reports/presets?${params.toString()}`, { signal });
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (!apiFailed(res, json)) {
        const list = asArray(apiData(json).presets);
        setPresets(list);
      }
    } catch (err) {
      if (err?.name === 'AbortError') return;
      // Non-fatal: presets bar degrades quietly if unavailable
    }
  }, [venueId, reportKey]);

  useEffect(() => {
    const controller = new AbortController();
    loadPresets(controller.signal);
    return () => controller.abort();
  }, [loadPresets]);

  useEffect(() => {
    if (!statusMessage && !errorMessage) return undefined;
    const t = setTimeout(() => {
      setStatusMessage('');
      setErrorMessage('');
    }, 4000);
    return () => clearTimeout(t);
  }, [statusMessage, errorMessage]);

  const handleSavePreset = async (e) => {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    const trimmed = presetName.trim();
    if (!trimmed || !venueId || saving) return;
    setSaving(true);
    setErrorMessage('');
    try {
      const res = await commanderFetch('/api/commander/reports/presets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          name: trimmed,
          report_key: reportKey,
          filters: currentFilters,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setErrorMessage(apiError(res, json, 'Save Preset'));
        return;
      }
      const payload = apiData(json);
      const nextList = asArray(payload.presets);
      if (nextList.length > 0) {
        setPresets(nextList);
      } else if (payload.preset) {
        setPresets((prev) => [payload.preset, ...prev]);
      }
      if (payload.preset?.id) setActivePresetId(payload.preset.id);
      setPresetName('');
      setAdding(false);
      setStatusMessage(`Saved Preset "${trimmed}"`);
    } catch {
      setErrorMessage('Could Not Save Report Preset');
    } finally {
      setSaving(false);
    }
  };

  const handleDeletePreset = async (preset) => {
    if (!preset?.id || !venueId || deletingId) return;
    setDeletingId(preset.id);
    setErrorMessage('');
    try {
      const params = new URLSearchParams({
        venue_id: String(venueId),
        id: String(preset.id),
      });
      const res = await commanderFetch(`/api/commander/reports/presets?${params.toString()}`, {
        method: 'DELETE',
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setErrorMessage(apiError(res, json, 'Delete Preset'));
        return;
      }
      setPresets((prev) => prev.filter((p) => p.id !== preset.id));
      if (activePresetId === preset.id) setActivePresetId('');
      setStatusMessage(`Removed Preset "${preset.name}"`);
    } catch {
      setErrorMessage('Could Not Delete Report Preset');
    } finally {
      setDeletingId('');
    }
  };

  const handleApply = (preset) => {
    if (!preset) return;
    setActivePresetId(preset.id);
    if (typeof onApplyPreset === 'function') {
      onApplyPreset(preset.filters || {}, preset);
    }
    setStatusMessage(`Applied Preset "${preset.name}"`);
  };

  const handleOpenBoardPacket = async () => {
    if (!venueId || loadingPacket) return;
    setLoadingPacket(true);
    setErrorMessage('');
    try {
      const params = new URLSearchParams({ venue_id: String(venueId) });
      const bp = boardPacketParams && typeof boardPacketParams === 'object' ? boardPacketParams : {};
      if (bp.range) params.set('range', String(bp.range));
      if (bp.range === 'custom' && bp.start && bp.end) {
        params.set('start', String(bp.start));
        params.set('end', String(bp.end));
      }
      const res = await commanderFetch(`/api/commander/reports/board-packet?${params.toString()}`);
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setErrorMessage(apiError(res, json, 'Owner Board Packet'));
        return;
      }
      const html = apiData(json).html;
      if (!html) {
        setErrorMessage('Owner Board Packet Returned No Document');
        return;
      }
      const { openOwnerBoardPacketPrint } = await import('../../../lib/commander/ownerBoardPacket');
      const opened = openOwnerBoardPacketPrint(html);
      if (!opened) {
        setErrorMessage('Allow Pop-Ups To Print The Owner Board Packet');
      }
    } catch {
      setErrorMessage('Could Not Generate Owner Board Packet');
    } finally {
      setLoadingPacket(false);
    }
  };

  return (
    <SatinPanel
      depth="inset"
      className={`${styles.presetsPanel} ${className}`}
      data-report-presets-bar=""
    >
      <div className={styles.presetsHeader}>
        <div className={styles.reportControlMeta}>
          <strong className="inline-flex items-center gap-1.5 shrink-0">
            <Bookmark className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Saved Presets</span>
          </strong>

          {presets.length === 0 && !adding && (
            <span className="text-xs text-[#93A9C0]">No Saved Presets Yet</span>
          )}
          {presets.length > 0 && <span>{presets.length} Saved</span>}
        </div>
        <div className={styles.reportControlActions}>
          {!adding && (
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={() => setAdding(true)}
              className="min-h-[44px] px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
            >
              <Plus className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
              <span>Save Preset</span>
            </SatinButton>
          )}
        {showBoardPacket && (
          <SatinButton
            variant="primary"
            size="sm"
            onClick={handleOpenBoardPacket}
            disabled={!venueId || loadingPacket || Boolean(boardPacketParams?.disabled)}
            className="min-h-[44px] px-3.5 py-2 text-xs font-semibold flex items-center gap-1.5 shrink-0"
          >
            {loadingPacket
              ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
              : <FileText className="w-3.5 h-3.5" aria-hidden="true" />}
            <span>Owner Board Packet (Print / PDF)</span>
          </SatinButton>
        )}
        </div>
      </div>

      {presets.length > 0 && (
        <div className={styles.presetList} role="group" aria-label="Saved Report Presets">
          {presets.map((preset) => (
            <div key={preset.id} className={styles.presetItem}>
              <SatinChip
                selected={activePresetId === preset.id}
                onClick={() => handleApply(preset)}
                className="min-h-[44px] px-3 py-1.5 text-xs font-semibold"
              >
                {preset.name}
              </SatinChip>
              <SatinButton
                variant="ghost"
                size="sm"
                onClick={() => handleDeletePreset(preset)}
                disabled={deletingId === preset.id}
                className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center"
                aria-label={`Delete Preset ${preset.name}`}
              >
                <Trash2 className="w-3.5 h-3.5 text-[#BDD0E2]" aria-hidden="true" />
              </SatinButton>
            </div>
          ))}
        </div>
      )}

      {adding && (
        <form onSubmit={handleSavePreset} aria-label="Save Report Preset" className="flex flex-wrap items-center gap-2 pt-1">
          <input
            type="text"
            value={presetName}
            onChange={(e) => setPresetName(e.target.value)}
            maxLength={80}
            placeholder="Preset Name (E.G. Friday Night 30d)..."
            aria-label="New Preset Name"
            className="flex-1 min-w-[180px] min-h-[44px] px-3 py-2 rounded-lg bg-[#132A42] border border-[#5A7590] text-xs text-[#F2F7FF] placeholder-[#93A9C0] focus:border-[#1054AE] focus:outline-none"
          />
          <SatinButton
            type="submit"
            variant="primary"
            size="sm"
            disabled={saving || !presetName.trim()}
            className="min-h-[44px] px-3.5 py-2 text-xs font-semibold flex items-center gap-1.5"
          >
            {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <Check className="w-3.5 h-3.5" aria-hidden="true" />}
            <span>Save</span>
          </SatinButton>
          <SatinButton
            variant="ghost"
            size="sm"
            onClick={() => { setAdding(false); setPresetName(''); }}
            className="min-h-[44px] px-3 py-2 text-xs font-semibold"
          >
            Cancel
          </SatinButton>
        </form>
      )}

      {statusMessage && (
        <p role="status" className="text-xs font-semibold text-[#F2F7FF]">{statusMessage}</p>
      )}
      {errorMessage && (
        <p role="alert" className="text-xs font-semibold text-[#FCA5A5]">{errorMessage}</p>
      )}
    </SatinPanel>
  );
}
