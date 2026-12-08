#!/usr/bin/env node
// Reads an OWASP ZAP "traditional-json" report and decides the build.
//
// Added 2026-12-08 after the first ZAP scan of production found the shipped
// Next.js runtime inside a published advisory range (ZAP rule 10003,
// "Vulnerable JS Library"). High-risk alerts fail the build. Medium, low and
// informational alerts are printed and do not fail it: they are real, and
// they are not emergencies.
//
// Exit codes (three outcomes, never two):
//   0  the report was read and holds no High alert
//   1  the report was read and holds at least one High alert
//   3  COULD NOT TELL: the report is missing, unreadable, or scanned nothing
import { readFileSync } from 'node:fs';

export const EXIT_CLEAN = 0;
export const EXIT_HIGH = 1;
export const EXIT_UNKNOWN = 3;

const RISK = { 0: 'Informational', 1: 'Low', 2: 'Medium', 3: 'High' };

export function evaluateZapReport(report) {
  if (!report || !Array.isArray(report.site) || report.site.length === 0) {
    return { exit: EXIT_UNKNOWN, reason: 'The report names no scanned site.', high: [], other: [] };
  }
  const high = [];
  const other = [];
  let alertsSeen = 0;
  for (const site of report.site) {
    const alerts = Array.isArray(site.alerts) ? site.alerts : [];
    for (const alert of alerts) {
      alertsSeen += 1;
      const risk = Number(alert.riskcode);
      if (!Number.isInteger(risk) || !(risk in RISK)) {
        return {
          exit: EXIT_UNKNOWN,
          reason: `Alert "${alert.alert}" has an unreadable risk code.`,
          high: [],
          other: [],
        };
      }
      const firstInstance = Array.isArray(alert.instances) ? alert.instances[0] : undefined;
      const entry = {
        site: site['@name'],
        risk: RISK[risk],
        name: alert.alert,
        pluginId: alert.pluginid,
        count: Number(alert.count) || 0,
        example: firstInstance ? firstInstance.uri : '',
      };
      (risk === 3 ? high : other).push(entry);
    }
  }
  // A passive scan of any real page raises informational alerts. Zero alerts
  // means the spider reached nothing, which is not a clean result.
  if (alertsSeen === 0) {
    return { exit: EXIT_UNKNOWN, reason: 'The scan raised no alert at all, so it reached no page.', high, other };
  }
  return { exit: high.length > 0 ? EXIT_HIGH : EXIT_CLEAN, reason: '', high, other };
}

function main(argv) {
  const path = argv[2];
  if (!path) {
    console.error('usage: zap-gate.mjs <zap-report.json>');
    return EXIT_UNKNOWN;
  }
  let report;
  try {
    report = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    console.error(`ZAP GATE: COULD NOT TELL. ${path} is missing or is not JSON (${error.message}).`);
    return EXIT_UNKNOWN;
  }
  const result = evaluateZapReport(report);
  for (const entry of result.other) {
    console.log(`[${entry.risk}] ${entry.name} (rule ${entry.pluginId}) x${entry.count} ${entry.site}`);
  }
  if (result.exit === EXIT_UNKNOWN) {
    console.error(`ZAP GATE: COULD NOT TELL. ${result.reason}`);
    return EXIT_UNKNOWN;
  }
  if (result.exit === EXIT_HIGH) {
    for (const entry of result.high) {
      console.error(`[High] ${entry.name} (rule ${entry.pluginId}) x${entry.count} ${entry.site} ${entry.example}`);
    }
    console.error(`ZAP GATE: ${result.high.length} High alert(s). Fix the cause; do not relax this gate.`);
    return EXIT_HIGH;
  }
  console.log('ZAP GATE: no High alert.');
  return EXIT_CLEAN;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  process.exit(main(process.argv));
}
