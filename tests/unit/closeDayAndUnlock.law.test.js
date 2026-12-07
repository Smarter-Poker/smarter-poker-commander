import { describe, it, expect } from 'vitest';
import fs from 'fs';
import { sensitiveRootFor } from '../../src/lib/commander/roleAccess';

describe('close day leaves nothing for the morning shift', () => {
  it('resolves floor calls nobody closed', () => {
    const src = fs.readFileSync('pages/api/close-day.js', 'utf8');
    expect(src).toMatch(/from\('commander_floor_calls'\)\s*\.update\(\{ status: 'resolved', resolution: 'Closed With The Business Day' \}\)\s*\.eq\('venue_id', venueId\)\s*\.in\('status', \['pending', 'acknowledged', 'en_route'\]\)/);
  });
});

describe('one PIN unlocks a sensitive section', () => {
  it('names the section a sub-page belongs to', () => {
    expect(sensitiveRootFor('/commander/reports/revenue')).toBe('/commander/reports');
    expect(sensitiveRootFor('/commander/cashier')).toBeNull();
  });

  it('the layout honours and records the section unlock', () => {
    const layout = fs.readFileSync('vendor/commander-shared/src/components/commander/shared/CommanderLayout.jsx', 'utf8');
    expect(layout).toContain('sessionStorage.getItem(`pin_unlock_${sensitiveRoot}`)');
    expect(layout).toContain("sessionStorage.setItem(`pin_unlock_${unlockedRoot}`, 'true')");
  });
});
