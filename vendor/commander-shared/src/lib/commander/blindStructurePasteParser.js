/**
 * Blind Structure Flyer & Sheet Paste Parser
 *
 * Pure isomorphic ESM module (zero Node built-ins, zero external dependencies)
 * that converts pasted tournament flyers, CSV/TSV sheets, PokerAtlas tables,
 * JSON exports, and Tournament Director (TDT) text schedules into Club Commander's
 * canonical blind structure array format:
 *   [{ level, small_blind, big_blind, ante, duration, duration_minutes, is_break }]
 *
 * Zero emojis, zero em/en-dashes, Title Case labels.
 */

const HEADER_ROW_RE =
  /^\s*\|?\s*(?:lvl|level|rnd|round|#)\b[\s,|\t]+(?:sb|small(?:\s+blind)?|blinds?)\b/i;

const CALENDAR_DATE_LINE_RE =
  /^\s*(?:0?[1-9]|1[0-2])[\/\-](?:0?[1-9]|[12]\d|3[01])[\/\-](?:19|20)?\d{2}\b/;

const TIME_OF_DAY_ONLY_RE =
  /\b(?:doors?\s+open|start(?:\s+time)?|cards?\s+in\s+the\s+air|reg(?:istration)?\s+opens?)\b/i;

const BREAK_EVERY_NOTE_RE = /\bbreaks?\s+every\b/i;

const BREAK_KEYWORD_RE =
  /\b(?:dinner\s+break|color[\s-]*up\s+break|colour[\s-]*up\s+break|chip\s+race\s+break|break|bag\s*&\s*tag|bag\s+and\s+tag|end\s+of\s+day)\b/i;

const FLYER_MONEY_LINE_RE =
  /\b(?:buy[\s-]*in|entry(?:\s+fee)?|rebuy|add[\s-]*on|bounty|guaranteed|gtd|prize\s+pool|house\s+fee|staff\s+bonus|dealer\s+add[\s-]*on|dealer\s+appreciation)\b/i;

const FLYER_STACK_LINE_RE =
  /\b(?:starting\s+(?:stack|chips)|start\s+stack|chip\s+stack|starting\s+bankroll)\b/i;

const FLYER_DURATION_HEADER_RE =
  /^\s*(?:\d+\s*(?:min|mins|minute|minutes)\s+(?:blind\s+)?(?:levels?|blinds?|rounds?)|(?:blind\s+)?(?:levels?|blinds?|rounds?)\s*[:\-]\s*\d+\s*(?:min|mins|minute|minutes))\s*$/i;

const FLYER_LATE_REG_LINE_RE =
  /\b(?:late\s+reg(?:istration)?|reg(?:istration)?\s+(?:closes?|ends?))\b/i;

const SATELLITE_RATIO_LINE_RE = /\b1[\s-]*in[\s-]*\d+\b/i;

/**
 * Parses a chip or dollar token like "20,000", "$150", "1.5K", "2M", "-", "None" into an integer.
 * Returns `null` when the token is not a recognizable numeric chip/currency value or explicit zero token.
 */
export function parseBlindChipValue(rawToken) {
  if (rawToken === null || rawToken === undefined) return null;
  const cleaned = String(rawToken)
    .trim()
    .replace(/^[$]+/, '')
    .replace(/,/g, '')
    .trim()
    .toUpperCase();

  if (!cleaned) return null;
  if (cleaned === '-' || cleaned === '--' || cleaned === 'NONE' || cleaned === 'N/A' || cleaned === 'NO ANTE' || cleaned === '0') {
    return 0;
  }

  const match = cleaned.match(/^(\d+(?:\.\d+)?)\s*([KM])?$/);
  if (!match) return null;

  const base = Number(match[1]);
  if (!Number.isFinite(base) || base < 0) return null;
  const mult = match[2] === 'M' ? 1000000 : match[2] === 'K' ? 1000 : 1;
  return Math.round(base * mult);
}

function parseDurationToken(rawText, fallbackMinutes = null) {
  if (rawText === null || rawText === undefined) return fallbackMinutes;
  const str = String(rawText).trim();
  if (!str) return fallbackMinutes;

  // Tournament Director MM:SS format (e.g. "20:00", "15:00") - exclude "7:00 PM"
  const clockMatch = str.match(/(?:^|\s)(\d{1,3}):00(?!\s*[AP]\.?M\.?)(?:\b|$)/i);
  if (clockMatch) {
    const mins = parseInt(clockMatch[1], 10);
    if (mins >= 1 && mins <= 240) return mins;
  }

  const hrMinMatch = str.match(/(\d+)\s*(?:hr|hrs|hour|hours)\s*(?:(\d+)\s*(?:min|mins|minute|minutes|m))?/i);
  if (hrMinMatch) {
    const hrs = parseInt(hrMinMatch[1], 10) || 0;
    const mins = hrMinMatch[2] ? parseInt(hrMinMatch[2], 10) || 0 : 0;
    const total = hrs * 60 + mins;
    if (total >= 1 && total <= 360) return total;
  }

  const minMatch = str.match(/(?:^|[\s(\-:,|])(\d{1,3})\s*(?:min|mins|minute|minutes|m)\b/i);
  if (minMatch) {
    const mins = parseInt(minMatch[1], 10);
    if (mins >= 1 && mins <= 240) return mins;
  }

  const plainInt = str.match(/^\d{1,3}$/);
  if (plainInt) {
    const mins = parseInt(str, 10);
    if (mins >= 1 && mins <= 240) return mins;
  }

  return fallbackMinutes;
}

/**
 * Quote-aware CSV row splitter so values like `"1,000"` or `"20,000"` stay intact.
 */
export function splitCsvLine(line, delimiter = ',') {
  const cols = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if (ch === delimiter && !inQuotes) {
      cols.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cols.push(current.trim());
  return cols;
}

/**
 * Extracts optional flyer metadata (`$150 Buy-In`, `$125 + $25`, `20,000 Starting Stack`,
 * `$10,000 Guaranteed`, `20 Minute Levels`, `Late Reg Level 8`, `Big Blind Ante`).
 */
export function extractBlindSheetMetadata(rawText) {
  const metadata = {
    buyIn: null,
    buyinAmount: null,
    buyinFee: null,
    startingStack: null,
    guarantee: null,
    lateRegLevels: null,
    defaultDurationMinutes: null,
    isBbaHint: false,
  };

  if (!rawText || typeof rawText !== 'string') {
    return metadata;
  }

  if (/\b(?:big\s+blind\s+ante|bb\s+ante|bba)\b/i.test(rawText)) {
    metadata.isBbaHint = true;
  }

  const lines = rawText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  for (const rawLine of lines) {
    const line = rawLine.replace(/[\u2013\u2014]/g, '-');

    // Buy-in extraction: "$150 Buy-In ($125 + $25)", "Buy-In: $150", "$120 + $30 Buy-In"
    if (metadata.buyIn === null && /\b(?:buy[\s-]*in|entry)\b/i.test(line)) {
      const splitFeeMatch = line.match(/\$\s*(\d[\d,]*)\s*\+\s*\$\s*(\d[\d,]*)/);
      const totalBeforeParen = line.match(/\$\s*(\d[\d,]*)\s*(?:buy[\s-]*in|entry)/i)
        || line.match(/(?:buy[\s-]*in|entry(?:\s+fee)?)\s*[:\-]?\s*\$\s*(\d[\d,]*)/i);

      if (splitFeeMatch) {
        const baseAmt = parseBlindChipValue(splitFeeMatch[1]);
        const feeAmt = parseBlindChipValue(splitFeeMatch[2]);
        if (baseAmt && feeAmt !== null) {
          metadata.buyinAmount = baseAmt;
          metadata.buyinFee = feeAmt;
          metadata.buyIn = baseAmt + feeAmt;
        }
      } else if (totalBeforeParen) {
        const total = parseBlindChipValue(totalBeforeParen[1]);
        if (total && total > 0) {
          metadata.buyIn = total;
          metadata.buyinAmount = total;
        }
      }
    }

    // Starting stack extraction: "20,000 Starting Stack", "Starting Chips: 25,000", "30K Starting Stack"
    if (metadata.startingStack === null && /\b(?:starting\s*(?:stack|chips)|start\s*stack|chips\s*stack)\b/i.test(line)) {
      const stackBefore = line.match(/(\d[\d,.]*\s*[kKmM]?)\s*(?:starting\s*(?:stack|chips)|start\s*stack)/i);
      const stackAfter = line.match(/(?:starting\s*(?:stack|chips)|start\s*stack)\s*[:\-]?\s*(\d[\d,.]*\s*[kKmM]?)/i);
      const token = stackBefore?.[1] || stackAfter?.[1];
      const parsedStack = token ? parseBlindChipValue(token) : null;
      if (parsedStack && parsedStack >= 100) {
        metadata.startingStack = parsedStack;
      }
    }

    // Guarantee extraction: "$10,000 Guaranteed", "$5K GTD"
    if (metadata.guarantee === null && /\b(?:guaranteed|gtd|guarantee)\b/i.test(line)) {
      const gtdMatch =
        line.match(/\$\s*(\d[\d,.]*\s*[kKmM]?)\s*(?:guaranteed|gtd|guarantee)/i)
        || line.match(/(?:guaranteed|gtd|guarantee)\s*[:\-]?\s*\$\s*(\d[\d,.]*\s*[kKmM]?)/i);
      if (gtdMatch) {
        const gtd = parseBlindChipValue(gtdMatch[1]);
        if (gtd && gtd > 0) {
          metadata.guarantee = gtd;
        }
      }
    }

    // Late Registration cutoff level: "Late Reg Through Level 8", "Registration Closes After Level 6"
    if (metadata.lateRegLevels === null && FLYER_LATE_REG_LINE_RE.test(line)) {
      const lrMatch = line.match(/\b(?:level|lvl|round)\s*#?\s*(\d{1,2})\b/i);
      if (lrMatch) {
        const lr = parseInt(lrMatch[1], 10);
        if (lr >= 1 && lr <= 40) {
          metadata.lateRegLevels = lr;
        }
      }
    }

    // Flyer-wide level duration hint: "20 Minute Levels", "15 Min Blind Levels", "Blind Levels: 30 Min"
    if (metadata.defaultDurationMinutes === null) {
      const durBeforeMatch = line.match(
        /\b(\d{1,3})\s*(?:min|mins|minute|minutes)\s+(?:blind\s+)?(?:levels?|blinds?|rounds?)\b/i,
      );
      const durAfterMatch = line.match(
        /\b(?:blind\s+)?(?:levels?|blinds?|rounds?)\s*[:\-]\s*(\d{1,3})\s*(?:min|mins|minute|minutes)\b/i,
      );
      const dur = parseInt(durBeforeMatch?.[1] || durAfterMatch?.[1] || '0', 10);
      if (dur >= 3 && dur <= 180) {
        metadata.defaultDurationMinutes = dur;
      }
    }
  }

  return metadata;
}

function buildPlayingRow(levelNumber, sb, bb, ante, durationMinutes, extras = null) {
  const dur = Math.max(1, Math.round(Number(durationMinutes) || 20));
  const cleanSb = Math.round(Number(sb));
  const cleanBb = Math.round(Number(bb));
  const rawAnte = Math.max(0, Math.round(Number(ante) || 0));
  const cappedAnte = cleanBb > 0 ? Math.min(rawAnte, cleanBb) : rawAnte;
  return {
    level: levelNumber,
    small_blind: cleanSb,
    big_blind: cleanBb,
    ante: cappedAnte,
    duration: dur,
    duration_minutes: dur,
    is_break: false,
    ...(extras && extras.small_bet ? { small_bet: Number(extras.small_bet) } : {}),
    ...(extras && extras.big_bet ? { big_bet: Number(extras.big_bet) } : {}),
    ...(extras && extras.bring_in ? { bring_in: Number(extras.bring_in) } : {}),
  };
}

function buildBreakRow(durationMinutes, rawLabel = 'Break', extras = {}) {
  const dur = Math.max(1, Math.round(Number(durationMinutes) || 15));
  const cleanLabel = String(rawLabel || 'Break')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/^[,|\t\-\s]+|[,|\t\-\s]+$/g, '')
    .replace(/\s+/g, ' ')
    .slice(0, 64) || 'Break';

  return {
    level: null,
    small_blind: 0,
    big_blind: 0,
    ante: 0,
    duration: dur,
    duration_minutes: dur,
    is_break: true,
    label: cleanLabel,
    ...(extras.color_up ? { color_up: extras.color_up } : {}),
    ...(extras.is_dinner_break ? { is_dinner_break: true } : {}),
    ...(extras.is_day_break ? { is_day_break: true } : {}),
  };
}

function tryParseJsonStructure(trimmed, defaultDuration) {
  if (!trimmed.startsWith('[') && !trimmed.startsWith('{')) return null;
  try {
    const parsed = JSON.parse(trimmed);
    const arr = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.blind_structure)
        ? parsed.blind_structure
        : Array.isArray(parsed?.levels)
          ? parsed.levels
          : null;
    if (!Array.isArray(arr) || arr.length === 0) return null;

    const rows = [];
    let playLevel = 0;
    for (const item of arr) {
      if (!item || typeof item !== 'object') continue;
      const isBreak =
        Boolean(item.is_break || item.isBreak)
        || /\b(?:break|dinner|bag)\b/i.test(String(item.type || ''));
      if (isBreak) {
        const dur =
          Number(item.duration_minutes ?? item.duration ?? item.minutes ?? 15) || 15;
        const label = item.label || item.name || 'Break';
        const isDinner = Boolean(item.is_dinner_break) || /dinner/i.test(String(label));
        const isDay = Boolean(item.is_day_break) || /bag|end of day/i.test(String(label));
        rows.push(
          buildBreakRow(dur, label, {
            color_up: item.color_up ? Number(item.color_up) : null,
            is_dinner_break: isDinner,
            is_day_break: isDay,
          }),
        );
        continue;
      }

      const sb = Number(item.small_blind ?? item.small ?? item.sb ?? item.smallBlind ?? 0);
      const bb = Number(item.big_blind ?? item.big ?? item.bb ?? item.bigBlind ?? 0);
      if (!(sb > 0 && bb >= sb)) continue;
      const ante = Number(item.ante ?? item.bb_ante ?? item.big_blind_ante ?? 0);
      const dur =
        Number(item.duration_minutes ?? item.duration ?? item.minutes ?? defaultDuration)
        || defaultDuration;
      playLevel += 1;
      rows.push(buildPlayingRow(playLevel, sb, bb, ante, dur, item));
    }
    return rows.length > 0 ? rows : null;
  } catch {
    return null;
  }
}

function isLikelyPlayingLevelLine(line) {
  if (/^\s*\|?\s*(?:level|lvl|round|rnd)\s*#?\s*\d+\b/i.test(line)) {
    return true;
  }
  // Blind pair such as "300/600" or "1,000/2,000" or "1K/2K" (exclude currency "$125/$25")
  if (/(?:^|[^$\w])\d[\d,kKmM]*\s*\/\s*\d[\d,kKmM]*\b/.test(line)) {
    return true;
  }
  return false;
}

function isLikelyBreakScheduleLine(line) {
  if (BREAK_EVERY_NOTE_RE.test(line)) return false;
  if (
    /^\s*\|?\s*(?:[\-=*_]+\s*)?(?:dinner\s+break|color[\s-]*up\s+break|colour[\s-]*up\s+break|chip\s+race\s+break|break|bag\s*&\s*tag|bag\s+and\s+tag|end\s+of\s+day)\b/i.test(
      line,
    )
  ) {
    return true;
  }
  if (
    /\bbreak\b/i.test(line)
    && (
      /\b(?:dinner|(?:color|colour)[\s-]*up|chip\s+race|bag\s*&\s*tag|bag\s+and\s+tag)\b/i.test(line)
      || parseDurationToken(line, null) !== null
    )
  ) {
    return true;
  }
  return false;
}

function isNonLevelFlyerLine(line) {
  if (HEADER_ROW_RE.test(line)) return true;
  if (CALENDAR_DATE_LINE_RE.test(line)) return true;
  if (BREAK_EVERY_NOTE_RE.test(line)) return true;
  if (FLYER_DURATION_HEADER_RE.test(line)) return true;
  if (FLYER_STACK_LINE_RE.test(line)) return true;
  const isScheduleRow = isLikelyPlayingLevelLine(line) || isLikelyBreakScheduleLine(line);
  if (FLYER_MONEY_LINE_RE.test(line) && !isScheduleRow) return true;
  if (FLYER_LATE_REG_LINE_RE.test(line) && !isScheduleRow && !/\d+\s*[/\-]\s*\d+/.test(line)) return true;
  if (SATELLITE_RATIO_LINE_RE.test(line)) return true;
  if (TIME_OF_DAY_ONLY_RE.test(line) && !/\b(?:level|lvl|round)\b/i.test(line)) return true;
  // Separator lines like "--------" or "========"
  if (/^[\-=*_|\s]+$/.test(line)) return true;
  return false;
}

function parseBreakLine(line) {
  if (!BREAK_KEYWORD_RE.test(line) || BREAK_EVERY_NOTE_RE.test(line)) {
    return null;
  }
  const isDinner = /\bdinner\b/i.test(line);
  const isDay = /\b(?:bag\s*&\s*tag|bag\s+and\s+tag|end\s+of\s+day)\b/i.test(line);
  const colorUpMatch = line.match(
    /\b(?:color|colour)[\s-]*up\s*(?:the\s*)?([0-9][0-9,]*\s*k?)s?\b/i,
  );
  const colorUp = colorUpMatch ? parseBlindChipValue(colorUpMatch[1]) : null;

  let dur = parseDurationToken(line, null);
  if (dur === null && (line.includes(',') || line.includes('\t') || line.includes('|'))) {
    const sep = line.includes('\t') ? '\t' : line.includes('|') ? '|' : ',';
    const cols = splitCsvLine(line, sep).filter(Boolean);
    for (let i = cols.length - 1; i >= 0; i -= 1) {
      const candidate = parseDurationToken(cols[i], null);
      if (candidate !== null) {
        dur = candidate;
        break;
      }
    }
  }
  if (dur === null) {
    dur = isDinner ? 60 : 15;
  }

  let label = 'Break';
  if (isDay) {
    label = 'End Of Day 1 - Bag & Tag';
  } else if (isDinner) {
    label = 'Dinner Break';
  } else if (colorUp && colorUp > 0) {
    const denomLabel = colorUp >= 1000 ? `${colorUp / 1000}Ks` : `${colorUp}s`;
    label = `Break + Color Up ${denomLabel}`;
  }

  return buildBreakRow(dur, label, {
    color_up: colorUp,
    is_dinner_break: isDinner,
    is_day_break: isDay,
  });
}

function parseColumnsIntoPlayingRow(rawCols, nextLevelNumber, defaultDuration, isBbaHint) {
  const cols = rawCols
    .map((c) => String(c || '').trim())
    .filter((c) => c !== '');
  if (cols.length < 2) return null;

  // Check if one column holds combined "100/200" or "100 / 200" or "100/200/200"
  const slashIdx = cols.findIndex((c) =>
    /^\$?\d[\d,.]*\s*[kKmM]?\s*[/\-]\s*\$?\d[\d,.]*\s*[kKmM]?(?:\s*[/\-]\s*\$?\d[\d,.]*\s*[kKmM]?)?$/.test(c),
  );

  if (slashIdx >= 0) {
    const parts = cols[slashIdx].split(/[/\-]/).map((p) => parseBlindChipValue(p));
    const sb = parts[0];
    const bb = parts[1];
    if (!(sb > 0 && bb >= sb)) return null;

    let ante = null;
    let dur = null;
    if (parts.length >= 3 && parts[2] !== null) {
      if (parts[2] <= bb) {
        ante = parts[2];
      } else if (parts[2] >= 5 && parts[2] <= 180) {
        dur = parts[2];
      }
    }

    for (let i = slashIdx + 1; i < cols.length; i += 1) {
      const col = cols[i];
      if (dur === null && /\b(?:min|mins|minute|minutes|m)\b|:\d{2}$/i.test(col)) {
        dur = parseDurationToken(col, null);
        continue;
      }
      if (ante === null) {
        const parsedAnte = parseBlindChipValue(col);
        if (parsedAnte !== null && parsedAnte <= bb) {
          ante = parsedAnte;
          continue;
        }
        if (dur === null && parsedAnte !== null && parsedAnte > bb && parsedAnte >= 5 && parsedAnte <= 180) {
          dur = parsedAnte;
          continue;
        }
      }
      if (dur === null) {
        const parsedDur = parseDurationToken(col, null);
        if (parsedDur !== null) {
          dur = parsedDur;
        }
      }
    }

    const resolvedAnte = ante !== null ? ante : isBbaHint ? bb : 0;
    const resolvedDur = dur !== null ? dur : defaultDuration;
    return buildPlayingRow(nextLevelNumber, sb, bb, resolvedAnte, resolvedDur);
  }

  // Pure column layouts:
  //   5+ cols: [level, sb, bb, ante, duration]
  //   4 cols:  [level, sb, bb, duration] OR [sb, bb, ante, duration]
  //   3 cols:  [level, sb, bb] OR [sb, bb, duration]
  const cleanFirst = cols[0].replace(/^(?:level|lvl|round|rnd|#)\s*/i, '');
  const firstNum = parseBlindChipValue(cleanFirst);

  if (cols.length >= 5) {
    const sb = parseBlindChipValue(cols[1]);
    const bb = parseBlindChipValue(cols[2]);
    const anteVal = parseBlindChipValue(cols[3]);
    const dur = parseDurationToken(cols[4], defaultDuration);
    if (sb > 0 && bb >= sb) {
      const ante = anteVal !== null ? Math.min(anteVal, bb) : isBbaHint ? bb : 0;
      return buildPlayingRow(nextLevelNumber, sb, bb, ante, dur);
    }
  }

  if (cols.length === 4) {
    const c1 = parseBlindChipValue(cols[1]);
    const c2 = parseBlindChipValue(cols[2]);
    const lastHasMinUnit = /\b(?:min|mins|minute|minutes|m)\b|:\d{2}$/i.test(cols[3]);
    const lastDur = parseDurationToken(cols[3], null);
    const c3Chip = parseBlindChipValue(cols[3]);

    // Case A: [level, sb, bb, duration] e.g. "1, 100, 200, 20", "1, 10, 20, 30", or "1  100  200  20 min"
    const looksLikeLevelFirst =
      firstNum !== null
      && firstNum >= 1
      && firstNum <= 60
      && c1 !== null
      && c1 > 0
      && (firstNum < c1 || /^level|lvl|round|#/i.test(cols[0]))
      && c2 !== null
      && c2 >= c1;

    if (
      looksLikeLevelFirst
      && (
        lastHasMinUnit
        || (lastDur !== null && lastDur <= 180 && (lastDur < c2 || (lastDur > c2 && lastDur >= 5)))
      )
    ) {
      const ante = isBbaHint ? c2 : 0;
      return buildPlayingRow(nextLevelNumber, c1, c2, ante, lastDur || defaultDuration);
    }

    // Case B: [level, sb, bb, ante] (no duration column, e.g. PokerAtlas 4-col table when header says 20 Min Levels)
    if (looksLikeLevelFirst && !lastHasMinUnit && c3Chip !== null && (c3Chip === 0 || c3Chip === c2 || c3Chip === c1)) {
      return buildPlayingRow(nextLevelNumber, c1, c2, c3Chip, defaultDuration);
    }

    // Case C: [sb, bb, ante, duration] e.g. "100, 200, 200, 15"
    if (firstNum !== null && firstNum > 0 && c1 !== null && c1 >= firstNum && c2 !== null && c2 <= c1) {
      return buildPlayingRow(nextLevelNumber, firstNum, c1, c2, lastDur || defaultDuration);
    }
  }

  if (cols.length === 3) {
    const c1 = parseBlindChipValue(cols[1]);
    const c2 = parseBlindChipValue(cols[2]);
    const lastDur = parseDurationToken(cols[2], null);

    // [level, sb, bb]
    if (
      firstNum !== null
      && firstNum >= 1
      && firstNum <= 60
      && c1 !== null
      && c1 > 0
      && firstNum < c1
      && c2 !== null
      && c2 >= c1
    ) {
      const ante = isBbaHint ? c2 : 0;
      return buildPlayingRow(nextLevelNumber, c1, c2, ante, defaultDuration);
    }

    // [sb, bb, duration]
    if (firstNum !== null && firstNum > 0 && c1 !== null && c1 >= firstNum && lastDur !== null) {
      const ante = isBbaHint ? c1 : 0;
      return buildPlayingRow(nextLevelNumber, firstNum, c1, ante, lastDur);
    }
  }

  return null;
}

function parseFreeformPlayingLine(line, nextLevelNumber, defaultDuration, isBbaHint) {
  // Reject explicit pure clock times like "7:00 PM"
  if (/^\s*\d{1,2}:\d{2}\s*[AP]\.?M\.?\s*$/i.test(line)) return null;

  // Strip leading "Level 1:", "Lvl 2 -", "Round 3.", "1)", "#1" so level index isn't mistaken for SB
  const stripped = line
    .replace(/^\s*(?:(?:level|lvl|round|rnd)\s*#?\s*\d+\s*[:.\-)\]]?\s*|#?\d{1,2}\s*[.):\]]\s+)/i, '')
    .trim();

  // Pattern A: Triple blind+ante shorthand "100/200/200 - 15 min" or "100-200-200 20m"
  const tripleMatch = stripped.match(
    /(?:^|\s)\$?(\d[\d,.]*\s*[kKmM]?)\s*([/\-])\s*\$?(\d[\d,.]*\s*[kKmM]?)\s*\2\s*\$?(\d[\d,.]*\s*[kKmM]?|-)(?=$|[\s(\-:,|])/,
  );
  if (tripleMatch) {
    const sb = parseBlindChipValue(tripleMatch[1]);
    const bb = parseBlindChipValue(tripleMatch[3]);
    const thirdVal = parseBlindChipValue(tripleMatch[4]);
    if (sb > 0 && bb >= sb && thirdVal !== null) {
      const remainder = stripped.slice(tripleMatch.index + tripleMatch[0].length);
      if (thirdVal <= bb) {
        const dur = parseDurationToken(remainder, defaultDuration);
        return buildPlayingRow(nextLevelNumber, sb, bb, thirdVal, dur);
      }
      const explicitDur = parseDurationToken(remainder, null);
      if (explicitDur === null && thirdVal >= 5 && thirdVal <= 180) {
        return buildPlayingRow(nextLevelNumber, sb, bb, isBbaHint ? bb : 0, thirdVal);
      }
      return buildPlayingRow(nextLevelNumber, sb, bb, isBbaHint ? bb : 0, explicitDur ?? defaultDuration);
    }
  }

  // Pattern B: Standard SB/BB pair "100/200 (200) 20m", "100 / 200 Ante 200 15 min", "100-200 BBA 20:00"
  const pairMatch = stripped.match(
    /(?:^|\s)\$?(\d[\d,.]*\s*[kKmM]?)\s*[/\-]\s*\$?(\d[\d,.]*\s*[kKmM]?)(?=$|[\s(\-:,|])/,
  );
  if (pairMatch) {
    const sb = parseBlindChipValue(pairMatch[1]);
    const bb = parseBlindChipValue(pairMatch[2]);
    if (!(sb > 0 && bb >= sb)) return null;

    // Guard against small ratio / non-chip patterns without level prefix if line has currency unrelated words
    if (line.includes('$') && !/\b(?:level|lvl|round|ante|bba|min|mins|minutes)\b/i.test(line) && sb < 5) {
      return null;
    }

    const afterBlinds = stripped.slice(pairMatch.index + pairMatch[0].length);

    let ante = null;
    let consumedParenText = null;
    let inferredParenDuration = null;

    if (/\b(?:no\s+ante|ante\s*[:=]?\s*(?:0|none|-))\b/i.test(afterBlinds)) {
      ante = 0;
    } else {
      const parenMatch = afterBlinds.match(
        /\(\s*((?:bb\s*ante|bba|ante)\s*[:=]?\s*)?(\$?\d[\d,.]*\s*[kKmM]?|-)\s*\)/i,
      );
      const namedAnteMatch = afterBlinds.match(
        /\b(?:bb\s*ante|bba|ante)\s*[:=]?\s*(\$?\d[\d,.]*\s*[kKmM]?)\b/i,
      );
      const parenRawVal = parenMatch ? String(parenMatch[2] || '').trim() : '';
      const parenLooksLikeMinutesUnit =
        !parenMatch?.[1] && /^\d+\s*m$/i.test(parenRawVal) && /m$/.test(parenRawVal);

      if (parenMatch && !parenLooksLikeMinutesUnit) {
        const hasExplicitAnteKeyword = Boolean(parenMatch[1]);
        const candidate = parseBlindChipValue(parenMatch[2]);
        if (candidate !== null && candidate <= bb) {
          ante = candidate;
          consumedParenText = parenMatch[0];
        } else if (candidate !== null && candidate > bb) {
          consumedParenText = parenMatch[0];
          if (hasExplicitAnteKeyword) {
            ante = bb;
          } else if (candidate >= 5 && candidate <= 180) {
            inferredParenDuration = candidate;
          }
        }
      } else if (namedAnteMatch) {
        const candidate = parseBlindChipValue(namedAnteMatch[1]);
        if (candidate !== null) {
          ante = candidate <= bb ? candidate : bb;
        }
      }

      if (ante === null && (/\bbba\b/i.test(afterBlinds) || isBbaHint)) {
        ante = bb;
      }
    }

    // Remove only the consumed parenthetical token before searching for duration
    const withoutConsumedParen = consumedParenText
      ? afterBlinds.replace(consumedParenText, ' ')
      : afterBlinds;
    let dur = parseDurationToken(withoutConsumedParen, null);
    if (dur === null) {
      const trailingBareInt = withoutConsumedParen.match(/^[\s\-:|,]*(\d{1,3})\s*$/);
      if (trailingBareInt) {
        const mins = parseInt(trailingBareInt[1], 10);
        if (mins >= 5 && mins <= 180) {
          dur = mins;
        }
      }
    }
    if (dur === null && inferredParenDuration !== null) {
      dur = inferredParenDuration;
    }
    if (dur === null) {
      dur = defaultDuration;
    }

    return buildPlayingRow(nextLevelNumber, sb, bb, ante !== null ? ante : 0, dur);
  }

  return null;
}

/**
 * Parses raw flyer text, CSV/TSV rows, PokerAtlas structure tables, JSON, or
 * Tournament Director (TDT) text into Club Commander's exact blind-level array:
 *   `[{ level, small_blind, big_blind, ante, duration, duration_minutes, is_break }]`
 */
export function parseBlindStructureText(rawText, options = {}) {
  const { levels } = parseBlindStructureFlyer(rawText, options);
  return levels;
}

/**
 * Full flyer + blind structure parser returning `{ levels, metadata, playLevelCount, breakCount, warnings }`.
 */
export function parseBlindStructureFlyer(rawText, options = {}) {
  const warnings = [];
  const metadata = extractBlindSheetMetadata(rawText);
  const rawOptionDefault = Number(
    options?.defaultDuration ?? options?.defaultDurationMinutes ?? options?.fallbackDuration,
  );
  const fallbackDuration =
    Number.isFinite(rawOptionDefault) && rawOptionDefault >= 1
      ? Math.round(rawOptionDefault)
      : 20;
  const defaultDuration =
    options?.forceDefaultDuration === true
    && Number.isFinite(rawOptionDefault)
    && rawOptionDefault >= 1
      ? Math.round(rawOptionDefault)
      : metadata.defaultDurationMinutes || fallbackDuration;
  const isBbaHint = Boolean(options?.defaultBba) || metadata.isBbaHint;

  if (!rawText || typeof rawText !== 'string' || !rawText.trim()) {
    return {
      levels: [],
      metadata,
      playLevelCount: 0,
      breakCount: 0,
      warnings: ['Paste A Blind Sheet, CSV, PokerAtlas Table, Or Flyer Text First.'],
    };
  }

  const trimmed = rawText.trim();
  const jsonLevels = tryParseJsonStructure(trimmed, defaultDuration);
  if (jsonLevels) {
    const playLevelCount = jsonLevels.filter((r) => !r.is_break).length;
    const breakCount = jsonLevels.length - playLevelCount;
    return {
      levels: jsonLevels,
      metadata,
      playLevelCount,
      breakCount,
      warnings,
    };
  }

  const rawLines = trimmed
    .split(/\r?\n/)
    .map((l) => l.replace(/[\u2013\u2014]/g, '-').trim())
    .filter(Boolean);

  const levels = [];
  let playLevel = 0;

  for (const line of rawLines) {
    if (isNonLevelFlyerLine(line)) {
      continue;
    }

    const breakRow = parseBreakLine(line);
    if (breakRow) {
      levels.push(breakRow);
      continue;
    }

    // 1. Pipe-delimited Markdown / Forum table row: "| 1 | 100 | 200 | 200 | 20 |"
    if (line.includes('|')) {
      const pipeCols = line
        .replace(/^\||\|$/g, '')
        .split('|')
        .map((c) => c.trim());
      const pipeParsed = parseColumnsIntoPlayingRow(pipeCols, playLevel + 1, defaultDuration, isBbaHint);
      if (pipeParsed) {
        playLevel += 1;
        levels.push(pipeParsed);
        continue;
      }
    }

    // 2. Tab-delimited TSV / PokerAtlas copied table row
    if (line.includes('\t')) {
      const tabCols = line.split('\t').map((c) => c.trim());
      const tabParsed = parseColumnsIntoPlayingRow(tabCols, playLevel + 1, defaultDuration, isBbaHint);
      if (tabParsed) {
        playLevel += 1;
        levels.push(tabParsed);
        continue;
      }
    }

    // 3. Comma-delimited CSV row (only when not a plain freeform sentence with thousands commas like "Level 1: 1,000/2,000 (2,000) 20m")
    const hasUnquotedSlashBlinds = /\d[\d,]*\s*[/]\s*\d[\d,]*/.test(line) && !/^[^/]+,[^/]+,/.test(line);
    if (line.includes(',') && !hasUnquotedSlashBlinds) {
      const csvCols = splitCsvLine(line, ',');
      if (csvCols.length >= 3) {
        const csvParsed = parseColumnsIntoPlayingRow(csvCols, playLevel + 1, defaultDuration, isBbaHint);
        if (csvParsed) {
          playLevel += 1;
          levels.push(csvParsed);
          continue;
        }
      }
    }

    // 4. Freeform TDT / Flyer text ("Level 1: 100/200 (200) 20m", "100/200/200 - 15 min")
    const freeformParsed = parseFreeformPlayingLine(line, playLevel + 1, defaultDuration, isBbaHint);
    if (freeformParsed) {
      playLevel += 1;
      levels.push(freeformParsed);
      continue;
    }

    // 5. Multi-space or single-space PokerAtlas numeric table row ("1  100  200  200  20 min" or "1 100 200 - 20")
    const multiSpaceCols = line.split(/\s{2,}/).filter(Boolean);
    if (multiSpaceCols.length >= 3) {
      const spaceParsed = parseColumnsIntoPlayingRow(multiSpaceCols, playLevel + 1, defaultDuration, isBbaHint);
      if (spaceParsed) {
        playLevel += 1;
        levels.push(spaceParsed);
        continue;
      }
    }

    // Single-space numeric row fallback: e.g. "1 100 200 200 20" or "1 100 200 - 20m"
    const wsTokens = line.split(/\s+/).filter(Boolean);
    if (wsTokens.length >= 4 && wsTokens.length <= 6 && /^\d{1,2}$/.test(wsTokens[0])) {
      let mergedTokens = wsTokens;
      // Merge trailing ["20", "min"] into ["20 min"]
      if (
        wsTokens.length >= 5
        && /^\d{1,3}$/.test(wsTokens[wsTokens.length - 2])
        && /^(?:min|mins|minute|minutes|m)$/i.test(wsTokens[wsTokens.length - 1])
      ) {
        mergedTokens = [
          ...wsTokens.slice(0, -2),
          `${wsTokens[wsTokens.length - 2]} ${wsTokens[wsTokens.length - 1]}`,
        ];
      }
      const singleSpaceParsed = parseColumnsIntoPlayingRow(
        mergedTokens,
        playLevel + 1,
        defaultDuration,
        isBbaHint,
      );
      if (singleSpaceParsed) {
        playLevel += 1;
        levels.push(singleSpaceParsed);
        continue;
      }
    }

    warnings.push(`Skipped Non-Structure Line: "${line.slice(0, 56)}"`);
  }

  const breakCount = levels.length - playLevel;
  return {
    levels,
    metadata,
    playLevelCount: playLevel,
    breakCount,
    warnings,
  };
}

export default parseBlindStructureText;
