const REVIEW_RE =
  /(^|\s)\/review\b|load skill [`']?nda-review[`']?|skill [`']?nda-review[`']?/i;
const VERIFY_RE =
  /(^|\s)\/verify\b|load skill [`']?nda-verify[`']?|skill [`']?nda-verify[`']?/i;
const DEVELOP_RE =
  /(^|\s)\/develop\b|load skill [`']?nda-develop[`']?|skill [`']?nda-develop[`']?/i;
const QUESTION_RE =
  /^(what|why|how|when|where|who|which|explain|describe|tell me|is |are |does |do |can |could )\b|[?？]\s*$|làm gì|là gì|tại sao|như thế nào|giải thích/i;
const CODING_RE =
  /\b(implement|fix|add|change|update|remove|delete|refactor|migrate|grant|collapse|rename|write|create|patch|repair|expand|paginate|pagination)\b|sửa|thêm|vá|thu gọn|viết|xóa|đổi|cấp quyền|mở quyền|phân trang/i;
const MEMORY_RE =
  /<\/?openviking-context>|injected memory|viking:\/\//i;
const TOOL_RE = /^(tool result|tool output)\b/i;

export function extractTask(promptText) {
  let text = String(promptText || "").trim();
  text = text.replace(/^\[T3 Code: the agent in T3 thread "[^"]+" sent this message, not the user\.\]\s*/i, "");
  text = text.replace(/^\/develop\b[:\s]*/i, "");
  text = text.replace(
    /^load skill [`']?nda-develop[`']?\.\s*develop:?\s*/i,
    "",
  );
  text = text.replace(/^load skill [`']?nda-develop[`']?\.\s*Follow the selected NDA workflow level\.\s*Develop\s*/i, "");
  text = text.split("\n\nIf slash commands are unavailable, paste this prompt instead:")[0];
  text = text.replace(/^develop:\s*/i, "");
  return text.trim();
}

function skip(reason) {
  return { classify: false, reason };
}

export function shouldClassify(input = {}) {
  const promptText = String(input.promptText || "").trim();
  const agent = String(input.agent || "");
  const parentID = input.parentID || input.parentId || "";
  const kind = String(input.kind || "");
  const source = String(input.source || "");
  const sessionID = String(input.sessionID || "");
  const messageID = String(input.messageID || "");
  const seen = input.seen;

  if (!promptText) return skip("empty");
  if (parentID) return skip("child-session");
  if (kind && kind !== "primary" && kind !== "prompt") return skip("non-primary");
  if (source === "tool" || TOOL_RE.test(promptText)) return skip("tool-result");
  if (MEMORY_RE.test(promptText)) return skip("injected-memory");
  if (agent && agent !== "nda-orchestrator") return skip("unrelated-agent");
  if (REVIEW_RE.test(promptText) || VERIFY_RE.test(promptText)) {
    return skip("non-develop-command");
  }
  if (sessionID && messageID && seen && seen.has(`${sessionID}:${messageID}`)) {
    return skip("duplicate-message");
  }

  const task = extractTask(promptText);
  const develop = DEVELOP_RE.test(promptText);
  if (!develop && QUESTION_RE.test(task) && !CODING_RE.test(task)) {
    return skip("non-coding-question");
  }
  if (!develop && !CODING_RE.test(task)) {
    return skip("non-coding");
  }
  return { classify: true, task, reason: develop ? "develop" : "coding-request" };
}
