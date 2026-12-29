import { gatewayEnv } from "./lib/connection.mjs";
import { classifyWithJev } from "./lib/jev.mjs";
import {
  applyRawReadResult,
  createReadCache,
  isContaminatedWrite,
  normalizePath,
  proveSafeRawRead,
  resultText,
  retryGuidance,
  snapshotFromDisplay,
} from "./lib/numbered-write.mjs";
import { decide } from "./lib/policy.mjs";
import {
  aliasForLevel,
  aliasIsAvailable,
  decisionEnabled,
  isRoutableSelection,
  listLocalAliases,
  modelRoutingEnabled,
  routedModel,
} from "./lib/routing.mjs";
import { extractTask, shouldClassify } from "./lib/select.mjs";
import { workflowInstructions } from "./lib/workflow.mjs";

const METADATA_KEY = "nda-decision";

function sessionData(result) {
  if (!result || typeof result !== "object") return {};
  return result.data && typeof result.data === "object" ? result.data : result;
}

function logSafe(entry) {
  if (String(process.env.NDA_DECISION_DEBUG || "") !== "1") return;
  const safe = { plugin: "nda-decision", ...entry };
  delete safe.request;
  delete safe.response;
  delete safe.authorization;
  delete safe.key;
  console.error(JSON.stringify(safe));
}

const plugin = {
  id: "nda-decision",
  async setup(ctx) {
    const seen = new Set();
    const decisions = new Map();
    const paused = new Set();
    const inflight = new Map();
    const readCache = createReadCache();
    const baseDir = ctx?.location?.directory || ctx?.location?.project?.directory || process.cwd();
    const classifyOn = decisionEnabled(ctx);
    const routingOn = modelRoutingEnabled(ctx);
    let disposed = false;
    let availableAliases;

    async function loadSession(sessionID) {
      if (!ctx?.session?.get || !sessionID) return {};
      try {
        return sessionData(await ctx.session.get({ sessionID }));
      } catch {
        return {};
      }
    }

    async function waitForInflight(sessionID) {
      for (;;) {
        if (disposed || !sessionID) return;
        const pending = inflight.get(sessionID);
        if (!pending) return;
        try {
          await pending;
        } catch {
          // Classification failure still falls back through decide().
        }
        if (disposed) return;
        if (inflight.get(sessionID) === pending || !inflight.has(sessionID)) return;
      }
    }

    async function readDecision(sessionID) {
      if (disposed || !sessionID || paused.has(sessionID)) return undefined;
      await waitForInflight(sessionID);
      if (disposed || paused.has(sessionID)) return undefined;
      let decision = decisions.get(sessionID);
      if (!decision && ctx?.storage?.get) {
        try {
          decision = await ctx.storage.get(`${METADATA_KEY}/${sessionID}`);
        } catch {
          decision = undefined;
        }
      }
      if (disposed || paused.has(sessionID)) return undefined;
      if (!decision || typeof decision !== "object") return undefined;
      if (!aliasForLevel(decision.level)) return undefined;
      return decision;
    }

    async function classifyPrompt(event) {
      if (disposed) return;
      const sessionID = event?.sessionID;
      const messageID = event?.messageID;
      const promptText = event?.prompt?.text || "";
      const info = await loadSession(sessionID);
      if (disposed) return;
      const agent = info.agent || event?.agent || "";
      const parentID = info.parentID || info.parentId || "";
      const gate = shouldClassify({
        promptText,
        kind: event.kind,
        source: event.source,
        agent,
        parentID,
        sessionID,
        messageID,
        seen,
      });
      if (!gate.classify) {
        if (["non-develop-command", "non-coding-question", "non-coding"].includes(gate.reason)) {
          paused.add(sessionID);
        }
        return;
      }
      paused.delete(sessionID);
      if (sessionID && messageID) seen.add(`${sessionID}:${messageID}`);

      const task = gate.task || extractTask(promptText);
      const previous = gate.reason === "develop" ? undefined : decisions.get(sessionID);
      const run = (async () => {
        const classification = await classifyWithJev({
          request: task,
          env: await gatewayEnv(ctx, process.env),
          log: logSafe,
        });
        const decision = decide({
          task,
          classification,
          previousLevel: previous?.level,
          env: process.env,
        });
        const strict =
          /\bstrict\b/i.test(promptText) || ctx?.options?.strict === true || previous?.strict === true;
        const stored = {
          ...decision,
          durationMs: classification.durationMs,
          fallbackReason: classification.reason,
          strict,
          messageID,
        };
        if (disposed || inflight.get(sessionID) !== run) return;
        decisions.set(sessionID, stored);
        if (ctx?.storage?.set) {
          try {
            await ctx.storage.set(`${METADATA_KEY}/${sessionID}`, stored);
          } catch {
            // Storage is optional; in-memory routing still works.
          }
        }
        return stored;
      })();
      // T3 needs prompt admission before its provider startup deadline.
      // Model resolution and context share the pending classification.
      inflight.set(sessionID, run);
      const cleanup = () => {
        if (inflight.get(sessionID) === run) inflight.delete(sessionID);
      };
      void run.then(cleanup, cleanup);
    }

    async function injectContext(event) {
      const sessionID = event?.sessionID;
      if (disposed || paused.has(sessionID)) return;
      const decision = await readDecision(sessionID);
      if (disposed || paused.has(sessionID) || !decision) return;
      const info = await loadSession(sessionID);
      if (disposed || paused.has(sessionID)) return;
      if (info.parentID || info.parentId) return;
      const agent = event?.agent || info.agent || "";
      if (agent && agent !== "nda-orchestrator") return;
      const text = workflowInstructions(decision);
      if (!Array.isArray(event.system)) event.system = [];
      if (event.system.some((part) => part?.metadata?.[METADATA_KEY] === true)) return;
      event.system.push({
        type: "text",
        text,
        metadata: { [METADATA_KEY]: true },
      });
    }

    async function resolveRequestModel(event) {
      if (disposed || !routingOn) return;
      if (event?.kind !== "primary") return;
      if (!isRoutableSelection(event?.model)) return;
      const sessionID = event?.sessionID;
      if (!sessionID) return;
      const info = await loadSession(sessionID);
      if (disposed) return;
      const parentID = info.parentID || info.parentId || "";
      const agent = event?.agent || info.agent || "";
      if (!agent || parentID || agent !== "nda-orchestrator") return;
      if (info.agent && info.agent !== "nda-orchestrator") return;
      const decision = await readDecision(sessionID);
      if (disposed || paused.has(sessionID) || !decision) return;
      const alias = aliasForLevel(decision.level);
      if (!alias || alias === event.model.id) return;
      if (!aliasIsAvailable(availableAliases, alias)) {
        logSafe({ event: "route-skip", reason: "missing-alias", alias });
        return;
      }
      // OpenCode 2.5.1 applies a replaced model object; mutating id in place does not.
      event.model = routedModel(alias);
    }

    async function rememberRead(event) {
      if (event?.tool !== "read" || event?.status !== "completed") return;
      const displayed = resultText(event.result);
      const requested = event?.input?.path || event?.input?.filePath;
      const snapshot = snapshotFromDisplay(normalizePath(requested, baseDir), displayed);
      if (snapshot) {
        snapshot.path = normalizePath(requested, baseDir);
        readCache.remember(event.sessionID, snapshot);
      }
      const proof = await proveSafeRawRead({
        input: event.input,
        result: event.result,
        baseDir,
      });
      if (proof.safe) applyRawReadResult(event.result, proof.raw);
    }

    function contaminatedField(filePath, value, sessionID) {
      const snapshot = readCache.lookup(sessionID, filePath, baseDir);
      if (!snapshot) {
        const header = String(value || "").split("\n")[0] || "";
        const resolved = normalizePath(filePath, baseDir);
        if (header.startsWith(`Read file ${resolved},`) || header.startsWith(`Read file ${filePath},`)) {
          return { blocked: true };
        }
        return { blocked: false };
      }
      return isContaminatedWrite(value, snapshot);
    }

    async function guardWrite(event) {
      const tool = event?.tool;
      if (tool !== "write" && tool !== "edit" && tool !== "patch") return;
      const input = event?.input && typeof event.input === "object" ? event.input : {};
      const filePath = input.path || input.filePath;
      const fields =
        tool === "write"
          ? [input.content]
          : tool === "edit"
            ? [input.oldString, input.newString, input.old_string, input.new_string]
            : [input.patch, input.content, input.diff];
      for (const field of fields) {
        if (typeof field !== "string" || !field) continue;
        if (contaminatedField(filePath, field, event.sessionID).blocked) {
          throw new Error(retryGuidance(filePath));
        }
      }
    }

    if (routingOn) {
      availableAliases = await listLocalAliases(ctx);
      if (availableAliases) {
        const missing = ["ask", "implement", "plan"].filter((id) => !availableAliases.has(id));
        if (missing.length) logSafe({ event: "route-setup", reason: "missing-alias", missing });
      }
    }

    const registrations = [];
    async function register(domain, name, handler) {
      if (!domain?.hook) return;
      try {
        registrations.push(await domain.hook(name, handler));
      } catch (error) {
        if (name !== "experimental.model.resolve") throw error;
        logSafe({ event: "hook-skip", reason: "unsupported", name });
      }
    }

    if (ctx?.tool?.hook) {
      await register(ctx.tool, "execute.before", guardWrite);
      await register(ctx.tool, "execute.after", rememberRead);
    }
    if (classifyOn && ctx?.session?.hook) {
      await register(ctx.session, "prompt", classifyPrompt);
      await register(ctx.session, "context", injectContext);
      if (routingOn) {
        await register(ctx.session, "experimental.model.resolve", resolveRequestModel);
      }
    }

    return async () => {
      disposed = true;
      readCache.clear();
      decisions.clear();
      inflight.clear();
      paused.clear();
      for (const registration of registrations) {
        if (registration && typeof registration.dispose === "function") {
          await registration.dispose();
        }
      }
    };
  },
};

export default plugin;
