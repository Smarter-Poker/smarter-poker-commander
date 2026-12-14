/**
 * Build It For Me (Clock Builder Phase 6, 2026-12-14)
 * POST /api/commander/clock-layout-assist
 *   { mode: 'text', prompt, attempt? }  a room's description of its clock
 *   { mode: 'photo', image, attempt? }  a photo of its current clock (PNG, JPG, WEBP or GIF data URL, 300KB at most)
 *
 * Answers { layout, source, recognized, dropped }: a starting layout for the
 * builder's preview. Nothing is saved here; the room decides with Use This Layout
 * and then saves the preset as usual. The photo is read for this request only and
 * never stored.
 *
 * Supervisors only (the Tournament Clocks editors), signed staff session, the AI
 * rate limit. The AI service is the platform's own Grok client (src/lib/grokClient.js,
 * the `openai` package pointed at xAI), called from this server only, with the key
 * in XAI_API_KEY (never sent to a browser or written to a log). Its answer goes
 * through clockLayoutFromAssist and the one layout validator; anything else it
 * says is dropped. Without the key, text mode uses the keyword reader and photo
 * mode answers 501 NOT_CONFIGURED.
 */
import { getAIClient } from '../../src/lib/grokClient';
import { guardStaff } from '../../src/lib/commander/auth';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../src/lib/apiRateLimit';
import { reportApiError } from '../../src/lib/apiErrorHandler';
import { validateSlideImageUrl } from '../../src/lib/commander/tvSlides';
import {
  CLOCK_ASSIST_KEY_ENV, CLOCK_ASSIST_MODEL, CLOCK_ASSIST_PROMPT_MAX, CLOCK_ASSIST_RESPONSE_MAX, clockAssistMessages, clockLayoutFromAssist,
  clockLayoutFromWords,
} from '../../src/lib/commander/clockLayoutAssist';

export const config = { api: { bodyParser: { sizeLimit: '512kb' } } };

const fail = (res, status, code, message) => res.status(status).json({ success: false, error: { code, message } });
const AI_TIMEOUT_MS = 20000;

// One request to the AI service, bounded by a timeout. Returns the raw JSON text, or throws.
async function askModel(messages, attempt) {
  let timer = null;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error('AI Service Timed Out'), { name: 'TimeoutError' })), AI_TIMEOUT_MS); });
  const request = getAIClient().chat.completions.create({
    model: CLOCK_ASSIST_MODEL,
    messages,
    response_format: { type: 'json_object' },
    max_tokens: 1200,
    temperature: Math.min(1, 0.2 + attempt * 0.3),
  });
  request.catch(() => {});
  let reply;
  try { reply = await Promise.race([request, timeout]); } finally { clearTimeout(timer); }
  const text = reply?.choices?.[0]?.message?.content;
  if (typeof text !== 'string' || !text.trim() || text.length > CLOCK_ASSIST_RESPONSE_MAX) throw new Error('Empty Or Oversized Reply');
  return text;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return fail(res, 405, 'METHOD_NOT_ALLOWED', 'Only POST Allowed');
    }
    if (!applyRateLimit(req, res, LIMITS.ai)) return;
    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'Build It For Me')) return;

    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const mode = body.mode === 'photo' ? 'photo' : body.mode === 'text' ? 'text' : null;
    if (!mode) return fail(res, 400, 'VALIDATION', 'Choose Words Or A Photo');
    const attempt = Number.isInteger(body.attempt) && body.attempt >= 0 && body.attempt <= 20 ? body.attempt : 0;
    const keyed = typeof process.env[CLOCK_ASSIST_KEY_ENV] === 'string' && process.env[CLOCK_ASSIST_KEY_ENV].trim().length > 0;

    if (mode === 'text') {
      const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
      if (!prompt) return fail(res, 400, 'VALIDATION', 'Describe The Clock You Want');
      if (prompt.length > CLOCK_ASSIST_PROMPT_MAX) return fail(res, 400, 'VALIDATION', `Keep The Description To ${CLOCK_ASSIST_PROMPT_MAX} Characters`);
      if (keyed) {
        try {
          const result = clockLayoutFromAssist(await askModel(clockAssistMessages({ mode, prompt, attempt }), attempt));
          if (!result.error && result.kept.length) {
            return res.status(200).json({ success: true, data: { layout: result.layout, source: 'ai', recognized: result.kept, dropped: result.dropped } });
          }
        } catch (err) {
          // The keyword reader still answers; the reason stays in the server log without the key or the words.
          console.warn('[clock-layout-assist] AI service unavailable, using keywords:', err?.status || err?.name || 'error');
        }
      }
      const words = clockLayoutFromWords(prompt, attempt);
      if (!words.layout) return fail(res, 422, 'NOTHING_FOUND', 'No Clock Elements Found In That Description');
      return res.status(200).json({ success: true, data: { layout: words.layout, source: 'keywords', recognized: words.recognized, dropped: 0, notes: words.notes } });
    }

    // Photo: the same type and 300KB checks as every display image upload, as a data URL only (never a remote address).
    const image = typeof body.image === 'string' ? body.image.trim() : '';
    if (!image.toLowerCase().startsWith('data:image/')) return fail(res, 400, 'VALIDATION', 'Upload A PNG, JPG, WEBP, Or GIF Photo');
    const check = validateSlideImageUrl(image);
    if (!check.ok || !check.value) return fail(res, 400, 'VALIDATION', check.error === 'Uploaded Slide Image Must Be 300KB Or Smaller'
      ? 'Photo Must Be 300KB Or Smaller' : 'Upload A PNG, JPG, WEBP, Or GIF Photo');
    if (!keyed) return fail(res, 501, 'NOT_CONFIGURED', 'Photo Layouts Need The AI Service');
    let result;
    try {
      result = clockLayoutFromAssist(await askModel(clockAssistMessages({ mode, image: check.value, attempt }), attempt));
    } catch (err) {
      console.warn('[clock-layout-assist] AI service unavailable for photo:', err?.status || err?.name || 'error');
      return fail(res, 502, 'UPSTREAM_ERROR', 'Could Not Read That Photo. Try Again');
    }
    if (result.error || !result.kept.length) return fail(res, 422, 'NOTHING_FOUND', 'Could Not Find A Clock In That Photo');
    return res.status(200).json({ success: true, data: { layout: result.layout, source: 'ai', recognized: result.kept, dropped: result.dropped } });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error] clock-layout-assist', err?.message || err);
    if (!res.headersSent) return fail(res, 500, 'SERVER_ERROR', 'Build It For Me Is Unavailable Right Now');
  }
}
