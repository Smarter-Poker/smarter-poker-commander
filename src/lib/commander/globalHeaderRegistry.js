/**
 * Global header registry (owner direction, 2026-12-11: "EVERY single page, and
 * sub page of the club commander has the same global header").
 *
 * pages/_app.js is the one place that decides which header a route wears
 * (globalHeaderOwner). On a 'layout' route the page's CommanderLayout draws the
 * approved Smarter.Poker bar with its own full staff menu. When the page has
 * not mounted a CommanderLayout (a loading or error state that returns early,
 * or a new page that never uses the layout) the app draws the same bar itself.
 *
 * CommanderLayout registers here while it is mounted; _app counts the
 * registrations. Children commit their layout effects before the app's
 * passive effects, so a page that renders CommanderLayout on its first pass
 * never shows the app's bar, not even for one frame.
 */
import { createContext, useContext, useEffect, useLayoutEffect } from 'react';

export const GlobalHeaderRegistryContext = createContext(null);

const useIsomorphicLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

/** Called by the CommanderLayout shim: "this page draws its own global header". */
export function useRegisterLayoutGlobalHeader() {
  const registry = useContext(GlobalHeaderRegistryContext);
  useIsomorphicLayoutEffect(() => (registry ? registry.register() : undefined), [registry]);
}
