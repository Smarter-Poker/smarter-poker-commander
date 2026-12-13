const ICONS = { checkin: 0, waiting: 1, balances: 2, member: 3, points: 4 };

export function KioskIcon({ name = 'checkin', className = '', size, ...props }) {
  return <span {...props} aria-hidden="true" data-kiosk-icon={name} className={`kiosk-chrome-icon ${className}`} style={{ '--kiosk-icon-position': `${ICONS[name] * 25}%`, ...(size ? { width: size, height: size } : {}) }} />;
}

export function KioskAction({ icon, title, detail, className = '', onClick }) {
  return <button type="button" className={`cmd-device-key kiosk-destination ${className}`} onClick={onClick}>
    <KioskIcon name={icon} />
    <span className="kiosk-destination-copy"><strong>{title}</strong><span>{detail}</span></span>
  </button>;
}
