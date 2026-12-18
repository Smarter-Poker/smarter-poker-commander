/** The production floor probe's screen steps, run on every pull request against a fixture room. */
import { test, expect } from '@playwright/test';
import { fakeRoom, settle, VENUE_ID } from './staffDeviceFixtures';
import { resolveFloorCallOnScreen } from './floorCallScreen';

test.use({ video: 'off' });

for (const width of [1280, 390]) {
  test(`a floor call is taken and resolved on the Floor Calls screen at ${width}px`, async ({ page, context, baseURL }) => {
    const description = 'Fixture Floor Call';
    const call: Record<string, unknown> = {
      id: 'c0000000-0000-4000-8000-000000000001', venue_id: VENUE_ID, table_number: 1, reason: 'floor_assist', priority: 'normal',
      description, called_by: 'Fixture', status: 'pending', created_at: new Date().toISOString(),
    };
    const writes: Array<Record<string, unknown>> = [];
    await fakeRoom(context, baseURL, (path, url) => {
      if (path !== '/floor-calls') return undefined;
      return (url.searchParams.get('status') || 'pending').split(',').includes(String(call.status)) ? [call] : [];
    });
    await context.route('**/api/commander/floor-calls**', async (route) => {
      if (route.request().method() !== 'PUT') return route.fallback();
      const body = route.request().postDataJSON();
      writes.push(body);
      Object.assign(call, { status: body.status, responded_at: new Date().toISOString(), ...(body.status === 'resolved' ? { resolved_at: new Date().toISOString(), resolution: body.resolution } : {}) });
      return route.fulfill({ json: { success: true, data: call } });
    });
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/commander/floor-calls', { waitUntil: 'domcontentloaded' });
    await settle(page);
    await resolveFloorCallOnScreen(page, description);
    expect(writes.map((write) => write.status)).toEqual(['en_route', 'resolved']);
    expect(writes[1].resolution).toBe('Issue Resolved');
  });
}
