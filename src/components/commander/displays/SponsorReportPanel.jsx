/**
 * Sponsor Report (Tournament Clock Builder, Phase 5, 2026-12-13).
 *
 * Owners and managers: screen time, appearances and screens per sponsor for a
 * date range, measured on paired room TVs only, with CSV export. Loaded only
 * when the Sponsor Report key is pressed. No player data.
 */
import { useCallback, useEffect, useState } from 'react';
import { Download, Loader2, Tv, Timer, Eye } from 'lucide-react';
import { SatinButton, SatinPanel } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData } from '../../../lib/commander/apiShape';
import { buildSponsorReportCsv, formatAirtime } from '../../../lib/commander/sponsorAirtime';
import { downloadCsv } from '../../../lib/commander/reportExport';

const dayKey = (date) => {
  const y = date.getFullYear(), m = String(date.getMonth() + 1).padStart(2, '0'), d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
};
const FIELD = 'w-full min-w-0 px-3 py-2 rounded-lg bg-[#0A1829] border border-[#445E77] text-sm text-[#FFFFFF]';

export default function SponsorReportPanel({ venueId }) {
  const [from, setFrom] = useState(() => dayKey(new Date(Date.now() - 6 * 86400000)));
  const [to, setTo] = useState(() => dayKey(new Date()));
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    if (!venueId) return;
    setLoading(true);
    setError('');
    try {
      const res = await commanderFetch(`/api/commander/displays/sponsor-airtime?venue_id=${encodeURIComponent(venueId)}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setError(json?.error?.message || (res.status === 403 ? 'Owners And Managers Only' : 'Sponsor Report Is Unavailable'));
        setReport(null);
        return;
      }
      setReport(apiData(json));
    } catch {
      setError('Sponsor Report Is Unavailable');
      setReport(null);
    } finally {
      setLoading(false);
    }
  }, [venueId, from, to]);

  // The first range loads on open; later ranges load when Show Report is pressed.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [venueId]);

  const exportCsv = () => {
    if (!report) return;
    downloadCsv({ filename: `sponsor-report-${report.from}-to-${report.to}.csv`, csv: buildSponsorReportCsv(report) });
  };

  const sponsors = Array.isArray(report?.sponsors) ? report.sponsors : [];

  return (
    <SatinPanel depth="inset" className="rounded-xl p-3.5 space-y-3" data-testid="sponsor-report">
      <div className="flex flex-wrap items-end gap-2.5">
        <h3 className="w-full sm:w-auto text-sm font-bold text-[#F2F7FF] sm:mr-auto sm:self-center">Sponsor Report</h3>
        <div className="grid grid-cols-2 gap-2.5 w-full sm:w-auto">
          <label className="text-[11px] font-semibold text-[#BDD0E2] flex flex-col gap-1 min-w-0">
            From
            <input type="date" aria-label="Report From" value={from} max={to} onChange={(e) => setFrom(e.target.value)} className={FIELD} />
          </label>
          <label className="text-[11px] font-semibold text-[#BDD0E2] flex flex-col gap-1 min-w-0">
            To
            <input type="date" aria-label="Report To" value={to} min={from} onChange={(e) => setTo(e.target.value)} className={FIELD} />
          </label>
        </div>
        <div className="grid grid-cols-2 gap-2.5 w-full sm:w-auto sm:flex">
          <SatinButton
            variant="primary"
            size="sm"
            disabled={loading || !from || !to}
            data-testid="load-sponsor-report"
            onClick={load}
            className="min-h-[44px] sm:min-h-[40px] px-3.5 text-xs font-bold inline-flex items-center justify-center gap-1.5"
          >
            {loading && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
            Show Report
          </SatinButton>
          <SatinButton
            variant="secondary"
            size="sm"
            disabled={!report || sponsors.length === 0}
            data-testid="export-sponsor-report"
            onClick={exportCsv}
            className="min-h-[44px] sm:min-h-[40px] px-3.5 text-xs font-bold inline-flex items-center justify-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            Export CSV
          </SatinButton>
        </div>
      </div>

      {error && <p role="alert" className="text-xs font-semibold text-[#EF4444]">{error}</p>}

      {report && (
        <div className="grid grid-cols-3 gap-2" data-testid="sponsor-report-totals">
          {[
            { icon: Timer, label: 'Total Screen Time', value: formatAirtime(report.totalSeconds), id: 'time' },
            { icon: Eye, label: 'Appearances', value: Number(report.totalAppearances || 0).toLocaleString('en-US'), id: 'appearances' },
            { icon: Tv, label: 'Screens', value: Number(report.screenCount || 0).toLocaleString('en-US'), id: 'screens' },
          ].map(({ icon: Icon, label, value, id }) => (
            <SatinPanel key={id} depth="row" className="rounded-lg px-2.5 sm:px-3 py-2 flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-2.5 min-w-0" data-testid={`sponsor-report-total-${id}`}>
              <Icon className="w-4 h-4 text-[#9fd0d8] shrink-0" aria-hidden="true" />
              <div className="min-w-0">
                <p className="text-[11px] font-semibold text-[#9FB3C8] leading-tight">{label}</p>
                <p className="text-sm sm:text-base font-extrabold text-[#FFFFFF] tabular-nums whitespace-nowrap">{value}</p>
              </div>
            </SatinPanel>
          ))}
        </div>
      )}

      {report && sponsors.length === 0 && !loading && (
        <p className="text-xs text-[#9FB3C8]" data-testid="sponsor-report-empty">No Screen Time In This Range</p>
      )}

      {sponsors.length > 0 && (
        <div className="sm:hidden space-y-2" data-testid="sponsor-report-cards">
          {sponsors.map((s) => (
            <SatinPanel key={s.name} depth="row" className="rounded-lg p-3 space-y-2" data-testid="sponsor-report-card">
              <div className="flex items-baseline justify-between gap-2">
                <p className="text-sm font-bold text-[#FFFFFF] min-w-0 break-words">{s.name}</p>
                <p className="text-sm font-extrabold text-[#FFFFFF] tabular-nums whitespace-nowrap">{formatAirtime(s.seconds)}</p>
              </div>
              <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-[#BDD0E2] tabular-nums">
                <span>{Number(s.appearances).toLocaleString('en-US')} Appearances</span>
                <span>{s.share}% Share</span>
              </div>
              <div className="flex flex-wrap gap-1">
                {s.screens.map((sc) => (
                  <span key={sc.name} className="px-2 py-0.5 rounded-full bg-[#132A42] border border-[#445E77] text-[11px] font-semibold text-[#F2F7FF]">
                    {sc.name} · {formatAirtime(sc.seconds)}
                  </span>
                ))}
              </div>
            </SatinPanel>
          ))}
        </div>
      )}

      {sponsors.length > 0 && (
        <div className="hidden sm:block overflow-x-auto">
          <table className="cmd-satin-table w-full text-left text-xs text-[#F2F7FF]" data-testid="sponsor-report-table">
            <thead>
              <tr className="text-[11px] text-[#9FB3C8]">
                <th className="px-2.5 py-2 font-semibold">Sponsor</th>
                <th className="px-2.5 py-2 font-semibold text-right">Screen Time</th>
                <th className="px-2.5 py-2 font-semibold text-right">Appearances</th>
                <th className="px-2.5 py-2 font-semibold text-right">Share</th>
                <th className="px-2.5 py-2 font-semibold">Screens</th>
              </tr>
            </thead>
            <tbody>
              {sponsors.map((s) => (
                <tr key={s.name} data-testid="sponsor-report-row">
                  <td className="px-2.5 py-2 font-bold text-[#FFFFFF]">{s.name}</td>
                  <td className="px-2.5 py-2 text-right tabular-nums">{formatAirtime(s.seconds)}</td>
                  <td className="px-2.5 py-2 text-right tabular-nums">{Number(s.appearances).toLocaleString('en-US')}</td>
                  <td className="px-2.5 py-2 text-right tabular-nums">{s.share}%</td>
                  <td className="px-2.5 py-2">
                    <div className="flex flex-wrap gap-1">
                      {s.screens.map((sc) => (
                        <span key={sc.name} className="px-2 py-0.5 rounded-full bg-[#132A42] border border-[#445E77] text-[11px] font-semibold whitespace-nowrap">
                          {sc.name} · {formatAirtime(sc.seconds)}
                        </span>
                      ))}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </SatinPanel>
  );
}
