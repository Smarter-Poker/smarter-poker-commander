/**
 * Commander Training Sandbox Mode, Migration Vendor Presets & Room Starter Blueprints
 *
 * Provides:
 *  1. Zero-risk Staff Training Sandbox Mode persisted in sessionStorage
 *     (`commander_sandbox_mode`) with a realistic mock poker room snapshot
 *     (6 tables, 12 players, 4 waitlist entries, 2 active floor calls, cage summary).
 *  2. 10-Minute Migration Wizard CSV vendor presets (`table_captain`, `bravo_poker`,
 *     `generic_csv`) and `applyVendorPresetMapping(headers, presetId)` for 1-click
 *     column mapping from PokerAtlas Table Captain and Bravo Poker Live exports.
 *  3. Room Starter Blueprints (`social_club_6`, `texas_club_18`, `casino_room_40`)
 *     for rapid club onboarding with preconfigured tables, stakes, billing & timers.
 */

export const SANDBOX_STORAGE_KEY = 'commander_sandbox_mode';
export const SANDBOX_MODE_EVENT = 'commander-sandbox-mode-change';

function getSessionStorageSafe() {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      return window.sessionStorage;
    }
  } catch {
    // storage disabled or private browsing restriction
  }
  return null;
}

export function isSandboxMode() {
  const storage = getSessionStorageSafe();
  if (!storage) return false;
  try {
    const val = storage.getItem(SANDBOX_STORAGE_KEY);
    return val === '1' || val === 'true';
  } catch {
    return false;
  }
}

export function setSandboxMode(enabled) {
  const next = Boolean(enabled);
  const storage = getSessionStorageSafe();
  if (storage) {
    try {
      if (next) {
        storage.setItem(SANDBOX_STORAGE_KEY, '1');
      } else {
        storage.removeItem(SANDBOX_STORAGE_KEY);
      }
    } catch {
      // ignore storage quota / privacy errors
    }
  }
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    try {
      const EventCtor = typeof CustomEvent === 'function' ? CustomEvent : null;
      if (EventCtor) {
        window.dispatchEvent(new EventCtor(SANDBOX_MODE_EVENT, { detail: { enabled: next } }));
      }
    } catch {
      // non-fatal event dispatch failure
    }
  }
  return next;
}

export function toggleSandboxMode() {
  return setSandboxMode(!isSandboxMode());
}

/**
 * Returns a fresh, realistic simulated poker room dataset for safe staff training
 * without touching live production tables, members, waitlists, or cage ledgers.
 */
export function getSandboxSnapshot() {
  const nowMs = Date.now();
  return {
    is_sandbox: true,
    generated_at: new Date(nowMs).toISOString(),
    venue: {
      id: 'sandbox-venue-001',
      name: 'Commander Training Poker Room',
      timezone: 'America/Chicago',
      mode: 'sandbox',
    },
    tables: [
      {
        id: 'sb-table-1',
        table_number: 1,
        table_name: 'Feature Table 1',
        game_type: 'NLH',
        stakes: '1/3',
        max_seats: 9,
        occupied_seats: 9,
        open_seats: 0,
        status: 'in_use',
        dealer_name: 'Elena Vargas',
      },
      {
        id: 'sb-table-2',
        table_number: 2,
        table_name: 'Main Floor 2',
        game_type: 'NLH',
        stakes: '1/3',
        max_seats: 9,
        occupied_seats: 8,
        open_seats: 1,
        status: 'in_use',
        dealer_name: 'Marcus Bell',
      },
      {
        id: 'sb-table-3',
        table_number: 3,
        table_name: 'Main Floor 3',
        game_type: 'NLH',
        stakes: '2/5',
        max_seats: 9,
        occupied_seats: 9,
        open_seats: 0,
        status: 'in_use',
        dealer_name: 'Devon Brooks',
      },
      {
        id: 'sb-table-4',
        table_number: 4,
        table_name: 'High Limit 4',
        game_type: 'NLH',
        stakes: '5/10',
        max_seats: 9,
        occupied_seats: 7,
        open_seats: 2,
        status: 'in_use',
        dealer_name: 'Priya Patel',
      },
      {
        id: 'sb-table-5',
        table_number: 5,
        table_name: 'Omaha Pit 5',
        game_type: 'PLO',
        stakes: '1/2',
        max_seats: 9,
        occupied_seats: 8,
        open_seats: 1,
        status: 'in_use',
        dealer_name: 'Carlos Mendez',
      },
      {
        id: 'sb-table-6',
        table_number: 6,
        table_name: 'Omaha Pit 6',
        game_type: 'PLO',
        stakes: '2/5',
        max_seats: 9,
        occupied_seats: 0,
        open_seats: 9,
        status: 'available',
        dealer_name: null,
      },
    ],
    players: [
      { id: 'sb-mem-01', first_name: 'Jordan', last_name: 'Taylor', member_number: 'TRN-1001', membership_tier: 'monthly', membership_status: 'active', phone: '555-201-0001', table_number: 1, seat_number: 1, time_balance_minutes: 185, comp_balance: 42.5, is_checked_in: true },
      { id: 'sb-mem-02', first_name: 'Morgan', last_name: 'Reed', member_number: 'TRN-1002', membership_tier: 'vip', membership_status: 'active', phone: '555-201-0002', table_number: 1, seat_number: 4, time_balance_minutes: 310, comp_balance: 95.0, is_checked_in: true },
      { id: 'sb-mem-03', first_name: 'Alex', last_name: 'Rivera', member_number: 'TRN-1003', membership_tier: 'daily', membership_status: 'active', phone: '555-201-0003', table_number: 2, seat_number: 2, time_balance_minutes: 45, comp_balance: 12.0, is_checked_in: true },
      { id: 'sb-mem-04', first_name: 'Casey', last_name: 'Nguyen', member_number: 'TRN-1004', membership_tier: 'yearly', membership_status: 'active', phone: '555-201-0004', table_number: 2, seat_number: 7, time_balance_minutes: 240, comp_balance: 64.25, is_checked_in: true },
      { id: 'sb-mem-05', first_name: 'Riley', last_name: 'Bennett', member_number: 'TRN-1005', membership_tier: 'monthly', membership_status: 'active', phone: '555-201-0005', table_number: 3, seat_number: 3, time_balance_minutes: 120, comp_balance: 28.0, is_checked_in: true },
      { id: 'sb-mem-06', first_name: 'Taylor', last_name: 'Hayes', member_number: 'TRN-1006', membership_tier: 'vip', membership_status: 'active', phone: '555-201-0006', table_number: 3, seat_number: 6, time_balance_minutes: 420, comp_balance: 150.0, is_checked_in: true },
      { id: 'sb-mem-07', first_name: 'Sam', last_name: 'Kowalski', member_number: 'TRN-1007', membership_tier: 'monthly', membership_status: 'active', phone: '555-201-0007', table_number: 4, seat_number: 1, time_balance_minutes: 90, comp_balance: 31.5, is_checked_in: true },
      { id: 'sb-mem-08', first_name: 'Jamie', last_name: 'Brooks', member_number: 'TRN-1008', membership_tier: 'yearly', membership_status: 'active', phone: '555-201-0008', table_number: 4, seat_number: 5, time_balance_minutes: 205, comp_balance: 52.0, is_checked_in: true },
      { id: 'sb-mem-09', first_name: 'Quinn', last_name: 'Foster', member_number: 'TRN-1009', membership_tier: 'daily', membership_status: 'active', phone: '555-201-0009', table_number: 5, seat_number: 2, time_balance_minutes: 60, comp_balance: 8.5, is_checked_in: true },
      { id: 'sb-mem-10', first_name: 'Avery', last_name: 'Morales', member_number: 'TRN-1010', membership_tier: 'monthly', membership_status: 'active', phone: '555-201-0010', table_number: 5, seat_number: 8, time_balance_minutes: 150, comp_balance: 19.75, is_checked_in: true },
      { id: 'sb-mem-11', first_name: 'Drew', last_name: 'Coleman', member_number: 'TRN-1011', membership_tier: 'monthly', membership_status: 'active', phone: '555-201-0011', table_number: null, seat_number: null, time_balance_minutes: 75, comp_balance: 14.0, is_checked_in: false },
      { id: 'sb-mem-12', first_name: 'Parker', last_name: 'Jenkins', member_number: 'TRN-1012', membership_tier: 'vip', membership_status: 'active', phone: '555-201-0012', table_number: null, seat_number: null, time_balance_minutes: 300, comp_balance: 88.0, is_checked_in: false },
    ],
    waitlist: [
      { id: 'sb-wl-1', player_name: 'Drew Coleman', game_type: 'NLH', stakes: '1/3', position: 1, status: 'called', wait_minutes: 14, phone: '555-201-0011', check_in_method: 'kiosk' },
      { id: 'sb-wl-2', player_name: 'Parker Jenkins', game_type: 'NLH', stakes: '2/5', position: 1, status: 'waiting', wait_minutes: 9, phone: '555-201-0012', check_in_method: 'sms' },
      { id: 'sb-wl-3', player_name: 'Skyler Ortiz', game_type: 'NLH', stakes: '1/3', position: 2, status: 'waiting', wait_minutes: 6, phone: '555-201-0013', check_in_method: 'walk_in' },
      { id: 'sb-wl-4', player_name: 'Dakota Price', game_type: 'PLO', stakes: '1/2', position: 1, status: 'waiting', wait_minutes: 4, phone: '555-201-0014', check_in_method: 'nfc' },
    ],
    floor_calls: [
      {
        id: 'sb-fc-1',
        table_number: 3,
        reason: 'chip_fill',
        priority: 'high',
        status: 'pending',
        description: 'Training Simulation — $2,000 Red & Green Chip Fill Requested',
        created_at: new Date(nowMs - 120_000).toISOString(),
      },
      {
        id: 'sb-fc-2',
        table_number: 4,
        reason: 'floor_assistance',
        priority: 'urgent',
        status: 'pending',
        description: 'Training Simulation — Floor Ruling Requested On River Action',
        created_at: new Date(nowMs - 45_000).toISOString(),
      },
    ],
    cage_summary: {
      opening_bank: 75000,
      total_buyins: 28400,
      total_cashouts: 19250,
      net_chip_flow: 9150,
      active_time_sessions: 41,
      comp_dollars_issued: 342.5,
      chip_fills_count: 6,
      credits_count: 2,
    },
  };
}

/**
 * 10-Minute Migration Wizard — CSV column header presets for switching from
 * PokerAtlas Table Captain, Bravo Poker Live, or a Standard Club CSV export.
 */
export const MIGRATION_VENDOR_PRESETS = {
  table_captain: {
    id: 'table_captain',
    label: 'PokerAtlas Table Captain CSV',
    shortLabel: 'Table Captain',
    description: 'Auto-Maps PokerAtlas Table Captain Player Roster & Membership Export Columns.',
    sampleHeaders: [
      'FirstName', 'LastName', 'MobilePhone', 'EmailAddress', 'MemberID',
      'MembershipType', 'AccountStatus', 'BirthDate', 'TimeBankMinutes', 'CompBalance', 'StaffNotes',
    ],
    headerMap: {
      firstname: 'first_name',
      playerfirstname: 'first_name',
      fname: 'first_name',
      lastname: 'last_name',
      playerlastname: 'last_name',
      lname: 'last_name',
      mobilephone: 'phone',
      phonenumber: 'phone',
      primaryphone: 'phone',
      cellphone: 'phone',
      phone: 'phone',
      emailaddress: 'email',
      email: 'email',
      memberid: 'member_number',
      playerid: 'member_number',
      clubcard: 'member_number',
      clubcardnumber: 'member_number',
      cardnumber: 'member_number',
      membernumber: 'member_number',
      membershiptype: 'membership_tier',
      membershiplevel: 'membership_tier',
      planname: 'membership_tier',
      membershiptier: 'membership_tier',
      accountstatus: 'membership_status',
      memberstatus: 'membership_status',
      membershipstatus: 'membership_status',
      status: 'membership_status',
      birthdate: 'date_of_birth',
      dateofbirth: 'date_of_birth',
      dob: 'date_of_birth',
      timebankminutes: 'time_balance_minutes',
      timebalance: 'time_balance_minutes',
      seattimeminutes: 'time_balance_minutes',
      compbalance: 'comp_balance',
      compdollars: 'comp_balance',
      rewardbalance: 'comp_balance',
      staffnotes: 'notes',
      playernotes: 'notes',
      notes: 'notes',
      comments: 'notes',
      streetaddress: 'address',
      address1: 'address',
      address: 'address',
      city: 'city',
      state: 'state',
      statecode: 'state',
      zip: 'zip',
      zipcode: 'zip',
      postalcode: 'zip',
    },
  },
  bravo_poker: {
    id: 'bravo_poker',
    label: 'Bravo Poker Live CSV',
    shortLabel: 'Bravo Poker',
    description: 'Auto-Maps Bravo Poker Live Patron Directory, Loyalty Card & Comp Export Columns.',
    sampleHeaders: [
      'PatronFirstName', 'PatronLastName', 'SMSPhone', 'PatronEmail', 'BravoID',
      'LoyaltyTier', 'PatronStatus', 'PatronDOB', 'TimeMinutes', 'CompAmt', 'PatronNotes',
    ],
    headerMap: {
      patronfirstname: 'first_name',
      firstname: 'first_name',
      first: 'first_name',
      patronlastname: 'last_name',
      lastname: 'last_name',
      last: 'last_name',
      smsphone: 'phone',
      telephone: 'phone',
      homephone: 'phone',
      mobile: 'phone',
      phone: 'phone',
      patronemail: 'email',
      emailaddr: 'email',
      email: 'email',
      bravoid: 'member_number',
      patronnumber: 'member_number',
      loyaltycard: 'member_number',
      playercard: 'member_number',
      cardid: 'member_number',
      membernumber: 'member_number',
      loyaltytier: 'membership_tier',
      playertier: 'membership_tier',
      clubtier: 'membership_tier',
      tier: 'membership_tier',
      patronstatus: 'membership_status',
      cardstatus: 'membership_status',
      activestatus: 'membership_status',
      status: 'membership_status',
      patrondob: 'date_of_birth',
      birthdate: 'date_of_birth',
      dob: 'date_of_birth',
      dateofbirth: 'date_of_birth',
      timeminutes: 'time_balance_minutes',
      seattime: 'time_balance_minutes',
      timebalance: 'time_balance_minutes',
      compamt: 'comp_balance',
      compdollars: 'comp_balance',
      comps: 'comp_balance',
      patronnotes: 'notes',
      floornotes: 'notes',
      remarks: 'notes',
      notes: 'notes',
      addr1: 'address',
      street: 'address',
      address: 'address',
      city: 'city',
      state: 'state',
      zip: 'zip',
      postal: 'zip',
    },
  },
  generic_csv: {
    id: 'generic_csv',
    label: 'Standard Club CSV',
    shortLabel: 'Standard CSV',
    description: 'Auto-Maps Generic Spreadsheet Exports With Standard Commander Member Column Headers.',
    sampleHeaders: [
      'First Name', 'Last Name', 'Phone', 'Email', 'Member Number',
      'Membership Tier', 'Membership Status', 'DOB', 'Time Balance', 'Comp Balance', 'Notes',
    ],
    headerMap: {
      firstname: 'first_name',
      fname: 'first_name',
      lastname: 'last_name',
      lname: 'last_name',
      phone: 'phone',
      mobile: 'phone',
      cell: 'phone',
      email: 'email',
      membernumber: 'member_number',
      memberno: 'member_number',
      memberid: 'member_number',
      cardnumber: 'member_number',
      membershiptier: 'membership_tier',
      tier: 'membership_tier',
      plan: 'membership_tier',
      membershipstatus: 'membership_status',
      status: 'membership_status',
      dob: 'date_of_birth',
      dateofbirth: 'date_of_birth',
      birthdate: 'date_of_birth',
      timebalance: 'time_balance_minutes',
      timebalanceminutes: 'time_balance_minutes',
      compbalance: 'comp_balance',
      notes: 'notes',
      address: 'address',
      streetaddress: 'address',
      city: 'city',
      state: 'state',
      zip: 'zip',
      zipcode: 'zip',
    },
  },
};

function normalizeHeaderKey(header) {
  return String(header || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function heuristicFallbackField(norm) {
  if (!norm) return '';
  if (norm.includes('first') || norm === 'fname') return 'first_name';
  if (norm.includes('last') || norm === 'lname') return 'last_name';
  if (norm.includes('phone') || norm.includes('mobile') || norm.includes('cell')) return 'phone';
  if (norm.includes('email') || norm.includes('mail')) return 'email';
  if ((norm.includes('member') && (norm.includes('num') || norm.includes('id'))) || norm === 'cardnumber' || norm === 'bravoid' || norm === 'patronnumber') return 'member_number';
  if (norm.includes('status')) return 'membership_status';
  if (norm.includes('tier') || norm.includes('level') || norm.includes('plan')) return 'membership_tier';
  if (norm.includes('dob') || norm.includes('birth')) return 'date_of_birth';
  if (norm.includes('time') || norm.includes('minute')) return 'time_balance_minutes';
  if (norm.includes('comp')) return 'comp_balance';
  if (norm.includes('note') || norm.includes('comment') || norm.includes('remark')) return 'notes';
  if (norm.includes('addr') || norm.includes('street')) return 'address';
  if (norm.includes('city')) return 'city';
  if (norm.includes('state') || norm.includes('province')) return 'state';
  if (norm.includes('zip') || norm.includes('postal')) return 'zip';
  return '';
}

/**
 * Maps an array of CSV header strings to Commander member field keys using the
 * requested migration vendor preset (`table_captain`, `bravo_poker`, or `generic_csv`).
 */
export function applyVendorPresetMapping(headers = [], presetId = 'generic_csv') {
  const preset = MIGRATION_VENDOR_PRESETS[presetId] || MIGRATION_VENDOR_PRESETS.generic_csv;
  const vendorMap = preset?.headerMap || {};
  const result = {};
  const claimed = new Set();

  if (!Array.isArray(headers)) return result;

  headers.forEach((header, idx) => {
    const norm = normalizeHeaderKey(header);
    const direct = vendorMap[norm];
    const target = direct || heuristicFallbackField(norm);
    if (target && !claimed.has(target)) {
      result[idx] = target;
      claimed.add(target);
    }
  });

  return result;
}

/**
 * 1-Click Room Starter Blueprints for fast venue onboarding.
 */
export const ROOM_STARTER_BLUEPRINTS = {
  social_club_6: {
    id: 'social_club_6',
    title: 'Small Social Club — 6 Tables',
    shortTitle: 'Small Social Club',
    subtitle: 'Boutique Card Room With Fast Hourly Seat Time',
    tableCount: 6,
    tableCountRange: '6-10',
    defaultGames: ['1/2 NLH', '1/3 NLH', '1/2 PLO'],
    billingModel: 'hourly_time',
    billingLabel: '$12/Hr Time Billing',
    hourlyRateUsd: 12,
    callTimeoutMinutes: 10,
    highlights: [
      '6 Configured Cash & Tournament Tables',
      'Default Games: 1/2 NLH, 1/3 NLH, 1/2 PLO',
      '$12/Hr Seat Time Billing & 10-Min Call Timer',
    ],
  },
  texas_club_18: {
    id: 'texas_club_18',
    title: 'Texas Poker Club — 18 Tables',
    shortTitle: 'Texas Poker Club',
    subtitle: 'High-Volume Membership Club With Multi-Stakes Action',
    tableCount: 18,
    tableCountRange: '11-20',
    defaultGames: ['1/3 NLH', '2/5 NLH', '5/10 NLH', '1/2 PLO', '2/5 PLO'],
    billingModel: 'membership_plus_time',
    billingLabel: 'Membership + $13/Hr Time',
    hourlyRateUsd: 13,
    callTimeoutMinutes: 10,
    highlights: [
      '18 Multi-Game Cash & Daily MTT Tables',
      'Default Games: 1/3–5/10 NLH & 1/2–2/5 PLO',
      'Membership + $13/Hr Time & 10-Min SMS Call Timer',
    ],
  },
  casino_room_40: {
    id: 'casino_room_40',
    title: 'Casino Card Room — 40 Tables',
    shortTitle: 'Casino Card Room',
    subtitle: 'Enterprise Multi-Pit Floor With Rake & Comp Accrual',
    tableCount: 40,
    tableCountRange: '21-40',
    defaultGames: ['1/3 NLH', '2/5 NLH', '5/10 NLH', '10/25 NLH', '1/2 PLO', '5/5 PLO', '4/8 Limit'],
    billingModel: 'rake_and_comps',
    billingLabel: 'Rake Drop + Automated Comps',
    hourlyRateUsd: 0,
    callTimeoutMinutes: 5,
    highlights: [
      '40 Multi-Pit Tables With Brush & Runner Routing',
      'Full NLH, PLO & Limit Mix Game Board',
      'Rake Drop + Comp Accrual & 5-Min Call Timer',
    ],
  },
};

export default {
  SANDBOX_STORAGE_KEY,
  SANDBOX_MODE_EVENT,
  isSandboxMode,
  setSandboxMode,
  toggleSandboxMode,
  getSandboxSnapshot,
  MIGRATION_VENDOR_PRESETS,
  applyVendorPresetMapping,
  ROOM_STARTER_BLUEPRINTS,
};
