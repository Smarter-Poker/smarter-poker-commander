import { useState } from 'react';
import Link from 'next/link';
import dynamic from 'next/dynamic';

// Table History (2026-12-11): the table's recorded events in time order,
// loaded only when opened.
const TableHistoryPanel = dynamic(() => import('./TableHistoryPanel'), { ssr: false });

export default function TableToolLinks({ table, onMap = false }) {
  const [showHistory, setShowHistory] = useState(false);
  const destinations = [
    ['Table Assignment', 'table-assignments'],
    ['Table Tablet', 'table-tablets'],
    ['Dealer Rotation', 'dealer-rotation'],
  ];
  if (!onMap) destinations.unshift(['Locate On Floor Map', 'floor']);

  return (
    <>
      <nav aria-label={`Tools For Table ${table.table_number ?? table.number}`} className="mb-3 flex min-w-0 max-w-full flex-wrap gap-2">
        {destinations.map(([label, route]) => (
          <Link key={route} href={{ pathname: `/commander/${route}`, query: { tableId: table.id } }}
            className="inline-flex min-h-11 items-center rounded-lg border border-[#445E77] px-3 text-sm font-semibold text-[#86DAFF]">
            {label}
          </Link>
        ))}
        <button type="button" aria-expanded={showHistory} onClick={(e) => { e.stopPropagation(); setShowHistory((v) => !v); }}
          className="inline-flex min-h-11 items-center rounded-lg border border-[#445E77] px-3 text-sm font-semibold text-[#86DAFF]">
          {showHistory ? 'Hide Table History' : 'Table History'}
        </button>
      </nav>
      {showHistory && table.id && (
        // The table cards open on click; using the history must not toggle them.
        <div onClick={(e) => e.stopPropagation()} role="presentation">
          <TableHistoryPanel table={table} />
        </div>
      )}
    </>
  );
}
