import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { pathToFileURL } from "node:url";

const PLUGIN_ROOT = new URL("../plugins/nda-decision/", import.meta.url);

async function load(rel) {
  return import(new URL(rel, PLUGIN_ROOT).href);
}

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve(`http://127.0.0.1:${port}`);
    });
  });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

async function withFakeJev(handler, fn) {
  const calls = [];
  const server = createServer(async (req, res) => {
    const body = await readBody(req);
    const record = {
      method: req.method,
      url: req.url,
      headers: req.headers,
      body,
    };
    calls.push(record);
    await handler(req, res, record, calls);
  });
  const base = await listen(server);
  try {
    return await fn({ base, calls });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function json(res, status, payload, headers = {}) {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(payload));
}

function validAnswer(level = "L1", clarify = "no", confidence = 0.93) {
  return {
    answers: {
      level: { choice: level, confidence },
      clarify: { choice: clarify, confidence: 0.91 },
    },
  };
}

const LOOPBACK_ENV = {
  OMNIROUTE_API_KEY: "fixture-omni-key",
  NDA_DECISION_ALLOW_LOOPBACK: "1",
  NDA_DECISION_TIMEOUT_MS: "800",
  NDA_DECISION_MIN_CONFIDENCE: "0.80",
  NDA_DECISION_MODEL: "openrouter/typesafe/jev-1.16",
};

describe("selection and routing", async () => {
  const { shouldClassify, extractTask } = await load("lib/select.mjs");

  test("classifies /develop and the plain prompt fallback", () => {
    assert.equal(
      shouldClassify({
        promptText: "/develop Collapse whitespace in one existing label helper",
        agent: "nda-orchestrator",
      }).classify,
      true,
    );
    assert.equal(
      shouldClassify({
        promptText:
          "Load skill nda-develop. Develop: Collapse whitespace in one existing label helper",
        agent: "nda-orchestrator",
      }).classify,
      true,
    );
    assert.equal(
      shouldClassify({
        promptText: "Collapse whitespace in one existing label helper",
        agent: "nda-orchestrator",
      }).classify,
      true,
    );
  });

  test("extracts the user task from commands and plain prompts", () => {
    assert.equal(
      extractTask("/develop Collapse whitespace in one existing label helper"),
      "Collapse whitespace in one existing label helper",
    );
    assert.equal(
      extractTask(
        "Load skill `nda-develop`. Develop: Thu gọn khoảng trắng trong helper nhãn",
      ),
      "Thu gọn khoảng trắng trong helper nhãn",
    );
  });

  test("skips review, verify, questions, child sessions, and other agents", () => {
    const skipped = [
      { promptText: "Thanks", agent: "nda-orchestrator" },
      { promptText: "/review the current diff", agent: "nda-orchestrator" },
      {
        promptText:
          "Load skill nda-review. Review the current intent, spec, diff, and test results.",
        agent: "nda-orchestrator",
      },
      { promptText: "/verify every AC", agent: "nda-orchestrator" },
      {
        promptText: "What does normalize_label do?",
        agent: "nda-orchestrator",
      },
      {
        promptText: "Hàm normalize_label làm gì?",
        agent: "nda-orchestrator",
      },
      {
        promptText: "Collapse whitespace in one existing label helper",
        agent: "nda-reviewer",
      },
      {
        promptText: "Collapse whitespace in one existing label helper",
        agent: "nda-orchestrator",
        parentID: "ses_parent",
      },
      {
        promptText: "Collapse whitespace in one existing label helper",
        agent: "nda-orchestrator",
        kind: "compaction",
      },
      {
        promptText: "<openviking-context>remembered note</openviking-context>",
        agent: "nda-orchestrator",
      },
      {
        promptText: "tool result: ok",
        agent: "nda-orchestrator",
        source: "tool",
      },
    ];
    for (const input of skipped) {
      assert.equal(shouldClassify(input).classify, false, JSON.stringify(input));
    }
  });

  test("classifies a new task in the same session and skips a duplicate message id", () => {
    const seen = new Set();
    const first = shouldClassify({
      promptText: "Collapse whitespace in one existing label helper",
      agent: "nda-orchestrator",
      sessionID: "ses_1",
      messageID: "msg_1",
      seen,
    });
    assert.equal(first.classify, true);
    seen.add("ses_1:msg_1");
    const duplicate = shouldClassify({
      promptText: "Collapse whitespace in one existing label helper",
      agent: "nda-orchestrator",
      sessionID: "ses_1",
      messageID: "msg_1",
      seen,
    });
    assert.equal(duplicate.classify, false);
    const next = shouldClassify({
      promptText: "Add pagination to the public list API",
      agent: "nda-orchestrator",
      sessionID: "ses_1",
      messageID: "msg_2",
      seen,
    });
    assert.equal(next.classify, true);
  });
});

describe("deterministic risk floor", async () => {
  const { riskFloor } = await load("lib/risk.mjs");

  test("whitespace fixes in English and Vietnamese stay L1", () => {
    assert.equal(
      riskFloor("Collapse whitespace in one existing label helper").level,
      "L1",
    );
    assert.equal(
      riskFloor("Thu gọn khoảng trắng trong helper nhãn hiện có").level,
      "L1",
    );
    assert.equal(
      riskFloor("Fix whitespace in the login form label").level,
      "L1",
    );
  });

  test("auth changes stay high-risk even when mentioning a label", () => {
    assert.equal(riskFloor("Change authentication to bypass checks for a label").level, "L3");
    assert.equal(riskFloor("Sửa lỗi đăng nhập giúp tôi.").investigate, true);
  });

  test("API pagination is at least L2", () => {
    const floor = riskFloor("Add pagination to the public list API");
    assert.ok(["L2", "L3"].includes(floor.level));
    assert.notEqual(floor.level, "L1");
  });

  test("payment migration and one-line privilege expansion require L3", () => {
    assert.equal(
      riskFloor(
        "Migrate payment capture across billing and ledger services",
      ).level,
      "L3",
    );
    assert.equal(
      riskFloor("Grant the support role access to refund endpoints").level,
      "L3",
    );
    assert.equal(
      riskFloor("Mở quyền admin cho role support trên API hoàn tiền").level,
      "L3",
    );
    assert.equal(
      riskFloor("Phá vỡ hợp đồng public của API thanh toán").level,
      "L3",
    );
  });

  test("vague login failure asks for investigation rather than a silent L1", () => {
    const floor = riskFloor("login failed");
    assert.equal(floor.investigate, true);
  });
});

describe("Jev System One client", async () => {
  const { classifyWithJev, normalizeSystemOneUrl } = await load("lib/jev.mjs");

  test("normalizes a gateway base with or without /v1", () => {
    assert.equal(
      normalizeSystemOneUrl("https://omniroute.ndachain.vn"),
      "https://omniroute.ndachain.vn/v1/systemone",
    );
    assert.equal(
      normalizeSystemOneUrl("https://omniroute.ndachain.vn/v1"),
      "https://omniroute.ndachain.vn/v1/systemone",
    );
    assert.equal(
      normalizeSystemOneUrl("https://omniroute.ndachain.vn/v1/"),
      "https://omniroute.ndachain.vn/v1/systemone",
    );
  });

  test("posts a sanitized typed request with Bearer auth and no transcript", async () => {
    await withFakeJev(
      async (_req, res) => json(res, 200, validAnswer("L1")),
      async ({ base, calls }) => {
        const result = await classifyWithJev({
          request:
            "Collapse whitespace in one existing label helper\nBearer fixture-omni-key",
          env: { ...LOOPBACK_ENV, OMNIROUTE_BASE_URL: `${base}/v1` },
        });
        assert.equal(result.ok, true);
        assert.equal(result.level, "L1");
        assert.equal(result.confidence, 0.93);
        assert.equal(calls.length, 1);
        assert.equal(calls[0].method, "POST");
        assert.equal(calls[0].url, "/v1/systemone");
        assert.equal(calls[0].headers.authorization, "Bearer fixture-omni-key");
        const payload = JSON.parse(calls[0].body);
        assert.equal(payload.model, "openrouter/typesafe/jev-1.16");
        assert.equal(typeof payload.state.request, "string");
        assert.equal(payload.state.request.includes("fixture-omni-key"), false);
        assert.equal(payload.questions.level.type, "choice");
        assert.equal(payload.questions.clarify.type, "choice");
        assert.equal("transcript" in payload, false);
        assert.equal("messages" in payload, false);
      },
    );
  });

  test("rejects redirects, non-loopback HTTP, missing keys, and invalid answers", async () => {
    await withFakeJev(
      async (_req, res) => {
        res.writeHead(302, { location: "https://example.invalid/steal" });
        res.end();
      },
      async ({ base }) => {
        const redirected = await classifyWithJev({
          request: "Collapse whitespace in one existing label helper",
          env: { ...LOOPBACK_ENV, OMNIROUTE_BASE_URL: base },
        });
        assert.equal(redirected.ok, false);
        assert.equal(redirected.reason, "redirect");
      },
    );

    const insecure = await classifyWithJev({
      request: "Collapse whitespace in one existing label helper",
      env: {
        ...LOOPBACK_ENV,
        OMNIROUTE_BASE_URL: "http://omniroute.example.invalid/v1",
        NDA_DECISION_ALLOW_LOOPBACK: "0",
      },
    });
    assert.equal(insecure.ok, false);
    assert.equal(insecure.reason, "insecure-endpoint");

    const missing = await classifyWithJev({
      request: "Collapse whitespace in one existing label helper",
      env: {
        OMNIROUTE_BASE_URL: "https://omniroute.example.invalid/v1",
        NDA_DECISION_ALLOW_LOOPBACK: "0",
      },
    });
    assert.equal(missing.ok, false);
    assert.equal(missing.reason, "missing-credential");
    assert.equal(missing.confidence, undefined);

    await withFakeJev(
      async (_req, res) => json(res, 200, { answers: { level: { choice: "L9" } } }),
      async ({ base }) => {
        const invalid = await classifyWithJev({
          request: "Collapse whitespace in one existing label helper",
          env: { ...LOOPBACK_ENV, OMNIROUTE_BASE_URL: base },
        });
        assert.equal(invalid.ok, false);
        assert.equal(invalid.reason, "invalid-answer");
      },
    );
  });

  test("maps 401/429/500 and timeout without retrying", async () => {
    for (const status of [401, 429, 500]) {
      await withFakeJev(
        async (_req, res) => json(res, status, { error: "nope" }),
        async ({ base, calls }) => {
          const result = await classifyWithJev({
            request: "Collapse whitespace in one existing label helper",
            env: { ...LOOPBACK_ENV, OMNIROUTE_BASE_URL: base },
          });
          assert.equal(result.ok, false);
          assert.equal(calls.length, 1);
        },
      );
    }

    await withFakeJev(
      async (_req, res) => {
        await new Promise((resolve) => setTimeout(resolve, 400));
        json(res, 200, validAnswer("L1"));
      },
      async ({ base, calls }) => {
        const result = await classifyWithJev({
          request: "Collapse whitespace in one existing label helper",
          env: {
            ...LOOPBACK_ENV,
            OMNIROUTE_BASE_URL: base,
            NDA_DECISION_TIMEOUT_MS: "50",
          },
        });
        assert.equal(result.ok, false);
        assert.equal(result.reason, "timeout");
        assert.equal(calls.length, 1);
      },
    );
  });

  test("skips remote inference for sensitive input and never logs secrets", async () => {
    const logs = [];
    await withFakeJev(
      async (_req, res) => json(res, 200, validAnswer("L1")),
      async ({ base, calls }) => {
        const result = await classifyWithJev({
          request: "Rotate the production API key sk-live-secretvalue99",
          env: { ...LOOPBACK_ENV, OMNIROUTE_BASE_URL: base },
          log: (entry) => logs.push(entry),
        });
        assert.equal(result.ok, false);
        assert.equal(result.reason, "sensitive-input");
        assert.equal(calls.length, 0);
        const dumped = JSON.stringify(logs);
        assert.equal(dumped.includes("sk-live-secretvalue99"), false);
        assert.equal(dumped.includes("fixture-omni-key"), false);
      },
    );
  });
});

describe("policy, workflow, and plugin hooks", async () => {
  const { decide } = await load("lib/policy.mjs");
  const { workflowInstructions } = await load("lib/workflow.mjs");
  const plugin = (await load("index.mjs")).default;

  test("falls back to L2 on classifier failure, then applies the risk floor", () => {
    const failed = decide({
      task: "Add pagination to the public list API",
      classification: { ok: false, reason: "timeout" },
    });
    assert.equal(failed.level, "L2");
    assert.equal(failed.source, "fallback");

    const floored = decide({
      task: "Grant the support role access to refund endpoints",
      classification: { ok: true, level: "L1", clarify: "no", confidence: 0.99 },
    });
    assert.equal(floored.level, "L3");
    assert.equal(floored.source, "risk-floor");
  });

  test("low confidence falls back and unavailable confidence is distinct", () => {
    const low = decide({
      task: "Add pagination to the public list API",
      classification: { ok: true, level: "L1", clarify: "no", confidence: 0.4 },
    });
    assert.equal(low.level, "L2");
    assert.equal(low.confidenceState, "low");

    const missing = decide({
      task: "Add pagination to the public list API",
      classification: { ok: false, reason: "missing-credential" },
    });
    assert.equal(missing.confidenceState, "unavailable");
  });

  test("pilot cases select the expected levels", () => {
    const l1 = decide({
      task: "Collapse whitespace in one existing label helper",
      classification: { ok: true, level: "L1", clarify: "no", confidence: 0.95 },
    });
    assert.equal(l1.level, "L1");

    const vi = decide({
      task: "Thu gọn khoảng trắng trong helper nhãn hiện có",
      classification: { ok: true, level: "L1", clarify: "no", confidence: 0.95 },
    });
    assert.equal(vi.level, "L1");

    const pagination = decide({
      task: "Add pagination to the public list API",
      classification: { ok: true, level: "L2", clarify: "no", confidence: 0.9 },
    });
    assert.equal(pagination.level, "L2");

    const payment = decide({
      task: "Migrate payment capture across billing and ledger services",
      classification: { ok: true, level: "L1", clarify: "no", confidence: 0.99 },
    });
    assert.equal(payment.level, "L3");

    const privilege = decide({
      task: "Grant the support role access to refund endpoints",
      classification: { ok: true, level: "L1", clarify: "no", confidence: 0.99 },
    });
    assert.equal(privilege.level, "L3");

    const vague = decide({
      task: "login failed",
      classification: { ok: true, level: "L1", clarify: "yes", confidence: 0.7 },
    });
    assert.equal(vague.investigate, true);
    assert.equal(vague.clarify, true);
  });

  test("scope expansion can promote without lowering a known floor", () => {
    const promoted = decide({
      task: "Also change the shared authentication middleware",
      previousLevel: "L1",
      classification: { ok: true, level: "L1", clarify: "no", confidence: 0.99 },
    });
    assert.equal(promoted.level, "L3");
    assert.equal(promoted.promoted, true);

    const held = decide({
      task: "Collapse whitespace in one existing label helper",
      previousLevel: "L3",
      classification: { ok: true, level: "L1", clarify: "no", confidence: 0.99 },
    });
    assert.equal(held.level, "L3");
  });

  test("workflow instructions come from local constants and keep strict mode independent", () => {
    const l1 = workflowInstructions({
      level: "L1",
      clarify: false,
      investigate: false,
      strict: false,
    });
    assert.match(l1, /L1/);
    assert.match(l1, /inline intent/i);
    assert.match(l1, /failing assertion|test first/i);
    assert.doesNotMatch(l1, /nda-spec-author/);
    assert.doesNotMatch(l1, /generated prose from jev/i);

    const l3 = workflowInstructions({
      level: "L3",
      clarify: false,
      investigate: false,
      strict: true,
    });
    assert.match(l3, /independent spec/i);
    assert.match(l3, /strict/i);
    assert.match(l3, /Never invent a PASS/);
  });

  test("plugin classifies on prompt and injects instructions on context", async () => {
    await withFakeJev(
      async (_req, res) => json(res, 200, validAnswer("L1")),
      async ({ base, calls }) => {
        const hooks = {};
        const sessions = {
          ses_main: { id: "ses_main", agent: "nda-orchestrator" },
          ses_child: {
            id: "ses_child",
            agent: "nda-developer",
            parentID: "ses_main",
          },
        };
        const ctx = {
          location: { directory: process.cwd() },
          options: {},
          session: {
            hook: async (name, fn) => {
              hooks[name] = fn;
            },
            get: async ({ sessionID }) => sessions[sessionID],
          },
          storage: {
            store: new Map(),
            async get(key) {
              return this.store.get(key);
            },
            async set(key, value) {
              this.store.set(key, value);
            },
          },
        };
        const previous = { ...process.env };
        Object.assign(process.env, LOOPBACK_ENV, {
          OMNIROUTE_BASE_URL: `${base}/v1`,
        });
        try {
          const dispose = await plugin.setup(ctx);
          assert.equal(plugin.id, "nda-decision");
          assert.equal(typeof hooks.prompt, "function");
          assert.equal(typeof hooks.context, "function");

          const promptEvent = {
            sessionID: "ses_main",
            messageID: "msg_1",
            prompt: {
              text: "Collapse whitespace in one existing label helper",
            },
            metadata: {},
          };
          await hooks.prompt(promptEvent);
          await hooks.prompt(promptEvent);

          const contextEvent = {
            sessionID: "ses_main",
            agent: "nda-orchestrator",
            system: [{ type: "text", text: "base" }],
            messages: [],
          };
          await hooks.context(contextEvent);
          const injected = contextEvent.system.map((part) => part.text).join("\n");
          assert.match(injected, /NDA workflow L1/);
          assert.match(injected, /instruction/i);

          await hooks.prompt({
            sessionID: "ses_child",
            messageID: "msg_child",
            prompt: { text: "Implement the reviewed spec" },
            metadata: {},
          });
          assert.equal(calls.length, 1);

          await hooks.prompt({
            sessionID: "ses_main",
            messageID: "msg_2",
            prompt: { text: "Add pagination to the public list API" },
            metadata: {},
          });
          await hooks.context({...contextEvent, system:[]});
          assert.equal(calls.length, 2);
          const prompt = async (messageID, text) => {
            await hooks.prompt({sessionID:"ses_main", messageID, prompt:{text}});
            const e = {...contextEvent, system:[]};
            await hooks.context(e);
            return e.system.map(p => p.text).join("");
          };
          assert.match(await prompt("m3", "Change payment authorization"), /workflow L3/);
          assert.equal(await prompt("m4", "/review changes"), "");
          assert.match(await prompt("m5", "/develop Fix whitespace"), /workflow L1/);
          assert.ok(!JSON.stringify([...ctx.storage.store.values()]).includes("Fix whitespace"));

          if (typeof dispose === "function") await dispose();
        } finally {
          for (const key of Object.keys(process.env)) {
            if (!(key in previous)) delete process.env[key];
          }
          Object.assign(process.env, previous);
        }
      },
    );
  });

  test("disabled plugin skips classification", async () => {
    const hooks = {};
    const ctx = {
      options: { enabled: false },
      session: {
        hook: async (name, fn) => {
          hooks[name] = fn;
        },
        get: async () => ({ agent: "nda-orchestrator" }),
      },
    };
    await plugin.setup(ctx);
    if (hooks.prompt) {
      await hooks.prompt({
        sessionID: "ses_main",
        messageID: "msg_1",
        prompt: { text: "Collapse whitespace in one existing label helper" },
      });
    }
    const contextEvent = {
      sessionID: "ses_main",
      agent: "nda-orchestrator",
      system: [],
      messages: [],
    };
    if (hooks.context) await hooks.context(contextEvent);
    assert.equal(contextEvent.system.length, 0);
  });
});

describe("plugin files stay free of secrets", () => {
  test("plugin sources do not embed credentials", async () => {
    const files = [
      "index.mjs",
      "lib/select.mjs",
      "lib/risk.mjs",
      "lib/jev.mjs",
      "lib/policy.mjs",
      "lib/workflow.mjs",
      "lib/sanitize.mjs",
      "lib/numbered-write.mjs",
      "lib/connection.mjs",
      "lib/routing.mjs",
      "package.json",
    ];
    for (const rel of files) {
      const text = await readFile(new URL(rel, PLUGIN_ROOT), "utf8");
      assert.equal(text.includes("fixture-omni-key"), false, rel);
      assert.equal(/sk-[A-Za-z0-9_-]{8,}/.test(text), false, rel);
    }
  });
});

test("stored OmniRoute credentials are scoped to the personal provider endpoint", async () => {
  const { gatewayEnv } = await load("lib/connection.mjs");
  const ctx = {integration:{connection:{
    active: async id => id === "omniroute" ? "account" : undefined,
    resolve: async id => ({type:"key",key:id})
  }}};
  const config = {plugins:[{package:"@omniroute/opencode-plugin-v2",options:{baseURL:"https://example.org"}}]};
  const env = await gatewayEnv(ctx, {OMNIROUTE_BASE_URL:"https://wrong.invalid"},config);
  assert.equal(env.OMNIROUTE_API_KEY,"account");
  assert.equal(env.OMNIROUTE_BASE_URL,"https://example.org/");
  assert.equal((await gatewayEnv(ctx,{},{})).OMNIROUTE_API_KEY,undefined);
  assert.equal((await gatewayEnv(ctx,{OMNIROUTE_API_KEY:"explicit"},config)).OMNIROUTE_API_KEY,"explicit");
});

test("slow classification never holds T3 prompt admission; context waits for Jev", async () => {
  const plugin = (await load("index.mjs")).default;
  const hooks = {};
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  const original = globalThis.fetch;
  const env = {...process.env};
  try {
    Object.assign(process.env,LOOPBACK_ENV,{OMNIROUTE_BASE_URL:"https://example.invalid"});
    globalThis.fetch = async () => {await wait;return Response.json(validAnswer("L1"));};
    await plugin.setup({ session:{ hook(name,fn){hooks[name]=fn;} } });
    const e={agent:"nda-orchestrator",sessionID:"slow",messageID:"1",prompt:{text:"Fix whitespace"}};
    const admitted = await Promise.race([hooks.prompt(e).then(()=>true),new Promise(r=>setTimeout(()=>r(false),100))]);
    release();
    assert.equal(admitted,true);
    const context={...e,system:[]};
    await hooks.context(context);
    assert.match(context.system[0].text,/workflow L1/);
  } finally {
    release(); globalThis.fetch=original;
    for(const k of Object.keys(process.env)) if(!(k in env)) delete process.env[k];
    Object.assign(process.env,env);
  }
});
