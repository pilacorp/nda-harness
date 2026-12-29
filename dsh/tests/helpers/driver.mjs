// Test-only DSH plugin. It serves a scripted model in process and drives
// sessions inside a disposable profile. It never contacts a model provider.
import { readFileSync, writeFileSync } from "node:fs";
import { installModelSelection } from "@deepseek-ai/dsh-agent";
import { createUserMessage, LlmAdapter } from "@deepseek-ai/dsh-llm";

export const name = "nda-test-driver";
export const inject = ["llm", "agents", "tools"];

const text = (content) => (content || []).map((part) => part.text ?? (part.type === "tool-call" ? `[call ${part.name}]` : "")).join("\n");

function catalogModels(catalog) {
  if (!catalog?.models) return [];
  return Object.entries(catalog.models).map(([id, meta]) => ({ id, ...(meta || {}) }));
}

export function apply(ctx, config) {
  const scenario = JSON.parse(readFileSync(config.scenario, "utf8"));
  const report = { requests: [], events: [], steps: [], errors: [], selections: [] };
  const scripts = new Map();
  const barriers = new Map();
  let counter = 0;
  let hold = scenario.hold === true;

  const scriptFor = (sessionId, messages = []) => {
    const blob = `${sessionId}\n${(messages || []).map((item) => text(item.content)).join("\n")}`;
    for (const [pattern, queue] of scripts) if (blob.includes(pattern)) return queue;
    return [];
  };

  const waitBarrier = (name) => new Promise((resolve) => {
    if (!name) return resolve();
    const current = barriers.get(name) || { waiting: [], released: false };
    barriers.set(name, current);
    if (current.released) return resolve();
    current.waiting.push(resolve);
  });

  const releaseBarrier = (name) => {
    const current = barriers.get(name) || { waiting: [], released: false };
    current.released = true;
    barriers.set(name, current);
    for (const resolve of current.waiting.splice(0)) resolve();
  };

  class Fixture extends LlmAdapter {
    constructor(models = {}, options = {}) {
      super();
      this.models = models;
      this.omitContext = options.omitContext === true;
    }

    async listModels(provider) {
      return catalogModels({ models: this.models }).map((model) => ({
        provider,
        id: model.id,
        name: model.id,
        ...(model.inputModalities ? { inputModalities: model.inputModalities } : {}),
      }));
    }

    async resolveModel(provider, model) {
      const meta = this.models[model] || {};
      const info = { provider, id: model, name: model };
      if (!this.omitContext && Number.isInteger(meta.contextWindow) && meta.contextWindow > 0) {
        info.context = { contextWindow: meta.contextWindow };
      }
      if (meta.inputModalities) info.inputModalities = meta.inputModalities;
      if (meta.reasoning) info.reasoning = meta.reasoning;
      return info;
    }

    async *stream(options) {
      const id = ++counter;
      if (!options.purpose) {
        report.requests.push({
          sessionId: options.sessionId,
          provider: options.provider,
          model: options.model,
          reasoningEffort: options.reasoningEffort,
          tools: (options.tools || []).map((tool) => tool.name),
          messages: options.messages.map((m) => ({ role: m.role, source: m.source?.kind, text: text(m.content) })),
        });
      }
      const next = options.purpose ? undefined : scriptFor(options.sessionId, options.messages).shift();
      if (hold || next?.hold) await waitBarrier(next?.barrier || "hold");
      if (next?.fail) {
        yield { type: "finish", reason: { kind: "error", failure: { message: "fixture failure", code: "FIXTURE" } } };
        return;
      }
      const calls = next?.calls || [];
      let index = 0;
      for (const call of calls) {
        const callId = `call-${id}-${index}`;
        const args = JSON.stringify(call.args);
        yield { type: "block-start", index, blockType: "tool-call" };
        yield { type: "tool-call-delta", index, id: callId, name: call.name, argumentsDelta: args };
        yield { type: "block-end", index, block: { type: "tool-call", id: callId, name: call.name, arguments: args } };
        index += 1;
      }
      if (!calls.length) {
        const reply = next?.text || "fixture reply";
        yield { type: "block-start", index: 0, blockType: "text" };
        yield { type: "text-delta", index: 0, text: reply };
        yield { type: "block-end", index: 0, block: { type: "text", text: reply } };
      }
      yield { type: "usage", usage: { inputTokens: 10, outputTokens: 5 } };
      yield { type: "finish", reason: { kind: calls.length ? "tool-calls" : "stop" } };
    }
  }
  const fixtureModels = {
    "fixture-model": { contextWindow: 128000, inputModalities: ["text"] },
    ...(scenario.models || {}),
  };
  ctx.llm.registerAdapter(["fixture"], new Fixture(fixtureModels, { omitContext: scenario.omitContext === true }));
  if (scenario.catalog?.provider) {
    ctx.llm.registerAdapter([scenario.catalog.provider], new Fixture(scenario.catalog.models || {}, {
      omitContext: scenario.catalog.omitContext === true,
    }));
  }
  for (const extra of scenario.providers || []) {
    ctx.llm.registerAdapter([extra.provider], new Fixture(extra.models || {}, {
      omitContext: extra.omitContext === true,
    }));
  }

  const event = (type, data = {}) => report.events.push({ type, ...data });
  ctx.on("agent/created", ({ agent, source }) => { event("agent/created", { id: agent.session.id, source, header: agent.session.header }); });
  ctx.on("agent/disposed", ({ agent }) => event("agent/disposed", { id: agent.session.id }));
  ctx.on("agent/inbox/inserted", ({ agent, message }) => event("agent/inbox/inserted", { id: agent.session.id, message: message.id, source: message.source?.kind }));
  ctx.on("agent/inbox/claimed", ({ agent, message, turn }) => event("agent/inbox/claimed", { id: agent.session.id, message: message.id, turn }));
  ctx.on("system-prompt/assemble", (assembly, context, next) => { if (context.agent) event("system-prompt/assemble", { id: context.agent.session.id }); return next(); });
  ctx.on("agent/pre-step", async (payload, next) => {
    const decision = await next();
    event("agent/pre-step", { id: payload.agent.session.id, turn: payload.turn, step: payload.step, kind: decision.kind, sources: (decision.messages || []).map((m) => m.source?.kind) });
    return decision;
  }, { prepend: true });
  ctx.on("tools/pre-execute", (exec, next) => { event("tools/pre-execute", { id: exec.agent?.session.id, name: exec.name }); return next(); }, { prepend: true });
  ctx.on("tools/post-execute", (exec, result, next) => { event("tools/post-execute", { id: exec.agent?.session.id, name: exec.name, isError: result.isError }); return next(); });
  ctx.on("tools/result", (exec, result) => {
    event("tools/result", { id: exec.agent?.session.id, name: exec.name, isError: result.isError, text: text(result.content), value: result.value });
  });
  ctx.on("subagent/start", (info) => event("subagent/start", { id: info.id, parent: info.parentSessionId, provider: info.provider, at: Date.now() }));
  ctx.on("subagent/end", (info) => event("subagent/end", { id: info.id, stopReason: info.stopReason, at: Date.now() }));
  ctx.on("agent/error", ({ agent, error }) => report.errors.push({ id: agent.session.id, error: String(error?.message || error) }));
  ctx.on("agent/status", ({ agent, status }) => {
    if (status === "idle") report.selections.push({ id: agent.session.id, selection: agent.model.current() });
  });

  const entry = () => [...ctx.get("loader").entries()].find((item) => item.options.id === "nda-harness");
  const inventory = async (agent) => {
    const skills = await ctx.get("skills").list(agent ? { scope: agent, cwd: process.cwd() } : {});
    return {
      loaded: Boolean(entry()?.fiber),
      memoryLoaded: Boolean(ctx.get("openvikingMemory")),
      commands: agent ? ctx.get("commands").list(agent).map((c) => c.name) : [],
      skills: skills.map((s) => s.name),
      ndaSkills: skills.filter((s) => s.provider === "nda-harness").map((s) => s.name),
      tools: ctx.tools.getAll(agent).map((t) => t.name),
    };
  };

  const settle = async (agent) => {
    const subagents = ctx.get("subagents");
    while (true) {
      await agent.whenIdle();
      const seq = agent.session.seq;
      if (!(await subagents?.waitForTreeWork(agent)) && agent.status === "idle" && agent.session.seq === seq) break;
    }
  };

  if (scenario.passive) {
    ctx.effect(() => () => writeFileSync(scenario.output, JSON.stringify(report)));
    return;
  }

  (async () => {
    const handles = new Map();
    try {
      await ctx.get("loader").await();
      for (const [pattern, queue] of Object.entries(scenario.scripts || {})) scripts.set(pattern, [...queue]);
      const presets = ctx.get("agentPresets");
      for (const step of scenario.steps) {
        const out = { op: step.op };
        report.steps.push(out);
        const agent = handles.get(step.session || "main")?.agent;
        if (step.op === "open") {
          const preset = (await presets.resolve(step.preset)).id;
          const sessionId = step.sessionId || `fixture-${step.session || "main"}-${process.pid}`;
          handles.set(step.session || "main", await ctx.agents.create({
            sessionId,
            meta: { cwd: process.cwd(), agentPreset: preset },
            agentOptions: {
              provider: step.provider || scenario.provider || "fixture",
              model: step.model || scenario.model || "fixture-model",
              ...(step.reasoningEffort || scenario.reasoningEffort ? { reasoningEffort: step.reasoningEffort || scenario.reasoningEffort } : {}),
            },
            setup: async (agentCtx) => { installModelSelection(agentCtx); await presets.mount(agentCtx, preset); },
          }));
          out.sessionId = sessionId;
        } else if (step.op === "inventory") {
          Object.assign(out, await inventory(agent));
        } else if (step.op === "prompt") {
          if (step.inject) agent.inject(createUserMessage({ content: [{ type: "text", text: step.inject }], source: { kind: "plugin:openviking-memory", form: "recall" } }));
          agent.followup(createUserMessage({ content: [{ type: "text", text: step.text }], source: { kind: "user" } }));
          await settle(agent);
          out.selection = agent.model.current();
        } else if (step.op === "prompt-async") {
          agent.followup(createUserMessage({ content: [{ type: "text", text: step.text }], source: { kind: "user" } }));
        } else if (step.op === "queue") {
          agent.followup(createUserMessage({ content: [{ type: "text", text: step.text }], source: { kind: "user" } }));
        } else if (step.op === "steer") {
          agent.steer(createUserMessage({ content: [{ type: "text", text: step.text }], source: { kind: "user" } }));
        } else if (step.op === "wait-request") {
          const want = step.count || 1;
          const started = Date.now();
          while (report.requests.filter((item) => !step.session || String(item.sessionId).includes(step.session === "main" ? "fixture-main" : step.session)).length < want) {
            if (Date.now() - started > (step.timeoutMs || 15_000)) throw new Error(`timed out waiting for ${want} model requests`);
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
        } else if (step.op === "wait-idle") {
          await settle(agent);
          out.selection = agent.model.current();
        } else if (step.op === "release") {
          hold = false;
          releaseBarrier(step.barrier || "hold");
        } else if (step.op === "select") {
          agent.model.select({ provider: step.provider, model: step.model, ...(step.reasoningEffort ? { reasoningEffort: step.reasoningEffort } : {}) });
          out.selection = agent.model.current();
        } else if (step.op === "snapshot") {
          out.selection = agent.model.current();
          out.status = agent.status;
        } else if (step.op === "cancel") {
          agent.cancel({ kind: "user" });
          if (step.wait !== false) await settle(agent).catch(() => {});
        } else if (step.op === "discard") {
          const pending = [...agent.inbox.nextTurn, ...agent.inbox.nextStep];
          const target = pending.find((message) => !step.text || text(message.content).includes(step.text));
          out.removed = target ? agent.inbox.remove(target.id) : false;
        } else if (step.op === "resume") {
          const current = handles.get(step.session || "main");
          const sessionId = current.agent.session.id;
          const preset = current.agent.session.header.agentPreset;
          await current.dispose();
          handles.set(step.session || "main", await ctx.agents.resume({
            resumeSessionId: sessionId,
            agentOptions: {
              provider: step.provider || scenario.provider || "fixture",
              model: step.model || scenario.model || "fixture-model",
            },
            setup: async (agentCtx) => { installModelSelection(agentCtx); await presets.mount(agentCtx, preset); },
          }));
          out.selection = handles.get(step.session || "main").agent.model.current();
        } else if (step.op === "command") {
          const execution = await ctx.get("commands").execute(agent, step.line, [], new AbortController().signal);
          out.result = execution?.result ?? null;
          await settle(agent);
          out.selection = agent.model.current();
        } else if (step.op === "tool") {
          const batch = await ctx.tools.execute({
            agent,
            signal: new AbortController().signal,
            calls: [{ type: "tool-call", id: `direct-${++counter}`, name: step.name, arguments: JSON.stringify(step.args) }],
          });
          const result = batch.results[0].result;
          Object.assign(out, { isError: result.isError, text: text(result.content), value: result.value });
        } else if (step.op === "reload") {
          await entry().fiber.restart();
          await ctx.get("loader").await();
        } else if (step.op === "unload") {
          await entry().fiber.dispose();
        } else if (step.op === "close") {
          await handles.get(step.session || "main").dispose();
          handles.delete(step.session || "main");
        } else if (step.op === "skill") {
          const skill = await ctx.get("skills").get(step.name, { scope: agent, cwd: process.cwd() });
          out.content = skill?.content ?? null;
        } else {
          throw new Error(`Unknown step ${step.op}`);
        }
      }
    } catch (error) {
      report.failure = String(error?.stack || error);
    } finally {
      for (const handle of handles.values()) await handle.dispose().catch(() => {});
      writeFileSync(scenario.output, JSON.stringify(report));
      ctx.get("appExit")(0);
    }
  })();
}
