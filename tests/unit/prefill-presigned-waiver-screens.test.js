// @vitest-environment jsdom
/**
 * The two screens of the pre-signed waiver, rendered (2026-12-24).
 * The phone page must never send an empty picture as a signature, and Add Member
 * must never carry one player's signature into another player's enrollment.
 */
import { readFileSync } from 'node:fs';
import React from 'react';
import * as jsxRuntime from 'react/jsx-runtime';
import ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { commanderFetch } = vi.hoisted(() => ({ commanderFetch: vi.fn() }));
vi.mock('../../src/lib/commander/commanderFetch', () => ({ commanderFetch, default: commanderFetch }));
vi.mock('next/router', () => {
  const router = { isReady: true, query: { venue: '1996' }, push: vi.fn(), events: { on() {}, off() {} } };
  return { useRouter: () => router, default: router };
});
vi.mock('../../src/components/seo/SEOHead', () => ({ default: () => null }));
vi.mock('../../src/components/commander/members/DeskDisplayPairControl', () => ({ default: () => null }));

// Vitest does not read JSX in a .js page, so the page is compiled here. Everything it imports is the real module.
const pageImports = {
  react: React,
  'react/jsx-runtime': jsxRuntime,
  'next/router': await import('next/router'),
  'lucide-react': await import('lucide-react'),
  '@smarter-poker/commander-shared/lib/commander/emailTypoCheck.mjs': await import('@smarter-poker/commander-shared/lib/commander/emailTypoCheck.mjs'),
  '../../src/components/seo/SEOHead': await import('../../src/components/seo/SEOHead'),
  '../../src/lib/commander/qrSymbol': await import('../../src/lib/commander/qrSymbol'),
  '../../src/lib/commander/apiShape': await import('../../src/lib/commander/apiShape'),
  '../../src/components/commander/shared/Satin': await import('../../src/components/commander/shared/Satin'),
  '../../src/lib/commander/prefillWaiver': await import('../../src/lib/commander/prefillWaiver'),
  '../../src/hooks/useVisibilityPolling': await import('../../src/hooks/useVisibilityPolling'),
};
function loadPage(file) {
  const code = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const out = {};
  new Function('require', 'exports', code)((id) => {
    if (!pageImports[id]) throw new Error(`The page imports ${id}: add it to pageImports`);
    return pageImports[id];
  }, out);
  return out.default;
}
const PrefillPage = loadPage('pages/commander/prefill.js');
const { default: AddMemberModal } = await import('../../src/components/commander/members/AddMemberModal.jsx');

const SIG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const answer = (body, status = 200) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body), headers: { get: () => 'application/json' } });

beforeEach(() => {
  const ctx = new Proxy({}, { get: (t, k) => (k in t ? t[k] : () => {}), set: (t, k, v) => { t[k] = v; return true; } });
  HTMLCanvasElement.prototype.getContext = () => ctx;
  HTMLCanvasElement.prototype.toDataURL = () => SIG;
  commanderFetch.mockReset();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function draw(canvas) {
  canvas.setPointerCapture = () => {};
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 320, height: 140 });
  const at = (type, clientX, clientY) => {
    const e = new Event(type, { bubbles: true, cancelable: true });
    Object.assign(e, { clientX, clientY, pointerId: 1 });
    fireEvent(canvas, e);
  };
  at('pointerdown', 10, 10); at('pointermove', 120, 60); at('pointerup', 120, 60);
}

describe('The phone page', () => {
  let posts;
  let reply;
  beforeEach(async () => {
    posts = [];
    reply = () => answer({ success: true, data: { code: 'ABC234', expires_at: new Date(Date.now() - 1000).toISOString(), venue_name: 'Club', waiver_presigned: true, waiver_version: 'v2' } }, 201);
    vi.stubGlobal('fetch', vi.fn(async (_url, init) => {
      if (init?.method !== 'POST') return answer({ success: true, data: { venue_id: 1996, venue_name: 'Club', waiver: { version: 'v2', text: 'Rules' } } });
      posts.push(JSON.parse(init.body));
      return reply();
    }));
    render(React.createElement(PrefillPage));
    await screen.findByTestId('prefill-form');
    fireEvent.change(document.getElementById('prefill-email'), { target: { value: 'taylor@example.org' } });
    fireEvent.change(document.getElementById('prefill-phone'), { target: { value: '5025550144' } });
  });
  const send = async () => { await act(async () => { fireEvent.submit(screen.getByTestId('prefill-form')); }); };
  const names = () => {
    fireEvent.change(document.getElementById('prefill-first-name'), { target: { value: 'Taylor' } });
    fireEvent.change(document.getElementById('prefill-last-name'), { target: { value: 'Brooks' } });
  };

  it('needs the agreement, the ink and the full name before it sends a signature', async () => {
    fireEvent.click(screen.getByTestId('prefill-waiver-agree'));
    await send();
    expect(screen.getByRole('alert').textContent).toContain('Sign The Waiver');
    draw(screen.getByTestId('prefill-waiver-signature-canvas'));
    await send();
    expect(screen.getByRole('alert').textContent).toContain('First And Last Name');
    expect(posts).toHaveLength(0);
    names();
    await send();
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ first_name: 'Taylor', last_name: 'Brooks', waiver_accepted: true, waiver_version: 'v2', waiver_signature: SIG });
  });

  it('asks for a new signature, instead of sending an empty pad, after a new code could not be made', async () => {
    names();
    fireEvent.click(screen.getByTestId('prefill-waiver-agree'));
    draw(screen.getByTestId('prefill-waiver-signature-canvas'));
    await send();
    reply = () => answer({ success: false, error: 'Busy' }, 500);
    await act(async () => { fireEvent.click(await screen.findByTestId('prefill-generate-new-code-button')); });
    await screen.findByTestId('prefill-form');
    expect(screen.getByRole('alert').textContent).toContain('Busy');
    posts.length = 0;
    await send();
    expect(posts).toHaveLength(0);
    expect(screen.getByRole('alert').textContent).toContain('Sign The Waiver');
  });
});

describe('Add Member', () => {
  const signed = (over = {}) => ({
    email: 'taylor@example.org', phone: '+15025550144', first_name: 'Taylor', last_name: 'Brooks',
    waiver: { status: 'signed', version: 'v2', current_version: 'v2', current_text: 'Rules', signer_name: 'Taylor Brooks', signed_at: '2026-12-24T14:00:00Z', signature: SIG, ...over },
  });
  let codes;
  let idSecurity;

  async function openAtStepTwo(first, last) {
    commanderFetch.mockImplementation(async (url) => {
      const path = String(url);
      if (path.includes('/members/prefill')) return answer({ success: true, data: codes.shift() });
      if (path.includes('/pre-check')) return answer({ success: true, data: { id_security: idSecurity, house_rules: '', excluded: false } });
      if (path.includes('membership-plans') || path.includes('/plans')) return answer({ success: true, data: { plans: [] } });
      return answer({ success: true, data: {} });
    });
    render(React.createElement(AddMemberModal, { isOpen: true, venueId: 1996, onClose() {}, onSubmit() {} }));
    await act(async () => {});
    fireEvent.change(screen.getByPlaceholderText('John'), { target: { value: first } });
    fireEvent.change(screen.getByPlaceholderText('Smith'), { target: { value: last } });
    fireEvent.change(screen.getByTestId('member-dob-input'), { target: { value: '1983-02-13' } });
    await waitFor(() => {
      const next = screen.getByRole('button', { name: /^Next$/ });
      expect(next.disabled).toBe(false);
      expect(next.getAttribute('aria-disabled')).not.toBe('true');
    }, { timeout: 3000 });
    fireEvent.click(screen.getByRole('button', { name: /^Next$/ }));
    await screen.findByTestId('lobby-prefill-code-input');
  }
  const applyCode = async () => {
    fireEvent.change(screen.getByTestId('lobby-prefill-code-input'), { target: { value: 'ABC234' } });
    await act(async () => { fireEvent.click(screen.getByTestId('lobby-prefill-apply-button')); });
  };
  const toWaiver = async () => {
    fireEvent.click(screen.getByRole('button', { name: /^Next$/ }));
    await screen.findByTestId('club-waiver-signature-section');
  };
  beforeEach(() => { idSecurity = { require_front_and_back: false, waiver_version: 'v2', waiver_text: 'Rules' }; });

  it('shows the waiver as already signed when the same person is being added', async () => {
    codes = [signed()];
    await openAtStepTwo('TAYLOR ANN', 'BROOKS');
    await applyCode();
    await toWaiver();
    expect(screen.getByTestId('prefill-waiver-presigned').textContent).toContain('Taylor Brooks');
    expect(screen.queryByTestId('waiver-signature-canvas')).toBeNull();
  });

  it('asks for a fresh signature when the ID on the desk is somebody else', async () => {
    codes = [signed()];
    await openAtStepTwo('Jordan', 'Reed');
    await applyCode();
    await toWaiver();
    expect(screen.queryByTestId('prefill-waiver-presigned')).toBeNull();
    expect(screen.getByTestId('prefill-waiver-signer').textContent).toContain('Different Name');
    expect(screen.getByTestId('waiver-agree-checkbox').checked).toBe(false);
    expect(screen.getByTestId('waiver-signature-canvas')).toBeTruthy();
  });

  it('drops the first signature when a second code without one is applied', async () => {
    codes = [signed(), { ...signed(), waiver: undefined }];
    await openAtStepTwo('Taylor', 'Brooks');
    await applyCode();
    await applyCode();
    await toWaiver();
    expect(screen.queryByTestId('prefill-waiver-presigned')).toBeNull();
    expect(screen.getByTestId('waiver-agree-checkbox').checked).toBe(false);
  });

  it('asks for a fresh signature when the club changed its waiver, and shows the new text', async () => {
    codes = [signed({ status: 'stale', current_version: 'v3', current_text: 'Newest Rules', signature: undefined })];
    await openAtStepTwo('Taylor', 'Brooks');
    await applyCode();
    await toWaiver();
    expect(screen.getByTestId('prefill-waiver-stale').textContent).toContain('v3');
    expect(screen.getByTestId('club-waiver-signature-section').textContent).toContain('Newest Rules');
    expect(screen.getByTestId('waiver-signature-canvas')).toBeTruthy();
  });
});
