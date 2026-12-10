/**
 * CMD-F (2026-12-10): shared pieces for the cmdf-* handler tests.
 *
 * `routePath` lets one test file run against the route as it stood before the
 * change: put a copy beside the route as `<name>.cmdfpre.js` and run with
 * CMDF_PRE=1. The copies are never committed.
 */
export const routePath = (path) => (process.env.CMDF_PRE ? path.replace(/\.js$/, '.cmdfpre.js') : path);
export const PRE = Boolean(process.env.CMDF_PRE);
