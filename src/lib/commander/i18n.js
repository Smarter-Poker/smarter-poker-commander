/**
 * Club Commander Player-Facing i18n Utility (English / Spanish / Chinese / Vietnamese)
 * Zero-dependency dictionary and localStorage persistence for Kiosk,
 * Self Check-In, Waitlist Status, Public Lobby, Displays, and Tournament Public surfaces.
 */

export const SUPPORTED_LANGS = ['en', 'es', 'zh', 'vi'];

export const LANG_LABELS = Object.freeze({
  en: 'EN',
  es: 'ES',
  zh: '中文',
  vi: 'VI',
});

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
  zh: {
    joinWaitlist: '加入候补名单',
    checkIn: '签到',
    liveLobby: '实时大厅',
    buyTime: '增加时间 / 购买时长',
    yourPosition: '您的排位',
    estimatedWait: '预计等待',
    gamesRunning: '进行中牌桌',
    waitingPlayers: '等候玩家',
    scanId: '扫描证件',
    submit: '提交',
    cancel: '取消',
    seatReady: '您的座位已准备好！',
    welcome: '欢迎',
    tapToStart: '点击选项开始',
    newMember: '新会员',
    home: '首页',
    chooseCheckIn: '选择签到方式',
    scanPlayerCard: '扫描会员卡',
    searchByName: '按姓名搜索',
    searchByPhone: '按电话搜索',
    yourName: '您的姓名 *',
    mobilePhone: '手机号（短信座位通知）',
    selectGame: '选择游戏',
    done: '完成',
    checkedInAtRoom: '已在房间签到',
    reportToFrontDesk: '请立即前往前台报到',
    timeToRespond: '响应剩余时间',
    holdWindow: '分钟保留时间',
    seatedTitle: '已入座',
    enjoyYourGame: '您已入座，祝您游戏愉快！',
    youAreNext: '您是下一位！',
    aheadOfYou: '排在您前面',
    calculating: '计算中...',
    weWillNotifyYou: '叫号时我们会通知您',
    liveUpdatesActive: '实时更新已开启',
    positionUpdatesInstantly: '排位即时更新',
    alertMe: '提醒我',
    imHereCheckIn: '我已到达 · 签到',
    leaveWaitlist: '退出候补',
    keepMySpot: '保留位置',
    confirmLeave: '确认退出',
    seatPassed: '已过号',
    entryExpired: '已过期',
    removed: '已移除',
    nowPlaying: '正在进行',
    tablesRunning: '进行中牌桌',
    tableRunning: '进行中牌桌',
    onWaitlist: '候补中',
    noWaitlist: '无人候补',
    waiting: '等候',
    openSeats: '空位',
    openSeat: '空位',
    full: '满座',
    currentHighHand: '当前最高牌型',
    waitlist: '候补名单',
    tournaments: '锦标赛',
    scanToJoin: '扫码加入',
    roomNews: '房间公告',
  },
  vi: {
    joinWaitlist: 'Vào Danh Sách Chờ',
    checkIn: 'Điểm Danh',
    liveLobby: 'Sảnh Trực Tiếp',
    buyTime: 'Mua Thêm Giờ',
    yourPosition: 'Vị Trí Của Bạn',
    estimatedWait: 'Thời Gian Chờ Ước Tính',
    gamesRunning: 'Bàn Đang Chơi',
    waitingPlayers: 'Người Đang Chờ',
    scanId: 'Quét Giấy Tờ',
    submit: 'Gửi',
    cancel: 'Hủy',
    seatReady: 'Ghế Của Bạn Đã Sẵn Sàng!',
    welcome: 'Chào Mừng',
    tapToStart: 'Chạm Để Bắt Đầu',
    newMember: 'Thành Viên Mới',
    home: 'Trang Chủ',
    chooseCheckIn: 'Chọn Cách Điểm Danh',
    scanPlayerCard: 'Quét Thẻ Thành Viên',
    searchByName: 'Tìm Theo Tên',
    searchByPhone: 'Tìm Theo Số Điện Thoại',
    yourName: 'Tên Của Bạn *',
    mobilePhone: 'Số Di Động (Nhận SMS Gọi Bàn)',
    selectGame: 'Chọn Trò Chơi',
    done: 'Xong',
    checkedInAtRoom: 'Đã Điểm Danh Tại Phòng',
    reportToFrontDesk: 'Vui Lòng Đến Quầy Lễ Tân Ngay',
    timeToRespond: 'Thời Gian Phản Hồi',
    holdWindow: 'Phút Giữ Chỗ',
    seatedTitle: 'Đã Vào Bàn',
    enjoyYourGame: 'Bạn Đã Vào Bàn. Chúc Chơi Vui Vẻ!',
    youAreNext: 'Đến Lượt Bạn Tiếp Theo!',
    aheadOfYou: 'Người Phía Trước',
    calculating: 'Đang Tính...',
    weWillNotifyYou: 'Chúng Tôi Sẽ Thông Báo Khi Gọi Tên',
    liveUpdatesActive: 'Cập Nhật Trực Tiếp Đang Bật',
    positionUpdatesInstantly: 'Vị Trí Cập Nhật Tức Thì',
    alertMe: 'Báo Cho Tôi',
    imHereCheckIn: 'Tôi Đã Đến · Điểm Danh',
    leaveWaitlist: 'Rời Danh Sách',
    keepMySpot: 'Giữ Chỗ',
    confirmLeave: 'Xác Nhận Rời',
    seatPassed: 'Đã Bỏ Lượt',
    entryExpired: 'Hết Hạn',
    removed: 'Đã Xóa',
    nowPlaying: 'Đang Chơi',
    tablesRunning: 'Bàn Đang Mở',
    tableRunning: 'Bàn Đang Mở',
    onWaitlist: 'Trong Danh Sách Chờ',
    noWaitlist: 'Chưa Có Người Chờ',
    waiting: 'Đang Chờ',
    openSeats: 'Ghế Trống',
    openSeat: 'Ghế Trống',
    full: 'Đầy Bàn',
    currentHighHand: 'Bài Cao Nhất Hiện Tại',
    waitlist: 'Danh Sách Chờ',
    tournaments: 'Giải Đấu',
    scanToJoin: 'Quét Để Tham Gia',
    roomNews: 'Tin Tức Phòng Bài',
  },
};

export function formatSmsTemplate(lang, kind, vars = {}) {
  const safeLang = SUPPORTED_LANGS.includes(lang) ? lang : 'en';
  const venue = vars.venueName || 'Poker Room';
  const game = vars.gameLabel || 'Cash Game';
  const mins = Number(vars.timeoutMinutes) || 10;

  if (kind === 'seat_called') {
    const map = {
      en: `${venue}: Your Seat For ${game} Is Ready! Please Report To The Front Desk Within ${mins} Minutes.`,
      es: `${venue}: ¡Tu Asiento Para ${game} Está Listo! Acude A Recepción En Los Próximos ${mins} Minutos.`,
      zh: `${venue}：您的 ${game} 座位已准备好！请在 ${mins} 分钟内前往前台报到。`,
      vi: `${venue}: Ghế ${game} Đã Sẵn Sàng! Vui Lòng Đến Quầy Trong ${mins} Phút.`,
    };
    return map[safeLang] || map.en;
  }

  const fallbackMap = {
    en: `${venue}: You Are On The Waitlist For ${game}.`,
    es: `${venue}: Estás En La Lista De Espera Para ${game}.`,
    zh: `${venue}：您已加入 ${game} 候补名单。`,
    vi: `${venue}: Bạn Đã Vào Danh Sách Chờ ${game}.`,
  };
  return fallbackMap[safeLang] || fallbackMap.en;
}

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
