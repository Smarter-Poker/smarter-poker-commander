#!/usr/bin/env node
/**
 * Real-browser check of the staff Spanish switch (src/lib/commander/staffTranslate.js).
 * Opens a staff screen in English, switches the device to Spanish, checks that
 * visible text changed with no page error, then switches back and checks the
 * English is restored exactly.
 *
 *   COMMANDER_ORIGIN=http://127.0.0.1:3199 node scripts/check-staff-spanish.mjs [/commander/login]
 */
import { chromium } from '@playwright/test';

const origin = process.env.COMMANDER_ORIGIN || 'http://127.0.0.1:3199';
const route = process.argv[2] || '/commander/login';
const visibleText = () => document.body.innerText.replace(/\s+/g, ' ').trim();

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
const page = await browser.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e.message || e)));
await page.goto(origin + route, { waitUntil: 'load' });
await page.waitForTimeout(1500);
const english = await page.evaluate(visibleText);

await page.evaluate(() => { localStorage.setItem('commander_staff_lang', 'es'); window.dispatchEvent(new Event('commander:staff-lang')); });
await page.waitForFunction(() => document.documentElement.getAttribute('lang') === 'es', null, { timeout: 15000 });
await page.waitForTimeout(800);
const spanish = await page.evaluate(visibleText);

await page.evaluate(() => { localStorage.setItem('commander_staff_lang', 'en'); window.dispatchEvent(new Event('commander:staff-lang')); });
await page.waitForFunction(() => document.documentElement.getAttribute('lang') === 'en', null, { timeout: 15000 });
await page.waitForTimeout(300);
const restored = await page.evaluate(visibleText);
await browser.close();

const fail = [];
if (spanish === english) fail.push('nothing was translated');
if (restored !== english) fail.push('English was not restored exactly');
if (errors.length) fail.push(`page errors: ${errors.join(' | ')}`);
console.log(`[staff-spanish] ${route}\n  EN: ${english.slice(0, 160)}\n  ES: ${spanish.slice(0, 160)}`);
if (fail.length) { console.error(`[staff-spanish] FAILED: ${fail.join('; ')}`); process.exit(1); }
console.log('[staff-spanish] PASSED');
