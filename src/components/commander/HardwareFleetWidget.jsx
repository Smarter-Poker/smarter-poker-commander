import React, { useEffect, useState } from 'react';
import { apiData, asArray, asObject } from '../../lib/commander/apiShape';
import { commanderFetch } from '../../lib/commander/commanderFetch';

/**
 * Unified Floor Hardware Fleet Watchdog Widget (Phase 5 - P5-17)
 *
 * Displays live tablet battery/charging status, Star CloudPRNT printer state,
 * barcode scanner connectivity, and app version across the venue fleet.
 */
export default function HardwareFleetWidget({
  venueId = null,
  initialData = null,
  fetchFn = null,
}) {
  const [fleet, setFleet] = useState(() => (initialData ? asObject(initialData) : null));
  const [loading, setLoading] = useState(!initialData);
  const [error, setError] = useState('');

  useEffect(() => {
    if (initialData) {
      setFleet(asObject(initialData));
      setLoading(false);
      return;
    }
    let cancelled = false;
    async function load() {
      setLoading(true);
      setError('');
      try {
        const qs = venueId ? `?venue_id=${encodeURIComponent(String(venueId))}` : '';
        const requester = fetchFn || commanderFetch;
        const response = await requester(`/api/commander/system/hardware-fleet${qs}`, {
          credentials: 'same-origin',
        });
        const payload = await response.json();
        if (!response.ok || payload?.success === false) {
          throw new Error('Could Not Load Hardware Fleet Telemetry');
        }
        if (!cancelled) {
          setFleet(apiData(payload));
        }
      } catch {
        if (!cancelled) {
          setError('Could Not Load Hardware Fleet Telemetry');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => { cancelled = true; };
  }, [venueId, initialData, fetchFn]);

  const summary = asObject(fleet?.summary);
  const devices = asArray(fleet?.devices);
  const alertCount = Number(summary.alert_count || 0);

  return (
    <section
      data-testid="hardware-fleet-widget"
      style={{
        background: '#0A1829',
        border: '1px solid #445E77',
        borderRadius: '10px',
        padding: '16px',
        color: '#F2F7FF',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
        <h3 style={{ margin: 0, fontSize: '16px', fontWeight: 700 }}>Floor Hardware Fleet Watchdog</h3>
        <span
          data-testid="hardware-alert-badge"
          style={{
            padding: '4px 10px',
            borderRadius: '999px',
            fontSize: '12px',
            fontWeight: 700,
            background: alertCount > 0 ? '#0F2236' : '#1054AE',
            color: '#F2F7FF',
            border: alertCount > 0 ? '1px solid #EF4444' : 'none',
          }}
        >
          {alertCount > 0 ? `${alertCount} Active Alert${alertCount === 1 ? '' : 's'}` : 'All Fleet Healthy'}
        </span>
      </div>

      {loading && <p style={{ color: '#9FB3C8', margin: 0 }}>Loading Fleet Telemetry...</p>}
      {!loading && error && <p role="alert" style={{ color: '#EF4444', margin: 0 }}>{error}</p>}

      {!loading && !error && (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: '8px', marginBottom: '12px' }}>
            <div style={{ background: '#132A42', padding: '8px', borderRadius: '6px' }}>
              <div style={{ fontSize: '11px', color: '#9FB3C8' }}>Devices</div>
              <div style={{ fontSize: '18px', fontWeight: 700 }}>{Number(summary.total_devices || devices.length)}</div>
            </div>
            <div style={{ background: '#132A42', padding: '8px', borderRadius: '6px' }}>
              <div style={{ fontSize: '11px', color: '#9FB3C8' }}>Low Battery</div>
              <div style={{ fontSize: '18px', fontWeight: 700, color: Number(summary.low_battery_count || 0) > 0 ? '#EF4444' : '#F2F7FF' }}>
                {Number(summary.low_battery_count || 0)}
              </div>
            </div>
            <div style={{ background: '#132A42', padding: '8px', borderRadius: '6px' }}>
              <div style={{ fontSize: '11px', color: '#9FB3C8' }}>Printer Alerts</div>
              <div style={{ fontSize: '18px', fontWeight: 700, color: Number(summary.printer_alert_count || 0) > 0 ? '#EF4444' : '#F2F7FF' }}>
                {Number(summary.printer_alert_count || 0)}
              </div>
            </div>
            <div style={{ background: '#132A42', padding: '8px', borderRadius: '6px' }}>
              <div style={{ fontSize: '11px', color: '#9FB3C8' }}>Scanner Offline</div>
              <div style={{ fontSize: '18px', fontWeight: 700 }}>{Number(summary.scanner_offline_count || 0)}</div>
            </div>
          </div>

          {devices.length === 0 ? (
            <p style={{ color: '#9FB3C8', margin: 0, fontSize: '13px' }}>No Floor Devices Have Reported Telemetry Yet.</p>
          ) : (
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
              <thead>
                <tr style={{ textAlign: 'left', color: '#9FB3C8', borderBottom: '1px solid #445E77' }}>
                  <th style={{ padding: '6px 4px' }}>Device</th>
                  <th style={{ padding: '6px 4px' }}>Battery</th>
                  <th style={{ padding: '6px 4px' }}>Printer</th>
                  <th style={{ padding: '6px 4px' }}>Scanner</th>
                  <th style={{ padding: '6px 4px' }}>Version</th>
                </tr>
              </thead>
              <tbody>
                {devices.map((dev) => (
                  <tr
                    key={dev.device_id}
                    data-alert-active={dev.alert_active ? 'true' : 'false'}
                    style={{
                      borderBottom: '1px solid #132A42',
                      background: dev.alert_active ? 'rgba(239, 68, 68, 0.2)' : 'transparent',
                    }}
                  >
                    <td style={{ padding: '6px 4px', fontWeight: 600 }}>{dev.device_label || dev.device_id}</td>
                    <td style={{ padding: '6px 4px' }}>
                      {dev.battery_pct != null ? `${dev.battery_pct}%` : 'N/A'}
                      {dev.is_charging ? ' (Charging)' : ''}
                    </td>
                    <td style={{ padding: '6px 4px' }}>{dev.printer_status || 'ready'}</td>
                    <td style={{ padding: '6px 4px' }}>{dev.scanner_connected ? 'Connected' : 'Offline'}</td>
                    <td style={{ padding: '6px 4px', color: '#9FB3C8' }}>{dev.app_version || 'unknown'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
    </section>
  );
}
