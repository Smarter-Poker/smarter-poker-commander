/**
 * Scheduled Report Emails (Settings > Notifications, 2026-12-11).
 *
 * The manager picks which reports the room's owners are emailed and when:
 * daily once the day is closed, or weekly on Monday. The choice saves with
 * the page's Save button into the venue settings (tc_config.scheduled_reports)
 * and is sent by src/lib/commander/scheduledReports.js. Send Now emails the
 * saved choice for the last closed day or last full week straight away.
 */
import { useState } from 'react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { SCHEDULED_REPORTS, normalizeScheduledReports } from '../../../lib/commander/scheduledReportsConfig';
import s from './SettingsPage.module.css';

const CADENCES = [
  { id: 'daily', label: 'Daily, After Close Day' },
  { id: 'weekly', label: 'Weekly, Every Monday' },
];

export default function ScheduledReportsPanel({ value, savedValue, onChange, disabled, reportsOn, emailConfigured }) {
  const choice = normalizeScheduledReports(value);
  const saved = normalizeScheduledReports(savedValue);
  const unsaved = JSON.stringify(choice) !== JSON.stringify(saved);
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState(null);

  const toggleReport = (id) => {
    const next = choice.reports.includes(id) ? choice.reports.filter((r) => r !== id) : [...choice.reports, id];
    onChange(normalizeScheduledReports({ ...choice, reports: next }));
  };
  const setCadence = (cadence) => onChange(normalizeScheduledReports({ ...choice, cadence }));

  async function sendNow() {
    setSending(true);
    setResult(null);
    try {
      const res = await commanderFetch('/api/commander/reports/scheduled-email', { method: 'POST' });
      const body = await res.json().catch(() => ({}));
      const sent = Number(body?.data?.sent) || 0;
      setResult(res.ok && body?.success
        ? { ok: true, text: `Sent To ${sent} Owner Email${sent === 1 ? '' : 's'}` }
        : { ok: false, text: (typeof body?.error === 'string' && body.error) || body?.error?.message || 'The Reports Could Not Be Sent' });
    } catch {
      setResult({ ok: false, text: 'The Reports Could Not Be Sent' });
    } finally {
      setSending(false);
    }
  }

  const status = !reportsOn
    ? 'Owner Email Reports Are Switched Off, So Nothing Will Be Sent'
    : !choice.reports.length
      ? 'No Reports Chosen Yet'
      : `${choice.reports.length} Report${choice.reports.length === 1 ? '' : 's'} ${choice.cadence === 'daily' ? 'After Each Close Day' : 'Every Monday'}`;

  return (
    <div className="p-4 space-y-3" data-testid="scheduled-reports">
      <div className={s.rowText}>
        <p className={s.rowLabel}>Scheduled Report Emails</p>
        <p className={s.rowHint}>Choose Which Reports Owners Receive By Email, Each Compared With The Period Before</p>
      </div>
      <fieldset disabled={disabled} className="space-y-2">
        <legend className="block text-xs text-[#BDD0E2] mb-1">Reports</legend>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {SCHEDULED_REPORTS.map((r) => (
            <label key={r.id} className="flex items-center gap-2 min-h-[44px] px-3 rounded-lg bg-[#132A42] border border-[#5A7590] text-sm text-[#F2F7FF] cursor-pointer">
              <input
                type="checkbox"
                checked={choice.reports.includes(r.id)}
                onChange={() => toggleReport(r.id)}
                className="w-4 h-4 accent-[#1054AE]"
              />
              <span>{r.label}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset disabled={disabled} className="space-y-2">
        <legend className="block text-xs text-[#BDD0E2] mb-1">When To Send</legend>
        <div role="radiogroup" aria-label="When To Send" className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {CADENCES.map((c) => (
            <label key={c.id} className="flex items-center gap-2 min-h-[44px] px-3 rounded-lg bg-[#132A42] border border-[#5A7590] text-sm text-[#F2F7FF] cursor-pointer">
              <input
                type="radio"
                name="scheduled-report-cadence"
                checked={choice.cadence === c.id}
                onChange={() => setCadence(c.id)}
                className="w-4 h-4 accent-[#1054AE]"
              />
              <span>{c.label}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <p role="status" className="text-xs text-[#BDD0E2]">{status}</p>
      <button
        type="button"
        onClick={sendNow}
        disabled={disabled || sending || unsaved || !reportsOn || !emailConfigured || !saved.reports.length}
        className="cmd-btn cmd-btn-secondary px-4 py-2 text-sm disabled:opacity-50"
      >
        {sending ? 'Sending...' : 'Send Chosen Reports Now'}
      </button>
      {unsaved && <p className="text-xs text-[#BDD0E2]">Save Settings Before Sending</p>}
      {result && (
        <p role="status" className={`text-xs ${result.ok ? 'text-[#F2F7FF]' : 'text-[#F87171]'}`}>{result.text}</p>
      )}
    </div>
  );
}
