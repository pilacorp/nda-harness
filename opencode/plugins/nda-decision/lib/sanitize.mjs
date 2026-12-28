const SECRET_RE =
  /(sk-[A-Za-z0-9_-]{8,}|ovrk_[A-Fa-f0-9]{16,}|Bearer\s+[A-Za-z0-9._\-]{8,}|api[_-]?key\s*[:=]\s*\S+|OMNIROUTE_API_KEY\s*[:=]\s*\S+|OPENVIKING_API_KEY\s*[:=]\s*\S+)/gi;

const SENSITIVE_RE =
  /(sk-[A-Za-z0-9_-]{8,}|ovrk_[A-Fa-f0-9]{16,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|Bearer\s+[A-Za-z0-9._\-]{12,}|password\s*[:=]\s*\S+|api[_-]?key\s*[:=]\s*\S+|secret\s*[:=]\s*\S+)/i;

export function sanitizeRequest(text, limit = 480) {
  const cleaned = String(text || "")
    .replace(SECRET_RE, "[redacted]")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length <= limit) return cleaned;
  return `${cleaned.slice(0, limit - 1)}…`;
}

export function isSensitive(text) {
  return SENSITIVE_RE.test(String(text || ""));
}
