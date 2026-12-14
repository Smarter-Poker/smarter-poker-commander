/**
 * TOURNAMENT CLOCK GRID (Clock Builder Phase 3, 2026-12-13)
 *
 * Free placement on a fixed snap grid. Pure geometry, no React and no tile
 * registry, so the layout validator, the board and the editor share one set
 * of rules:
 *  - The board is CLOCK_GRID_COLS by CLOCK_GRID_ROWS cells. A cell is stored
 *    as [x, y, w, h] in whole cells, so every frame snaps to the same lines.
 *  - The timer is the hero: it can never be smaller than its minimum, and the
 *    blinds panel and the QR code have minimums of their own.
 *  - No two cells overlap and every cell stays inside the board.
 * A move or resize that would break a rule is refused and the grid is left
 * as it was, so an editor can report why instead of drawing a broken board.
 */

export const CLOCK_GRID_COLS = 12;
export const CLOCK_GRID_ROWS = 8;
// Parts of the board that are not tiles but still take a place on the grid.
export const CLOCK_GRID_SYSTEM = Object.freeze(['timer', 'blinds', 'qr']);
export const CLOCK_GRID_SYSTEM_LABELS = Object.freeze({ timer: 'Timer', blinds: 'Current Blinds', qr: 'QR Code' });

const MIN = Object.freeze({
  timer: Object.freeze({ w: 5, h: 3 }),
  blinds: Object.freeze({ w: 4, h: 2 }),
  qr: Object.freeze({ w: 2, h: 1 }),
  strip: Object.freeze({ w: 4, h: 1 }),
  tile: Object.freeze({ w: 2, h: 1 }),
});
const STRIP_FORMS = new Set(['leaders', 'ticker']);

/** Smallest cell an item may take. `form` is the tile's board form (strips need width). */
export function clockGridMin(id, form) {
  if (MIN[id] && CLOCK_GRID_SYSTEM.includes(id)) return MIN[id];
  return STRIP_FORMS.has(form) ? MIN.strip : MIN.tile;
}

const whole = value => Number.isInteger(value);
/** A stored cell, or null when it is not four whole numbers inside the board at least `min` in size. */
export function cleanGridCell(raw, min = MIN.tile) {
  if (!Array.isArray(raw) || raw.length !== 4 || !raw.every(whole)) return null;
  const [x, y, w, h] = raw;
  if (x < 0 || y < 0 || w < min.w || h < min.h || x + w > CLOCK_GRID_COLS || y + h > CLOCK_GRID_ROWS) return null;
  return [x, y, w, h];
}

export const gridCellsOverlap = (a, b) => a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3];

const fits = (cells, id, cell) => Object.entries(cells).every(([other, box]) => other === id || !gridCellsOverlap(cell, box));

/** The first free place (row by row) for a w by h cell, or null when the board has no room. */
export function findGridSpace(cells, w, h) {
  for (let y = 0; y + h <= CLOCK_GRID_ROWS; y++) {
    for (let x = 0; x + w <= CLOCK_GRID_COLS; x++) {
      const cell = [x, y, w, h];
      if (fits(cells, null, cell)) return cell;
    }
  }
  return null;
}

/**
 * Validate stored cells. `items` lists every id that must be on the grid, in
 * priority order (timer and blinds first), each with its minimum. A cell that
 * is missing, malformed, too small or overlapping one already accepted is
 * placed again in the first free space at its minimum size; an item with no
 * room left is reported in `dropped`. Without valid timer and blinds cells the
 * grid is unusable and null is returned.
 */
export function cleanClockGrid(raw, items) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const source = raw.cells && typeof raw.cells === 'object' && !Array.isArray(raw.cells) ? raw.cells : null;
  if (!source) return null;
  const cells = {};
  const retry = [];
  for (const { id, min } of items) {
    const cell = cleanGridCell(source[id], min);
    if (cell && fits(cells, id, cell)) cells[id] = cell;
    else retry.push({ id, min });
  }
  if (!cells.timer || !cells.blinds) return null;
  const dropped = [];
  for (const { id, min } of retry) {
    const cell = findGridSpace(cells, min.w, min.h);
    if (cell) cells[id] = cell; else dropped.push(id);
  }
  return { grid: { cols: CLOCK_GRID_COLS, rows: CLOCK_GRID_ROWS, cells }, dropped };
}

/**
 * Move one cell by whole cells. Returns { grid, ok, reason }: a move off the
 * board or onto another frame leaves the grid unchanged with a reason.
 */
export function moveGridCell(grid, id, dx, dy) {
  const cell = grid?.cells?.[id];
  if (!cell) return { grid, ok: false, reason: 'missing' };
  const next = [cell[0] + dx, cell[1] + dy, cell[2], cell[3]];
  if (next[0] < 0 || next[1] < 0 || next[0] + next[2] > CLOCK_GRID_COLS || next[1] + next[3] > CLOCK_GRID_ROWS) return { grid, ok: false, reason: 'edge' };
  if (!fits(grid.cells, id, next)) return { grid, ok: false, reason: 'taken' };
  return { grid: { ...grid, cells: { ...grid.cells, [id]: next } }, ok: true };
}

/** Grow or shrink one cell from its top left corner, never below `min`. Same result shape as moveGridCell. */
export function resizeGridCell(grid, id, dw, dh, min = MIN.tile) {
  const cell = grid?.cells?.[id];
  if (!cell) return { grid, ok: false, reason: 'missing' };
  const next = [cell[0], cell[1], cell[2] + dw, cell[3] + dh];
  if (next[2] < min.w || next[3] < min.h) return { grid, ok: false, reason: 'minimum' };
  if (next[0] + next[2] > CLOCK_GRID_COLS || next[1] + next[3] > CLOCK_GRID_ROWS) return { grid, ok: false, reason: 'edge' };
  if (!fits(grid.cells, id, next)) return { grid, ok: false, reason: 'taken' };
  return { grid: { ...grid, cells: { ...grid.cells, [id]: next } }, ok: true };
}

/** Split `total` rows between items with these weights, each at least one row. */
function splitRows(total, weights) {
  if (!weights.length) return [];
  const sum = weights.reduce((a, b) => a + b, 0) || 1;
  const rows = weights.map(w => Math.max(1, Math.floor((total * w) / sum)));
  let spare = total - rows.reduce((a, b) => a + b, 0);
  for (let i = 0; spare > 0; i = (i + 1) % rows.length, spare--) rows[i]++;
  for (let i = rows.length - 1; spare < 0 && i >= 0; i--) while (rows[i] > 1 && spare < 0) { rows[i]--; spare++; }
  return rows;
}

/**
 * The four-zone board as a grid, in one step: left rail, timer over blinds,
 * right rail, and the bottom strip beside the QR code on the last row.
 * `zones` holds the rail and strip tile ids; `weight(id)` is how much height a
 * tile takes in its rail (lists more than single numbers).
 */
export function gridFromZones({ left = [], right = [], bottom = [] }, weight = () => 1) {
  const cells = {};
  const lastRow = CLOCK_GRID_ROWS - 1;
  const leftW = left.length ? 3 : 0, rightW = right.length ? 3 : 0;
  const centerX = leftW, centerW = CLOCK_GRID_COLS - leftW - rightW;
  // Without a strip the left rail and the clock reach the last row; the QR keeps the bottom right corner.
  const tall = bottom.length ? lastRow : CLOCK_GRID_ROWS;
  const rightRows = lastRow;
  const place = (ids, x, w, rows) => {
    let y = 0;
    splitRows(rows, ids.map(weight)).forEach((h, i) => { cells[ids[i]] = [x, y, w, h]; y += h; });
  };
  place(left, 0, leftW, tall);
  place(right, CLOCK_GRID_COLS - rightW, rightW, rightRows);
  // The clock reaches the last row only when the QR can sit under the right rail instead.
  const centerRows = !bottom.length && rightW ? CLOCK_GRID_ROWS : lastRow;
  const blindsH = centerRows >= CLOCK_GRID_ROWS ? 3 : 2;
  cells.timer = [centerX, 0, centerW, centerRows - blindsH];
  cells.blinds = [centerX, centerRows - blindsH, centerW, blindsH];
  if (bottom.length) cells[bottom[0]] = [0, lastRow, CLOCK_GRID_COLS - 3, 1];
  cells.qr = [CLOCK_GRID_COLS - 3, lastRow, 3, 1];
  return { cols: CLOCK_GRID_COLS, rows: CLOCK_GRID_ROWS, cells };
}
