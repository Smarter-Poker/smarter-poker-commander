/**
 * Context-Aware Smart QR Footer & Per-TV Scan Attribution
 *
 * Selects the highest-value player CTA for a room TV footer (Waitlist Join ->
 * Tournament Registration -> Venue / Promotions View) and appends
 * `?src=<deviceId>` ONLY when a paired `deviceId` is present so unpaired /
 * preview displays retain the exact canonical URL.
 */

const BASE_ORIGIN = 'https://smarter.poker';

function appendSourceAttribution(rawUrl, deviceId) {
  const url = String(rawUrl || '').trim();
  const src = String(deviceId || '').trim();
  if (!url) return { url: '', attributed: false };
  if (!src) return { url, attributed: false };
  const sep = url.includes('?') ? '&' : '?';
  return {
    url: `${url}${sep}src=${encodeURIComponent(src)}`,
    attributed: true,
  };
}

/**
 * Resolve smart QR target URL, CTA label, kind, and attribution status.
 *
 * @param {object} opts
 * @param {string|number} opts.venueId
 * @param {'join'|'view'|'desk'|string} [opts.publicMode='desk']
 * @param {boolean} [opts.hasActiveWaitlist=false]
 * @param {boolean} [opts.hasActiveTournamentReg=false]
 * @param {string} [opts.deviceId='']
 * @param {'waitlist'|'promotions'|'tournament'|'lobby'|'view'|string} [opts.defaultKind='waitlist']
 * @returns {{ url: string, label: string, kind: string, attributed: boolean }}
 */
export function resolveSmartTvQr({
  venueId,
  publicMode = 'desk',
  hasActiveWaitlist = false,
  hasActiveTournamentReg = false,
  deviceId = '',
  defaultKind = 'waitlist',
} = {}) {
  const vid = String(venueId ?? '').trim();
  const mode = String(publicMode || 'desk').trim().toLowerCase();
  const defKind = String(defaultKind || 'waitlist').trim().toLowerCase();

  if (!vid || mode === 'desk' || (mode !== 'join' && mode !== 'view')) {
    return {
      url: '',
      label: 'Join At The Desk',
      kind: 'desk',
      attributed: false,
    };
  }

  const encodedVenue = encodeURIComponent(vid);
  const waitlistUrl = `${BASE_ORIGIN}/hub/commander/waitlist/${encodedVenue}`;
  const tournamentUrl = `${BASE_ORIGIN}/hub/commander/tournaments?venue_id=${encodedVenue}`;
  const venueUrl = `${BASE_ORIGIN}/hub/venues/${encodedVenue}`;

  let selectedKind = 'view';
  let baseUrl = venueUrl;
  let label = defKind === 'promotions' ? 'Scan For Promotions' : 'Scan To View';

  if (defKind === 'waitlist') {
    if (mode === 'join') {
      if (hasActiveWaitlist || !hasActiveTournamentReg) {
        selectedKind = 'waitlist';
        baseUrl = waitlistUrl;
        label = 'Scan To Join';
      } else {
        selectedKind = 'tournament';
        baseUrl = tournamentUrl;
        label = 'Scan To Register';
      }
    } else if (hasActiveTournamentReg) {
      selectedKind = 'tournament';
      baseUrl = tournamentUrl;
      label = 'Scan To Register';
    } else {
      selectedKind = 'view';
      baseUrl = venueUrl;
      label = 'Scan To View';
    }
  } else if (defKind === 'promotions') {
    if (hasActiveWaitlist && mode === 'join') {
      selectedKind = 'waitlist';
      baseUrl = waitlistUrl;
      label = 'Scan To Join';
    } else if (hasActiveTournamentReg) {
      selectedKind = 'tournament';
      baseUrl = tournamentUrl;
      label = 'Scan To Register';
    } else {
      selectedKind = 'promotions';
      baseUrl = venueUrl;
      label = 'Scan For Promotions';
    }
  } else if (defKind === 'tournament') {
    if (hasActiveTournamentReg || !hasActiveWaitlist) {
      selectedKind = 'tournament';
      baseUrl = tournamentUrl;
      label = 'Scan To Register';
    } else if (mode === 'join') {
      selectedKind = 'waitlist';
      baseUrl = waitlistUrl;
      label = 'Scan To Join';
    } else {
      selectedKind = 'view';
      baseUrl = venueUrl;
      label = 'Scan To View';
    }
  } else {
    if (hasActiveWaitlist && mode === 'join') {
      selectedKind = 'waitlist';
      baseUrl = waitlistUrl;
      label = 'Scan To Join';
    } else if (hasActiveTournamentReg) {
      selectedKind = 'tournament';
      baseUrl = tournamentUrl;
      label = 'Scan To Register';
    } else {
      selectedKind = 'view';
      baseUrl = venueUrl;
      label = 'Scan To View';
    }
  }

  const { url, attributed } = appendSourceAttribution(baseUrl, deviceId);
  return {
    url,
    label,
    kind: selectedKind,
    attributed,
  };
}

export default {
  resolveSmartTvQr,
};
