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
import { extractTask, shouldClassify } from "./lib/select.mjs";
import { workflowInstructions } from "./lib/workflow.mjs";

const METADATA_KEY = "nda-decision";

function enabled(ctx) {
  if (ctx?.options?.enabled === false) return false;
  if (String(process.env.NDA_DECISION_ENABLED || "1") === "0") return false;
  return true;
}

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
    const classifyOn = enabled(ctx);

    async function loadSession(sessionID) {
      if (!ctx?.session?.get || !sessionID) return {};
      try {
        return sessionData(await ctx.session.get({ sessionID }));
      } catch {
        return {};
      }
    }

    async function classifyPrompt(event) {
      const sessionID = event?.sessionID;
      const messageID = event?.messageID;
      const promptText = event?.prompt?.text || "";
      const info = await loadSession(sessionID);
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
        if (inflight.get(sessionID) !== run) return;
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
      // Only the pre-model context hook should wait for the network.
      inflight.set(sessionID, run);
      const cleanup = () => {
        if (inflight.get(sessionID) === run) inflight.delete(sessionID);
      };
      void run.then(cleanup, cleanup);
    }

    async function injectContext(event) {
      const sessionID = event?.sessionID;
      if (paused.has(sessionID)) return;
      if (inflight.has(sessionID)) {
        try {
          await inflight.get(sessionID);
        } catch {
          // Classification failure still falls back through decide().
        }
      }
      const info = await loadSession(sessionID);
      if (info.parentID || info.parentId) return;
      const agent = event?.agent || info.agent || "";
      if (agent && agent !== "nda-orchestrator") return;
      let decision = decisions.get(sessionID);
      if (!decision && ctx?.storage?.get) {
        try {
          decision = await ctx.storage.get(`${METADATA_KEY}/${sessionID}`);
        } catch {
          decision = undefined;
        }
      }
      if (!decision) return;
      const text = workflowInstructions(decision);
      if (!Array.isArray(event.system)) event.system = [];
      if (event.system.some((part) => part?.metadata?.[METADATA_KEY] === true)) return;
      event.system.push({
        type: "text",
        text,
        metadata: { [METADATA_KEY]: true },
      });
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

    const registrations = [];
    if (ctx?.tool?.hook) {
      registrations.push(await ctx.tool.hook("execute.before", guardWrite));
      registrations.push(await ctx.tool.hook("execute.after", rememberRead));
    }
    if (classifyOn && ctx?.session?.hook) {
      registrations.push(await ctx.session.hook("prompt", classifyPrompt));
      registrations.push(await ctx.session.hook("context", injectContext));
    }

    return async () => {
      readCache.clear();
      for (const registration of registrations) {
        if (registration && typeof registration.dispose === "function") {
          await registration.dispose();
        }
      }
    };
  },
};

export default plugin;
