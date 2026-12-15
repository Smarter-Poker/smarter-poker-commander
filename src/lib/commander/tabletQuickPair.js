/**
 * Table Tablet Quick-Claim, QR Pairing Parser & Browser Fullscreen Helpers
 *
 * Pure browser-safe utilities (zero Node crypto imports) used by
 * /commander/table-tablets, TabletQuickPairModal, TabletFleetPanels,
 * and /commander/tablet/[tableNumber].
 */

function decodeBase64UrlJson(segment) {
  if (typeof segment !== 'string' || !segment.trim()) return null;
  try {
    const normalized = segment.trim().replace(/-/g, '+').replace(/_/g, '/');
    const padLen = (4 - (normalized.length % 4)) % 4;
    const padded = normalized + '='.repeat(padLen);
    const jsonStr = typeof atob === 'function'
      ? atob(padded)
      : Buffer.from(padded, 'base64').toString('utf8');
    const parsed = JSON.parse(jsonStr);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Extract the non-secret `pairing_id` (`d`) from a locally stored tablet credential
 * so the UI knows whether an already-taken table belongs to THIS physical tablet.
 */
export function extractLocalCredentialPairingId(token) {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const [payloadPart] = token.trim().split('.');
  const payload = decodeBase64UrlJson(payloadPart);
  if (!payload || typeof payload.d !== 'string' || !payload.d.trim()) return null;
  return payload.d.trim();
}

/**
 * Determine whether a table position is Open, Owned By This Tablet, or Taken By Another Tablet.
 */
export function resolveTableAssignmentState(tableNumber, displayStatus, localPairingId = null) {
  const key = String(tableNumber ?? '');
  const list = displayStatus && typeof displayStatus === 'object'
    ? (Array.isArray(displayStatus[tableNumber]) ? displayStatus[tableNumber] : (Array.isArray(displayStatus[key]) ? displayStatus[key] : []))
    : [];
  const activeDevices = list.filter((d) => d && typeof d === 'object' && d.config?.pairing_pending !== true);
  const cleanLocalId = typeof localPairingId === 'string' && localPairingId.trim() ? localPairingId.trim() : null;
  const ownedByThisDevice = Boolean(
    cleanLocalId && activeDevices.some((d) => (
      d.pairing_id === cleanLocalId
      || (typeof d.device_id === 'string' && d.device_id.includes(`-${cleanLocalId}-`))
    ))
  );
  const takenByOther = activeDevices.length > 0 && !ownedByThisDevice;
  const primary = activeDevices.find((d) => d.is_online) || activeDevices[0] || null;
  const holderLabel = primary?.pairing_label
    || (primary?.pairing_id ? String(primary.pairing_id).slice(-8).toUpperCase() : null);

  return {
    devices: activeDevices,
    isOpen: activeDevices.length === 0 || ownedByThisDevice,
    ownedByThisDevice,
    takenByOther,
    isOnline: activeDevices.some((d) => Boolean(d.is_online)),
    holderLabel,
    primaryDeviceId: primary?.device_id || null,
  };
}

/**
 * Parse any QR code or pasted input scanned from the Table Tablet Pairing Scanner:
 *   1. Full or relative pairing URL: `https://.../commander/tablet/4?venue=1996&pair=pair1....`
 *   2. Raw signed 15-minute pairing token: `pair1.<payloadB64>.<sig>`
 *   3. Plain table tablet URL (when already signed in): `https://.../commander/tablet/4?venue=1996`
 */
export function parseScannedTabletPairingInput(rawInput, expectedVenueId = null) {
  const raw = typeof rawInput === 'string' ? rawInput.trim() : '';
  if (!raw) {
    return { ok: false, kind: 'empty', error: 'Scan Or Enter A Table Pairing QR Code' };
  }

  if (/^(?:CMD|MBR|MEM|SP|STAFF|DLR|EMP)-/i.test(raw)) {
    return {
      ok: false,
      kind: 'wrong_qr_type',
      error: 'That QR Code Is A Member Or Staff Badge - Scan A Table Pairing QR Code Or Tap An Open Table Below',
    };
  }

  const checkVenue = (scannedVenue) => {
    if (
      expectedVenueId !== null
      && expectedVenueId !== undefined
      && String(expectedVenueId).trim() !== ''
      && scannedVenue !== null
      && scannedVenue !== undefined
      && String(scannedVenue).trim() !== ''
      && String(scannedVenue).trim() !== String(expectedVenueId).trim()
    ) {
      return 'This Pairing QR Belongs To A Different Venue';
    }
    return null;
  };

  // Case 1: Raw `pair1.<payload>.<sig>` token
  if (raw.startsWith('pair1.')) {
    const parts = raw.split('.');
    if (parts.length !== 3 || !parts[1] || !parts[2]) {
      return { ok: false, kind: 'invalid_code', error: 'Invalid Pairing Code Format' };
    }
    const payload = decodeBase64UrlJson(parts[1]);
    const tableNum = Number(payload?.table_number ?? payload?.t);
    const scannedVenue = payload?.venue_id ?? payload?.vn ?? null;
    if (!Number.isInteger(tableNum) || tableNum < 1 || tableNum > 9999) {
      return { ok: false, kind: 'invalid_code', error: 'Invalid Table Number In Pairing Code' };
    }
    const venueMismatch = checkVenue(scannedVenue);
    if (venueMismatch) return { ok: false, kind: 'venue_mismatch', error: venueMismatch };
    return {
      ok: true,
      kind: 'pairing_code',
      tableNumber: tableNum,
      venueId: scannedVenue != null ? String(scannedVenue) : null,
      pairingCode: raw,
    };
  }

  // Case 2: Full or relative URL (`/commander/tablet/4?...` or `?pair=pair1...`)
  let parsedUrl = null;
  if (/^https?:\/\//i.test(raw) || raw.startsWith('/')) {
    try {
      parsedUrl = new URL(raw, 'https://commander.smarter.poker');
    } catch {
      parsedUrl = null;
    }
  }

  if (parsedUrl) {
    const pairParam = (parsedUrl.searchParams.get('pair') || '').trim();
    let venueParam = (parsedUrl.searchParams.get('venue') || parsedUrl.searchParams.get('venue_id') || '').trim() || null;

    const pathMatch = parsedUrl.pathname.match(/\/commander\/(?:tablet|dealer)\/(\d+)(?:\/|$)/i);
    let tableNum = pathMatch ? Number(pathMatch[1]) : NaN;

    if ((!Number.isInteger(tableNum) || tableNum < 1) && /\/commander\/table-tablets(?:\/|$)/i.test(parsedUrl.pathname)) {
      const qTable = parsedUrl.searchParams.get('table') || parsedUrl.searchParams.get('table_number') || '';
      if (/^\d+$/.test(qTable.trim())) tableNum = Number(qTable.trim());
    }

    if (pairParam.startsWith('pair1.')) {
      const parts = pairParam.split('.');
      const payload = parts.length === 3 ? decodeBase64UrlJson(parts[1]) : null;
      if (!venueParam && payload) {
        const tokenVenue = payload.venue_id ?? payload.vn ?? null;
        if (tokenVenue !== null && tokenVenue !== undefined && String(tokenVenue).trim() !== '') {
          venueParam = String(tokenVenue).trim();
        }
      }
      if (!Number.isInteger(tableNum) || tableNum < 1) {
        tableNum = Number(payload?.table_number ?? payload?.t);
      }
    }

    const venueMismatch = checkVenue(venueParam);
    if (venueMismatch) return { ok: false, kind: 'venue_mismatch', error: venueMismatch };

    if (Number.isInteger(tableNum) && tableNum >= 1 && tableNum <= 9999) {
      if (pairParam) {
        return {
          ok: true,
          kind: 'pairing_code',
          tableNumber: tableNum,
          venueId: venueParam,
          pairingCode: pairParam,
        };
      }
      return {
        ok: true,
        kind: 'table_url',
        tableNumber: tableNum,
        venueId: venueParam,
        pairingCode: null,
      };
    }
  }

  return {
    ok: false,
    kind: 'unrecognized',
    error: 'Unrecognized Pairing QR Code - Scan From Pairing QR Sheet Or Tap An Open Table Below',
  };
}

export function isStandalonePwaMode(win = typeof window !== 'undefined' ? window : null) {
  if (!win) return false;
  try {
    if (win.navigator?.standalone === true) return true;
    if (win.matchMedia?.('(display-mode: fullscreen)')?.matches) return true;
    if (win.matchMedia?.('(display-mode: standalone)')?.matches) return true;
  } catch {
    // Ignore restricted matchMedia access
  }
  return false;
}

export function hasBrowserFullscreen(doc = typeof document !== 'undefined' ? document : null) {
  return Boolean(
    doc && (
      doc.fullscreenElement
      || doc.webkitFullscreenElement
      || doc.mozFullScreenElement
      || doc.msFullscreenElement
    )
  );
}

export function isTabletFullscreenOrStandalone(
  doc = typeof document !== 'undefined' ? document : null,
  win = typeof window !== 'undefined' ? window : null
) {
  return hasBrowserFullscreen(doc) || isStandalonePwaMode(win);
}

/**
 * Request native OS browser fullscreen with navigation/URL bar hidden.
 * Safe to invoke synchronously inside click/tap handlers on iPadOS Safari,
 * Android Chrome/Edge, and Desktop browsers. Never throws.
 */
export async function requestTabletFullscreen(
  doc = typeof document !== 'undefined' ? document : null,
  win = typeof window !== 'undefined' ? window : null
) {
  if (isTabletFullscreenOrStandalone(doc, win)) return true;
  const el = doc?.documentElement;
  if (!el) return false;
  try {
    if (typeof el.requestFullscreen === 'function') {
      try {
        await el.requestFullscreen({ navigationUI: 'hide' });
        return true;
      } catch (err) {
        if (err && err.name === 'TypeError') {
          await el.requestFullscreen();
          return true;
        }
        return false;
      }
    }
    if (typeof el.webkitRequestFullscreen === 'function') {
      await el.webkitRequestFullscreen();
      return true;
    }
    if (typeof el.mozRequestFullScreen === 'function') {
      await el.mozRequestFullScreen();
      return true;
    }
    if (typeof el.msRequestFullscreen === 'function') {
      await el.msRequestFullscreen();
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

export async function exitTabletFullscreen(doc = typeof document !== 'undefined' ? document : null) {
  if (!hasBrowserFullscreen(doc)) return false;
  try {
    if (typeof doc.exitFullscreen === 'function') {
      await doc.exitFullscreen();
      return true;
    }
    if (typeof doc.webkitExitFullscreen === 'function') {
      await doc.webkitExitFullscreen();
      return true;
    }
  } catch {
    return false;
  }
  return false;
}
