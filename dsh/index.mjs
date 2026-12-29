import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { createCoordinator } from "./lib/coordinator.mjs";
import {
  classificationEnabled,
  createRouter,
  isUserMessage,
  modelRoutingEnabled,
  normalizeEvent,
  readRouteConfig,
  trustedEnv,
} from "./lib/routing.mjs";
import { createScheduler } from "./lib/schedule.mjs";
import { createWriteGuard } from "./lib/tools.mjs";
import {
  commandPrompt,
  createDelegateTool,
  createSkillProvider,
  DEFAULT_PRESETS,
  DELEGATE_TOOL,
  DELEGATION_TOOLS,
  MEMORY_WRITES,
  ENTRY_POINTS,
  loadAssets,
  ORCHESTRATOR,
  PERMISSIONS,
  roleInstructions,
  roleOf,
  toolDenial,
} from "./lib/workflow.mjs";

export const name = "nda-harness";
export const inject = ["agents", "tools", "systemPrompt"];

function freeze(value) {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

function userMessage(content, source) {
  return freeze({ id: randomUUID(), role: "user", content: structuredClone(content), source });
}

function readConfig(input) {
  const config = input && typeof input === "object" ? input : {};
  const presets = config.presets ?? DEFAULT_PRESETS;
  if (!Array.isArray(presets) || presets.some((item) => typeof item !== "string")) {
    throw new TypeError("nda-harness: presets must be a list of preset ids");
  }
  return {
    classify: config.classify ?? config.enabled,
    strict: config.strict === true,
    writeGuard: config.writeGuard !== false,
    commands: config.commands !== false,
    skills: config.skills !== false,
    restrictDelegation: config.restrictDelegation !== false,
    presets,
    modelRouting: config.modelRouting === true,
    provider: config.provider,
    source: config.source,
    routes: config.routes,
  };
}

export function apply(ctx, input) {
  const config = readConfig(input);
  const env = trustedEnv(ctx.get("launchEnvironment"));
  const assets = loadAssets();
  const strict = config.strict || env.NDA_STRICT === "1";
  const log = env.NDA_DECISION_DEBUG === "1"
    ? (entry) => console.error(JSON.stringify({ plugin: "nda-harness", ...entry }))
    : undefined;
  const classify = classificationEnabled(config, env);
  const routingOn = modelRoutingEnabled(config, env);
  const routes = routingOn ? readRouteConfig(config) : undefined;
  const router = createRouter({ env, enabled: classify, strict, routing: routingOn, log });
  const scheduler = createScheduler();
  const turns = new Map();
  let coordinator;
  let subagents;

  const roleFor = (agent) => {
    const session = agent?.session;
    if (!session) return "";
    const presets = ctx.get("agentPresets");
    const preset = presets?.composedPreset?.(agent.ctx) ?? presets?.presetForSession?.(session) ?? undefined;
    return roleOf(session, { preset, presets: config.presets, lookup: (id) => ctx.agents.get(id)?.session });
  };
  const delegationReady = () => Boolean(subagents?.getProvider("spawn"));
  const policy = () => ({ delegation: config.restrictDelegation && delegationReady() });
  if (routingOn) {
    coordinator = createCoordinator({ router, routes, llm: ctx.get("llm"), log, roleFor, strict });
    void coordinator.prefetchMetadata();
  }

  ctx.effect(() => () => {
    coordinator?.dispose();
    scheduler.dispose();
    router.dispose();
    turns.clear();
  }, "nda-harness.router");

  ctx.on("agent/pre-step", (payload, next) => {
    if (payload?.agent?.session?.id) turns.set(String(payload.agent.session.id), payload.turn);
    return next();
  }, { prepend: true });

  ctx.systemPrompt.section({
    name: "nda-harness:role",
    order: 450,
    interpolate: false,
    retirement: "The NDA Harness role instructions no longer apply.",
    text: (context) => {
      const role = context.agent ? roleFor(context.agent) : "";
      return role ? roleInstructions(assets, role, { delegation: delegationReady() }) : "";
    },
  });

  ctx.tools.guard((exec) => {
    if (!exec.agent) return exec.name === DELEGATE_TOOL ? `NDA Harness: ${DELEGATE_TOOL} needs an orchestrator session.` : undefined;
    const role = roleFor(exec.agent);
    if (!role) return exec.name === DELEGATE_TOOL ? `NDA Harness: ${DELEGATE_TOOL} is available only to ${ORCHESTRATOR}.` : undefined;
    return toolDenial(role, exec.name, exec.arguments, policy());
  });

  const restrictions = new Map();
  const release = (agent) => {
    const entry = restrictions.get(agent);
    restrictions.delete(agent);
    try { entry?.dispose(); } catch { /* already disposed with the agent */ }
  };
  const restrict = (agent) => {
    const role = roleFor(agent);
    if (restrictions.get(agent)?.role === role) return;
    release(agent);
    const rules = PERMISSIONS[role];
    let filter;
    try {
      if (!rules) {
        filter = { deny: [DELEGATE_TOOL] };
      } else if (rules.kind === "allow") {
        const allow = rules.tools.filter((tool) => ctx.tools.getRegistration(tool, agent));
        if (allow.length) filter = { allow };
      } else if (rules.kind === "lead") {
        filter = { deny: [...(policy().delegation ? ["subagent", "subagent_fork"] : []), ...MEMORY_WRITES] };
      } else {
        filter = { deny: [...rules.deny, ...DELEGATION_TOOLS, DELEGATE_TOOL, ...MEMORY_WRITES] };
      }
      if (!filter) return;
      const dispose = agent.ctx.inject(["tools"], (scope) => {
        scope.tools.restrict(filter);
      });
      restrictions.set(agent, { role, dispose: () => dispose.dispose() });
    } catch (error) {
      ctx.logger?.warn?.(`nda-harness: tool visibility for ${role || "this session"} was not restricted: ${error?.message || error}`);
    }
  };
  ctx.on("agent-preset/selected", (sessionId) => {
    const agent = ctx.agents.get(sessionId);
    if (agent) {
      restrict(agent);
      coordinator?.forget(agent);
    }
  });
  ctx.effect(() => () => { for (const agent of [...restrictions.keys()]) release(agent); }, "nda-harness.restrictions");
  ctx.on("agent/created", ({ agent }) => {
    restrict(agent);
    return undefined;
  });
  ctx.on("agent/disposed", ({ agent }) => {
    release(agent);
    coordinator?.forget(agent);
    scheduler.forget(String(agent.session.id));
    turns.delete(String(agent.session.id));
    if (!coordinator) router.forget(String(agent.session.id));
  });

  if (classify) {
    const admit = (agent, message) => {
      if (!isUserMessage(message)) return;
      const role = roleFor(agent);
      router.admit(normalizeEvent(agent, message, { role: role || "unrelated", strict }));
    };
    if (routingOn) {
      ctx.on("agent/inbox/inserted", (payload) => coordinator.inserted(payload));
      ctx.on("agent/inbox/claimed", (payload) => coordinator.claimed(payload));
      ctx.on("agent/inbox/discarded", (payload) => coordinator.discarded(payload));
      ctx.on("agent/status", (payload) => coordinator.idle(payload));
    } else {
      ctx.on("agent/inbox/claimed", ({ agent, message }) => admit(agent, message));
    }
    ctx.on("agent/pre-step", async (payload, next) => {
      const { agent, signal } = payload;
      const decision = await next();
      if (decision.kind !== "enter" || signal.aborted) return decision;
      const role = roleFor(agent);
      if (role !== ORCHESTRATOR) return decision;
      if (!routingOn) {
        for (const message of decision.messages) admit(agent, message);
      }
      const injected = await router.beforeModel({ sessionId: String(agent.session.id), agent: role }, { signal });
      coordinator?.resetBatch(agent);
      if (!injected || signal.aborted) return decision;
      if (decision.messages.some((message) => message.source?.kind === "nda-harness")) return decision;
      const message = userMessage([{ type: "text", text: `<system-reminder>\n${injected.text}\n</system-reminder>` }], {
        kind: "nda-harness",
        form: "instructions",
      });
      return { ...decision, messages: [...decision.messages, message] };
    }, { prepend: true });
  }

  if (config.writeGuard) {
    const resolverFor = (exec) => {
      const fs = ctx.get("fs");
      const wd = ctx.get("workingDirectory");
      return async (path) => {
        const session = exec.agent.session;
        const cwd = wd ? wd.get(session) : session.header?.cwd || process.cwd();
        if (exec.host) return resolve(exec.host.cwd || cwd, path);
        if (!fs) return resolve(cwd, path);
        return fs.processPath(await fs.resolve(path, { cwd, signal: exec.signal }));
      };
    };
    const guard = createWriteGuard({ resolvePath: (path, resolver) => resolver(path) });
    ctx.effect(() => () => guard.dispose(), "nda-harness.writeGuard");
    const event = (exec) => ({
      sessionId: exec.agent ? String(exec.agent.session.id) : "",
      host: exec.host?.id,
      name: exec.name,
      args: exec.arguments,
      cwd: exec.agent ? resolverFor(exec) : undefined,
    });
    ctx.on("tools/pre-execute", async (exec, next) => {
      if (exec.agent) {
        const verdict = await guard.check(event(exec));
        if (verdict.blocked) return { kind: "deny", reason: verdict.guidance };
      }
      return next();
    });
    ctx.on("tools/post-execute", async (exec, result, next) => {
      const decision = await next();
      if (exec.agent && decision.kind === "accept" && !decision.content && decision.value === undefined) {
        try { await guard.observe({ ...event(exec), result }); } catch { /* observation is best effort */ }
      }
      return decision;
    });
  }

  if (config.skills) {
    ctx.inject(["skills"], (scope) => {
      scope.skills.registerProvider(() => createSkillProvider(assets));
    });
  }

  ctx.inject(["subagents"], (scope) => {
    subagents = scope.subagents;
    scope.effect(() => () => { subagents = undefined; }, "nda-harness.subagents");
    scope.tools.register(createDelegateTool({
      subagents: scope.subagents,
      roleFor,
      scheduler,
      cwdFor: (exec) => {
        const session = exec.agent?.session;
        const wd = ctx.get("workingDirectory");
        return wd && session ? wd.get(session) : session?.header?.cwd || process.cwd();
      },
      turnFor: (exec) => turns.get(String(exec.agent?.session?.id || "")) ?? exec.turn ?? 0,
    }));
  });

  if (config.commands) {
    ctx.inject(["commands"], (scope) => {
      for (const entry of ENTRY_POINTS) {
        try {
          scope.commands.register({
            name: entry,
            description: assets.commands[entry].meta.description,
            input: { hint: entry === "develop" ? "Task to develop" : "Optional scope", attachments: true },
            recordInput: false,
            handler: ({ agent, rawInput, attachments }) => {
              if (roleFor(agent) !== ORCHESTRATOR) {
                return { kind: "error", text: `/${entry} runs only in an NDA orchestrator session.` };
              }
              const prompt = commandPrompt(assets, entry, rawInput);
              if (!prompt) return { kind: "error", text: `Usage: /${entry} <task>` };
              agent.followup(userMessage([...(attachments || []), { type: "text", text: prompt }], { kind: "user" }));
              return { kind: "success", text: `Started the NDA ${entry} workflow.` };
            },
          });
        } catch (error) {
          ctx.logger?.warn?.(`nda-harness: /${entry} is unavailable (${error?.message || error}); use /nda-${entry} instead.`);
        }
      }
    });
  }

  for (const agent of ctx.agents.list()) restrict(agent);
}
