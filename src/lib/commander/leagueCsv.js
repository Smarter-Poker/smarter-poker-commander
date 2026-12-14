/**
 * Starting-standings CSV (2026-12-13). Reads the exports rooms bring from
 * spreadsheets, Poker Hawk or Bar Poker Manager: a header row naming the
 * columns in any order, then one player per row. Pure.
 *
 * Recognised columns (case and spacing ignored):
 *   name | player | player name     (required)
 *   points | pts | total points     (required)
 *   events | events played | played | weeks
 *   wins | 1st | firsts
 *   cashes | itm | in the money
 *   earnings | winnings | won
 *   knockouts | kos | bounties
 */
const ALIASES = {
  player_name: ['name', 'player', 'player name', 'playername', 'full name'],
  points: ['points', 'pts', 'total points', 'total', 'score'],
  events_played: ['events', 'events played', 'played', 'weeks', 'games', 'gp'],
  wins: ['wins', '1st', 'firsts', 'first place'],
  cashes: ['cashes', 'itm', 'in the money', 'cashed'],
  earnings: ['earnings', 'winnings', 'won', 'money', 'prize money'],
  knockouts: ['knockouts', 'kos', 'ko', 'bounties'],
};

/** Split one CSV line, honouring double-quoted fields. */
export function splitCsvLine(line) {
  const out = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i += 1; }
      else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',' || ch === ';' || ch === '\t') { out.push(cur.trim()); cur = ''; }
    else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

function num(v) {
  const n = Number(String(v ?? '').replace(/[$,\s]/g, ''));
  return Number.isFinite(n) ? n : null;
}

export function parseStandingsCsv(text) {
  const lines = String(text || '').replace(/^﻿/, '').split(/\r?\n/).filter(l => l.trim());
  if (lines.length < 2) return { rows: [], errors: lines.length ? ['Add A Header Row And At Least One Player'] : [] };
  const header = splitCsvLine(lines[0]).map(h => h.toLowerCase().replace(/\s+/g, ' ').trim());
  const col = {};
  for (const [field, names] of Object.entries(ALIASES)) {
    const idx = header.findIndex(h => names.includes(h));
    if (idx >= 0) col[field] = idx;
  }
  if (col.player_name === undefined || col.points === undefined) {
    return { rows: [], errors: ['The Header Row Needs A Name Column And A Points Column'] };
  }
  const rows = [];
  const errors = [];
  const seen = new Set();
  for (let i = 1; i < lines.length; i += 1) {
    const cells = splitCsvLine(lines[i]);
    const name = String(cells[col.player_name] || '').trim().replace(/\s+/g, ' ');
    const points = num(cells[col.points]);
    if (!name) { errors.push(`Row ${i + 1}: Name Missing`); continue; }
    if (points === null) { errors.push(`Row ${i + 1}: Points Missing`); continue; }
    const key = name.toLowerCase();
    if (seen.has(key)) { errors.push(`Row ${i + 1}: ${name} Appears Twice`); continue; }
    seen.add(key);
    const row = { player_name: name.slice(0, 120), points: Math.round(points) };
    for (const f of ['events_played', 'wins', 'cashes', 'earnings', 'knockouts']) {
      if (col[f] !== undefined) {
        const v = num(cells[col[f]]);
        if (v !== null) row[f] = f === 'earnings' ? Math.round(v * 100) / 100 : Math.max(0, Math.round(v));
      }
    }
    rows.push(row);
  }
  return { rows, errors };
}
