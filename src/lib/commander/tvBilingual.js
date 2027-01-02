/**
 * Bilingual Wall TV Display Rotation (EN / ES)
 *
 * Provides room-level `bilingual_tv_mode` ('off' | 'rotate' | 'dual'),
 * a curated high-readability poker room TV Spanish phrase dictionary,
 * `tvTranslate(en, locale)`, `formatBilingualTvText(en, mode, locale)`,
 * `useTvBilingualLocale(mode, intervalMs)`, and `useVenueBilingualMode(venueId)`.
 *
 * Safe under SSR, zero layout shift, cleans up timers on unmount.
 */
import { useState, useEffect, useCallback } from 'react';
import { loadDisplayPrefs } from './displayPrefs';
import { subscribeTvTakeoverStore, refreshTvTakeoverStore } from './tvTakeoverStore';
import { useTvRealtime } from './tvRealtime';
import { formatRoomBilingualText } from './clockAccessibility';

export const BILINGUAL_TV_MODES = Object.freeze(['off', 'rotate', 'dual']);
export const BILINGUAL_QUERY_MODES = Object.freeze(['off', 'rotate', 'dual', 'es', 'en', 'bilingual']);
export const DEFAULT_BILINGUAL_INTERVAL_MS = 12000;

export const BILINGUAL_TV_OPTIONS = Object.freeze([
  Object.freeze({ value: 'off', label: 'Off (English Only)' }),
  Object.freeze({ value: 'rotate', label: 'Auto-Rotate (EN / ES)' }),
  Object.freeze({ value: 'dual', label: 'Dual Badge (EN / ES)' }),
]);

/** Normalize any input into a valid bilingual TV mode ('off' | 'rotate' | 'dual' | 'es'). */
export function normalizeBilingualTvMode(mode) {
  const clean = String(mode || '').trim().toLowerCase();
  if (clean === 'bilingual') return 'rotate';
  if (clean === 'es') return 'es';
  if (clean === 'en') return 'off';
  return BILINGUAL_TV_MODES.includes(clean) ? clean : 'off';
}

/**
 * Curated high-readability Wall TV display Spanish phrase dictionary.
 * Keys are normalized lowercase English strings; tvTranslate preserves
 * ALL CAPS display headings when the source English label is uppercase.
 */
export const TV_ES_DICTIONARY = Object.freeze({
  'waiting list': 'Lista De Espera',
  waitlist: 'Lista De Espera',
  tournament: 'Torneo',
  'tournament clock': 'Reloj Del Torneo',
  'tournament break': 'Descanso Del Torneo',
  'no active tournament': 'Sin Torneo Activo',
  'high hand': 'Mano Alta',
  'live high hand': 'Mano Alta En Vivo',
  'high hand winner': 'Ganador De Mano Alta',
  'bad beat jackpot': 'Pozo Bad Beat',
  'current leader': 'Lider Actual',
  'current high hand leader': 'Lider De Mano Alta Actual',
  'qualifying high hand': 'Mano Alta Calificada',
  'qualifying hand': 'Mano Calificada',
  'no qualifying high hand': 'Sin Mano Alta Calificada',
  'no high hand posted yet': 'Sin Mano Alta Registrada',
  'dealer rotation': 'Rotacion De Repartidores',
  'feeder list': 'Lista De Alimentacion',
  'dealers on duty': 'Repartidores En Turno',
  'at tables': 'En Mesas',
  'on break': 'En Descanso',
  standby: 'En Espera',
  'push string': 'Orden De Rotacion',
  'push due': 'Cambio Pendiente',
  'push due now': 'Cambio Ahora',
  'late push': 'Cambio Atrasado',
  'double down': 'Doble Turno',
  'triple down': 'Triple Turno',
  'on deck': 'Siguiente',
  'next up': 'Siguiente',
  'no dealers at tables': 'Sin Repartidores En Mesas',
  'no dealers on break': 'Sin Repartidores En Descanso',
  'no dealers on standby': 'Sin Repartidores En Espera',
  'rotation schedule managed from floor manager tablet': 'Horario De Rotacion Administrado Desde La Tableta De Piso',
  'table break': 'Cierre De Mesa',
  tables: 'Mesas',
  'no active tables': 'Sin Mesas Activas',
  announcements: 'Anuncios',
  'room announcement': 'Anuncio De Sala',
  'room open': 'Sala Abierta',
  'room closed': 'Sala Cerrada',
  'no active announcements': 'Sin Anuncios Activos',
  'loading announcements': 'Cargando Anuncios',
  'waiting for the live feed': 'Esperando Senal En Vivo',
  'see the front desk for assistance': 'Acude A Recepcion Para Asistencia',
  urgent: 'Urgente',
  important: 'Importante',
  promotions: 'Promociones',
  'promotions & high hands': 'Promociones Y Manos Altas',
  'no active promotions': 'Sin Promociones Activas',
  'check back soon!': 'Vuelve Pronto!',
  'check back soon': 'Vuelve Pronto',
  'scan for promotions': 'Escanea Para Promociones',
  'scan to join': 'Escanea Para Unirte',
  'scan to view': 'Escanea Para Ver',
  'join mobile waitlist': 'Unete A La Lista Movil',
  'view live room page': 'Ver Pagina En Vivo',
  'join at the desk': 'Registrate En Recepcion',
  'no waitlist players': 'Sin Jugadores En Espera',
  'seat open': 'Asiento Disponible',
  waiting: 'En Espera',
  game: 'Juego',
  games: 'Juegos',
  'est. wait': 'Espera Est.',
  'n/a': 'N/D',
  'please wait for your name to be called before taking a seat.': 'Espere A Que Llamen Su Nombre Antes De Tomar Asiento.',
  leaderboard: 'Tabla De Posiciones',
  'room boards': 'Tablas De Sala',
  'poy standings': 'Clasificacion Del Ano',
  'no leaderboard data yet': 'Sin Datos De Posiciones Aun',
  'prize pool': 'Bolsa De Premios',
  'total prize pool': 'Bolsa Total De Premios',
  'prize ladder': 'Tabla De Premios',
  rank: 'Posicion',
  player: 'Jugador',
  players: 'Jugadores',
  'avg stack': 'Fichas Prom.',
  paused: 'Pausado',
  break: 'Descanso',
  next: 'Siguiente',
  'recent today': 'Recientes Hoy',
  'auto-refreshes': 'Actualizacion Automatica',
  'powered by smarter.poker': 'Impulsado Por Smarter.Poker',
  'splash pot': 'Pozo Sorpresa',
  'happy hour': 'Hora Feliz',
  'new player bonus': 'Bono Nuevo Jugador',
  'referral bonus': 'Bono De Referido',
  'loyalty reward': 'Premio De Lealtad',
  drawing: 'Sorteo',
  'tournament bonus': 'Bono De Torneo',
  'cash back': 'Reembolso',
  promotion: 'Promocion',
  custom: 'Especial',
  league: 'Liga',
  hours: 'Horas',
  points: 'Puntos',
  visits: 'Visitas',
  sessions: 'Sesiones',
  'checked in': 'Registrado',
  'emergency room notice': 'Aviso De Emergencia',
  'please follow floor staff instructions': 'Siga Las Instrucciones Del Personal',
  'now calling': 'Llamando Ahora',
  'table status': 'Estado De Mesas',
  playing: 'Jugando',
  'interest list': 'Lista De Interes',
  'no games currently running': 'Sin Juegos Activos Actualmente',
  'tap a table to lock display': 'Toca Una Mesa Para Fijar Pantalla',
  'tap to lock': 'Toca Para Fijar',
  'see the front desk or join the waitlist for an open seat': 'Acude A Recepcion O Unete A La Lista De Espera Para Un Asiento',
  open: 'Libres',
  full: 'Llena',
  called: 'Llamado',
  'live tournament clock': 'Reloj De Torneo En Vivo',
  'auto-follow active': 'Seguimiento Automatico',
  'live event in progress': 'Evento En Vivo En Curso',
  'next scheduled tournament': 'Proximo Torneo Programado',
  'standing by for next tournament': 'En Espera Del Proximo Torneo',
  'pit boss command wallboard': 'Panel De Comando De Piso',
  'active tables': 'Mesas Activas',
  'seat occupancy': 'Ocupacion De Asientos',
  'active floor calls': 'Llamados De Piso Activos',
  'waitlist players': 'Jugadores En Espera',
  maintenance: 'Mantenimiento',
  'all floor calls clear': 'Sin Llamados De Piso',
  'no players waiting': 'Sin Jugadores En Espera',
  'total entries': 'Entradas Totales',
  'players remaining': 'Jugadores Restantes',
  'average stack': 'Fichas Promedio',
  'chips in play': 'Fichas En Juego',
  'current blinds': 'Ciegas Actuales',
  'next level': 'Siguiente Nivel',
  'next break': 'Proximo Descanso',
  payouts: 'Premios',
  'chip leaders': 'Lideres En Fichas',
  'live updates': 'Actualizaciones En Vivo',
  'hand for hand': 'Mano Por Mano',
  // Clock moment animations (2026-12-14, src/lib/commander/clockMoments.js)
  level: 'Nivel',
  'level up': 'Sube El Nivel',
  'minute break': 'Minutos De Descanso',
  'break time': 'Hora Del Descanso',
  'play resumes': 'Se Reanuda El Juego',
  'back in action': 'De Vuelta Al Juego',
  'the bubble': 'La Burbuja',
  paid: 'Pagados',
  'bubble burst': 'Revento La Burbuja',
  'in the money': 'En Los Premios',
  'down to one table': 'Queda Una Mesa',
  'player eliminated': 'Jugador Eliminado',
  'player remains': 'Jugador Queda',
  'players remain': 'Jugadores Quedan',
  'registration open': 'Registro Abierto',
  'late reg open': 'Registro Tardio Abierto',
  'late reg closed': 'Registro Tardio Cerrado',
  // Clock Builder tiles (src/lib/commander/clockLayout.js)
  'players eliminated': 'Jugadores Eliminados',
  rebuys: 'Recompras',
  'add-ons': 'Adiciones',
  'players to the money': 'Jugadores Para Cobrar',
  'average big blinds': 'Promedio En Ciegas Grandes',
  'starting stack': 'Fichas Iniciales',
  'time to color up': 'Tiempo Para Cambio De Fichas',
  'next blinds': 'Siguientes Ciegas',
  'upcoming levels': 'Proximos Niveles',
  'elapsed time': 'Tiempo Transcurrido',
  'current time': 'Hora Actual',
  'late registration': 'Registro Tardio',
  'places paid': 'Lugares Pagados',
  'first place': 'Primer Lugar',
  'next payout': 'Siguiente Premio',
  'buy-in': 'Entrada',
  guarantee: 'Garantizado',
  overlay: 'Overlay',
  bounty: 'Recompensa',
  'bounty pool': 'Bolsa De Recompensas',
  'tables remaining': 'Mesas Restantes',
  'game type': 'Tipo De Juego',
  // Clock Builder Phase 2 tiles
  're-entries': 'Reentradas',
  'last player eliminated': 'Ultimo Jugador Eliminado',
  'mystery bounties': 'Recompensas Misteriosas',
  seating: 'Asientos',
  'seats filled': 'Asientos Ocupados',
  'open seats': 'Asientos Libres',
  'league standings': 'Clasificacion De La Liga',
  'next tournament': 'Proximo Torneo',
  'sponsored by': 'Patrocinado Por',
  'custom image': 'Imagen',
  // Split Clock and Dealer And Floor View (src/components/commander/displays/CompactClock.jsx)
  'next round': 'Siguiente Ronda',
  'paused · hand for hand': 'Pausado · Mano Por Mano',
  'split clock': 'Reloj Dividido',
  'dealer clock': 'Reloj Del Repartidor',
  'clock unavailable': 'Reloj No Disponible',
  'loading tournament clock': 'Cargando Reloj Del Torneo',
  // Phase 5 phone view and clock overlay (2026-12-13).
  'live': 'En Vivo',
  'final table': 'Mesa Final',
  'scheduled': 'Programado',
  'completed': 'Finalizado',
  'cancelled': 'Cancelado',
  'clock paused': 'Reloj En Pausa',
  'loading tournament': 'Cargando Torneo',
  'tournament not found': 'Torneo No Encontrado',
  'reconnecting': 'Reconectando',
  'big blind ante': 'Ante De Ciega Grande',
  'show all payouts': 'Ver Todos Los Premios',
  'show fewer payouts': 'Ver Menos Premios',
  'seat': 'Asiento',
  'no live tournament': 'Sin Torneo En Vivo',
  'add a tournament id to the overlay url': 'Agregue Un ID De Torneo A La URL',
  // Clock Builder Phase 4 tiles and screen controls
  'color up': 'Cambio De Fichas',
  'chip counts': 'Conteo De Fichas',
  'blind schedule': 'Estructura De Ciegas',
  'start time': 'Hora De Inicio',
  'starts in': 'Comienza En',
  'waiting for start': 'Esperando El Inicio',
  'seat map': 'Mapa De Asientos',
  'this break': 'Este Descanso',
  'starting soon': 'Comienza Pronto',
  automatic: 'Automatico',
  now: 'Ahora',
});

function isAllCapsLabel(text) {
  const letters = String(text || '').replace(/[^A-Za-z]/g, '');
  return letters.length >= 2 && letters === letters.toUpperCase();
}

function matchCasing(source, translated) {
  return isAllCapsLabel(source) ? translated.toUpperCase() : translated;
}

/**
 * Translate a Wall TV English label into Spanish when `locale === 'es'`.
 * Handles curated static phrases plus common dynamic patterns like
 * "Updated 3 Min Ago", "Table 4", "Next Push In 12 Min", and "Level 5".
 */
export function tvTranslate(en, locale = 'en') {
  const raw = typeof en === 'string' ? en : String(en ?? '');
  const trimmed = raw.trim();
  if (!trimmed || String(locale || 'en').toLowerCase() !== 'es') {
    return raw;
  }

  const direct = TV_ES_DICTIONARY[trimmed.toLowerCase()];
  if (direct) {
    return matchCasing(trimmed, direct);
  }

  // Dynamic patterns
  let m = /^Updated\s+(\d+)\s+Min\s+Ago$/i.exec(trimmed);
  if (m) return matchCasing(trimmed, `Actualizado Hace ${m[1]} Min`);

  m = /^Updated\s+(\d+)\s+Hours?\s+Ago$/i.exec(trimmed);
  if (m) {
    const unit = Number(m[1]) === 1 ? 'Hora' : 'Horas';
    return matchCasing(trimmed, `Actualizado Hace ${m[1]} ${unit}`);
  }

  m = /^Next\s+Push\s+In\s+(\d+)\s+Min$/i.exec(trimmed);
  if (m) return matchCasing(trimmed, `Proximo Cambio En ${m[1]} Min`);

  m = /^(\d+\+?)\s+Downs\s+In\s+A\s+Row$/i.exec(trimmed);
  if (m) return matchCasing(trimmed, `${m[1]} Turnos Seguidos`);

  m = /^Table\s+(\d+)$/i.exec(trimmed);
  if (m) return matchCasing(trimmed, `Mesa ${m[1]}`);

  m = /^Level\s+(\d+)$/i.exec(trimmed);
  if (m) return matchCasing(trimmed, `Nivel ${m[1]}`);

  m = /^(\d+)\s+Waiting$/i.exec(trimmed);
  if (m) return matchCasing(trimmed, `${m[1]} En Espera`);

  m = /^(\d+)\s+Active$/i.exec(trimmed);
  if (m) return matchCasing(trimmed, `${m[1]} Activos`);

  m = /^(\d+)\s+Open$/i.exec(trimmed);
  if (m) return matchCasing(trimmed, `${m[1]} Libres`);

  m = /^\+(\d+)\s+More\s+Waiting$/i.exec(trimmed);
  if (m) return matchCasing(trimmed, `+${m[1]} Mas En Espera`);

  m = /^Page\s+(\d+)\/(\d+)$/i.exec(trimmed);
  if (m) return matchCasing(trimmed, `Pagina ${m[1]}/${m[2]}`);

  m = /^Expires\s+In\s+(.+)$/i.exec(trimmed);
  if (m) return matchCasing(trimmed, `Vence En ${m[1]}`);

  return raw;
}

/**
 * Format a TV display string according to the room's bilingual mode:
 * - 'off': English only
 * - 'rotate': English or Spanish matching the active rotation locale
 * - 'dual': "English / Espanol" compact dual badge when Spanish differs
 */
export function formatBilingualTvText(en, mode = 'off', activeLocale = 'en') {
  const cleanMode = normalizeBilingualTvMode(mode);
  if (cleanMode === 'off') return en;
  if (cleanMode === 'es') return tvTranslate(en, 'es');
  if (cleanMode === 'rotate') return tvTranslate(en, activeLocale);
  const es = tvTranslate(en, 'es');
  if (!es || es.toLowerCase() === String(en || '').trim().toLowerCase()) return en;
  return `${en} / ${es}`;
}

// A room's own words with its typed Spanish version (Clock Builder Phase 6).
// Pure and dependency free, so the clock board can use it without this module's hooks.
export { formatRoomBilingualText };

/**
 * Hook that manages the active display locale ('en' | 'es') for Wall TVs.
 * Rotates cleanly between 'en' and 'es' every `intervalMs` when `mode === 'rotate'`,
 * or pins Spanish when `mode === 'es'` (via `?lang=es`).
 */
export function useTvBilingualLocale(mode = 'off', intervalMs = DEFAULT_BILINGUAL_INTERVAL_MS) {
  const cleanMode = normalizeBilingualTvMode(mode);
  const [locale, setLocale] = useState(cleanMode === 'es' ? 'es' : 'en');

  useEffect(() => {
    if (cleanMode === 'es') {
      setLocale('es');
      return undefined;
    }
    if (cleanMode !== 'rotate') {
      setLocale('en');
      return undefined;
    }
    const safeMs = Math.max(3000, Number(intervalMs) || DEFAULT_BILINGUAL_INTERVAL_MS);
    const timer = setInterval(() => {
      setLocale((prev) => (prev === 'en' ? 'es' : 'en'));
    }, safeMs);
    return () => clearInterval(timer);
  }, [cleanMode, intervalMs]);

  const tr = useCallback(
    (en) => formatBilingualTvText(en, cleanMode, locale),
    [cleanMode, locale]
  );

  const badgeLabel = cleanMode === 'off'
    ? ''
    : cleanMode === 'dual'
      ? 'EN / ES'
      : cleanMode === 'es'
        ? 'ES'
        : (locale === 'es' ? 'ES' : 'EN');

  return {
    mode: cleanMode,
    locale,
    isSpanish: cleanMode === 'es' || (cleanMode === 'rotate' && locale === 'es'),
    isDual: cleanMode === 'dual',
    tr,
    badgeLabel,
  };
}

/**
 * Subscribe a Wall TV screen to the venue's configured `bilingual_tv_mode`
 * (synced via tvTakeoverStore + <1s Realtime 'config' broadcasts + localStorage
 * displayPrefs fallback + optional ?bilingual=rotate|dual|off or ?lang=es|bilingual
 * URL query override).
 */
export function useVenueBilingualMode(venueId, queryMode = null, intervalMs = DEFAULT_BILINGUAL_INTERVAL_MS) {
  const [roomMode, setRoomMode] = useState('off');

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const saved = loadDisplayPrefs('tv-bilingual');
    if (saved?.bilingualTvMode) {
      setRoomMode(normalizeBilingualTvMode(saved.bilingualTvMode));
    }
  }, []);

  useEffect(() => {
    if (!venueId) return undefined;
    const unsubscribe = subscribeTvTakeoverStore(venueId, (snap) => {
      if (snap?.bilingualTvMode) {
        setRoomMode(normalizeBilingualTvMode(snap.bilingualTvMode));
      }
    });
    return () => unsubscribe();
  }, [venueId]);

  useTvRealtime(venueId, (batch) => {
    const directMode = batch?.payload?.bilingual_tv_mode;
    if (directMode) {
      setRoomMode(normalizeBilingualTvMode(directMode));
    }
    refreshTvTakeoverStore(venueId);
  }, {
    events: ['config'],
    enabled: Boolean(venueId),
  });

  const rawQuery = Array.isArray(queryMode) ? queryMode[0] : queryMode;
  const cleanQuery = String(rawQuery || '').trim().toLowerCase();
  const effectiveMode = cleanQuery && BILINGUAL_QUERY_MODES.includes(cleanQuery)
    ? normalizeBilingualTvMode(cleanQuery)
    : roomMode;

  return useTvBilingualLocale(effectiveMode, intervalMs);
}

export default {
  BILINGUAL_TV_MODES,
  BILINGUAL_TV_OPTIONS,
  DEFAULT_BILINGUAL_INTERVAL_MS,
  TV_ES_DICTIONARY,
  normalizeBilingualTvMode,
  tvTranslate,
  formatBilingualTvText,
  formatRoomBilingualText,
  useTvBilingualLocale,
  useVenueBilingualMode,
};
