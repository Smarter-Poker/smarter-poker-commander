/**
 * STAFF SCREEN TRANSLATOR (English -> Spanish).
 *
 * Commander has about a hundred staff screens with their English written
 * straight into the page. Rewriting every one of them around translation
 * keys would touch every screen at once. This translates the PAGE instead:
 * when a device's staff language is Spanish, each piece of visible text that
 * has an entry in the Spanish dictionary is swapped in place, and swapped
 * again whenever the page changes. Text with no entry (a player's name, a
 * number, a brand) is left exactly as it is.
 *
 * Why this is safe with React: only the text of an existing node is changed
 * (`nodeValue`) and attribute values; no node is added, removed or wrapped.
 * React keeps writing its own text to the same nodes; each write shows up as
 * a change here and is translated again. Turning the language back to
 * English restores every original.
 *
 * Pure parts (splitCore, translateString) are unit tested; the DOM part is
 * exercised in a real browser by scripts/check-staff-spanish.mjs.
 */

export const STAFF_LANG_KEY = 'commander_staff_lang';
export const STAFF_LANG_EVENT = 'commander:staff-lang';
export const TRANSLATED_ATTRS = ['placeholder', 'title', 'aria-label', 'alt'];

const LEAD_RE = /^[\s\-–—•·:*.,!?()[\]/|+#>"'’]+/;
const TRAIL_RE = /[\s\-–—•·:*.,!?()[\]/|+#<"'’…]+$/;

/** Split text into leading punctuation, the words, and trailing punctuation. */
export function splitCore(text) {
  const s = String(text == null ? '' : text);
  const lead = (LEAD_RE.exec(s) || [''])[0];
  const rest = s.slice(lead.length);
  const trail = (TRAIL_RE.exec(rest) || [''])[0];
  const core = rest.slice(0, rest.length - trail.length);
  return { lead, core, trail };
}

/**
 * Translate one string, or return null when there is nothing to change.
 * Tries the whole core first, then the core with a trailing count such as
 * "Waiting (3)" or "Tables: 12" set aside.
 */
export function translateString(text, dict) {
  return translateWith(text, dict, true);
}

function translateWith(text, dict, useTemplates) {
  if (!dict || text == null) return null;
  const { lead, core, trail } = splitCore(text);
  if (core.length < 2 || !/[A-Za-z]/.test(core)) return null;
  const key = core.replace(/\s+/g, ' ');
  const hit = dict[key];
  if (typeof hit === 'string' && hit && hit !== key) return `${lead}${hit}${trail}`;
  const m = /^(.*?[A-Za-z])([\s:([#-]*[$]?\d[\d.,:%/$\s-]*\)?)$/.exec(key);
  if (m) {
    const inner = dict[m[1].replace(/[\s:([#-]+$/, '')];
    const head = m[1].replace(/[\s:([#-]+$/, '');
    if (typeof inner === 'string' && inner && inner !== head) {
      return `${lead}${inner}${m[1].slice(head.length)}${m[2]}${trail}`;
    }
  }
  const n = /^([$#]?\d[\d.,:%/]*\s+)(.+)$/.exec(key);
  if (n) {
    const rest = dict[n[2]];
    if (typeof rest === 'string' && rest && rest !== n[2]) return `${lead}${n[1]}${rest}${trail}`;
  }
  const tpl = useTemplates ? translateTemplate(key, dict) : null;
  if (tpl != null) return `${lead}${tpl}${trail}`;
  return translatePattern(text);
}

/*
 * Template entries: a dictionary key with placeholders ("Download {{1}} CSV",
 * "Show All {{count}} Reviews") matches a string the code built in one piece
 * with a value inside it. The value is carried into the Spanish unchanged, or
 * translated when it is itself a dictionary entry ("Export {{1}}" with
 * "Players"). Compiled once per dictionary.
 */
const PLACEHOLDER_RE = /\{\{(\w+)\}\}/g;
const templateCache = new WeakMap();

function templatesOf(dict) {
  let list = templateCache.get(dict);
  if (list) return list;
  list = [];
  for (const k of Object.keys(dict)) {
    const v = dict[k];
    if (typeof v !== 'string' || !v || !k.includes('{{')) continue;
    // a template needs words of its own, or "{{1}} {{2}}" would match everything
    if (!/[A-Za-z]{2}/.test(k.replace(PLACEHOLDER_RE, ''))) continue;
    const names = [];
    const source = k.split(/(\{\{\w+\}\})/).map((part) => {
      const m = /^\{\{(\w+)\}\}$/.exec(part);
      if (m) { names.push(m[1]); return '(.*?)'; }
      return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }).join('');
    list.push({ re: new RegExp(`^${source}$`), names, value: v, words: k.replace(PLACEHOLDER_RE, '').length });
  }
  // the most specific template wins: "Download {{1}} Hendon Mob CSV" before "Download {{1}}"
  list.sort((a, b) => b.words - a.words);
  templateCache.set(dict, list);
  return list;
}

/** Pre-compile template patterns for a loaded Spanish dictionary once in WeakMap memory. */
export function prewarmStaffTranslatorTemplates(dict) {
  if (!dict || typeof dict !== 'object') return 0;
  return templatesOf(dict).length;
}

/** Translate a string through a template entry, or return null. */
export function translateTemplate(core, dict) {
  if (!dict || typeof dict !== 'object' || core == null) return null;
  const text = String(core);
  for (const t of templatesOf(dict)) {
    const m = t.re.exec(text);
    if (!m) continue;
    const values = {};
    t.names.forEach((name, i) => {
      // a value that is itself a phrase ("Players", " (1,204 Rows)") is translated too, never through a template
      const raw = m[i + 1];
      values[name] = raw.includes('{{') ? raw : (translateWith(raw, dict, false) ?? raw);
    });
    const out = t.value.replace(PLACEHOLDER_RE, (all, name) => (Object.prototype.hasOwnProperty.call(values, name) ? values[name] : all));
    return out === text ? null : out;
  }
  return null;
}

const MONTHS = { Jan: 'Ene', Feb: 'Feb', Mar: 'Mar', Apr: 'Abr', May: 'May', Jun: 'Jun', Jul: 'Jul', Aug: 'Ago', Sep: 'Sep', Oct: 'Oct', Nov: 'Nov', Dec: 'Dic' };
const DAYS = { Mon: 'Lun', Tue: 'Mar', Wed: 'Mié', Thu: 'Jue', Fri: 'Vie', Sat: 'Sáb', Sun: 'Dom' };
const DATE_RE = /^(?:(Mon|Tue|Wed|Thu|Fri|Sat|Sun),? )?(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{1,2})(?=$|[,\s-])(.*)$/;
const AGO_RE = /^(~?\d+(?:\.\d+)?)\s?(s|m|h|d|w|Sec|Min|Hr|Hrs|Days?|Hours?|Minutes?) Ago$/;

/**
 * Dates and "5m Ago" are built from values, so they have no dictionary entry.
 * "Dec 6, 6:51 PM" -> "6 Dic, 6:51 PM"; "11h Ago" -> "Hace 11h".
 */
export function translatePattern(text) {
  const { lead, core, trail } = splitCore(text);
  const ago = AGO_RE.exec(core);
  if (ago) return `${lead}Hace ${ago[1]}${/^[smhdw]$/.test(ago[2]) ? '' : ' '}${ago[2]}${trail}`;
  const d = DATE_RE.exec(core);
  if (d) {
    const rest = d[4].replace(/\b(Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{1,2})\b/g, (_, m, n) => `${n} ${MONTHS[m]}`);
    return `${lead}${d[1] ? `${DAYS[d[1]]}, ` : ''}${d[3]} ${MONTHS[d[2]]}${rest}${trail}`;
  }
  return null;
}

export function readStaffLang() {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(STAFF_LANG_KEY) === 'es' ? 'es' : 'en';
  } catch {
    return 'en';
  }
}

const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'CODE', 'PRE', 'SVG', 'CANVAS', 'OPTION']);

function skipElement(el) {
  if (!el || el.nodeType !== 1) return false;
  if (SKIP_TAGS.has(String(el.tagName).toUpperCase())) return true;
  if (el.isContentEditable) return true;
  return el.hasAttribute && el.hasAttribute('data-no-translate');
}

function insideSkipped(node) {
  for (let el = node.nodeType === 1 ? node : node.parentElement; el; el = el.parentElement) {
    if (skipElement(el)) return true;
  }
  return false;
}

/**
 * Start translating everything under `root`. Returns stop(), which restores
 * every original text and attribute.
 */
export function startStaffTranslator(dict, root) {
  if (typeof document === 'undefined' || !dict) return () => {};
  const target = root || document.body;
  // Weak: a removed node must be free to go. stop() finds them by walking the page.
  const texts = new WeakMap(); // text node -> { orig, shown }
  const attrs = new WeakMap(); // element -> { [attr]: { orig, shown } }

  function doText(node) {
    const now = node.nodeValue;
    const rec = texts.get(node);
    if (rec && rec.shown === now) return;
    if (insideSkipped(node)) return;
    const out = translateString(now, dict);
    if (out == null) { if (rec) texts.delete(node); return; }
    texts.set(node, { orig: now, shown: out });
    node.nodeValue = out;
  }

  function doAttrs(el) {
    if (insideSkipped(el)) return;
    for (const name of TRANSLATED_ATTRS) {
      const now = el.getAttribute(name);
      if (now == null) continue;
      const rec = attrs.get(el);
      if (rec && rec[name] && rec[name].shown === now) continue;
      const out = translateString(now, dict);
      if (out == null) continue;
      const next = rec || {};
      next[name] = { orig: now, shown: out };
      attrs.set(el, next);
      el.setAttribute(name, out);
    }
  }

  function sweep(node) {
    if (!node) return;
    if (node.nodeType === 3) { doText(node); return; }
    if (node.nodeType !== 1 || skipElement(node)) return;
    doAttrs(node);
    const walker = document.createTreeWalker(node, 5 /* SHOW_ELEMENT | SHOW_TEXT */, {
      acceptNode(n) {
        if (n.nodeType === 1 && skipElement(n)) return 2; // FILTER_REJECT (skips the subtree)
        return 1;
      },
    });
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (n.nodeType === 3) doText(n);
      else doAttrs(n);
    }
  }

  // <option> text is translated too (a select's choices), but through the
  // element so the value attribute is never touched.
  function sweepOptions(node) {
    if (!node || node.nodeType !== 1 || !node.querySelectorAll) return;
    const list = String(node.tagName).toUpperCase() === 'OPTION' ? [node] : node.querySelectorAll('option');
    for (const opt of list) {
      if (insideSkippedOption(opt)) continue;
      const tn = opt.firstChild;
      if (!tn || tn.nodeType !== 3 || opt.childNodes.length !== 1) continue;
      const now = tn.nodeValue;
      const rec = texts.get(tn);
      if (rec && rec.shown === now) continue;
      const out = translateString(now, dict);
      if (out == null) continue;
      if (!opt.hasAttribute('value')) opt.setAttribute('value', now);
      texts.set(tn, { orig: now, shown: out });
      tn.nodeValue = out;
    }
  }
  function insideSkippedOption(opt) {
    for (let el = opt.parentElement; el; el = el.parentElement) {
      if (el.hasAttribute && el.hasAttribute('data-no-translate')) return true;
    }
    return false;
  }

  let queued = new Set();
  let scheduled = false;
  function flush() {
    scheduled = false;
    const batch = queued;
    queued = new Set();
    for (const n of batch) {
      if (!n.isConnected) continue;
      sweep(n);
      sweepOptions(n.nodeType === 1 ? n : n.parentElement);
    }
  }
  function queue(n) {
    queued.add(n);
    if (!scheduled) {
      scheduled = true;
      (typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (fn) => setTimeout(fn, 16))(flush);
    }
  }

  const observer = new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === 'characterData') queue(r.target);
      else if (r.type === 'attributes') queue(r.target);
      else for (const n of r.addedNodes) queue(n);
    }
  });

  sweep(target);
  sweepOptions(target);
  observer.observe(target, {
    subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: TRANSLATED_ATTRS,
  });
  const prevLang = document.documentElement.getAttribute('lang');
  document.documentElement.setAttribute('lang', 'es');

  return function stop() {
    observer.disconnect();
    const walker = document.createTreeWalker(target, 5);
    for (let n = walker.currentNode; n; n = walker.nextNode()) {
      if (n.nodeType === 3) {
        const rec = texts.get(n);
        if (rec && n.nodeValue === rec.shown) n.nodeValue = rec.orig;
        texts.delete(n);
      } else if (n.nodeType === 1) {
        const rec = attrs.get(n);
        if (rec) {
          for (const name of Object.keys(rec)) {
            if (n.getAttribute(name) === rec[name].shown) n.setAttribute(name, rec[name].orig);
          }
          attrs.delete(n);
        }
      }
    }
    document.documentElement.setAttribute('lang', prevLang || 'en');
  };
}
