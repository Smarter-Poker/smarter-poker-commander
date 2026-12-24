/** Staff page decisions, run directly. Incidents: docs/changelog/staff-page-hardening.md */
import { describe, it, expect } from 'vitest';
import { changedStaffFields, dealerSyncMessage, findStaffByBadge, staffScanAction } from '../../src/lib/commander/staffPageRules';
import { DEFAULT_PERMISSIONS } from '../../src/lib/commander/roleAccess';

const base = {
  display_name: 'Sam Reeves', email: null, phone: null, role: 'brush', is_active: true,
  id_type: 'drivers_license', id_number: null, id_state: null, id_expiry: null, date_of_birth: null,
  permissions: { ...DEFAULT_PERMISSIONS.brush },
};

describe('changedStaffFields: Save sends only what was changed', () => {
  it('sends nothing for an untouched form', () => {
    expect(changedStaffFields(base, { ...base, permissions: { ...base.permissions } })).toEqual({});
  });
  it('a phone edit never carries role, permissions or Active Status', () => {
    expect(changedStaffFields(base, { ...base, phone: '555' })).toEqual({ phone: '555' });
  });
  it('deactivating sends exactly that', () => {
    expect(changedStaffFields(base, { ...base, is_active: false })).toEqual({ is_active: false });
  });
  it('clearing a field is a change', () => {
    expect(changedStaffFields({ ...base, email: 'a@b.c' }, base)).toEqual({ email: null });
  });
  it('a new role carries its permissions, and one switched permission is sent', () => {
    const permissions = { ...DEFAULT_PERMISSIONS.manager };
    expect(changedStaffFields(base, { ...base, role: 'manager', permissions })).toEqual({ role: 'manager', permissions });
    const custom = { ...base.permissions, view_reports: !base.permissions.view_reports };
    expect(changedStaffFields(base, { ...base, permissions: custom })).toEqual({ permissions: custom });
  });
  it('an ID number carries the preselected ID type; a new PIN is sent', () => {
    expect(changedStaffFields(base, { ...base, id_number: 'D1' })).toEqual({ id_number: 'D1', id_type: 'drivers_license' });
    expect(changedStaffFields(base, { ...base, pin_code: '4062' })).toEqual({ pin_code: '4062' });
  });
});

describe('badge scans', () => {
  const staffList = [
    { id: 'aaaaaaaa-1', qr_code: 'STAFF-1-ABC' },
    { id: 'bbbbbbbb-2', qr_code: 'STAFF-1-aaaaaaaa' },
    { id: '', qr_code: null },
  ];
  const scan = (over) => staffScanAction({ code: 'staff-1-abc', staffList, settingsOpen: false, formOpen: false, canManage: true, ...over });

  it('never swaps the person under an open form', () => {
    expect(scan({ formOpen: true })).toEqual({ type: 'busy' });
    expect(scan({ formOpen: true, settingsOpen: true })).toEqual({ type: 'busy' });
  });
  it('feeds the badge tester while Settings is open', () => {
    expect(scan({ settingsOpen: true })).toEqual({ type: 'test', code: 'staff-1-abc' });
  });
  it('opens a known badge for a manager, only finds it for anyone else', () => {
    expect(scan()).toEqual({ type: 'open', staff: staffList[0] });
    expect(scan({ canManage: false })).toEqual({ type: 'find', staff: staffList[0] });
  });
  it('an exact badge beats an id fragment, and an unknown or empty code matches nobody', () => {
    expect(findStaffByBadge('STAFF-1-aaaaaaaa', staffList).id).toBe('bbbbbbbb-2');
    expect(findStaffByBadge('STAFF-9-ZZZ', staffList)).toBeNull();
    expect(findStaffByBadge('', staffList)).toBeNull();
    expect(scan({ code: 'STAFF-9-ZZZ' })).toEqual({ type: 'unknown' });
  });
});

describe('dealerSyncMessage reads the fields the API sends', () => {
  it('reports what was added', () => {
    expect(dealerSyncMessage({ synced_count: 2, failed_count: 0 })).toEqual({ type: 'success', text: 'Synced 2 Staff Accounts To Dealer Roster' });
    expect(dealerSyncMessage({ synced_count: 1 }).text).toBe('Synced 1 Staff Account To Dealer Roster');
    expect(dealerSyncMessage({ synced_count: 0, failed_count: 0 }).text).toBe('Dealer Roster Already Up To Date');
  });
  it('never hides a failure', () => {
    expect(dealerSyncMessage({ synced_count: 1, failed_count: 2 }).type).toBe('error');
  });
});
