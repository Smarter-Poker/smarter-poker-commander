/**
 * Web Bluetooth (BLE GATT) Scanner Battery & Sleep Monitor
 *
 * Reads live battery percentage from paired Bluetooth HID/SPP scanners
 * exposing standard GATT Battery Service (0x180F) / Battery Level (0x2A19)
 * on desktop Chrome / Edge / Electron stations. Fails gracefully where
 * Web Bluetooth is unavailable (Safari / iOS).
 */

export const BLE_BATTERY_SERVICE_UUID = 0x180f;
export const BLE_BATTERY_LEVEL_CHAR_UUID = 0x2a19;
export const LOW_BATTERY_THRESHOLD_PCT = 20;

export function isBleBatterySupported() {
  return (
    typeof navigator !== 'undefined'
    && Boolean(navigator.bluetooth && typeof navigator.bluetooth.requestDevice === 'function')
  );
}

/**
 * Request a Bluetooth scanner exposing the GATT Battery Service and subscribe
 * to live battery level notifications. Returns `{ deviceName, batteryPct, isLow, disconnect }`.
 */
export async function connectBleScannerBattery({ onBatteryLevel, onDisconnect } = {}) {
  if (!isBleBatterySupported()) {
    throw new Error('Bluetooth Battery Telemetry Requires Desktop Chrome, Edge, Or Commander Desktop');
  }
  const device = await navigator.bluetooth.requestDevice({
    filters: [{ services: [BLE_BATTERY_SERVICE_UUID] }],
    optionalServices: [BLE_BATTERY_SERVICE_UUID],
  });
  const server = await device.gatt.connect();
  let characteristic;
  let initialView;
  try {
    const service = await server.getPrimaryService(BLE_BATTERY_SERVICE_UUID);
    characteristic = await service.getCharacteristic(BLE_BATTERY_LEVEL_CHAR_UUID);
    initialView = await characteristic.readValue();
  } catch (err) {
    try { if (device.gatt?.connected) device.gatt.disconnect(); } catch { /* ignore */ }
    throw err;
  }

  const readPct = (dataView) => {
    if (!dataView || dataView.byteLength < 1) return null;
    return Math.min(100, Math.max(0, dataView.getUint8(0)));
  };

  const initialPct = readPct(initialView);
  const deviceName = device.name || 'Bluetooth Scanner';

  const handleLevelChange = (ev) => {
    const pct = readPct(ev?.target?.value);
    if (pct !== null && typeof onBatteryLevel === 'function') {
      onBatteryLevel({
        deviceName,
        batteryPct: pct,
        isLow: pct <= LOW_BATTERY_THRESHOLD_PCT,
        at: Date.now(),
      });
    }
  };

  const handleDisconnected = () => {
    if (typeof onDisconnect === 'function') {
      onDisconnect({ deviceName, at: Date.now() });
    }
  };

  device.addEventListener('gattserverdisconnected', handleDisconnected);
  try {
    await characteristic.startNotifications();
    characteristic.addEventListener('characteristicvaluechanged', handleLevelChange);
  } catch { /* some devices only support polling readValue */ }

  if (initialPct !== null && typeof onBatteryLevel === 'function') {
    onBatteryLevel({
      deviceName,
      batteryPct: initialPct,
      isLow: initialPct <= LOW_BATTERY_THRESHOLD_PCT,
      at: Date.now(),
    });
  }

  return {
    deviceName,
    batteryPct: initialPct,
    isLow: initialPct !== null && initialPct <= LOW_BATTERY_THRESHOLD_PCT,
    disconnect: () => {
      try { characteristic.stopNotifications?.().catch?.(() => {}); } catch { /* ignore */ }
      try { characteristic.removeEventListener('characteristicvaluechanged', handleLevelChange); } catch { /* ignore */ }
      try { device.removeEventListener('gattserverdisconnected', handleDisconnected); } catch { /* ignore */ }
      try { if (device.gatt?.connected) device.gatt.disconnect(); } catch { /* ignore */ }
    },
  };
}

export default {
  BLE_BATTERY_SERVICE_UUID,
  BLE_BATTERY_LEVEL_CHAR_UUID,
  LOW_BATTERY_THRESHOLD_PCT,
  isBleBatterySupported,
  connectBleScannerBattery,
};
