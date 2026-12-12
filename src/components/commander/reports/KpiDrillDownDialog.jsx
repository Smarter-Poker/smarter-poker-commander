/**
 * KpiDrillDownDialog
 *
 * Opens a SatinDialog (id="report-kpi-drilldown", registered in SATIN_DIALOG_IDS)
 * displaying underlying rows and metric breakdowns whenever a manager clicks a KPI box.
 */
import { useEffect } from 'react';
import { X } from 'lucide-react';
import { SatinButton, SatinDialog } from '../shared/Satin';

export default function KpiDrillDownDialog({
  open = false,
  onClose,
  title = 'Metric Breakdown',
  subtitle = '',
  value = '',
  columns = [],
  rows = [],
  emptyMessage = 'No Breakdown Rows For This Period',
  footnote = '',
}) {
  useEffect(() => {
    if (!open || typeof onClose !== 'function') return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const normalizedCols = (Array.isArray(columns) ? columns : []).map((col, idx) => (
    typeof col === 'string'
      ? { key: String(idx), label: col, align: idx === 0 ? 'left' : 'right' }
      : { key: col.key ?? String(idx), label: col.label || '', align: col.align || (idx === 0 ? 'left' : 'right') }
  ));

  const safeRows = Array.isArray(rows) ? rows : [];

  return (
    <SatinDialog
      id="report-kpi-drilldown"
      open={Boolean(open)}
      onDismiss={onClose}
      labelledBy="kpi-drilldown-title"
      sheetClassName="w-full max-w-2xl max-h-[85vh] flex flex-col overflow-hidden"
    >
      <div className="px-4 py-3.5 border-b border-[#445E77] flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id="kpi-drilldown-title" className="text-base font-bold text-[#F2F7FF] truncate">
            {title}
          </h2>
          {subtitle && <p className="text-xs text-[#BDD0E2] mt-0.5">{subtitle}</p>}
        </div>
        <div className="flex items-center gap-3 shrink-0">
          {value !== '' && value !== null && value !== undefined && (
            <span className="text-lg font-extrabold text-[#F2F7FF]">{value}</span>
          )}
          <SatinButton
            variant="ghost"
            size="sm"
            onClick={onClose}
            className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center"
            aria-label="Close Breakdown Dialog"
          >
            <X className="w-4 h-4 text-[#BDD0E2]" aria-hidden="true" />
          </SatinButton>
        </div>
      </div>

      <div className="p-4 overflow-y-auto flex-1 space-y-3">
        {safeRows.length === 0 ? (
          <p className="text-sm text-[#BDD0E2] text-center py-8">{emptyMessage}</p>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-[#445E77]/80">
            <table className="w-full text-left border-collapse">
              {normalizedCols.length > 0 && (
                <thead>
                  <tr className="bg-[#132A42]/80 border-b border-[#445E77]">
                    {normalizedCols.map((col) => (
                      <th
                        key={col.key}
                        className={`px-3 py-2 text-xs font-semibold uppercase tracking-wide text-[#F2F7FF] ${
                          col.align === 'right' ? 'text-right' : col.align === 'center' ? 'text-center' : 'text-left'
                        }`}
                      >
                        {col.label}
                      </th>
                    ))}
                  </tr>
                </thead>
              )}
              <tbody className="divide-y divide-[#445E77]/60">
                {safeRows.map((row, rowIdx) => {
                  const isArrayRow = Array.isArray(row);
                  return (
                    <tr key={row?.id || rowIdx} className="hover:bg-[#132A42]/40">
                      {normalizedCols.map((col, colIdx) => {
                        const cellVal = isArrayRow ? row[colIdx] : row?.[col.key];
                        return (
                          <td
                            key={col.key}
                            className={`px-3 py-2.5 text-xs ${
                              colIdx === 0 ? 'font-medium text-[#F2F7FF]' : 'text-[#BDD0E2] font-mono'
                            } ${
                              col.align === 'right' ? 'text-right' : col.align === 'center' ? 'text-center' : 'text-left'
                            }`}
                          >
                            {cellVal === null || cellVal === undefined || cellVal === '' ? '--' : String(cellVal)}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {footnote && <p className="text-xs text-[#93A9C0]">{footnote}</p>}
      </div>

      <div className="px-4 py-3 border-t border-[#445E77] flex justify-end">
        <SatinButton
          variant="secondary"
          size="sm"
          onClick={onClose}
          className="min-h-[44px] px-4 py-2 text-xs font-semibold"
        >
          Close
        </SatinButton>
      </div>
    </SatinDialog>
  );
}
