// Test-only DSH plugin. It serves a scripted model in process and drives
// sessions inside a disposable profile. It never contacts a model provider.
import { readFileSync, writeFileSync } from "node:fs";
import { installModelSelection } from "@deepseek-ai/dsh-agent";
import { createUserMessage, LlmAdapter } from "@deepseek-ai/dsh-llm";

export const name = "nda-test-driver";
export const inject = ["llm", "agents", "tools"];

const text = (content) => (content || []).map((part) => part.text ?? (part.type === "tool-call" ? `[call ${part.name}]` : "")).join("\n");

export function apply(ctx, config) {
  const scenario = JSON.parse(readFileSync(config.scenario, "utf8"));
  const report = { requests: [], events: [], steps: [], errors: [] };
  const scripts = new Map();
  let counter = 0;

  const scriptFor = (sessionId) => {
    for (const [pattern, queue] of scripts) if (String(sessionId).includes(pattern)) return queue;
    return [];
  };

  class Fixture extends LlmAdapter {
    async *stream(options) {
      const id = ++counter;
      if (!options.purpose) {
        report.requests.push({
          sessionId: options.sessionId,
          provider: options.provider,
          model: options.model,
          tools: (options.tools || []).map((tool) => tool.name),
          messages: options.messages.map((m) => ({ role: m.role, source: m.source?.kind, text: text(m.content) })),
        });
      }
      const next = options.purpose ? undefined : scriptFor(options.sessionId).shift();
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
  ctx.llm.registerAdapter(["fixture"], new Fixture());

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
  ctx.on("subagent/start", (info) => event("subagent/start", { id: info.id, parent: info.parentSessionId, provider: info.provider }));
  ctx.on("subagent/end", (info) => event("subagent/end", { id: info.id, stopReason: info.stopReason }));
  ctx.on("agent/error", ({ agent, error }) => report.errors.push({ id: agent.session.id, error: String(error?.message || error) }));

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
          const sessionId = `fixture-${step.session || "main"}-${process.pid}`;
          handles.set(step.session || "main", await ctx.agents.create({
            sessionId,
            meta: { cwd: process.cwd(), agentPreset: preset },
            agentOptions: { provider: "fixture", model: "fixture-model" },
            setup: async (agentCtx) => { installModelSelection(agentCtx); await presets.mount(agentCtx, preset); },
          }));
        } else if (step.op === "inventory") {
          Object.assign(out, await inventory(agent));
        } else if (step.op === "prompt") {
          if (step.inject) agent.inject(createUserMessage({ content: [{ type: "text", text: step.inject }], source: { kind: "plugin:openviking-memory", form: "recall" } }));
          agent.followup(createUserMessage({ content: [{ type: "text", text: step.text }], source: { kind: "user" } }));
          await settle(agent);
        } else if (step.op === "command") {
          const execution = await ctx.get("commands").execute(agent, step.line, [], new AbortController().signal);
          out.result = execution?.result ?? null;
          await settle(agent);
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
