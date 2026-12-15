// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { createElement as h, lazy, Suspense, useState } from 'react';
import * as jsxRuntime from 'react/jsx-runtime';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import dynamic from 'next/dynamic';
import { Loader2 } from 'lucide-react';
import LoadError from '../../src/components/commander/shared/LoadError';
import RetainedSettingsPanel from '../../src/components/commander/settings/RetainedSettingsPanel.jsx';

const loaded = vi.hoisted(() => vi.fn());
vi.mock('../../src/components/commander/settings/SettingsSecondarySections.jsx', async (importOriginal) => {
  const actual = await importOriginal();
  loaded();
  return actual;
});
vi.mock('../../src/lib/commander/useCommanderSync', () => ({ broadcastChange: vi.fn() }));
const LazySections = lazy(() => import('../../src/components/commander/settings/SettingsSecondarySections.jsx'));

afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
  vi.restoreAllMocks();
});

function NumberControl({ label, value, onChange, disabled }) {
  return h('label', null, label, h('input', { type: 'number', value: value ?? '', disabled, onChange: (event) => onChange(Number(event.target.value)) }));
}
function ToggleControl({ label, enabled, onChange, disabled }) {
  return h('button', { type: 'button', role: 'switch', 'aria-label': label, 'aria-checked': Boolean(enabled), onClick: onChange, disabled }, label);
}
function EmptyPanel() { return null; }
function TabletDraft({ onDirtyChange }) {
  const [value, setValue] = useState('Original Tablet Draft');
  return h('section', { id: 'tablet-ops' }, h('input', { 'aria-label': 'Tablet Draft', value, onChange: (event) => { setValue(event.target.value); onDirtyChange(true); } }));
}
function sectionProps(overrides = {}) {
  return {
    SettingNumber: NumberControl, SettingToggle: ToggleControl,
    AppearanceThemePanel: EmptyPanel, MemberCardStickerPanel: EmptyPanel,
    AnnouncerClockSettingsPanel: EmptyPanel, ScheduledReportsPanel: EmptyPanel,
    SettingsTabletOpsPanel: TabletDraft, StaffTwoFactorPanel: EmptyPanel,
    IdSecuritySettingsPanel: EmptyPanel,
    settings: { business_day_rollover_hour: 4, hard_stop_enabled: true, hard_stop_time: '03:00', kiosk_exit_pin: '', floor_call_types: ['Floor'], floor_role_permissions: { brush: { seat_players: false }, manager: { seat_players: true } }, dual_approval_thresholds: { payout_usd: 5000 }, manual_time_manager_threshold_minutes: 120, sms_seat_call_template: 'Seat Ready', sms_timeout_template: 'Please Return', owner_report_emails_text: '', security_gate_enabled: true },
    venueProfile: { name: 'Fixture Room', timezone: 'America/Chicago' },
    venueId: 'fixture-room', staff: { role: 'owner' }, savedSnapshot: { settings: {} },
    canHardStop: true, canManageSettings: true, controlsDisabled: false, settingsLoaded: true,
    saving: false, toggleSaving: false, validation: {}, newCallType: '', testSmsPhone: '',
    tabletOps: {}, idSecurityConfig: {}, tabletOpsDirtyRef: { current: false }, idSecurityDirtyRef: { current: false }, lastLocalSubpanelSaveAtRef: { current: 0 },
    FLOOR_ROLE_COLUMNS: [{ key: 'brush', label: 'Brush / Runner' }, { key: 'manager', label: 'Manager', locked: true }],
    FLOOR_PERMISSION_ROWS: [{ key: 'seat_players', label: 'Seat Players' }],
    hydrateFloorRolePermissions: (value) => structuredClone(value),
    hydrateDualApprovalThresholds: (value) => ({ cage_fill_usd: 1000, payout_usd: 5000, comp_award_usd: 250, void_adjustment_usd: 500, variance_tolerance_usd: 25, ...value }),
    handleChange: vi.fn(), handleProfileChange: vi.fn(), handleToggle: vi.fn(),
    handleClearKioskPin: vi.fn(), addFloorCallType: vi.fn(), setNewCallType: vi.fn(),
    setSuccess: vi.fn(), setError: vi.fn(), setShowFloorReadiness: vi.fn(), setTabletOps: vi.fn(),
    setIdSecurityConfig: vi.fn(), sendWeeklyReportNow: vi.fn(), handleSendTestSms: vi.fn(), setTestSmsPhone: vi.fn(),
    handleDownloadRegulatoryAuditPack: vi.fn(), router: { push: vi.fn() },
    ...overrides,
  };
}

it('loads hidden Settings presentation on first visit and retains the same nested draft after switching away', async () => {
  const props = sectionProps();
  function VisitFloor() {
    const [active, setActive] = useState(false);
    return h('div', null,
      h('button', { onClick: () => setActive(!active) }, active ? 'Return To Room' : 'Open Floor'),
      h('div', { id: 'settings-panel-floor', role: 'tabpanel', hidden: !active },
        h(RetainedSettingsPanel, { active }, h(Suspense, { fallback: null }, h(LazySections, { section: 'floor', active, ...props })))),
    );
  }
  render(h(VisitFloor));
  expect(loaded).not.toHaveBeenCalled();
  expect(screen.queryByLabelText('Tablet Draft')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Open Floor' }));
  const input = await screen.findByLabelText('Tablet Draft');
  expect(loaded).toHaveBeenCalledTimes(1);
  fireEvent.change(input, { target: { value: 'Keep This Unsaved Tablet Draft' } });
  expect(props.tabletOpsDirtyRef.current).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Return To Room' }));
  expect(screen.queryByRole('textbox', { name: 'Tablet Draft' })).toBeNull();
  expect(screen.getByLabelText('Tablet Draft')).toBe(input);
  fireEvent.click(screen.getByRole('button', { name: 'Open Floor' }));
  expect(screen.getByRole('textbox', { name: 'Tablet Draft' })).toBe(input);
  expect(input.value).toBe('Keep This Unsaved Tablet Draft');
  expect(loaded).toHaveBeenCalledTimes(1);
});

it('keeps the deferred components connected to all four original panels and the original state owner', () => {
  const source = readFileSync('pages/commander/settings.js', 'utf8');
  expect(source).toMatch(/const SettingsSecondarySections = dynamic\(\s*\(\) => import\('\.\.\/\.\.\/src\/components\/commander\/settings\/SettingsSecondarySections'\),\s*\{\s*ssr: false\b/);
  expect(source).not.toMatch(/^import .*SettingsSecondarySections/m);
  for (const section of ['schedule', 'alerts', 'floor', 'security']) {
    expect(source).toContain(`id="settings-panel-${section}" aria-labelledby="settings-tab-${section}" hidden={currentTab.id !== '${section}'}`);
    expect(source).toContain(`<RetainedSettingsPanel active={currentTab.id === '${section}'}>\n    <SettingsSecondarySections section="${section}" active={currentTab.id === '${section}'} {...secondarySectionProps} />`);
  }
  for (const prop of ['settings', 'controlsDisabled', 'canManageSettings', 'handleChange', 'handleToggle', 'tabletOpsDirtyRef', 'idSecurityDirtyRef']) {
    expect(source).toContain(`    ${prop},`);
  }
});

it('keeps charity hard-stop gating and forwards timezone and business-day changes through the existing handlers', async () => {
  const { SettingsScheduleSection } = await import('../../src/components/commander/settings/SettingsSecondarySections.jsx');
  const props = sectionProps({ canHardStop: false });
  const { rerender } = render(h(SettingsScheduleSection, props));
  expect(screen.queryByRole('switch', { name: 'Hard-Stop Timer Enabled' })).toBeNull();
  fireEvent.change(screen.getByLabelText('Venue Time Zone'), { target: { value: 'America/Denver' } });
  expect(props.handleProfileChange).toHaveBeenCalledWith('timezone', 'America/Denver');
  fireEvent.change(screen.getByLabelText('Business-Day Rollover Hour (0-12)'), { target: { value: '6' } });
  expect(props.handleChange).toHaveBeenCalledWith('business_day_rollover_hour', 6);
  rerender(h(SettingsScheduleSection, { ...props, canHardStop: true, controlsDisabled: true }));
  expect(screen.getByLabelText('Venue Time Zone').disabled).toBe(true);
  const toggle = screen.getByRole('switch', { name: 'Hard-Stop Timer Enabled' });
  fireEvent.click(toggle);
  expect(toggle.disabled).toBe(true);
  expect(props.handleToggle).not.toHaveBeenCalled();
});

it('preserves floor permission locks, editable role changes and keyboard category submission', async () => {
  const { SettingsFloorSection } = await import('../../src/components/commander/settings/SettingsSecondarySections.jsx');
  const props = sectionProps();
  render(h(SettingsFloorSection, props));
  const manager = screen.getByRole('switch', { name: 'Manager: Seat Players' });
  expect(manager.disabled).toBe(true);
  fireEvent.click(manager);
  expect(props.handleChange).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('switch', { name: 'Brush / Runner: Seat Players' }));
  expect(props.handleChange).toHaveBeenCalledWith('floor_role_permissions', { brush: { seat_players: true }, manager: { seat_players: true } });
  fireEvent.keyDown(screen.getByLabelText('New Floor Call Category'), { key: 'Enter' });
  expect(props.addFloorCallType).toHaveBeenCalledTimes(1);
});

it('keeps Security Gate owner-only and preserves threshold edits and the regulatory audit action', async () => {
  const { SettingsSecuritySection } = await import('../../src/components/commander/settings/SettingsSecondarySections.jsx');
  const props = sectionProps({ staff: { role: 'manager' } });
  const { rerender } = render(h(SettingsSecuritySection, props));
  expect(screen.queryByRole('switch', { name: 'Require PIN For Sensitive Pages' })).toBeNull();
  fireEvent.change(screen.getByLabelText('Payout USD'), { target: { value: '6000' } });
  expect(props.handleChange).toHaveBeenCalledWith('dual_approval_thresholds', expect.objectContaining({ payout_usd: 6000, cage_fill_usd: 1000 }));
  fireEvent.click(screen.getByRole('button', { name: 'Download Regulatory Audit Pack' }));
  expect(props.handleDownloadRegulatoryAuditPack).toHaveBeenCalledTimes(1);
  rerender(h(SettingsSecuritySection, { ...props, staff: { role: 'owner' } }));
  fireEvent.click(screen.getByRole('switch', { name: 'Require PIN For Sensitive Pages' }));
  expect(props.handleToggle).toHaveBeenCalledWith('security_gate_enabled');
});

it('follows a legacy anchor even when its nested panel arrives after the tab chunk, without stealing focus', async () => {
  const { default: Sections } = await import('../../src/components/commander/settings/SettingsSecondarySections.jsx');
  const scrolled = [];
  Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: function scrollIntoView() { scrolled.push(this); } });
  window.history.replaceState(null, '', '/#tablet-ops');
  function LateTablet() {
    const [ready, setReady] = useState(false);
    return ready ? h('section', { id: 'tablet-ops' }, 'Tablet Controls') : h('button', { onClick: () => setReady(true) }, 'Finish Tablet Load');
  }
  render(h('div', null,
    h('button', null, 'Current Focus'),
    h('div', { id: 'settings-panel-floor' }, h(Sections, { section: 'floor', active: true, ...sectionProps({ SettingsTabletOpsPanel: LateTablet }) })),
  ));
  const focus = screen.getByRole('button', { name: 'Current Focus' });
  focus.focus();
  expect(scrolled).toEqual([]);
  fireEvent.click(screen.getByRole('button', { name: 'Finish Tablet Load' }));
  await waitFor(() => expect(scrolled).toEqual([document.getElementById('tablet-ops')]));
  expect(document.activeElement).toBe(focus);
  window.history.replaceState(null, '', '/#floor-role-permissions');
  fireEvent(window, new HashChangeEvent('hashchange'));
  expect(scrolled.at(-1)).toBe(document.getElementById('floor-role-permissions'));
  expect(document.activeElement).toBe(focus);
});

it('shows a rejected Settings chunk and retries the actual Next boundary without losing drafts', async () => {
  const { default: Sections } = await import('../../src/components/commander/settings/SettingsSecondarySections.jsx');
  let rejectFirst;
  let resolveRetry;
  const loadChunk = vi.fn()
    .mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectFirst = reject; }))
    .mockImplementationOnce(() => new Promise((resolve) => { resolveRetry = resolve; }));

  // Compile the page's actual declaration with the locked compiler. Only its
  // import result is controlled; next/dynamic, LoadError and retention are real.
  const source = readFileSync('pages/commander/settings.js', 'utf8');
  const parsed = ts.createSourceFile('settings.jsx', source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JSX);
  const declaration = parsed.statements.find((statement) => ts.isVariableStatement(statement)
    && statement.declarationList.declarations.some((item) => item.name.getText(parsed) === 'SettingsSecondarySections'));
  expect(declaration).toBeTruthy();
  const compiled = ts.transpileModule(declaration.getText(parsed), {
    fileName: 'settings-boundary.jsx',
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const boundaryModule = { exports: {} };
  const Boundary = new Function('require', 'module', 'exports', 'dynamic', 'LoadError', 'Loader2', `${compiled.outputText}\nreturn SettingsSecondarySections;`)(
    (id) => {
      if (id === 'react/jsx-runtime') return jsxRuntime;
      if (id === '../../src/components/commander/settings/SettingsSecondarySections') return loadChunk();
      throw new Error(`Unexpected Settings Boundary Dependency: ${id}`);
    }, boundaryModule, boundaryModule.exports, dynamic, LoadError, Loader2,
  );
  const props = sectionProps();
  function SettingsHost() {
    const [active, setActive] = useState(false);
    const [draft, setDraft] = useState('Original Room Draft');
    return h('div', null,
      h('input', { 'aria-label': 'Room Draft', value: draft, onChange: (event) => setDraft(event.target.value) }),
      h('button', { onClick: () => setActive(!active) }, active ? 'Return To Room' : 'Open Floor'),
      h('div', { id: 'settings-panel-floor', role: 'tabpanel', hidden: !active },
        h(RetainedSettingsPanel, { active }, h(Boundary, { section: 'floor', active, ...props }))),
    );
  }
  render(h(SettingsHost));
  const roomDraft = screen.getByLabelText('Room Draft');
  fireEvent.change(roomDraft, { target: { value: 'Keep This Room Draft' } });
  expect(loadChunk).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Open Floor' }));
  await waitFor(() => expect(loadChunk).toHaveBeenCalledTimes(1));
  const pendingStatus = screen.queryByRole('status')?.textContent;
  await act(async () => { rejectFirst(new Error('Fixture Chunk Rejection')); });
  await screen.findByText('Failed To Load Settings');
  expect(pendingStatus).toContain('Loading');
  expect(screen.queryByLabelText('Tablet Draft')).toBeNull();
  expect(screen.getByLabelText('Room Draft')).toBe(roomDraft);
  expect(roomDraft.value).toBe('Keep This Room Draft');

  fireEvent.click(screen.getByRole('button', { name: 'Try Again' }));
  await waitFor(() => expect(loadChunk).toHaveBeenCalledTimes(2));
  expect(screen.getByRole('status').textContent).toContain('Loading');
  expect(screen.queryByText('Failed To Load Settings')).toBeNull();
  await act(async () => { resolveRetry({ default: Sections }); });
  const tabletDraft = await screen.findByLabelText('Tablet Draft');
  fireEvent.change(tabletDraft, { target: { value: 'Keep This Recovered Tablet Draft' } });
  fireEvent.click(screen.getByRole('button', { name: 'Return To Room' }));
  expect(screen.queryByRole('textbox', { name: 'Tablet Draft' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Open Floor' }));
  expect(screen.getByRole('textbox', { name: 'Tablet Draft' })).toBe(tabletDraft);
  expect(tabletDraft.value).toBe('Keep This Recovered Tablet Draft');
  expect(screen.getByLabelText('Room Draft')).toBe(roomDraft);
  expect(roomDraft.value).toBe('Keep This Room Draft');
  expect(loadChunk).toHaveBeenCalledTimes(2);
});
