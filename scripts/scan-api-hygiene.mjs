#!/usr/bin/env node
/**
 * Commander API Hygiene Scanner & Ratchet (2026-12-02)
 *
 * Scans `pages/api/` routes for three production hygiene defects:
 *   1. `missing_no_store`: routes guarded by `guardStaff` / `guardManager` that
 *      do not set `Cache-Control` with `no-store`.
 *   2. `raw_error_leak`: `res.status(500).json(...)` returning raw `err.message`
 *      or `error.message` directly to clients (exposing SQL/PostgREST internals).
 *   3. `soft_200_failure`: `res.status(200).json({ success: false, ... })`
 *      masking failures behind HTTP 200 so monitors/probes stay blind.
 *
 * Usage:
 *   node scripts/scan-api-hygiene.mjs           # print summary
 *   node scripts/scan-api-hygiene.mjs --write   # regenerate baseline ratchet
 */
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { join, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const API_DIR = join(ROOT, 'pages', 'api');
const RATCHET_PATH = join(ROOT, 'scripts', 'ci', 'api-hygiene-ratchet.json');

export const ZERO_TOLERANCE_HYGIENE_PATHS = [
  'pages/api/health.js',
  'pages/api/settings.js',
  'pages/api/system-info.js',
  'pages/api/staff-session/verify.js',
  'pages/api/staff-session/renew.js',
  'pages/api/internal/login-bridge-probe.js',
  'pages/api/check-subscription.js',
  'pages/api/admin/pin-verify.js',
  'pages/api/admin/pin-setup.js',
];

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(js|ts)$/.test(entry.name)) out.push(full);
  }
  return out;
}

export function scanApiHygieneFile(src) {
  const clean = src
    .replace(/(^|[^:'"`])\/\/.*$/gm, '$1')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  const findings = {
    missing_no_store: 0,
    raw_error_leak: 0,
    soft_200_failure: 0,
  };

  // 1. Guarded authenticated route missing Cache-Control: ... no-store
  //    Covers ALL staff, manager, owner, write-staff, user, and admin auth guards.
  if (
    /\b(?:guardStaff|guardManager|guardOwnerStaff|guardWriteStaff|verifyStaffSession|verifyManagerSession|guardUser|resolveAdminScope)\s*\(/.test(
      clean,
    )
  ) {
    const setsNoStore =
      /setHeader\(\s*['"]Cache-Control['"]\s*,\s*['"][^'"]*no-store[^'"]*['"]\s*\)/i.test(clean);
    if (!setsNoStore) {
      findings.missing_no_store = 1;
    }
  }

  // 2. Direct raw err.message / error.message inside res.status(500).json(...)
  const status500Re = /res\.status\(\s*500\s*\)\.json\(([\s\S]{0,300}?)\)/g;
  for (const m of clean.matchAll(status500Re)) {
    if (/\b(?:err|error|[a-zA-Z]+Err|[a-zA-Z]+Error)\??\.message\b/.test(m[1])) {
      findings.raw_error_leak += 1;
    }
  }

  // 3. Soft HTTP 200 failure: res.status(200).json({ success: false ... })
  const soft200Re = /res\.status\(\s*200\s*\)\.json\(\s*\{(?:(?!res\.status)[\s\S]){0,160}?success\s*:\s*false\b/g;
  for (const _m of clean.matchAll(soft200Re)) {
    findings.soft_200_failure += 1;
  }

  return findings;
}

export function scanAllApiHygiene(rootDir = ROOT) {
  const files = walk(join(rootDir, 'pages', 'api')).sort();
  const byFile = {};
  const totals = { missing_no_store: 0, raw_error_leak: 0, soft_200_failure: 0 };

  for (const f of files) {
    const rel = relative(rootDir, f);
    const res = scanApiHygieneFile(readFileSync(f, 'utf8'));
    const sum = res.missing_no_store + res.raw_error_leak + res.soft_200_failure;
    if (sum > 0) {
      byFile[rel] = res;
      totals.missing_no_store += res.missing_no_store;
      totals.raw_error_leak += res.raw_error_leak;
      totals.soft_200_failure += res.soft_200_failure;
    }
  }
  return { byFile, totals };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { byFile, totals } = scanAllApiHygiene(ROOT);
  if (process.argv.includes('--write')) {
    const ratchet = {
      schemaVersion: 1,
      generatedAt: new Date().toISOString().slice(0, 10),
      totalsMax: totals,
      zeroTolerancePaths: ZERO_TOLERANCE_HYGIENE_PATHS,
      baselineByFile: byFile,
    };
    writeFileSync(RATCHET_PATH, JSON.stringify(ratchet, null, 2) + '\n');
    console.log('[api-hygiene] Wrote ratchet:', totals, 'across', Object.keys(byFile).length, 'files');
  } else {
    console.log('[api-hygiene] Totals:', totals, 'across', Object.keys(byFile).length, 'files');
  }
}
