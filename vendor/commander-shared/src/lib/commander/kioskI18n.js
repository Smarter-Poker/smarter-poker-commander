/**
 * Multi-Language Player Kiosk & Localized SMS Seat-Call Dictionary (P2-28).
 *
 * Supported Locales:
 *   - `en`: English
 *   - `es`: Espanol
 *   - `zh`: Zhongwen (Simplified Chinese)
 *   - `vi`: Tieng Viet
 *   - `pt`: Portugues
 */

export const SUPPORTED_KIOSK_LOCALES = Object.freeze([
  { code: 'en', label: 'English' },
  { code: 'es', label: 'Español' },
  { code: 'zh', label: '中文' },
  { code: 'vi', label: 'Tiếng Việt' },
  { code: 'pt', label: 'Português' },
]);

export const KIOSK_TRANSLATIONS = Object.freeze({
  en: {
    welcomeTitle: 'Welcome To The Poker Room',
    welcomeSubtitle: 'Check In To Your Waitlist Or Join A Live Game',
    checkInTab: 'Waitlist Check-In',
    joinWaitlistTab: 'Join Waitlist',
    newMemberTab: 'New Member Card',
    phoneOrMemberLabel: 'Phone Number Or Member Number',
    fullNameLabel: 'Full Name',
    phoneLabel: 'Mobile Phone Number',
    selectGameLabel: 'Select Game And Stakes',
    checkInButton: 'Confirm Arrival Check-In',
    joinButton: 'Add Me To Waitlist',
    scanQrPrompt: 'Scan Your Official Club Member QR Card',
    checkedInSuccess: 'You Are Checked In! Watch The Waitlist Board For Your Seat Call.',
    financialHoldNotice: 'Please Visit The Cashier Cage To Complete Account Verification.',
    resetLanguageLabel: 'Language',
  },
  es: {
    welcomeTitle: 'Bienvenido A La Sala De Póker',
    welcomeSubtitle: 'Confirme Su Llegada O Únase A La Lista De Espera',
    checkInTab: 'Confirmar Llegada',
    joinWaitlistTab: 'Lista De Espera',
    newMemberTab: 'Nuevo Miembro',
    phoneOrMemberLabel: 'Teléfono O Número De Miembro',
    fullNameLabel: 'Nombre Completo',
    phoneLabel: 'Número De Teléfono Móvil',
    selectGameLabel: 'Seleccione Juego Y Límites',
    checkInButton: 'Confirmar Mi Llegada',
    joinButton: 'Unirme A La Lista',
    scanQrPrompt: 'Escanee Su Tarjeta QR Oficial Del Club',
    checkedInSuccess: '¡Llegada Confirmada! Mire La Pantalla Para Su Asiento.',
    financialHoldNotice: 'Por Favor Pase Por Caja Para Verificar Su Cuenta.',
    resetLanguageLabel: 'Idioma',
  },
  zh: {
    welcomeTitle: '欢迎光临扑克室',
    welcomeSubtitle: '候补签到或加入现场牌局候补名单',
    checkInTab: '到场签到',
    joinWaitlistTab: '加入候补',
    newMemberTab: '新会员登记',
    phoneOrMemberLabel: '手机号码或会员卡号',
    fullNameLabel: '姓名',
    phoneLabel: '手机号码',
    selectGameLabel: '选择游戏与级别',
    checkInButton: '确认到场签到',
    joinButton: '加入候补名单',
    scanQrPrompt: '请扫描俱乐部官方会员二维码卡',
    checkedInSuccess: '签到成功！请留意大屏幕入座通知。',
    financialHoldNotice: '请前往收银台完成账户核验。',
    resetLanguageLabel: '语言',
  },
  vi: {
    welcomeTitle: 'Chào Mừng Đến Phòng Poker',
    welcomeSubtitle: 'Điểm Danh Hoặc Đăng Ký Danh Sách Chờ',
    checkInTab: 'Điểm Danh',
    joinWaitlistTab: 'Đăng Ký Chờ',
    newMemberTab: 'Thẻ Thành Viên Mới',
    phoneOrMemberLabel: 'Số Điện Thoại Hoặc Mã Thành Viên',
    fullNameLabel: 'Họ Và Tên',
    phoneLabel: 'Số Điện Thoại Di Động',
    selectGameLabel: 'Chọn Bàn Chơi Và Mức Cược',
    checkInButton: 'Xác Nhận Có Mặt',
    joinButton: 'Vào Danh Sách Chờ',
    scanQrPrompt: 'Quét Thẻ QR Thành Viên Chính Thức',
    checkedInSuccess: 'Đã Điểm Danh! Vui Lòng Xem Màn Hình Khi Tới Lượt.',
    financialHoldNotice: 'Vui Lòng Đến Quầy Thu Ngân Để Xác Minh Tài Khoản.',
    resetLanguageLabel: 'Ngôn Ngữ',
  },
  pt: {
    welcomeTitle: 'Bem-Vindo À Sala De Poker',
    welcomeSubtitle: 'Faça Check-In Ou Entre Na Lista De Espera',
    checkInTab: 'Confirmar Presença',
    joinWaitlistTab: 'Lista De Espera',
    newMemberTab: 'Novo Membro',
    phoneOrMemberLabel: 'Telefone Ou Número De Membro',
    fullNameLabel: 'Nome Completo',
    phoneLabel: 'Número De Celular',
    selectGameLabel: 'Selecione Jogo E Limites',
    checkInButton: 'Confirmar Check-In',
    joinButton: 'Entrar Na Lista',
    scanQrPrompt: 'Escaneie Seu Cartão QR Oficial Do Clube',
    checkedInSuccess: 'Check-In Confirmado! Acompanhe O Painel Para Seu Assento.',
    financialHoldNotice: 'Por Favor Dirija-Se Ao Caixa Para Verificar Sua Conta.',
    resetLanguageLabel: 'Idioma',
  },
});

export function normalizeKioskLocale(raw) {
  const code = String(raw || 'en').trim().toLowerCase().slice(0, 2);
  return KIOSK_TRANSLATIONS[code] ? code : 'en';
}

export function getKioskStrings(locale) {
  return KIOSK_TRANSLATIONS[normalizeKioskLocale(locale)];
}

export function formatLocalizedSeatCallSms({
  locale = 'en',
  playerName = 'Player',
  venueName = 'Poker Room',
  gameType = 'NLH',
  stakes = '',
  tableNumber = null,
  holdMinutes = 5,
} = {}) {
  const lang = normalizeKioskLocale(locale);
  const safeName = String(playerName || 'Player').trim();
  const safeVenue = String(venueName || 'Poker Room').trim();
  const gameLabel = [String(stakes || '').trim(), String(gameType || 'NLH').trim().toUpperCase()].filter(Boolean).join(' ');
  const tableSuffixEn = tableNumber ? ` at Table ${tableNumber}` : '';
  const mins = Math.max(1, Number(holdMinutes) || 5);

  switch (lang) {
    case 'es':
      return `${safeVenue}: ${safeName}, su asiento para ${gameLabel} está listo${tableNumber ? ` en la Mesa ${tableNumber}` : ''}. Tiene ${mins} min para presentarse en recepción. Responda STOP para cancelar.`;
    case 'zh':
      return `${safeVenue}: ${safeName}，您的 ${gameLabel} 座位已准备好${tableNumber ? `（${tableNumber}号桌）` : ''}，请在 ${mins} 分钟内到前台入座。回复 STOP 退订。`;
    case 'vi':
      return `${safeVenue}: ${safeName}, ghế ${gameLabel} của bạn đã sẵn sàng${tableNumber ? ` tại Bàn ${tableNumber}` : ''}. Vui lòng đến bàn điều hành trong ${mins} phút. Soạn STOP để hủy.`;
    case 'pt':
      return `${safeVenue}: ${safeName}, seu assento para ${gameLabel} está pronto${tableNumber ? ` na Mesa ${tableNumber}` : ''}. Apresente-se em até ${mins} min. Responda STOP para cancelar.`;
    default:
      return `${safeVenue}: ${safeName}, your seat for ${gameLabel} is ready${tableSuffixEn}. Please check in with the floor within ${mins} minutes. Reply STOP to opt out.`;
  }
}

export default {
  SUPPORTED_KIOSK_LOCALES,
  KIOSK_TRANSLATIONS,
  normalizeKioskLocale,
  getKioskStrings,
  formatLocalizedSeatCallSms,
};
