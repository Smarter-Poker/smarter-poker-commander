/**
 * Global header registry (owner direction, 2026-12-11: "EVERY single page, and
 * sub page of the club commander has the same global header").
 *
 * pages/_app.js is the one place that decides which header a route wears
 * (globalHeaderOwner). On a 'layout' route the page's CommanderLayout draws the
 * approved Smarter.Poker bar with its own full staff menu. When the page has
 * not mounted a CommanderLayout (a loading or error state that returns early,
 * or a new page that never uses the layout) the app draws the same bar itself
 * through LayoutHeaderFallback.
 *
 * CommanderLayout registers here while it is mounted. The count lives in a
 * small external store, so registering re-renders only the fallback and never
 * the page: a page's own effects are not re-run by the header bookkeeping.
 * The fallback draws nothing on the server or before it has mounted, and a
 * child's layout effect commits before the fallback's mount effect, so a page
 * that renders CommanderLayout on its first pass never shows a second bar.
 */
import { createContext, useContext, useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react';

export const GlobalHeaderRegistryContext = createContext(null);

const useIsomorphicLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

export function createGlobalHeaderRegistry() {
  let count = 0;
  const listeners = new Set();
  const notify = () => listeners.forEach((listener) => listener());
  return {
    register() {
      count += 1;
      notify();
      return () => {
        count -= 1;
        notify();
      };
    },
    count: () => count,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** Called by the CommanderLayout shim: "this page draws its own global header". */
export function useRegisterLayoutGlobalHeader() {
  const registry = useContext(GlobalHeaderRegistryContext);
  useIsomorphicLayoutEffect(() => (registry ? registry.register() : undefined), [registry]);
}

// The server never draws the fallback: it assumes the layout draws the bar.
const serverCount = () => 1;

/** Renders its children (the app's bar) only while no CommanderLayout is mounted. */
export function LayoutHeaderFallback({ registry, children }) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const layoutHeaders = useSyncExternalStore(registry.subscribe, registry.count, serverCount);
  return mounted && layoutHeaders === 0 ? children : null;
}
