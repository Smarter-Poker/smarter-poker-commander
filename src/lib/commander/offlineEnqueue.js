/**
 * The two offline queue entry points resilientWrite loads on demand
 * (2026-12-11). Importing this narrow module instead of offlineQueue.js keeps
 * webpack's unused-export removal working for the pages that import the
 * queue directly (a dynamic import of offlineQueue.js itself kept all of its
 * exports in every chunk that carries it).
 */
export { enqueueIdbMutation, resolveOfflineActionUrl } from './offlineQueue';
