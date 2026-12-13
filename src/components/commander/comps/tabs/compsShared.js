/**
 * Shared constants and pure helpers for the Comp System page and its lazy tabs.
 */
import {
  DollarSign,
  UtensilsCrossed,
  Ticket,
  Coins,
  Timer,
  CreditCard,
  ShoppingBag,
  FileText,
} from 'lucide-react';

export const COMP_ROLES = ['owner', 'manager', 'admin', 'dualrate'];

export const COMP_CATEGORIES = [
  { key: 'free_time', label: 'Free Time', icon: Timer, color: '#F2F7FF', desc: 'Comp Table Time' },
  { key: 'free_membership', label: 'Free Membership', icon: CreditCard, color: '#F2F7FF', desc: 'Comp Membership Period' },
  { key: 'free_chips', label: 'Free Chips', icon: Coins, color: '#F2F7FF', desc: 'Bonus Chips' },
  { key: 'free_food', label: 'Food & Beverage', icon: UtensilsCrossed, color: '#EF4444', desc: 'Meals, Drinks, Snacks' },
  { key: 'cash_bonus', label: 'Cash Bonus', icon: DollarSign, color: '#F2F7FF', desc: 'Straight Cash Comp' },
  { key: 'tournament_entry', label: 'Tournament Entry', icon: Ticket, color: '#F2F7FF', desc: 'Free Tournament Seat' },
  { key: 'merchandise', label: 'Merchandise', icon: ShoppingBag, color: '#F2F7FF', desc: 'Club Store Items' },
  { key: 'other', label: 'Other', icon: FileText, color: '#9FB3C8', desc: 'Custom Comp' },
];

export const REDEMPTION_CATEGORIES = [
  { key: 'food_beverage', label: 'Food & Beverage', icon: UtensilsCrossed, color: '#EF4444', desc: 'Bistro, Bar, Kitchen Voucher' },
  { key: 'merchandise', label: 'Merchandise', icon: ShoppingBag, color: '#F2F7FF', desc: 'Pro Shop & Club Gear' },
  { key: 'tournament_credit', label: 'Tournament Credit', icon: Ticket, color: '#F2F7FF', desc: 'Apply Toward Tournament Entry' },
  { key: 'cash_time', label: 'Cash Time', icon: Timer, color: '#F2F7FF', desc: 'Convert Comps To Table Time' },
];

export const QUICK_AMOUNTS = [5, 10, 15, 20, 25, 50, 75, 100];
export const LOG_PAGE_SIZE = 100;
export const LOG_MAX_ROWS = 500;

export const MEMBERSHIP_DURATIONS = [
  { key: '1', label: '1 Day', days: 1, priceField: 'price_daily', multiplier: 1 },
  { key: '7', label: '1 Week', days: 7, priceField: 'price_weekly', multiplier: 1 },
  { key: '30', label: '1 Month', days: 30, priceField: 'price_monthly', multiplier: 1 },
  { key: '90', label: '3 Months', days: 90, priceField: 'price_monthly', multiplier: 3 },
  { key: '180', label: '6 Months', days: 180, priceField: 'price_monthly', multiplier: 6 },
  { key: '365', label: '1 Year', days: 365, priceField: 'price_yearly', multiplier: 1 },
];

export const TIME_QUICKPICKS = [
  { key: '30', label: '30 Min', minutes: 30 },
  { key: '60', label: '1 Hour', minutes: 60 },
  { key: '120', label: '2 Hours', minutes: 120 },
  { key: '180', label: '3 Hours', minutes: 180 },
  { key: '240', label: '4 Hours', minutes: 240 },
  { key: '300', label: '5 Hours', minutes: 300 },
];

export const RATE_TYPE_OPTIONS = [
  { key: 'hourly', label: 'Hourly' },
  { key: 'session', label: 'Per Session' },
  { key: 'tournament', label: 'Tournament' },
];

export const HAPPY_HOUR_DAY_OPTIONS = [
  { day: 0, label: 'Sun' },
  { day: 1, label: 'Mon' },
  { day: 2, label: 'Tue' },
  { day: 3, label: 'Wed' },
  { day: 4, label: 'Thu' },
  { day: 5, label: 'Fri' },
  { day: 6, label: 'Sat' },
];

export const EXPIRY_DAY_PRESETS = [
  { days: 0, label: 'Never Expire' },
  { days: 90, label: '90 Days' },
  { days: 180, label: '180 Days' },
  { days: 365, label: '365 Days' },
];

export const EMPTY_RATE_FORM = {
  id: null,
  name: '',
  description: '',
  rate_type: 'hourly',
  comp_value: '2',
  unit_label: 'hr',
  game_types: 'NLH, PLO',
  min_stakes: '',
  weekday_multiplier: '1',
  weekend_multiplier: '1',
  happy_hour_multiplier: '1',
  vip_multiplier: '1',
  happy_hour_enabled: false,
  happy_hour_days: [1, 2, 3, 4, 5],
  happy_hour_start: '14:00',
  happy_hour_end: '18:00',
  extra_happy_hour_windows: [],
  extra_settings: {},
  is_active: true,
  is_default: false,
};

export const COMPS_HELP_STEPS = [
  {
    title: 'Dashboard',
    body: 'Awarded Today, This Week, All-Time Awarded And Total Redeemed Count Every Comp Log Entry, Not Just The Latest Few Thousand. Top Comp Balances Lists Who Holds The Most.',
  },
  {
    title: 'Issue Comp And Redeem',
    body: 'Issue Comp Adds To A Member Balance With A Manager PIN. Redeem Spends A Balance On A Voucher Or Table Time. Every Award And Redemption Lands In The Comp Log.',
  },
  {
    title: 'Hourly Rates',
    body: 'When A Seat Timer Or Dealer Session Ends, The Member Earns Under The One Active Hourly Rate That Fits The Table: Its Game Is In The Rate\'s Game Types (Or The Rate Has None), Its Stakes Are At Or Above Min Stakes, And The Session Is Long Enough. When Several Fit, The Highest Min Stakes Wins, Then A Rate Naming Games, Then The Default For Type, Then The Oldest. Earned = Hours × Comp Value × Multiplier.',
  },
  {
    title: 'Auto Rake-Back',
    body: 'The Room Auto Rake-Back Rate Is The Floor: A Session Earns Whichever Is Higher, The Matching Hourly Rate Or The Auto Rake-Back Rate, So A Rate Can Raise What A Player Earns But Never Lower It. With No Matching Rate, Rake-Back Pays Exactly As Before. A Session Is Paid Once, Never Both.',
  },
  {
    title: 'Per Session Rates',
    body: 'A Per Session Rate That Fits The Table Pays Its Comp Value Once For Each Finished Session, On Top Of The Hourly Award.',
  },
  {
    title: 'Multipliers',
    body: 'One Multiplier Applies, Never Several: The Largest Of The Weekday Or Weekend Multiplier (By The Room\'s Local Day The Session Started; Saturday And Sunday Are The Weekend), The VIP Multiplier (For Legacy VIP Or Earned VIP Members), And The Happy Hour Multiplier When The Session Overlaps A Configured Happy Hour Schedule Window In The Venue Timezone.',
  },
  {
    title: 'Tournament Rates',
    body: 'Active Tournament Comp Rates Pay Automatically Once Per Entry When A Club Member Registers For A Tournament, Using A Deterministic Idempotency Key So Re-Calls Never Double-Award.',
  },
  {
    title: 'Comp Liability And Inactivity Expiry',
    body: 'Dashboard Shows Total Unredeemed Comp Liability, Balances Expiring Within The Warning Window, And Balances Eligible For Expiry. Owners And Managers Can Set Inactivity Expiry Days, Send Deduplicated Expiry Warnings, Or Expire Inactive Balances Explicitly With Confirmation.',
  },
  {
    title: 'Why A Comp Was Paid',
    body: 'Every Automatic Award Names The Rate, Hours Or Entry, Value And Multiplier In The Comp Log And On The Member\'s Comp History, For Example: Hourly Rate: NLH 1/2 · 2 Hr × $1.50 × 2 Happy Hour.',
  },
];

export function extractError(json, fallback = 'Request Failed. Please Try Again.') {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) {
    return json.error.message.trim();
  }
  if (typeof json.message === 'string' && json.message.trim()) return json.message.trim();
  return fallback;
}

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function buildOverrideHeaders(authorizer) {
  const headers = { 'Content-Type': 'application/json' };
  if (authorizer && typeof authorizer === 'object' && authorizer.sig) {
    const serialized = JSON.stringify(authorizer);
    headers['x-staff-session'] = serialized;
    headers['x-staff-override'] = serialized;
  }
  return headers;
}

export function formatDurationMinutes(totalMins) {
  const m = Math.max(0, parseInt(totalMins, 10) || 0);
  const h = Math.floor(m / 60);
  const mins = m % 60;
  return h > 0 ? `${h}h${mins > 0 ? ` ${mins}m` : ''}` : `${mins}m`;
}
