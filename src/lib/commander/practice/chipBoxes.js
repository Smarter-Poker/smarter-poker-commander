/**
 * Player chip vault boxes of the practice room (the rules of
 * pages/api/cashier/player-boxes.js). A box holds the player's own chips: it
 * never moves the ledger, and its balance is always the sum of its history.
 */
import { roundMoney } from '../cageReport';
import { sanitizeBreakdown } from '../chipFillRules';
import { DAY_MS, MEMBER_ID_RE, nameOf, ok, refuse, text } from './answers';

const KEY_RE = /^[A-Za-z0-9_.:-]{4,200}$/;

export function chipBoxes(room) {
  const { members, cashier, at, newId, findMember, finish } = room;
  const actor = cashier.display_name;
  const open = (box_number, member, player_name, amount) => ({
    id: newId(), box_number, player_name, member_id: member?.id || null, balance: amount, status: 'active', opened_at: at(-3 * DAY_MS), chips_breakdown: null, updated_at: at(-3 * DAY_MS), updated_by: 'Practice Manager',
    history: [{ at: at(-3 * DAY_MS), action: 'deposit', amount, actor: 'Practice Manager', note: '', chips_breakdown: null }],
  });
  const winnie = members.find((m) => m.first_name === 'Winnie');
  const boxes = [open('12', winnie, nameOf(winnie), 1000), open('7', null, 'Nora Name-Only', 250)];
  const total = () => roundMoney(boxes.reduce((sum, box) => sum + box.balance, 0));
  const all = (extra = {}) => ({ boxes, total_vault_balance: total(), ...extra });

  const readBoxes = () => ok(all());

  function workBoxes(body, headers) {
    const { action, box_id } = body;
    if (!['deposit', 'withdraw', 'close'].includes(action)) return refuse(400, 'Invalid Vault Action');
    const key = String(headers['x-idempotency-key'] || body.idempotency_key || '').trim();
    if (key && !KEY_RE.test(key)) return refuse(400, 'Invalid Idempotency Key Format');
    const number = String(body.box_number ?? '').trim().slice(0, 32);
    const same = (box) => Boolean(number) && box.box_number.toLowerCase() === number.toLowerCase();
    const player = text(body.player_name, 120);
    let amount = 0;
    if (action !== 'close') {
      amount = Number(body.amount);
      if (!Number.isFinite(amount) || amount < 0.01 || amount > 500000) return refuse(400, 'Amount Must Be Between $0.01 And $500,000');
      amount = roundMoney(amount);
    }
    for (const box of key ? boxes : []) {
      const receipt = box.history.find((h) => h.idempotency_key === key);
      if (!receipt) continue;
      const matches = receipt.action === action && (action === 'close' || receipt.amount === amount) && (!box_id || box.id === String(box_id)) && (!number || same(box));
      return matches ? ok(all({ box, replayed: true, idempotency_key: key, receipt }), { replayed: true }) : refuse(409, 'Idempotency Key Was Already Used For A Different Vault Transaction', 'IDEMPOTENCY_KEY_CONFLICT');
    }
    let box = boxes.find((b) => (box_id && b.id === String(box_id)) || same(b)) || null;
    // A closed box belongs to nobody: a deposit opens it again for the player named here.
    const reopened = action === 'deposit' && box?.status === 'closed' ? box : null;
    if (reopened && !player) return refuse(400, 'This Box Is Closed. Enter The New Holder\'s Name To Open It', 'BOX_CLOSED');
    if (reopened) box = null;
    let memberId = null;
    if (action === 'deposit' && body.member_id) {
      memberId = String(body.member_id).trim().toLowerCase();
      if (!MEMBER_ID_RE.test(memberId)) return refuse(400, 'Invalid Member Card', 'INVALID_MEMBER');
      if (!findMember(memberId)) return refuse(404, 'Member Not Found At This Venue', 'MEMBER_NOT_FOUND');
    }
    if (box?.member_id && memberId && box.member_id !== memberId) return refuse(409, 'This Box Belongs To Another Member. Check The Box Number.', 'BOX_BELONGS_TO_ANOTHER_MEMBER');
    // A box with a name only: whose it is must be confirmed before money leaves or a member is attached.
    const unclaimed = Boolean(box) && !box.member_id && (action !== 'deposit' || Boolean(memberId));
    if (unclaimed && body.identity_confirmed !== true) return refuse(409, 'This Box Has A Name Only. Confirm The Player\'s Identity First.', 'IDENTITY_CONFIRMATION_REQUIRED');
    if (!box && action !== 'deposit') return refuse(404, 'Player Box Not Found');
    if (!box && !reopened && (!number || !player)) return refuse(400, 'Box Number And Player Name Are Required');
    if (action === 'withdraw' && amount > box.balance) return refuse(400, 'Insufficient Box Balance');
    const previous_holder = reopened?.player_name;
    if (reopened) box = Object.assign(reopened, { player_name: player, member_id: memberId, opened_at: at(), closed_at: null });
    else if (!box) {
      box = { id: newId(), box_number: number, player_name: player, member_id: memberId, balance: 0, status: 'active', opened_at: at(), chips_breakdown: null, history: [] };
      boxes.push(box);
    } else if (action === 'deposit' && !box.member_id) Object.assign(box, { player_name: player || box.player_name, member_id: memberId });
    if (action === 'close') amount = box.balance;
    const chips_breakdown = sanitizeBreakdown(body.chips_breakdown);
    const receipt = {
      at: at(), action, ...(reopened ? { reopened_for: player, previous_holder } : {}), amount, actor, note: text(body.note, 300) || (action === 'close' ? 'Box Closed' : ''), chips_breakdown,
      ...(key ? { idempotency_key: key } : {}), ...(unclaimed ? { identity_confirmed_by: actor } : {}),
    };
    box.history.push(receipt);
    Object.assign(box, {
      balance: roundMoney(action === 'deposit' ? box.balance + amount : box.balance - amount), chips_breakdown: chips_breakdown || box.chips_breakdown, updated_at: at(), updated_by: actor,
      ...(action === 'deposit' ? { status: 'active' } : {}), ...(action === 'close' ? { status: 'closed', closed_at: at() } : {}),
    });
    finish('box');
    return ok(all({ box, ...(key ? { idempotency_key: key, receipt } : {}) }));
  }

  return { readBoxes, workBoxes, boxes };
}
