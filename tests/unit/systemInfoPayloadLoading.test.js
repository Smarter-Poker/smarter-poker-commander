// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import * as React from 'react';
import * as jsxRuntime from 'react/jsx-runtime';
import { createElement as h, forwardRef } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import dynamic from 'next/dynamic';
import * as apiShape from '../../src/lib/commander/apiShape';
import * as Satin from '../../src/components/commander/shared/Satin';
import LoadError from '../../src/components/commander/shared/LoadError';
import CobaltWorkspace from '../../src/components/commander/shared/CobaltWorkspace';

const fixture = vi.hoisted(() => ({
  fetch: vi.fn(), loaded: vi.fn(), props: null,
  router: { asPath: '/commander/system-info', pathname: '/commander/system-info', push: vi.fn().mockResolvedValue(true) },
}));
vi.mock('next/router', () => ({ useRouter: () => fixture.router }));
vi.mock('next/link', () => ({ default: forwardRef(({ children, prefetch: _prefetch, ...props }, ref) => h('a', { ...props, ref }, children)) }));

// Pages Router .js files contain JSX. Use the locked compiler, as the existing
// TV credential tests do, to exercise the actual page without a global config change.
const dependencies = {
  react: React, 'react/jsx-runtime': jsxRuntime, 'next/dynamic': { default: dynamic },
  'next/router': { useRouter: () => fixture.router },
  'lucide-react': { RefreshCw: () => null, Loader2: () => null },
  SEOHead: { default: () => null },
  CommanderLayout: { default: ({ children }) => children },
  PageBar: { default: ({ children }) => h('header', {}, children) },
  CobaltWorkspace: { default: CobaltWorkspace }, Satin, LoadError: { default: LoadError }, apiShape,
  EventBus: { busEmit: { sessionStart: vi.fn() } },
  clientAuth: { getStaffSession: () => JSON.stringify({ venue_id: 72, venue_name: 'Fixture Room', role: 'owner' }) },
  commanderFetch: { commanderFetchJSON: (...args) => fixture.fetch(...args) },
  useCommanderSync: { useCommanderSync: vi.fn() },
  useVisibilityPolling: { default: vi.fn(), useVisibilityPolling: vi.fn() },
  DeviceActions: { default: () => h('div', {}, 'Device Tools') },
  TestBatchReview: { default: () => h('div', {}, 'Owner Tools') },
};
const pageModule = { exports: {} };
const compiled = ts.transpileModule(readFileSync('pages/commander/system-info.js', 'utf8'), {
  fileName: 'system-info.jsx',
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
new Function('require', 'module', 'exports', compiled.outputText)((id) => {
  const name = id.split('/').pop();
  if (name === 'SystemInfoDetails') {
    fixture.loaded();
    return { default: (props) => {
      fixture.props = props;
      return h('div', {}, `Loaded Diagnostics ${props.info.version}`);
    } };
  }
  const dependency = dependencies[id] || dependencies[name];
  if (!dependency) throw new Error(`Unmocked Page Dependency: ${id}`);
  return dependency;
}, pageModule, pageModule.exports);
const SystemInfoPage = pageModule.exports.default;

afterEach(cleanup);

it('defers diagnostics until the first successful response and leaves device and owner tools available on failure', async () => {
  let resolveInitial;
  fixture.fetch.mockImplementationOnce(() => new Promise((resolve) => { resolveInitial = resolve; }));
  render(h(SystemInfoPage));
  await waitFor(() => expect(fixture.fetch).toHaveBeenCalledTimes(1));
  expect(fixture.loaded).not.toHaveBeenCalled();
  await screen.findByText('Device Tools');
  await screen.findByText('Owner Tools');
  await act(async () => { resolveInitial({ success: false, error: 'Fixture Offline' }); });
  expect(screen.getByText('Could Not Load System Information: Fixture Offline')).toBeTruthy();
  expect(fixture.loaded).not.toHaveBeenCalled();

  fixture.fetch.mockResolvedValueOnce({ success: true, data: { version: '2.3.4' } });
  fireEvent.click(screen.getByRole('button', { name: 'Try Again' }));
  await screen.findByText('Loaded Diagnostics 2.3.4');
  expect(fixture.loaded).toHaveBeenCalledTimes(1);
  expect(fixture.props.info.counts).toEqual({});
  expect(fixture.props.info.recent_log).toEqual([]);
  expect(fixture.props.info.displays.devices).toEqual([]);
  expect(fixture.props.staff.venue_id).toBe(72);
  expect(fixture.router.push).not.toHaveBeenCalled();
  expect(screen.getByText('Device Tools')).toBeTruthy();
  expect(screen.getByText('Owner Tools')).toBeTruthy();
});
