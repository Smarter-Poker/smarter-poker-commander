/**
 * Ultra-lightweight client-safe helper (~0.9 kB) for 1-Click Sample ID & QR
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
  address_street: '401 Congress Ave',
  address_city: 'Austin',
  address_state: 'TX',
  address_zip: '78701',
  city: 'Austin',
  postal_code: '78701',
});

export const JAQK_SIMULATED_PRIMARY_CARD = Object.freeze({
  code: JAQK_SAMPLE_PLAYER_CARDS[0].code,
  member_number: JAQK_SAMPLE_PLAYER_CARDS[0].cardNumber,
  label: JAQK_SAMPLE_PLAYER_CARDS[0].label,
  tier: JAQK_SAMPLE_PLAYER_CARDS[0].tier,
});

export const JAQK_SIMULATED_SAMPLE_CARDS = JAQK_SAMPLE_PLAYER_CARDS;

export const JAQK_SIMULATED_ID_FRONT_SVG_URI =
  'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22320%22%20height%3D%22200%22%20viewBox%3D%220%200%20320%20200%22%3E%3Crect%20width%3D%22320%22%20height%3D%22200%22%20rx%3D%2214%22%20fill%3D%22%230A1829%22%20stroke%3D%22%231054AE%22%20stroke-width%3D%224%22%2F%3E%3Ctext%20x%3D%2220%22%20y%3D%2234%22%20fill%3D%22%23F2F7FF%22%20font-family%3D%22sans-serif%22%20font-size%3D%2214%22%20font-weight%3D%22700%22%3ETEXAS%20DRIVER%20LICENSE%20(SAMPLE)%3C%2Ftext%3E%3Ctext%20x%3D%2220%22%20y%3D%2266%22%20fill%3D%22%23BDD0E2%22%20font-family%3D%22sans-serif%22%20font-size%3D%2213%22%3EJORDAN%20CALLAHAN%3C%2Ftext%3E%3Ctext%20x%3D%2220%22%20y%3D%2290%22%20fill%3D%22%239FB3C8%22%20font-family%3D%22monospace%22%20font-size%3D%2212%22%3EDL%3A%20TX48291037%20%7C%20DOB%3A%201989-06-14%3C%2Ftext%3E%3Ctext%20x%3D%2220%22%20y%3D%22114%22%20fill%3D%22%239FB3C8%22%20font-family%3D%22sans-serif%22%20font-size%3D%2212%22%3E401%20CONGRESS%20AVE%2C%20AUSTIN%2C%20TX%2078701%3C%2Ftext%3E%3C%2Fsvg%3E';

export const JAQK_SIMULATED_ID_BACK_SVG_URI =
  'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22320%22%20height%3D%22200%22%20viewBox%3D%220%200%20320%20200%22%3E%3Crect%20width%3D%22320%22%20height%3D%22200%22%20rx%3D%2214%22%20fill%3D%22%23040D18%22%20stroke%3D%22%231054AE%22%20stroke-width%3D%224%22%2F%3E%3Crect%20x%3D%2224%22%20y%3D%2242%22%20width%3D%22272%22%20height%3D%2276%22%20fill%3D%22%23F2F7FF%22%2F%3E%3Ctext%20x%3D%2236%22%20y%3D%2286%22%20fill%3D%22%23040D18%22%20font-family%3D%22monospace%22%20font-size%3D%2213%22%20font-weight%3D%22700%22%3EPDF417%20AAMVA%20TX48291037%3C%2Ftext%3E%3C%2Fsvg%3E';

export const JAQK_SIMULATED_1X1_PNG_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

export function canShowClubJaqkScanSimulator(
  storage = typeof window !== 'undefined' ? window.localStorage : null,
) {
  return isClubJaqkDemoBrowserSession(storage);
}

export function buildSimulatedIdScanPayload() {
  return { ...JAQK_SIMULATED_TX_DRIVER_LICENSE };
}

export function buildSimulatedIdImagesPayload() {
  return {
    front: {
      data: JAQK_SIMULATED_ID_FRONT_SVG_URI,
      contentType: 'image/svg+xml',
      pngUploadData: JAQK_SIMULATED_1X1_PNG_URI,
    },
    back: {
      data: JAQK_SIMULATED_ID_BACK_SVG_URI,
      contentType: 'image/svg+xml',
      pngUploadData: JAQK_SIMULATED_1X1_PNG_URI,
    },
  };
}

export function buildSimulatedAamvaBarcodeString() {
  const f = JAQK_SIMULATED_TX_DRIVER_LICENSE;
  return [
    '@',
    '\x1e\rANSI 636015090002DL00410280ZT03210008DLDAQ' + f.id_number,
    'DCS' + f.last_name.toUpperCase(),
    'DAC' + f.first_name.toUpperCase(),
    'DBB06141989',
    'DBA06142030',
    'DAG' + f.address_street.toUpperCase(),
    'DAI' + f.address_city.toUpperCase(),
    'DAJ' + f.address_state.toUpperCase(),
    'DAK' + f.address_zip + '0000',
    'DCGUSA',
  ].join('\n');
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

export const dispatchSimulatedHardwareCardScan = dispatchSimulatedMemberCardHardwareScan;
