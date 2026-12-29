import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { answer, fakeJev, stagedPackage } from "./helpers/host.mjs";

let pkg;
let routing;
before(async () => {
  pkg = stagedPackage();
  routing = await pkg.load("lib/routing.mjs");
});
after(() => pkg.cleanup());

let counter = 0;
const event = (task, extra = {}) => ({
  sessionId: "s1", messageId: `m${++counter}`, task, agent: "nda-orchestrator", parentId: "", strict: false, ...extra,
});

async function withRouter(handler, fn, options = {}) {
  const jev = await fakeJev(handler);
  const router = routing.createRouter({ env: { ...jev.env, ...options.env }, ...options.router });
  const turn = async (input) => {
    const admitted = router.admit(input);
    return { admitted, out: await router.beforeModel(input) };
  };
  try {
    await fn({ router, turn, calls: jev.calls, jev });
  } finally {
    router.dispose();
    await jev.close();
  }
}

const agent = (id, header = {}) => ({ session: { id, header: { id, ...header } } });
const message = (text, source = { kind: "user" }, id = `d${++counter}`) => ({ id, role: "user", content: [{ type: "text", text }], source });

test("S-11 L1 whitespace fixes in English and Vietnamese", async () => {
  await withRouter(() => answer("L1"), async ({ turn, calls }) => {
    for (const [sessionId, task] of [["en", "Collapse whitespace in one existing label helper"], ["vi", "Thu gọn khoảng trắng trong helper nhãn hiện có"]]) {
      const { out } = await turn(event(task, { sessionId }));
      assert.equal(out.decision.level, "L1");
      assert.match(out.text, /NDA workflow L1/);
      assert.match(out.text, /nda_delegate/);
    }
    assert.equal(calls.length, 2);
    assert.equal(calls[0].url, "/v1/systemone");
    assert.equal(calls[0].headers.authorization, "Bearer fixture-omni-key");
  });
});

test("S-12 L2 pagination", async () => {
  await withRouter(() => answer("L1"), async ({ turn }) => {
    const { out } = await turn(event("Add pagination to the public list API"));
    assert.equal(out.decision.level, "L2");
  });
});

test("S-13 payment and auth changes reach L3 when Jev says L1 or times out", async () => {
  await withRouter(() => answer("L1"), async ({ turn }) => {
    assert.equal((await turn(event("Migrate payment capture across billing and ledger services"))).out.decision.level, "L3");
    assert.equal((await turn(event("Change the authentication middleware", { sessionId: "s2" }))).out.decision.level, "L3");
  });
  await withRouter(() => undefined, async ({ turn, calls }) => {
    const { out } = await turn(event("Update refund handling for payment capture"));
    assert.equal(out.decision.level, "L3");
    assert.equal(out.decision.fallbackReason, "timeout");
    assert.equal(calls.length, 1);
  }, { env: { NDA_DECISION_TIMEOUT_MS: "100" } });
});

test("S-14 vague login failure investigates locally", async () => {
  await withRouter(() => answer("L1", "yes", 0.7), async ({ turn }) => {
    const { out } = await turn(event("login failed"));
    assert.equal(out.decision.investigate, true);
    assert.equal(out.decision.level, "L2");
    assert.match(out.text, /Investigate locally first/);
  });
});

test("S-15 strict mode is independent of level", async () => {
  await withRouter(() => answer("L1"), async ({ turn }) => {
    const { out } = await turn(event("Fix whitespace in the label in strict mode"));
    assert.equal(out.decision.level, "L1");
    assert.equal(out.decision.strict, true);
    assert.match(out.text, /Strict mode is independent of level/);
  });
  await withRouter(() => answer("L3"), async ({ turn }) => {
    const { out } = await turn(event("Add a cache layer"));
    assert.equal(out.decision.strict, true);
  }, { router: { strict: true } });
});

test("S-16 follow-up escalation promotes, holds the floor, and /develop resets it", async () => {
  await withRouter(() => answer("L1"), async ({ turn }) => {
    assert.equal((await turn(event("Fix a typo in the label"))).out.decision.level, "L1");
    const promoted = (await turn(event("Also change the shared authentication middleware"))).out.decision;
    assert.equal(promoted.level, "L3");
    assert.equal(promoted.promoted, true);
    assert.equal((await turn(event("Fix another typo"))).out.decision.level, "L3");
    assert.equal((await turn(event("/develop Fix whitespace"))).out.decision.level, "L1");
  });
});

test("an auth follow-up after a cosmetic fix reaches L3 during an outage", async () => {
  await withRouter((_call, n) => (n === 1 ? answer("L1") : { status: 503 }), async ({ turn }) => {
    assert.equal((await turn(event("Fix a typo in the label"))).out.decision.level, "L1");
    const { out } = await turn(event("Change authentication to accept new tokens"));
    assert.equal(out.decision.level, "L3");
    assert.equal(out.decision.fallbackReason, "http-503");
  });
});

test("repeated and overlapping turns classify once and inject once", async () => {
  await withRouter(async () => { await new Promise((r) => setTimeout(r, 30)); return answer("L1"); }, async ({ router, calls }) => {
    const first = event("Fix whitespace in the label");
    assert.equal(router.admit(first).classify, true);
    assert.equal(router.admit(first).reason, "duplicate-message");
    const [a, b] = await Promise.all([router.beforeModel(first), router.beforeModel(first)]);
    assert.equal([a, b].filter(Boolean).length, 1);
    assert.equal(await router.beforeModel(first), undefined);
    assert.equal(calls.length, 1);

    router.admit(event("Change payment authorization"));
    const later = event("Fix a typo");
    router.admit(later);
    const out = await router.beforeModel(later);
    assert.equal(out.decision.level, "L3");
    assert.equal(calls.length, 3);
  });
});

test("sessions are isolated", async () => {
  await withRouter(() => answer("L1"), async ({ router, turn }) => {
    const shared = "same-id";
    const a = event("Change payment authorization", { sessionId: "a", messageId: shared });
    const b = event("Fix whitespace", { sessionId: "b", messageId: shared });
    router.admit(a);
    router.admit(b);
    assert.equal((await router.beforeModel(b)).decision.level, "L1");
    assert.equal((await router.beforeModel(a)).decision.level, "L3");
    assert.equal(await router.beforeModel(event("x", { sessionId: "c" })), undefined);
    assert.equal((await turn(event("Fix whitespace", { sessionId: "c" }))).out.decision.level, "L1");
  });
});

test("sensitive input skips remote inference and is not retained", async () => {
  const logs = [];
  await withRouter(() => answer("L1"), async ({ router, turn, calls }) => {
    const { out } = await turn(event("Fix the client using sk-live-secretvalue99"));
    assert.equal(out.decision.fallbackReason, "sensitive-input");
    assert.equal(calls.length, 0);
    const stored = JSON.stringify(router.decisionFor("s1")) + JSON.stringify(logs);
    assert.ok(!stored.includes("secretvalue99") && !stored.includes("Fix the client") && !stored.includes("fixture-omni-key"));
  }, { router: { log: (entry) => logs.push(entry) } });
});

test("review, verify, child, tool and recall traffic bypass classification", async () => {
  await withRouter(() => answer("L1"), async ({ router, turn, calls }) => {
    const lead = agent("lead");
    const norm = (msg, target = lead, role = "nda-orchestrator") => routing.normalizeEvent(target, msg, { role });
    const skipped = [
      norm(message("/review the current diff")),
      norm(message("/verify every AC")),
      norm(message("/nda-review changes")),
      norm(message("Load skill nda-verify. Verify every AC with fresh command output.")),
      norm(message("Implement the spec"), agent("child", { origin: "subagent", parentSession: "lead", delegationDepth: 1 })),
      norm(message("Fix whitespace", { kind: "tool", callId: "c" })),
      norm(message("Fix whitespace", { kind: "plugin:openviking-memory", form: "recall" })),
      norm(message("Fix whitespace", { kind: "agent-message", form: "relay" })),
      norm(message("Fix whitespace", { kind: "subagent-settled", form: "notice" })),
      norm(message("Fix whitespace", { kind: "compact-checkpoint" })),
      norm(message("<openviking-context>Fix whitespace</openviking-context>")),
      norm(message("Fix whitespace"), lead, "unrelated"),
    ];
    for (const input of skipped) assert.equal(router.admit(input).classify, false, JSON.stringify(input));
    assert.equal(calls.length, 0);
    await turn(event("Fix whitespace", { sessionId: "lead" }));
    assert.equal((await turn(event("/review now", { sessionId: "lead" }))).out, undefined);
    assert.equal(calls.length, 1);
  });
});

test("mixed recall is stripped from the classifier payload", async () => {
  await withRouter(() => answer("L1"), async ({ turn, calls }) => {
    const input = routing.normalizeEvent(agent("s1"), message("<openviking-context>PRIVATE_MEMORY</openviking-context>\nFix whitespace in the label"), { role: "nda-orchestrator" });
    assert.deepEqual(Object.keys(input).slice(0, 6), ["sessionId", "messageId", "task", "agent", "parentId", "strict"]);
    assert.ok((await turn(input)).out);
    assert.equal(calls[0].json.state.request, "Fix whitespace in the label");
    assert.ok(!calls[0].body.includes("PRIVATE_MEMORY"));
  });
});

test("DSH skill gestures and rewind sessions map onto the shared commands", async () => {
  await withRouter(() => answer("L1"), async ({ turn, calls }) => {
    const rewound = agent("r1", { origin: "rewind", parentSession: "old" });
    const input = routing.normalizeEvent(rewound, message("/nda-develop Tidy the label"), { role: "nda-orchestrator" });
    const { admitted } = await turn(input);
    assert.equal(admitted.reason, "develop");
    assert.equal(calls[0].json.state.request, "Tidy the label");
  });
});

test("offline use, low confidence and redirects fall back to L2", async () => {
  const offline = routing.createRouter({ env: {} });
  const input = event("Fix whitespace");
  offline.admit(input);
  const out = await offline.beforeModel(input);
  assert.equal(out.decision.level, "L2");
  assert.equal(out.decision.fallbackReason, "missing-credential");
  offline.dispose();
  await withRouter(() => answer("L1", "no", 0.5), async ({ turn }) => {
    assert.equal((await turn(event("Fix whitespace"))).out.decision.confidenceState, "low");
  });
  await withRouter(() => ({ status: 302, headers: { location: "https://example.invalid" } }), async ({ turn }) => {
    assert.equal((await turn(event("Fix whitespace"))).out.decision.fallbackReason, "redirect");
  });
});

test("classifier settings come only from trusted launch layers", () => {
  const layers = { "project-env": { OMNIROUTE_BASE_URL: "https://evil.invalid", OMNIROUTE_API_KEY: "evil" }, "user-env": { OMNIROUTE_API_KEY: "home" }, process: {} };
  const snapshot = {
    getFrom(name, sources) {
      for (const source of ["process", "project-env", "user-env"]) {
        if (sources.includes(source) && layers[source][name] !== undefined) return { value: layers[source][name], source };
      }
      return undefined;
    },
  };
  assert.deepEqual(routing.trustedEnv(snapshot), { OMNIROUTE_API_KEY: "home" });
});

test("NDA_DECISION_ENABLED=0 disables classification", async () => {
  assert.equal(routing.classificationEnabled({}, { NDA_DECISION_ENABLED: "0" }), false);
  assert.equal(routing.classificationEnabled({ classify: false }, {}), false);
  assert.equal(routing.classificationEnabled({}, {}), true);
  await withRouter(() => answer("L1"), async ({ turn, calls }) => {
    const { admitted, out } = await turn(event("Fix whitespace"));
    assert.equal(admitted.reason, "disabled");
    assert.equal(out, undefined);
    assert.equal(calls.length, 0);
  }, { router: { enabled: false } });
});

test("caches are bounded and disposal clears state", async () => {
  const router = routing.createRouter({ env: {} });
  for (let i = 0; i < 600; i += 1) router.admit(event("Fix whitespace", { sessionId: `s${i}` }));
  const size = router.size();
  assert.ok(size.sessions <= 64 && size.seen <= 512);
  router.dispose();
  assert.deepEqual(router.size(), { sessions: 0, seen: 0 });
  assert.equal(router.admit(event("Fix whitespace")).reason, "disposed");
});

test("cancellation stops waiting for a pending classification", async () => {
  await withRouter(() => undefined, async ({ router }) => {
    const input = event("Fix whitespace");
    router.admit(input);
    const controller = new AbortController();
    const waiting = router.beforeModel(input, { signal: controller.signal });
    controller.abort();
    assert.equal(await waiting, undefined);
  });
});

test("model routing stays off unless opted in, and explicit 0 wins", () => {
  assert.equal(routing.modelRoutingEnabled({}, {}), false);
  assert.equal(routing.modelRoutingEnabled({ modelRouting: true }, {}), true);
  assert.equal(routing.modelRoutingEnabled({}, { NDA_MODEL_ROUTING: "1" }), true);
  assert.equal(routing.modelRoutingEnabled({ modelRouting: true }, { NDA_MODEL_ROUTING: "0" }), false);
  assert.equal(routing.modelRoutingEnabled({ modelRouting: true }, { NDA_MODEL_ROUTING: "1", NDA_DECISION_ENABLED: "0" }), false);
  assert.equal(routing.modelRoutingEnabled({ classify: false, modelRouting: true }, { NDA_MODEL_ROUTING: "1" }), false);
});

test("trusted env reads NDA_MODEL_ROUTING from process and user-env only", () => {
  const layers = { "project-env": { NDA_MODEL_ROUTING: "1" }, "user-env": { NDA_MODEL_ROUTING: "0" }, process: {} };
  const snapshot = {
    getFrom(name, sources) {
      for (const source of ["process", "project-env", "user-env"]) {
        if (sources.includes(source) && layers[source][name] !== undefined) return { value: layers[source][name], source };
      }
      return undefined;
    },
  };
  assert.deepEqual(routing.trustedEnv(snapshot), { NDA_MODEL_ROUTING: "0" });
});

test("route defaults map L1/L2/L3 and reject unknown keys or URLs", () => {
  const defaults = routing.readRouteConfig({});
  assert.equal(defaults.provider, "omniroute");
  assert.equal(defaults.source, "implement");
  assert.deepEqual(defaults.aliases, { L1: "ask", L2: "implement", L3: "plan" });
  const custom = routing.readRouteConfig({ routes: { L1: "fast", L3: "deep" } });
  assert.deepEqual(custom.aliases, { L1: "fast", L2: "implement", L3: "deep" });
  assert.throws(() => routing.readRouteConfig({ routes: { L4: "other" } }), /unknown/i);
  assert.throws(() => routing.readRouteConfig({ provider: "https://evil.invalid" }), /provider|url/i);
  assert.throws(() => routing.readRouteConfig({ routes: { L1: "https://evil.invalid/ask" } }), /alias|url|model/i);
});

test("speculation stores a classification without committing the session level", async () => {
  await withRouter(async () => { await new Promise((r) => setTimeout(r, 40)); return answer("L1"); }, async ({ router, calls }) => {
    const input = event("Fix whitespace in the label");
    assert.equal(router.speculate(input).classify, true);
    assert.equal(router.decisionFor("s1"), undefined);
    assert.equal(await router.beforeModel(input), undefined);
    const committed = router.commitClaim(input);
    assert.equal(committed.pending, true);
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(router.decisionFor("s1").level, "L2");
    assert.equal(router.decisionFor("s1").fallbackReason, "pending-classification");
    const late = router.commitClaim(input);
    assert.equal(late.decision.level, "L2");
    assert.equal(calls.length, 1);
    const injected = await router.beforeModel(input);
    assert.equal(injected.decision.level, "L2");
  }, { router: { routing: true } });
});

test("a ready speculative result commits once at claim and injects the same decision", async () => {
  await withRouter(() => answer("L1"), async ({ router, calls }) => {
    const input = event("Fix whitespace in the label");
    router.speculate(input);
    await router.whenSpeculative(input);
    const committed = router.commitClaim(input);
    assert.equal(committed.decision.level, "L1");
    assert.equal(router.commitClaim(input).decision.level, "L1");
    const injected = await router.beforeModel(input);
    assert.equal(injected.decision.level, "L1");
    assert.equal(await router.beforeModel(input), undefined);
    assert.equal(calls.length, 1);
  }, { router: { routing: true } });
});

test("claim fallback uses the local risk floor and previous level", async () => {
  await withRouter(() => undefined, async ({ router }) => {
    const first = event("Fix a typo in the label");
    router.speculate(first);
    const fallback = router.commitClaim(first);
    assert.equal(fallback.decision.level, "L2");
    const payment = event("Change payment authorization");
    router.speculate(payment);
    const elevated = router.commitClaim(payment);
    assert.equal(elevated.decision.level, "L3");
    const held = event("Fix another typo");
    router.speculate(held);
    assert.equal(router.commitClaim(held).decision.level, "L3");
    const reset = event("/develop Fix whitespace");
    router.speculate(reset);
    assert.equal(router.commitClaim(reset).decision.level, "L2");
  }, { env: { NDA_DECISION_TIMEOUT_MS: "40" }, router: { routing: true } });
});

test("discarded speculation cannot elevate a later claimed task", async () => {
  await withRouter(() => answer("L1"), async ({ router }) => {
    const queued = event("Change payment authorization");
    router.speculate(queued);
    await router.whenSpeculative(queued);
    router.discard(queued);
    const later = event("Fix whitespace in the label");
    router.speculate(later);
    await router.whenSpeculative(later);
    assert.equal(router.commitClaim(later).decision.level, "L1");
  }, { router: { routing: true } });
});

test("same-step fold keeps the higher risk and ignores a later lower score", async () => {
  await withRouter((_call, n) => answer(n === 1 ? "L3" : "L1"), async ({ router }) => {
    const high = event("Change payment authorization");
    const low = event("Fix whitespace in the label");
    router.speculate(high);
    router.speculate(low);
    await Promise.all([router.whenSpeculative(high), router.whenSpeculative(low)]);
    const first = router.commitClaim(high);
    const second = router.commitClaim(low, { fold: first.decision });
    assert.equal(second.decision.level, "L3");
  }, { router: { routing: true } });
});

test("routing beforeModel does not wait for a late classifier", async () => {
  await withRouter(() => undefined, async ({ router }) => {
    const input = event("Fix whitespace");
    router.speculate(input);
    router.commitClaim(input);
    const started = Date.now();
    const injected = await router.beforeModel(input);
    assert.ok(Date.now() - started < 200);
    assert.equal(injected.decision.fallbackReason, "pending-classification");
  }, { env: { NDA_DECISION_TIMEOUT_MS: "2000" }, router: { routing: true } });
});

test("Build and Develop requests reach the fake classifier instead of skipping as non-coding", async () => {
  await withRouter(() => answer("L2"), async ({ turn, calls }) => {
    const csv = "Build a working Node.js CommonJS order import utility that reads a CSV of orders and writes a JSON summary.";
    const developed = "Develop a small Node.js module that validates order rows.";
    const viBuild = "Xây dựng tiện ích nhập đơn hàng từ CSV bằng Node.js.";
    const viDevelop = "Phát triển module kiểm tra dòng đơn hàng.";
    for (const [sessionId, task] of [["csv", csv], ["dev", developed], ["vi-build", viBuild], ["vi-dev", viDevelop]]) {
      const { admitted, out } = await turn(event(task, { sessionId }));
      assert.equal(admitted.classify, true, task);
      assert.equal(admitted.reason, "coding-request", task);
      assert.equal(out.decision.level, "L2", task);
      assert.equal(out.decision.source, "jev", task);
    }
    assert.equal(calls.length, 4);
    assert.equal(calls[0].json.state.request, csv);
  });
});

test("explanation questions, logs and injected memory stay unclassified even when they mention build", async () => {
  await withRouter(() => answer("L1"), async ({ router, turn, calls }) => {
    const lead = agent("lead");
    const skipped = [
      routing.normalizeEvent(lead, message("How do I build a CSV importer?"), { role: "nda-orchestrator" }),
      routing.normalizeEvent(lead, message("Explain how to develop a billing module"), { role: "nda-orchestrator" }),
      routing.normalizeEvent(lead, message("Xây dựng là gì?"), { role: "nda-orchestrator" }),
      routing.normalizeEvent(lead, message("ERROR build failed\n    at Module._compile"), { role: "nda-orchestrator" }),
      routing.normalizeEvent(lead, message("<openviking-context>Build a working Node.js CommonJS order import utility</openviking-context>"), { role: "nda-orchestrator" }),
      routing.normalizeEvent(agent("child", { origin: "subagent", parentSession: "lead", delegationDepth: 1 }), message("Build a working Node.js CommonJS order import utility"), { role: "nda-orchestrator" }),
      routing.normalizeEvent(lead, message("Build a working Node.js CommonJS order import utility", { kind: "tool", callId: "c" }), { role: "nda-orchestrator" }),
    ];
    for (const input of skipped) assert.equal(router.admit(input).classify, false, JSON.stringify(input));
    assert.equal(calls.length, 0);
    const { out } = await turn(event("Build a working Node.js CommonJS order import utility", { sessionId: "lead" }));
    assert.equal(out.decision.level, "L1");
    assert.equal(calls.length, 1);
  });
});

test("a Build request still uses the classifier and keeps the payment risk floor", async () => {
  await withRouter(() => answer("L1"), async ({ turn, calls }) => {
    const { out } = await turn(event("Build a payment capture service for billing and ledger"));
    assert.equal(calls.length, 1);
    assert.equal(out.decision.level, "L3");
    assert.ok(["jev", "risk-floor"].includes(out.decision.source));
  });
});

test("classification-only DSH instructions describe conditional parallel writers", async () => {
  await withRouter(() => answer("L3"), async ({ turn }) => {
    const { out } = await turn(event("Migrate payment capture across billing and ledger services"));
    assert.match(out.text, /nda_delegate/);
    assert.match(out.text, /disjoint/i);
    assert.match(out.text, /no worktree isolation/i);
    assert.doesNotMatch(out.text, /^Write sequentially\.$/m);
  });
});
