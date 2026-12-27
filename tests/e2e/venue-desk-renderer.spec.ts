/**
 * Actual browser rendering, with every request fulfilled from this checkout.
 * Run with CI=1, a localhost PLAYWRIGHT_BASE_URL, --project=chromium --workers=1.
 * No Next server, account, production request, image service or auth is used.
 * The application renderer is served unchanged as an ES module. The approved
 * WebP is served unchanged, including for the intercepted cross-origin case.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test as base, expect, type Page, type Route } from '@playwright/test';

const ROOT = resolve(__dirname, '../..');
const SOURCE = readFileSync(resolve(ROOT, 'src/lib/commander/renderDeskArtwork.js'), 'utf8');
const ARTWORK = readFileSync(resolve(ROOT, 'public/images/commander/cobalt-edge/waitlist-960.webp'));
const ASSET_PATH = '/images/commander/cobalt-edge/waitlist-960.webp?v=renderer-fixture';
const COMMANDER_ORIGIN = 'https://commander.smarter.poker';
const MODULE_PATH = '/__desk_renderer__.js';

function localOrigin(value: string | undefined) {
  if (!value) throw new Error('Desk renderer tests require a local Playwright baseURL.');
  const url = new URL(value);
  if (url.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(url.hostname) || url.username || url.password) {
    throw new Error('Refusing non-local desk renderer test target. Hosted targets are forbidden.');
  }
  return url.origin;
}
if (process.env.PLAYWRIGHT_BASE_URL) localOrigin(process.env.PLAYWRIGHT_BASE_URL);

type Mode = 'normal' | 'no-cors' | 'oversized' | 'placeholder' | 'html' | 'held';
type RequestRecord = { url: string; method: string; headers: Record<string, string> };
type Harness = {
  localAsset: string;
  crossOriginAsset: string;
  requests: RequestRecord[];
  setMode: (mode: Mode) => void;
  setPlaceholder: (base64: string) => void;
};

const test = base.extend<{ desk: Harness }>({
  desk: async ({ page, context, baseURL }, use) => {
    const origin = localOrigin(baseURL);
    let mode: Mode = 'normal';
    let placeholder = Buffer.alloc(0);
    const requests: RequestRecord[] = [];
    const unexpected: string[] = [];
    const held: Route[] = [];
    const uncaught: string[] = [];
    page.on('pageerror', error => uncaught.push(error.message));
    await context.routeWebSocket('**/*', socket => socket.close());
    await context.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin === origin && url.pathname === '/__desk_harness__') {
        await route.fulfill({
          status: 200,
          contentType: 'text/html',
          headers: {
            'Content-Security-Policy': `default-src 'none'; script-src 'self'; connect-src 'self' ${COMMANDER_ORIGIN}; img-src 'self' blob: data:; style-src 'unsafe-inline'`,
          },
          body: '<!doctype html><html><head><title>Local desk renderer fixture</title></head><body><main id="artwork"></main></body></html>',
        });
        return;
      }
      if (url.origin === origin && url.pathname === MODULE_PATH) {
        await route.fulfill({ status: 200, contentType: 'text/javascript', body: SOURCE });
        return;
      }
      if ([origin, COMMANDER_ORIGIN].includes(url.origin) && `${url.pathname}${url.search}` === ASSET_PATH) {
        requests.push({ url: request.url(), method: request.method(), headers: request.headers() });
        if (mode === 'held') { held.push(route); return; }
        // Playwright adds a permissive CORS header when it is omitted. An
        // explicit unrelated origin preserves an actual browser rejection.
        const headers = { 'Access-Control-Allow-Origin': mode === 'no-cors' ? 'https://unrelated.invalid' : origin };
        const body = mode === 'oversized' ? Buffer.alloc(1024 * 1024 + 1)
          : mode === 'placeholder' ? placeholder : mode === 'html' ? Buffer.from('<html>Unavailable</html>') : ARTWORK;
        await route.fulfill({ status: 200, headers, contentType: mode === 'html' ? 'text/html' : 'image/webp', body });
        return;
      }
      if (url.origin === origin && url.pathname === '/favicon.ico') {
        await route.fulfill({ status: 204, body: '' });
        return;
      }
      unexpected.push(`${url.origin}${url.pathname}`);
      await route.abort('blockedbyclient'); // Never delegate any request to the network.
    });
    await page.goto(`${origin}/__desk_harness__`);
    await use({
      localAsset: `${origin}${ASSET_PATH}`,
      crossOriginAsset: `${COMMANDER_ORIGIN}${ASSET_PATH}`,
      requests,
      setMode: value => { mode = value; },
      setPlaceholder: value => { placeholder = Buffer.from(value, 'base64'); },
    });
    await Promise.all(held.map(route => route.abort('aborted').catch(() => {})));
    expect(unexpected, 'every request must stay inside the explicit local fixture').toEqual([]);
    expect(uncaught, 'renderer failures must reject their promise, not crash the page').toEqual([]);
  },
});

// Optional video needs an extra encoder; traces, screenshots and all assertions remain.
test.use({ video: 'off', serviceWorkers: 'block' });
test.describe.configure({ retries: 0 });

async function comparePixels(page: Page, assetUrl: string, venueName: string) {
  return page.evaluate(async ({ modulePath, assetUrl, venueName }) => {
    const renderer = await import(modulePath);
    async function pixels(blob: Blob, display = false) {
      const url = URL.createObjectURL(blob);
      try {
        const image = new Image();
        image.src = url;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        const context = canvas.getContext('2d')!;
        context.drawImage(image, 0, 0);
        if (display) {
          image.alt = '';
          document.querySelector('#artwork')!.replaceChildren(image);
        }
        return { data: context.getImageData(0, 0, canvas.width, canvas.height).data, width: canvas.width, height: canvas.height };
      } finally { URL.revokeObjectURL(url); }
    }
    const source = await fetch(assetUrl, { mode: 'cors', credentials: 'omit' }).then(response => response.blob());
    const result: Blob = await renderer.renderDeskArtwork({ assetUrl, venueName });
    const [before, after] = await Promise.all([pixels(source), pixels(result, true)]);
    let changedInside = 0;
    let changedOutside = 0;
    for (let offset = 0; offset < before.data.length; offset += 4) {
      if ([0, 1, 2, 3].every(channel => before.data[offset + channel] === after.data[offset + channel])) continue;
      const pixel = offset / 4;
      const x = pixel % before.width;
      const y = Math.floor(pixel / before.width);
      // Physical desk front, independently broader than the tuned sign coordinates.
      if (x >= 150 && x <= 820 && y >= 230 && y <= 355) changedInside += 1;
      else changedOutside += 1;
    }
    const digest = await crypto.subtle.digest('SHA-256', await result.arrayBuffer());
    const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    const measureCanvas = document.createElement('canvas');
    measureCanvas.width = 960;
    measureCanvas.height = 400;
    const fit = renderer.drawDeskName(measureCanvas.getContext('2d'), venueName);
    return {
      mime: result.type, width: after.width, height: after.height,
      changedInside, changedOutside, hash, fit,
      domText: document.querySelector('#artwork')!.textContent,
      injectedNodes: document.querySelectorAll('svg, iframe, object, embed, [onerror], [onload]').length,
      injected: Boolean((window as unknown as { __deskInjected?: boolean }).__deskInjected),
    };
  }, { modulePath: MODULE_PATH, assetUrl, venueName });
}

async function renderFailure(page: Page, assetUrl: string, venueName = 'Local Fixture Room') {
  return page.evaluate(async ({ modulePath, assetUrl, venueName }) => {
    const { renderDeskArtwork } = await import(modulePath);
    try {
      const result = await renderDeskArtwork({ assetUrl, venueName });
      return { resolved: true, neutral: result === null, name: '', message: '' };
    } catch (error) {
      const failure = error as Error;
      return { resolved: false, neutral: false, name: failure.name, message: failure.message };
    }
  }, { modulePath: MODULE_PATH, assetUrl, venueName });
}

test('actual approved image gains venue lettering while all pixels outside the desk remain exact', async ({ page, desk }) => {
  const first = await comparePixels(page, desk.localAsset, 'River Room');
  const second = await comparePixels(page, desk.localAsset, 'North Shore Club');
  for (const image of [first, second]) {
    expect(image).toMatchObject({ mime: 'image/png', width: 960, height: 400, changedOutside: 0, domText: '', injectedNodes: 0 });
    expect(image.changedInside, 'the actual PNG must contain engraved pixels').toBeGreaterThan(100);
  }
  expect(first.hash, 'different names must change the actual output image').not.toBe(second.hash);
  await expect(page.locator('#artwork > img')).toHaveCount(1);
});

test('Hub-style cross-origin composition uses real CORS headers and sends no authentication', async ({ page, desk }) => {
  const image = await comparePixels(page, desk.crossOriginAsset, 'CORS Fixture Room');
  expect(image.changedInside).toBeGreaterThan(100);
  expect(image.changedOutside).toBe(0);
  expect(desk.requests.length).toBeGreaterThanOrEqual(2);
  for (const request of desk.requests) {
    expect(request.method).toBe('GET');
    expect(request.headers.origin).toBe(new URL(desk.localAsset).origin);
    expect(request.headers.authorization).toBeUndefined();
    expect(request.headers.cookie).toBeUndefined();
    expect(request.headers['x-staff-session']).toBeUndefined();
    expect(request.url).toBe(desk.crossOriginAsset);
  }
});

test('missing cross-origin permission fails instead of creating a personalized image', async ({ page, desk }) => {
  desk.setMode('no-cors');
  const result = await renderFailure(page, desk.crossOriginAsset);
  expect(result.resolved).toBe(false);
  expect(result.name).toBe('TypeError');
  await expect(page.locator('#artwork > img')).toHaveCount(0);
});

test('oversized, HTML and one-pixel responses cannot become personalized success', async ({ page, desk }) => {
  const placeholder = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    return canvas.toDataURL('image/webp').split(',')[1];
  });
  desk.setPlaceholder(placeholder);
  for (const mode of ['oversized', 'html', 'placeholder'] as const) {
    desk.setMode(mode);
    const result = await renderFailure(page, desk.localAsset);
    expect(result.resolved, mode).toBe(false);
    expect(result.message, mode).toMatch(mode === 'placeholder' ? /Unexpected desk artwork dimensions/i : /Desk artwork (?:could not be loaded|is too large)/i);
  }
});

type PendingWindow = Window & {
  __deskAbort: AbortController;
  __deskPending: Promise<{ resolved: boolean; name?: string; message?: string }>;
};

async function beginPending(page: Page, assetUrl: string) {
  await page.evaluate(async ({ modulePath, assetUrl }) => {
    const { renderDeskArtwork } = await import(modulePath);
    const target = window as unknown as PendingWindow;
    target.__deskAbort = new AbortController();
    target.__deskPending = renderDeskArtwork({ assetUrl, venueName: 'Pending Fixture Room', signal: target.__deskAbort.signal })
      .then(() => ({ resolved: true }), (error: Error) => ({ resolved: false, name: error.name, message: error.message }));
  }, { modulePath: MODULE_PATH, assetUrl });
}

test('an aborted in-flight render rejects without a completed image', async ({ page, desk }) => {
  desk.setMode('held');
  await beginPending(page, desk.localAsset);
  await expect.poll(() => desk.requests.length).toBe(1);
  await page.evaluate(() => (window as unknown as PendingWindow).__deskAbort.abort());
  expect(await page.evaluate(() => (window as unknown as PendingWindow).__deskPending)).toMatchObject({ resolved: false, name: 'AbortError' });
});

test('the real renderer deadline terminates an unanswered request', async ({ page, desk }) => {
  desk.setMode('held');
  await page.clock.install();
  await beginPending(page, desk.localAsset);
  await expect.poll(() => desk.requests.length).toBe(1);
  await page.clock.fastForward(8001);
  const result = await page.evaluate(() => (window as unknown as PendingWindow).__deskPending);
  expect(result.resolved).toBe(false);
  expect(result.message).toMatch(/^Desk artwork rendering timed out$/i);
});

test('Unicode, long and markup-looking names stay bounded image pixels', async ({ page, desk }) => {
  const cases = [
    { name: '\u0646\u0627\u062f\u064a \u0627\u0644\u0628\u0648\u0643\u0631', direction: 'rtl', truncated: false },
    { name: 'Cafe\u0301 & <svg onload="window.__deskInjected=true">Club</svg>', direction: 'ltr', truncated: false },
    { name: 'W'.repeat(4000), direction: 'ltr', truncated: true },
  ];
  for (const item of cases) {
    const image = await comparePixels(page, desk.localAsset, item.name);
    expect(image.changedInside).toBeGreaterThan(100);
    expect(image).toMatchObject({ changedOutside: 0, domText: '', injectedNodes: 0, injected: false });
    expect(image.fit).toMatchObject({ direction: item.direction, truncated: item.truncated });
    expect(image.fit.lines.length).toBeGreaterThan(0);
    expect(image.fit.lines.length).toBeLessThanOrEqual(2);
  }
});

test('neutral names and rejected untrusted sources make no image request', async ({ page, desk }) => {
  expect(await renderFailure(page, desk.localAsset, '')).toMatchObject({ resolved: true, neutral: true });
  for (const source of [
    'https://untrusted.invalid/images/commander/cobalt-edge/waitlist-960.webp',
    `${desk.crossOriginAsset}&token=synthetic-forbidden-query`,
    'https://fixture:synthetic@commander.smarter.poker/images/commander/cobalt-edge/waitlist-960.webp',
  ]) {
    const result = await renderFailure(page, source);
    expect(result.resolved).toBe(false);
    expect(result.message).toMatch(/^Unsupported desk artwork source$/i);
  }
  expect(desk.requests).toEqual([]);
});
