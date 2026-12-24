/**
 * Note that a display tournament tool was shown on a staff screen, once per tool
 * per device per day (src/lib/commander/toolUsage.js). Best effort: never
 * blocks or breaks the screen. Staff sessions only.
 */
import { useEffect } from 'react';
import { commanderFetch } from '../lib/commander/commanderFetch';
import { shouldRecordScreen } from '../lib/commander/screenUsage';
import { isSeenTool } from '../lib/commander/toolUsage';

export function useToolShown(tool, shown) {
  useEffect(() => {
    if (!shown || !isSeenTool(tool) || typeof window === 'undefined') return;
    try {
      if (!window.localStorage.getItem('commander_staff')) return;
      const today = new Date();
      const dayKey = `${today.getFullYear()}-${today.getMonth() + 1}-${today.getDate()}`;
      if (!shouldRecordScreen(window.localStorage, `tool:${tool}`, dayKey)) return;
      commanderFetch('/api/commander/usage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tool }),
      }).catch(() => {});
    } catch {
      // usage is never worth breaking a screen for
    }
  }, [tool, shown]);
}
