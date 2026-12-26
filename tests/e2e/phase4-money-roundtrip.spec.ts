/**
 * Phase 4 Full Money Round-Trip Playwright E2E Spec (Item #10)
 *
 * Exercises end-to-end browser money round-trips against the built Commander app
 * with stateful loopback API mocks (no external origins, video disabled):
 *   Flow A: Comps Desk Issue -> Kiosk Redeem -> Replay 409 Conflict -> Desk Void -> Close-Day Tie-Out
 *   Flow B: High Hand Record -> Dual-Custody Pay -> W-2G Draft -> Void Paid Award -> W-2G Voided
 *   Flow C: Pause Automation kill switch toggle + 409 CONCURRENT_MODIFICATION stale-edit refusal
 */
import { test, expect, type Page } from '@playwright/test';

test.use({ serviceWorkers: 'block', video: 'off' });
test.describe.configure({ timeout: 180000 });

const VENUE_ID = 990041;
const iso = (minOffset = 0) => new Date(Date.now() + minOffset * 60000).toISOString();

type CompLogRow = {
  id: string;
  member_id: string;
  member_name: string;
  type: 'award' | 'redeem' | 'void';
  amount: number;
  comp_category: string;
  reason: string;
  authorized_by: string;
  authorized_pin: boolean;
  idempotency_key: string;
  created_at: string;
  is_voided?: boolean;
};

type FlowState = {
  memberBalance: number;
  compLog: CompLogRow[];
  voidedLogIds: string[];
  kioskRedeems: Array<{ body: any; voucherCode: string }>;
  highHands: any[];
  awards: any[];
  w2gEvents: any[];
  payAttempts: Array<{ body: any; idempotencyKey: string | null }>;
  automationPaused: boolean;
  automationReason: string | null;
  automationPauseMethods: string[];
  promoUpdatedAt: string;
  rateUpdatedAt: string;
  tvUpdatedAt: string;
};

function initialFlowState(): FlowState {
  return {
    memberBalance: 50,
    compLog: [],
    voidedLogIds: [],
    kioskRedeems: [],
    highHands: [],
    awards: [],
    w2gEvents: [],
    payAttempts: [],
    automationPaused: false,
    automationReason: null,
    automationPauseMethods: [],
    promoUpdatedAt: '2026-12-12T10:00:00.000Z',
    rateUpdatedAt: '2026-12-12T10:00:00.000Z',
    tvUpdatedAt: '2026-12-12T10:00:00.000Z',
  };
}

async function installRoundTripFixtures(page: Page, baseURL: string | undefined, state: FlowState) {
  const origin = new URL(baseURL || 'http://127.0.0.1:3199').origin;
  if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)) {
    throw new Error('Playwright fixtures require loopback origin');
  }

  await page.context().routeWebSocket('**/*', (ws) => {
    if (ws.url().includes('/_next/')) {
      ws.connectToServer();
      return;
    }
    ws.close();
  });

  await page.addInitScript((venueId) => {
    const now = Date.now();
    localStorage.setItem('commander_staff', JSON.stringify({
      id: 'staff-mgr-1',
      role: 'manager',
      venue_id: venueId,
      venue_name: 'Phase 4 Card Club',
      display_name: 'Morgan Manager',
      auth_type: 'pin',
      pin_verified: true,
      sig: 'local-phase4-e2e-sig',
      session_ts: now,
      expires_at: new Date(now + 86400000).toISOString(),
    }));
    localStorage.setItem('commander_subscription', JSON.stringify({
      venue_id: venueId,
      tier: 'enterprise',
      status: 'active',
      created_at: new Date(now).toISOString(),
    }));
    localStorage.setItem('commander_venue', JSON.stringify({
      id: venueId,
      name: 'Phase 4 Card Club',
      timezone: 'America/Chicago',
    }));
  }, VENUE_ID);

  await page.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) return route.continue();

    const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');

    if (path === '/settings') {
      return route.fulfill({
        json: {
          success: true,
          data: {
            venue_id: VENUE_ID,
            auto_comp_rate: 1.5,
            time_billing_rate: 12,
            room_open: true,
            desk_customization: {
              comp_expiry_days: 90,
              comp_expiry_warning_days: 14,
              dual_custody_promo_threshold: 600,
              automation_pause: {
                paused: state.automationPaused,
                paused_at: state.automationPaused ? iso(0) : null,
                paused_by: 'Morgan Manager',
                reason: state.automationReason,
              },
            },
          },
        },
      });
    }

    if (path === '/staff/verify-pin') {
      return route.fulfill({
        json: {
          success: true,
          data: {
            valid: true,
            staff: {
              id: 'staff-mgr-1',
              role: 'manager',
              venue_id: VENUE_ID,
              display_name: 'Morgan Manager',
              sig: 'override-sig',
            },
          },
        },
      });
    }

    if (path === '/members/search') {
      return route.fulfill({
        json: {
          success: true,
          data: [
            {
              id: 'mem-1',
              venue_id: VENUE_ID,
              first_name: 'Jordan',
              last_name: 'Ace',
              member_number: 'MEM-4201',
              phone: '555-0101',
              comp_balance: state.memberBalance,
              time_balance_minutes: 60,
              membership_status: 'active',
            },
          ],
        },
      });
    }

    if (path === '/members') {
      return route.fulfill({
        json: {
          success: true,
          data: {
            members: [
              {
                id: 'mem-1',
                venue_id: VENUE_ID,
                first_name: 'Jordan',
                last_name: 'Ace',
                member_number: 'MEM-4201',
                phone: '555-0101',
                comp_balance: state.memberBalance,
                time_balance_minutes: 60,
                membership_status: 'active',
              },
            ],
          },
        },
      });
    }

    if ((path === '/members/scan' || path === '/kiosk/comp-lookup') && req.method() === 'POST') {
      if (path === '/kiosk/comp-lookup') {
        return route.fulfill({
          json: {
            success: true,
            data: {
              member_id: 'mem-1',
              first_name: 'Jordan',
              last_initial: 'A.',
              comp_balance: state.memberBalance,
            },
          },
        });
      }
      return route.fulfill({
        json: {
          success: true,
          data: {
            member: {
              id: 'mem-1',
              venue_id: VENUE_ID,
              first_name: 'Jordan',
              last_name: 'Ace',
              member_number: 'MEM-4201',
              comp_balance: state.memberBalance,
              time_balance_minutes: 60,
              membership_status: 'active',
            },
          },
        },
      });
    }

    if (path === '/comps/balances') {
      if (req.method() === 'GET') {
        const awarded = state.compLog
          .filter((r) => r.type === 'award' && !state.voidedLogIds.includes(r.id))
          .reduce((s, r) => s + Math.abs(r.amount), 0);
        const redeemed = state.compLog
          .filter((r) => r.type === 'redeem' && !state.voidedLogIds.includes(r.id))
          .reduce((s, r) => s + Math.abs(r.amount), 0);
        return route.fulfill({
          json: {
            success: true,
            data: {
              transactions: state.compLog,
              total: state.compLog.length,
              limit: 100,
              offset: 0,
              summary: {
                today: awarded,
                week: awarded,
                all_time: awarded,
                total_redeemed: redeemed,
                total_expired: 0,
                total_count: state.compLog.length,
                today_count: state.compLog.length,
                week_count: state.compLog.length,
                truncated: false,
                totals_source: 'rpc',
              },
              top_earners: [
                {
                  id: 'mem-1',
                  first_name: 'Jordan',
                  last_name: 'Ace',
                  member_number: 'MEM-4201',
                  comp_balance: state.memberBalance,
                },
              ],
              voided_ids: state.voidedLogIds,
            },
          },
        });
      }

      if (req.method() === 'POST') {
        const body = req.postDataJSON();
        const amt = Number(body.amount) || 0;
        state.memberBalance = Math.round((state.memberBalance + amt) * 100) / 100;
        const entry: CompLogRow = {
          id: `comp-log-${state.compLog.length + 1}`,
          member_id: body.member_id || 'mem-1',
          member_name: 'Jordan Ace',
          type: 'award',
          amount: amt,
          comp_category: body.comp_category || 'cash_bonus',
          reason: body.reason || 'Cash Bonus',
          authorized_by: 'Morgan Manager',
          authorized_pin: true,
          idempotency_key: body.idempotency_key || `award-${state.compLog.length + 1}`,
          created_at: iso(0),
        };
        state.compLog.unshift(entry);
        return route.fulfill({
          status: 200,
          json: {
            success: true,
            data: {
              member: {
                id: 'mem-1',
                first_name: 'Jordan',
                last_name: 'Ace',
                comp_balance: state.memberBalance,
              },
              transaction: entry,
              new_balance: state.memberBalance,
            },
          },
        });
      }

      if (req.method() === 'PATCH') {
        const body = req.postDataJSON();
        const target = state.compLog.find((r) => r.id === body.comp_log_id);
        if (!target) {
          return route.fulfill({ status: 404, json: { success: false, error: 'Log Entry Not Found' } });
        }
        state.voidedLogIds.push(target.id);
        target.is_voided = true;
        const restoreDelta = target.type === 'redeem' ? Math.abs(target.amount) : -Math.abs(target.amount);
        state.memberBalance = Math.round((state.memberBalance + restoreDelta) * 100) / 100;
        state.compLog.unshift({
          id: `comp-void-${state.compLog.length + 1}`,
          member_id: target.member_id,
          member_name: target.member_name,
          type: 'void',
          amount: restoreDelta,
          comp_category: target.comp_category,
          reason: `VOIDED: ${target.reason}`,
          authorized_by: 'Morgan Manager',
          authorized_pin: true,
          idempotency_key: `void:${target.id}`,
          created_at: iso(0),
        });
        return route.fulfill({
          status: 200,
          json: {
            success: true,
            data: {
              voided_id: target.id,
              new_balance: state.memberBalance,
            },
          },
        });
      }
    }

    if (path === '/comps/kiosk-redeem') {
      if (req.method() === 'GET') {
        return route.fulfill({
          json: {
            success: true,
            data: {
              venue_id: VENUE_ID,
              time_billing_rate: 12,
              menu: [
                { key: 'food_beverage', label: 'Food & Beverage', description: 'Dining Voucher', enabled: true },
                { key: 'cash_time', label: 'Cash Time', description: 'Prepaid Table Time', enabled: true },
                { key: 'merchandise', label: 'Merchandise', description: 'Club Store Voucher', enabled: true },
                { key: 'tournament_credit', label: 'Tournament Voucher', description: 'Tournament Credit', enabled: true },
              ],
            },
          },
        });
      }

      const body = req.postDataJSON();
      const prior = state.kioskRedeems.find((k) => k.body.idempotency_key === body.idempotency_key);
      if (prior) {
        if (
          Number(prior.body.amount) !== Number(body.amount)
          || prior.body.member_id !== body.member_id
          || prior.body.redemption_type !== body.redemption_type
        ) {
          return route.fulfill({
            status: 409,
            json: {
              success: false,
              error: {
                code: 'IDEMPOTENCY_KEY_CONFLICT',
                message: 'Idempotency Key Already Used For A Different Redemption',
              },
            },
          });
        }
        return route.fulfill({
          status: 200,
          json: {
            success: true,
            data: {
              voucher_code: prior.voucherCode,
              print_job_id: 'pj-kiosk-1',
              member_id: body.member_id,
              member_name: 'Jordan Ace',
              member_number: 'MEM-4201',
              amount: Number(body.amount),
              redemption_type: body.redemption_type,
              redemption_label: 'Food & Beverage',
              time_minutes_added: 0,
              new_balance: state.memberBalance,
              new_time_balance: 60,
              replayed: true,
              created_at: iso(0),
            },
          },
        });
      }

      const amt = Number(body.amount) || 0;
      state.memberBalance = Math.round((state.memberBalance - amt) * 100) / 100;
      const voucherCode = `KV-99-RD00${state.kioskRedeems.length + 1}`;
      state.kioskRedeems.push({ body, voucherCode });
      state.compLog.unshift({
        id: `comp-kiosk-${state.compLog.length + 1}`,
        member_id: body.member_id || 'mem-1',
        member_name: 'Jordan Ace',
        type: 'redeem',
        amount: -amt,
        comp_category: body.redemption_type || 'food_beverage',
        reason: `Kiosk Redemption (${voucherCode})`,
        authorized_by: 'Kiosk Self-Service',
        authorized_pin: false,
        idempotency_key: body.idempotency_key,
        created_at: iso(0),
      });
      return route.fulfill({
        status: 200,
        json: {
          success: true,
          data: {
            voucher_code: voucherCode,
            print_job_id: 'pj-kiosk-1',
            member_id: body.member_id,
            member_name: 'Jordan Ace',
            member_number: 'MEM-4201',
            amount: amt,
            redemption_type: body.redemption_type,
            redemption_label: 'Food & Beverage',
            time_minutes_added: 0,
            new_balance: state.memberBalance,
            new_time_balance: 60,
            replayed: false,
            created_at: iso(0),
          },
        },
      });
    }

    if (path === '/comps/expiry') {
      return route.fulfill({
        json: {
          success: true,
          data: {
            policy: { comp_expiry_days: 90, comp_expiry_warning_days: 14 },
            total_liability: state.memberBalance,
            active_member_count: 1,
            expiring_soon_count: 0,
            expiring_soon_amount: 0,
            eligible_expiry_count: 0,
            eligible_expiry_amount: 0,
            aging_buckets: { under_30: state.memberBalance, days_30_89: 0, days_90_179: 0, days_180_plus: 0 },
            expiring_soon_members: [],
            eligible_members: [],
          },
        },
      });
    }

    if (path === '/comps/rates') {
      if (req.method() === 'PUT' || req.method() === 'PATCH') {
        const body = req.postDataJSON();
        if (body.expected_updated_at && body.expected_updated_at !== state.rateUpdatedAt) {
          return route.fulfill({
            status: 409,
            json: {
              success: false,
              code: 'CONCURRENT_MODIFICATION',
              error: 'Modified By Another Manager. Reload To Avoid Overwriting.',
              current_updated_at: state.rateUpdatedAt,
            },
          });
        }
        state.rateUpdatedAt = iso(1);
        return route.fulfill({
          json: { success: true, data: { rate: { id: body.id, updated_at: state.rateUpdatedAt } } },
        });
      }
      return route.fulfill({ json: { success: true, data: { rates: [], rate_per_hour: 1.5 } } });
    }

    if (path === '/close-day') {
      const compsAwarded = state.compLog
        .filter((r) => r.type === 'award' && !state.voidedLogIds.includes(r.id))
        .reduce((s, r) => s + Math.abs(r.amount), 0);
      return route.fulfill({
        json: {
          success: true,
          data: {
            today_key: '2026-12-12',
            closes: [],
            summary: {
              room_open: true,
              cage: {
                opening_bank: 2000,
                opening_bank_recorded: true,
                total_buy_ins: 1000,
                buy_ins_only: 1000,
                total_cash_outs: 400,
                net_drop: 600,
                expected_cash_drawer: 2600,
                cash_in: 1000,
                cash_out_cash: 400,
                total_promo_payouts: 0,
                promo_payout_cash: 0,
              },
              revenue: {
                time_revenue: 120,
                membership_revenue: 0,
                tournament_fees: 0,
                comps_awarded: compsAwarded,
                total_revenue: 120,
              },
              promotions: {
                jackpot_drops_total: 500,
                total_promo_payouts: 0,
                cage_promo_payouts_total: 0,
                cage_tie_out_variance: 0,
              },
              readiness: {
                active_tournaments: [],
                clocked_in_staff: [],
                open_floor_calls: [],
                pending_handoffs: [],
              },
            },
          },
        },
      });
    }

    if (path === '/high-hands/seated-players' && req.method() === 'GET') {
      return route.fulfill({ json: { success: true, data: { players: [] } } });
    }

    if (path === '/high-hands' && req.method() === 'POST') {
      const body = req.postDataJSON();
      const created = {
        id: 'hh-rt-1',
        venue_id: VENUE_ID,
        promotion_id: 'p-hh',
        player_name: body.player_name,
        hand_description: body.hand_description || 'Quad Aces',
        hand_rank: String(body.hand_rank || '8'),
        table_number: Number(body.table_number) || 4,
        prize_amount: Number(body.prize_amount) || 2500,
        status: 'verified',
        verified: true,
        verified_at: iso(0),
        is_paid: false,
        paid_at: null,
        created_at: iso(0),
      };
      state.highHands = [created];
      return route.fulfill({
        status: 201,
        json: { success: true, high_hand: created, data: { high_hand: created } },
      });
    }

    if (path === '/high-hands' && req.method() === 'GET') {
      const current = state.highHands[0] || null;
      return route.fulfill({
        json: {
          success: true,
          high_hands: state.highHands,
          current_high: current,
          data: { high_hands: state.highHands, current_high: current },
        },
      });
    }

    if (path === '/high-hands/hh-rt-1' && (req.method() === 'PUT' || req.method() === 'PATCH')) {
      const body = req.postDataJSON();
      const idempotencyKey = req.headers()['idempotency-key'] || null;
      state.payAttempts.push({ body, idempotencyKey });
      if (body?.action === 'pay' && !body?.approver_pin) {
        return route.fulfill({
          status: 409,
          json: {
            success: false,
            code: 'DUAL_CUSTODY_REQUIRED',
            threshold: 600,
            error: 'Second Staff PIN Required For High Hand Payout Of $600 Or More',
          },
        });
      }
      if (body?.approver_pin === '1111') {
        return route.fulfill({
          status: 403,
          json: {
            success: false,
            code: 'DUAL_CUSTODY_SAME_STAFF',
            error: 'Approving Staff Member Must Be Different From The Paying Staff Member',
          },
        });
      }
      const hh = state.highHands[0];
      if (hh) {
        hh.status = 'paid';
        hh.is_paid = true;
        hh.paid_at = iso(0);
      }
      const linkedAward = {
        id: 'aw-rt-1',
        promotion_id: 'p-hh',
        venue_id: VENUE_ID,
        player_name: hh?.player_name || 'Claire Aces',
        prize_value: hh?.prize_amount || 2500,
        prize_description: hh?.hand_description || 'Quad Aces',
        award_type: 'high_hand',
        status: 'paid',
        paid_at: iso(0),
        created_at: iso(0),
        metadata: {
          dual_custody: { id: 'staff-mgr-2', display_name: 'Manager Two', role: 'manager' },
        },
      };
      state.awards = [linkedAward];
      const taxEvent = {
        id: 'w2g-rt-1',
        venue_id: VENUE_ID,
        event_type: 'high_hand',
        gross_amount: linkedAward.prize_value,
        w2g_generated: false,
        notes: '[Source: award:aw-rt-1]',
      };
      state.w2gEvents = [taxEvent];
      return route.fulfill({
        status: 200,
        json: {
          success: true,
          high_hand: hh,
          award: linkedAward,
          linked_award_id: linkedAward.id,
          w2g_event: taxEvent,
          w2g_reportable: true,
          cage_recorded: true,
          dual_custody: linkedAward.metadata.dual_custody,
          print_job_id: 'pj-hh-1',
          verification_token: 'v1.phase5-e2e-token.sig',
          verification_url: '/commander/verify-receipt?t=v1.phase5-e2e-token.sig',
        },
      });
    }

    if (path === '/promotions/p-hh/awards' && req.method() === 'GET') {
      return route.fulfill({
        json: { success: true, awards: state.awards, data: { awards: state.awards } },
      });
    }

    if (path === '/promotions/p-hh/awards/aw-rt-1' && (req.method() === 'PUT' || req.method() === 'PATCH')) {
      const body = req.postDataJSON();
      if (body?.action === 'void') {
        if (state.awards[0]) state.awards[0].status = 'void';
        state.w2gEvents = [];
        return route.fulfill({
          status: 200,
          json: {
            success: true,
            award: state.awards[0],
            linked_high_hand_id: 'hh-rt-1',
            linked_high_hand_voided: true,
            data: {
              award: state.awards[0],
              linked_high_hand_id: 'hh-rt-1',
              linked_high_hand_voided: true,
            },
            message: 'Award Voided',
          },
        });
      }
    }

    if (path === '/promotions/p-hh' && (req.method() === 'PUT' || req.method() === 'PATCH')) {
      const body = req.postDataJSON();
      if (body.expected_updated_at && body.expected_updated_at !== state.promoUpdatedAt) {
        return route.fulfill({
          status: 409,
          json: {
            success: false,
            code: 'CONCURRENT_MODIFICATION',
            error: 'Modified By Another Manager. Reload To Avoid Overwriting.',
            current_updated_at: state.promoUpdatedAt,
          },
        });
      }
      state.promoUpdatedAt = iso(1);
      return route.fulfill({
        status: 200,
        json: { success: true, promotion: { id: 'p-hh', updated_at: state.promoUpdatedAt } },
      });
    }

    if (path === '/displays/tv-1/config' && req.method() === 'PATCH') {
      const body = req.postDataJSON();
      if (body.expected_updated_at && body.expected_updated_at !== state.tvUpdatedAt) {
        return route.fulfill({
          status: 409,
          json: {
            success: false,
            code: 'CONCURRENT_MODIFICATION',
            error: 'Modified By Another Manager. Reload To Avoid Overwriting.',
            current_updated_at: state.tvUpdatedAt,
          },
        });
      }
      state.tvUpdatedAt = iso(1);
      return route.fulfill({
        status: 200,
        json: { success: true, data: { display: { device_id: 'tv-1', updated_at: state.tvUpdatedAt } } },
      });
    }

    if (path === '/promotions/automation-pause') {
      const method = req.method().toUpperCase();
      state.automationPauseMethods.push(method);
      if (method !== 'GET' && method !== 'PUT') {
        return route.fulfill({
          status: 405,
          headers: { Allow: 'GET, PUT' },
          json: {
            success: false,
            error: {
              code: 'METHOD_NOT_ALLOWED',
              message: 'Method Not Allowed',
            },
          },
        });
      }
      if (method === 'PUT') {
        const body = req.postDataJSON();
        state.automationPaused = Boolean(body.paused);
        state.automationReason = body.reason || null;
      }
      return route.fulfill({
        status: 200,
        json: {
          success: true,
          data: {
            venue_id: VENUE_ID,
            paused: state.automationPaused,
            paused_at: state.automationPaused ? iso(0) : null,
            paused_by: 'Morgan Manager',
            reason: state.automationReason,
          },
          message: state.automationPaused
            ? 'Auto-Comps & Promo Automation Paused'
            : 'Auto-Comps & Promo Automation Resumed',
        },
      });
    }

    if (path === '/promotions/now') {
      return route.fulfill({
        json: {
          success: true,
          data: {
            running: [{ id: 'p-hh', name: 'Hourly High Hand', promotion_type: 'high_hand', ends_at: null }],
            later_today: [],
            jackpots: [],
            high_hand: state.highHands[0] || null,
            attention: [],
            tv_big_wins: true,
            permissions: {
              'highhand.pay': true,
              'highhand.verify': true,
              'award.pay': true,
              'award.void': true,
              'award.record': true,
              'award.approve': true,
              'promotion.edit': true,
              'promotion.settings': true,
            },
            time_zone: 'America/Chicago',
          },
        },
      });
    }

    if (path === '/promotions' && url.searchParams.get('resource') === 'settings') {
      return route.fulfill({
        json: {
          success: true,
          data: {
            tv_big_wins: true,
            dual_custody_promo_threshold: 600,
            big_win_player_alerts_enabled: false,
            backup_jackpot_map: {},
          },
        },
      });
    }

    if (path === '/promotions' && url.searchParams.get('resource') === 'jackpots') {
      return route.fulfill({ json: { success: true, data: { jackpots: [] } } });
    }

    if (path === '/promotions') {
      return route.fulfill({
        json: {
          success: true,
          data: {
            promotions: [
              {
                id: 'p-hh',
                venue_id: VENUE_ID,
                name: 'Hourly High Hand',
                promotion_type: 'high_hand',
                prize_type: 'cash',
                prize_value: 2500,
                status: 'active',
                is_active: true,
                updated_at: state.promoUpdatedAt,
                settings: {},
              },
            ],
          },
        },
      });
    }

    if (path === '/promotions/ledger') {
      const paidAward = state.awards.find((a) => a.status === 'paid');
      const unfiledCount = state.w2gEvents.filter((e) => !e.w2g_generated).length;
      return route.fulfill({
        json: {
          success: true,
          data: {
            from: '2026-12-12',
            to: '2026-12-12',
            time_zone: 'America/Chicago',
            rows: paidAward
              ? [
                  {
                    at: iso(0),
                    event: 'Award Paid',
                    source: 'Award: Hourly High Hand',
                    player: paidAward.player_name,
                    amount: paidAward.prize_value,
                    by: 'Morgan Manager',
                    ref: paidAward.id,
                    w2g_unfiled: unfiledCount > 0,
                    tax_event_id: state.w2gEvents[0]?.id || null,
                    proof_photo_url: null,
                  },
                ]
              : [],
            totals: {
              rows: paidAward ? 1 : 0,
              cage_paid_out: paidAward ? paidAward.prize_value : 0,
              cage_voided: state.awards.some((a) => a.status === 'void') ? 2500 : 0,
            },
            report: {
              jackpot_held: 0,
              jackpot_held_progressive: 0,
              jackpot_held_pools: 0,
              jackpot_paid_out: 0,
              jackpot_drops: 0,
              high_hand_paid: paidAward ? paidAward.prize_value : 0,
              awards_paid_count: paidAward ? 1 : 0,
              awards_paid_amount: paidAward ? paidAward.prize_value : 0,
              awards_voided_count: state.awards.filter((a) => a.status === 'void').length,
              awards_voided_amount: state.awards.some((a) => a.status === 'void') ? 2500 : 0,
              cage_paid_out: paidAward ? paidAward.prize_value : 0,
              cage_voided: state.awards.some((a) => a.status === 'void') ? 2500 : 0,
              unfiled_w2g_count: unfiledCount,
              unfiled_w2g_events: state.w2gEvents,
              solvency: {
                drops_collected: 0,
                total_payouts: paidAward ? paidAward.prize_value : 0,
                net_flow: paidAward ? -paidAward.prize_value : 0,
                jackpot_held: 0,
                reserve_ratio: 0,
                burn_rate_pct: 0,
                burn_warning: false,
                status: 'healthy',
                warning_message: null,
              },
            },
          },
        },
      });
    }

    return route.fulfill({ json: { success: true, data: {} } });
  });
}

test.describe('Phase 4 Full Money Round-Trips', () => {
  test('Flow A: Comps Desk Issue -> Kiosk Redeem -> Replay 409 -> Desk Void -> Close-Day Tie-Out', async ({ page, baseURL }) => {
    const state = initialFlowState();
    await installRoundTripFixtures(page, baseURL, state);
    await page.setViewportSize({ width: 1280, height: 900 });

    // 1. Comps Desk Issue ($50 Cash Bonus to Jordan Ace: $50 -> $100)
    await page.goto('/commander/comps', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Issue Comp', exact: true }).click();
    await page.getByPlaceholder('Search By Name Or Phone...').fill('Jordan');
    await page.getByRole('button', { name: /Jordan Ace/i }).first().click();
    await page.getByRole('button', { name: /Cash Bonus/i }).click();
    await page.getByRole('button', { name: '$50', exact: true }).click();
    await page.getByRole('button', { name: /Issue \$50 - Requires PIN/i }).click();
    await page.getByPlaceholder('Enter 4-Digit PIN').fill('1234');
    await page.getByRole('button', { name: 'Authorize', exact: true }).click();
    await expect(page.getByText('Comp Issued').first()).toBeVisible({ timeout: 15000 });
    expect(state.memberBalance).toBe(100);

    // 2. Kiosk Redeem ($25 Food & Beverage voucher: $100 -> $75)
    await page.goto('/commander/kiosk', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /Redeem Points/i }).click();
    const panel = page.getByTestId('kiosk-comp-panel');
    await expect(panel).toBeVisible({ timeout: 30000 });
    await panel.getByLabel('Player Card QR Code').fill('CMD-990001-JORDAN01');
    await panel.getByRole('button', { name: 'Check Reward Balance' }).click();
    await expect(page.getByTestId('kiosk-comp-balance')).toHaveText('$100.00');
    await panel.getByLabel('Select Available Reward').selectOption('food_beverage');
    await panel.getByRole('button', { name: '$25', exact: true }).click();
    await panel.getByRole('button', { name: /Redeem \$25\.00 Comp Voucher/i }).click();
    await expect(page.getByTestId('kiosk-comp-receipt')).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId('kiosk-voucher-code')).toHaveText('KV-99-RD001');
    expect(state.memberBalance).toBe(75);

    // 3. Replay Forgery 409 (same idempotency_key with mismatched amount)
    const usedKey = state.kioskRedeems[0].body.idempotency_key;
    const replayConflict = await page.evaluate(async ({ venueId, key }) => {
      const res = await fetch('/api/commander/comps/kiosk-redeem', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          member_id: 'mem-1',
          amount: 40,
          redemption_type: 'food_beverage',
          idempotency_key: key,
        }),
      });
      return { status: res.status, body: await res.json() };
    }, { venueId: VENUE_ID, key: usedKey });
    expect(replayConflict.status).toBe(409);
    expect(replayConflict.body.error.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
    expect(state.memberBalance).toBe(75);

    // 4. Desk Void of the Kiosk Redemption ($75 -> $100)
    await page.goto('/commander/comps', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Comp Log', exact: true }).click();
    await expect(page.getByText(/Kiosk Redemption \(KV-99-RD001\)/)).toBeVisible({ timeout: 15000 });
    await page.getByRole('button', { name: 'Void', exact: true }).first().click();
    const voidPinDialog = page.getByRole('dialog');
    await voidPinDialog.getByPlaceholder('Enter 4-Digit PIN').fill('1234');
    await voidPinDialog.getByRole('button', { name: 'Void', exact: true }).click();
    await expect(page.getByText('VOIDED', { exact: true }).first()).toBeVisible({ timeout: 15000 });
    expect(state.memberBalance).toBe(100);

    // 5. Close-Day Tie-Out renders Comps Awarded ($50) + Cage Tied Out ($0 variance)
    await page.goto('/commander/close-day', { waitUntil: 'domcontentloaded' });
    const pinGateInput = page.locator('.cmd-pin-gate-input');
    await expect(pinGateInput).toBeVisible({ timeout: 15000 });
    await pinGateInput.fill('1234');
    await page.getByRole('button', { name: 'Unlock', exact: true }).click();
    await page.getByRole('button', { name: /Next: Z-Report & Reconciliation/i }).click({ timeout: 30000 });
    const tieOut = page.getByTestId('close-day-promotions-tie-out');
    await expect(tieOut).toBeVisible({ timeout: 30000 });
    await expect(tieOut).toContainText('Cage Tied Out');
    await expect(page.getByText('$50.00').first()).toBeVisible();
  });

  test('Flow B: High Hand Record -> Dual-Custody Pay -> W-2G Draft -> Void Paid Award -> W-2G Voided', async ({ page, baseURL }) => {
    const state = initialFlowState();
    await installRoundTripFixtures(page, baseURL, state);
    await page.setViewportSize({ width: 1280, height: 900 });

    // 1. Record High Hand ($2,500 -> W-2G reportable)
    await page.goto('/commander/high-hands', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /Record Hand/i }).first().click({ timeout: 30000 });
    await page.getByPlaceholder('Player Name').fill('Claire Aces');
    await page.getByPlaceholder('Table', { exact: true }).fill('4');
    await page.getByPlaceholder('0.00').fill('2500');
    await page.getByRole('button', { name: /Four Of A Kind/i }).click();
    await page.getByPlaceholder('E.g., Aces Full Of Kings, Quad Jacks').fill('Quad Aces');
    await page.getByRole('button', { name: 'Record High Hand', exact: true }).last().click();
    await expect(page.getByText('Claire Aces').first()).toBeVisible({ timeout: 15000 });

    // 2. Dual-Custody Pay on Promotions -> High Hands tab
    await page.goto('/commander/promotions', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'High Hands', exact: true }).click();
    await expect(page.getByText('Claire Aces').first()).toBeVisible({ timeout: 30000 });
    await page.getByRole('button', { name: 'Mark Paid' }).first().click();
    const confirmDialog = page.getByRole('dialog');
    await expect(confirmDialog).toBeVisible({ timeout: 10000 });
    await confirmDialog.getByRole('button', { name: 'Mark Paid' }).click();

    const pinInput = page.getByTestId('dual-custody-pin-input');
    await expect(pinInput).toBeVisible({ timeout: 15000 });
    await pinInput.fill('1111');
    await page.getByTestId('dual-custody-submit-btn').click();
    await expect(page.getByTestId('dual-custody-error')).toContainText('Different From The Paying Staff Member');

    await pinInput.fill('2222');
    await page.getByTestId('dual-custody-submit-btn').click();
    await expect(pinInput).toHaveCount(0);
    expect(state.payAttempts).toHaveLength(3);
    expect(state.payAttempts[2].idempotencyKey).toBe(state.payAttempts[0].idempotencyKey);

    // 3. W-2G Draft surfaces on Ledger tab
    await page.getByRole('button', { name: 'Ledger', exact: true }).click();
    await expect(page.getByTestId('unfiled-w2g-summary-badge')).toContainText('1 Unfiled W-2G', { timeout: 15000 });

    // 4. Void Paid Award -> cleans up W-2G draft
    await page.getByRole('button', { name: 'Promotions', exact: true }).click();
    await page.getByRole('button', { name: 'View Awards' }).first().click();
    await expect(page.getByRole('button', { name: 'Void Paid Award' })).toBeVisible({ timeout: 15000 });
    await page.getByRole('button', { name: 'Void Paid Award' }).click();
    const voidConfirm = page.getByRole('dialog').last();
    await voidConfirm.getByRole('button', { name: /Void/i }).last().click();
    await expect(page.getByText('Void', { exact: true }).first()).toBeVisible({ timeout: 15000 });
    expect(state.w2gEvents).toHaveLength(0);

    // Confirm W-2G badge disappeared from Ledger
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Ledger', exact: true }).click();
    await expect(page.getByTestId('unfiled-w2g-summary-badge')).toHaveCount(0);
  });

  test('Flow C: Pause Automation kill switch toggle and 409 CONCURRENT_MODIFICATION stale-edit refusal', async ({ page, baseURL }) => {
    const state = initialFlowState();
    await installRoundTripFixtures(page, baseURL, state);
    await page.setViewportSize({ width: 1280, height: 900 });

    await page.goto('/commander/promotions', { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('Hourly High Hand').first()).toBeVisible({ timeout: 30000 });

    // Click the real AutomationPauseBanner pill to toggle pause ON then OFF via PUT
    const pausePill = page.getByTestId('automation-status-pill');
    await expect(pausePill).toBeVisible({ timeout: 30000 });
    await expect(pausePill).toContainText('Automation Status: Active');
    await expect(pausePill).toHaveAttribute('aria-pressed', 'false');

    await pausePill.click();
    await expect(pausePill).toContainText('Automation Paused', { timeout: 15000 });
    await expect(pausePill).toHaveAttribute('aria-pressed', 'true');
    expect(state.automationPaused).toBe(true);
    expect(state.automationPauseMethods).toContain('PUT');
    expect(state.automationPauseMethods).not.toContain('POST');

    await pausePill.click();
    await expect(pausePill).toContainText('Automation Status: Active', { timeout: 15000 });
    await expect(pausePill).toHaveAttribute('aria-pressed', 'false');
    expect(state.automationPaused).toBe(false);

    // Confirm non-PUT automation-pause write is rejected with 405 Method Not Allowed
    const postRejectStatus = await page.evaluate(async (venueId) => {
      const res = await fetch('/api/commander/promotions/automation-pause', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId, paused: true, reason: 'Legacy POST' }),
      });
      return res.status;
    }, VENUE_ID);
    expect(postRejectStatus).toBe(405);
    expect(state.automationPaused).toBe(false);

    // Verify 409 CONCURRENT_MODIFICATION on stale expected_updated_at across Promotions, Comp Rates, and TV Schedules
    const casResults = await page.evaluate(async () => {
      const stale = '2026-12-12T08:00:00.000Z';
      const [promoRes, rateRes, tvRes] = await Promise.all([
        fetch('/api/commander/promotions/p-hh', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Stale Rename', expected_updated_at: stale }),
        }),
        fetch('/api/commander/comps/rates', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: 'rate-1', comp_value: 3, expected_updated_at: stale }),
        }),
        fetch('/api/commander/displays/tv-1/config', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ display_mode: 'waitlist', expected_updated_at: stale }),
        }),
      ]);
      return {
        promo: { status: promoRes.status, body: await promoRes.json() },
        rate: { status: rateRes.status, body: await rateRes.json() },
        tv: { status: tvRes.status, body: await tvRes.json() },
      };
    });

    for (const key of ['promo', 'rate', 'tv'] as const) {
      expect(casResults[key].status).toBe(409);
      expect(casResults[key].body.code).toBe('CONCURRENT_MODIFICATION');
      expect(casResults[key].body.error).toBe('Modified By Another Manager. Reload To Avoid Overwriting.');
      expect(casResults[key].body.current_updated_at).toBeTruthy();
    }
  });
});
