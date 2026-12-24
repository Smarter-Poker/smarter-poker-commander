/**
 * Makes the in-memory database refuse what Postgres refuses: a write to a
 * CHECK-constrained column with a value outside the live list
 * (scripts/ci/commander-check-constraints.json). A handler that writes one
 * gets the 23514 error production gets, instead of a row that cannot exist.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const CHECKS = JSON.parse(readFileSync(
  join(__dirname, '..', '..', '..', 'scripts/ci/commander-check-constraints.json'), 'utf8'
)).tables;

export function enforceChecks(db) {
  const baseFrom = db.client.from;
  db.client.from = (name) => {
    const builder = baseFrom(name);
    const cols = CHECKS[name];
    if (!cols) return builder;
    for (const op of ['insert', 'update', 'upsert']) {
      const base = builder[op];
      builder[op] = (payload, options) => {
        for (const row of [payload].flat()) {
          for (const [col, allowed] of Object.entries(cols)) {
            if (row?.[col] == null || allowed.includes(row[col])) continue;
            const refused = { data: null, error: { code: '23514', message: `new row for relation "${name}" violates check constraint "${name}_${col}_check"` } };
            const chain = new Proxy({}, {
              get: (_t, prop) => (prop === 'then'
                ? (ok, bad) => Promise.resolve(refused).then(ok, bad)
                : () => chain),
            });
            return chain;
          }
        }
        return base.call(builder, payload, options);
      };
    }
    return builder;
  };
  return db;
}
