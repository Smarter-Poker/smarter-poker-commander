/**
 * "Check Every Badge" on the Staff page. Read-only: asks the server to run each
 * employee's staff badge and club card through the real scan rules and lists
 * who would be refused at a table, why, and what fixes it.
 */
import { useState } from 'react';
import { AlertTriangle, CheckCircle, Loader2, QrCode } from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, readJson } from '../../../lib/commander/apiShape';

function Problem({ label, result }) {
  if (!result || result.ok !== false) return null;
  return (
    <p className="text-xs text-[#FCA5A5]">
      <span className="font-bold">{label}:</span> <span>{result.reason}</span>
      {result.fix && <span className="text-[#F2F7FF]"> <span>{result.fix}</span></span>}
    </p>
  );
}

function errorText(json) {
  if (typeof json?.error === 'string' && json.error) return json.error;
  return json?.error?.message || 'Could Not Check The Badges. Please Try Again.';
}

export default function BadgeCheckPanel({ venueId }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [report, setReport] = useState(null);

  const run = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const res = await commanderFetch(`/api/commander/staff/badge-check?venue_id=${encodeURIComponent(venueId)}`);
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        setReport(null);
        setError(errorText(json));
        return;
      }
      setReport(apiData(json));
    } catch {
      setReport(null);
      setError('Network Error. The Badges Were Not Checked.');
    } finally {
      setBusy(false);
    }
  };

  const employees = asArray(report?.employees);
  const orphans = asArray(report?.cards_without_staff);
  const failing = employees.filter((e) => !e.ok);
  const passing = employees.filter((e) => e.ok);

  return (
    <div data-testid="badge-check-panel" className="pt-2 border-t border-[#2A4560] space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <SatinButton variant="primary" size="sm" className="text-xs" disabled={busy} onClick={run} data-testid="check-every-badge-btn">
          {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <QrCode className="w-4 h-4" />}
          <span>{busy ? 'Checking...' : 'Check Every Badge'}</span>
        </SatinButton>
        <span className="text-xs text-[#BDD0E2]">Tests Every Staff Badge And Club Card. Nothing Is Changed.</span>
      </div>

      {error && (
        <div role="alert" className="px-3 py-2 rounded-lg text-xs font-semibold bg-[#EF4444]/15 border border-[#EF4444]/50 text-[#FCA5A5]">
          {error}
        </div>
      )}

      {report && (
        <div role="status" className="space-y-2">
          <p className="text-sm font-bold text-[#F2F7FF]">
            {`${report.passed} Of ${report.checked} Employees Can Scan In`}
          </p>
          {failing.map((e) => (
            <div key={e.staff_id} className="p-3 rounded-lg border border-[#EF4444]/50 bg-[#EF4444]/10 flex gap-2">
              <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0 text-[#EF4444]" />
              <div className="min-w-0">
                <p className="text-sm font-bold text-[#F2F7FF]">{e.name}</p>
                <Problem label="Staff Badge" result={e.badge} />
                <Problem label="Club Card" result={e.card} />
              </div>
            </div>
          ))}
          {orphans.length > 0 && (
            <div className="p-3 rounded-lg border border-[#EF4444]/50 bg-[#EF4444]/10 space-y-1">
              <p className="text-sm font-bold text-[#F2F7FF]">Staff-Style Cards That Will Be Refused</p>
              {orphans.map((c) => (
                <p key={c.member_id} className="text-xs text-[#FCA5A5]">{c.reason}</p>
              ))}
            </div>
          )}
          {passing.length > 0 && (
            <details className="p-3 rounded-lg border border-[#1054AE]/60 bg-[#1054AE]/15">
              <summary className="min-h-[44px] flex items-center gap-2 cursor-pointer text-sm font-bold text-[#F2F7FF]">
                <CheckCircle className="w-4 h-4" />
                <span>{`${passing.length} Ready For Table Tablets`}</span>
              </summary>
              <ul className="mt-1 space-y-1">
                {passing.map((e) => (
                  <li key={e.staff_id} className="text-xs text-[#BDD0E2]">
                    <span className="font-semibold text-[#F2F7FF]">{e.name}</span>
                    {(e.card?.note || e.card?.reason) && <span>{` · ${e.card.note || e.card.reason}`}</span>}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
    </div>
  );
}
