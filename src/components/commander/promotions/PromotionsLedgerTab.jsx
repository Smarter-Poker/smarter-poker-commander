/**
 * Promotions Ledger and Daily Report for the cage (2026-12-11, lane 3).
 * Every award, cage payout, void and jackpot pool entry in a range of the
 * venue's business days, with totals and CSV export, and the daily report.
 * Read only (GET /api/commander/promotions/ledger).
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import { Download, Loader2, AlertCircle, RefreshCw, AlertTriangle, Camera, ShieldCheck } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { readJson } from '../../../lib/commander/apiShape';
import { downloadCsv } from '../../../lib/commander/reportExport';
import { LEDGER_CSV_HEADERS, ledgerCsvRows } from '../../../lib/commander/promotionsLedger';
import { SatinButton, SatinPanel } from '../shared/Satin';

const FeltPhotoLightboxModal = dynamic(
  () => import('./FeltPhotoLightboxModal'),
  { ssr: false }
);

function money(n) {
  const v = Number(n) || 0;
  return `$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function when(iso, timeZone) {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: timeZone || undefined });
  } catch {
    return new Date(iso).toLocaleString('en-US');
  }
}

// 'YYYY-MM-DD' -> 'Dec 11' (a calendar date, no time zone shift).
export function shortDay(key) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(key || ''));
  if (!m) return '';
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

const panel = {
  background: 'var(--sd-navy)',
  boxShadow: 'var(--sd-panel-depth)',
  border: '1px solid var(--sd-line)',
  borderRadius: 12,
  padding: 14,
  color: 'var(--sd-text)',
  minWidth: 0,
};

const inputStyle = {
  minHeight: 44, padding: '6px 10px', borderRadius: 8, background: '#132A42', color: '#F2F7FF', border: '1px solid #445E77', fontSize: 14,
};

export default function PromotionsLedgerTab({ venueId, today }) {
  const [from, setFrom] = useState(today || '');
  const [to, setTo] = useState(today || '');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [eventFilter, setEventFilter] = useState('all');
  const [lightboxPhoto, setLightboxPhoto] = useState(null);

  useEffect(() => {
    if (today && !from) { setFrom(today); setTo(today); }
  }, [today, from]);

  const load = useCallback(async () => {
    if (!venueId || !from || !to) return;
    setLoading(true);
    try {
      const q = `venue_id=${encodeURIComponent(venueId)}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
      const res = await commanderFetch(`/api/commander/promotions/ledger?${q}`);
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        const e = json?.error;
        setError(typeof e === 'string' ? e : e?.message || `Could Not Load The Ledger (${res.status})`);
        return;
      }
      setData(json.data);
      setError(null);
    } catch (err) {
      setError(err?.message || 'Could Not Load The Ledger');
    } finally {
      setLoading(false);
    }
  }, [venueId, from, to]);

  useEffect(() => { load(); }, [load]);

  const events = useMemo(() => [...new Set((data?.rows || []).map((r) => r.event))].sort(), [data]);
  const rows = useMemo(() => (data?.rows || []).filter((r) => eventFilter === 'all' || r.event === eventFilter), [data, eventFilter]);
  const shownTotal = rows.reduce((s, r) => s + (Number(r.amount) || 0), 0);
  const r = data?.report;
  const solvency = r?.solvency || null;
  const unfiledW2gCount = Number(r?.unfiled_w2g_count || 0);
  const itemizedSince = r?.progressive_itemized_since || '';
  const dropsNotItemized = Boolean(itemizedSince) && from && from < itemizedSince;

  const exportCsv = () => {
    if (!rows.length) return;
    downloadCsv({
      filename: `promotions-ledger-${from}-to-${to}.csv`,
      sections: [
        { title: `Promotions Ledger ${from} To ${to}`, headers: LEDGER_CSV_HEADERS, rows: ledgerCsvRows(rows, (iso) => when(iso, data?.time_zone)) },
        {
          title: 'Daily Report',
          headers: ['Line', 'Amount'],
          rows: r ? [
            ['Jackpot Money Held Now', r.jackpot_held.toFixed(2)],
            ['Jackpot Paid Out', r.jackpot_paid_out.toFixed(2)],
            ['Jackpot Drops', r.jackpot_drops.toFixed(2)],
            ['Jackpot Adjustments', (r.jackpot_adjustments || 0).toFixed(2)],
            ['High Hand Prizes Paid', r.high_hand_paid.toFixed(2)],
            [`Awards Paid (${r.awards_paid_count})`, r.awards_paid_amount.toFixed(2)],
            [`Awards Voided (${r.awards_voided_count})`, r.awards_voided_amount.toFixed(2)],
            ['Cage Paid Out', r.cage_paid_out.toFixed(2)],
            ['Cage Payouts Voided', r.cage_voided.toFixed(2)],
          ] : [],
        },
      ],
    });
  };

  const tiles = r ? [
    ['Jackpot Money Held', r.jackpot_held, 'Now, All Live Pools'],
    ['Jackpot Paid Out', r.jackpot_paid_out, 'Bad Beat And Pool Payouts'],
    ['Jackpot Drops', r.jackpot_drops, r.jackpot_adjustments ? `${money(r.jackpot_adjustments)} Adjusted` : 'Added To The Pools'],
    ['High Hand Prizes Paid', r.high_hand_paid, 'From The Cage'],
    ['Awards Paid', r.awards_paid_amount, `${r.awards_paid_count} ${r.awards_paid_count === 1 ? 'Award' : 'Awards'}`],
    ['Awards Voided', r.awards_voided_amount, `${r.awards_voided_count} ${r.awards_voided_count === 1 ? 'Award' : 'Awards'}`],
    ['Cage Paid Out', r.cage_paid_out, r.cage_voided > 0 ? `${money(r.cage_voided)} Voided` : 'Nothing Voided'],
  ] : [];

  return (
    <div style={{ display: 'grid', gap: 14, gridTemplateColumns: 'minmax(0, 1fr)', minWidth: 0 }} data-testid="promotions-ledger">
      <section style={panel} aria-label="Ledger Dates">
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-end', gap: 10 }}>
          <label style={{ fontSize: 12, color: 'var(--sd-silver)' }}>
            <span style={{ display: 'block', marginBottom: 4 }}>From Business Day</span>
            <input type="date" aria-label="From Business Day" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} style={inputStyle} />
          </label>
          <label style={{ fontSize: 12, color: 'var(--sd-silver)' }}>
            <span style={{ display: 'block', marginBottom: 4 }}>To Business Day</span>
            <input type="date" aria-label="To Business Day" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} style={inputStyle} />
          </label>
          <label style={{ fontSize: 12, color: 'var(--sd-silver)' }}>
            <span style={{ display: 'block', marginBottom: 4 }}>Event</span>
            <select aria-label="Event" value={eventFilter} onChange={(e) => setEventFilter(e.target.value)} style={inputStyle}>
              <option value="all">All Events</option>
              {events.map((ev) => <option key={ev} value={ev}>{ev}</option>)}
            </select>
          </label>
          <button type="button" onClick={load} disabled={loading} className="cmd-btn cmd-btn-secondary" style={{ minHeight: 44, padding: '6px 14px', fontSize: 13, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            {loading ? <Loader2 size={15} className="animate-spin" aria-hidden="true" /> : <RefreshCw size={15} aria-hidden="true" />} Refresh
          </button>
          <button
            type="button"
            onClick={exportCsv}
            disabled={!rows.length}
            title={rows.length ? undefined : 'Nothing To Export For These Dates'}
            className="cmd-btn cmd-btn-primary"
            style={{ minHeight: 44, padding: '6px 14px', fontSize: 13, display: 'inline-flex', alignItems: 'center', gap: 6, opacity: rows.length ? 1 : 0.5 }}
          >
            <Download size={15} aria-hidden="true" /> Export CSV
          </button>
        </div>
        {error && (
          <p role="alert" style={{ margin: '10px 0 0', fontSize: 13, color: '#FCA5A5', display: 'flex', alignItems: 'center', gap: 6 }}>
            <AlertCircle size={15} aria-hidden="true" /> {error}
          </p>
        )}
      </section>

      {r && (
        <section style={panel} aria-label="Daily Report" data-testid="promotions-daily-report">
          <h2 style={{ margin: '0 0 10px', fontSize: 16, fontWeight: 700 }}>{from === to ? `Daily Report ${from}` : `Report ${from} To ${to}`}</h2>
          <div style={{ display: 'grid', gap: 8, gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))' }}>
            {tiles.map(([label, amount, sub]) => (
              <div key={label} style={{ boxShadow: 'var(--sd-row-depth)', borderRadius: 10, padding: '10px 12px', background: '#0A182999' }}>
                <div style={{ fontSize: 12, color: 'var(--sd-silver)' }}>{label}</div>
                <div className="tabular-nums" style={{ fontSize: 20, fontWeight: 700 }}>{money(amount)}</div>
                <div style={{ fontSize: 11, color: 'var(--sd-silver)' }}>{sub}</div>
              </div>
            ))}
          </div>
          <p style={{ margin: '10px 0 0', fontSize: 11, color: 'var(--sd-silver)' }}>
            Money Paid Is Read From The Cage Payout Rows. Every Drop, Payout, Adjustment And Close On A Jackpot Card Is Listed Below With The Jackpot&apos;s Name.
          </p>
          {dropsNotItemized && (
            <p data-testid="drops-not-itemized" style={{ margin: '6px 0 0', fontSize: 12, color: '#FCA5A5' }}>
              {`Drops Before ${shortDay(itemizedSince)} Are Not Itemized. Earlier Jackpot Card Drops Wrote No Row; They Are Only In The Amount Held.`}
            </p>
          )}
        </section>
      )}

      {solvency && (
        <SatinPanel as="section" depth="raised" style={{ padding: 14 }} aria-label="Promo Fund Solvency" data-testid="promo-fund-solvency">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
            <h2 style={{ margin: 0, fontSize: 16, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 8 }}>
              <ShieldCheck size={17} color={solvency.burn_warning ? '#FCA5A5' : '#1054AE'} aria-hidden="true" />
              Promo Fund Solvency And Burn Rate
            </h2>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span
                data-testid="solvency-status-pill"
                style={{
                  fontSize: 12,
                  fontWeight: 700,
                  padding: '3px 10px',
                  borderRadius: 999,
                  background: solvency.burn_warning ? 'rgba(239,68,68,0.18)' : 'rgba(16, 84, 174,0.15)',
                  color: solvency.burn_warning ? '#FCA5A5' : '#F2F7FF',
                  border: `1px solid ${solvency.burn_warning ? 'rgba(239,68,68,0.45)' : 'rgba(16, 84, 174,0.4)'}`,
                }}
              >
                {solvency.status === 'critical'
                  ? 'Critical Deficit'
                  : solvency.status === 'deficit'
                    ? 'Burn Exceeds Drops'
                    : solvency.status === 'watch'
                      ? 'Watch Burn Rate'
                      : 'Healthy Solvency'}
              </span>
              {unfiledW2gCount > 0 && (
                <span
                  data-testid="unfiled-w2g-summary-badge"
                  style={{
                    fontSize: 12,
                    fontWeight: 700,
                    padding: '3px 10px',
                    borderRadius: 999,
                    background: 'rgba(239,68,68,0.18)',
                    color: '#FCA5A5',
                    border: '1px solid rgba(239,68,68,0.45)',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                  }}
                >
                  <AlertTriangle size={13} aria-hidden="true" />
                  {`${unfiledW2gCount} Unfiled W-2G`}
                </span>
              )}
            </div>
          </div>

          <div style={{ display: 'grid', gap: 8, gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))' }}>
            <div style={{ boxShadow: 'var(--sd-row-depth)', borderRadius: 10, padding: '10px 12px', background: '#0A182999' }}>
              <div style={{ fontSize: 12, color: 'var(--sd-silver)' }}>Drops Collected</div>
              <div className="tabular-nums" style={{ fontSize: 18, fontWeight: 700 }}>{money(solvency.drops_collected)}</div>
              <div style={{ fontSize: 11, color: 'var(--sd-silver)' }}>Selected Window</div>
            </div>
            <div style={{ boxShadow: 'var(--sd-row-depth)', borderRadius: 10, padding: '10px 12px', background: '#0A182999' }}>
              <div style={{ fontSize: 12, color: 'var(--sd-silver)' }}>Total Promo Payouts</div>
              <div className="tabular-nums" style={{ fontSize: 18, fontWeight: 700 }}>{money(solvency.total_payouts)}</div>
              <div style={{ fontSize: 11, color: 'var(--sd-silver)' }}>Jackpots, High Hands, Awards</div>
            </div>
            <div style={{ boxShadow: 'var(--sd-row-depth)', borderRadius: 10, padding: '10px 12px', background: '#0A182999' }}>
              <div style={{ fontSize: 12, color: 'var(--sd-silver)' }}>Net Fund Flow</div>
              <div className="tabular-nums" style={{ fontSize: 18, fontWeight: 700, color: solvency.net_flow < 0 ? '#FCA5A5' : '#F2F7FF' }}>
                {`${solvency.net_flow < 0 ? '-' : '+'}${money(Math.abs(solvency.net_flow))}`}
              </div>
              <div style={{ fontSize: 11, color: 'var(--sd-silver)' }}>Drops Minus Payouts</div>
            </div>
            <div style={{ boxShadow: 'var(--sd-row-depth)', borderRadius: 10, padding: '10px 12px', background: '#0A182999' }}>
              <div style={{ fontSize: 12, color: 'var(--sd-silver)' }}>Reserve Ratio</div>
              <div className="tabular-nums" style={{ fontSize: 18, fontWeight: 700 }}>
                {solvency.reserve_ratio === null ? 'N/A' : `${solvency.reserve_ratio}x`}
              </div>
              <div style={{ fontSize: 11, color: 'var(--sd-silver)' }}>
                {solvency.burn_rate_pct === null ? 'No Drops Recorded' : `Burn Rate: ${solvency.burn_rate_pct}%`}
              </div>
            </div>
          </div>

          {solvency.burn_warning && (
            <p
              role="alert"
              data-testid="solvency-burn-warning"
              style={{
                margin: '10px 0 0',
                padding: '8px 12px',
                borderRadius: 8,
                background: 'rgba(239,68,68,0.14)',
                border: '1px solid rgba(239,68,68,0.4)',
                fontSize: 12,
                fontWeight: 600,
                color: '#FCA5A5',
                display: 'flex',
                alignItems: 'center',
                gap: 6,
              }}
            >
              <AlertTriangle size={15} aria-hidden="true" />
              {solvency.warning_message || 'Burn Rate Alert: Promotion Payouts Exceed Jackpot Drops In This Window.'}
            </p>
          )}
        </SatinPanel>
      )}

      <section style={panel} aria-label="Ledger">
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', marginBottom: 8 }}>
          <h2 style={{ margin: 0, fontSize: 16, fontWeight: 700 }}>Ledger</h2>
          <span className="tabular-nums" style={{ fontSize: 13, color: 'var(--sd-silver)' }}>{`${rows.length} ${rows.length === 1 ? 'Entry' : 'Entries'} | ${money(shownTotal)}`}</span>
        </div>
        {data?.capped && <p style={{ fontSize: 12, color: '#FCA5A5', margin: '0 0 8px' }}>Some Rows Were Left Out. Choose Fewer Days.</p>}
        {rows.length === 0 ? (
          <p style={{ margin: 0, fontSize: 14, color: 'var(--sd-silver)' }}>{loading ? 'Loading' : 'No Promotion Money Moved On These Days'}</p>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr style={{ textAlign: 'left', color: 'var(--sd-silver)' }}>
                  <th style={{ padding: '6px 8px' }}>When</th>
                  <th style={{ padding: '6px 8px' }}>Event</th>
                  <th style={{ padding: '6px 8px' }}>Source</th>
                  <th style={{ padding: '6px 8px' }}>Player</th>
                  <th style={{ padding: '6px 8px', textAlign: 'right' }}>Amount</th>
                  <th style={{ padding: '6px 8px' }}>By</th>
                  <th style={{ padding: '6px 8px' }}>Compliance</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row, i) => (
                  <tr key={`${row.ref}-${row.event}-${i}`} style={{ borderTop: '1px solid #2A4560', color: /Voided/.test(row.event) ? '#FCA5A5' : undefined }}>
                    <td style={{ padding: '6px 8px', whiteSpace: 'nowrap' }}>{when(row.at, data?.time_zone)}</td>
                    <td style={{ padding: '6px 8px' }}>{row.event}</td>
                    <td style={{ padding: '6px 8px' }}>
                      {row.source}
                      {row.kind === 'progressive' && row.note ? (
                        <div style={{ fontSize: 11, color: 'var(--sd-silver)' }}>{row.note}</div>
                      ) : null}
                    </td>
                    <td style={{ padding: '6px 8px' }}>{row.player}</td>
                    <td className="tabular-nums" style={{ padding: '6px 8px', textAlign: 'right' }}>{money(row.amount)}</td>
                    <td style={{ padding: '6px 8px' }}>{row.by}</td>
                    <td style={{ padding: '6px 8px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        {row.w2g_unfiled && (
                          <span
                            data-testid="unfiled-w2g-badge"
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              padding: '2px 8px',
                              borderRadius: 999,
                              fontSize: 11,
                              fontWeight: 700,
                              background: 'rgba(239,68,68,0.18)',
                              color: '#FCA5A5',
                              border: '1px solid rgba(239,68,68,0.45)',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            <AlertTriangle size={12} aria-hidden="true" />
                            Unfiled W-2G
                          </span>
                        )}
                        {row.proof_photo_url && (
                          <SatinButton
                            variant="ghost"
                            size="sm"
                            data-testid="ledger-photo-thumb"
                            aria-label={`View Felt Photo For ${row.player || row.source || 'Entry'}`}
                            onClick={() => setLightboxPhoto({
                              url: row.proof_photo_url,
                              title: `Felt Photo Proof - ${row.player || row.source}`,
                              subtitle: `${row.event} | ${money(row.amount)}`,
                            })}
                            className="min-h-[44px] sm:min-h-[36px] px-2 text-xs inline-flex items-center gap-1.5"
                          >
                            <img
                              src={row.proof_photo_url}
                              alt="Felt Proof"
                              style={{ width: 24, height: 18, objectFit: 'cover', borderRadius: 4 }}
                            />
                            <Camera size={13} aria-hidden="true" />
                            Photo
                          </SatinButton>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {lightboxPhoto && (
        <FeltPhotoLightboxModal
          open={Boolean(lightboxPhoto)}
          photoUrl={lightboxPhoto.url}
          title={lightboxPhoto.title}
          subtitle={lightboxPhoto.subtitle}
          onClose={() => setLightboxPhoto(null)}
        />
      )}
    </div>
  );
}
