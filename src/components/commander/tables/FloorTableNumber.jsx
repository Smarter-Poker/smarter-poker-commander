export default function FloorTableNumber({ number }) {
  return <span className="inline-flex items-center gap-2 leading-none">
    <span className="text-xs font-semibold">Table</span>
    <strong className="text-xl tabular-nums">{number}</strong>
  </span>;
}
