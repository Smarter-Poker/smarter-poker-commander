import Link from 'next/link';

export default function TableToolLinks({ table, onMap = false }) {
  const destinations = [
    ['Table Assignment', 'table-assignments'],
    ['Table Tablet', 'table-tablets'],
    ['Dealer Rotation', 'dealer-rotation'],
  ];
  if (!onMap) destinations.unshift(['Locate On Floor Map', 'floor']);

  return (
    <nav aria-label={`Tools For Table ${table.table_number ?? table.number}`} className="mb-3 flex min-w-0 max-w-full flex-wrap gap-2">
      {destinations.map(([label, route]) => (
        <Link key={route} href={{ pathname: `/commander/${route}`, query: { tableId: table.id } }}
          className="inline-flex min-h-11 items-center rounded-lg border border-[#445E77] px-3 text-sm font-semibold text-[#86DAFF]">
          {label}
        </Link>
      ))}
    </nav>
  );
}
