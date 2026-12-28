const TEXT_FIX_RE =
  /\b(whitespace|typo|label|comment|copy|wording|spacing)\b|khoảng trắng|chính tả|nhãn|chú thích/i;

const L3_RE =
  /\b(payment|refund|billing|ledger|payout|privilege|permission|authorize|authorization|grant|rbac|admin role|breaking (public )?contract|public contract|destructive migration|drop table|cross-service)\b|thanh toán|hoàn tiền|phân quyền|mở quyền|cấp quyền|phá vỡ hợp đồng|hợp đồng public|di trú phá hủy/i;

const AUTH_CHANGE_RE =
  /\b(authentication|authorization|oauth|password|credential|session token|auth middleware|shared auth)\b|xác thực|ủy quyền|mật khẩu|middleware xác thực/i;

const L2_RE =
  /\b(pagination|paginate|public (list )?api|endpoint|feature|coordinated|related components)\b|phân trang|api công khai/i;

const VAGUE_RE =
  /^(login failed|login failure|auth failed|cannot login|can't login|không đăng nhập được|đăng nhập thất bại)\.?$/i;

function maxLevel(a, b) {
  const order = { L1: 1, L2: 2, L3: 3 };
  return order[a] >= order[b] ? a : b;
}

export function riskFloor(text) {
  const task = String(text || "").trim();
  const reasons = [];
  let level = "L1";
  const textFix = TEXT_FIX_RE.test(task);
  const investigate = /^(sửa lỗi đăng nhập|fix login)( giúp tôi)?[.!?]?$/i.test(task) || VAGUE_RE.test(task) || (task.split(/\s+/).length <= 3 && /login|auth|đăng nhập/i.test(task));

  if (L3_RE.test(task) || (AUTH_CHANGE_RE.test(task) && (!textFix || /bypass|disable|remove|grant|allow|skip|bỏ qua|cho phép|vô hiệu/i.test(task)))) {
    level = "L3";
    reasons.push("sensitive-contract");
  } else if (!textFix && L2_RE.test(task)) {
    level = "L2";
    reasons.push("standard-feature");
  }

  if (investigate) reasons.push("investigate");
  return { level, reasons, investigate, textFix };
}

export function promoteLevel(current, floor) {
  return maxLevel(current || "L1", floor || "L1");
}

export { maxLevel };
