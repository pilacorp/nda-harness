import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { answer, createProfile, drive, fakeJev, tarball } from "./helpers/host.mjs";

const CATALOG = {
  provider: "omniroute",
  models: {
    ask: { contextWindow: 128000, inputModalities: ["text"], reasoning: { efforts: [{ id: "low", name: "Low" }] } },
    implement: {
      contextWindow: 128000,
      inputModalities: ["text"],
      reasoning: { efforts: [{ id: "low", name: "Low" }, { id: "high", name: "High" }], defaultEffort: "low" },
    },
    plan: { contextWindow: 128000, inputModalities: ["text"], reasoning: { efforts: [{ id: "low", name: "Low" }, { id: "high", name: "High" }] } },
  },
};

const ROUTE_PATCH = `- id: nda-harness
  config:
    modelRouting: true
`;

const MANUAL = {
  provider: "cursor",
  models: { "grok-4.7-medium": { contextWindow: 128000, inputModalities: ["text"] } },
};

let profile;
let jev;

before(async () => {
  jev = await fakeJev(() => answer("L1"));
  profile = createProfile({ ...jev.env, NDA_MODEL_ROUTING: "1" });
  const archive = tarball(join(profile.root, "dist"));
  const added = await profile.dsh(["plugin", "--profile", "web", "add", archive]);
  assert.equal(added.code, 0, added.stderr);
}, { timeout: 600_000 });

after(async () => {
  profile?.cleanup();
  await jev?.close();
});

const catalogScenario = (extra = {}) => ({
  provider: "omniroute",
  model: "implement",
  catalog: CATALOG,
  providers: [MANUAL],
  ...extra,
});

const modelsOf = (report, session = "fixture-main") => report.requests
  .filter((item) => String(item.sessionId).includes(session) && item.provider === "omniroute")
  .map((item) => item.model);

const workflowOf = (request) => (request?.messages || []).filter((m) => m.source === "nda-harness").map((m) => m.text).join("\n");

async function run(scenario, options = {}) {
  const before = jev.calls.length;
  const report = await drive(profile, scenario, { patch: ROUTE_PATCH, ...options });
  return { report, calls: jev.calls.slice(before) };
}

test("delayed L1 uses ask on the first request and the glob continuation", { timeout: 300_000 }, async () => {
  const previous = jev;
  await previous.close();
  jev = await fakeJev(async () => { await new Promise((r) => setTimeout(r, 190)); return answer("L1"); });
  Object.assign(profile.env, jev.env, { NDA_MODEL_ROUTING: "1" });
  const { report, calls } = await run(catalogScenario({
    scripts: { "fixture-main": [{ calls: [{ name: "glob", args: { glob_pattern: "*.txt" } }] }, { text: "done" }] },
    steps: [{ op: "open" }, { op: "prompt", text: "Fix whitespace in the label helper" }],
  }));
  assert.deepEqual(modelsOf(report), ["ask", "ask"]);
  assert.equal(calls.length, 1);
  const [first, second] = report.requests.filter((item) => item.provider === "omniroute");
  assert.match(workflowOf(first), /NDA workflow L1/);
  assert.equal(first.messages.filter((m) => m.source === "nda-harness").length, 1);
  assert.equal(second.messages.filter((m) => m.source === "nda-harness").length, 1);
  assert.equal(report.steps[1].selection.model, "implement");
  assert.deepEqual(report.errors, []);
});

test("L2, L3 risk floor and /develop reset restore the implement baseline", { timeout: 300_000 }, async () => {
  await jev.close();
  jev = await fakeJev((_call, n) => answer(n === 2 ? "L1" : "L1"));
  Object.assign(profile.env, jev.env, { NDA_MODEL_ROUTING: "1" });
  const { report, calls } = await run(catalogScenario({
    steps: [
      { op: "open" },
      { op: "prompt", text: "Add pagination to the public list API" },
      { op: "prompt", text: "Change the authentication middleware" },
      { op: "command", line: "/develop Fix a typo in the title" },
    ],
  }));
  assert.deepEqual(modelsOf(report), ["implement", "plan", "ask"]);
  assert.match(workflowOf(report.requests[0]), /NDA workflow L2/);
  assert.match(workflowOf(report.requests[1]), /NDA workflow L3/);
  assert.match(workflowOf(report.requests[2]), /NDA workflow L1/);
  assert.equal(report.steps.at(-1).selection.model, "implement");
  assert.equal(calls.length, 3);
});

test("low confidence, timeout and missing classifier fall back to implement", { timeout: 300_000 }, async () => {
  await jev.close();
  jev = await fakeJev(() => answer("L1", "no", 0.4));
  Object.assign(profile.env, jev.env, { NDA_MODEL_ROUTING: "1" });
  const low = await run(catalogScenario({
    steps: [{ op: "open" }, { op: "prompt", text: "Fix whitespace in the label helper" }],
  }));
  assert.deepEqual(modelsOf(low.report), ["implement"]);
  assert.match(workflowOf(low.report.requests[0]), /NDA workflow L2/);

  await jev.close();
  jev = await fakeJev(() => undefined);
  Object.assign(profile.env, jev.env, { NDA_MODEL_ROUTING: "1", NDA_DECISION_TIMEOUT_MS: "80" });
  const timed = await run(catalogScenario({
    steps: [{ op: "open" }, { op: "prompt", text: "Fix whitespace in the label helper" }],
  }));
  assert.deepEqual(modelsOf(timed.report), ["implement"]);

  const offline = await drive(profile, catalogScenario({
    steps: [{ op: "open" }, { op: "prompt", text: "Fix whitespace in the label helper" }],
  }), { patch: ROUTE_PATCH, env: { OMNIROUTE_BASE_URL: "", OMNIROUTE_API_KEY: "", NDA_MODEL_ROUTING: "1" } });
  assert.equal(offline.requests[0].model, "implement");
});

test("a queued L3 payment turn does not change the active L1 route", { timeout: 300_000 }, async () => {
  await jev.close();
  jev = await fakeJev(() => answer("L1"));
  Object.assign(profile.env, jev.env, { NDA_MODEL_ROUTING: "1" });
  const { report } = await run(catalogScenario({
    hold: true,
    steps: [
      { op: "open" },
      { op: "prompt-async", text: "Fix whitespace in the label helper" },
      { op: "wait-request", count: 1 },
      { op: "queue", text: "Change payment authorization" },
      { op: "release" },
      { op: "wait-idle" },
    ],
  }));
  assert.deepEqual(modelsOf(report), ["ask", "plan"]);
  assert.match(workflowOf(report.requests[0]), /NDA workflow L1/);
  assert.match(workflowOf(report.requests[1]), /NDA workflow L3/);
  assert.equal(report.steps.at(-1).selection.model, "implement");
});

test("late remote-only L3 falls back and does not mutate the committed route", { timeout: 300_000 }, async () => {
  await jev.close();
  jev = await fakeJev(async (_call, n) => {
    if (n === 2) await new Promise((r) => setTimeout(r, 1200));
    return answer(n === 2 ? "L3" : "L1");
  });
  Object.assign(profile.env, jev.env, { NDA_MODEL_ROUTING: "1", NDA_DECISION_TIMEOUT_MS: "4000" });
  const { report, calls } = await run(catalogScenario({
    hold: true,
    steps: [
      { op: "open" },
      { op: "prompt-async", text: "Fix whitespace in the label helper" },
      { op: "wait-request", count: 1 },
      { op: "queue", text: "Rename the helper module" },
      { op: "release" },
      { op: "wait-idle" },
    ],
  }));
  assert.equal(modelsOf(report)[0], "ask");
  assert.equal(modelsOf(report)[1], "implement");
  assert.match(workflowOf(report.requests[1]), /NDA workflow L2/);
  await new Promise((r) => setTimeout(r, 1400));
  assert.equal(calls.length, 2);
  assert.equal(modelsOf(report).length, 2);
});

test("steering folds to the higher risk and cancelled queue stays isolated", { timeout: 300_000 }, async () => {
  await jev.close();
  jev = await fakeJev(() => answer("L1"));
  Object.assign(profile.env, jev.env, { NDA_MODEL_ROUTING: "1" });
  const steered = await run(catalogScenario({
    hold: true,
    steps: [
      { op: "open" },
      { op: "prompt-async", text: "Fix whitespace in the label helper" },
      { op: "wait-request", count: 1 },
      { op: "steer", text: "Change payment authorization" },
      { op: "release" },
      { op: "wait-idle" },
    ],
  }));
  assert.ok(modelsOf(steered.report).includes("plan"));
  assert.ok(!modelsOf(steered.report).slice(1).includes("ask") || modelsOf(steered.report).at(-1) === "plan");

  const cancelled = await run(catalogScenario({
    hold: true,
    steps: [
      { op: "open", session: "cancel" },
      { op: "prompt-async", session: "cancel", text: "Fix whitespace in the label helper" },
      { op: "wait-request", session: "cancel", count: 1 },
      { op: "queue", session: "cancel", text: "Change payment authorization" },
      { op: "discard", session: "cancel", text: "payment" },
      { op: "release" },
      { op: "wait-idle", session: "cancel" },
      { op: "prompt", session: "cancel", text: "Fix another typo in the label" },
    ],
  }));
  const cancelModels = modelsOf(cancelled.report, "fixture-cancel");
  assert.equal(cancelModels[0], "ask");
  assert.equal(cancelModels.at(-1), "ask");
  assert.ok(!cancelModels.includes("plan"));
});

test("review, verify, children, recall and manual models are not rerouted", { timeout: 300_000 }, async () => {
  await jev.close();
  jev = await fakeJev(() => answer("L1"));
  Object.assign(profile.env, jev.env, { NDA_MODEL_ROUTING: "1" });
  const { report, calls } = await run(catalogScenario({
    scripts: {
      "fixture-main": [
        { calls: [{ name: "nda_delegate", args: { role: "nda-reviewer", intent: "Check" } }] },
        { text: "reviewed" },
      ],
      "nda-harness--reviewer": [{ text: "PASS" }],
    },
    steps: [
      { op: "open" },
      { op: "prompt", text: "Fix whitespace in the label helper", inject: "<openviking-context>PRIVATE_MEMORY</openviking-context>" },
      { op: "command", line: "/review the diff" },
      { op: "command", line: "/verify" },
      { op: "select", provider: "cursor", model: "grok-4.7-medium" },
      { op: "prompt", text: "Fix whitespace again in the label" },
    ],
  }));
  assert.equal(modelsOf(report)[0], "ask");
  const child = report.requests.find((item) => String(item.sessionId).includes("nda-harness--reviewer"));
  assert.ok(child);
  assert.notEqual(child.model, "plan");
  assert.ok(calls.every((call) => !call.body.includes("PRIVATE_MEMORY")));
  assert.equal(report.steps.at(-1).selection.model, "grok-4.7-medium");
  const last = report.requests.filter((item) => String(item.sessionId).includes("fixture-main")).at(-1);
  assert.equal(last.provider, "cursor");
  assert.equal(last.model, "grok-4.7-medium");
  assert.deepEqual(report.errors, []);
});

test("manual override during classification or generation survives idle", { timeout: 300_000 }, async () => {
  await jev.close();
  jev = await fakeJev(async () => { await new Promise((r) => setTimeout(r, 250)); return answer("L1"); });
  Object.assign(profile.env, jev.env, { NDA_MODEL_ROUTING: "1" });
  const pending = await run(catalogScenario({
    steps: [
      { op: "open" },
      { op: "prompt-async", text: "Fix whitespace in the label helper" },
      { op: "select", provider: "cursor", model: "grok-4.7-medium" },
      { op: "wait-idle" },
    ],
  }));
  assert.equal(pending.report.steps.at(-1).selection.provider, "cursor");
  assert.equal(pending.report.steps.at(-1).selection.model, "grok-4.7-medium");

  const running = await run(catalogScenario({
    hold: true,
    steps: [
      { op: "open", session: "run" },
      { op: "prompt-async", session: "run", text: "Fix whitespace in the label helper" },
      { op: "wait-request", session: "run", count: 1 },
      { op: "select", session: "run", provider: "cursor", model: "grok-4.7-medium" },
      { op: "release" },
      { op: "wait-idle", session: "run" },
    ],
  }));
  assert.equal(running.report.steps.at(-1).selection.provider, "cursor");
  assert.equal(running.report.steps.at(-1).selection.model, "grok-4.7-medium");
});

test("missing context skips the switch and keeps the workflow", { timeout: 300_000 }, async () => {
  await jev.close();
  jev = await fakeJev(() => answer("L1"));
  Object.assign(profile.env, jev.env, { NDA_MODEL_ROUTING: "1" });
  const { report } = await run({
    provider: "omniroute",
    model: "implement",
    catalog: {
      provider: "omniroute",
      omitContext: true,
      models: { ask: {}, implement: {}, plan: {} },
    },
    steps: [{ op: "open" }, { op: "prompt", text: "Fix whitespace in the label helper" }],
  });
  assert.equal(report.requests[0].model, "implement");
  assert.match(workflowOf(report.requests[0]), /NDA workflow L1/);
  assert.ok(!report.errors.some((item) => /compaction|context capacity/i.test(item.error)));
});

test("unsupported baseline effort is not forwarded onto ask", { timeout: 300_000 }, async () => {
  await jev.close();
  jev = await fakeJev(() => answer("L1"));
  Object.assign(profile.env, jev.env, { NDA_MODEL_ROUTING: "1" });
  const { report } = await run(catalogScenario({
    reasoningEffort: "high",
    steps: [{ op: "open" }, { op: "prompt", text: "Fix whitespace in the label helper" }],
  }));
  assert.equal(report.requests[0].model, "ask");
  assert.notEqual(report.requests[0].reasoningEffort, "high");
});

test("routing off, env 0 and disabled classification keep implement", { timeout: 300_000 }, async () => {
  await jev.close();
  jev = await fakeJev(() => answer("L1"));
  Object.assign(profile.env, jev.env);
  const off = await drive(profile, catalogScenario({
    steps: [{ op: "open" }, { op: "prompt", text: "Fix whitespace in the label helper" }],
  }), { env: { NDA_MODEL_ROUTING: "0" } });
  assert.equal(off.requests[0].model, "implement");
  assert.match(workflowOf(off.requests[0]), /NDA workflow L1/);

  const classifyOff = await drive(profile, catalogScenario({
    steps: [{ op: "open", session: "off" }, { op: "prompt", session: "off", text: "Fix whitespace in the label helper" }],
  }), { patch: ROUTE_PATCH, env: { NDA_MODEL_ROUTING: "1", NDA_DECISION_ENABLED: "0" } });
  assert.equal(classifyOff.requests[0].model, "implement");
  assert.equal(classifyOff.requests[0].messages.filter((m) => m.source === "nda-harness").length, 0);
});

test("NDA Lite explorers start together and keep child models", { timeout: 300_000 }, async () => {
  await jev.close();
  jev = await fakeJev(() => answer("L1"));
  Object.assign(profile.env, jev.env, { NDA_MODEL_ROUTING: "1" });
  const patch = `${ROUTE_PATCH}${readFileSync(new URL("../examples/nda-lite.patch.yml", import.meta.url), "utf8")}`;
  const calls = ["Inspect API", "Inspect UI"].map((question) => ({
    name: "nda_delegate", args: { role: "nda-explorer", question },
  }));
  const { report } = await run(catalogScenario({
    scripts: { "fixture-main": [{ calls }] },
    steps: [{ op: "open" }, { op: "prompt", text: "Review API and UI independently" }],
  }), { patch });
  const events = report.events.filter((item) => item.type.startsWith("subagent/"));
  assert.deepEqual(events.map((item) => item.type), ["subagent/start", "subagent/start", "subagent/end", "subagent/end"]);
  const children = report.requests.filter((item) => String(item.sessionId).includes("nda-harness--explorer"));
  assert.equal(children.length, 2);
  assert.ok(children.every((item) => item.model !== "plan"));
});

test("a resumed session keeps its recorded selection until the next eligible task", { timeout: 300_000 }, async () => {
  await jev.close();
  jev = await fakeJev(() => answer("L1"));
  Object.assign(profile.env, jev.env, { NDA_MODEL_ROUTING: "1" });
  const { report } = await run(catalogScenario({
    steps: [
      { op: "open" },
      { op: "prompt", text: "Fix whitespace in the label helper" },
      { op: "resume" },
      { op: "snapshot" },
      { op: "prompt", text: "Fix another typo in the label" },
    ],
  }));
  const resume = report.steps.find((step) => step.op === "resume");
  const snapshot = report.steps.find((step) => step.op === "snapshot");
  assert.equal(resume.selection.model, "implement");
  assert.equal(snapshot.selection.model, "implement");
  assert.equal(modelsOf(report).at(-1), "ask");
  assert.equal(report.steps.at(-1).selection.model, "implement");
});

test("loopback pi-ai records the serialized routed model", { timeout: 300_000 }, async () => {
  const seen = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      seen.push({ url: req.url, body, json: JSON.parse(body || "{}") });
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end('data: {"id":"chatcmpl-fixture","choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    });
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const port = server.address().port;
  try {
    await jev.close();
    jev = await fakeJev(() => answer("L1"));
    Object.assign(profile.env, jev.env, { NDA_MODEL_ROUTING: "1", OMNIROUTE_API_KEY: "fixture-omni-key" });
    const patch = `${ROUTE_PATCH}- id: llm-pi-ai
  config:
    providers:
      omniroute:
        api: openai-completions
        baseURL: http://127.0.0.1:${port}/v1
        apiKeyEnv: OMNIROUTE_API_KEY
        models:
          - id: ask
            contextWindow: 128000
            maxTokens: 1024
            input: [text]
          - id: implement
            contextWindow: 128000
            maxTokens: 1024
            input: [text]
          - id: plan
            contextWindow: 128000
            maxTokens: 1024
            input: [text]
`;
    const report = await drive(profile, {
      provider: "omniroute",
      model: "implement",
      steps: [{ op: "open" }, { op: "prompt", text: "Fix whitespace in the label helper" }],
    }, { patch, env: { NDA_MODEL_ROUTING: "1", OMNIROUTE_API_KEY: "fixture-omni-key", ...jev.env } });
    const routed = seen.filter((item) => item.url.includes("chat/completions"));
    assert.ok(routed.length >= 1, `pi-ai requests: ${seen.map((item) => item.url).join(",") || "none"}; driver=${report.requests.map((item) => item.model).join(",")}`);
    assert.equal(routed[0].json.model, "ask");
  } finally {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }
});

test("queued review waits for the L1 tool continuation before restoring the baseline", async () => {
  await jev.close();
  jev = await fakeJev(() => answer("L1"));
  Object.assign(profile.env, jev.env, { NDA_MODEL_ROUTING: "1" });
  const { report, calls } = await run(catalogScenario({
    hold: true,
    scripts: { "fixture-main": [{ calls: [{ name: "glob", args: { glob_pattern: "*.txt" } }] }, { text: "done" }] },
    steps: [
      { op: "open" },
      { op: "prompt-async", text: "Fix whitespace in the label helper" },
      { op: "wait-request", count: 1 },
      { op: "queue", text: "/review the diff" },
      { op: "snapshot" },
      { op: "release" },
      { op: "wait-idle" },
    ],
  }));
  assert.deepEqual(report.errors, []);
  assert.equal(report.steps[4].selection.model, "ask");
  assert.deepEqual(modelsOf(report), ["ask", "ask", "implement"]);
  assert.equal(calls.length, 1);
});

test("manual effort change on the routed model survives idle", async () => {
  await jev.close();
  jev = await fakeJev(() => answer("L1"));
  Object.assign(profile.env, jev.env, { NDA_MODEL_ROUTING: "1" });
  const { report } = await run(catalogScenario({
    hold: true,
    steps: [
      { op: "open" },
      { op: "prompt-async", text: "Fix whitespace in the label helper" },
      { op: "wait-request", count: 1 },
      { op: "select", provider: "omniroute", model: "ask", reasoningEffort: "low" },
      { op: "release" },
      { op: "wait-idle" },
    ],
  }));
  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.steps.at(-1).selection, { provider: "omniroute", model: "ask", reasoningEffort: "low" });
});
