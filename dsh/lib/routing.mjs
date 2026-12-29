import { classifyWithJev } from "../core/jev.mjs";
import { decide } from "../core/policy.mjs";
import { maxLevel, riskFloor } from "../core/risk.mjs";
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
  "NDA_MODEL_ROUTING",
  "NDA_STRICT",
];

export const DEFAULT_ROUTE_PROVIDER = "omniroute";
export const DEFAULT_ROUTE_SOURCE = "implement";
export const DEFAULT_ROUTE_ALIASES = Object.freeze({ L1: "ask", L2: "implement", L3: "plan" });

const MAX_SESSIONS = 64;
const MAX_SEEN = 512;
const MAX_SPECULATIVE = 128;
const PAUSING = new Set(["non-develop-command", "non-coding-question", "non-coding"]);
const RECALL_BLOCK = /<(openviking-context|memory|memory-context|recall|recalled-context|system-reminder|skill_content|tool_result|tool-result)\b[^>]*>[\s\S]*?<\/\1>/gi;
const OPEN_RECALL = /<(openviking-context|memory|memory-context|recall|recalled-context|system-reminder|skill_content|tool_result|tool-result)\b[^>]*>[\s\S]*$/i;
const LEVELS = ["L1", "L2", "L3"];
const URL_RE = /:\/\//;
const DSH_REQUEST_RE =
  /^(?:please\s+|kindly\s+|hãy\s+|vui lòng\s+)?(?:build|develop|xây dựng|phát triển)\b/i;
const DSH_NEED_RE =
  /\b(?:need(?:s)?(?: you)? to|want(?:s)?(?: you)? to|help(?: me)?(?: to)?|please)\s+(?:build|develop)\b/i;
const LOG_RE = /^(?:error|warn(?:ing)?|info|debug|fatal)\b|\n\s+at\s+\S+/i;
const DSH_PARALLEL =
  "Use parallel independent reads. On DSH, issue independent nda_delegate writers in the same turn when each developer lists disjoint files. DSH provides no worktree isolation. If scopes overlap, are missing, dependent, or cannot be verified, write sequentially. Declared-file locks are not a sandbox for arbitrary shell writes. Keep at most three concurrent children on one parent.";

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

export function modelRoutingEnabled(config = {}, env = {}) {
  if (!classificationEnabled(config, env)) return false;
  const flag = String(env.NDA_MODEL_ROUTING ?? "");
  if (flag === "0") return false;
  if (flag === "1") return true;
  return config.modelRouting === true;
}

function assertModelId(value, label) {
  if (typeof value !== "string" || !value.trim() || URL_RE.test(value) || value.includes("/") || value.includes(" ")) {
    throw new TypeError(`nda-harness: ${label} must be a model id under the configured provider`);
  }
  return value.trim();
}

/** Validate optional route aliases. Missing levels keep the OmniRoute defaults. */
export function readRouteConfig(config = {}) {
  const provider = config.provider == null || config.provider === ""
    ? DEFAULT_ROUTE_PROVIDER
    : assertModelId(String(config.provider), "provider");
  const source = config.source == null || config.source === ""
    ? DEFAULT_ROUTE_SOURCE
    : assertModelId(String(config.source), "source alias");
  const aliases = { ...DEFAULT_ROUTE_ALIASES };
  if (config.routes != null) {
    if (typeof config.routes !== "object" || Array.isArray(config.routes)) {
      throw new TypeError("nda-harness: routes must be an object of L1, L2 and L3 model ids");
    }
    for (const key of Object.keys(config.routes)) {
      if (!LEVELS.includes(key)) throw new TypeError(`nda-harness: unknown route level ${key}`);
      aliases[key] = assertModelId(String(config.routes[key]), `routes.${key}`);
    }
  }
  return Object.freeze({ provider, source, aliases: Object.freeze(aliases) });
}

export function aliasForLevel(level, routes = readRouteConfig()) {
  return typeof level === "string" && Object.hasOwn(routes.aliases, level) ? routes.aliases[level] : undefined;
}

export function messageText(message) {
  const content = Array.isArray(message?.content) ? message.content : [];
  return content.filter((part) => part?.type === "text" && typeof part.text === "string").map((part) => part.text).join("\n");
}

export function messageModalities(message) {
  const content = Array.isArray(message?.content) ? message.content : [];
  const found = new Set(["text"]);
  for (const part of content) {
    if (part?.type === "image") found.add("image");
    if (part?.type === "file") found.add("file");
  }
  return found;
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
    modalities: [...messageModalities(message)],
  };
}

function bounded(map, limit) {
  while (map.size > limit) map.delete(map.keys().next().value);
}

/** Recognize DSH coding requests whose verbs are missing from the shared OpenCode filter. */
export function isDshCodingRequest(task) {
  const text = String(task || "").trim();
  if (!text || LOG_RE.test(text)) return false;
  return DSH_REQUEST_RE.test(text) || DSH_NEED_RE.test(text);
}

export function dshInstructions(decision) {
  const text = workflowInstructions(decision)
    .replace(
      "Isolate writers only when scopes are disjoint and T3 worktrees exist; otherwise write sequentially.",
      DSH_PARALLEL,
    )
    .replace(
      "Implement directly or delegate once to nda-developer.",
      "Implement directly, or delegate to one or more nda-developer children when each lists disjoint files. Otherwise write sequentially.",
    );
  return `${text}\nOn DSH, start child roles with the nda_delegate tool. Pass files for each developer write scope. Review with an explicit phase of spec or code.`;
}

function foldDecision(decision, fold) {
  if (!fold?.level) return decision;
  const level = maxLevel(decision.level, fold.level);
  if (level === decision.level) return decision;
  return Object.freeze({
    ...decision,
    level,
    source: fold.level === level ? fold.source : decision.source,
    promoted: true,
  });
}

export function createRouter({ env = {}, enabled = true, strict = false, routing = false, fetchImpl, log } = {}) {
  const settings = Object.freeze({ ...env });
  const sessions = new Map();
  const seen = new Set();
  const speculative = new Map();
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
      if (isDshCodingRequest(task)) return { classify: true, task, reason: "coding-request" };
      if (riskFloor(task).investigate) return { classify: true, task, reason: "investigate" };
    }
    return result;
  }

  function remember(key) {
    seen.add(key);
    while (seen.size > MAX_SEEN) seen.delete(seen.values().next().value);
  }

  function pauseSession(event, reason) {
    if (!PAUSING.has(reason)) return;
    remember(`${event.sessionId}:${event.messageId}`);
    const state = session(event.sessionId);
    state.paused = true;
    state.generation = (state.generation || 0) + 1;
  }

  function startClassification(task) {
    if (isSensitive(task)) return Promise.resolve({ ok: false, reason: "sensitive-input" });
    return classifyWithJev({ request: task, env: settings, fetchImpl: fetcher, log: emit })
      .catch(() => ({ ok: false, reason: "unavailable" }));
  }

  function commitDecision(state, { task, outcome, fresh, wantsStrict, messageId }) {
    const previous = fresh ? undefined : state.decision;
    const decision = decide({ task, classification: outcome, previousLevel: previous?.level, env: settings });
    state.paused = false;
    state.decision = Object.freeze({
      ...decision,
      durationMs: outcome.durationMs,
      fallbackReason: outcome.reason,
      strict: wantsStrict || previous?.strict === true,
      messageId,
      generation: (state.generation = (state.generation || 0) + 1),
    });
    return state.decision;
  }

  function admit(event = {}) {
    if (disposed) return { classify: false, reason: "disposed" };
    if (!enabled) return { classify: false, reason: "disabled" };
    const result = gate(event);
    const key = `${event.sessionId}:${event.messageId}`;
    if (!result.classify) {
      pauseSession(event, result.reason);
      return { classify: false, reason: result.reason };
    }
    remember(key);
    const state = session(event.sessionId);
    state.paused = false;
    const task = result.task || extractTask(event.task);
    const fresh = result.reason === "develop";
    const messageId = event.messageId;
    const wantsStrict = strict || event.strict === true || /\bstrict\b/i.test(String(event.task || ""));
    const previousRun = state.pending || Promise.resolve();

    const classification = startClassification(task);
    const run = Promise.all([previousRun, classification]).then(([, outcome]) => {
      if (disposed || sessions.get(event.sessionId) !== state) return undefined;
      return commitDecision(state, { task, outcome, fresh, wantsStrict, messageId });
    });
    state.pending = run;
    run.finally(() => {
      if (state.pending === run) state.pending = undefined;
    });
    return { classify: true, reason: result.reason };
  }

  function speculate(event = {}) {
    if (disposed) return { classify: false, reason: "disposed" };
    if (!enabled) return { classify: false, reason: "disabled" };
    const key = `${event.sessionId}:${event.messageId}`;
    if (speculative.has(key)) return { classify: true, reason: "duplicate-speculative" };
    const result = gate(event);
    if (!result.classify) {
      // Only a claimed prompt may pause the active workflow.
      return { classify: false, reason: result.reason };
    }
    remember(key);
    const task = result.task || extractTask(event.task);
    const entry = {
      event: { sessionId: event.sessionId, messageId: event.messageId, agent: event.agent, parentId: event.parentId, strict: event.strict },
      task,
      fresh: result.reason === "develop",
      wantsStrict: strict || event.strict === true || /\bstrict\b/i.test(String(event.task || "")),
      outcome: undefined,
      invalidated: false,
      started: Date.now(),
    };
    entry.promise = startClassification(task).then((outcome) => {
      if (!entry.invalidated) entry.outcome = outcome;
      return outcome;
    });
    speculative.set(key, entry);
    bounded(speculative, MAX_SPECULATIVE);
    return { classify: true, reason: result.reason };
  }

  async function whenSpeculative(event = {}) {
    const entry = speculative.get(`${event.sessionId}:${event.messageId}`);
    if (!entry) return undefined;
    return entry.promise;
  }

  function commitClaim(event = {}, { fold } = {}) {
    if (disposed || !enabled) return { classify: false, reason: disposed ? "disposed" : "disabled" };
    const state = sessions.get(event.sessionId);
    if (state?.decision?.messageId === event.messageId) {
      return { classify: true, decision: foldDecision(state.decision, fold), pending: false };
    }
    const key = `${event.sessionId}:${event.messageId}`;
    let entry = speculative.get(key);
    if (!entry) {
      const started = speculate(event);
      if (!started.classify) {
        const pause = !fold && PAUSING.has(started.reason);
        if (pause) pauseSession(event, started.reason);
        return { ...started, pause };
      }
      entry = speculative.get(key);
    }
    const ready = Boolean(entry?.outcome) && !entry.invalidated;
    const outcome = ready ? entry.outcome : { ok: false, reason: "pending-classification" };
    if (!ready && entry) entry.invalidated = true;
    const live = session(event.sessionId);
    const decision = foldDecision(commitDecision(live, {
      task: entry.task,
      outcome,
      fresh: entry.fresh,
      wantsStrict: entry.wantsStrict,
      messageId: event.messageId,
    }), fold);
    live.decision = decision;
    speculative.delete(key);
    emit({
      event: "route-commit",
      level: decision.level,
      reason: decision.fallbackReason || decision.source,
      elapsedMs: Date.now() - (entry.started || Date.now()),
    });
    return { classify: true, decision, pending: !ready };
  }

  function discard(event = {}) {
    const key = `${event.sessionId}:${event.messageId}`;
    const entry = speculative.get(key);
    if (entry) entry.invalidated = true;
    speculative.delete(key);
  }

  async function beforeModel(event = {}, { signal } = {}) {
    if (disposed || !enabled || event.parentId) return undefined;
    if (event.agent && event.agent !== "nda-orchestrator") return undefined;
    const state = sessions.get(event.sessionId);
    if (!state || state.paused) return undefined;
    if (!routing) {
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
    }
    if (disposed || state.paused || !state.decision) return undefined;
    if (state.injected === state.decision.generation) return undefined;
    state.injected = state.decision.generation;
    return { decision: state.decision, text: dshInstructions(state.decision) };
  }

  return {
    admit,
    speculate,
    whenSpeculative,
    commitClaim,
    discard,
    beforeModel,
    decisionFor: (sessionId) => sessions.get(sessionId)?.decision,
    forget: (sessionId) => {
      sessions.delete(sessionId);
      for (const key of [...speculative.keys()]) if (key.startsWith(`${sessionId}:`)) speculative.delete(key);
    },
    size: () => ({ sessions: sessions.size, seen: seen.size }),
    dispose() {
      disposed = true;
      controller.abort();
      sessions.clear();
      seen.clear();
      speculative.clear();
    },
  };
}
