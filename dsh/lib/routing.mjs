import { classifyWithJev } from "../core/jev.mjs";
import { decide } from "../core/policy.mjs";
import { riskFloor } from "../core/risk.mjs";
import { isSensitive } from "../core/sanitize.mjs";
import { extractTask, shouldClassify } from "../core/select.mjs";
import { workflowInstructions } from "../core/workflow.mjs";

export const ENV_KEYS = [
  "OMNIROUTE_BASE_URL",
  "OMNIROUTE_API_KEY",
  "NDA_DECISION_ENABLED",
  "NDA_DECISION_MODEL",
  "NDA_DECISION_TIMEOUT_MS",
  "NDA_DECISION_MIN_CONFIDENCE",
  "NDA_DECISION_ALLOW_LOOPBACK",
  "NDA_DECISION_DEBUG",
  "NDA_STRICT",
];

const MAX_SESSIONS = 64;
const MAX_SEEN = 512;
const PAUSING = new Set(["non-develop-command", "non-coding-question", "non-coding"]);
const RECALL_BLOCK = /<(openviking-context|memory|memory-context|recall|recalled-context|system-reminder|skill_content|tool_result|tool-result)\b[^>]*>[\s\S]*?<\/\1>/gi;
const OPEN_RECALL = /<(openviking-context|memory|memory-context|recall|recalled-context|system-reminder|skill_content|tool_result|tool-result)\b[^>]*>[\s\S]*$/i;

/** Read classifier settings only from the launching process and the user's DSH home. */
export function trustedEnv(snapshot, fallback = process.env) {
  const env = {};
  for (const key of ENV_KEYS) {
    const value = snapshot ? snapshot.getFrom(key, ["process", "user-env"])?.value : fallback[key];
    if (value !== undefined && value !== "") env[key] = String(value);
  }
  return env;
}

export function classificationEnabled(config = {}, env = {}) {
  return config.classify !== false && config.enabled !== false && String(env.NDA_DECISION_ENABLED ?? "1") !== "0";
}

export function messageText(message) {
  const content = Array.isArray(message?.content) ? message.content : [];
  return content.filter((part) => part?.type === "text" && typeof part.text === "string").map((part) => part.text).join("\n");
}

/** Remove recall, context and tool blocks embedded in a user prompt. */
export function stripForeignContext(text) {
  return String(text || "").replace(RECALL_BLOCK, "\n").replace(OPEN_RECALL, "").trim();
}

function normalizeCommand(text) {
  return text.replace(/(^|\s)\/nda-(develop|review|verify)(?=\s|$)/gi, "$1/$2");
}

export function isUserMessage(message) {
  return message?.role === "user" && message?.source?.kind === "user" && message.source.form === undefined;
}

/** Map one DSH inbox message onto the router's event shape. */
export function normalizeEvent(agent, message, { role, strict = false } = {}) {
  const header = agent?.session?.header || {};
  const child = header.origin === "subagent" || Number(header.delegationDepth || 0) > 0;
  const raw = messageText(message);
  const task = normalizeCommand(stripForeignContext(raw));
  const user = isUserMessage(message);
  return {
    sessionId: String(agent?.session?.id ?? ""),
    messageId: String(message?.id ?? ""),
    task,
    agent: role || "",
    parentId: child ? String(header.parentSession || "child") : "",
    strict: Boolean(strict) || /\bstrict\b/i.test(task),
    kind: user ? "prompt" : String(message?.source?.kind || "unknown"),
    source: message?.source?.kind === "tool" ? "tool" : "",
    mixedRecall: raw.trim() !== "" && task === "",
  };
}

function bounded(map, limit) {
  while (map.size > limit) map.delete(map.keys().next().value);
}

export function dshInstructions(decision) {
  const text = workflowInstructions(decision).replace(
    "Isolate writers only when scopes are disjoint and T3 worktrees exist; otherwise write sequentially.",
    "Write sequentially.",
  );
  return `${text}\nOn DSH, start child roles with the nda_delegate tool.`;
}

export function createRouter({ env = {}, enabled = true, strict = false, fetchImpl, log } = {}) {
  const settings = Object.freeze({ ...env });
  const sessions = new Map();
  const seen = new Set();
  const controller = new AbortController();
  let disposed = false;
  const emit = typeof log === "function" ? log : () => {};

  const fetcher = (url, init) => (fetchImpl || fetch)(url, {
    ...init,
    signal: AbortSignal.any([init.signal, controller.signal]),
  });

  function session(id) {
    let state = sessions.get(id);
    if (state) sessions.delete(id);
    else state = { decision: undefined, paused: false, pending: undefined, injected: undefined };
    sessions.set(id, state);
    bounded(sessions, MAX_SESSIONS);
    return state;
  }

  function gate(event) {
    if (!event.sessionId || !event.messageId) return { classify: false, reason: "missing-id" };
    if (seen.has(`${event.sessionId}:${event.messageId}`)) return { classify: false, reason: "duplicate-message" };
    if (event.mixedRecall) return { classify: false, reason: "injected-memory" };
    const promptText = String(event.task || "");
    const result = shouldClassify({
      promptText,
      kind: event.kind || "prompt",
      source: event.source,
      agent: event.agent,
      parentID: event.parentId,
      sessionID: event.sessionId,
      messageID: event.messageId,
      seen,
    });
    if (!result.classify && result.reason === "non-coding") {
      const task = extractTask(promptText);
      if (riskFloor(task).investigate) return { classify: true, task, reason: "investigate" };
    }
    return result;
  }

  function admit(event = {}) {
    if (disposed) return { classify: false, reason: "disposed" };
    if (!enabled) return { classify: false, reason: "disabled" };
    const result = gate(event);
    const key = `${event.sessionId}:${event.messageId}`;
    const remember = () => {
      seen.add(key);
      while (seen.size > MAX_SEEN) seen.delete(seen.values().next().value);
    };
    if (!result.classify) {
      if (PAUSING.has(result.reason)) {
        remember();
        const state = session(event.sessionId);
        state.paused = true;
        state.generation = (state.generation || 0) + 1;
      }
      return { classify: false, reason: result.reason };
    }
    remember();
    const state = session(event.sessionId);
    state.paused = false;
    const generation = (state.generation = (state.generation || 0) + 1);
    const task = result.task || extractTask(event.task);
    const fresh = result.reason === "develop";
    const messageId = event.messageId;
    const wantsStrict = strict || event.strict === true || /\bstrict\b/i.test(String(event.task || ""));
    const previousRun = state.pending || Promise.resolve();

    const classification = isSensitive(task)
      ? Promise.resolve({ ok: false, reason: "sensitive-input" })
      : classifyWithJev({ request: task, env: settings, fetchImpl: fetcher, log: emit })
        .catch(() => ({ ok: false, reason: "unavailable" }));

    const run = Promise.all([previousRun, classification]).then(([, outcome]) => {
      if (disposed || sessions.get(event.sessionId) !== state) return undefined;
      const previous = fresh ? undefined : state.decision;
      const decision = decide({ task, classification: outcome, previousLevel: previous?.level, env: settings });
      state.decision = Object.freeze({
        ...decision,
        durationMs: outcome.durationMs,
        fallbackReason: outcome.reason,
        strict: wantsStrict || previous?.strict === true,
        messageId,
        generation,
      });
      return state.decision;
    });
    state.pending = run;
    run.finally(() => {
      if (state.pending === run) state.pending = undefined;
    });
    return { classify: true, reason: result.reason };
  }

  async function beforeModel(event = {}, { signal } = {}) {
    if (disposed || !enabled || event.parentId) return undefined;
    if (event.agent && event.agent !== "nda-orchestrator") return undefined;
    const state = sessions.get(event.sessionId);
    if (!state || state.paused) return undefined;
    while (state.pending) {
      const pending = state.pending;
      if (signal) {
        if (signal.aborted) return undefined;
        await new Promise((done) => {
          const stop = () => done();
          signal.addEventListener("abort", stop, { once: true });
          pending.finally(() => {
            signal.removeEventListener("abort", stop);
            done();
          });
        });
        if (signal.aborted) return undefined;
      } else {
        await pending;
      }
      if (state.pending === pending) state.pending = undefined;
    }
    if (disposed || state.paused || !state.decision) return undefined;
    if (state.injected === state.decision.generation) return undefined;
    state.injected = state.decision.generation;
    return { decision: state.decision, text: dshInstructions(state.decision) };
  }

  return {
    admit,
    beforeModel,
    decisionFor: (sessionId) => sessions.get(sessionId)?.decision,
    forget: (sessionId) => sessions.delete(sessionId),
    size: () => ({ sessions: sessions.size, seen: seen.size }),
    dispose() {
      disposed = true;
      controller.abort();
      sessions.clear();
      seen.clear();
    },
  };
}
