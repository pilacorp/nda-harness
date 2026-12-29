import { resolve } from "node:path";
import { createReadCache, isContaminatedWrite, resultText } from "../core/numbered-write.mjs";

const ENVELOPE = /^<path>([^\n]*)<\/path>\n<type>file<\/type>\n<content>\n([\s\S]*)\n<\/content>$/;
const NUMBERED = /^(\d+): (.*)$/;
const EDITOR_LINE = /^\s*(\d+)  (.*)$/;

const lf = (text) => String(text ?? "").replace(/\r\n/g, "\n");

export function retryGuidance(filePath) {
  return [
    `NDA numbered-write guard blocked a write to ${filePath || "the target file"}.`,
    "The content reproduces DSH's decorated read of the same file, including its <path> envelope and/or `<line>: ` prefixes.",
    "Disk was not changed.",
    "Retry with the raw file content only.",
  ].join(" ");
}

/** Build a snapshot from a DSH `read` result, or null when the output is not the known decoration. */
export function snapshotFromRead(result) {
  if (!result || result.isError) return null;
  const value = result.value;
  const displayed = resultText(result);
  const envelope = ENVELOPE.exec(displayed);
  if (!envelope || !value || typeof value.path !== "string" || !Array.isArray(value.lines)) return null;
  if (envelope[1] !== value.path) return null;
  const lines = value.lines;
  if (!lines.length) return null;
  const start = lines[0].number;
  if (!lines.every((line, index) => line?.number === start + index && typeof line.text === "string")) return null;
  const numberedBody = lines.map((line) => `${line.number}: ${line.text}`).join("\n");
  if (!envelope[2].startsWith(`${numberedBody}\n\n`)) return null;
  return {
    path: resolve(value.path),
    displayPath: value.path,
    decorated: displayed,
    numberedBody,
    rawBody: lines.map((line) => line.text).join("\n"),
    start,
    end: start + lines.length - 1,
    partial: start !== 1 || start + lines.length - 1 < value.totalLines,
  };
}

function snapshotFromEditor(path, result) {
  if (!result || result.isError) return null;
  const displayed = resultText(result);
  if (!displayed.startsWith("Here's the content of ")) return null;
  const rows = displayed.split("\n").slice(1);
  const parsed = [];
  for (const row of rows) {
    const match = EDITOR_LINE.exec(row);
    if (!match) break;
    parsed.push({ number: Number(match[1]), text: match[2], row });
  }
  if (!parsed.length) return null;
  return {
    path,
    displayPath: path,
    decorated: displayed,
    numberedBody: parsed.map((line) => line.row).join("\n"),
    rawBody: parsed.map((line) => line.text).join("\n"),
    start: parsed[0].number,
    end: parsed.at(-1).number,
    editor: true,
  };
}

function envelopeFor(text, path) {
  return text.includes(`<path>${path}</path>\n<type>file</type>`);
}

/** Decide whether candidate content reproduces the decoration of the same file. */
export function contamination(content, snapshot, path = snapshot?.path) {
  const text = lf(content);
  if (!text) return { blocked: false };
  const raw = snapshot ? lf(snapshot.rawBody) : "";
  if (snapshot && (text === raw || raw.includes(text))) return { blocked: false };
  for (const candidate of new Set([path, snapshot?.displayPath].filter(Boolean))) {
    if (envelopeFor(text, candidate) && !envelopeFor(raw, candidate)) return { blocked: true, reason: "decorated-envelope" };
  }
  if (!snapshot) return { blocked: false };
  const shared = isContaminatedWrite(text, snapshot);
  if (shared.blocked) {
    if (shared.reason !== "replaced-line" || looksNumbered(text, snapshot)) return shared;
  }
  // A copied excerpt of consecutive decorated lines.
  const decorated = new Set(snapshot.numberedBody.split("\n"));
  const rawRows = new Set(raw.split("\n"));
  let run = 0;
  for (const row of text.split("\n")) {
    run = decorated.has(row) && !rawRows.has(row) ? run + 1 : 0;
    if (run >= 2) return { blocked: true, reason: "numbered-excerpt" };
  }
  return { blocked: false };
}

function looksNumbered(text, snapshot) {
  const pattern = snapshot.editor ? EDITOR_LINE : NUMBERED;
  const rows = text.split("\n");
  return rows.filter((row) => pattern.test(row)).length >= Math.max(1, rows.length - 2);
}

function patchSections(input) {
  const sections = [];
  let current;
  for (const line of lf(input).split("\n")) {
    const header = /^\*\*\* (Add|Update|Delete) File: (.+)$/.exec(line.trim());
    if (header) {
      current = header[1] === "Delete" ? undefined : { path: header[2].trim(), added: [], removed: [] };
      if (current) sections.push(current);
      continue;
    }
    if (!current) continue;
    if (line.startsWith("+")) current.added.push(line.slice(1));
    else if (line.startsWith("-")) current.removed.push(line.slice(1));
  }
  return sections.map((section) => ({ path: section.path, fields: [section.removed.join("\n"), section.added.join("\n")] }));
}

/** Normalize a DSH mutation call into [{ path, fields }]. */
export function mutationsOf(name, args) {
  if (!args || typeof args !== "object") return [];
  const one = (path, fields) => (typeof path === "string" && path ? [{ path, fields: fields.filter((f) => typeof f === "string" && f) }] : []);
  if (name === "write") return one(args.file_path, [args.content]);
  if (name === "edit") return one(args.file_path, [args.old_string, args.new_string]);
  if (name === "apply_patch" && typeof args.input === "string") return patchSections(args.input);
  if (name === "str_replace_editor") {
    if (args.command === "create") return one(args.path, [args.file_text]);
    if (args.command === "str_replace") return one(args.path, [args.old_str, args.new_str]);
    if (args.command === "insert") return one(args.path, [args.new_str]);
  }
  return [];
}

export function createWriteGuard({ resolvePath = async (path) => resolve(path) } = {}) {
  const cache = createReadCache();
  const key = (sessionId, host) => (host ? `${sessionId}@${host}` : String(sessionId));

  async function observe({ sessionId, host, name, args, result, cwd }) {
    if (!sessionId) return false;
    let snapshot = null;
    if (name === "read") snapshot = snapshotFromRead(result);
    else if (name === "str_replace_editor" && args?.command === "view" && typeof args.path === "string") {
      snapshot = snapshotFromEditor(resolve(await resolvePath(args.path, cwd)), result);
    }
    if (!snapshot) return false;
    cache.remember(key(sessionId, host), snapshot);
    return true;
  }

  async function check({ sessionId, host, name, args, cwd }) {
    if (!sessionId) return { blocked: false };
    for (const mutation of mutationsOf(name, args)) {
      let path;
      try {
        path = resolve(await resolvePath(mutation.path, cwd));
      } catch {
        continue;
      }
      const snapshot = cache.lookup(key(sessionId, host), path);
      for (const field of mutation.fields) {
        const verdict = contamination(field, snapshot, path);
        if (verdict.blocked) return { ...verdict, path, guidance: retryGuidance(mutation.path) };
      }
    }
    return { blocked: false };
  }

  return { observe, check, dispose: () => cache.clear() };
}
