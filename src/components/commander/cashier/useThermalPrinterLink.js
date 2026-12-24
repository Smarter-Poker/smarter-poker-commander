/** Whether a direct thermal printer is connected, and the quiet reconnect when the page opens. */
import { useState, useEffect } from 'react';

export function useThermalPrinterLink() {
  const [thermalConnected, setThermalConnected] = useState(false);

  useEffect(() => {
    let active = true;
    let unsub = null;
    import('../../../lib/commander/escposPrinter').then((mod) => {
      if (!active) return;
      if (mod.isThermalPrinterConnected()) setThermalConnected(true);
      unsub = mod.subscribeThermalPrinter((info) => {
        if (active) setThermalConnected(Boolean(info?.connected));
      });
      mod.tryReconnectThermalPrinter().then((res) => {
        if (active && res?.connected) setThermalConnected(true);
      }).catch(() => {});
    }).catch(() => {});
    return () => {
      active = false;
      if (unsub) unsub();
    };
  }, []);

  return { thermalConnected, setThermalConnected };
}
