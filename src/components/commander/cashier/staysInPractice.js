/**
 * True, with a line on the practice bar, when a key would open a screen of the real room:
 * practice stays put. A file of its own, for the windows that load later: the Cashier page's
 * first load has no room to spare, so the page asks window.__cashierPractice directly.
 */
export const staysInPractice = () => typeof window !== 'undefined' && Boolean(window.__cashierPractice?.outside());
