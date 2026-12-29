/**
 * Shared Event-Driven Automated TV Takeover Helper (Server-Side)
 *
 * Evaluates venue `desk_customization.tc_config.tv_automation` flags
 * (`auto_high_hand_takeover`, `auto_bbj_takeover`, `auto_tournament_takeover`,
 * `auto_new_game_takeover`) and fires a fail-safe, non-blocking room/zone TV
 * takeover onto both `display_takeovers` (when installed) and
 * `desk_customization.tc_config.tv_takeover`.
 *
 * Never throws or fails the caller's financial/floor transaction.
 */
import crypto from 'node:crypto';
import { insertDedicatedRow, toVenueIdInt } from './dedicatedLedgerAdapter';
import { setDeskKey } from './deskCustomizationWrite';
import { normalizeTvZone } from './tvZones';
import { DEFAULT_TV_AUTOMATION, normalizeTvAutomation } from './displayPrefs';

export { DEFAULT_TV_AUTOMATION, normalizeTvAutomation };

const KIND_TO_PRIORITY = {
  bbj: 'urgent',
  high_hand: 'high',
  break: 'medium',
  announcement: 'normal',
};

/**
 * Conditionally trigger a TV takeover when the venue has enabled `flagKey`.
 * Returns `{ triggered: true, takeover }` or `{ triggered: false }`.
 */
export async function maybeTriggerAutomatedTvTakeover(
  supabase,
  {
    venueId = null,
    flagKey = '',
    kind = 'announcement',
    headline = '',
    subtext = '',
    amount = '',
    durationSeconds = 20,
    targetZoneOverride = undefined,
    actor = 'Club Commander',
    updatedBy = null,
  } = {}
) {
  if (!supabase || !venueId || !flagKey || !headline) {
    return { triggered: false };
  }
  try {
    const { data: settingsRow, error: readErr } = await supabase
      .from('commander_venue_settings')
      .select('desk_customization')
      .eq('venue_id', venueId)
      .maybeSingle();
    if (readErr) {
      console.warn(`[tvAutoTakeover:${flagKey}] settings read warning:`, readErr.message || readErr);
      return { triggered: false };
    }
    const desk = settingsRow?.desk_customization && typeof settingsRow.desk_customization === 'object'
      ? settingsRow.desk_customization
      : {};
    const tc = desk.tc_config && typeof desk.tc_config === 'object' ? desk.tc_config : {};
    const auto = normalizeTvAutomation(tc.tv_automation);
    if (auto[flagKey] !== true) {
      return { triggered: false };
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const durSec = Math.max(5, Math.min(120, Math.round(Number(durationSeconds) || 20)));
    const expiresAt = new Date(nowMs + durSec * 1000).toISOString();
    const cleanHeadline = String(headline).trim().slice(0, 120);
    const cleanSubtext = String(subtext || '').trim().slice(0, 200);
    const cleanAmount = String(amount || '').trim().slice(0, 40);
    const zoneRaw = targetZoneOverride !== undefined ? targetZoneOverride : auto.high_hand_takeover_zone;
    const cleanZone = normalizeTvZone(zoneRaw) || null;
    const prevNonce = tc.tv_takeover?.reload_nonce ? String(tc.tv_takeover.reload_nonce) : null;

    const takeover = {
      id: crypto.randomUUID(),
      kind,
      headline: cleanHeadline,
      subtext: cleanSubtext,
      amount: cleanAmount,
      duration_seconds: durSec,
      expires_at: expiresAt,
      triggered_at: nowIso,
      target_zone: cleanZone,
      reload_nonce: prevNonce,
      automated_by: flagKey,
    };

    await insertDedicatedRow(supabase, 'display_takeovers', {
      id: takeover.id,
      venue_id: toVenueIdInt(venueId),
      title: cleanHeadline,
      message: cleanSubtext || cleanAmount || cleanHeadline,
      priority: KIND_TO_PRIORITY[kind] || 'normal',
      expires_at: expiresAt,
      created_by: String(actor || 'Club Commander').slice(0, 80),
      created_at: nowIso,
    });

    const { error: saveErr } = await setDeskKey(supabase, {
      venueId,
      path: ['tc_config', 'tv_takeover'],
      value: takeover,
      updatedBy: updatedBy || null,
    });
    if (saveErr) {
      console.warn(`[tvAutoTakeover:${flagKey}] save warning:`, saveErr.message || saveErr);
      return { triggered: false };
    }
    return { triggered: true, takeover };
  } catch (err) {
    console.warn(`[tvAutoTakeover:${flagKey}] non-fatal warning:`, err?.message || err);
    return { triggered: false };
  }
}
