/**
 * Shift Handover Brief & Floor Incident Log Panel
 * Lazy-loaded inside /commander/floor-calls via next/dynamic({ ssr: false }).
 * Minimum font size strictly 12px for dense-screen readability compliance.
 */
import { useState, useEffect, useCallback } from 'react';
import { ClipboardList, Plus, RefreshCw, ShieldAlert, Trophy, Loader2 } from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData } from '../../../lib/commander/apiShape';

export default function ShiftHandoverPanel() {
  const [brief, setBrief] = useState(null);
  const [loading, setLoading] = useState(true);
  const [showLogForm, setShowLogForm] = useState(false);
  const [summary, setSummary] = useState('');
  const [category, setCategory] = useState('ruling');
  const [severity, setSeverity] = useState('normal');
  const [tableNumber, setTableNumber] = useState('');
  const [details, setDetails] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState(null);

  const loadBrief = useCallback(async () => {
    setLoading(true);
    try {
      const res = await commanderFetch('/api/commander/floor/shift-handover');
      const json = await res.json().catch(() => ({}));
      if (res.ok && json?.success) {
        setBrief(apiData(json));
      } else {
        setNotice({ type: 'error', text: json?.error?.message || 'Could Not Load Shift Handover Brief' });
      }
    } catch {
      setNotice({ type: 'error', text: 'Connection Error Loading Shift Handover Brief' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadBrief();
  }, [loadBrief]);

  const handleLogIncident = async (e) => {
    e.preventDefault();
    if (!summary.trim()) return;
    setSubmitting(true);
    setNotice(null);
    try {
      const res = await commanderFetch('/api/commander/floor/shift-handover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          summary: summary.trim(),
          category,
          severity,
          table_number: tableNumber ? Number(tableNumber) : null,
          details: details.trim(),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.success) {
        setNotice({ type: 'error', text: json?.error?.message || 'Failed To Log Floor Incident' });
        return;
      }
      setSummary('');
      setTableNumber('');
      setDetails('');
      setShowLogForm(false);
      setNotice({ type: 'success', text: 'Shift Floor Incident Logged To Audit Trail' });
      await loadBrief();
    } catch {
      setNotice({ type: 'error', text: 'Connection Error Logging Floor Incident' });
    } finally {
      setSubmitting(false);
    }
  };

  const incidents = Array.isArray(brief?.shift_incidents) ? brief.shift_incidents : [];

  return (
    <section className="rounded-2xl bg-[#0A1829] border border-[#2A4560] p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-[#1054AE]/15 flex items-center justify-center">
            <ClipboardList className="w-4 h-4 text-[#F2F7FF]" />
          </div>
          <div>
            <h2 className="text-sm font-bold text-white">Shift Handover Brief &amp; Floor Incident Log</h2>
            <p className="text-xs text-[#BDD0E2]">
              Live Room Snapshot, Pending W-2G / CTR Flags, High Hand Leader &amp; Shift Rulings
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <SatinButton
            variant="secondary"
            type="button"
            onClick={loadBrief}
            disabled={loading}
            className="min-h-[44px] px-3 py-1.5 rounded-lg text-xs font-semibold text-[#F2F7FF] flex items-center gap-1"
          >
            {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
            Refresh
          </SatinButton>
          <SatinButton
            variant="primary"
            type="button"
            onClick={() => setShowLogForm((v) => !v)}
            className="min-h-[44px] px-3 py-1.5 rounded-lg text-xs font-bold text-white flex items-center gap-1"
          >
            <Plus className="w-3.5 h-3.5" />
            Log Floor Ruling
          </SatinButton>
        </div>
      </div>

      {notice && (
        <div
          className={`rounded-xl px-3 py-2 text-xs font-semibold border ${
            notice.type === 'success'
              ? 'bg-[#0C55C0]/15 border-[#1054AE]/40 text-[#F2F7FF]'
              : 'bg-[#2A0A0A] border-[#EF4444]/40 text-[#EF4444]'
          }`}
        >
          {notice.text}
        </div>
      )}

      {brief && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <div className="rounded-xl bg-[#040D18] border border-[#2A4560] p-3">
            <p className="text-xs text-[#9FB3C8]">Open Tables</p>
            <p className="text-lg font-bold text-white mt-0.5">{brief.open_tables_count ?? 0}</p>
          </div>
          <div className="rounded-xl bg-[#040D18] border border-[#2A4560] p-3">
            <p className="text-xs text-[#9FB3C8]">Active Waitlist</p>
            <p className="text-lg font-bold text-[#F2F7FF] mt-0.5">{brief.active_waitlist_count ?? 0}</p>
          </div>
          <div className="rounded-xl bg-[#040D18] border border-[#2A4560] p-3">
            <p className="text-xs text-[#9FB3C8]">Unresolved Calls</p>
            <p className="text-lg font-bold text-[#F2F7FF] mt-0.5">{brief.unresolved_calls_count ?? 0}</p>
          </div>
          <div className="rounded-xl bg-[#040D18] border border-[#2A4560] p-3">
            <p className="text-xs text-[#9FB3C8] flex items-center gap-1">
              <ShieldAlert className="w-3.5 h-3.5 text-[#EF4444]" /> Compliance Flags
            </p>
            <p className="text-lg font-bold text-white mt-0.5">{brief.pending_compliance_count ?? 0}</p>
          </div>
        </div>
      )}

      {brief?.current_high_hand && (
        <div className="rounded-xl bg-[#040D18] border border-[#1054AE]/40 px-3.5 py-2.5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Trophy className="w-4 h-4 text-[#F2F7FF]" />
            <span className="text-xs font-bold text-white">
              High Hand Leader: {brief.current_high_hand.player_display} ({brief.current_high_hand.hand_rank})
            </span>
          </div>
          <span className="text-xs font-bold text-[#F2F7FF]">
            ${Number(brief.current_high_hand.prize_amount || 0).toLocaleString()}
          </span>
        </div>
      )}

      {showLogForm && (
        <form onSubmit={handleLogIncident} className="rounded-xl bg-[#040D18] border border-[#2A4560] p-3.5 space-y-3">
          <div className="grid sm:grid-cols-3 gap-2.5">
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-[#9FB3C8] mb-1">Ruling Or Incident Summary</label>
              <input
                type="text"
                value={summary}
                onChange={(e) => setSummary(e.target.value)}
                placeholder="Table 4 String Bet Ruling Enforced"
                required
                className="w-full px-3 py-2 rounded-lg bg-[#0A1829] border border-[#445E77] text-xs text-white"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#9FB3C8] mb-1">Table Number</label>
              <input
                type="number"
                min={0}
                value={tableNumber}
                onChange={(e) => setTableNumber(e.target.value)}
                placeholder="Optional"
                className="w-full px-3 py-2 rounded-lg bg-[#0A1829] border border-[#445E77] text-xs text-white"
              />
            </div>
          </div>
          <div className="grid sm:grid-cols-2 gap-2.5">
            <div>
              <label className="block text-xs font-semibold text-[#9FB3C8] mb-1">Category</label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-[#0A1829] border border-[#445E77] text-xs text-white"
              >
                <option value="ruling">Floor Ruling</option>
                <option value="dispute">Player Dispute</option>
                <option value="cage">Cage Note</option>
                <option value="equipment">Equipment Issue</option>
                <option value="security">Security Note</option>
                <option value="handover_note">Handover Note</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#9FB3C8] mb-1">Severity</label>
              <select
                value={severity}
                onChange={(e) => setSeverity(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-[#0A1829] border border-[#445E77] text-xs text-white"
              >
                <option value="low">Low</option>
                <option value="normal">Normal</option>
                <option value="high">High</option>
                <option value="urgent">Urgent</option>
              </select>
            </div>
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#9FB3C8] mb-1">Details For Incoming Shift</label>
            <textarea
              rows={2}
              value={details}
              onChange={(e) => setDetails(e.target.value)}
              placeholder="Include TDA Rule Reference Or Follow-Up Instructions"
              className="w-full px-3 py-2 rounded-lg bg-[#0A1829] border border-[#445E77] text-xs text-white"
            />
          </div>
          <div className="flex justify-end">
            <SatinButton
              variant="primary"
              type="submit"
              disabled={submitting}
              className="min-h-[44px] px-4 py-2 rounded-lg text-white text-xs font-bold flex items-center gap-1.5 disabled:opacity-50"
            >
              {submitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
              Save Shift Incident
            </SatinButton>
          </div>
        </form>
      )}

      {incidents.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-xs font-bold text-[#9FB3C8] uppercase tracking-wide">
            Recent Shift Incidents ({incidents.length})
          </h3>
          {incidents.slice(0, 5).map((inc, idx) => (
            <div
              key={inc.id || idx}
              className="rounded-xl bg-[#040D18] border border-[#2A4560] px-3 py-2.5 flex items-start justify-between gap-2"
            >
              <div className="min-w-0">
                <p className="text-[13px] font-semibold text-white">
                  {inc.table_number ? `Table ${inc.table_number}: ` : ''}
                  {inc.summary}
                </p>
                {inc.details ? <p className="text-xs text-[#BDD0E2] mt-0.5">{inc.details}</p> : null}
                <p className="text-xs text-[#9FB3C8] mt-1">
                  Logged By {inc.logged_by} ({inc.category})
                </p>
              </div>
              <span className="px-2 py-0.5 rounded-full text-xs font-semibold bg-[#132A42] text-[#F2F7FF] shrink-0">
                {inc.severity}
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
