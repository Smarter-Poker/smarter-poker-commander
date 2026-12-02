/**
 * Club Commander Player-Facing i18n Utility (English / Spanish)
 * Zero-dependency dictionary and localStorage persistence for Kiosk,
 * Self Check-In, Waitlist Status, and Public Lobby surfaces.
 */

export const SUPPORTED_LANGS = ['en', 'es'];

const STORAGE_KEY = 'commander_ui_lang';

export const DICTIONARY = {
  en: {
    // Core required player flow keys
    joinWaitlist: 'Join Waitlist',
    checkIn: 'Check In',
    liveLobby: 'Live Lobby',
    buyTime: 'Add Time / Buy Hours',
    yourPosition: 'Your Position',
    estimatedWait: 'Estimated Wait',
    gamesRunning: 'Games Running',
    waitingPlayers: 'Waiting Players',
    scanId: 'Scan ID',
    submit: 'Submit',
    cancel: 'Cancel',
    seatReady: 'Your Seat Is Ready!',
    welcome: 'Welcome',

    // Kiosk flow
    tapToStart: 'Tap An Option To Get Started',
    newMember: 'New Member',
    home: 'Home',
    chooseCheckIn: 'Choose How You Would Like To Check In',
    scanPlayerCard: 'Scan Player Card',
    searchByName: 'Search By Name',
    searchByPhone: 'Search By Phone',
    scanYourPlayerCard: 'Scan Your Player Card',
    checkInByName: 'Check In By Name',
    checkInByPhone: 'Check In By Phone',
    otherCheckInOptions: 'Other Check-In Options',
    orEnterManually: 'Or Enter Manually',
    yourName: 'Your Name *',
    mobilePhone: 'Mobile Phone (For SMS Seat Alert)',
    nextSelectGame: 'Next — Select Game',
    selectGame: 'Select Game',
    backToName: 'Back To Name',
    done: 'Done',
    autoResetNotice: 'This Screen Will Reset Automatically',
    scanDriversLicense: "Scan Driver's License / ID",
    idQuickFillTitle: 'ID Barcode Quick-Fill',
    idQuickFillHint: 'Scan Back Of ID With USB Scanner Or Paste Barcode',
    applyId: 'Apply ID',
    idFilledSuccess: 'ID Details Applied',
    idParseError: 'Could Not Read ID Barcode. Please Enter Manually.',
    dobLabel: 'DOB',

    // Self Check-In flow
    loadingAccount: 'Loading Your Account...',
    membershipActive: 'Membership Active',
    membershipInactive: 'Membership Inactive',
    seeFrontDeskRenew: 'See Front Desk To Renew',
    timeBalance: 'Time Balance',
    compBalance: 'Comp Balance',
    addTimeAtKiosk: 'Visit The Kiosk Or Front Desk To Add Time',
    currentlySeated: 'Currently Seated',
    paused: 'Paused',
    mealBreak: 'Meal Break',
    timeRemaining: 'Time Remaining',
    clockPaused: 'Clock Paused',
    clockMealBreak: 'Clock Frozen For Meal Break',
    timeExpired: 'Time Expired, Add More Time',
    timeRunningOut: 'Time Is Running Out!',
    timeGettingLow: 'Time Is Getting Low',
    yourWaitlistEntries: 'Your Waitlist Entries',
    waitingInQueue: 'Waiting In Queue',
    checkedInWaiting: 'Checked In · Waiting',
    totalVisits: 'Total Visits',
    lastVisit: 'Last Visit',
    readyToPlay: 'Ready To Play! Show This Screen To A Dealer To Be Seated.',
    liveGamesNowPlaying: 'Live Games Now Playing',
    running: 'Running',
    seatedLabel: 'Seated',

    // Waitlist Status flow
    checkedInAtRoom: 'Checked In At Room',
    reportToFrontDesk: 'Please Report To The Front Desk Immediately',
    timeToRespond: 'Time To Respond',
    holdWindow: 'Minute Hold Window',
    seatedTitle: 'Seated',
    enjoyYourGame: 'You Have Been Seated. Enjoy Your Game!',
    youAreNext: 'You Are Next!',
    aheadOfYou: 'Ahead Of You',
    calculating: 'Calculating...',
    weWillNotifyYou: 'We Will Notify You When Called',
    liveUpdatesActive: 'Live Updates Active',
    positionUpdatesInstantly: 'Position Updates Instantly',
    alertMe: 'Alert Me',
    imHereCheckIn: "I'm Here · Check In",
    leaveWaitlist: 'Leave Waitlist',
    keepMySpot: 'Keep My Spot',
    confirmLeave: 'Confirm Leave',
    seatPassed: 'Seat Passed',
    entryExpired: 'Entry Expired',
    removed: 'Removed',

    // Lobby display
    nowPlaying: 'Now Playing',
    tablesRunning: 'Tables Running',
    tableRunning: 'Table Running',
    onWaitlist: 'On Waitlist',
    noWaitlist: 'No Waitlist',
    loadingLiveGames: 'Loading Live Games...',
    noGamesRunning: 'No Games Running',
    checkBackSoon: 'Check Back Soon Or Join The Waitlist At The Kiosk',
    waiting: 'Waiting',
    openSeats: 'Open Seats',
    openSeat: 'Open Seat',
    full: 'Full',
    currentHighHand: 'Current High Hand',
    noHighHandYet: 'No High Hand Posted Yet Today',
    waitlist: 'Waitlist',
    noOneWaiting: 'No One Waiting',
    signUpAtKiosk: 'Sign Up At The Front Desk Or Kiosk',
    tournaments: 'Tournaments',
    scanToJoin: 'Scan To Join',
    scanToJoinHint: 'Scan With Your Phone Camera To Check In Or Join The Waitlist',
    roomNews: 'Room News',
  },
  es: {
    // Core required player flow keys
    joinWaitlist: 'Unirse A La Lista De Espera',
    checkIn: 'Registrarse',
    liveLobby: 'Sala En Vivo',
    buyTime: 'Agregar Tiempo / Comprar Horas',
    yourPosition: 'Tu Posición',
    estimatedWait: 'Espera Estimada',
    gamesRunning: 'Mesas Activas',
    waitingPlayers: 'Jugadores Esperando',
    scanId: 'Escanear ID',
    submit: 'Enviar',
    cancel: 'Cancelar',
    seatReady: '¡Tu Asiento Está Listo!',
    welcome: 'Bienvenido',

    // Kiosk flow
    tapToStart: 'Toca Una Opción Para Comenzar',
    newMember: 'Nuevo Miembro',
    home: 'Inicio',
    chooseCheckIn: 'Elige Cómo Quieres Registrarte',
    scanPlayerCard: 'Escanear Tarjeta De Jugador',
    searchByName: 'Buscar Por Nombre',
    searchByPhone: 'Buscar Por Teléfono',
    scanYourPlayerCard: 'Escanea Tu Tarjeta De Jugador',
    checkInByName: 'Registrarse Por Nombre',
    checkInByPhone: 'Registrarse Por Teléfono',
    otherCheckInOptions: 'Otras Opciones De Registro',
    orEnterManually: 'O Ingresa Manualmente',
    yourName: 'Tu Nombre *',
    mobilePhone: 'Teléfono Móvil (Para Alerta SMS)',
    nextSelectGame: 'Siguiente — Elegir Mesa',
    selectGame: 'Elegir Mesa',
    backToName: 'Volver Al Nombre',
    done: 'Listo',
    autoResetNotice: 'Esta Pantalla Se Reiniciará Automáticamente',
    scanDriversLicense: 'Escanear Licencia / ID',
    idQuickFillTitle: 'Autocompletar Con Código De ID',
    idQuickFillHint: 'Escanea El Reverso Del ID O Pega El Código',
    applyId: 'Aplicar ID',
    idFilledSuccess: 'Datos De ID Aplicados',
    idParseError: 'No Se Pudo Leer El ID. Ingrésalo Manualmente.',
    dobLabel: 'Fecha Nac.',

    // Self Check-In flow
    loadingAccount: 'Cargando Tu Cuenta...',
    membershipActive: 'Membresía Activa',
    membershipInactive: 'Membresía Inactiva',
    seeFrontDeskRenew: 'Acude A Recepción Para Renovar',
    timeBalance: 'Saldo De Tiempo',
    compBalance: 'Saldo De Comps',
    addTimeAtKiosk: 'Visita El Quiosco O Recepción Para Agregar Tiempo',
    currentlySeated: 'Sentado Actualmente',
    paused: 'Pausado',
    mealBreak: 'Descanso De Comida',
    timeRemaining: 'Tiempo Restante',
    clockPaused: 'Reloj En Pausa',
    clockMealBreak: 'Reloj Pausado Por Comida',
    timeExpired: 'Tiempo Agotado, Agrega Más Tiempo',
    timeRunningOut: '¡Se Acaba El Tiempo!',
    timeGettingLow: 'Queda Poco Tiempo',
    yourWaitlistEntries: 'Tus Listas De Espera',
    waitingInQueue: 'Esperando En Fila',
    checkedInWaiting: 'Registrado · Esperando',
    totalVisits: 'Visitas Totales',
    lastVisit: 'Última Visita',
    readyToPlay: '¡Listo Para Jugar! Muestra Esta Pantalla Al Crupier.',
    liveGamesNowPlaying: 'Juegos En Vivo Ahora',
    running: 'En Curso',
    seatedLabel: 'Sentados',

    // Waitlist Status flow
    checkedInAtRoom: 'Registrado En La Sala',
    reportToFrontDesk: 'Por Favor Acude A Recepción De Inmediato',
    timeToRespond: 'Tiempo Para Responder',
    holdWindow: 'Minutos De Espera',
    seatedTitle: 'Sentado',
    enjoyYourGame: 'Ya Estás Sentado. ¡Disfruta Tu Juego!',
    youAreNext: '¡Eres El Siguiente!',
    aheadOfYou: 'Delante De Ti',
    calculating: 'Calculando...',
    weWillNotifyYou: 'Te Avisaremos Cuando Te Llamen',
    liveUpdatesActive: 'Actualizaciones En Vivo Activas',
    positionUpdatesInstantly: 'Tu Posición Se Actualiza Al Instante',
    alertMe: 'Avisarme',
    imHereCheckIn: 'Ya Llegué · Registrarse',
    leaveWaitlist: 'Salir De La Lista',
    keepMySpot: 'Mantener Mi Lugar',
    confirmLeave: 'Confirmar Salida',
    seatPassed: 'Asiento Pasado',
    entryExpired: 'Registro Expirado',
    removed: 'Eliminado',

    // Lobby display
    nowPlaying: 'Jugando Ahora',
    tablesRunning: 'Mesas Activas',
    tableRunning: 'Mesa Activa',
    onWaitlist: 'En Lista De Espera',
    noWaitlist: 'Sin Lista De Espera',
    loadingLiveGames: 'Cargando Juegos En Vivo...',
    noGamesRunning: 'Sin Juegos Activos',
    checkBackSoon: 'Vuelve Pronto O Únete En El Quiosco',
    waiting: 'Esperando',
    openSeats: 'Asientos Libres',
    openSeat: 'Asiento Libre',
    full: 'Llena',
    currentHighHand: 'Mano Alta Actual',
    noHighHandYet: 'Sin Mano Alta Registrada Hoy',
    waitlist: 'Lista De Espera',
    noOneWaiting: 'Nadie Esperando',
    signUpAtKiosk: 'Regístrate En Recepción O En El Quiosco',
    tournaments: 'Torneos',
    scanToJoin: 'Escanea Para Unirte',
    scanToJoinHint: 'Escanea Con Tu Teléfono Para Registrarte O Unirte A La Lista',
    roomNews: 'Noticias De Sala',
  },
};

export function getCommanderLang() {
  if (typeof window === 'undefined') return 'en';
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (stored && SUPPORTED_LANGS.includes(stored)) return stored;
  } catch {
    // Ignore storage unavailability (private browsing / restricted webview)
  }
  return 'en';
}

export function setCommanderLang(lang) {
  const next = SUPPORTED_LANGS.includes(lang) ? lang : 'en';
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Ignore storage unavailability
    }
  }
  return next;
}

export function t(lang, key, fallback) {
  const safeLang = SUPPORTED_LANGS.includes(lang) ? lang : 'en';
  const entry = DICTIONARY[safeLang]?.[key];
  if (typeof entry === 'string') return entry;
  const enEntry = DICTIONARY.en?.[key];
  if (typeof enEntry === 'string') return enEntry;
  return fallback !== undefined ? fallback : key;
}

export default {
  SUPPORTED_LANGS,
  DICTIONARY,
  getCommanderLang,
  setCommanderLang,
  t,
};
