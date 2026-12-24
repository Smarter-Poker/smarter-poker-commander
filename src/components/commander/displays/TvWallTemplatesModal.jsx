/**
 * Multi-Venue TV Wall Templates Modal (Lazy-Loaded)
 *
 * Exports the current room's TV wall blueprint (playlists, zones, schedules,
 * audio profiles, bilingual mode, theme colors) as secret-free JSON, saves
 * named blueprints, and imports/clones blueprints cleanly to this or another
 * manager-owned venue via GET/POST /api/commander/displays/templates.
 */
import { copyText } from '../../../lib/commander/copyText';
import { useState, useEffect, useCallback } from 'react';
import { Copy, Download, Upload, Layers, X, Loader2, CheckCircle2, Save } from 'lucide-react';
import { SatinButton, SatinDialog, SatinPanel } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray } from '../../../lib/commander/apiShape';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import { broadcastTvSignal } from '../../../lib/commander/tvRealtime';

export default function TvWallTemplatesModal({
  open = true,
  venueId,
  onClose,
  onApplied,
  onToast,
  onCopy,
}) {
  const [blueprint, setBlueprint] = useState(null);
  const [savedTemplates, setSavedTemplates] = useState([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState('');
  const [templateName, setTemplateName] = useState('Main Poker Room Wall Blueprint');
  const [importJson, setImportJson] = useState('');
  const [targetVenueId, setTargetVenueId] = useState('');
  const [includeSlides, setIncludeSlides] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [statusMsg, setStatusMsg] = useState('');

  const loadTemplates = useCallback(async (signal) => {
    if (!open || !venueId) return;
    setLoading(true);
    setErrorMsg('');
    try {
      const res = await commanderFetch(
        `/api/commander/displays/templates?venue_id=${encodeURIComponent(venueId)}`,
        signal ? { signal } : {}
      );
      const json = await res.json().catch(() => null);
      if (signal?.aborted) return;
      if (!res.ok || !json?.success) {
        const msg = typeof json?.error === 'string'
          ? json.error
          : (json?.error?.message || 'Manager Or Owner Role Required For Wall Templates');
        setErrorMsg(msg);
        return;
      }
      const d = apiData(json);
      setBlueprint(d.blueprint || null);
      setSavedTemplates(asArray(d.saved_templates));
      if (d.blueprint && !importJson) {
        setImportJson(JSON.stringify(d.blueprint, null, 2));
      }
    } catch (err) {
      if (err?.name !== 'AbortError') {
        setErrorMsg('Could Not Load TV Wall Templates');
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [open, venueId]);

  useEffect(() => {
    if (!open || !venueId) return undefined;
    const ctrl = new AbortController();
    loadTemplates(ctrl.signal);
    return () => ctrl.abort();
  }, [open, venueId, loadTemplates]);

  const handleDownloadJson = () => {
    if (!blueprint || typeof window === 'undefined') return;
    const named = { ...blueprint, name: templateName.trim() || blueprint.name };
    const blob = new Blob([JSON.stringify(named, null, 2)], { type: 'application/json;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `tv-wall-template-${venueId || 'room'}.json`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => {
      try { URL.revokeObjectURL(url); } catch { /* ignore */ }
    }, 1000);
    setStatusMsg('Wall Blueprint JSON Downloaded');
  };

  const handleCopyJson = async () => {
    if (!blueprint) return;
    const named = { ...blueprint, name: templateName.trim() || blueprint.name };
    const text = JSON.stringify(named, null, 2);
    setStatusMsg('');
    setErrorMsg('');
    const ok = onCopy ? await onCopy(text, 'TV Wall Template JSON Copied') : await copyText(text);
    if (ok) setStatusMsg('Wall Blueprint Copied To Clipboard');
    else setErrorMsg('Could Not Copy Blueprint. Download The JSON Instead.');
  };

  const handleSaveTemplate = async () => {
    if (!blueprint || !venueId || busy) return;
    setBusy('save');
    setErrorMsg('');
    setStatusMsg('');
    try {
      const payload = { ...blueprint, name: templateName.trim() || blueprint.name };
      const res = await commanderFetch('/api/commander/displays/templates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId, action: 'save', template: payload }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        const msg = typeof json?.error === 'string'
          ? json.error
          : (json?.error?.message || 'Failed To Save Wall Template');
        setErrorMsg(msg);
        return;
      }
      const d = apiData(json);
      setSavedTemplates(asArray(d.saved_templates));
      setStatusMsg(`Saved Wall Template: ${payload.name}`);
      onToast?.({ type: 'success', text: `Wall Template Saved: ${payload.name}` });
    } catch {
      setErrorMsg('Network Error Saving Wall Template');
    } finally {
      setBusy('');
    }
  };

  const handleApplyTemplate = async (templateObj = null) => {
    if (!venueId || busy) return;
    let parsed = templateObj;
    if (!parsed) {
      try {
        parsed = JSON.parse(importJson);
      } catch {
        setErrorMsg('Enter Valid JSON Before Applying A Wall Template');
        return;
      }
    }
    setBusy('apply');
    setErrorMsg('');
    setStatusMsg('');
    try {
      const res = await commanderFetch('/api/commander/displays/templates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          target_venue_id: targetVenueId.trim() || venueId,
          action: 'apply',
          include_slides: includeSlides,
          template: parsed,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        const msg = typeof json?.error === 'string'
          ? json.error
          : (json?.error?.message || 'Failed To Apply Wall Template');
        setErrorMsg(msg);
        onToast?.({ type: 'error', text: msg });
        return;
      }
      const d = apiData(json);
      const count = Number(d.applied_count) || 0;
      const msg = `Applied Wall Template To ${count} ${count === 1 ? 'TV' : 'TVs'}`;
      setStatusMsg(msg);
      broadcastChange('displays');
      broadcastTvSignal(targetVenueId.trim() || venueId, 'config', { template_applied: true });
      onToast?.({ type: 'success', text: msg });
      await onApplied?.();
    } catch {
      setErrorMsg('Network Error Applying Wall Template');
    } finally {
      setBusy('');
    }
  };

  if (!open) return null;

  return (
    <SatinDialog
      id="tv-wall-templates"
      open
      onDismiss={onClose}
      labelledBy="tv-wall-templates-title"
      className="fixed inset-0 z-50 bg-black/75 flex items-end sm:items-center justify-center p-0 sm:p-4"
      sheetClassName="w-full sm:max-w-3xl max-h-[90vh] rounded-t-2xl sm:rounded-2xl border border-[#445E77] flex flex-col overflow-hidden"
      style={{ background: '#0A1829' }}
    >
      <div className="px-4 py-3.5 border-b border-[#2A4560] bg-[#040D18] flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <Layers className="w-5 h-5 text-[#F2F7FF] shrink-0" aria-hidden="true" />
          <div className="min-w-0">
            <h2 id="tv-wall-templates-title" className="text-base font-bold text-[#FFFFFF] truncate">
              Multi-Venue TV Wall Templates &amp; Edge Failover
            </h2>
            <p className="text-xs text-[#BDD0E2]">
              Export Secret-Free Wall Blueprints And Clone Playlists, Zones, Schedules, And Themes Across Clubs
            </p>
          </div>
        </div>
        <SatinButton
          variant="ghost"
          onClick={onClose}
          aria-label="Close TV Wall Templates"
          className="min-w-[44px] min-h-[44px] p-0 flex items-center justify-center"
        >
          <X className="w-5 h-5 text-[#BDD0E2]" aria-hidden="true" />
        </SatinButton>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {errorMsg && (
          <p role="alert" className="rounded-xl border border-[#EF4444]/60 bg-[#2A0A0A] px-3.5 py-2.5 text-xs font-semibold text-[#EF4444]">
            {errorMsg}
          </p>
        )}
        {statusMsg && (
          <p role="status" className="rounded-xl border border-[#1054AE]/60 bg-[#132A42] px-3.5 py-2.5 text-xs font-semibold text-[#F2F7FF] flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
            {statusMsg}
          </p>
        )}

        {/* Export Current Room Blueprint */}
        <SatinPanel depth="inset" className="rounded-xl p-3.5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-[#FFFFFF]">Export Current Wall Blueprint</h3>
              <p className="text-xs text-[#9FB3C8]">
                {loading
                  ? 'Reading Room TV Fleet...'
                  : `${asArray(blueprint?.slots).length} TV Slots · Device IDs And Secrets Automatically Stripped`}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <SatinButton
                variant="secondary"
                size="sm"
                disabled={!blueprint || loading}
                onClick={handleCopyJson}
                data-testid="copy-wall-template-btn"
                className="min-h-[44px] sm:min-h-[40px] px-3 text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                Copy JSON
              </SatinButton>
              <SatinButton
                variant="secondary"
                size="sm"
                disabled={!blueprint || loading}
                onClick={handleDownloadJson}
                className="min-h-[44px] sm:min-h-[40px] px-3 text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                Download Blueprint
              </SatinButton>
            </div>
          </div>

          <div className="flex flex-wrap items-end gap-2">
            <div className="flex-1 min-w-[200px]">
              <label htmlFor="wall-template-name" className="block text-xs font-semibold text-[#BDD0E2] mb-1">
                Blueprint Name
              </label>
              <input
                id="wall-template-name"
                type="text"
                maxLength={80}
                value={templateName}
                onChange={(e) => setTemplateName(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-[#040D18] border border-[#445E77] text-xs text-[#FFFFFF]"
              />
            </div>
            <SatinButton
              variant="primary"
              size="sm"
              disabled={!blueprint || Boolean(busy)}
              onClick={handleSaveTemplate}
              data-testid="save-wall-template-btn"
              className="min-h-[44px] sm:min-h-[40px] px-3.5 text-xs font-bold inline-flex items-center gap-1.5"
            >
              {busy === 'save' ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <Save className="w-3.5 h-3.5" aria-hidden="true" />}
              Save Blueprint
            </SatinButton>
          </div>
        </SatinPanel>

        {/* Saved Templates */}
        {savedTemplates.length > 0 && (
          <div className="space-y-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-[#BDD0E2]">Saved Room Blueprints</h3>
            {savedTemplates.map((tpl, idx) => (
              <div
                key={`${tpl.name}-${idx}`}
                className="rounded-xl bg-[#040D18] border border-[#2A4560] px-3.5 py-2.5 flex items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <p className="text-xs font-bold text-[#FFFFFF] truncate">{tpl.name}</p>
                  <p className="text-[11px] text-[#9FB3C8]">
                    {asArray(tpl.slots).length} TV Slots · Bilingual: {tpl.room_settings?.bilingual_tv_mode || 'off'}
                  </p>
                  {tpl.slot_warning && (
                    <p data-testid="wall-template-slot-warning" className="text-[11px] font-semibold text-[#EF4444] mt-0.5">
                      {tpl.slot_warning}
                    </p>
                  )}
                </div>
                <SatinButton
                  variant="secondary"
                  size="sm"
                  disabled={Boolean(busy)}
                  onClick={() => handleApplyTemplate(tpl)}
                  className="min-h-[44px] sm:min-h-[38px] px-3 text-xs font-bold"
                >
                  Apply Saved
                </SatinButton>
              </div>
            ))}
          </div>
        )}

        {/* Import / Clone Blueprint */}
        <SatinPanel depth="inset" className="rounded-xl p-3.5 space-y-3">
          <h3 className="text-sm font-bold text-[#FFFFFF] flex items-center gap-1.5">
            <Upload className="w-4 h-4 text-[#1054AE]" aria-hidden="true" />
            Import Or Clone Blueprint To Club
          </h3>
          <div>
            <label htmlFor="wall-template-json" className="block text-xs font-semibold text-[#BDD0E2] mb-1">
              Blueprint JSON
            </label>
            <textarea
              id="wall-template-json"
              rows={6}
              value={importJson}
              onChange={(e) => setImportJson(e.target.value)}
              placeholder='{"schema_version":1,"name":"Club Wall","slots":[]}'
              className="w-full px-3 py-2 rounded-lg bg-[#040D18] border border-[#445E77] text-xs font-mono text-[#F2F7FF]"
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
            <div>
              <label htmlFor="wall-template-target-venue" className="block text-xs font-semibold text-[#BDD0E2] mb-1">
                Target Venue ID (Optional For Multi-Club Clone)
              </label>
              <input
                id="wall-template-target-venue"
                type="text"
                value={targetVenueId}
                onChange={(e) => setTargetVenueId(e.target.value)}
                placeholder={`Current Venue (${venueId || ''})`}
                className="w-full px-3 py-2 rounded-lg bg-[#040D18] border border-[#445E77] text-xs text-[#FFFFFF]"
              />
            </div>
            <label className="flex items-center gap-2 text-xs font-semibold text-[#F2F7FF] min-h-[38px]">
              <input
                type="checkbox"
                checked={includeSlides}
                onChange={(e) => setIncludeSlides(e.target.checked)}
              />
              Include Venue Flyer &amp; Sponsor Slides
            </label>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <a
              href="/tv-failover.html"
              target="_blank"
              rel="noopener noreferrer"
              className="text-xs font-semibold text-[#BDD0E2] underline"
            >
              Preview Static Edge Failover Page
            </a>
            <SatinButton
              variant="primary"
              size="sm"
              disabled={Boolean(busy) || !importJson.trim()}
              onClick={() => handleApplyTemplate(null)}
              data-testid="apply-wall-template-btn"
              className="min-h-[44px] sm:min-h-[42px] px-4 text-xs font-bold inline-flex items-center gap-1.5"
            >
              {busy === 'apply' && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
              Apply Wall Blueprint
            </SatinButton>
          </div>
        </SatinPanel>
      </div>
    </SatinDialog>
  );
}
