/** Summary values and captions inherit one type size and wrap inside the same frame. */
export default function CommanderMetricCard({
  label, value, className = '', color, labelFirst = false, header, footer,
}) {
  const caption = <div className="cmd-metric-label">{label}</div>;
  return (
    <div className={`cmd-panel cmd-metric-card ${className}`}>
      {header}
      {labelFirst && caption}
      <div className="cmd-metric-value font-bold" style={{ color }}>{value}</div>
      {!labelFirst && caption}
      {footer}
    </div>
  );
}
