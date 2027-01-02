/**
 * Ultra-lightweight client-safe helper (~0.6 kB) for 1-Click Sample ID & QR
 * Scan Simulation inside Club JAQK (`demo@clubjaqk.com`, `venue_id = 1996`)
 * scanner modals.
 *
 * Strictly returns `false` for all real poker rooms and for the real Club JAQK
 * owner (`daniel@bekavactrading.com`). Zero Node built-ins, zero emojis,
 * zero em/en-dashes.
 */

import {
  JAQK_SAMPLE_PLAYER_CARDS,
  isClubJaqkDemoBrowserSession,
} from './clubJaqkDemoSession';

export const JAQK_SIMULATED_TX_DRIVER_LICENSE = Object.freeze({
  first_name: 'Jordan',
  last_name: 'Callahan',
  dob: '1989-06-14',
  date_of_birth: '1989-06-14',
  state: 'TX',
  id_state: 'TX',
  id_type: 'drivers_license',
  id_number: 'TX48291037',
  expiration_date: '2030-06-14',
  id_expiry: '2030-06-14',
  address: '412 Congress Ave, Austin, TX 78701',
  city: 'Austin',
  postal_code: '78701',
});

export const JAQK_SIMULATED_PRIMARY_CARD = Object.freeze({
  code: JAQK_SAMPLE_PLAYER_CARDS[0].code,
  member_number: JAQK_SAMPLE_PLAYER_CARDS[0].cardNumber,
  label: JAQK_SAMPLE_PLAYER_CARDS[0].label,
  tier: JAQK_SAMPLE_PLAYER_CARDS[0].tier,
});

export function canShowClubJaqkScanSimulator(
  storage = typeof window !== 'undefined' ? window.localStorage : null,
) {
  return isClubJaqkDemoBrowserSession(storage);
}

export function buildSimulatedIdScanPayload() {
  return { ...JAQK_SIMULATED_TX_DRIVER_LICENSE };
}

export function buildSimulatedMemberQrPayload() {
  return { ...JAQK_SIMULATED_PRIMARY_CARD };
}

export function dispatchSimulatedMemberCardHardwareScan(
  win = typeof window !== 'undefined' ? window : null,
  cardCode = JAQK_SIMULATED_PRIMARY_CARD.code,
) {
  if (!win || typeof win.dispatchEvent !== 'function' || typeof CustomEvent !== 'function') {
    return false;
  }
  const cleanCode = String(cardCode || JAQK_SIMULATED_PRIMARY_CARD.code).trim();
  const event = new CustomEvent('commander-hardware-scan', {
    detail: {
      kind: 'member_card',
      code: cleanCode,
      raw: cleanCode,
    },
    cancelable: true,
  });
  win.dispatchEvent(event);
  return true;
}
