/**
 * Player rewards strings, English and Spanish (Phase 4, 2026-12-14).
 *
 * For Check My Rewards and the kiosk rewards view only. The player's choice is
 * kept on the device under the player language key (`commander_ui_lang`, the
 * same key the kiosk language buttons write). Staff language
 * (`commander_staff_lang`, staff-es.json) is never read here: a player screen
 * must not change language because a staff member once used this device.
 */
import { getCommanderLang, setCommanderLang } from './i18n';

export const PLAYER_REWARD_LANGS = Object.freeze(['en', 'es']);

const EN = {
  earnedRewards: 'Earned Venue Rewards',
  loading: 'Loading Venue Rewards...',
  retry: 'Retry',
  notActiveTitle: 'Earned Rewards Program Not Active',
  notActiveBody: 'This Room Does Not Currently Have An Active Earned Venue Rewards Program Published.',
  pointsPerHour: '{n} Points Per Hour',
  perTournament: '+{n} Pts Per Tournament',
  cadence_lifetime: 'Lifetime Points',
  cadence_annual: 'Resets Annually',
  cadence_quarterly: 'Resets Quarterly',
  cadence_monthly: 'Resets Monthly',
  seasonTomorrow: 'Season Resets Tomorrow',
  seasonDays: 'Season Resets In {n} Days',
  startingTier: 'Starting Tier',
  tierPoints: '{n} Points',
  checkTitle: 'Check My Points & Tier',
  checkHint: 'Enter The Code Printed On Your Club Member Card QR (Example: CMD-100-AB12CD) Or Use Your Signed-In Smarter.Poker Account.',
  codePlaceholder: 'Enter Member Card QR Code',
  checkButton: 'Check My Rewards',
  checkSignedIn: 'Check With Signed-In Account',
  portal: 'View Full Player Portal',
  welcomeBack: 'Welcome Back, {name}',
  pointsLine: '{tier} · {n} Points',
  hoursTracked: '{n} Hours Tracked',
  progressTo: 'Progress To {tier}',
  ptsLeft: '{n} Pts',
  hrsLeft: ' (~{n} Hrs Left)',
  topTier: 'Top Rewards Tier Reached!',
  currentPerk: 'Your Current Perk: {perk}',
  activityTitle: 'Recent Points Activity',
  activityEmpty: 'No Recent Activity Yet',
  activityPartial: 'Some Activity Is Unavailable Right Now',
  kindSession: 'Played',
  kindTournament: 'Tournament Entry',
  kindRedemption: 'Rewards Store',
  inProgress: 'In Progress',
  hoursShort: '{n} Hr',
  voided: 'Voided',
  bonusPlay: 'Play Bonus',
  bonusStreak: 'Play Streak Bonus',
  bonusReferral: 'Referral Bonus',
  bonusBirthday: 'Birthday Bonus',
  bonusStatusMatch: 'Status Match',
  bonusTransfer: 'Points Transferred',
  bonusPromo: 'Promotion Bonus',
  bonusCorrection: 'Points Correction',
  bonusManager: 'Bonus Points',
  language: 'Language',
  lastUpdated: 'Last Updated {time}',
  offline: 'Offline',
  myRewards: 'My Rewards',
  myRewardsDetail: 'Tiers, Points Activity And Rewards Store',
  scanCard: 'Scan Your Player Card',
  scanCamera: 'Scan With Camera',
  openRewards: 'Open My Rewards',
  storeTitle: 'Rewards Store',
  spendable: '{n} Points To Spend',
  redeem: 'Redeem',
  redeeming: 'Redeeming...',
  costPoints: '{n} Pts',
  outOfStock: 'Out Of Stock',
  stockLeft: '{n} Left',
  notEnough: 'Not Enough Points',
  confirmRedeem: 'Redeem {item} For {n} Points?',
  confirm: 'Confirm',
  cancel: 'Cancel',
  voucherIssued: 'Voucher Issued',
  voucherPrinted: 'Voucher Sent To The Printer',
  voucherPrintFailed: 'Voucher Could Not Print. Please See The Desk.',
  printAgain: 'Print Again',
  voucherSingleUse: 'Single Use. Present At The Desk.',
  cooldown: 'One Kiosk Redemption Every {n} Minutes. Try Again In {m} Min.',
  finish: 'Finish And Sign Out',
  back: 'Back',
  scanAgain: 'Scan Again',
  lookupFailed: 'Could Not Open Your Rewards',
  networkError: 'Network Error. Please Try Again.',
};

const ES = {
  earnedRewards: 'Recompensas Del Club',
  loading: 'Cargando Recompensas...',
  retry: 'Reintentar',
  notActiveTitle: 'Programa De Recompensas No Activo',
  notActiveBody: 'Esta Sala No Tiene Un Programa De Recompensas Activo En Este Momento.',
  pointsPerHour: '{n} Puntos Por Hora',
  perTournament: '+{n} Pts Por Torneo',
  cadence_lifetime: 'Puntos De Por Vida',
  cadence_annual: 'Se Reinicia Cada Año',
  cadence_quarterly: 'Se Reinicia Cada Trimestre',
  cadence_monthly: 'Se Reinicia Cada Mes',
  seasonTomorrow: 'La Temporada Se Reinicia Mañana',
  seasonDays: 'La Temporada Se Reinicia En {n} Días',
  startingTier: 'Nivel Inicial',
  tierPoints: '{n} Puntos',
  checkTitle: 'Consultar Mis Puntos Y Nivel',
  checkHint: 'Ingrese El Código De Su Tarjeta De Miembro (Ejemplo: CMD-100-AB12CD) O Use Su Cuenta De Smarter.Poker.',
  codePlaceholder: 'Código QR De Su Tarjeta',
  checkButton: 'Ver Mis Recompensas',
  checkSignedIn: 'Consultar Con Mi Cuenta',
  portal: 'Ver Portal Del Jugador',
  welcomeBack: 'Bienvenido De Nuevo, {name}',
  pointsLine: '{tier} · {n} Puntos',
  hoursTracked: '{n} Horas Registradas',
  progressTo: 'Progreso Hacia {tier}',
  ptsLeft: '{n} Pts',
  hrsLeft: ' (~{n} Hrs Restantes)',
  topTier: '¡Nivel Máximo Alcanzado!',
  currentPerk: 'Su Beneficio Actual: {perk}',
  activityTitle: 'Actividad Reciente De Puntos',
  activityEmpty: 'Todavía No Hay Actividad',
  activityPartial: 'Parte De La Actividad No Está Disponible Ahora',
  kindSession: 'Jugó',
  kindTournament: 'Entrada A Torneo',
  kindRedemption: 'Tienda De Recompensas',
  inProgress: 'En Curso',
  hoursShort: '{n} Hr',
  voided: 'Anulado',
  bonusPlay: 'Bono De Juego',
  bonusStreak: 'Bono De Racha',
  bonusReferral: 'Bono Por Referido',
  bonusBirthday: 'Bono De Cumpleaños',
  bonusStatusMatch: 'Igualación De Nivel',
  bonusTransfer: 'Puntos Transferidos',
  bonusPromo: 'Bono De Promoción',
  bonusCorrection: 'Corrección De Puntos',
  bonusManager: 'Puntos De Bono',
  language: 'Idioma',
  lastUpdated: 'Actualizado {time}',
  offline: 'Sin Conexión',
  myRewards: 'Mis Recompensas',
  myRewardsDetail: 'Niveles, Actividad Y Tienda De Recompensas',
  scanCard: 'Escanee Su Tarjeta De Jugador',
  scanCamera: 'Escanear Con Cámara',
  openRewards: 'Abrir Mis Recompensas',
  storeTitle: 'Tienda De Recompensas',
  spendable: '{n} Puntos Para Canjear',
  redeem: 'Canjear',
  redeeming: 'Canjeando...',
  costPoints: '{n} Pts',
  outOfStock: 'Agotado',
  stockLeft: 'Quedan {n}',
  notEnough: 'Puntos Insuficientes',
  confirmRedeem: '¿Canjear {item} Por {n} Puntos?',
  confirm: 'Confirmar',
  cancel: 'Cancelar',
  voucherIssued: 'Vale Emitido',
  voucherPrinted: 'Vale Enviado A La Impresora',
  voucherPrintFailed: 'No Se Pudo Imprimir El Vale. Consulte En El Mostrador.',
  printAgain: 'Imprimir De Nuevo',
  voucherSingleUse: 'Un Solo Uso. Preséntelo En El Mostrador.',
  cooldown: 'Un Canje En El Quiosco Cada {n} Minutos. Intente En {m} Min.',
  finish: 'Terminar Y Salir',
  back: 'Volver',
  scanAgain: 'Escanear De Nuevo',
  lookupFailed: 'No Se Pudieron Abrir Sus Recompensas',
  networkError: 'Error De Red. Intente De Nuevo.',
};

export const PLAYER_REWARDS_DICTIONARY = Object.freeze({ en: Object.freeze(EN), es: Object.freeze(ES) });

/** 'es' or 'en'; anything else (including zh/vi kiosk choices) reads as English here. */
export function normalizePlayerRewardsLang(lang) {
  return lang === 'es' ? 'es' : 'en';
}

/** Translate a key with {name} placeholders. Falls back to English, then the key. */
export function rt(lang, key, vars = {}) {
  const dict = PLAYER_REWARDS_DICTIONARY[normalizePlayerRewardsLang(lang)];
  let text = dict[key] ?? EN[key] ?? key;
  for (const [name, value] of Object.entries(vars || {})) {
    text = text.split(`{${name}}`).join(String(value));
  }
  return text;
}

/** The device's player language for the rewards screens. */
export function readPlayerRewardsLang() {
  return normalizePlayerRewardsLang(getCommanderLang());
}

/** Remember the player's EN/ES choice on this device; returns the stored value. */
export function savePlayerRewardsLang(lang) {
  return normalizePlayerRewardsLang(setCommanderLang(normalizePlayerRewardsLang(lang)));
}

/** The locale string for dates in the chosen language. */
export function playerRewardsLocale(lang) {
  return normalizePlayerRewardsLang(lang) === 'es' ? 'es-US' : 'en-US';
}
