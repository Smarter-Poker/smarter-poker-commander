/**
 * Shared Multilingual Player UI, Waiver, Kiosk & Waitlist SMS Catalog (#19)
 *
 * Pure zero-dependency localization dictionary shared by:
 *   - `smarter-poker-commander` (`/commander/kiosk`, digital liability waivers,
 *     Two-Way Twilio waitlist SMS, and patron seat-call prompts)
 *   - `Smarter-Poker-World-Hub` (`/hub/commander/*` player screens)
 *
 * Supported locales cover the five primary cardroom player demographics across
 * Texas, California, Florida, and Las Vegas:
 *   - `en`: English
 *   - `es`: Espanol (Spanish)
 *   - `vi`: Tieng Viet (Vietnamese)
 *   - `zh`: Zhongwen (Chinese - Simplified)
 *   - `ko`: Hangugeo (Korean)
 *
 * Copy invariant (Rule 0): zero U+2014 em-dashes anywhere in copy.
 */

export const SUPPORTED_PLAYER_LOCALES = Object.freeze(['en', 'es', 'vi', 'zh', 'ko']);

export const PLAYER_LOCALE_OPTIONS = Object.freeze([
  { code: 'en', label: 'English', shortLabel: 'EN' },
  { code: 'es', label: 'Español', shortLabel: 'ES' },
  { code: 'vi', label: 'Tiếng Việt', shortLabel: 'VI' },
  { code: 'zh', label: '中文', shortLabel: '中文' },
  { code: 'ko', label: '한국어', shortLabel: '한국어' },
]);

const CATALOG = Object.freeze({
  en: Object.freeze({
    kiosk_welcome: 'Welcome To The Poker Room',
    kiosk_scan_or_phone: 'Scan Your Player Card Or Enter Your Phone Number',
    kiosk_check_in: 'Check In Now',
    kiosk_join_waitlist: 'Join Cash Waitlist',
    kiosk_select_language: 'Language',
    waiver_title: 'Updated Club Bylaws & Liability Waiver Required',
    waiver_accept: 'I Agree & Sign Digital Waiver',
    waiver_version_label: 'Required Version',
    waitlist_position: 'Queue Position',
    waitlist_eta_label: 'Estimated Wait',
    waitlist_eta_soon: 'Next Seat Opening Soon',
    waitlist_on_my_way: 'On My Way',
    waitlist_slide_back: 'Slide Back 2 Spots',
    waitlist_pass_seat: 'Release Seat',
    waitlist_arrived_gps: 'I Am Here (Parking Lot Check-In)',
    happy_hour_active: 'Happy Hour Yield Active',
    comps_multiplier_active: '2x Comps Active Now',
    flywheel_recap_title: 'Post-Session GTO Review & Leak Drills',
    flywheel_analyze_hands: 'Analyze Embargo-Cleared Hands',
    flywheel_run_drills: 'Start Personalized Leak Drill',
    sms_seat_called: '{venue}: Your seat for {game} is ready! Reply 1 within {mins} min to hold, or STOP to opt out.',
    sms_waitlist_joined: '{venue}: Added to {game} waitlist (#{pos}{eta}). Reply STATUS for updates, LEAVE to cancel.',
    sms_waitlist_status: '{venue}: You are #{pos} for {game}{eta}. Reply LEAVE to cancel.',
    sms_waitlist_left: '{venue}: Your waitlist entry has been cancelled.',
  }),
  es: Object.freeze({
    kiosk_welcome: 'Bienvenido A La Sala De Poker',
    kiosk_scan_or_phone: 'Escanee Su Tarjeta De Jugador O Ingrese Su Teléfono',
    kiosk_check_in: 'Registrarse Ahora',
    kiosk_join_waitlist: 'Unirse A Lista De Espera',
    kiosk_select_language: 'Idioma',
    waiver_title: 'Se Requiere Firma Del Reglamento Y Exención Actualizada',
    waiver_accept: 'Acepto Y Firmo Digitalmente',
    waiver_version_label: 'Versión Requerida',
    waitlist_position: 'Posición En Lista',
    waitlist_eta_label: 'Espera Estimada',
    waitlist_eta_soon: 'Asiento Disponible Pronto',
    waitlist_on_my_way: 'Voy En Camino',
    waitlist_slide_back: 'Bajar 2 Lugares',
    waitlist_pass_seat: 'Liberar Asiento',
    waitlist_arrived_gps: 'Ya Llegué (Check-In GPS)',
    happy_hour_active: 'Promoción De Horario Valle Activa',
    comps_multiplier_active: '2x Puntos Comp Activos Ahora',
    flywheel_recap_title: 'Resumen De Sesión Y Entrenamiento GTO',
    flywheel_analyze_hands: 'Analizar Manos De La Sesión',
    flywheel_run_drills: 'Iniciar Práctica De Fugas GTO',
    sms_seat_called: '{venue}: ¡Su asiento para {game} está listo! Responda 1 en {mins} min para confirmar, o STOP para cancelar SMS.',
    sms_waitlist_joined: '{venue}: En lista de espera para {game} (#{pos}{eta}). Responda STATUS para ver turno o LEAVE para salir.',
    sms_waitlist_status: '{venue}: Posición #{pos} para {game}{eta}. Responda LEAVE para salir.',
    sms_waitlist_left: '{venue}: Su registro en lista de espera fue cancelado.',
  }),
  vi: Object.freeze({
    kiosk_welcome: 'Chào Mừng Đến Phòng Poker',
    kiosk_scan_or_phone: 'Quét Thẻ Hội Viên Hoặc Nhập Số Điện Thoại',
    kiosk_check_in: 'Đăng Ký Vào Phòng',
    kiosk_join_waitlist: 'Đăng Ký Danh Sách Chờ',
    kiosk_select_language: 'Ngôn Ngữ',
    waiver_title: 'Yêu Cầu Ký Nội Quy & Cam Kết Mới',
    waiver_accept: 'Tôi Đồng Ý & Ký Xác Nhận',
    waiver_version_label: 'Phiên Bản Yêu Cầu',
    waitlist_position: 'Vị Trí Chờ',
    waitlist_eta_label: 'Thời Gian Chờ Dự Kiến',
    waitlist_eta_soon: 'Sắp Có Ghế Trống',
    waitlist_on_my_way: 'Tôi Đang Đến',
    waitlist_slide_back: 'Lùi Lại 2 Vị Trí',
    waitlist_pass_seat: 'Nhường Ghế',
    waitlist_arrived_gps: 'Tôi Đã Tới Nơi (Check-In GPS)',
    happy_hour_active: 'Ưu Đãi Giờ Vàng Đang Mở',
    comps_multiplier_active: 'Nhân Đôi Điểm Thưởng (2x Comps)',
    flywheel_recap_title: 'Phân Tích GTO Sau Phiên Chơi',
    flywheel_analyze_hands: 'Phân Tích Ván Bài Đã Chơi',
    flywheel_run_drills: 'Luyện Tập Khắc Phục Lỗi GTO',
    sms_seat_called: '{venue}: Ghế bàn {game} của bạn đã sẵn sàng! Nhắn 1 trong {mins} phút để giữ ghế, hoặc STOP để hủy SMS.',
    sms_waitlist_joined: '{venue}: Đã vào danh sách chờ {game} (#{pos}{eta}). Nhắn STATUS để xem, LEAVE để hủy.',
    sms_waitlist_status: '{venue}: Bạn đang ở vị trí #{pos} bàn {game}{eta}. Nhắn LEAVE để hủy.',
    sms_waitlist_left: '{venue}: Đã hủy đăng ký danh sách chờ của bạn.',
  }),
  zh: Object.freeze({
    kiosk_welcome: '欢迎光临扑克俱乐部',
    kiosk_scan_or_phone: '请扫描会员卡二维码或输入手机号码',
    kiosk_check_in: '立即签到',
    kiosk_join_waitlist: '加入现金桌候补名单',
    kiosk_select_language: '语言',
    waiver_title: '请阅读并签署最新俱乐部章程与免责声明',
    waiver_accept: '我已阅读并同意电子签名',
    waiver_version_label: '要求版本',
    waitlist_position: '候补顺位',
    waitlist_eta_label: '预计等待时间',
    waitlist_eta_soon: '即将安排入座',
    waitlist_on_my_way: '正在路上',
    waitlist_slide_back: '顺延 2 个位置',
    waitlist_pass_seat: '放弃座位',
    waitlist_arrived_gps: '我已到达俱乐部 (GPS 签到)',
    happy_hour_active: '闲时优惠费率进行中',
    comps_multiplier_active: '双倍积分 (2x Comps) 进行中',
    flywheel_recap_title: '牌局复盘与 GTO 漏洞训练',
    flywheel_analyze_hands: '查看已解锁手牌 GTO 分析',
    flywheel_run_drills: '开始针对性 GTO 训练',
    sms_seat_called: '{venue}: 您的 {game} 座位已准备好！请在 {mins} 分钟内回复 1 保留座位，回复 STOP 退订短信。',
    sms_waitlist_joined: '{venue}: 已加入 {game} 候补 (#{pos}{eta})。回复 STATUS 查询进度，回复 LEAVE 取消。',
    sms_waitlist_status: '{venue}: 您在 {game} 候补第 #{pos} 位{eta}。回复 LEAVE 取消。',
    sms_waitlist_left: '{venue}: 您的候补登记已取消。',
  }),
  ko: Object.freeze({
    kiosk_welcome: '포커 룸에 오신 것을 환영합니다',
    kiosk_scan_or_phone: '플레이어 카드를 스캔하거나 전화번호를 입력하세요',
    kiosk_check_in: '지금 체크인',
    kiosk_join_waitlist: '웨이팅 리스트 등록',
    kiosk_select_language: '언어',
    waiver_title: '업데이트된 클럽 규정 및 면책 동의서 서명 필요',
    waiver_accept: '동의 및 전자 서명 완료',
    waiver_version_label: '필수 버전',
    waitlist_position: '대기 순번',
    waitlist_eta_label: '예상 대기 시간',
    waitlist_eta_soon: '곧 좌석 안내 예정',
    waitlist_on_my_way: '지금 가는 중',
    waitlist_slide_back: '2순번 뒤로 이동',
    waitlist_pass_seat: '좌석 포기',
    waitlist_arrived_gps: '도착 완료 (주차장 GPS 체크인)',
    happy_hour_active: '해피아워 할인 적용 중',
    comps_multiplier_active: '2배 콤프 적립 진행 중',
    flywheel_recap_title: '세션 리캡 및 GTO 약점 훈련',
    flywheel_analyze_hands: '공개된 핸드 GTO 분석 보기',
    flywheel_run_drills: '맞춤형 GTO 드릴 시작',
    sms_seat_called: '{venue}: {game} 좌석이 준비되었습니다! {mins}분 내 1을 답장해 좌석을 확정하세요 (수신거부 STOP).',
    sms_waitlist_joined: '{venue}: {game} 대기 등록 완료 (#{pos}{eta}). 상태 확인 STATUS, 취소 LEAVE.',
    sms_waitlist_status: '{venue}: 현재 {game} 대기 #{pos}번입니다{eta}. 취소 LEAVE.',
    sms_waitlist_left: '{venue}: 대기 리스트 등록이 취소되었습니다.',
  }),
});

/**
 * Normalize an incoming locale code (e.g. 'es-MX', 'zh-CN', 'VI') to one of
 * `SUPPORTED_PLAYER_LOCALES`, defaulting safely to `'en'`.
 */
export function normalizePlayerLocale(rawLocale) {
  if (typeof rawLocale !== 'string') return 'en';
  const base = rawLocale.trim().toLowerCase().split(/[-_]/)[0];
  return SUPPORTED_PLAYER_LOCALES.includes(base) ? base : 'en';
}

/**
 * Translate a player-facing UI key with `{token}` interpolation and safe
 * English fallback.
 */
export function tPlayer(key, locale = 'en', vars = null) {
  const lang = normalizePlayerLocale(locale);
  const dict = CATALOG[lang] || CATALOG.en;
  let template = dict[key] || CATALOG.en[key] || String(key || '');
  if (vars && typeof vars === 'object') {
    for (const [k, v] of Object.entries(vars)) {
      template = template.split(`{${k}}`).join(v == null ? '' : String(v));
    }
  }
  return template;
}

/**
 * Format a localized Two-Way Waitlist SMS message (`sms_seat_called`,
 * `sms_waitlist_joined`, `sms_waitlist_status`, `sms_waitlist_left`).
 */
export function formatLocalizedWaitlistSms(templateKey, {
  locale = 'en',
  venueName = 'Club Commander',
  gameLabel = 'NLH',
  position = 1,
  holdMinutes = 10,
  etaText = '',
} = {}) {
  const cleanEta = etaText ? ` (${etaText})` : '';
  return tPlayer(templateKey, locale, {
    venue: String(venueName || 'Club Commander').trim(),
    game: String(gameLabel || 'Poker').trim(),
    pos: Number.isFinite(Number(position)) ? Number(position) : 1,
    mins: Number.isFinite(Number(holdMinutes)) ? Number(holdMinutes) : 10,
    eta: cleanEta,
  });
}

export function getPlayerLocaleCatalog(locale = 'en') {
  return CATALOG[normalizePlayerLocale(locale)] || CATALOG.en;
}
