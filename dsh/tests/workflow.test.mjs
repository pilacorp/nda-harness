import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { stagedPackage } from "./helpers/host.mjs";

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

function fakeSubagents(results) {
  const started = [];
  return {
    started,
    getProvider: (name) => (name === "spawn" ? { name, continuable: true, inheritsParentContext: false, capabilities: { depthLimit: true } } : undefined),
    resolveMaxDepth: () => 1,
    async startActivation(spec) {
      started.push(spec);
      const next = results.shift() || { stopReason: "completed", output: [{ type: "text", text: "ok" }] };
      if (next instanceof Error) throw next;
      return { childId: spec.childId, result: Promise.resolve(next), dispose: async () => {} };
    },
  };
}
const run = (subagents, role, args) => wf.delegate({ subagents, parent: {}, role, args: { role, ...args }, signal: new AbortController().signal });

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
  assert.match(assets.templates["plan.md"], /write sequentially/);
  assert.match(assets.roles["nda-orchestrator"].body, /Write sequentially/);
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
  assert.ok(readFileSync(join(skill("nda-develop").dir, "templates/spec.md"), "utf8").includes("AC-01"));
  assert.match(wf.roleInstructions(assets, "nda-orchestrator", { delegation: false }), /subagents are unavailable/);
  const index = readFileSync(join(pkg.dir, "index.mjs"), "utf8");
  assert.doesNotMatch(index, /agent\/turn-stopping/);
});
