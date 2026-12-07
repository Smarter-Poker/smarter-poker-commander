import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

// QA sweep 2026-12-07: ServiceRequestsDispatchPanel asks for
// ?status=pending,acknowledged,in_progress; the API matched it as one value.
describe('services GET accepts a comma list of statuses', () => {
  it('splits the status list into an IN filter', () => {
    const src = readFileSync(join(process.cwd(), 'pages/api/services/index.js'), 'utf8');
    expect(src).toMatch(/String\(status\)\.split\(','\)/);
    expect(src).toMatch(/query\.in\('status', statuses\)/);
    const panel = readFileSync(join(process.cwd(), 'src/components/commander/floor/ServiceRequestsDispatchPanel.jsx'), 'utf8');
    expect(panel).toContain('status=pending,acknowledged,in_progress');
  });
});
