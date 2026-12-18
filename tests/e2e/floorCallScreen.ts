/**
 * Drives one floor call through the real Floor Calls screen: On My Way, then
 * Resolve With Note. Used by the production sandbox probe
 * (floor-sandbox.spec.ts) AND by floor-call-screen.spec.ts, which runs it on
 * every pull request against a fixture room. Renaming a key on the screen must
 * fail the pull request that renames it, not the probe afterwards: on
 * 2026-12-13 "Claim" became "Clear Floor Call" and "On My Way", and the hourly
 * probe reported the production floor broken for five days.
 */
import { expect, type Page } from '@playwright/test';

export async function resolveFloorCallOnScreen(page: Page, description: string, shot: (name: string) => Promise<void> = async () => {}) {
  await page.goto('/commander/floor-calls', { waitUntil: 'domcontentloaded', timeout: 60_000 });
  const card = page.locator('[id^="floor-call-"]').filter({ has: page.getByText(description, { exact: true }) });
  await expect(card, 'the new floor call is on the screen').toBeVisible({ timeout: 45_000 });
  await expect(card.getByRole('button', { name: 'Clear Floor Call', exact: true }), 'an open call can be cleared in one press').toBeVisible();
  await shot('floor-call-open');
  await card.getByRole('button', { name: 'On My Way', exact: true }).click();
  await expect(card.getByText('En Route', { exact: true }), 'the call shows somebody is on the way').toBeVisible({ timeout: 30_000 });
  await expect(card.getByRole('button', { name: 'Release', exact: true }), 'a taken call can be released').toBeVisible();
  await card.getByRole('button', { name: 'Resolve With Note', exact: true }).click();
  const dialog = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Resolve Call', exact: true }) });
  await dialog.getByPlaceholder('How Was It Resolved?').fill('Issue Resolved');
  await shot('floor-call-resolve');
  await dialog.getByRole('button', { name: 'Resolve', exact: true }).click();
  await expect(card, 'the resolved call leaves the open queue').toHaveCount(0, { timeout: 30_000 });
  await shot('floor-call-resolved');
}
