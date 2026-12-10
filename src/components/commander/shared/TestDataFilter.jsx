export default function TestDataFilter({ value, onChange }) {
  return (
    <select
      aria-label="Filter Test Data"
      className="px-3 py-2 rounded-lg bg-[#0A1829] text-[#F2F7FF] border border-[#445E77] text-sm"
      value={value}
      onChange={event => onChange(event.target.value)}
    >
      <option value="all">All Records</option>
      <option value="hide">Hide Test Data</option>
      <option value="only">Only Test Data</option>
    </select>
  );
}
