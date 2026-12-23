/**
 * Who may merge two desk lists, name a main game or undo a merge.
 *
 * The room chooses the roles (desk_customization.mergeRoles). Owners and
 * managers always may; a room that has chosen nothing keeps the supervisor
 * roles these actions have always asked for. Only roles roleGuard.js knows can
 * be chosen. Pure, except loadMergeRoles.
 */
import * as roleGuard from './roleGuard';

const { MANAGER_ROLES, SUPERVISOR_ROLES } = roleGuard;

/** Every role name roleGuard.js lists, in a stable order. */
export const KNOWN_STAFF_ROLES = Object.freeze([...new Set(
  Object.entries(roleGuard)
    .filter(([name, value]) => /_ROLES$/.test(name) && Array.isArray(value))
    .flatMap(([, value]) => value)
    .filter(role => typeof role === 'string')
)]);

/** Roles that may always merge, whatever the room chose. */
export const MERGE_ALWAYS_ROLES = Object.freeze([...MANAGER_ROLES]);

/** The roles a room can switch on or off, in the order the settings show them. */
export const MERGE_ROLE_CHOICES = Object.freeze(KNOWN_STAFF_ROLES.filter(role => !MERGE_ALWAYS_ROLES.includes(role)));

/** What a room that has chosen nothing gets. */
export const DEFAULT_MERGE_ROLE_CHOICES = Object.freeze(SUPERVISOR_ROLES.filter(role => !MERGE_ALWAYS_ROLES.includes(role)));

const ROLE_TITLES = { dualrate: 'Dual Rate', gm: 'General Manager', floor: 'Floor', brush: 'Brush', cashier: 'Cashier', security: 'Security', dealer: 'Dealer' };
export const mergeRoleTitle = role => ROLE_TITLES[role] || String(role || '').replace(/^./, letter => letter.toUpperCase());

/**
 * A stored or submitted mergeRoles value as a clean list of the roles a room
 * can choose, or null when it is not a list of known role names.
 */
export function cleanMergeRoles(value) {
  if (!Array.isArray(value)) return null;
  const roles = [];
  for (const raw of value) {
    if (typeof raw !== 'string') return null;
    const role = raw.trim().toLowerCase();
    if (!KNOWN_STAFF_ROLES.includes(role)) return null;
    if (!MERGE_ALWAYS_ROLES.includes(role) && !roles.includes(role)) roles.push(role);
  }
  return MERGE_ROLE_CHOICES.filter(role => roles.includes(role));
}

/** The roles the settings show as switched on. */
export function chosenMergeRoles(deskCustomization) {
  return cleanMergeRoles(deskCustomization?.mergeRoles) ?? [...DEFAULT_MERGE_ROLE_CHOICES];
}

/** Every role that may merge in a room with this desk customization. */
export function mergeRoles(deskCustomization) {
  return [...MERGE_ALWAYS_ROLES, ...chosenMergeRoles(deskCustomization)];
}

/** The settings validation message for a mergeRoles value, or null when it is acceptable. */
export function mergeRolesError(value) {
  if (value === undefined) return null;
  return cleanMergeRoles(value) === null ? 'Merge Roles Must Be A List Of Staff Roles' : null;
}

/** Reads the room's choice. A failed read throws: the caller must not guess who may sign. */
export async function loadMergeRoles(db, venueId) {
  const { data, error } = await db.from('commander_venue_settings').select('desk_customization')
    .eq('venue_id', venueId).maybeSingle();
  if (error) throw error;
  return mergeRoles(data?.desk_customization);
}
