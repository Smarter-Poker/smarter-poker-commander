/**
 * View Drawing Record (2026-12-11, lane 3): the entrants of one draw, their
 * tickets and ticket ranges, the method, the seed and the receipt, with a
 * printable copy. A draw made before records were kept says so.
 */
import { useEffect } from 'react';
import { X, Printer } from 'lucide-react';

function money(v) {
  const n = Number(v) || 0;
  return `$${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
}

function when(iso) {
  if (!iso) return '';
  return new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function drawingRecordHtml(draw, promotionName) {
  const r = draw?.record;
  const rows = (r?.entrants || []).map((e) => `<tr${e.key === draw?.winner?.key ? ' style="font-weight:700"' : ''}><td>${esc(e.player_name)}</td><td>${e.tickets}</td><td>${e.first_ticket + 1} To ${e.last_ticket + 1}</td></tr>`).join('');
  return `<!DOCTYPE html><html><head><title>Drawing Record</title><style>
body{font-family:Arial,sans-serif;color:#000;margin:24px}h1{font-size:20px}table{border-collapse:collapse;width:100%;margin-top:12px}
td,th{border:1px solid #999;padding:4px 6px;font-size:12px;text-align:left}p{font-size:12px;margin:4px 0}code{word-break:break-all}
</style></head><body>
<h1>Drawing Record: ${esc(promotionName || 'Drawing')}</h1>
<p>Drawn ${esc(when(draw?.drawn_at))} By ${esc(draw?.drawn_by_name)}</p>
<p>Winner: ${esc(draw?.winner?.player_name)} (Ticket ${Number(draw?.ticket_index) + 1} Of ${esc(draw?.total_tickets)}), Prize ${esc(money(draw?.prize_value))}</p>
<p>Method: ${esc(r?.method)}</p>
<p>Seed: <code>${esc(r?.seed || draw?.seed)}</code></p>
<p>Receipt: <code>${esc(r?.receipt)}</code></p>
<table><thead><tr><th>Entrant</th><th>Tickets</th><th>Ticket Numbers</th></tr></thead><tbody>${rows}</tbody></table>
</body></html>`;
}

export default function DrawingRecordModal({ draw, promotionName, onClose }) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose?.(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  if (!draw) return null;
  const r = draw.record;
  const check = draw.record_check || {};
  const hasList = Boolean(r && Array.isArray(r.entrants));

  const print = () => {
    const w = window.open('', '_blank', 'width=800,height=900');
    if (!w) return;
    w.document.open();
    w.document.write(drawingRecordHtml(draw, promotionName));
    w.document.close();
    w.focus();
    w.print();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 bg-black/70" role="dialog" aria-modal="true" aria-label="Drawing Record">
      <div
        className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-xl p-4 text-[#F2F7FF]"
        style={{ background: 'var(--sd-navy)', boxShadow: 'var(--sd-panel-depth)', border: '1px solid var(--sd-line)' }}
      >
        <div className="flex items-start justify-between gap-2 mb-3">
          <div>
            <h2 className="text-lg font-bold">Drawing Record</h2>
            <p className="text-xs text-[#BDD0E2]">{`${promotionName || 'Drawing'} - Drawn ${when(draw.drawn_at)} By ${draw.drawn_by_name || 'Staff'}`}</p>
          </div>
          <button type="button" aria-label="Close" onClick={onClose} className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg hover:bg-white/10">
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        <p className="text-sm">{`Winner: ${draw.winner?.player_name || 'Unknown'} - Ticket ${Number(draw.ticket_index) + 1} Of ${draw.total_tickets} - ${money(draw.prize_value)}`}</p>

        {!r ? (
          <p className="mt-3 text-sm text-[#BDD0E2]" data-testid="no-drawing-record">
            This Drawing Was Made Before Drawing Records Were Kept. Only The Seed, The Ticket Count And The Winning Ticket Were Stored.
          </p>
        ) : (
          <>
            <p className={`mt-3 text-sm font-semibold ${check.ok || check.trimmed ? 'text-[#F2F7FF]' : 'text-[#FCA5A5]'}`} data-testid="drawing-record-check">
              {check.trimmed
                ? 'Entrant List Not Kept For Older Draws. The Receipt Below Still Identifies It.'
                : check.ok
                  ? 'Record Checked: The Seed Picks This Winner And The Receipt Matches The Entrants.'
                  : 'Record Check Failed: The Record Does Not Reproduce This Winner.'}
            </p>
            <p className="mt-2 text-xs text-[#BDD0E2]">{`Method: ${r.method}`}</p>
            <p className="mt-1 text-xs text-[#BDD0E2] break-all">{`Seed: ${r.seed}`}</p>
            <p className="mt-1 text-xs text-[#BDD0E2] break-all">{`Receipt: ${r.receipt}`}</p>
            {hasList && (
              <table className="w-full mt-3 text-sm">
                <thead>
                  <tr className="text-left text-xs text-[#BDD0E2]">
                    <th className="py-1">Entrant</th>
                    <th className="py-1">Tickets</th>
                    <th className="py-1">Ticket Numbers</th>
                  </tr>
                </thead>
                <tbody>
                  {r.entrants.map((e) => (
                    <tr key={e.key} className={`border-t border-[#2A4560] ${e.key === draw.winner?.key ? 'font-bold text-[#F2F7FF]' : ''}`}>
                      <td className="py-1.5 pr-2">{e.player_name}</td>
                      <td className="py-1.5 pr-2 tabular-nums">{e.tickets}</td>
                      <td className="py-1.5 tabular-nums">{`${e.first_ticket + 1} To ${e.last_ticket + 1}`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </>
        )}

        <div className="flex justify-end gap-2 mt-4">
          <button type="button" onClick={print} className="cmd-btn cmd-btn-secondary min-h-[44px] px-4 text-sm inline-flex items-center gap-2">
            <Printer className="w-4 h-4" aria-hidden="true" /> Print Record
          </button>
          <button type="button" onClick={onClose} className="cmd-btn min-h-[44px] px-4 text-sm">Close</button>
        </div>
      </div>
    </div>
  );
}
