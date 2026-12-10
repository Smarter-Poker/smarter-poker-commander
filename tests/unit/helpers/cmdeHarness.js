/**
 * CMD-E (2026-12-10) additions to the handler harness: the shared mocks every
 * cmde test installs are listed in each test file (vi.mock is hoisted per
 * file); this adds the builder calls and the storage bucket the routes in this
 * lane use that the in-memory database does not have. `pre(path)` resolves a
 * route either from the working tree or, when CMDE_PRE is set, from a copy of
 * the tree as it stood before this lane (same relative path), which is how
 * each test was shown to fail on the old route.
 */
import { resetWithExtras } from './cmdbHarness';

export function routePath(rel) {
  const base = process.env.CMDE_PRE;
  return base ? `${base}/${rel}` : `../../${rel}`;
}

export function resetCmde(seed = {}) {
  const db = resetWithExtras(seed);
  const baseFrom = db.client.from;
  db.client.from = (name) => {
    const b = baseFrom(name);
    b.contains = () => b;
    b.range = () => b;
    b.abortSignal = () => b;
    return b;
  };
  db.storageRemoved = [];
  db.storageUploaded = [];
  db.client.storage = {
    getBucket: async () => ({ data: { name: 'club-logos' }, error: null }),
    createBucket: async () => ({ data: null, error: null }),
    updateBucket: async () => ({ data: null, error: null }),
    listBuckets: async () => ({ data: [{ name: 'club-logos' }], error: null }),
    from: (bucket) => ({
      remove: async (paths) => { db.storageRemoved.push(...paths.map((p) => `${bucket}/${p}`)); return { data: null, error: null }; },
      upload: async (path) => { db.storageUploaded.push(`${bucket}/${path}`); return { data: { path }, error: null }; },
      getPublicUrl: (path) => ({ data: { publicUrl: `https://example.invalid/storage/v1/object/public/${bucket}/${path}` } }),
    }),
  };
  return db;
}

export const bearer = (token) => ({ authorization: `Bearer ${token}` });
