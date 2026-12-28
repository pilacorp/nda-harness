import { readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";

const HEADER_RE =
  /^Read file (.+), (?:0 lines|line (\d+)|lines (\d+)-(\d+))(?: \(offset \d+ is past the end; the file has \d+ lines?\))?$/;
const NUMBERED_RE = /^(\d+): ?(.*)$/;
const TRUNCATED_RE = /^\[Output truncated\. Continue reading with offset: (\d+)\]$/;
const DIRECTORY_RE = /^Read directory /;

const MAX_SESSIONS = 16;
const MAX_READS_PER_SESSION = 24;
const MAX_SNAPSHOT_CHARS = 200_000;
const MAX_CACHE_CHARS = 800_000;

export function displayLines(raw) {
  const text = String(raw ?? "");
  if (text === "") return [];
  const parts = text.split("\n");
  if (text.endsWith("\n")) parts.pop();
  return parts;
}

export function resultText(result) {
  const content = result?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((part) => part && part.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("\n");
}

export function parseReadDisplay(text) {
  const source = String(text ?? "");
  if (!source || DIRECTORY_RE.test(source)) return null;
  const rows = source.split("\n");
  const header = HEADER_RE.exec(rows[0] || "");
  if (!header) return null;
  const path = header[1];
  let start = 1;
  let end = 0;
  if (header[2]) {
    start = Number(header[2]);
    end = start;
  } else if (header[3] && header[4]) {
    start = Number(header[3]);
    end = Number(header[4]);
  }
  const lines = [];
  let truncated = false;
  let next;
  for (const row of rows.slice(1)) {
    const trunc = TRUNCATED_RE.exec(row);
    if (trunc) {
      truncated = true;
      next = Number(trunc[1]);
      continue;
    }
    const numbered = NUMBERED_RE.exec(row);
    if (!numbered) return null;
    const lineNo = Number(numbered[1]);
    if (lineNo !== start + lines.length) return null;
    lines.push(numbered[2]);
  }
  if (end === 0 && lines.length === 0) {
    start = 1;
    end = 0;
  } else if (lines.length !== Math.max(0, end - start + 1)) {
    return null;
  }
  return { path, start, end, lines, truncated, next, text: source };
}

export function renderReadDisplay(path, raw, offset = 1, truncated = false, next) {
  const lines = displayLines(raw);
  const rows = [];
  if (lines.length === 0) rows.push(`Read file ${path}, 0 lines`);
  else rows.push(`Read file ${path}, lines ${offset}-${offset + lines.length - 1}`);
  lines.forEach((line, index) => rows.push(`${offset + index}: ${line}`));
  if (truncated) rows.push(`[Output truncated. Continue reading with offset: ${next}]`);
  return rows.join("\n");
}

function normalizePath(filePath, baseDir) {
  if (!filePath) return "";
  return resolve(baseDir || process.cwd(), String(filePath));
}

function samePath(left, right, baseDir) {
  return normalizePath(left, baseDir) === normalizePath(right, baseDir);
}

export async function proveSafeRawRead({ input, result, baseDir } = {}) {
  const fail = (reason) => ({ safe: false, reason });
  if (!input || typeof input !== "object") return fail("missing-input");
  if (result?.output?.type !== "text") return fail("not-text");
  if (result?.metadata?.truncated) return fail("truncated");
  const displayed = resultText(result);
  const parsed = parseReadDisplay(displayed);
  if (!parsed) return fail("header");
  if (parsed.truncated) return fail("truncated");
  const requested = input.path || input.filePath;
  if (!requested || !samePath(parsed.path, requested, baseDir)) return fail("path");
  const offset = Number(result.output.offset || input.offset || 1);
  if (parsed.start !== offset) return fail("range");
  if (input.offset != null && Number(input.offset) !== parsed.start) return fail("range");
  const raw = result.output.content;
  if (typeof raw !== "string") return fail("raw");
  if (displayLines(raw).join("\n") !== parsed.lines.join("\n")) return fail("correspondence");
  if (parsed.start !== 1 || result.output.next != null) return fail("partial");
  if (input.limit != null && parsed.lines.length > Number(input.limit)) return fail("range");
  if (renderReadDisplay(parsed.path, raw) !== displayed) return fail("correspondence");
  const path = normalizePath(requested, baseDir);
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size !== Buffer.byteLength(raw)) return fail("stale");
    if (!(await readFile(path)).equals(Buffer.from(raw))) return fail("stale");
  } catch {
    return fail("disk");
  }
  return {
    safe: true,
    raw,
    complete: true,
    path: normalizePath(requested, baseDir),
    start: parsed.start,
    end: parsed.end,
  };
}

export function snapshotFromDisplay(filePath, decorated, extra = {}) {
  const parsed = parseReadDisplay(decorated);
  if (!parsed) return null;
  return {
    path: filePath || parsed.path,
    displayPath: parsed.path,
    decorated: String(decorated),
    numberedBody: parsed.lines.map((line, index) => `${parsed.start + index}: ${line}`).join("\n"),
    start: parsed.start,
    end: parsed.end,
    truncated: parsed.truncated,
    ...extra,
  };
}

function numberedLines(text) {
  return String(text ?? "")
    .split("\n")
    .filter((line) => NUMBERED_RE.test(line));
}

function headerPath(text) {
  const first = String(text ?? "").split("\n")[0] || "";
  const match = HEADER_RE.exec(first);
  return match ? match[1] : "";
}

function oneLineReplacement(left, right) {
  const a = String(left).split("\n");
  const b = String(right).split("\n");
  if (a.length !== b.length || a.length < 2) return false;
  let diffs = 0;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) diffs += 1;
  }
  return diffs === 1;
}

export function isContaminatedWrite(content, snapshot) {
  const text = String(content ?? "");
  if (!snapshot || !text) return { blocked: false };
  const target = snapshot.path || snapshot.displayPath;
  const parsedHeader = headerPath(text);
  if (parsedHeader && parsedHeader !== snapshot.displayPath && parsedHeader !== snapshot.path && parsedHeader !== target) {
    return { blocked: false };
  }
  if (parsedHeader && (parsedHeader === snapshot.displayPath || parsedHeader === snapshot.path || parsedHeader === target)) {
    return { blocked: true, reason: "decorated-header" };
  }
  if (text.includes(`Read file ${snapshot.displayPath},`) || text.includes(`Read file ${snapshot.path},`)) {
    return { blocked: true, reason: "decorated-header" };
  }
  if (text === snapshot.decorated || text.includes(snapshot.decorated)) {
    return { blocked: true, reason: "decorated-read" };
  }
  if (snapshot.numberedBody && (text === snapshot.numberedBody || (snapshot.end > snapshot.start && text.includes(snapshot.numberedBody)))) {
    return { blocked: true, reason: "numbered-body" };
  }
  if (oneLineReplacement(snapshot.decorated, text) || oneLineReplacement(snapshot.numberedBody, text)) {
    return { blocked: true, reason: "replaced-line" };
  }
  const writeNumbered = numberedLines(text);
  const snapNumbered = numberedLines(snapshot.decorated);
  if (
    writeNumbered.length >= 2 &&
    snapNumbered.length >= 2 &&
    writeNumbered.length === snapNumbered.length &&
    writeNumbered.filter((line, index) => line === snapNumbered[index]).length >= snapNumbered.length - 1
  ) {
    return { blocked: true, reason: "numbered-overlap" };
  }
  return { blocked: false };
}

export function retryGuidance(filePath) {
  return [
    `NDA numbered-write guard blocked a write to ${filePath || "the target file"}.`,
    "The content matches OpenCode's decorated read of the same file, including a Read file header and/or `<line>: ` prefixes.",
    "Disk was not changed.",
    "Retry with the raw file content only.",
    "Do not paste the Read file header, line-number prefixes, a partial read, or a truncated read as a full-file rewrite.",
  ].join(" ");
}

export function createReadCache() {
  const sessions = new Map();
  let chars = 0;

  function evict() {
    while (sessions.size > MAX_SESSIONS) {
      const oldest = sessions.keys().next().value;
      const reads = sessions.get(oldest) || new Map();
      for (const snapshot of reads.values()) chars -= snapshot.decorated.length;
      sessions.delete(oldest);
    }
    while (chars > MAX_CACHE_CHARS && sessions.size) {
      const oldest = sessions.keys().next().value;
      const reads = sessions.get(oldest) || new Map();
      for (const snapshot of reads.values()) chars -= snapshot.decorated.length;
      sessions.delete(oldest);
    }
  }

  return {
    remember(sessionID, snapshot) {
      if (!snapshot?.decorated || snapshot.decorated.length > MAX_SNAPSHOT_CHARS) return;
      const sid = String(sessionID || "global");
      if (!sessions.has(sid)) sessions.set(sid, new Map());
      const reads = sessions.get(sid);
      const key = snapshot.path;
      const previous = reads.get(key);
      if (previous) chars -= previous.decorated.length;
      reads.set(key, snapshot);
      chars += snapshot.decorated.length;
      if (reads.size > MAX_READS_PER_SESSION) {
        const first = reads.keys().next().value;
        const dropped = reads.get(first);
        reads.delete(first);
        chars -= dropped.decorated.length;
      }
      evict();
    },
    lookup(sessionID, filePath, baseDir) {
      const key = normalizePath(filePath, baseDir);
      const sid = String(sessionID || "global");
      return sessions.get(sid)?.get(key) ?? null;
    },
    clear() {
      sessions.clear();
      chars = 0;
    },
  };
}

export function applyRawReadResult(result, raw) {
  if (!result || typeof raw !== "string") return result;
  if (typeof result.content === "string") {
    result.content = raw;
    return result;
  }
  if (Array.isArray(result.content)) {
    let replaced = false;
    result.content = result.content.map((part) => {
      if (!replaced && part && part.type === "text") {
        replaced = true;
        return { ...part, text: raw };
      }
      return part;
    });
    if (!replaced) result.content = [{ type: "text", text: raw }, ...result.content];
  } else {
    result.content = [{ type: "text", text: raw }];
  }
  return result;
}

export { normalizePath };
