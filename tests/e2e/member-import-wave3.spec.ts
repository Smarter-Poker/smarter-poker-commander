/**
 * Isolated Member Import Wave 3 acceptance checks.
 *
 * Follows the exact auth/session/route mocking style of tests/e2e/cobalt-dashboard.spec.ts.
 * Run against a local app with CI=1 PLAYWRIGHT_BASE_URL=http://127.0.0.1:3199
 * and --project=chromium --workers=1.
 */
import { test as base, expect, type Route } from '@playwright/test';

function fulfillExternal(route: Route) {
  const type = route.request().resourceType();
  if (type === 'stylesheet' || type === 'font') {
    return route.fulfill({ status: 200, contentType: 'text/css', body: '' });
  }
  return route.fulfill({ status: 204, body: '' });
}

type ImportFixture = {
  openMemberImport: () => Promise<void>;
};

const test = base.extend<ImportFixture>({
  openMemberImport: async ({ page, context, baseURL }, use) => {
    if (!baseURL) throw new Error('PLAYWRIGHT_BASE_URL is required.');
    const localUrl = new URL(baseURL);
    if (!['127.0.0.1', 'localhost'].includes(localUrl.hostname)) {
      throw new Error(`Refusing non-local target ${baseURL}.`);
    }
    const origin = localUrl.origin;
    const uncaught: string[] = [];
    page.on('pageerror', error => uncaught.push(`${page.url()}: ${error.stack || error.message}`));

    await context.routeWebSocket('**/*', socket => {
      const url = new URL(socket.url());
      if (url.hostname === localUrl.hostname && url.port === localUrl.port && url.pathname.startsWith('/_next/')) {
        socket.connectToServer();
      } else {
        socket.close();
      }
    });

    await context.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      const headers = {
        'access-control-allow-origin': origin,
        'access-control-allow-headers': '*',
        'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
      };
      if (request.method() === 'OPTIONS') {
        await route.fulfill({ status: 204, headers });
        return;
      }
      if (url.pathname.startsWith('/api/')) {
        const key = url.pathname.replace(/^\/api(?:\/commander)?/, '');
        const json = key === '/my-commander-accounts'
          ? { clubs: [{ venue_id: 990001, venue: { name: 'Cobalt Fixture Room' } }], staff_venues: [], home_groups: [] }
          : { success: true, ok: true, data: {} };
        await route.fulfill({ status: 200, headers, json });
        return;
      }
      if (url.pathname.startsWith('/rest/v1/')) {
        const json = url.pathname.endsWith('/poker_venues') ? { timezone: 'America/Chicago', state: 'IL' } : [];
        await route.fulfill({ status: 200, headers, json });
        return;
      }
      if (url.pathname.startsWith('/auth/v1/')) {
        await route.fulfill({ status: 200, headers, json: { user: null, session: null } });
        return;
      }
      if (url.origin !== origin) {
        if (request.resourceType() === 'image') {
          await route.fulfill({
            status: 200,
            contentType: 'image/png',
            body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a7n8AAAAASUVORK5CYII=', 'base64'),
          });
        } else {
          await fulfillExternal(route);
        }
        return;
      }
      await route.continue();
    });

    await context.addInitScript(({ fixtureOrigin }) => {
      if (window.location.origin !== fixtureOrigin) return;
      const now = Date.now();
      localStorage.setItem('commander_staff', JSON.stringify({
        id: 'local-fixture-owner',
        venue_id: 990001,
        role: 'owner',
        display_name: 'Local Fixture Owner',
        venue_name: 'Cobalt Fixture Room',
        auth_type: 'pin',
        pin_verified: true,
        sig: 'local-fixture-signature-never-valid-on-a-server',
        session_ts: now,
        expires_at: new Date(now + 7 * 864e5).toISOString(),
      }));
      localStorage.setItem('commander_subscription', JSON.stringify({
        venue_id: 990001,
        tier: 'club',
        status: 'active',
        created_at: new Date(now).toISOString(),
      }));
      localStorage.setItem('commander_venue', JSON.stringify({
        id: 990001,
        name: 'Cobalt Fixture Room',
        timezone: 'America/Chicago',
      }));
      localStorage.setItem('commander_venue_timezone', JSON.stringify({
        venue_id: 990001,
        time_zone: 'America/Chicago',
      }));
      sessionStorage.removeItem('commander_explicit_logout');
    }, { fixtureOrigin: origin });

    await use(async () => {
      await page.goto(`${origin}/commander/member-import`, { waitUntil: 'domcontentloaded' });
      await expect(page.getByTestId('member-import-file-input')).toBeAttached({ timeout: 60_000 });
    });

    expect(uncaught, 'member-import wave 3 must not throw uncaught browser errors').toEqual([]);
  },
});

test.use({
  serviceWorkers: 'block',
  video: 'off',
  timezoneId: 'America/Chicago',
  ...(process.env.CHROME_PATH ? { launchOptions: { executablePath: process.env.CHROME_PATH } } : {}),
});
test.describe.configure({ timeout: 90_000, retries: 0 });

test('Wave 3 member import exercises multi-file join, Step 3 review panels, staged jobs, and Step 5 launchpad', async ({ page, openMemberImport }) => {
  const stagedJobs: Array<Record<string, unknown>> = [];
  const committedPayloads: Array<Record<string, unknown>> = [];
  let sawMergeIntoExisting = false;

  await page.route('**/api/commander/members/import-settings**', route => route.fulfill({
    json: {
      success: true,
      data: {
        templates: [],
        safety: { owner_only_opening_balances: false, opening_comp_alert_threshold: 5000 },
      },
    },
  }));

  await page.route('**/api/commander/members/import-history**', route => route.fulfill({
    json: { success: true, data: { imports: [] } },
  }));

  await page.route('**/api/commander/members/import-jobs**', route => {
    const method = route.request().method();
    if (method === 'GET') {
      return route.fulfill({
        json: {
          success: true,
          data: {
            jobs: stagedJobs,
            owner_only_opening_balances: false,
            can_approve_owner_only: true,
          },
        },
      });
    }
    if (method === 'POST') {
      const body = route.request().postDataJSON();
      const job = {
        job_id: 'impjob_wave3_e2e_001',
        venue_id: 990001,
        file_name: body.file_name || 'primary.csv',
        file_sha256: body.file_sha256,
        valid_rows: body.valid_rows || 2,
        opening_comp_dollars: body.opening_comp_dollars || 0,
        opening_time_minutes: body.opening_time_minutes || 0,
        status: 'pending_approval',
        staged_by_name: 'Local Fixture Owner',
        staged_at: new Date().toISOString(),
      };
      stagedJobs.splice(0, stagedJobs.length, job);
      return route.fulfill({ json: { success: true, data: { job, jobs: stagedJobs } } });
    }
    return route.fulfill({ json: { success: true, data: { jobs: stagedJobs } } });
  });

  await page.route('**/api/commander/members/import', route => {
    const body = route.request().postDataJSON();
    if (body.dry_run) {
      const rows = Array.isArray(body.rows) ? body.rows : [];
      if (rows.some((r: Record<string, unknown>) => r.merge_into_member_id === 'mem-existing-001')) {
        sawMergeIntoExisting = true;
      }
      return route.fulfill({
        json: {
          success: true,
          data: {
            would_import: 1,
            would_update: 1,
            would_skip: 0,
            invalid: 0,
            requires_dual_custody: false,
            owner_approval_required: false,
            unknown_tiers: [{ key: 'founders club', label: 'Founders Club', count: 1 }],
            update_diffs: [
              {
                row: 1,
                member_id: 'mem-existing-001',
                name: 'Alice Rivera',
                member_number: 'M-100',
                matched_by: 'Member Number',
                diffs: [{ field: 'comp_balance', label: 'Comp Balance', before: '$10.00', after: '$50.00' }],
              },
            ],
            compliance_flags: {
              min_age: 21,
              expired_ids: [{ row: 2, name: 'Bob Stone', id_expiry: '2024-01-01' }],
              underage: [],
            },
            possible_duplicates: [
              {
                row: 2,
                member_id: 'mem-existing-001',
                member_name: 'Robert Stone',
                member_number: 'M-099',
                score: 0.91,
                reasons: ['Same Last Name', 'Nickname Match'],
              },
            ],
            screening_flags: [
              { row: 2, kind: 'ofac', name: 'Bob Stone', detail: 'Review Required' },
            ],
            missing_from_file: {
              count: 1,
              member_ids: ['11111111-1111-4111-8111-111111111111'],
              sample: [{ id: '11111111-1111-4111-8111-111111111111', name: 'Missing Regular', member_number: 'M-001', membership_tier: 'standard' }],
            },
            errors: [],
            notices: [],
          },
        },
      });
    }

    committedPayloads.push(body);
    return route.fulfill({
      json: {
        success: true,
        data: {
          imported: 1,
          updated: 1,
          skipped: 0,
          comp_log_entries_created: 1,
          created_members: [
            {
              id: 'mem-created-001',
              first_name: 'Alice',
              last_name: 'Rivera',
              member_number: 'M-100',
              qr_code: 'QR-ALICE-100',
              membership_tier: 'standard',
              membership_status: 'active',
              has_email: true,
            },
          ],
          errors: [],
          notices: [],
        },
      },
    });
  });

  await openMemberImport();

  // (a) Upload primary CSV, then join a secondary CSV on Member Number
  await page.getByTestId('member-import-file-input').setInputFiles({
    name: 'primary.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      'Member Number,First Name,Last Name,Email,Membership Tier\n'
      + 'M-100,Alice,Rivera,alice@example.com,Founders Club\n'
      + 'M-200,Bob,Stone,bob@example.com,standard\n'
    ),
  });

  await expect(page.getByTestId('multi-file-join-panel')).toBeVisible();
  await page.getByTestId('secondary-join-file-input').setInputFiles({
    name: 'comps.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      'Member Number,Comp Balance\n'
      + 'M-100,50.00\n'
      + 'M-200,25.00\n'
    ),
  });
  await page.getByTestId('apply-multi-file-join-btn').click();
  await expect(page.getByTestId('multi-file-join-stats')).toContainText('Joined 2 Matched Rows');

  // (b) Advance to Step 3 and verify all Wave 3 review panels render and wire cleanly
  await page.getByRole('button', { name: 'Preview', exact: true }).click();
  await expect(page.getByTestId('update-diff-panel')).toBeVisible();
  await expect(page.getByTestId('compliance-preflight-panel')).toBeVisible();
  await expect(page.getByTestId('near-duplicate-panel')).toBeVisible();
  await expect(page.getByTestId('tier-remap-panel')).toBeVisible();
  await expect(page.getByTestId('screening-panel')).toBeVisible();
  await expect(page.getByTestId('roster-sync-panel')).toBeVisible();
  await expect(page.getByTestId('staged-jobs-panel')).toBeVisible();

  // Click Merge Into Existing on the near-duplicate row
  await page.getByRole('button', { name: 'Merge Into Existing', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Will Merge Into Existing', exact: true })).toBeVisible();

  // Acknowledge compliance screening flag
  await page.getByTestId('screening-acknowledge-checkbox').check();
  await expect(page.getByTestId('screening-acknowledge-checkbox')).toBeChecked();

  // Stage for Owner Approval
  await page.getByTestId('stage-for-owner-approval-btn').click();
  await expect(page.getByTestId('staged-jobs-panel')).toContainText('Import Staged For Owner Approval');

  // (c) Commit and verify Step 5 launchpad buttons
  await page.getByRole('button', { name: 'Import 2 Members' }).click();
  await expect(page.getByTestId('import-launchpad')).toBeVisible();
  await expect(page.getByTestId('launchpad-print-qr-sheet-btn')).toBeVisible();
  await expect(page.getByTestId('launchpad-print-certificate-btn')).toBeVisible();

  expect(sawMergeIntoExisting).toBe(true);
  expect(committedPayloads).toHaveLength(1);
  expect(committedPayloads[0].acknowledge_screening).toBe(true);
});
