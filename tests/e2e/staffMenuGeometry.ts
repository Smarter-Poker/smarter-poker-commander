import { expect, type Locator } from '@playwright/test';

/** Visibility starts during the slide-in; evidence needs the settled drawer. */
export async function expectSettledStaffMenu(drawer: Locator, label: string) {
  await expect(drawer, `${label}: menu is visible`).toBeVisible();
  await expect.poll(() => drawer.evaluate(element => {
    const rect = element.getBoundingClientRect();
    const transform = new DOMMatrixReadOnly(getComputedStyle(element).transform);
    const moving = element.getAnimations().some(animation =>
      animation.pending || animation.playState === 'running' || animation.playState === 'paused');
    return !moving && Math.abs(transform.m41) < 0.5 && Math.abs(transform.m42) < 0.5
      && rect.width > 0 && rect.height > 0 && rect.left >= -0.5 && rect.right <= innerWidth + 0.5;
  }), { message: `${label}: menu animation finished inside the viewport` }).toBe(true);
}
