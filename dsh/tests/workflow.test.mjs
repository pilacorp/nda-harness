import assert from "node:assert/strict";
import { mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { stagedPackage, tempDir } from "./helpers/host.mjs";

let pkg;
let wf;
let assets;
before(async () => {
  pkg = stagedPackage();
  wf = await pkg.load("lib/workflow.mjs");
  assets = wf.loadAssets();
});
after(() => pkg.cleanup());

const skill = (name) => assets.skills.find((item) => item.name === name);
const session = (id, header = {}) => ({ id, header: { id, ...header } });

function fakeSubagents(results, { delayMs = 0, hang } = {}) {
  const started = [];
  const startedAt = [];
  const endedAt = [];
  return {
    started,
    startedAt,
    endedAt,
    getProvider: (name) => (name === "spawn" ? { name, continuable: true, inheritsParentContext: false, capabilities: { depthLimit: true } } : undefined),
    resolveMaxDepth: () => 1,
    async startActivation(spec) {
      started.push(spec);
      startedAt.push(Date.now());
      if (hang) await hang(spec);
      else if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
      const next = results.shift() || { stopReason: "completed", output: [{ type: "text", text: spec.prompt[0].text }] };
      if (next instanceof Error) throw next;
      endedAt.push(Date.now());
      return { childId: spec.childId, result: Promise.resolve(next), dispose: async () => {} };
    },
  };
}
const run = (subagents, role, args) => wf.delegate({ subagents, parent: {}, role, args: { role, ...args }, signal: new AbortController().signal });
const parent = (id = "lead") => ({ session: { id, header: { id, cwd: process.cwd() } } });
const execFor = (agent, extra = {}) => ({ agent, signal: extra.signal || new AbortController().signal, turn: extra.turn ?? 1, ...extra });

test("five roles, three entry points and templates are available", async () => {
  assert.deepEqual(Object.keys(assets.roles), ["nda-orchestrator", "nda-spec-author", "nda-explorer", "nda-developer", "nda-reviewer"]);
  assert.deepEqual(Object.keys(assets.commands), ["develop", "review", "verify"]);
  assert.deepEqual(Object.keys(assets.templates), ["spec.md", "plan.md", "task-report.md"]);
  const provider = wf.createSkillProvider(assets);
  const listed = await provider.list();
  for (const name of ["nda-develop", "nda-review", "nda-verify", "test-driven-development", "verification-before-completion"]) {
    const candidate = listed.find((item) => item.name === name);
    assert.ok(candidate, name);
    assert.ok((await provider.get(candidate)).content.length > 0);
  }
  for (const name of wf.ENTRY_POINTS) {
    assert.match(wf.commandPrompt(assets, name, "the label"), new RegExp(`Load skill \`nda-${name}\``));
    assert.match(wf.promptEquivalent(assets, name), new RegExp(`^Load skill nda-${name}\\.`));
  }
  assert.equal(wf.commandPrompt(assets, "develop", ""), "");
  assert.match(wf.commandPrompt(assets, "develop", "cost $& more"), /cost \$& more/);
});

test("the lead maps to the orchestrator and children keep their role", () => {
  assert.equal(wf.roleOf(session("lead", { agentPreset: "standard" })), "nda-orchestrator");
  assert.equal(wf.roleOf(session("headless")), "nda-orchestrator");
  assert.equal(wf.roleOf(session("chat", { agentPreset: "chat" })), "");
  assert.equal(wf.roleOf(session("other", { origin: "subagent", parentSession: "lead", delegationDepth: 1 })), "");
  for (const role of wf.CHILD_ROLES) {
    const id = wf.childIdFor(role);
    assert.equal(wf.roleOf(session(id, { origin: "subagent", parentSession: "lead", delegationDepth: 1 })), role);
  }
});

test("role-specific permissions", () => {
  const allowed = (role, tool, args) => wf.toolDenial(role, tool, args) === undefined;
  for (const role of ["nda-reviewer", "nda-explorer"]) {
    for (const tool of ["read", "glob", "grep", "skill"]) assert.ok(allowed(role, tool), `${role} ${tool}`);
    for (const tool of ["write", "edit", "apply_patch", "str_replace_editor", "bash", "pwsh", "terminal_send", "subagent", "subagent_fork", "nda_delegate", "send_message", "cua_run_code", "plugin_manager", "mcp__openviking__search", "unknown_tool"]) {
      assert.ok(!allowed(role, tool), `${role} ${tool}`);
    }
    assert.ok(!allowed(role, "skill", { name: "openviking-memory" }));
  }
  assert.ok(allowed("nda-spec-author", "write") && !allowed("nda-spec-author", "bash") && !allowed("nda-spec-author", "subagent"));
  assert.ok(allowed("nda-developer", "bash") && allowed("nda-developer", "edit") && !allowed("nda-developer", "nda_delegate"));
  assert.ok(!allowed("nda-developer", "mcp__openviking__remember"));
  assert.ok(allowed("nda-orchestrator", "nda_delegate") && !allowed("nda-orchestrator", "subagent_fork"));
  assert.ok(allowed("nda-orchestrator", "mcp__openviking__search") && !allowed("nda-orchestrator", "mcp__openviking__remember"));
});

test("a reviewer cannot gain write access through a descendant or another role", async () => {
  const reviewer = wf.childIdFor("nda-reviewer");
  const grandchild = session("g", { origin: "subagent", parentSession: reviewer, delegationDepth: 2 });
  assert.equal(wf.roleOf(grandchild), "nda-reviewer");
  const deeper = session("h", { origin: "subagent", parentSession: "g", delegationDepth: 3 });
  assert.equal(wf.roleOf(deeper, { lookup: (id) => (id === "g" ? grandchild : undefined) }), "nda-reviewer");
  const tool = wf.createDelegateTool({ subagents: fakeSubagents([]), roleFor: () => "nda-reviewer" });
  await assert.rejects(tool.execute({ role: "nda-developer", spec: "x" }, { agent: {}, signal: new AbortController().signal }), /only to nda-orchestrator/);
});

test("child handoffs carry only role fields and no keys", async () => {
  const subagents = fakeSubagents([]);
  await run(subagents, "nda-reviewer", { intent: "Fix label", spec: "AC-01", diff: "+key = sk-live-secretvalue99", tests: "<openviking-context>MEM</openviking-context>PASS" });
  const spec = subagents.started[0];
  const prompt = spec.prompt[0].text;
  assert.equal(spec.provider, "spawn");
  assert.equal(spec.delivery, "caller");
  assert.equal(wf.childRoleOf(spec.childId), "nda-reviewer");
  assert.match(prompt, /## Intent\nFix label/);
  assert.ok(!prompt.includes("secretvalue99") && !prompt.includes("MEM"));
  assert.throws(() => wf.buildHandoff("nda-reviewer", { intent: "x", transcript: "all of it" }), /remove transcript/);
  assert.throws(() => wf.buildHandoff("nda-explorer", {}), /needs at least one/);
  assert.throws(() => wf.buildHandoff("nda-orchestrator", { intent: "x" }), /role must be one of/);
});

test("S-01 spec template requires AC IDs", () => {
  assert.match(assets.templates["spec.md"], /AC-01/);
  assert.match(assets.roles["nda-spec-author"].body, /stable IDs such as AC-01/);
  assert.match(wf.roleInstructions(assets, "nda-spec-author"), /templates\/spec\.md/);
});

test("S-02 and S-04 verification requires fresh evidence", () => {
  assert.match(skill("nda-verify").content, /A skipped test is not a pass/);
  assert.match(skill("nda-verify").content, /Stale output from an earlier revision is not evidence/);
  assert.match(assets.templates["task-report.md"], /\| AC \| Command \| Result \|/);
});

test("S-03 an unavailable reviewer is retried once, then reported as degraded", async () => {
  const failing = fakeSubagents([{ stopReason: "error", output: [] }, new Error("no capacity")]);
  const result = await run(failing, "nda-reviewer", { intent: "x" });
  assert.equal(failing.started.length, 2);
  assert.notEqual(failing.started[0].childId, failing.started[1].childId);
  assert.equal(result.status, "degraded");
  assert.match(result.output, /Never invent a PASS/);
  const recovered = await run(fakeSubagents([{ stopReason: "error", output: [] }]), "nda-reviewer", { intent: "x" });
  assert.equal(recovered.status, "completed");
  assert.equal(recovered.attempts, 2);
  await assert.rejects(run(fakeSubagents([{ stopReason: "error", output: [] }]), "nda-developer", { spec: "x" }), /nda-developer failed/);
});

test("S-05 parallel readers are read-only and concurrency safe", () => {
  const tool = wf.createDelegateTool({ subagents: fakeSubagents([]), roleFor: () => "nda-orchestrator" });
  assert.equal(tool.isConcurrencySafe({}), true);
  assert.match(assets.roles["nda-explorer"].body, /Read-only explorer/);
});

test("S-06 conflicting writers fall back to sequential work", () => {
  assert.match(assets.templates["plan.md"], /write sequentially/i);
  assert.match(assets.roles["nda-orchestrator"].body, /disjoint/i);
  assert.match(assets.roles["nda-orchestrator"].body, /write sequentially/i);
  assert.match(skill("nda-develop").content, /disjoint/i);
  assert.doesNotMatch(assets.roles["nda-orchestrator"].body, /delegate once to `nda-developer`/);
});

test("S-07 offline memory does not stop coding", () => {
  assert.match(assets.roles["nda-orchestrator"].body, /If credentials are missing or memory is offline, keep coding/);
  assert.match(skill("nda-develop").content, /If memory is offline, continue the workflow locally/);
});

test("S-08 strict approval is kept and autonomous is the default", () => {
  assert.match(skill("nda-develop").content, /Default mode is autonomous\. Strict mode keeps explicit approvals/);
  assert.match(assets.templates["spec.md"], /Workflow mode: autonomous/);
});

test("S-10 reviewer states child session capture limits", () => {
  assert.match(assets.roles["nda-reviewer"].body, /official OpenViking plugin can still recall or capture this child session/);
});

test("workflow levels and instructions are translated for DSH", () => {
  const develop = skill("nda-develop").content;
  for (const level of ["## L1", "## L2", "## L3"]) assert.ok(develop.includes(level));
  assert.match(develop, /nda_delegate/);
  assert.match(develop, /at most three/i);
  assert.match(wf.roleInstructions(assets, "nda-orchestrator"), /files/);
  assert.ok(readFileSync(join(skill("nda-develop").dir, "templates/spec.md"), "utf8").includes("AC-01"));
  assert.match(wf.roleInstructions(assets, "nda-orchestrator", { delegation: false }), /subagents are unavailable/);
  const index = readFileSync(join(pkg.dir, "index.mjs"), "utf8");
  assert.doesNotMatch(index, /agent\/turn-stopping/);
});

test("developer files stay out of other role handoffs and are copied into constraints", () => {
  const tool = wf.createDelegateTool({ subagents: fakeSubagents([]), roleFor: () => "nda-orchestrator" });
  assert.equal(tool.parameters.properties.files.type, "array");
  assert.match(tool.description, /files/);
  const prompt = wf.buildHandoff("nda-developer", { spec: "AC-01", constraints: "CommonJS", files: ["src/a.js", "src/b.js"] });
  assert.match(prompt, /## Spec\nAC-01/);
  assert.match(prompt, /## Repository constraints\nCommonJS/);
  assert.match(prompt, /src\/a\.js/);
  assert.throws(() => wf.buildHandoff("nda-reviewer", { intent: "x", files: ["src/a.js"] }), /remove files/);
  assert.throws(() => wf.buildHandoff("nda-explorer", { question: "x", files: ["src/a.js"] }), /remove files/);
});

test("ambiguous write paths stay exclusive and root overlaps descendants", async () => {
  const { jobFor, scopesOverlap } = await pkg.load("lib/schedule.mjs");
  const work = tempDir("nda-ambiguous-");
  symlinkSync(join(work, "future.js"), join(work, "alias.js"));
  symlinkSync("cycle", join(work, "cycle"));
  for (const file of ["alias.js", "cycle", "src/*.js", "src/../alias.js"]) {
    assert.equal(jobFor("nda-developer", { files: [file] }, work).mode, "exclusive", file);
  }
  assert.equal(jobFor("nda-developer", { files: ["new/file.js"] }, work).mode, "write");
  assert.equal(scopesOverlap(["/"], [work]), true);
});

test("disjoint developers from one parent overlap and missing or shared files stay exclusive", async () => {
  const work = tempDir("nda-scope-");
  writeFileSync(join(work, "pagination.js"), "export const page = 1;\n");
  writeFileSync(join(work, "csv.js"), "export const csv = 1;\n");
  mkdirSync(join(work, "src"));
  writeFileSync(join(work, "src", "billing.js"), "export const bill = 1;\n");
  symlinkSync(join(work, "csv.js"), join(work, "csv-link.js"));
  const lead = parent();
  lead.session.header.cwd = work;

  const overlapping = fakeSubagents([], { delayMs: 80 });
  const parallel = wf.createDelegateTool({
    subagents: overlapping,
    roleFor: () => "nda-orchestrator",
    cwdFor: () => work,
  });
  await Promise.all([
    parallel.execute({ role: "nda-developer", spec: "pagination", files: ["pagination.js"] }, execFor(lead)),
    parallel.execute({ role: "nda-developer", spec: "csv", files: ["csv.js"] }, execFor(lead)),
  ]);
  assert.equal(overlapping.started.length, 2);
  assert.ok(Math.max(...overlapping.startedAt) < Math.min(...overlapping.endedAt));

  const sequential = fakeSubagents([], { delayMs: 50 });
  const exclusive = wf.createDelegateTool({
    subagents: sequential,
    roleFor: () => "nda-orchestrator",
    cwdFor: () => work,
  });
  await Promise.all([
    exclusive.execute({ role: "nda-developer", spec: "one", files: ["src/billing.js"] }, execFor(lead)),
    exclusive.execute({ role: "nda-developer", spec: "two", files: ["./src/billing.js"] }, execFor(lead)),
  ]);
  assert.ok(sequential.startedAt[1] >= sequential.endedAt[0]);

  const aliased = fakeSubagents([], { delayMs: 50 });
  const aliasTool = wf.createDelegateTool({
    subagents: aliased,
    roleFor: () => "nda-orchestrator",
    cwdFor: () => work,
  });
  await Promise.all([
    aliasTool.execute({ role: "nda-developer", spec: "csv", files: ["csv.js"] }, execFor(lead)),
    aliasTool.execute({ role: "nda-developer", spec: "link", files: ["csv-link.js"] }, execFor(lead)),
  ]);
  assert.ok(aliased.startedAt[1] >= aliased.endedAt[0]);

  const nested = fakeSubagents([], { delayMs: 50 });
  const nestedTool = wf.createDelegateTool({
    subagents: nested,
    roleFor: () => "nda-orchestrator",
    cwdFor: () => work,
  });
  await Promise.all([
    nestedTool.execute({ role: "nda-developer", spec: "dir", files: ["src"] }, execFor(lead)),
    nestedTool.execute({ role: "nda-developer", spec: "file", files: ["src/billing.js"] }, execFor(lead)),
  ]);
  assert.ok(nested.startedAt[1] >= nested.endedAt[0]);

  const missing = fakeSubagents([], { delayMs: 50 });
  const missingTool = wf.createDelegateTool({
    subagents: missing,
    roleFor: () => "nda-orchestrator",
    cwdFor: () => work,
  });
  await Promise.all([
    missingTool.execute({ role: "nda-developer", spec: "legacy" }, execFor(lead)),
    missingTool.execute({ role: "nda-developer", spec: "other", files: ["pagination.js"] }, execFor(lead)),
  ]);
  assert.ok(missing.startedAt[1] >= missing.endedAt[0]);
  assert.equal(realpathSync(work), work);
});

test("independent readers overlap and a parent never runs more than three children", async () => {
  const lead = parent("readers");
  const readers = fakeSubagents([], { delayMs: 70 });
  const tool = wf.createDelegateTool({ subagents: readers, roleFor: () => "nda-orchestrator" });
  await Promise.all([
    tool.execute({ role: "nda-explorer", question: "API" }, execFor(lead)),
    tool.execute({ role: "nda-explorer", question: "UI" }, execFor(lead)),
  ]);
  assert.ok(Math.max(...readers.startedAt) < Math.min(...readers.endedAt));

  let live = 0;
  let peak = 0;
  const capped = fakeSubagents([], {
    hang: async () => {
      live += 1;
      peak = Math.max(peak, live);
      await new Promise((resolve) => setTimeout(resolve, 40));
      live -= 1;
    },
  });
  const capTool = wf.createDelegateTool({ subagents: capped, roleFor: () => "nda-orchestrator" });
  await Promise.all(["a", "b", "c", "d"].map((question) => capTool.execute({ role: "nda-explorer", question }, execFor(parent("cap")))));
  assert.equal(capped.started.length, 4);
  assert.ok(peak <= 3, `peak ${peak}`);
});

test("locks release after failure, abort while waiting, and abort while running", async () => {
  const work = tempDir("nda-lock-");
  writeFileSync(join(work, "a.js"), "a\n");
  const lead = parent("locks");
  const failing = fakeSubagents([new Error("boom")]);
  const failTool = wf.createDelegateTool({
    subagents: failing,
    roleFor: () => "nda-orchestrator",
    cwdFor: () => work,
  });
  await assert.rejects(failTool.execute({ role: "nda-developer", spec: "a", files: ["a.js"] }, execFor(lead)), /nda-developer failed/);
  await failTool.execute({ role: "nda-developer", spec: "a", files: ["a.js"] }, execFor(lead));
  assert.equal(failing.started.length, 2);

  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const blocker = fakeSubagents([], { hang: () => held });
  const waitTool = wf.createDelegateTool({
    subagents: blocker,
    roleFor: () => "nda-orchestrator",
    cwdFor: () => work,
  });
  const first = waitTool.execute({ role: "nda-developer", spec: "hold", files: ["a.js"] }, execFor(lead));
  await new Promise((resolve) => setTimeout(resolve, 20));
  const waiting = new AbortController();
  const second = waitTool.execute({ role: "nda-developer", spec: "wait", files: ["a.js"] }, execFor(lead, { signal: waiting.signal }));
  waiting.abort();
  await assert.rejects(second, /abort/i);
  release();
  await first;
  assert.equal(blocker.started.length, 1);

  const running = new AbortController();
  let hangs = 1;
  const hung = fakeSubagents([], { hang: (spec) => {
    if (!hangs) return undefined;
    hangs -= 1;
    return new Promise((_, reject) => {
      spec.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })), { once: true });
    });
  } });
  const runTool = wf.createDelegateTool({
    subagents: hung,
    roleFor: () => "nda-orchestrator",
    cwdFor: () => work,
  });
  const active = runTool.execute({ role: "nda-developer", spec: "run", files: ["a.js"] }, execFor(lead, { signal: running.signal }));
  await new Promise((resolve) => setTimeout(resolve, 20));
  running.abort();
  await assert.rejects(active);
  await runTool.execute({ role: "nda-developer", spec: "after", files: ["a.js"] }, execFor(lead));
  assert.equal(hung.started.length, 2);
});

test("review budget is per turn and phase, ignores technical retries, and resets", async () => {
  const lead = parent("review");
  const subagents = fakeSubagents([]);
  const tool = wf.createDelegateTool({ subagents, roleFor: () => "nda-orchestrator" });
  const review = (extra, turn = 1) => tool.execute({
    role: "nda-reviewer",
    intent: extra.intent || "Check pagination",
    spec: extra.spec || "AC-01",
    diff: extra.diff || "+page",
    tests: extra.tests || "PASS",
    ...extra,
  }, execFor(lead, { turn }));

  const first = await review({ phase: "code" });
  assert.equal(first.status, "completed");
  const second = await review({ phase: "code", diff: "+page\n+limit" });
  assert.equal(second.status, "completed");
  const blocked = await review({ phase: "code", diff: "+page\n+limit\n+offset" });
  assert.equal(blocked.status, "blocked");
  assert.match(blocked.output, /budget/i);
  assert.match(blocked.output, /PASS/);
  assert.equal(subagents.started.length, 2);

  const repeated = await review({ phase: "spec", intent: "Check spec", spec: "AC-01", diff: "", tests: "" });
  assert.equal(repeated.status, "completed");
  await assert.rejects(review({ phase: "spec", intent: "Check spec", spec: "AC-01", diff: "", tests: "" }), /evidence|repeat/i);

  const nextTurn = await review({ phase: "code" }, 2);
  assert.equal(nextTurn.status, "completed");

  const retrying = fakeSubagents([{ stopReason: "error", output: [] }]);
  const retryTool = wf.createDelegateTool({ subagents: retrying, roleFor: () => "nda-orchestrator" });
  const recovered = await retryTool.execute({
    role: "nda-reviewer", intent: "Retry", spec: "AC-01", diff: "+x", tests: "FAIL", phase: "code",
  }, execFor(parent("retry"), { turn: 1 }));
  assert.equal(recovered.status, "completed");
  assert.equal(recovered.attempts, 2);
  const again = await retryTool.execute({
    role: "nda-reviewer", intent: "Retry 2", spec: "AC-02", diff: "+y", tests: "FAIL", phase: "code",
  }, execFor(parent("retry"), { turn: 1 }));
  assert.equal(again.status, "completed");

  const legacy = await tool.execute({
    role: "nda-reviewer", intent: "Legacy", spec: "AC-01", diff: "+z", tests: "PASS",
  }, execFor(parent("legacy"), { turn: 1 }));
  assert.equal(legacy.status, "completed");
});

test("concurrent review calls share one turn budget", async () => {
  const lead = parent("concurrent-review");
  const subagents = fakeSubagents([], { delayMs: 40 });
  const tool = wf.createDelegateTool({ subagents, roleFor: () => "nda-orchestrator" });
  const call = (intent) => tool.execute({
    role: "nda-reviewer", intent, spec: "AC-01", diff: `+${intent}`, tests: "PASS", phase: "code",
  }, execFor(lead, { turn: 7 }));
  const results = await Promise.allSettled([call("one"), call("two"), call("three")]);
  const fulfilled = results.filter((item) => item.status === "fulfilled").map((item) => item.value);
  assert.equal(fulfilled.filter((item) => item.status === "completed").length, 2);
  assert.ok(fulfilled.some((item) => item.status === "blocked") || results.some((item) => item.status === "rejected"));
  assert.equal(subagents.started.length, 2);
});
