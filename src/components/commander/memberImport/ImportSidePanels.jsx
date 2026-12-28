/**
 * Member Import side panels (2026-12-28, wave 2), shown on Step 1 of
 * /commander/member-import:
 *
 *  - ImportHistoryPanel: the club's recent imports with a 72-hour Undo that
 *    needs a second manager or owner PIN and keeps any member already used.
 *  - ImportSafetyPanel: the owner's switches for imported opening balances
 *    (owner approval only, alert above a dollar amount).
 *
 * No emoji (per /no-emoji-commander).
 */
import { useCallback, useEffect, useState } from 'react';
import { History, RotateCcw, ShieldCheck, Loader2 } from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, readJson } from '../../../lib/commander/apiShape';

function errText(json, fallback) {
  if (typeof json?.error === 'string' && json.error) return json.error;
  if (typeof json?.error?.message === 'string' && json.error.message) return json.error.message;
  return fallback;
}

function when(iso) {
  const t = Date.parse(String(iso || ''));
  if (!Number.isFinite(t)) return '';
  return new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

export function ImportHistoryPanel({ venueId, refreshKey = 0 }) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [imports, setImports] = useState([]);
  const [undoFor, setUndoFor] = useState('');
  const [pin, setPin] = useState('');
  const [undoBusy, setUndoBusy] = useState(false);
  const [undoResult, setUndoResult] = useState(null);

  const load = useCallback(async () => {
    if (!venueId) return;
    setLoading(true);
    setError('');
    try {
      const res = await commanderFetch(`/api/commander/members/import-history?venue_id=${encodeURIComponent(venueId)}`);
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        setError(errText(json, 'Could Not Load Recent Imports'));
        return;
      }
      setImports(Array.isArray(apiData(json)?.imports) ? apiData(json).imports : []);
    } catch {
      setError('Could Not Load Recent Imports');
    } finally {
      setLoading(false);
    }
  }, [venueId]);

  useEffect(() => { if (open) load(); }, [open, load, refreshKey]);

  const undo = async (sessionId) => {
    if (!/^\d{4,6}$/.test(pin) || undoBusy) return;
    setUndoBusy(true);
    setUndoResult(null);
    try {
      const res = await commanderFetch('/api/commander/members/import-history', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId, action: 'rollback', import_session_id: sessionId, approver_pin: pin }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        setUndoResult({ ok: false, text: errText(json, `Undo Failed (${res.status})`) });
        return;
      }
      const d = apiData(json) || {};
      setUndoResult({ ok: true, text: `Removed ${d.removed_count || 0} Members. Kept ${d.kept_count || 0} That Were Already In Use Or Protected.` });
      setUndoFor('');
      setPin('');
      load();
    } catch {
      setUndoResult({ ok: false, text: 'Undo Failed. Nothing Was Removed That You Cannot See In Members.' });
    } finally {
      setUndoBusy(false);
    }
  };

  return (
    <div data-testid="import-history-panel" className="bg-[#0A1829] border border-[#445E77] rounded-xl p-3.5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <History className="w-4 h-4 text-[#F2F7FF]" />
          <span className="text-xs font-bold text-[#F2F7FF]">Recent Imports</span>
        </div>
        <SatinButton
          variant="secondary"
          size="sm"
          type="button"
          pressed={open}
          onClick={() => setOpen((v) => !v)}
          className="min-h-[44px] sm:min-h-[36px] px-3 text-xs font-semibold"
        >
          {open ? 'Hide Recent Imports' : 'Show Recent Imports'}
        </SatinButton>
      </div>
      {open && (
        <div className="space-y-2">
          {loading && (
            <p className="text-xs text-[#BDD0E2] flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" /> Loading Recent Imports...</p>
          )}
          {error && <p className="text-xs text-[#EF4444]" role="alert">{error}</p>}
          {!loading && !error && imports.length === 0 && (
            <p className="text-xs text-[#BDD0E2]">No Imports In The Last 30 Days.</p>
          )}
          {undoResult && (
            <p className={`text-xs ${undoResult.ok ? 'text-[#F2F7FF]' : 'text-[#EF4444]'}`} role="status">{undoResult.text}</p>
          )}
          {imports.map((imp) => (
            <div key={imp.import_session_id} className="bg-[#132A42] rounded-lg p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-xs font-semibold text-white">
                    {imp.file_label || 'Member Import'}{imp.training_batch ? ' (Training)' : ''}
                  </p>
                  <p className="text-[11px] text-[#BDD0E2]">
                    {when(imp.finished_at)} By {imp.performed_by_name || 'Staff'} - {imp.imported} Imported, {imp.updated} Updated, {imp.skipped} Skipped, {imp.failed} Errors
                  </p>
                </div>
                {imp.rolled_back ? (
                  <span className="text-[11px] font-semibold text-[#BDD0E2]">Undone ({imp.removed_count} Removed)</span>
                ) : imp.can_undo ? (
                  <SatinButton
                    variant="danger"
                    size="sm"
                    type="button"
                    onClick={() => { setUndoFor(undoFor === imp.import_session_id ? '' : imp.import_session_id); setPin(''); setUndoResult(null); }}
                    className="min-h-[44px] sm:min-h-[36px] px-3 text-xs font-semibold inline-flex items-center gap-1"
                  >
                    <RotateCcw className="w-3.5 h-3.5" /> Undo Import
                  </SatinButton>
                ) : null}
              </div>
              {undoFor === imp.import_session_id && (
                <div className="space-y-2">
                  <p className="text-[11px] text-[#BDD0E2]">
                    Undo Removes The {imp.created_count} Members This Import Created, Except Any Already Used, Edited, Linked To A Player Account, Banned Or Self-Excluded. Updated Members Are Not Changed Back.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <input
                      type="password"
                      inputMode="numeric"
                      autoComplete="off"
                      maxLength={6}
                      aria-label="Second Manager Or Owner PIN To Undo"
                      placeholder="Second Manager / Owner PIN"
                      value={pin}
                      onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      className="flex-1 min-w-[160px] px-3 py-2 rounded-lg bg-[#040D18] border border-[#5A7590] text-sm font-mono tracking-widest text-[#F2F7FF] focus:outline-none focus:border-[#1054AE]"
                    />
                    <SatinButton
                      variant="danger"
                      size="sm"
                      type="button"
                      disabled={!/^\d{4,6}$/.test(pin) || undoBusy}
                      data-testid="confirm-undo-import-btn"
                      onClick={() => undo(imp.import_session_id)}
                      className="min-h-[44px] px-4 text-xs font-semibold"
                    >
                      {undoBusy ? 'Undoing...' : 'Confirm Undo'}
                    </SatinButton>
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function ImportSafetyPanel({ venueId }) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [canEdit, setCanEdit] = useState(false);
  const [ownerOnly, setOwnerOnly] = useState(false);
  const [threshold, setThreshold] = useState('');
  const [message, setMessage] = useState(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open || !venueId) return undefined;
    let cancelled = false;
    setLoading(true);
    commanderFetch(`/api/commander/members/import-settings?venue_id=${encodeURIComponent(venueId)}`)
      .then(async (res) => ({ res, json: await readJson(res) }))
      .then(({ res, json }) => {
        if (cancelled) return;
        if (!res.ok || !json?.success) {
          setMessage({ ok: false, text: errText(json, 'Could Not Load Import Safety Settings') });
          return;
        }
        const d = apiData(json) || {};
        setCanEdit(Boolean(d.can_edit_safety));
        setOwnerOnly(Boolean(d.safety?.owner_only_opening_balances));
        setThreshold(d.safety?.opening_comp_alert_threshold ? String(d.safety.opening_comp_alert_threshold) : '');
      })
      .catch(() => { if (!cancelled) setMessage({ ok: false, text: 'Could Not Load Import Safety Settings' }); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [open, venueId]);

  const save = async () => {
    setSaving(true);
    setMessage(null);
    try {
      const res = await commanderFetch('/api/commander/members/import-settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          safety: { owner_only_opening_balances: ownerOnly, opening_comp_alert_threshold: threshold === '' ? 0 : Number(threshold) },
        }),
      });
      const json = await readJson(res);
      setMessage(res.ok && json?.success
        ? { ok: true, text: 'Import Safety Settings Saved' }
        : { ok: false, text: errText(json, `Could Not Save (${res.status})`) });
    } catch {
      setMessage({ ok: false, text: 'Could Not Save Import Safety Settings' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div data-testid="import-safety-panel" className="bg-[#0A1829] border border-[#445E77] rounded-xl p-3.5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-[#F2F7FF]" />
          <span className="text-xs font-bold text-[#F2F7FF]">Opening Balance Safety</span>
        </div>
        <SatinButton
          variant="secondary"
          size="sm"
          type="button"
          pressed={open}
          onClick={() => setOpen((v) => !v)}
          className="min-h-[44px] sm:min-h-[36px] px-3 text-xs font-semibold"
        >
          {open ? 'Hide Safety Settings' : 'Show Safety Settings'}
        </SatinButton>
      </div>
      {open && (
        <div className="space-y-3">
          {loading ? (
            <p className="text-xs text-[#BDD0E2] flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" /> Loading Settings...</p>
          ) : (
            <>
              {!canEdit && <p className="text-xs text-[#BDD0E2]">Only The Club Owner Can Change These Settings.</p>}
              <label className="flex items-center gap-2 text-xs text-[#F2F7FF] min-h-[44px]">
                <input
                  type="checkbox"
                  checked={ownerOnly}
                  disabled={!canEdit}
                  onChange={(e) => setOwnerOnly(e.target.checked)}
                  className="w-5 h-5"
                />
                Only An Owner May Approve Imported Comp And Card-Time Balances
              </label>
              <label className="block text-xs text-[#F2F7FF] space-y-1">
                <span>Alert The Owner When One Import Carries More Opening Comps Than ($)</span>
                <input
                  type="number"
                  min="0"
                  step="1"
                  inputMode="decimal"
                  disabled={!canEdit}
                  value={threshold}
                  placeholder="Off"
                  onChange={(e) => setThreshold(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-[#040D18] border border-[#5A7590] text-sm text-[#F2F7FF] focus:outline-none focus:border-[#1054AE]"
                />
              </label>
              {canEdit && (
                <SatinButton
                  variant="primary"
                  size="sm"
                  type="button"
                  disabled={saving}
                  onClick={save}
                  className="min-h-[44px] px-4 text-xs font-semibold"
                >
                  {saving ? 'Saving...' : 'Save Safety Settings'}
                </SatinButton>
              )}
            </>
          )}
          {message && <p className={`text-xs ${message.ok ? 'text-[#F2F7FF]' : 'text-[#EF4444]'}`} role="status">{message.text}</p>}
        </div>
      )}
    </div>
  );
}
