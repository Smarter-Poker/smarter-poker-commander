/** Summary values and captions inherit one type size and wrap inside the same frame. */
export default function CommanderMetricCard({
  label, value, className = '', color, labelFirst = false, header, footer,
  as: Element = 'div', ...elementProps
}) {
  const caption = <span className="cmd-metric-label">{label}</span>;
  return (
    <Element className={`cmd-panel cmd-metric-card ${className}`} {...elementProps}>
      {header}
      {labelFirst && caption}
      <span className="cmd-metric-value font-bold" style={{ color }}>{value}</span>
      {!labelFirst && caption}
      {footer}
    </Element>
  );
}
