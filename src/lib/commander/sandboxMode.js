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
  poker_atlas: {
    id: 'poker_atlas',
    label: 'PokerAtlas CSV',
    shortLabel: 'PokerAtlas',
    description: 'Auto-Maps PokerAtlas Player, Membership And Rewards Points Export Columns.',
    sampleHeaders: [
      'First Name', 'Last Name', 'Phone Number', 'Email', 'Player ID', 'Membership',
      'Membership Status', 'Membership Expiration', 'Points Balance', 'Date Of Birth', 'Notes',
    ],
    headerMap: {
      firstname: 'first_name',
      playerfirstname: 'first_name',
      lastname: 'last_name',
      playerlastname: 'last_name',
      phonenumber: 'phone',
      phone: 'phone',
      mobilephone: 'phone',
      email: 'email',
      emailaddress: 'email',
      playerid: 'member_number',
      pokeratlasid: 'member_number',
      atlasid: 'member_number',
      membernumber: 'member_number',
      membership: 'membership_tier',
      membershiplevel: 'membership_tier',
      membershiptype: 'membership_tier',
      membershipstatus: 'membership_status',
      playerstatus: 'membership_status',
      status: 'membership_status',
      membershipexpiration: 'membership_expires',
      membershipexpires: 'membership_expires',
      expirationdate: 'membership_expires',
      expires: 'membership_expires',
      pointsbalance: 'starting_reward_points',
      rewardspoints: 'starting_reward_points',
      rewardpoints: 'starting_reward_points',
      loyaltypoints: 'starting_reward_points',
      points: 'starting_reward_points',
      dateofbirth: 'date_of_birth',
      birthdate: 'date_of_birth',
      dob: 'date_of_birth',
      notes: 'notes',
      city: 'city',
      state: 'state',
      zip: 'zip',
      zipcode: 'zip',
    },
  },
  table_captain: {
    id: 'table_captain',
    label: 'TableCaptain CSV',
    shortLabel: 'TableCaptain',
    description: 'Auto-Maps TableCaptain Player Roster, Membership And Points Export Columns.',
    sampleHeaders: [
      'FirstName', 'LastName', 'MobilePhone', 'EmailAddress', 'MemberID',
      'MembershipType', 'AccountStatus', 'MembershipExpires', 'PointsBalance', 'BirthDate', 'TimeBankMinutes', 'CompBalance', 'StaffNotes',
    ],
    headerMap: {
      membershipexpires: 'membership_expires',
      membershipexpiration: 'membership_expires',
      expirationdate: 'membership_expires',
      renewaldate: 'membership_expires',
      pointsbalance: 'starting_reward_points',
      playerpoints: 'starting_reward_points',
      rewardpoints: 'starting_reward_points',
      loyaltypoints: 'starting_reward_points',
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
    description: 'Auto-Maps Bravo Poker Live Patron Directory, Loyalty Card, Points & Comp Export Columns.',
    sampleHeaders: [
      'PatronFirstName', 'PatronLastName', 'SMSPhone', 'PatronEmail', 'BravoID',
      'LoyaltyTier', 'PatronStatus', 'CardExpires', 'LoyaltyPoints', 'PatronDOB', 'TimeMinutes', 'CompAmt', 'PatronNotes',
    ],
    headerMap: {
      cardexpires: 'membership_expires',
      cardexpiration: 'membership_expires',
      expirationdate: 'membership_expires',
      loyaltyexpires: 'membership_expires',
      loyaltypoints: 'starting_reward_points',
      pointbalance: 'starting_reward_points',
      pointsbalance: 'starting_reward_points',
      bravopoints: 'starting_reward_points',
      patronpoints: 'starting_reward_points',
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
      fullname: 'full_name',
      playername: 'full_name',
      membername: 'full_name',
      name: 'full_name',
      phone: 'phone',
      phonenumber: 'phone',
      mobile: 'phone',
      cell: 'phone',
      email: 'email',
      emailaddress: 'email',
      membernumber: 'member_number',
      memberno: 'member_number',
      memberid: 'member_number',
      cardnumber: 'member_number',
      membershiptier: 'membership_tier',
      tier: 'membership_tier',
      plan: 'membership_tier',
      membershipstatus: 'membership_status',
      accountstatus: 'membership_status',
      status: 'membership_status',
      dob: 'date_of_birth',
      dateofbirth: 'date_of_birth',
      birthdate: 'date_of_birth',
      idtype: 'id_type',
      documenttype: 'id_type',
      idnumber: 'id_number',
      driverslicense: 'id_number',
      licensenumber: 'id_number',
      dlnumber: 'id_number',
      idstate: 'id_state',
      issuingstate: 'id_state',
      dlstate: 'id_state',
      idexpiry: 'id_expiry',
      idexpiration: 'id_expiry',
      licenseexpiry: 'id_expiry',
      dlexpiry: 'id_expiry',
      timebalance: 'time_balance_minutes',
      timebalanceminutes: 'time_balance_minutes',
      compbalance: 'comp_balance',
      membershipexpires: 'membership_expires',
      expirationdate: 'membership_expires',
      startingrewardpoints: 'starting_reward_points',
      rewardpoints: 'starting_reward_points',
      notes: 'notes',
      address: 'address',
      streetaddress: 'address',
      city: 'city',
      state: 'state',
      zip: 'zip',
      zipcode: 'zip',
    },
  },
  casino_track: {
    id: 'casino_track',
    label: 'CasinoTrack CSV',
    shortLabel: 'CasinoTrack',
    description: 'Auto-Maps CasinoTrack Patron Accounts, Comp Points, Bans And Self-Exclusion Exports.',
    sampleHeaders: [
      'CT_Card_ID', 'Patron_First_Name', 'Patron_Last_Name', 'Patron_Phone', 'Patron_Email', 'CT_Tier_Code',
      'Account_Status', 'Track_Comp_Pts', 'Self_Excl_Flag', 'DOB', 'Notes',
    ],
    headerMap: {
      ctcardid: 'member_number',
      casinotrackid: 'member_number',
      ctaccountid: 'member_number',
      cageaccountno: 'member_number',
      cardnumber: 'member_number',
      membernumber: 'member_number',
      firstname: 'first_name',
      patronfirstname: 'first_name',
      lastname: 'last_name',
      patronlastname: 'last_name',
      fullname: 'full_name',
      patronname: 'full_name',
      patronphone: 'phone',
      phone: 'phone',
      phonenumber: 'phone',
      mobile: 'phone',
      patronemail: 'email',
      email: 'email',
      emailaddress: 'email',
      cttiercode: 'membership_tier',
      tiercode: 'membership_tier',
      tier: 'membership_tier',
      accountstatus: 'membership_status',
      selfexclflag: 'membership_status',
      bancode: 'membership_status',
      status: 'membership_status',
      trackcomppts: 'comp_balance',
      compbalance: 'comp_balance',
      compdollars: 'comp_balance',
      loyaltypoints: 'starting_reward_points',
      pointsbalance: 'starting_reward_points',
      dob: 'date_of_birth',
      dateofbirth: 'date_of_birth',
      birthdate: 'date_of_birth',
      idtype: 'id_type',
      idnumber: 'id_number',
      idstate: 'id_state',
      idexpiry: 'id_expiry',
      notes: 'notes',
      comments: 'notes',
      address: 'address',
      city: 'city',
      state: 'state',
      zip: 'zip',
    },
  },
  home_charity_roster: {
    id: 'home_charity_roster',
    label: 'Home Game & Charity CSV',
    shortLabel: 'Home / Charity',
    description: 'Auto-Maps Home Game, Charity Night, Eventbrite And Google Sheets Player Lists.',
    sampleHeaders: [
      'Player Name', 'First Name', 'Last Name', 'Phone', 'Email', 'Member Number', 'Notes',
    ],
    headerMap: {
      playername: 'full_name',
      fullname: 'full_name',
      guestname: 'full_name',
      attendee: 'full_name',
      attendeename: 'full_name',
      displayname: 'full_name',
      name: 'full_name',
      firstname: 'first_name',
      fname: 'first_name',
      lastname: 'last_name',
      lname: 'last_name',
      phone: 'phone',
      phonenumber: 'phone',
      cell: 'phone',
      cellphone: 'phone',
      mobile: 'phone',
      mobilephone: 'phone',
      email: 'email',
      emailaddress: 'email',
      membernumber: 'member_number',
      badgeid: 'member_number',
      ticketnumber: 'member_number',
      playernumber: 'member_number',
      dob: 'date_of_birth',
      dateofbirth: 'date_of_birth',
      status: 'membership_status',
      notes: 'notes',
      rsvpnotes: 'notes',
      hostnotes: 'notes',
      comments: 'notes',
      city: 'city',
      state: 'state',
      zip: 'zip',
    },
  },
  commander_native: {
    id: 'commander_native',
    label: 'Club Commander Export',
    shortLabel: 'Commander',
    description: 'Re-Imports A Members Export From This Or A Sister Club With Every Column Mapped.',
    // Must equal COMMANDER_EXPORT_COLUMNS in memberImportClient.js (law-tested;
    // kept literal so this shared module does not pull the export code into every page).
    sampleHeaders: [
      'Member Number',
      'First Name',
      'Last Name',
      'Phone',
      'Email',
      'Tier',
      'Account Status',
      'Membership Expires',
      'Member Type',
      'Preferred Language',
      'Time Balance (Minutes)',
      'Comp Balance',
      'Total Visits',
      'Total Hours Played',
      'Last Visit',
      'Lifetime Comps Earned',
      'Lifetime Comps Redeemed',
      'Payment Hold',
      'Payment Hold Reason',
      'DOB',
      'Household Primary',
      'Referred By',
      'Street Address',
      'City',
      'State',
      'ZIP',
      'Notes',
      'Earned Tier',
      'Reward Points',
    ],
    headerMap: {
      membernumber: 'member_number',
      firstname: 'first_name',
      lastname: 'last_name',
      phone: 'phone',
      email: 'email',
      tier: 'membership_tier',
      accountstatus: 'membership_status',
      membershipexpires: 'membership_expires',
      membertype: 'member_type',
      preferredlanguage: 'preferred_locale',
      timebalanceminutes: 'time_balance_minutes',
      compbalance: 'comp_balance',
      totalvisits: 'total_visits',
      totalhoursplayed: 'total_hours_played',
      lastvisit: 'last_visit',
      lifetimecompsearned: 'comp_lifetime_earned',
      lifetimecompsredeemed: 'comp_lifetime_redeemed',
      paymenthold: 'payment_hold',
      paymentholdreason: 'payment_hold_reason',
      dob: 'date_of_birth',
      householdprimary: 'household_primary',
      referredby: 'referred_by',
      streetaddress: 'address',
      city: 'city',
      state: 'state',
      zip: 'zip',
      notes: 'notes',
      rewardpoints: 'starting_reward_points',
    },
  },
  idscan_net: {
    id: 'idscan_net',
    label: 'IDScan.net / VeriScan',
    shortLabel: 'IDScan.net',
    description: 'Auto-Maps IDScan.net And VeriScan ID Scanner Visitor Export Columns.',
    sampleHeaders: [
      'FirstName', 'LastName', 'DOB', 'DocumentNumber', 'DocumentType',
      'Jurisdiction', 'ExpirationDate', 'Address', 'City', 'PostalCode',
      'Phone', 'Email', 'ScanDate',
    ],
    headerMap: {
      firstname: 'first_name',
      lastname: 'last_name',
      dob: 'date_of_birth',
      birthdate: 'date_of_birth',
      dateofbirth: 'date_of_birth',
      idnumber: 'id_number',
      documentnumber: 'id_number',
      licensenumber: 'id_number',
      idtype: 'id_type',
      documenttype: 'id_type',
      issuingstate: 'id_state',
      jurisdiction: 'id_state',
      state: 'id_state',
      expirationdate: 'id_expiry',
      expdate: 'id_expiry',
      idexpiry: 'id_expiry',
      address: 'address',
      street: 'address',
      city: 'city',
      postalcode: 'zip',
      zip: 'zip',
      phone: 'phone',
      email: 'email',
      scandate: 'last_visit',
      lastvisit: 'last_visit',
    },
  },
  patron_scan: {
    id: 'patron_scan',
    label: 'PatronScan',
    shortLabel: 'PatronScan',
    description: 'Auto-Maps PatronScan ID Scanner Guest, Expiry And Banned List Export Columns.',
    sampleHeaders: [
      'First Name', 'Last Name', 'Date Of Birth', 'Doc Number', 'ID Type',
      'Province', 'Expiry Date', 'Banned', 'Notes', 'Phone', 'Email',
      'Address', 'City', 'Postal Code',
    ],
    headerMap: {
      firstname: 'first_name',
      lastname: 'last_name',
      dateofbirth: 'date_of_birth',
      dob: 'date_of_birth',
      idnumber: 'id_number',
      docnumber: 'id_number',
      idtype: 'id_type',
      state: 'id_state',
      province: 'id_state',
      idexpiry: 'id_expiry',
      expirydate: 'id_expiry',
      banned: 'membership_status',
      flagged: 'membership_status',
      status: 'membership_status',
      notes: 'notes',
      comments: 'notes',
      phone: 'phone',
      email: 'email',
      address: 'address',
      city: 'city',
      postalcode: 'zip',
      zip: 'zip',
    },
  },
};

function normalizeHeaderKey(header) {
  return String(header || '').replace(/[\u200B-\u200D\uFEFF]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function heuristicFallbackField(norm) {
  if (!norm) return '';
  // 'Last Visit' / 'First Visit' are not names (wave 2, 2026-12-28).
  if (/^(lastvisit|lastvisitdate|lastseen|lastplayed|lastactivity|lastcheckin)$/.test(norm)) return 'last_visit';
  if (norm.includes('firstname') || norm === 'first' || norm === 'fname' || norm === 'givenname') return 'first_name';
  if (norm.includes('lastname') || norm === 'last' || norm === 'lname' || norm === 'surname' || norm === 'familyname') return 'last_name';
  if (norm === 'fullname' || norm === 'playername' || norm === 'patronname' || norm === 'membername' || norm === 'displayname' || norm === 'guestname' || norm === 'name') return 'full_name';
  if (norm.includes('phone') || norm.includes('mobile') || norm.includes('cell')) return 'phone';
  if (norm.includes('email') || norm.includes('mail')) return 'email';
  if ((norm.includes('member') && (norm.includes('num') || norm.includes('id'))) || norm === 'cardnumber' || norm === 'bravoid' || norm === 'patronnumber' || norm === 'casinotrackid' || norm === 'ctcardid' || norm === 'ctaccountid') return 'member_number';
  if (/^(membership|member|plan)(expires|expiry|expiration)(date)?$/.test(norm)) return 'membership_expires';
  if (norm === 'idtype' || norm === 'documenttype') return 'id_type';
  if (norm === 'idnumber' || norm === 'driverslicense' || norm === 'licensenumber' || norm === 'dlnumber') return 'id_number';
  if (norm === 'idstate' || norm === 'issuingstate' || norm === 'dlstate') return 'id_state';
  if (norm === 'idexpiry' || norm === 'idexpiration' || norm === 'licenseexpiry' || norm === 'dlexpiry') return 'id_expiry';
  if (/^(membertype|playertype|patrontype|accounttype)$/.test(norm)) return 'member_type';
  if (/^(preferredlanguage|language|locale|lang|idioma)$/.test(norm)) return 'preferred_locale';
  if (/^(totalvisits|visits|visitcount|numberofvisits|checkins)$/.test(norm)) return 'total_visits';
  if (/^(totalhoursplayed|hoursplayed|totalhours|playhours|ratedhours)$/.test(norm)) return 'total_hours_played';
  if (/^(lifetimecompsearned|compsearned|lifetimecomps|totalcompsearned)$/.test(norm)) return 'comp_lifetime_earned';
  if (/^(lifetimecompsredeemed|compsredeemed|totalcompsredeemed)$/.test(norm)) return 'comp_lifetime_redeemed';
  if (/^(paymenthold|cagehold|nsf|nsfflag|markerhold|creditstop)$/.test(norm)) return 'payment_hold';
  if (/^(paymentholdreason|holdreason|nsfreason)$/.test(norm)) return 'payment_hold_reason';
  if (/^(waiversigned|waiversigneddate|waiverdate|waiversignedat)$/.test(norm)) return 'waiver_signed_date';
  if (/^(waiverversion)$/.test(norm)) return 'waiver_version';
  if (/^(householdprimary|household|familyprimary|primarymember|householdhead)$/.test(norm)) return 'household_primary';
  if (/^(referredby|referral|referrer|referredbymember)$/.test(norm)) return 'referred_by';
  if (/^(legacycardcode|cardbarcode|barcode|qrcode|cardcode|magstripe|swipecode|legacycard)$/.test(norm)) return 'legacy_card_code';
  if (norm.includes('status') || norm === 'selfexclflag' || norm === 'bancode') return 'membership_status';
  if (norm.includes('tier') || norm.includes('level') || norm.includes('plan')) return 'membership_tier';
  if (norm.includes('dob') || norm.includes('birth')) return 'date_of_birth';
  if (norm.includes('time') || norm.includes('minute')) return 'time_balance_minutes';
  if (norm.includes('comp')) return 'comp_balance';
  if (norm.includes('rewardpoint') || norm.includes('loyaltypoint') || norm.includes('startingpoint') || norm === 'points' || norm === 'rewardpts') return 'starting_reward_points';
  if (norm.includes('note') || norm.includes('comment') || norm.includes('remark')) return 'notes';
  if (norm.includes('addr') || norm.includes('street')) return 'address';
  if (norm.includes('city')) return 'city';
  if (norm.includes('state') || norm.includes('province')) return 'state';
  if (norm.includes('zip') || norm.includes('postal')) return 'zip';
  return '';
}

const ID_SCANNER_DISTINCTIVE_HEADERS = {
  idscan_net: new Set([
    'documentnumber', 'documenttype', 'jurisdiction', 'issuingstate',
    'expdate', 'scandate', 'idnumber', 'idtype', 'idexpiry', 'licensenumber',
  ]),
  patron_scan: new Set([
    'docnumber', 'idnumber', 'idtype', 'idexpiry', 'expirydate',
    'banned', 'flagged', 'province',
  ]),
};

/**
 * Picks the competitor preset whose own column names match the most headers
 * (at least three), so a PokerAtlas, Bravo, TableCaptain, CasinoTrack,
 * IDScan.net or PatronScan export maps itself on upload. Returns null when
 * no preset is a clear match.
 */
export function detectVendorPreset(headers = []) {
  if (!Array.isArray(headers) || headers.length === 0) return null;
  const norms = headers.map(normalizeHeaderKey);
  let best = null;
  let bestScore = 0;
  for (const preset of Object.values(MIGRATION_VENDOR_PRESETS)) {
    if (preset.id === 'generic_csv' || preset.id === 'home_charity_roster') continue;
    const distinctive = ID_SCANNER_DISTINCTIVE_HEADERS[preset.id];
    if (distinctive) {
      let distinctiveHits = 0;
      for (const h of norms) {
        if (distinctive.has(h)) distinctiveHits += 1;
      }
      if (distinctiveHits < 2) continue;
    }
    const sampleKeys = new Set(preset.sampleHeaders.map(normalizeHeaderKey));
    // The Commander export shares plain headers (First Name, Phone) with every
    // roster, so only its own columns count toward recognising it.
    const genericKeys = preset.id === 'commander_native'
      ? new Set([...MIGRATION_VENDOR_PRESETS.generic_csv.sampleHeaders.map(normalizeHeaderKey), ...Object.keys(MIGRATION_VENDOR_PRESETS.generic_csv.headerMap)])
      : null;
    // A header in the vendor's own sample counts double; a shared alias once.
    const score = norms.reduce((n, h) => {
      if (genericKeys && genericKeys.has(h)) return n;
      return n + (sampleKeys.has(h) ? 2 : preset.headerMap[h] ? 1 : 0);
    }, 0);
    if (score > bestScore) { best = preset.id; bestScore = score; }
  }
  return bestScore >= 6 ? best : null;
}

/**
 * Maps an array of CSV header strings to Commander member field keys using the
 * requested migration vendor preset (`poker_atlas`, `table_captain`, `bravo_poker`, or `generic_csv`).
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

/**
 * 4 Guided Sandbox Staff Certification Drills for zero-risk floor, cage,
 * tournament director, and promotional operations training.
 */
export const CERTIFICATION_DRILLS = Object.freeze([
  Object.freeze({
    id: 'drill_waitlist_rush',
    title: 'Friday Rush Waitlist & Table-Change Drill',
    role: 'Brush / Floor',
    estimatedMinutes: 5,
    routeHint: '/commander/waitlist/desk',
    description: 'Master Peak-Hour Waitlist Flow, SMS Call-Ins, Table-Change Priority, And Must-Move Conversions.',
    steps: Object.freeze([
      Object.freeze({
        id: 'add_walk_in',
        label: 'Add Walk-In',
        instruction: 'Register A New Walk-In Player Onto The 1/3 NLH Waitlist With Phone Verification.',
      }),
      Object.freeze({
        id: 'text_call_in',
        label: 'Text Call-In',
        instruction: 'Send An SMS Seat-Ready Call-In Alert And Start The 10-Minute Hold Countdown.',
      }),
      Object.freeze({
        id: 'seat_table_change_priority',
        label: 'Seat Table-Change Priority',
        instruction: 'Assign An Open Main-Game Seat To The Top Table-Change Request Before Standard Waitlist.',
      }),
      Object.freeze({
        id: 'convert_must_move',
        label: 'Convert Must-Move',
        instruction: 'Promote A Feeder Table Player To The Main Game Using The Must-Move Queue.',
      }),
      Object.freeze({
        id: 'clear_no_show',
        label: 'Clear No-Show',
        instruction: 'Expire An Unanswered Call-In Past Timeout And Advance The Next Waiting Player.',
      }),
    ]),
  }),
  Object.freeze({
    id: 'drill_cage_close',
    title: 'Cage Buy-In, Fill & Blind Close-Day Drill',
    role: 'Cashier / Manager',
    estimatedMinutes: 6,
    routeHint: '/commander/cashier',
    description: 'Execute Compliant Chip Buy-Ins, Dual-Signoff Table Fills, Blind Drawer Counts, And Close-Day Sealing.',
    steps: Object.freeze([
      Object.freeze({
        id: 'process_chip_buyin',
        label: 'Process Chip Buy-In',
        instruction: 'Record A Player Chip Buy-In At The Cage And Verify Title 31 Aggregation.',
      }),
      Object.freeze({
        id: 'dispatch_dual_signoff_fill',
        label: 'Dispatch $1,500 Dual-Signoff Fill',
        instruction: 'Issue A $1,500 Chip Fill With Dual Cashier And Floor Manager Approval.',
      }),
      Object.freeze({
        id: 'run_blind_drawer_count',
        label: 'Run Blind Drawer Count',
        instruction: 'Enter Ending Denomination Counts Without Revealing Expected Totals First.',
      }),
      Object.freeze({
        id: 'resolve_variance_cosign',
        label: 'Resolve Variance Co-Sign',
        instruction: 'Document Any Drawer Variance Reason And Capture Supervisor Co-Sign PIN.',
      }),
      Object.freeze({
        id: 'seal_close_day',
        label: 'Seal Close-Day',
        instruction: 'Finalize The Daily Cage Ledger And Generate The Balanced Close-Day Summary.',
      }),
    ]),
  }),
  Object.freeze({
    id: 'drill_tournament_bubble',
    title: 'Tournament Bubble, H4H & ICM Deal Drill',
    role: 'Tournament Director',
    estimatedMinutes: 6,
    routeHint: '/commander/tournaments',
    description: 'Run Late-Stage Multi-Table Tournament Operations From Overlay Checks Through W-2G Tax Packets.',
    steps: Object.freeze([
      Object.freeze({
        id: 'check_guarantee_overlay_radar',
        label: 'Check Guarantee Overlay Radar',
        instruction: 'Inspect Live Entries Against The Guaranteed Prize Pool To Confirm Overlay Exposure.',
      }),
      Object.freeze({
        id: 'trigger_hand_for_hand',
        label: 'Trigger Hand-For-Hand',
        instruction: 'Activate Synchronized Hand-For-Hand Mode One Elimination Before The Money Bubble.',
      }),
      Object.freeze({
        id: 'mark_all_tables_complete',
        label: 'Mark All Tables Complete',
        instruction: 'Confirm Every Active Table Has Finished The Current Hand Before Dealing The Next.',
      }),
      Object.freeze({
        id: 'run_icm_chop_calculator',
        label: 'Run ICM Chop Calculator',
        instruction: 'Calculate Fair Independent Chip Model Payout Splits For Remaining Final-Table Players.',
      }),
      Object.freeze({
        id: 'export_w2g_tax_packet',
        label: 'Export W-2G Tax Packet',
        instruction: 'Generate The Compliant IRS W-2G Payout Packet For Net Winnings Above Threshold.',
      }),
    ]),
  }),
  Object.freeze({
    id: 'drill_high_hand_tv',
    title: 'High-Hand Verification & TV Takeover Drill',
    role: 'Floor / Promotions',
    estimatedMinutes: 4,
    routeHint: '/commander/high-hands',
    description: 'Verify Qualifying High Hands, Broadcast Instant Room-Wide TV Takeovers, And Print Payout Vouchers.',
    steps: Object.freeze([
      Object.freeze({
        id: 'pick_five_card_hand',
        label: 'Pick 5-Card Hand',
        instruction: 'Select The Player Hole Cards And Board Cards In The 5-Card High-Hand Picker.',
      }),
      Object.freeze({
        id: 'verify_qualification',
        label: 'Verify Qualification',
        instruction: 'Confirm Both Hole Cards Play, Minimum Pot Size, And Active Promotion Window.',
      }),
      Object.freeze({
        id: 'trigger_tv_takeover',
        label: 'Trigger 1-Tap TV Takeover',
        instruction: 'Broadcast The Verified High-Hand Winner Alert Across All Wall Displays.',
      }),
      Object.freeze({
        id: 'print_thermal_voucher',
        label: 'Print Thermal Voucher',
        instruction: 'Print The High-Hand Payout Receipt Via Direct ESC/POS Thermal Printer.',
      }),
    ]),
  }),
]);

export const SCANNER_CERTIFICATION_DRILL = Object.freeze({
  id: 'scanner_certification',
  title: 'QR & Socket Mobile S740 Scanner Drill',
  role: 'Front Desk / Cage / Floor',
  estimatedMinutes: 3,
  description: 'Practice Member Check-In, VIP Chime, Banned/Self-Exclusion Hard-Stop, And Seat-Plaque Scans In Zero-Risk Sandbox Mode.',
  steps: Object.freeze([
    Object.freeze({
      id: 'scan_active_member',
      label: 'Scan Active Member Card',
      instruction: 'Scan CMD-SANDBOX-ACTIVE (Jordan Taylor) To Confirm Green Flash & Chime.',
    }),
    Object.freeze({
      id: 'scan_vip_member',
      label: 'Scan VIP Member Card',
      instruction: 'Scan CMD-SANDBOX-VIP (Morgan Reed) To Verify VIP Arpeggio & High Comp Balance.',
    }),
    Object.freeze({
      id: 'scan_blocked_exclusion',
      label: 'Trigger Compliance Hard-Stop',
      instruction: 'Scan CMD-SANDBOX-EXCLUDED To Confirm Non-Dismissible Red Hard-Stop Modal.',
    }),
    Object.freeze({
      id: 'scan_seat_plaque',
      label: 'Verify Seat Plaque Scan',
      instruction: 'Scan SEAT-1-4-6 To Verify 2-Scan Table Move Recognition.',
    }),
  ]),
});

/**
 * Deterministic synthetic fixtures for Staff Training / Sandbox Scan Mode.
 * Zero live API or DB writes ever occur when `isSandboxMode()` is active.
 */
export const SANDBOX_SCAN_FIXTURES = Object.freeze({
  'CMD-SANDBOX-ACTIVE': Object.freeze({
    outcome: 'ok',
    tone: 'success',
    member: {
      id: 'sb-mem-01',
      first_name: 'Jordan',
      last_name: 'Taylor',
      member_number: 'TRN-1001',
      qr_code: 'CMD-SANDBOX-ACTIVE',
      membership_tier: 'monthly',
      membership_status: 'active',
      time_balance_minutes: 185,
      comp_balance: 42.5,
      id_expiry: '2030-06-01',
    },
    label: 'Sandbox Active Member',
  }),
  'CMD-SANDBOX-VIP': Object.freeze({
    outcome: 'ok',
    tone: 'vip',
    member: {
      id: 'sb-mem-02',
      first_name: 'Morgan',
      last_name: 'Reed',
      member_number: 'TRN-1002',
      qr_code: 'CMD-SANDBOX-VIP',
      membership_tier: 'vip',
      membership_status: 'active',
      time_balance_minutes: 420,
      comp_balance: 195.0,
      id_expiry: '2031-01-15',
    },
    label: 'Sandbox VIP Member',
  }),
  'CMD-SANDBOX-LOWTIME': Object.freeze({
    outcome: 'ok',
    tone: 'alert',
    member: {
      id: 'sb-mem-03',
      first_name: 'Alex',
      last_name: 'Rivera',
      member_number: 'TRN-1003',
      qr_code: 'CMD-SANDBOX-LOWTIME',
      membership_tier: 'daily',
      membership_status: 'active',
      time_balance_minutes: 8,
      comp_balance: 12.0,
      id_expiry: '2024-01-01',
    },
    label: 'Sandbox Low Time + Expired ID',
  }),
  'CMD-SANDBOX-BANNED': Object.freeze({
    outcome: 'blocked',
    tone: 'error',
    blockCode: 'MEMBER_BANNED',
    member: {
      id: 'sb-mem-90',
      first_name: 'Training',
      last_name: 'Banned-Test',
      member_number: 'TRN-9001',
      qr_code: 'CMD-SANDBOX-BANNED',
      membership_tier: 'daily',
      membership_status: 'banned',
      is_banned: true,
    },
    label: 'Sandbox Banned Hard-Stop',
  }),
  'CMD-SANDBOX-EXCLUDED': Object.freeze({
    outcome: 'blocked',
    tone: 'error',
    blockCode: 'SELF_EXCLUDED',
    member: {
      id: 'sb-mem-91',
      first_name: 'Training',
      last_name: 'SelfExcluded-Test',
      member_number: 'TRN-9002',
      qr_code: 'CMD-SANDBOX-EXCLUDED',
      membership_tier: 'monthly',
      membership_status: 'active',
      self_excluded: true,
      is_self_excluded: true,
    },
    label: 'Sandbox Self-Exclusion Hard-Stop',
  }),
  'CMD-SANDBOX-REVOKED': Object.freeze({
    outcome: 'blocked',
    tone: 'error',
    blockCode: 'CARD_REVOKED',
    member: {
      id: 'sb-mem-92',
      first_name: 'Training',
      last_name: 'LostCard-Test',
      member_number: 'TRN-9003',
      qr_code: 'CMD-SANDBOX-REVOKED',
      membership_tier: 'monthly',
      membership_status: 'active',
    },
    label: 'Sandbox Lost/Revoked Card',
  }),
  'CMD-SANDBOX-VELOCITY': Object.freeze({
    outcome: 'blocked',
    tone: 'error',
    blockCode: 'CARD_VELOCITY_LOCKED',
    member: {
      id: 'sb-mem-93',
      first_name: 'Training',
      last_name: 'VelocityLock-Test',
      member_number: 'TRN-9004',
      qr_code: 'CMD-SANDBOX-VELOCITY',
      membership_tier: 'monthly',
      membership_status: 'active',
    },
    label: 'Sandbox Velocity Anomaly Auto-Lock',
  }),
});

/**
 * Resolve any scanned QR/barcode into a safe synthetic Sandbox fixture when
 * Staff Training Sandbox Mode is enabled.
 */
export function resolveSandboxScanFixture(rawValue) {
  const key = String(rawValue || '').trim().toUpperCase();
  if (SANDBOX_SCAN_FIXTURES[key]) {
    return { ...SANDBOX_SCAN_FIXTURES[key], isSandbox: true, raw: key };
  }
  if (/BANNED|86/i.test(key)) return { ...SANDBOX_SCAN_FIXTURES['CMD-SANDBOX-BANNED'], isSandbox: true, raw: key };
  if (/EXCLUD/i.test(key)) return { ...SANDBOX_SCAN_FIXTURES['CMD-SANDBOX-EXCLUDED'], isSandbox: true, raw: key };
  if (/REVOK/i.test(key)) return { ...SANDBOX_SCAN_FIXTURES['CMD-SANDBOX-REVOKED'], isSandbox: true, raw: key };
  if (/VELOC/i.test(key)) return { ...SANDBOX_SCAN_FIXTURES['CMD-SANDBOX-VELOCITY'], isSandbox: true, raw: key };
  if (/VIP/i.test(key)) return { ...SANDBOX_SCAN_FIXTURES['CMD-SANDBOX-VIP'], isSandbox: true, raw: key };
  const seatMatch = key.match(/^SEAT-([A-Z0-9_-]{1,36})-(\d{1,3})-(\d{1,2})$/);
  if (seatMatch) {
    return {
      outcome: 'ok',
      tone: 'success',
      isSandbox: true,
      raw: key,
      seatPlaque: { venueId: seatMatch[1], tableNumber: Number(seatMatch[2]), seatNumber: Number(seatMatch[3]) },
      member: {
        id: `sandbox-seat-${seatMatch[2]}-${seatMatch[3]}`,
        first_name: `Table ${seatMatch[2]}`,
        last_name: `Seat ${seatMatch[3]}`,
        member_number: key,
        qr_code: key,
        membership_tier: 'sandbox',
        membership_status: 'active',
      },
      label: `Sandbox Seat Plaque — Table ${seatMatch[2]} Seat ${seatMatch[3]}`,
    };
  }
  return {
    ...SANDBOX_SCAN_FIXTURES['CMD-SANDBOX-ACTIVE'],
    isSandbox: true,
    raw: key || 'CMD-SANDBOX-ACTIVE',
  };
}

/**
 * Pure deterministic evaluator for Guided Sandbox Staff Certification Drills.
 *
 * @param {string} drillId
 * @param {Array<string>} [completedStepIds]
 * @returns {{
 *   drillId: string,
 *   title: string,
 *   completedCount: number,
 *   totalSteps: number,
 *   percentComplete: number,
 *   passed: boolean,
 *   missingSteps: Array<{ id: string, label: string }>
 * }}
 */
export function evaluateCertificationDrill(drillId, completedStepIds = []) {
  const allDrills = [...CERTIFICATION_DRILLS, SCANNER_CERTIFICATION_DRILL];
  const drill = allDrills.find((d) => d.id === drillId) || null;
  if (!drill) {
    return {
      drillId: String(drillId || ''),
      title: 'Unknown Certification Drill',
      completedCount: 0,
      totalSteps: 0,
      percentComplete: 0,
      passed: false,
      missingSteps: [],
    };
  }

  const completedSet = new Set(
    Array.isArray(completedStepIds)
      ? completedStepIds.map((id) => String(id || '').trim()).filter(Boolean)
      : []
  );

  const totalSteps = drill.steps.length;
  const missingSteps = [];
  let completedCount = 0;

  for (const step of drill.steps) {
    if (completedSet.has(step.id)) {
      completedCount += 1;
    } else {
      missingSteps.push({ id: step.id, label: step.label });
    }
  }

  const percentComplete = totalSteps > 0 ? Math.round((completedCount / totalSteps) * 100) : 0;
  const passed = totalSteps > 0 && completedCount === totalSteps;

  return {
    drillId: drill.id,
    title: drill.title,
    completedCount,
    totalSteps,
    percentComplete,
    passed,
    missingSteps,
  };
}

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
  CERTIFICATION_DRILLS,
  SCANNER_CERTIFICATION_DRILL,
  SANDBOX_SCAN_FIXTURES,
  resolveSandboxScanFixture,
  evaluateCertificationDrill,
};
