/**
 * Room TV readability standard (2026-12-11). Every TV screen at 1920x1080 with
 * a realistic room:
 * - no visible text smaller than 18 px,
 * - text contrast against the pixels it actually sits on of at least 4.5:1
 *   (3:1 for display type of 32 px and larger); text over a picture is
 *   skipped. The approved global header is shared chrome and not audited here,
 * - no horizontal overflow.
 * TV_SHOTS=<dir> also saves a 1920x1080 screenshot of each screen there.
 */
import { test, expect, type Page } from '@playwright/test';
import { TV_SCREENS, installTvRoom, screenUrl } from './tvFixtures';

test.use({ serviceWorkers: 'block', video: 'off', viewport: { width: 1920, height: 1080 }, launchOptions: { args: ['--disable-dev-shm-usage'], ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) } });
test.describe.configure({ timeout: 180_000 });

type Finding = { text: string; size?: number; ratio?: number; need?: number; fg?: string; bg?: string };
type TextItem = { text: string; size: number; fg: [number, number, number, number]; rect: [number, number, number, number]; overImage: boolean; announcement: boolean };

const FREEZE = '*,*::before,*::after{animation-play-state:paused!important;transition:none!important}';
const HIDE_TEXT = '*,*::before,*::after{color:transparent!important;text-shadow:none!important;-webkit-text-fill-color:transparent!important;caret-color:transparent!important}';

// Contrast is measured against the pixels the text actually sits on: the
// screen is captured once with every glyph (and currentColor icon) made
// transparent, and each text box is sampled from that capture.
async function audit(page: Page): Promise<{ small: Finding[]; contrast: Finding[]; overflow: number; announcements: number }> {
  const freeze = await page.addStyleTag({ content: FREEZE });
  // CSS animation-play-state does not freeze the compositor-driven tickers.
  const motion = await page.evaluateHandle(async () => {
    const running = document.getAnimations().filter(animation => animation.playState === 'running');
    await Promise.all(running.map(async animation => {
      animation.pause();
      await animation.ready;
    }));
    return running;
  });
  await page.waitForTimeout(150);
  const items: TextItem[] = await page.evaluate(() => {
    const parse = (value: string) => {
      const m = value.match(/rgba?\(([^)]+)\)/);
      if (!m) return [0, 0, 0, 1];
      const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
      return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1];
    };
    const opacity = (el: Element) => {
      let o = 1;
      for (let n: Element | null = el; n; n = n.parentElement) o *= Number(getComputedStyle(n).opacity);
      return o;
    };
    const overImage = (el: Element) => {
      for (let n: Element | null = el; n; n = n.parentElement) {
        const bg = getComputedStyle(n).backgroundImage;
        if (/url\(/.test(bg) && !/gradient/.test(bg)) return true;
      }
      return false;
    };
    const out: Array<{ text: string; size: number; fg: number[]; rect: number[]; overImage: boolean; announcement: boolean }> = [];
    const vw = innerWidth, vh = innerHeight;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      const el = node.parentElement;
      if (!el || !node.data.trim()) continue;
      // The approved global header is shared chrome owned outside the TV screens.
      if (el.closest('script,style,noscript,title,[hidden],[data-artwork="approved-global-header"],[data-cobalt-global-header]')) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const r = range.getBoundingClientRect();
      if (r.width < 1 || r.height < 1 || r.bottom <= 0 || r.top >= vh || r.right <= 0 || r.left >= vw) continue;
      let left = Math.max(0, r.left), top = Math.max(0, r.top);
      let right = Math.min(vw, r.right), bottom = Math.min(vh, r.bottom);
      // A moving line can enter or exit its lane while still intersecting the
      // viewport. Do not sample the bezel or a neighbor behind its clipped part.
      for (let ancestor: HTMLElement | null = el; ancestor; ancestor = ancestor.parentElement) {
        const style = getComputedStyle(ancestor);
        if (style.overflowX === 'visible' && style.overflowY === 'visible') continue;
        const box = ancestor.getBoundingClientRect();
        const scaleX = ancestor.offsetWidth ? box.width / ancestor.offsetWidth : 1;
        const scaleY = ancestor.offsetHeight ? box.height / ancestor.offsetHeight : 1;
        const clipLeft = box.left + ancestor.clientLeft * scaleX;
        const clipTop = box.top + ancestor.clientTop * scaleY;
        if (style.overflowX !== 'visible') {
          left = Math.max(left, clipLeft);
          right = Math.min(right, clipLeft + ancestor.clientWidth * scaleX);
        }
        if (style.overflowY !== 'visible') {
          top = Math.max(top, clipTop);
          bottom = Math.min(bottom, clipTop + ancestor.clientHeight * scaleY);
        }
      }
      if (right - left < 1 || bottom - top < 1) continue;
      const cs = getComputedStyle(el);
      const o = opacity(el);
      if (cs.visibility === 'hidden' || o < 0.05) continue;
      const fg = parse(cs.color);
      if (fg[3] === 0) continue; // gradient-clipped display type
      out.push({ text: node.data.trim().slice(0, 60), size: parseFloat(cs.fontSize), fg: [fg[0], fg[1], fg[2], fg[3] * o],
        rect: [left, top, right - left, bottom - top], overImage: overImage(el), announcement: el.getAttribute('aria-label') === 'Room Announcement' });
    }
    return out;
  }) as TextItem[];
  const hide = await page.addStyleTag({ content: HIDE_TEXT });
  await page.waitForTimeout(100);
  const shot = (await page.screenshot()).toString('base64');
  await hide.evaluate(node => { node.parentNode?.removeChild(node); });
  await freeze.evaluate(node => { node.parentNode?.removeChild(node); });
  await motion.evaluate(animations => animations.forEach(animation => animation.play()));
  await motion.dispose();
  return page.evaluate(async ({ items, shot }) => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + shot;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = img.width;
    canvas.height = img.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(img, 0, 0);
    const scale = img.width / innerWidth;
    const lum = (c: number[]) => {
      const ch = c.slice(0, 3).map(v => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
      return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
    };
    const ratio = (a: number[], b: number[]) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
    const small: Array<Record<string, unknown>> = [], contrast: Array<Record<string, unknown>> = [];
    let announcements = 0;
    for (const item of items) {
      if (item.size < 17.5) small.push({ text: item.text, size: item.size });
      if (item.overImage) continue;
      const [x, y, w, h] = item.rect.map(v => v * scale);
      const left = Math.ceil(x), top = Math.ceil(y);
      const cols = Math.floor(x + w) - left, rows = Math.floor(y + h) - top;
      if (cols < 1 || rows < 1) continue;
      const step = Math.max(1, Math.floor(Math.min(cols, rows) / 6));
      const data = ctx.getImageData(left, top, cols, rows).data;
      const ratios: Array<[number, number[]]> = [];
      for (let py = 0; py < rows; py += step) {
        for (let px = 0; px < cols; px += step) {
          const k = (py * cols + px) * 4;
          const bg = [data[k], data[k + 1], data[k + 2]];
          const a = item.fg[3];
          const fg = [0, 1, 2].map(c => item.fg[c] * a + bg[c] * (1 - a));
          ratios.push([ratio(fg, bg), bg]);
        }
      }
      if (!ratios.length) continue;
      if (item.announcement) announcements++;
      ratios.sort((p, q) => p[0] - q[0]);
      // Ignore the worst 5% of samples: a hairline border can cross a text box.
      const [worst, bg] = ratios[Math.floor(ratios.length * 0.05)];
      const need = item.size >= 32 ? 3 : 4.5;
      if (worst < need) contrast.push({ text: item.text, size: item.size, ratio: Math.round(worst * 100) / 100, need,
        fg: 'rgba(' + item.fg.map(v => Math.round(v * 100) / 100).join(',') + ')', bg: 'rgb(' + bg.join(',') + ')' });
    }
    const overflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;
    return { small, contrast, overflow, announcements } as { small: Finding[]; contrast: Finding[]; overflow: number; announcements: number };
  }, { items, shot });
}

for (const [name, path] of TV_SCREENS) {
  test(`${name} TV meets the room readability standard at 1920x1080`, async ({ page, context, baseURL }) => {
    await installTvRoom(context, baseURL);
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(screenUrl(path), { timeout: 120_000 });
    await page.waitForLoadState('networkidle', { timeout: 60_000 }).catch(() => {});
    await page.waitForTimeout(2500);
    if (name === 'waitlist') {
      const ticker = page.getByLabel('Room Announcements', { exact: true });
      await expect.poll(() => ticker.evaluate(lane => {
        const viewport = lane.getBoundingClientRect();
        return Array.from(lane.querySelectorAll('[aria-label="Room Announcement"]')).some(message => {
          const box = message.getBoundingClientRect();
          return Math.min(box.right, viewport.right) - Math.max(box.left, viewport.left) >= 20;
        });
      })).toBe(true);
    }
    if (process.env.TV_SHOTS) await page.screenshot({ path: `${process.env.TV_SHOTS}/${name}.png` });
    const results = [await audit(page)];
    // Rotating screens: audit every slide, not just the first.
    const dots = page.getByRole('button', { name: /^Slide \d+$/ });
    for (let i = 1; i < await dots.count(); i++) {
      await dots.nth(i).click();
      await page.waitForTimeout(700);
      results.push(await audit(page));
    }
    const small = results.flatMap(r => r.small);
    const contrast = results.flatMap(r => r.contrast);
    if (process.env.TV_SHOTS) {
      const { writeFileSync } = await import('fs');
      writeFileSync(`${process.env.TV_SHOTS}/${name}.audit.json`, JSON.stringify({ errors, small, contrast, overflow: results.map(r => r.overflow) }, null, 1));
    }
    expect(errors, 'page errors').toEqual([]);
    expect(small, 'text smaller than 18 px').toEqual([]);
    expect(contrast, 'text below the contrast floor').toEqual([]);
    if (name === 'waitlist') expect(results[0].announcements, 'visible ticker text was audited').toBeGreaterThan(0);
    expect(Math.max(...results.map(r => r.overflow)), 'horizontal overflow in px').toBeLessThanOrEqual(0);
  });
}
