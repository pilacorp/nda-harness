import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { answer, createProfile, drive, DSH_VERSION, fakeJev, tarball } from "./helpers/host.mjs";

let profile;
let jev;
let report;
const SOURCE = "alpha\nbeta\n";

before(async () => {
  jev = await fakeJev(() => answer("L1"));
  profile = createProfile(jev.env);
  writeFileSync(join(profile.work, "a.txt"), SOURCE);
  const archive = tarball(join(profile.root, "dist"));
  const added = await profile.dsh(["plugin", "--profile", "web", "add", archive]);
  assert.equal(added.code, 0, added.stderr);
  report = await drive(profile, {
    scripts: {
      "fixture-main": [
        { calls: [{ name: "read", args: { file_path: "a.txt" } }] },
        { calls: [
          { name: "write", args: { file_path: "a.txt", content: "1: alpha\n2: beta" } },
          { name: "nda_delegate", args: { role: "nda-reviewer", intent: "Check a.txt", spec: "AC-01", diff: "+alpha", tests: "PASS" } },
        ] },
      ],
      "nda-harness--reviewer": [
        { calls: [
          { name: "write", args: { file_path: "a.txt", content: "reviewer" } },
          { name: "edit", args: { file_path: "a.txt", old_string: "alpha", new_string: "x" } },
          { name: "bash", args: { command: "echo x > a.txt", description: "mutate" } },
          { name: "subagent", args: { description: "escape", prompt: "write" } },
          { name: "nda_delegate", args: { role: "nda-developer", spec: "x" } },
          { name: "cua_run_code", args: { code: "1" } },
          { name: "read", args: { file_path: "a.txt" } },
        ] },
        { text: "PASS from reviewer" },
      ],
    },
    steps: [
      { op: "open" },
      { op: "inventory" },
      { op: "skill", name: "nda-develop" },
      { op: "prompt", text: "Fix whitespace in the label helper", inject: "<openviking-context>PRIVATE_MEMORY</openviking-context>" },
      { op: "command", line: "/review the diff" },
      { op: "command", line: "/verify" },
      { op: "command", line: "/develop Fix a typo in the title" },
      { op: "prompt", session: "main", text: "/nda-review current work" },
      { op: "open", session: "chat", preset: "chat" },
      { op: "inventory", session: "chat" },
      { op: "prompt", session: "chat", text: "Fix whitespace in the label helper" },
      { op: "reload" },
      { op: "inventory" },
      { op: "prompt", text: "Fix another typo" },
      { op: "unload" },
      { op: "inventory" },
      { op: "close" },
    ],
  });
}, { timeout: 600_000 });

after(async () => {
  profile?.cleanup();
  await jev?.close();
});

const step = (index) => report.steps[index];
const main = () => report.events.find((e) => e.type === "agent/created").id;
const requests = (id) => report.requests.filter((r) => r.sessionId.startsWith(id));
const ndaMessages = (request) => request.messages.filter((m) => m.source === "nda-harness");

test("the pinned CLI discovers and installs the bundle from a local archive", async () => {
  assert.equal((await profile.dsh(["--version"])).stdout.trim(), DSH_VERSION);
  const manifest = profile.manifest();
  assert.ok(manifest.dsh.profile.bundles.includes("nda-harness-dsh"));
  const installed = join(profile.profileDir, "node_modules/nda-harness-dsh");
  assert.ok(!lstatSync(installed).isSymbolicLink());
  assert.ok(realpathSync(installed).startsWith(profile.root));
  const dump = await profile.dsh(["--profile", "web", "--dump-config"]);
  assert.match(dump.stdout, /id: nda-harness/);
});

test("activation registers commands, skills and the delegation tool", () => {
  const inventory = step(1);
  assert.equal(inventory.loaded, true);
  for (const name of ["develop", "review", "verify"]) assert.ok(inventory.commands.includes(name), name);
  for (const name of ["nda-develop", "nda-review", "nda-verify", "test-driven-development"]) assert.ok(inventory.ndaSkills.includes(name), name);
  assert.ok(inventory.tools.includes("nda_delegate"));
  assert.ok(!inventory.tools.includes("subagent"));
  assert.match(step(2).content, /# Develop/);
});

test("host events arrive in the documented order", () => {
  const order = report.events.filter((e) => e.id === main()).map((e) => e.type);
  const expected = ["agent/created", "agent/inbox/inserted", "agent/inbox/claimed", "system-prompt/assemble", "agent/pre-step", "tools/pre-execute", "tools/post-execute", "tools/result"];
  let at = -1;
  for (const type of expected) {
    const next = order.indexOf(type, at + 1);
    assert.ok(next > at, type);
    at = next;
  }
  assert.equal(order.at(-1), "agent/disposed");
});

test("the first model request carries the orchestrator role and one workflow injection", () => {
  const [first, second] = requests("fixture-main");
  assert.equal(first.provider, "fixture");
  assert.equal(first.model, "fixture-model");
  assert.match(first.messages[0].text, /NDA role: nda-orchestrator/);
  assert.equal(ndaMessages(first).length, 1);
  assert.match(ndaMessages(first)[0].text, /NDA workflow L1/);
  assert.equal(ndaMessages(second).length, 1);
  assert.equal(jev.calls[0].json.state.request, "Fix whitespace in the label helper");
  assert.ok(jev.calls.every((call) => !call.body.includes("PRIVATE_MEMORY") && !call.body.includes("Check a.txt")));
});

test("a contaminated write is denied before execution", () => {
  const write = report.events.find((e) => e.type === "tools/result" && e.id === main() && e.name === "write");
  assert.equal(write.isError, true);
  assert.match(write.text, /numbered-write guard/);
  assert.equal(readFileSync(join(profile.work, "a.txt"), "utf8"), SOURCE);
});

test("the reviewer runs in a fresh read-only child", () => {
  const start = report.events.find((e) => e.type === "subagent/start");
  assert.equal(start.provider, "spawn");
  assert.equal(start.parent, main());
  const created = report.events.find((e) => e.type === "agent/created" && e.id === start.id);
  assert.equal(created.header.origin, "subagent");
  assert.equal(created.header.isSeeded, false);
  const [child] = requests(start.id);
  assert.equal(child.provider, "fixture");
  assert.match(child.messages[0].text, /NDA role: nda-reviewer/);
  const transcript = child.messages.map((m) => m.text).join("\n");
  assert.match(transcript, /## Intent\nCheck a.txt/);
  assert.ok(!transcript.includes("Fix whitespace in the label helper") && !transcript.includes("PRIVATE_MEMORY") && !transcript.includes("fixture-omni-key"));
  for (const tool of ["write", "edit", "bash", "subagent", "nda_delegate"]) assert.ok(!child.tools.includes(tool), tool);
  const results = report.events.filter((e) => e.type === "tools/result" && e.id === start.id);
  for (const tool of ["write", "edit", "bash", "subagent", "nda_delegate", "cua_run_code"]) {
    const result = results.find((e) => e.name === tool);
    assert.ok(result, tool);
    assert.equal(result.isError, true, tool);
    assert.match(result.text, /NDA Harness: nda-reviewer cannot use/, tool);
  }
  assert.equal(results.find((e) => e.name === "read").isError, false);
  const delegated = report.events.find((e) => e.type === "tools/result" && e.id === main() && e.name === "nda_delegate");
  assert.match(delegated.text, /PASS from reviewer/);
});

test("native commands start workflows and only develop is classified", () => {
  for (const index of [4, 5, 6]) assert.equal(step(index).result.kind, "success");
  assert.deepEqual(jev.calls.map((c) => c.json.state.request), [
    "Fix whitespace in the label helper",
    "Fix a typo in the title.",
    "Fix another typo",
  ]);
  const last = requests("fixture-main").at(-1);
  assert.ok(last.messages.some((m) => m.source === "skill-invocation" && m.text.includes('name="nda-review"')));
});

test("non-coding presets are left alone", () => {
  assert.ok(!step(9).tools.includes("nda_delegate"));
  const [chat] = requests("fixture-chat");
  assert.doesNotMatch(chat.messages[0].text, /NDA role/);
  assert.equal(ndaMessages(chat).length, 0);
});

test("reload keeps one registration and unload removes everything", () => {
  const reloaded = step(12);
  assert.deepEqual(reloaded.commands, step(1).commands);
  assert.deepEqual(reloaded.ndaSkills, step(1).ndaSkills);
  assert.equal(reloaded.tools.filter((t) => t === "nda_delegate").length, 1);
  const last = requests("fixture-main").at(-1);
  assert.equal(ndaMessages(last).length, 3);
  const unloaded = step(15);
  assert.ok(!unloaded.commands.includes("develop"));
  assert.deepEqual(unloaded.ndaSkills, []);
  assert.ok(!unloaded.tools.includes("nda_delegate"));
  assert.ok(unloaded.tools.includes("subagent"));
  assert.deepEqual(report.errors, []);
});

test("a failing reviewer is retried once on the real host", { timeout: 300_000 }, async () => {
  const failed = await drive(profile, {
    scripts: {
      "fixture-main": [{ calls: [{ name: "nda_delegate", args: { role: "nda-reviewer", intent: "Check" } }] }],
      "nda-harness--reviewer": Array.from({ length: 12 }, () => ({ fail: true })),
    },
    steps: [{ op: "open", preset: "cordis" }, { op: "prompt", text: "Fix whitespace" }],
  });
  assert.equal(failed.events.filter((e) => e.type === "subagent/start").length, 2);
  const result = failed.events.find((e) => e.type === "tools/result" && e.name === "nda_delegate");
  assert.equal(result.value.status, "degraded");
});

test("the headless profile loads the bundle", { timeout: 300_000 }, async () => {
  const archive = tarball(join(profile.root, "dist-headless"));
  const added = await profile.dsh(["plugin", "--profile", "headless", "add", archive]);
  assert.equal(added.code, 0, added.stderr);
  const headless = await drive(profile, { passive: true, steps: [] }, {
    args: ["--profile", "headless", "/develop Fix whitespace"],
    patch: "- id: agent-default-model\n  config:\n    provider: fixture\n    model: fixture-model\n",
  });
  const [first] = headless.requests;
  assert.ok(first.tools.includes("nda_delegate"));
  assert.match(first.messages[0].text, /NDA role: nda-orchestrator/);
  assert.match(ndaMessages(first)[0].text, /NDA workflow L1/);
});

test("classification-only host loads conditional parallel writer instructions", () => {
  assert.match(step(2).content, /disjoint/i);
  assert.match(step(2).content, /nda_delegate/);
  const [first] = requests("fixture-main");
  assert.match(first.messages[0].text, /disjoint/i);
  assert.match(first.messages[0].text, /no worktree isolation/i);
});

test("two disjoint developers from one parent overlap on the real host", { timeout: 300_000 }, async () => {
  writeFileSync(join(profile.work, "pagination.js"), "export const page = 1;\n");
  writeFileSync(join(profile.work, "csv.js"), "export const csv = 1;\n");
  const result = await drive(profile, {
    scripts: {
      "fixture-main": [
        { calls: [
          { name: "nda_delegate", args: { role: "nda-developer", spec: "PAGINATION_SCOPE", constraints: "stay in pagination.js", files: ["pagination.js"] } },
          { name: "nda_delegate", args: { role: "nda-developer", spec: "CSV_SCOPE", constraints: "stay in csv.js", files: ["csv.js"] } },
        ] },
        { text: "integrated pagination and csv" },
      ],
      PAGINATION_SCOPE: [
        { hold: true, barrier: "writers", calls: [{ name: "write", args: { file_path: "pagination.js", content: "export const page = 2;\n" } }] },
        { text: "pagination done" },
      ],
      CSV_SCOPE: [
        { hold: true, barrier: "writers", calls: [{ name: "write", args: { file_path: "csv.js", content: "export const csv = 2;\n" } }] },
        { text: "csv done" },
      ],
    },
    steps: [
      { op: "open" },
      { op: "prompt-async", text: "Fix pagination and CSV independently" },
      { op: "wait-request", count: 3, timeoutMs: 20_000 },
      { op: "release", barrier: "writers" },
      { op: "wait-idle" },
    ],
  });
  const events = result.events.filter((item) => item.type.startsWith("subagent/"));
  assert.deepEqual(events.map((item) => item.type), ["subagent/start", "subagent/start", "subagent/end", "subagent/end"]);
  assert.equal(events[0].parent, events[1].parent);
  assert.ok(Math.max(events[0].at, events[1].at) < Math.min(events[2].at, events[3].at));
  assert.equal(readFileSync(join(profile.work, "pagination.js"), "utf8"), "export const page = 2;\n");
  assert.equal(readFileSync(join(profile.work, "csv.js"), "utf8"), "export const csv = 2;\n");
  execFileSync(process.execPath, ["--input-type=module", "-e", "import { page } from './pagination.js'; import { csv } from './csv.js'; if (page !== 2 || csv !== 2) process.exit(1);"], { cwd: profile.work });
});

test("overlapping developer files run sequentially on the real host", { timeout: 300_000 }, async () => {
  writeFileSync(join(profile.work, "shared.js"), "export const shared = 1;\n");
  const result = await drive(profile, {
    scripts: {
      "fixture-main": [
        { calls: [
          { name: "nda_delegate", args: { role: "nda-developer", spec: "SHARED_ONE", files: ["shared.js"] } },
          { name: "nda_delegate", args: { role: "nda-developer", spec: "SHARED_TWO", files: ["./shared.js"] } },
        ] },
        { text: "shared done" },
      ],
      SHARED_ONE: [{ text: "first writer" }],
      SHARED_TWO: [{ text: "second writer" }],
    },
    steps: [{ op: "open" }, { op: "prompt", text: "Update the shared helper twice" }],
  });
  const events = result.events.filter((item) => item.type.startsWith("subagent/"));
  assert.deepEqual(events.map((item) => item.type), ["subagent/start", "subagent/end", "subagent/start", "subagent/end"]);
});

test("a Build request is classified on the host when only classification is enabled", { timeout: 300_000 }, async () => {
  const before = jev.calls.length;
  const result = await drive(profile, {
    steps: [{ op: "open" }, { op: "prompt", text: "Build a working Node.js CommonJS order import utility" }],
  });
  assert.equal(jev.calls.length, before + 1);
  assert.equal(jev.calls.at(-1).json.state.request, "Build a working Node.js CommonJS order import utility");
  const injected = result.requests.find((item) => String(item.sessionId).includes("fixture-main"));
  assert.equal(injected.messages.filter((m) => m.source === "nda-harness").length, 1);
});

test("NDA Lite starts two independent explorers before either finishes", async () => {
  const patch = readFileSync(new URL("../examples/nda-lite.patch.yml", import.meta.url), "utf8");
  const calls = ["Inspect API", "Inspect UI"].map((question) => ({
    name: "nda_delegate", args: { role: "nda-explorer", question },
  }));
  const result = await drive(profile, {
    scripts: { "fixture-main": [{ calls }] },
    steps: [{ op: "open" }, { op: "prompt", text: "Review API and UI independently" }],
  }, { patch, env: { NDA_DECISION_ENABLED: "0" } });
  const agents = result.events.filter((e) => e.type === "agent/created");
  assert.equal(agents.length, 3);
  assert.ok(agents.every((e) => e.header.agentPreset === "nda-lite"));
  const events = result.events.filter((e) => e.type.startsWith("subagent/"));
  assert.deepEqual(events.map((e) => e.type), ["subagent/start", "subagent/start", "subagent/end", "subagent/end"]);
  assert.notEqual(events[0].id, events[1].id);
  assert.ok(events.slice(2).every((e) => e.stopReason === "completed"));
});
