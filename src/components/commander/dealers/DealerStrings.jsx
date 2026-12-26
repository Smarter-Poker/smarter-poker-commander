export default function DealerStrings({ groups, current }) {
  if (!groups?.length) return null;
  return <div aria-label="Dealer Strings" className="flex flex-wrap items-center gap-x-6 gap-y-1 py-1 text-sm font-bold text-white">
    {groups.map(group => <span key={group[0]} className="inline-flex items-center gap-2">
      {group.map(n => <span key={n} aria-current={Number(current) === n ? 'step' : undefined}
        className={Number(current) === n ? 'rounded bg-[#1054AE] px-1' : undefined}>{n}</span>)}
      <b aria-label="Break" title="Break" className="rounded border border-[#BDD0E2] px-1 text-[#BDD0E2]">B</b>
    </span>)}
  </div>;
}
