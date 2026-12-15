/**
 * SettingsTabletOpsPanel
 * Dynamically loaded (ssr: false) on the Waitlist & Floor tab of
 * /commander/settings so initial First-Load JS stays flat.
 *
 * Persists `desk_customization.tablet_ops` via PUT /api/commander/settings,
 * which atomically patches ONLY the `tablet_ops` key via fn_commander_desk_patch
 * and preserves every sibling key in `desk_customization`.
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import { Loader2, RotateCcw, Save } from 'lucide-react';
import { SatinButton, SatinChip } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiError, apiFailed, isPlainObject, readJson } from '../../../lib/commander/apiShape';
import { DEFAULT_TABLET_THEME, tabletTheme } from '../../../lib/commander/tabletTheme';
import TabletThemeChoices from '../tablets/TabletThemeChoices';
import s from './SettingsPage.module.css';

export const DEFAULT_TABLET_OPS_SETTINGS = Object.freeze({
  table_theme: DEFAULT_TABLET_THEME,
  allow_freeroll_tablet_walkup_reg: false,
  unverified_alert_minutes: 10,
  auto_print_seat_ticket: false,
  idle_tablet_dim_minutes: 15,
  default_tablet_language: 'en',
});

export function normalizeTabletOpsConfig(raw) {
  const src = isPlainObject(raw) ? raw : {};
  const clamp = (val, min, max, fallback) => {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    const rounded = Math.round(n);
    if (rounded < min || rounded > max) return fallback;
    return rounded;
  };
  const lang = String(src.default_tablet_language || '').trim().toLowerCase();
  return {
    table_theme: tabletTheme(src.table_theme),
    allow_freeroll_tablet_walkup_reg: src.allow_freeroll_tablet_walkup_reg === true,
    unverified_alert_minutes: clamp(
      src.unverified_alert_minutes,
      3,
      60,
      DEFAULT_TABLET_OPS_SETTINGS.unverified_alert_minutes
    ),
    auto_print_seat_ticket: src.auto_print_seat_ticket === true,
    idle_tablet_dim_minutes: clamp(
      src.idle_tablet_dim_minutes,
      5,
      120,
      DEFAULT_TABLET_OPS_SETTINGS.idle_tablet_dim_minutes
    ),
    default_tablet_language: lang === 'es' ? 'es' : 'en',
  };
}

export default function SettingsTabletOpsPanel({
  venueId,
  initialTabletOps = null,
  controlsDisabled = false,
  canManageSettings = true,
  settingsLoaded = true,
  onSaved = null,
  onDirtyChange = null,
  onLocalSave = null,
}) {
  const [ops, setOps] = useState(() => normalizeTabletOpsConfig(initialTabletOps));
  const [savedOps, setSavedOps] = useState(() => normalizeTabletOpsConfig(initialTabletOps));
  const [unverifiedDraft, setUnverifiedDraft] = useState(() => String(normalizeTabletOpsConfig(initialTabletOps).unverified_alert_minutes));
  const [dimDraft, setDimDraft] = useState(() => String(normalizeTabletOpsConfig(initialTabletOps).idle_tablet_dim_minutes));
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState(null);

  const isDirty = JSON.stringify(ops) !== JSON.stringify(savedOps)
    || String(ops.unverified_alert_minutes) !== unverifiedDraft
    || String(ops.idle_tablet_dim_minutes) !== dimDraft;
  const isDirtyRef = useRef(false);
  isDirtyRef.current = isDirty;

  useEffect(() => {
    if (typeof onDirtyChange === 'function') onDirtyChange(isDirty);
  }, [isDirty, onDirtyChange]);

  useEffect(() => () => {
    if (typeof onDirtyChange === 'function') onDirtyChange(false);
  }, [onDirtyChange]);

  useEffect(() => {
    if (initialTabletOps === undefined || initialTabletOps === null) return;
    const normalized = normalizeTabletOpsConfig(initialTabletOps);
    if (isDirtyRef.current) return;
    setSavedOps(normalized);
    setOps(normalized);
    setUnverifiedDraft(String(normalized.unverified_alert_minutes));
    setDimDraft(String(normalized.idle_tablet_dim_minutes));
  }, [initialTabletOps]);

  const unverifiedNum = Number(unverifiedDraft);
  const unverifiedInvalid = unverifiedDraft.trim() === '' || !Number.isInteger(unverifiedNum) || unverifiedNum < 3 || unverifiedNum > 60;
  const dimNum = Number(dimDraft);
  const dimInvalid = dimDraft.trim() === '' || !Number.isInteger(dimNum) || dimNum < 5 || dimNum > 120;
  const hasValidationError = unverifiedInvalid || dimInvalid;

  const disabled = controlsDisabled || !settingsLoaded || !canManageSettings || saving;

  const updateField = useCallback((key, value) => {
    setFeedback(null);
    setOps((prev) => ({ ...prev, [key]: value }));
  }, []);

  const handleReset = useCallback(() => {
    setOps(savedOps);
    setUnverifiedDraft(String(savedOps.unverified_alert_minutes));
    setDimDraft(String(savedOps.idle_tablet_dim_minutes));
    setFeedback(null);
  }, [savedOps]);

  const handleSave = useCallback(async () => {
    if (disabled || hasValidationError || !isDirty) return;
    setSaving(true);
    setFeedback(null);

    const payloadOps = normalizeTabletOpsConfig({
      ...ops,
      unverified_alert_minutes: unverifiedNum,
      idle_tablet_dim_minutes: dimNum,
    });

    const changes = Object.fromEntries(Object.entries(payloadOps).filter(([key, value]) => savedOps[key] !== value));
    try {
      const res = await commanderFetch('/api/commander/settings?venue_id=' + encodeURIComponent(venueId), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          desk_customization: {
            tablet_ops: changes,
          },
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setFeedback({ tone: 'error', text: apiError(res, json, 'Could Not Save Table Tablet Settings') });
        return;
      }
      const data = apiData(json);
      const confirmed = data.desk_customization?.tablet_ops;
      if (json.success !== true || String(data.venue_id) !== String(venueId) || !isPlainObject(confirmed)
          || !Object.entries(changes).every(([key, value]) => confirmed[key] === value)) {
        setFeedback({ tone: 'error', text: 'Could Not Save Table Tablet Settings' });
        return;
      }
      const persisted = normalizeTabletOpsConfig(confirmed);
      setOps(persisted);
      setSavedOps(persisted);
      setUnverifiedDraft(String(persisted.unverified_alert_minutes));
      setDimDraft(String(persisted.idle_tablet_dim_minutes));
      setFeedback({ tone: 'ok', text: 'Table Tablet Operations Settings Saved' });
      if (typeof onLocalSave === 'function') onLocalSave(persisted);
      if (typeof onSaved === 'function') onSaved(persisted);
    } catch {
      setFeedback({ tone: 'error', text: 'Network Error Saving Table Tablet Settings' });
    } finally {
      setSaving(false);
    }
  }, [disabled, hasValidationError, isDirty, ops, savedOps, venueId, unverifiedNum, dimNum, onLocalSave, onSaved]);

  return (
    <section id="tablet-ops" className="cmd-panel scroll-mt-40" aria-labelledby="tablet-ops-heading">
      <div className="p-4 border-b border-[#445E77] flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="tablet-ops-heading" className="font-semibold text-white">Table Tablet Operations</h2>
          <p className="text-xs text-[#BDD0E2]">
            Choose The Table Design And Control Walk-Up Registration, Verification, Printing, Dimming, And Language
          </p>
        </div>
        {canManageSettings && (
          <div className="flex items-center gap-2">
            {isDirty && (
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={handleReset}
                disabled={saving}
                className="min-h-[44px] px-3 text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                Reset
              </SatinButton>
            )}
            <SatinButton
              variant="primary"
              size="sm"
              onClick={handleSave}
              disabled={disabled || hasValidationError || !isDirty}
              className="min-h-[44px] px-4 text-xs font-bold inline-flex items-center gap-1.5"
            >
              {saving ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Save className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              {saving ? 'Saving...' : 'Save Tablet Ops'}
            </SatinButton>
          </div>
        )}
      </div>

      {feedback && (
        <div
          role="status"
          className={`px-4 py-2.5 text-xs font-semibold border-b border-[#445E77] ${
            feedback.tone === 'error'
              ? 'bg-[#2A0A0A] text-[#EF4444]'
              : 'bg-[#1054AE]/15 text-[#F2F7FF]'
          }`}
        >
          {feedback.text}
        </div>
      )}

      <div className="divide-y divide-[#445E77]">
        <div className="p-4 space-y-3">
          <div>
            <h3 className={s.rowLabel}>Table Tablet Design</h3>
            <p className={s.rowHint}>
              Choose One Of Five Designs For Cash And Tournament Tables. Cobalt Edge Is The Default For New Venues.
            </p>
          </div>
          <TabletThemeChoices
            value={ops.table_theme}
            onChange={(theme) => updateField('table_theme', theme)}
            disabled={disabled}
          />
        </div>
        {/* 1. Free-Roll Walk-Up QR Registration */}
        <div className={s.row}>
          <div className={s.rowText}>
            <p className={s.rowLabel}>
              Allow Free-Roll Walk-Up QR Registration On Paired Tablets ($0 Events Only)
            </p>
            <p className={s.rowHint}>
              Let Dealers Scan Unregistered Members Directly Into $0 Free-Roll Tournaments From A Paired Table Tablet
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={Boolean(ops.allow_freeroll_tablet_walkup_reg)}
            aria-label="Allow Free-Roll Walk-Up QR Registration On Paired Tablets ($0 Events Only)"
            disabled={disabled}
            onClick={() => updateField('allow_freeroll_tablet_walkup_reg', !ops.allow_freeroll_tablet_walkup_reg)}
            className={s.switch}
          >
            <span className={s.switchTrack} aria-hidden="true">
              <span className={s.switchThumb} />
            </span>
          </button>
        </div>

        {/* 2. Unverified Tournament Seat Alert (Minutes) */}
        <div className={s.row}>
          <div className={s.rowText}>
            <label htmlFor="tablet-ops-unverified-minutes" className={s.rowLabel}>
              Unverified Tournament Seat Alert (Minutes)
            </label>
            <p className={s.rowHint}>
              Flag Seated Tournament Players In Needs Attention If Not Verified By Dealer Within 3 To 60 Minutes
            </p>
            {unverifiedInvalid && (
              <p className={s.fieldError}>Enter A Whole Number From 3 To 60</p>
            )}
          </div>
          <input
            id="tablet-ops-unverified-minutes"
            type="number"
            inputMode="numeric"
            min={3}
            max={60}
            step={1}
            value={unverifiedDraft}
            disabled={disabled}
            aria-invalid={unverifiedInvalid}
            onChange={(e) => {
              const raw = e.target.value;
              setUnverifiedDraft(raw);
              const parsed = Number(raw);
              if (Number.isInteger(parsed) && parsed >= 3 && parsed <= 60) {
                updateField('unverified_alert_minutes', parsed);
              }
            }}
            className="w-28 h-11 px-3 cmd-input text-center shrink-0 disabled:opacity-50 disabled:cursor-not-allowed"
          />
        </div>

        {/* 3. Auto-Print Seat Ticket On Cage Tournament Registration */}
        <div className={s.row}>
          <div className={s.rowText}>
            <p className={s.rowLabel}>
              Auto-Print Seat Ticket On Cage Tournament Registration
            </p>
            <p className={s.rowHint}>
              Automatically Queue A Printed Seat Ticket Whenever The Cage Registers And Seats A Tournament Player
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={Boolean(ops.auto_print_seat_ticket)}
            aria-label="Auto-Print Seat Ticket On Cage Tournament Registration"
            disabled={disabled}
            onClick={() => updateField('auto_print_seat_ticket', !ops.auto_print_seat_ticket)}
            className={s.switch}
          >
            <span className={s.switchTrack} aria-hidden="true">
              <span className={s.switchThumb} />
            </span>
          </button>
        </div>

        {/* 4. Idle Table Tablet Dim Delay (Minutes) */}
        <div className={s.row}>
          <div className={s.rowText}>
            <label htmlFor="tablet-ops-idle-dim-minutes" className={s.rowLabel}>
              Idle Table Tablet Dim Delay (Minutes)
            </label>
            <p className={s.rowHint}>
              Dim Empty Table Tablets Automatically After 5 To 120 Minutes Of Inactivity To Save Battery
            </p>
            {dimInvalid && (
              <p className={s.fieldError}>Enter A Whole Number From 5 To 120</p>
            )}
          </div>
          <input
            id="tablet-ops-idle-dim-minutes"
            type="number"
            inputMode="numeric"
            min={5}
            max={120}
            step={1}
            value={dimDraft}
            disabled={disabled}
            aria-invalid={dimInvalid}
            onChange={(e) => {
              const raw = e.target.value;
              setDimDraft(raw);
              const parsed = Number(raw);
              if (Number.isInteger(parsed) && parsed >= 5 && parsed <= 120) {
                updateField('idle_tablet_dim_minutes', parsed);
              }
            }}
            className="w-28 h-11 px-3 cmd-input text-center shrink-0 disabled:opacity-50 disabled:cursor-not-allowed"
          />
        </div>

        {/* 5. Default Table Tablet Language */}
        <div className={s.row}>
          <div className={s.rowText}>
            <p className={s.rowLabel} id="tablet-ops-language-label">
              Default Table Tablet Language
            </p>
            <p className={s.rowHint}>
              Choose The Default Interface Language Displayed On Paired Table Tablets
            </p>
          </div>
          <div className="flex items-center gap-1.5 shrink-0" role="group" aria-labelledby="tablet-ops-language-label">
            {[
              { code: 'en', label: 'English' },
              { code: 'es', label: 'Español' },
            ].map((choice) => (
              <SatinChip
                key={choice.code}
                selected={ops.default_tablet_language === choice.code}
                disabled={disabled}
                aria-pressed={ops.default_tablet_language === choice.code}
                onClick={() => updateField('default_tablet_language', choice.code)}
                className="min-h-[44px] px-4 text-sm font-medium"
              >
                {choice.label}
              </SatinChip>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
