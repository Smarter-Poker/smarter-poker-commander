/**
 * Reward rule version history drawer (2026-12-14, Phase 4): who changed the
 * earned rewards rules, when and what, with a manager-only Restore that writes
 * the values from before a change back under the optimistic revision check.
 */
import { useCallback, useEffect, useState } from 'react';
import { History, Loader2, RotateCcw, X } from 'lucide-react';
import { SatinButton, SatinDialog, SatinPanel } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiError, readJson } from '../../../lib/commander/apiShape';
import { describeRuleChanges, versionSourceLabel } from '../../../lib/commander/rewardRuleHistory';

function whenText(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

export default function RewardRuleHistoryDrawer({ venueId, expectedRevision, onClose, onRestored }) {
  const [versions, setVersions] = useState(null);
  const [canRestore, setCanRestore] = useState(false);
  const [error, setError] = useState('');
  const [confirmId, setConfirmId] = useState(null);
  const [restoring, setRestoring] = useState(false);
  const path = `/api/commander/memberships/reward-rule-history?venue_id=${encodeURIComponent(venueId)}`;

  const load = useCallback(async () => {
    setError('');
    try {
      const res = await commanderFetch(path);
      const json = await readJson(res);
      if (!res.ok || !json?.success) throw new Error(apiError(json, 'Could Not Load Rewards History'));
      const data = apiData(json) || {};
      setVersions(Array.isArray(data.versions) ? data.versions : []);
      setCanRestore(Boolean(data.can_restore));
    } catch (err) {
      setError(err.message || 'Could Not Load Rewards History');
    }
  }, [path]);

  useEffect(() => { load(); }, [load]);

  async function restore(versionId) {
    if (restoring || !expectedRevision) return;
    setRestoring(true);
    setError('');
    try {
      const res = await commanderFetch('/api/commander/memberships/reward-rule-history', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'restore', venue_id: venueId, version_id: versionId, expected_revision: expectedRevision }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) throw new Error(apiError(json, 'Could Not Restore This Version'));
      setConfirmId(null);
      onRestored(apiData(json)?.rules || null);
      await load();
    } catch (err) {
      setError(err.message || 'Could Not Restore This Version');
    } finally {
      setRestoring(false);
    }
  }

  return (
    <SatinDialog
      id="rewards-rule-history"
      open
      onDismiss={onClose}
      labelledBy="rewards-rule-history-title"
      sheetClassName="w-full max-w-lg max-h-[90vh] overflow-y-auto"
    >
      <div className="space-y-3" data-testid="rewards-rule-history">
        <div className="flex items-center justify-between gap-2">
          <h2 id="rewards-rule-history-title" className="inline-flex items-center gap-2 text-base font-bold text-[#F2F7FF]">
            <History className="h-4 w-4" aria-hidden="true" /> Rewards Rules History
          </h2>
          <SatinButton variant="ghost" size="lg" onClick={onClose} aria-label="Close Rewards Rules History" className="min-w-[44px] p-2">
            <X className="h-5 w-5" aria-hidden="true" />
          </SatinButton>
        </div>
        {error && <p role="alert" className="text-xs font-semibold text-[#FCA5A5]">{error}</p>}
        {!versions && !error && <p role="status" className="text-sm text-[#BDD0E2]">Loading History</p>}
        {versions && versions.length === 0 && <p className="text-sm text-[#BDD0E2]">No Saved Changes Yet</p>}
        {versions && versions.length > 0 && (
          <ol className="space-y-2">
            {versions.map((v) => {
              const rows = describeRuleChanges(v.changes);
              return (
                <li key={v.id}>
                  <SatinPanel depth="row" className="space-y-1.5 rounded-lg p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-bold text-[#F2F7FF]">{v.created_by_name || 'Staff'}</span>
                      <span className="text-[#9FB3C8]">{versionSourceLabel(v.changed_via)} · {whenText(v.created_at)}</span>
                    </div>
                    <ul className="space-y-0.5 text-xs text-[#BDD0E2]">
                      {rows.slice(0, 6).map((row) => (
                        <li key={row.key}>{row.label}: {row.from} To {row.to}</li>
                      ))}
                      {rows.length > 6 && <li className="text-[#9FB3C8]">And {rows.length - 6} More</li>}
                    </ul>
                    {canRestore && (
                      <div className="flex justify-end gap-2 pt-1">
                        {confirmId === v.id ? (
                          <>
                            <SatinButton variant="ghost" size="lg" disabled={restoring} onClick={() => setConfirmId(null)}>Keep Current</SatinButton>
                            <SatinButton variant="primary" size="lg" disabled={restoring || !expectedRevision} onClick={() => restore(v.id)} className="gap-1.5">
                              {restoring ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <RotateCcw className="h-4 w-4" aria-hidden="true" />}
                              Confirm Restore
                            </SatinButton>
                          </>
                        ) : (
                          <SatinButton variant="secondary" size="lg" onClick={() => setConfirmId(v.id)} className="gap-1.5" data-testid="rewards-history-restore">
                            <RotateCcw className="h-4 w-4" aria-hidden="true" /> Restore Before This
                          </SatinButton>
                        )}
                      </div>
                    )}
                  </SatinPanel>
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </SatinDialog>
  );
}
