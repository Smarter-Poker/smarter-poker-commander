/**
 * Player-facing words on the Counter Screen (/commander/desk-display), in the
 * same four languages as the kiosk and lobby (src/lib/commander/i18n.js).
 * Kept beside the screen so the shared player dictionary is not edited by
 * every feature. Every key has all four languages; deskT falls back to English.
 */
import { SUPPORTED_LANGS } from './i18n';

export const DESK_DISPLAY_STRINGS = {
  welcome_to: { en: 'Welcome To {venue}', es: 'Bienvenido A {venue}', zh: '欢迎来到 {venue}', vi: 'Chào Mừng Đến {venue}' },
  welcome_sub: { en: 'Your Host Will Be With You Shortly', es: 'Su Anfitrión Lo Atenderá En Breve', zh: '工作人员马上为您服务', vi: 'Nhân Viên Sẽ Phục Vụ Bạn Ngay' },
  pair_title: { en: 'Pair This Counter Screen', es: 'Vincular Esta Pantalla De Mostrador', zh: '配对此柜台屏幕', vi: 'Ghép Nối Màn Hình Quầy Này' },
  pair_help: { en: 'Enter The 6-Character Code Shown On The Staff Screen', es: 'Ingrese El Código De 6 Caracteres Que Aparece En La Pantalla Del Personal', zh: '输入员工屏幕上显示的 6 位代码', vi: 'Nhập Mã 6 Ký Tự Hiển Thị Trên Màn Hình Nhân Viên' },
  pair_button: { en: 'Pair Screen', es: 'Vincular Pantalla', zh: '配对屏幕', vi: 'Ghép Nối' },
  pairing: { en: 'Pairing...', es: 'Vinculando...', zh: '正在配对...', vi: 'Đang Ghép Nối...' },
  pair_failed: { en: 'That Code Is Not Valid Or Has Expired', es: 'Ese Código No Es Válido O Ha Vencido', zh: '代码无效或已过期', vi: 'Mã Không Hợp Lệ Hoặc Đã Hết Hạn' },
  unpaired_notice: { en: 'This Screen Was Unpaired. Ask Staff For A New Code.', es: 'Esta Pantalla Fue Desvinculada. Pida Un Código Nuevo Al Personal.', zh: '此屏幕已解除配对，请向员工索取新代码。', vi: 'Màn Hình Đã Bị Hủy Ghép Nối. Hãy Xin Mã Mới Từ Nhân Viên.' },
  details_title: { en: 'Please Check Your Details', es: 'Por Favor Revise Sus Datos', zh: '请核对您的信息', vi: 'Vui Lòng Kiểm Tra Thông Tin' },
  name: { en: 'Name', es: 'Nombre', zh: '姓名', vi: 'Tên' },
  first_name: { en: 'First Name', es: 'Nombre', zh: '名', vi: 'Tên' },
  last_name: { en: 'Last Name', es: 'Apellido', zh: '姓', vi: 'Họ' },
  email: { en: 'Email', es: 'Correo', zh: '电子邮件', vi: 'Email' },
  phone: { en: 'Phone', es: 'Teléfono', zh: '电话', vi: 'Điện Thoại' },
  looks_right: { en: 'Looks Right', es: 'Todo Correcto', zh: '信息正确', vi: 'Thông Tin Đúng' },
  something_wrong: { en: 'Something Is Wrong', es: 'Hay Un Error', zh: '有错误', vi: 'Có Sai Sót' },
  what_wrong: { en: 'What Needs Fixing?', es: '¿Qué Hay Que Corregir?', zh: '哪里需要修改？', vi: 'Cần Sửa Gì?' },
  note_placeholder: { en: 'Optional: Type The Correct Spelling', es: 'Opcional: Escriba La Forma Correcta', zh: '可选：输入正确拼写', vi: 'Tùy Chọn: Nhập Cách Viết Đúng' },
  send_to_staff: { en: 'Send To Staff', es: 'Enviar Al Personal', zh: '发送给员工', vi: 'Gửi Cho Nhân Viên' },
  cancel: { en: 'Cancel', es: 'Cancelar', zh: '取消', vi: 'Hủy' },
  thanks_confirmed: { en: 'Thank You! Your Details Are Confirmed.', es: '¡Gracias! Sus Datos Están Confirmados.', zh: '谢谢！您的信息已确认。', vi: 'Cảm Ơn! Thông Tin Đã Được Xác Nhận.' },
  thanks_flagged: { en: 'Thanks! Staff Will Fix That For You.', es: '¡Gracias! El Personal Lo Corregirá.', zh: '谢谢！员工会为您更正。', vi: 'Cảm Ơn! Nhân Viên Sẽ Sửa Cho Bạn.' },
  waiver_title: { en: 'Club Rules & Membership Waiver', es: 'Reglas Del Club Y Exención De Membresía', zh: '俱乐部规则与会员免责声明', vi: 'Nội Quy Câu Lạc Bộ & Miễn Trừ Hội Viên' },
  waiver_agree: { en: 'I Agree To The Club Rules & Membership Terms', es: 'Acepto Las Reglas Del Club Y Los Términos De Membresía', zh: '我同意俱乐部规则和会员条款', vi: 'Tôi Đồng Ý Với Nội Quy Và Điều Khoản Hội Viên' },
  sign_here: { en: 'Sign Here With Your Finger', es: 'Firme Aquí Con Su Dedo', zh: '请用手指在此签名', vi: 'Ký Tên Tại Đây Bằng Ngón Tay' },
  clear: { en: 'Clear', es: 'Borrar', zh: '清除', vi: 'Xóa' },
  submit_signature: { en: 'Submit Signature', es: 'Enviar Firma', zh: '提交签名', vi: 'Gửi Chữ Ký' },
  signed_thanks: { en: 'Signed. Thank You!', es: 'Firmado. ¡Gracias!', zh: '已签名，谢谢！', vi: 'Đã Ký. Cảm Ơn!' },
  signature_too_large: { en: 'Please Clear And Sign Again', es: 'Borre Y Firme De Nuevo', zh: '请清除后重新签名', vi: 'Vui Lòng Xóa Và Ký Lại' },
  selfie_title: { en: 'Member Photo', es: 'Foto De Miembro', zh: '会员照片', vi: 'Ảnh Hội Viên' },
  selfie_help: { en: 'Look At The Camera And Tap Take Photo', es: 'Mire A La Cámara Y Toque Tomar Foto', zh: '请看镜头并点击拍照', vi: 'Nhìn Vào Camera Và Nhấn Chụp Ảnh' },
  take_photo: { en: 'Take Photo', es: 'Tomar Foto', zh: '拍照', vi: 'Chụp Ảnh' },
  retake: { en: 'Retake', es: 'Repetir', zh: '重拍', vi: 'Chụp Lại' },
  use_photo: { en: 'Use This Photo', es: 'Usar Esta Foto', zh: '使用这张照片', vi: 'Dùng Ảnh Này' },
  skip: { en: 'Skip', es: 'Omitir', zh: '跳过', vi: 'Bỏ Qua' },
  camera_unavailable: { en: 'Camera Unavailable. Staff Can Take Your Photo.', es: 'Cámara No Disponible. El Personal Puede Tomar Su Foto.', zh: '无法使用摄像头，员工可以为您拍照。', vi: 'Không Dùng Được Camera. Nhân Viên Có Thể Chụp Cho Bạn.' },
  photo_sent: { en: 'Photo Sent. Thank You!', es: 'Foto Enviada. ¡Gracias!', zh: '照片已发送，谢谢！', vi: 'Đã Gửi Ảnh. Cảm Ơn!' },
  review_title: { en: 'Your Membership', es: 'Su Membresía', zh: '您的会员资格', vi: 'Hội Viên Của Bạn' },
  plan: { en: 'Plan', es: 'Plan', zh: '套餐', vi: 'Gói' },
  total_due: { en: 'Total Due', es: 'Total A Pagar', zh: '应付总额', vi: 'Tổng Cần Trả' },
  complete_title: { en: 'Welcome To The Club, {name}!', es: '¡Bienvenido Al Club, {name}!', zh: '欢迎加入俱乐部，{name}！', vi: 'Chào Mừng Đến Câu Lạc Bộ, {name}!' },
  checkin_title: { en: 'Welcome Back, {name}!', es: '¡Bienvenido De Nuevo, {name}!', zh: '欢迎回来，{name}！', vi: 'Chào Mừng Trở Lại, {name}!' },
  checkin_sub: { en: 'You Are Checked In. Scan Below For Your Digital Pass.', es: 'Está Registrado. Escanee Abajo Para Su Pase Digital.', zh: '您已签到，请扫码获取电子会员卡。', vi: 'Bạn Đã Điểm Danh. Quét Bên Dưới Để Nhận Thẻ Điện Tử.' },
  member_number: { en: 'Member Number', es: 'Número De Miembro', zh: '会员编号', vi: 'Số Hội Viên' },
  scan_card: { en: 'Scan To Save Your Digital Member Card', es: 'Escanee Para Guardar Su Tarjeta De Miembro Digital', zh: '扫码保存您的电子会员卡', vi: 'Quét Để Lưu Thẻ Hội Viên Điện Tử' },
  connecting: { en: 'Connecting To The Desk...', es: 'Conectando Con El Mostrador...', zh: '正在连接前台...', vi: 'Đang Kết Nối Quầy...' },
};

export function deskT(lang, key, vars = {}) {
  const entry = DESK_DISPLAY_STRINGS[key];
  const safe = SUPPORTED_LANGS.includes(lang) ? lang : 'en';
  let text = entry ? (entry[safe] || entry.en) : key;
  for (const [k, v] of Object.entries(vars)) text = text.split(`{${k}}`).join(String(v ?? ''));
  return text;
}
