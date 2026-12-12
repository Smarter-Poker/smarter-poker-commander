/**
 * Promotions Compliance & Backup Jackpot Auto-Seed Settings Dialog.
 * Configures dual-custody PIN payout threshold, room TV big-win takeovers,
 * opted-in big-win room alerts, and main-to-backup jackpot pool auto-seeding.
 */
import { useCallback, useEffect, useState } from 'react';
import { ShieldCheck, X, Loader2, AlertTriangle, RefreshCw } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, readJson } from '../../../lib/commander/apiShape';
import { SatinButton, SatinDialog, SatinPanel } from '../shared/Satin';
import { reasonFor } from '../../../lib/commander/promotionRoles';

const RESERVE_BACKUP_OPTIONS = [
  { value: 'backup_bbj', label: 'Backup Seed Pool (Reserve)' },
  { value: 'high_hand_pool', label: 'High Hand Fund (Reserve)' },
  { value: 'splash_pot_pool', label: 'Splash Pot Fund (Reserve)' },
];
const RESERVE_BACKUP_VALUES = new Set(RESERVE_BACKUP_OPTIONS.map((o) => o.value));

function sanitizeBackupMap(rawMap) {
  if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) return {};
  const next = {};
  for (const [mainId, backupId] of Object.entries(rawMap)) {
    const k = String(mainId || '').trim();
    const v = String(backupId || '').trim();
    if (!k || !v || k === v) continue;
    // Reserve pool primary_bbj can only auto-seed from another reserve pool key
    // (matching pages/api/promotions/jackpot-ledger.js VALID_POOLS).
    if (k === 'primary_bbj' && !RESERVE_BACKUP_VALUES.has(v)) continue;
    next[k] = v;
  }
  return next;
}

export default function PromotionComplianceSettingsModal({
  open,
  venueId,
  jackpots = [],
  canEdit = true,
  onClose,
  onSaved,
}) {
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [threshold, setThreshold] = useState('600');
  const [tvBigWins, setTvBigWins] = useState(true);
  const [bigWinAlerts, setBigWinAlerts] = useState(false);
  const [backupMap, setBackupMap] = useState({});

  const loadSettings = useCallback(async () => {
    if (!open || !venueId) return;
    setLoading(true);
    setError('');
    try {
      const res = await commanderFetch(
        `/api/commander/promotions?resource=settings&venue_id=${encodeURIComponent(venueId)}`
      );
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        const msg = typeof json?.error === 'string' ? json.error : json?.error?.message || `Failed To Load Settings (${res.status})`;
        setError(msg);
        return;
      }
      const d = apiData(json);
      const rawThreshold = d.dual_custody_promo_threshold ?? 600;
      setThreshold(String(rawThreshold));
      setTvBigWins(d.tv_big_wins !== false);
      setBigWinAlerts(d.big_win_player_alerts_enabled === true);
      setBackupMap(sanitizeBackupMap(d.backup_jackpot_map));
    } catch (err) {
      setError(err?.message || 'Failed To Load Compliance Settings');
    } finally {
      setLoading(false);
    }
  }, [open, venueId]);

  useEffect(() => {
    loadSettings();
  }, [loadSettings]);

  if (!open) return null;

  const setPoolBackup = (mainPoolId, backupPoolId) => {
    setBackupMap((prev) => {
      const next = { ...prev };
      if (!backupPoolId) {
        delete next[mainPoolId];
      } else {
        next[mainPoolId] = backupPoolId;
      }
      return next;
    });
  };

  const handleSave = async () => {
    if (!canEdit || saving) return;
    const parsedThreshold = Number(threshold);
    if (!Number.isFinite(parsedThreshold) || parsedThreshold < 0 || parsedThreshold > 1000000) {
      setError('Dual-Custody Threshold Must Be Between $0 And $1,000,000');
      return;
    }
    setSaving(true);
    setError('');
    try {
      const cleanBackupMap = sanitizeBackupMap(backupMap);
      const res = await commanderFetch('/api/commander/promotions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          resource: 'settings',
          venue_id: venueId,
          tv_big_wins: Boolean(tvBigWins),
          dual_custody_promo_threshold: Math.round(parsedThreshold * 100) / 100,
          big_win_player_alerts_enabled: Boolean(bigWinAlerts),
          backup_jackpot_map: cleanBackupMap,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        const msg = typeof json?.error === 'string' ? json.error : json?.error?.message || `Save Failed (${res.status})`;
        setError(msg);
        return;
      }
      const d = apiData(json);
      onSaved?.({
        tv_big_wins: d.tv_big_wins !== false,
        dual_custody_promo_threshold: d.dual_custody_promo_threshold ?? parsedThreshold,
        big_win_player_alerts_enabled: d.big_win_player_alerts_enabled === true,
        backup_jackpot_map: d.backup_jackpot_map || backupMap,
      });
      onClose?.();
    } catch (err) {
      setError(err?.message || 'Failed To Save Compliance Settings');
    } finally {
      setSaving(false);
    }
  };

  const mainPools = [
    ...jackpots.map((jp) => ({ id: String(jp.id), label: jp.name || 'Progressive Jackpot' })),
    { id: 'primary_bbj', label: 'Primary Bad Beat (Reserve Pool)' },
  ];

  return (
    <SatinDialog
      id="promo-compliance-settings"
      open={open}
      onDismiss={saving ? undefined : onClose}
      labelledBy="promo-compliance-settings-title"
      sheetClassName="w-full max-w-xl max-h-[90vh] flex flex-col p-5 space-y-4"
    >
      <div className="flex items-center justify-between gap-3 border-b border-[#2A4560] pb-3">
        <div className="flex items-center gap-2.5">
          <div className="w-10 h-10 rounded-xl bg-[#0C55C0]/20 border border-[#1054AE]/40 flex items-center justify-center shrink-0">
            <ShieldCheck className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" />
          </div>
          <div>
            <h3 id="promo-compliance-settings-title" className="text-base font-bold text-[#F2F7FF]">
              Promotions Compliance And Backup Auto-Seed
            </h3>
            <p className="text-xs text-[#9FB3C8]">
              Dual-Custody Threshold, Player Alerts, And Backup Pool Mapping
            </p>
          </div>
        </div>
        <SatinButton
          variant="ghost"
          size="sm"
          onClick={onClose}
          disabled={saving}
          aria-label="Close Compliance Settings"
          className="min-w-[44px] min-h-[44px] flex items-center justify-center"
        >
          <X className="w-5 h-5" aria-hidden="true" />
        </SatinButton>
      </div>

      <div className="flex-1 overflow-y-auto space-y-4">
        {!canEdit && (
          <p role="note" className="text-xs text-[#BDD0E2]">
            {reasonFor('promotion.settings')}
          </p>
        )}

        {error && (
          <div role="alert" className="p-3 rounded-xl bg-[#EF4444]/15 border border-[#EF4444]/40 text-xs font-semibold text-[#FCA5A5] flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        {loading ? (
          <div className="flex justify-center py-8">
            <Loader2 className="w-6 h-6 animate-spin text-[#F2F7FF]" />
          </div>
        ) : (
          <>
            <SatinPanel depth="inset" className="p-3.5 space-y-3">
              <div>
                <label
                  htmlFor="dual-custody-threshold-input"
                  className="block text-xs font-semibold text-[#BDD0E2] mb-1"
                >
                  Dual-Custody Payout Threshold ($)
                </label>
                <input
                  id="dual-custody-threshold-input"
                  data-testid="dual-custody-threshold-input"
                  type="number"
                  min="0"
                  max="1000000"
                  step="50"
                  disabled={!canEdit || saving}
                  value={threshold}
                  onChange={(e) => setThreshold(e.target.value)}
                  className="cmd-input w-full min-h-[44px] text-sm"
                />
                <p className="text-[11px] text-[#9FB3C8] mt-1">
                  Payouts At Or Above This Amount Require A Second Staff PIN. Enter 0 To Disable.
                </p>
              </div>

              <label className="flex items-center gap-3 min-h-[44px] cursor-pointer text-sm text-[#F2F7FF]">
                <input
                  type="checkbox"
                  checked={tvBigWins}
                  disabled={!canEdit || saving}
                  onChange={(e) => setTvBigWins(e.target.checked)}
                  className="w-5 h-5 rounded"
                />
                <span>Show Big Wins On Room TVs (20 Second Takeover)</span>
              </label>

              <label className="flex items-center gap-3 min-h-[44px] cursor-pointer text-sm text-[#F2F7FF]">
                <input
                  type="checkbox"
                  checked={bigWinAlerts}
                  disabled={!canEdit || saving}
                  onChange={(e) => setBigWinAlerts(e.target.checked)}
                  data-testid="big-win-alerts-checkbox"
                  className="w-5 h-5 rounded"
                />
                <span>Send Big-Win Room Alerts To Opted-In Players</span>
              </label>
            </SatinPanel>

            <SatinPanel depth="inset" className="p-3.5 space-y-3">
              <div className="flex items-center gap-2">
                <RefreshCw className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
                <h4 className="text-sm font-bold text-[#F2F7FF]">
                  Backup Jackpot Pool Auto-Seed
                </h4>
              </div>
              <p className="text-xs text-[#9FB3C8]">
                When A Main Bad Beat Jackpot Is Paid Out, Automatically Transfer Its Seed From The Mapped Backup Pool With Matching Transfer-Out And Seed-In Ledger Rows.
              </p>

              <div className="space-y-2.5">
                {mainPools.map((mp) => {
                  const candidateBackups = mp.id === 'primary_bbj'
                    ? RESERVE_BACKUP_OPTIONS.filter((o) => o.value !== mp.id)
                    : [
                        ...RESERVE_BACKUP_OPTIONS.filter((o) => o.value !== mp.id),
                        ...jackpots
                          .filter((jp) => String(jp.id) !== mp.id)
                          .map((jp) => ({
                            value: String(jp.id),
                            label: `${jp.name} ($${Number(jp.current_amount || 0).toLocaleString()})`,
                          })),
                      ];
                  return (
                    <div key={mp.id} className="grid grid-cols-1 sm:grid-cols-2 gap-2 items-center">
                      <label
                        htmlFor={`backup-map-${mp.id}`}
                        className="text-xs font-semibold text-[#F2F7FF] truncate"
                      >
                        {mp.label}
                      </label>
                      <select
                        id={`backup-map-${mp.id}`}
                        data-testid={`backup-map-${mp.id}`}
                        disabled={!canEdit || saving}
                        value={backupMap[mp.id] || ''}
                        onChange={(e) => setPoolBackup(mp.id, e.target.value)}
                        className="cmd-input w-full min-h-[44px] text-xs"
                      >
                        <option value="">No Backup Pool Mapped</option>
                        {candidateBackups.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  );
                })}
              </div>
            </SatinPanel>
          </>
        )}
      </div>

      <div className="flex gap-3 border-t border-[#2A4560] pt-3">
        <SatinButton
          variant="secondary"
          onClick={onClose}
          disabled={saving}
          className="flex-1 min-h-[44px] text-sm font-semibold"
        >
          Cancel
        </SatinButton>
        <SatinButton
          variant="primary"
          onClick={handleSave}
          disabled={!canEdit || loading || saving}
          data-testid="save-compliance-settings-btn"
          className="flex-1 min-h-[44px] text-sm font-bold flex items-center justify-center gap-2"
        >
          {saving ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <ShieldCheck className="w-4 h-4" aria-hidden="true" />}
          Save Settings
        </SatinButton>
      </div>
    </SatinDialog>
  );
}
