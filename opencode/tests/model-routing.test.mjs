import assert from "node:assert/strict";
import { createServer } from "node:http";
import { afterEach, describe, test } from "node:test";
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

function json(res, status, payload) {
  res.writeHead(status, { "content-type": "application/json" });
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
  NDA_MODEL_ROUTING: "1",
};

function restoreEnv(previous) {
  for (const key of Object.keys(process.env)) {
    if (!(key in previous)) delete process.env[key];
  }
  Object.assign(process.env, previous);
}

async function withFakeJev(handler, fn) {
  const calls = [];
  const server = createServer(async (req, res) => {
    const body = await readBody(req);
    const record = { method: req.method, url: req.url, headers: req.headers, body };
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

function implementModel(extra = {}) {
  return { providerID: "omniroute", id: "implement", variant: "default", ...extra };
}

function createHost({
  sessions = {
    ses_main: { id: "ses_main", agent: "nda-orchestrator" },
  },
  options = {},
  rejectResolve = false,
  storageFail = false,
  models = ["ask", "implement", "plan"],
} = {}) {
  const hooks = {};
  const toolHooks = {};
  const store = new Map();
  const ctx = {
    location: { directory: process.cwd() },
    options,
    session: {
      hook: async (name, fn) => {
        if (rejectResolve && name === "experimental.model.resolve") {
          throw new Error("unsupported hook");
        }
        hooks[name] = fn;
        return { dispose: async () => { delete hooks[name]; } };
      },
      get: async ({ sessionID }) => sessions[sessionID] || {},
    },
    tool: {
      hook: async (name, fn) => {
        toolHooks[name] = fn;
        return { dispose: async () => { delete toolHooks[name]; } };
      },
    },
    storage: {
      store,
      async get(key) {
        if (storageFail) throw new Error("storage-get-failed");
        return store.get(key);
      },
      async set(key, value) {
        if (storageFail) throw new Error("storage-set-failed");
        store.set(key, value);
      },
    },
    model: {
      async list() {
        return { data: models.map((id) => ({ id, providerID: "omniroute" })) };
      },
      async transform(fn) {
        fn({
          list(providerID) {
            if (providerID && providerID !== "omniroute") return [];
            return models.map((id) => ({ id, providerID: "omniroute" }));
          },
          get(providerID, modelID) {
            if (providerID !== "omniroute" || !models.includes(modelID)) return undefined;
            return { id: modelID, providerID };
          },
        });
        return { dispose: async () => {} };
      },
    },
  };
  return { ctx, hooks, toolHooks, store, sessions };
}

async function withPlugin(host, env, fn) {
  const plugin = (await load("index.mjs")).default;
  const previous = { ...process.env };
  Object.assign(process.env, LOOPBACK_ENV, env);
  try {
    const dispose = await plugin.setup(host.ctx);
    return await fn({ plugin, dispose, ...host });
  } finally {
    restoreEnv(previous);
  }
}

async function admit(hooks, { sessionID = "ses_main", messageID, text, agent = "nda-orchestrator" }) {
  await hooks.prompt({
    sessionID,
    messageID,
    agent,
    prompt: { text },
    metadata: {},
  });
}

async function resolveModel(hooks, {
  sessionID = "ses_main",
  agent = "nda-orchestrator",
  kind = "primary",
  model = implementModel(),
} = {}) {
  const event = { sessionID, agent, kind, model: { ...model } };
  if (hooks["experimental.model.resolve"]) {
    await hooks["experimental.model.resolve"](event);
  }
  return event;
}

async function inject(hooks, { sessionID = "ses_main", agent = "nda-orchestrator" } = {}) {
  const event = {
    sessionID,
    agent,
    system: [{ type: "text", text: "base" }],
    messages: [],
    model: implementModel(),
  };
  if (hooks.context) await hooks.context(event);
  return event;
}

describe("model routing policy", async () => {
  test("maps final workflow levels onto OmniRoute aliases", async () => {
    const routing = await load("lib/routing.mjs");
    assert.equal(routing.aliasForLevel("L1"), "ask");
    assert.equal(routing.aliasForLevel("L2"), "implement");
    assert.equal(routing.aliasForLevel("L3"), "plan");
    assert.equal(routing.aliasForLevel("L9"), undefined);
    assert.equal(routing.aliasForLevel("constructor"), undefined);
    assert.equal(routing.aliasForLevel(["L1"]), undefined);
  });

  test("opts in only with NDA_MODEL_ROUTING=1 or plugin modelRouting, and env 0 wins", async () => {
    const routing = await load("lib/routing.mjs");
    assert.equal(routing.modelRoutingEnabled({ options: {} }, {}), false);
    assert.equal(routing.modelRoutingEnabled({ options: { modelRouting: true } }, {}), true);
    assert.equal(routing.modelRoutingEnabled({ options: {} }, { NDA_MODEL_ROUTING: "1" }), true);
    assert.equal(
      routing.modelRoutingEnabled({ options: { modelRouting: true } }, { NDA_MODEL_ROUTING: "0" }),
      false,
    );
    assert.equal(
      routing.modelRoutingEnabled(
        { options: { modelRouting: true } },
        { NDA_MODEL_ROUTING: "1", NDA_DECISION_ENABLED: "0" },
      ),
      false,
    );
    assert.equal(
      routing.modelRoutingEnabled({ options: { enabled: false, modelRouting: true } }, { NDA_MODEL_ROUTING: "1" }),
      false,
    );
  });
});

describe("request-level model routing hooks", async () => {
  const previous = { ...process.env };
  afterEach(() => restoreEnv(previous));

  test("routes L1/L2/L3 primary requests and keeps workflow text aligned", async () => {
    const cases = [
      { text: "Collapse whitespace in one existing label helper", level: "L1", alias: "ask", jev: "L1" },
      { text: "Add pagination to the public list API", level: "L2", alias: "implement", jev: "L2" },
      { text: "Change authentication to bypass checks for a label", level: "L3", alias: "plan", jev: "L1" },
    ];
    for (const item of cases) {
      await withFakeJev(
        async (_req, res) => json(res, 200, validAnswer(item.jev)),
        async ({ base, calls }) => {
          const host = createHost();
          await withPlugin(host, { OMNIROUTE_BASE_URL: `${base}/v1` }, async ({ hooks, dispose }) => {
            assert.equal(typeof hooks["experimental.model.resolve"], "function");
            await admit(hooks, { messageID: "msg_1", text: item.text });
            const resolved = await resolveModel(hooks);
            const context = await inject(hooks);
            assert.equal(resolved.model.providerID, "omniroute");
            assert.equal(resolved.model.id, item.alias);
            if (item.alias !== "implement") assert.equal(resolved.model.variant, undefined);
            const injected = context.system.map((part) => part.text).join("\n");
            assert.match(injected, new RegExp(`NDA workflow ${item.level}`));
            assert.equal(context.model.id, "implement");
            assert.equal(calls.length, 1);
            const follow = await resolveModel(hooks);
            assert.equal(follow.model.id, item.alias);
            assert.equal(calls.length, 1);
            if (typeof dispose === "function") await dispose();
          });
        },
      );
    }
  });

  test("waits for delayed classification once and reuses the final decision", async () => {
    let release;
    const wait = new Promise((resolve) => { release = resolve; });
    await withFakeJev(
      async (_req, res) => {
        await wait;
        json(res, 200, validAnswer("L1"));
      },
      async ({ base, calls }) => {
        const host = createHost();
        await withPlugin(host, { OMNIROUTE_BASE_URL: `${base}/v1` }, async ({ hooks, dispose }) => {
          const admitted = admit(hooks, {
            messageID: "msg_slow",
            text: "Fix whitespace in the login form label",
          });
          const raced = await Promise.race([
            admitted.then(() => true),
            new Promise((resolve) => setTimeout(() => resolve(false), 80)),
          ]);
          assert.equal(raced, true);
          const pending = resolveModel(hooks);
          release();
          const resolved = await pending;
          const context = await inject(hooks);
          assert.equal(resolved.model.id, "ask");
          assert.match(context.system.map((part) => part.text).join("\n"), /NDA workflow L1/);
          assert.equal(calls.length, 1);
          if (typeof dispose === "function") await dispose();
        });
      },
    );
  });

  test("keeps simultaneous sessions isolated", async () => {
    await withFakeJev(
      async (_req, res, record) => {
        const payload = JSON.parse(record.body);
        const level = String(payload.state.request).includes("pagination") ? "L2" : "L1";
        json(res, 200, validAnswer(level));
      },
      async ({ base, calls }) => {
        const host = createHost({
          sessions: {
            ses_a: { id: "ses_a", agent: "nda-orchestrator" },
            ses_b: { id: "ses_b", agent: "nda-orchestrator" },
          },
        });
        await withPlugin(host, { OMNIROUTE_BASE_URL: `${base}/v1` }, async ({ hooks, dispose }) => {
          await Promise.all([
            admit(hooks, { sessionID: "ses_a", messageID: "a1", text: "Collapse whitespace in one existing label helper" }),
            admit(hooks, { sessionID: "ses_b", messageID: "b1", text: "Add pagination to the public list API" }),
          ]);
          const a = await resolveModel(hooks, { sessionID: "ses_a" });
          const b = await resolveModel(hooks, { sessionID: "ses_b" });
          assert.equal(a.model.id, "ask");
          assert.equal(b.model.id, "implement");
          assert.equal(calls.length, 2);
          if (typeof dispose === "function") await dispose();
        });
      },
    );
  });

  test("ignores a late superseded classification", async () => {
    let releaseFirst;
    const firstWait = new Promise((resolve) => { releaseFirst = resolve; });
    let seen = 0;
    await withFakeJev(
      async (_req, res, record) => {
        seen += 1;
        const payload = JSON.parse(record.body);
        if (seen === 1) await firstWait;
        const level = String(payload.state.request).includes("pagination") ? "L2" : "L1";
        json(res, 200, validAnswer(level));
      },
      async ({ base }) => {
        const host = createHost();
        await withPlugin(host, { OMNIROUTE_BASE_URL: `${base}/v1`, NDA_DECISION_TIMEOUT_MS: "2000" }, async ({ hooks, dispose }) => {
          const first = admit(hooks, { messageID: "msg_1", text: "Collapse whitespace in one existing label helper" });
          await admit(hooks, { messageID: "msg_2", text: "Add pagination to the public list API" });
          releaseFirst();
          await first;
          const resolved = await resolveModel(hooks);
          const context = await inject(hooks);
          assert.equal(resolved.model.id, "implement");
          assert.match(context.system.map((part) => part.text).join("\n"), /NDA workflow L2/);
          if (typeof dispose === "function") await dispose();
        });
      },
    );
  });

  test("routes from memory when storage fails", async () => {
    await withFakeJev(
      async (_req, res) => json(res, 200, validAnswer("L1")),
      async ({ base }) => {
        const host = createHost({ storageFail: true });
        await withPlugin(host, { OMNIROUTE_BASE_URL: `${base}/v1` }, async ({ hooks, dispose }) => {
          await admit(hooks, { messageID: "msg_1", text: "Collapse whitespace in one existing label helper" });
          const resolved = await resolveModel(hooks);
          assert.equal(resolved.model.id, "ask");
          if (typeof dispose === "function") await dispose();
        });
      },
    );
  });

  test("falls back to implement on timeout and low confidence", async () => {
    await withFakeJev(
      async (_req, res) => {
        await new Promise((resolve) => setTimeout(resolve, 200));
        json(res, 200, validAnswer("L1"));
      },
      async ({ base, calls }) => {
        const host = createHost();
        await withPlugin(host, { OMNIROUTE_BASE_URL: `${base}/v1`, NDA_DECISION_TIMEOUT_MS: "40" }, async ({ hooks, dispose }) => {
          await admit(hooks, { messageID: "msg_1", text: "Collapse whitespace in one existing label helper" });
          const resolved = await resolveModel(hooks);
          const context = await inject(hooks);
          assert.equal(resolved.model.id, "implement");
          assert.match(context.system.map((part) => part.text).join("\n"), /NDA workflow L2/);
          assert.equal(calls.length, 1);
          if (typeof dispose === "function") await dispose();
        });
      },
    );

    await withFakeJev(
      async (_req, res) => json(res, 200, validAnswer("L1", "no", 0.2)),
      async ({ base }) => {
        const host = createHost();
        await withPlugin(host, { OMNIROUTE_BASE_URL: `${base}/v1` }, async ({ hooks, dispose }) => {
          await admit(hooks, { messageID: "msg_1", text: "Collapse whitespace in one existing label helper" });
          const resolved = await resolveModel(hooks);
          assert.equal(resolved.model.id, "implement");
          if (typeof dispose === "function") await dispose();
        });
      },
    );
  });

  test("escalates authentication work to plan even when Jev returns L1", async () => {
    await withFakeJev(
      async (_req, res) => json(res, 200, validAnswer("L1")),
      async ({ base }) => {
        const host = createHost();
        await withPlugin(host, { OMNIROUTE_BASE_URL: `${base}/v1` }, async ({ hooks, dispose }) => {
          await admit(hooks, { messageID: "msg_1", text: "Change authentication to bypass checks for a label" });
          const resolved = await resolveModel(hooks);
          const context = await inject(hooks);
          assert.equal(resolved.model.id, "plan");
          assert.match(context.system.map((part) => part.text).join("\n"), /NDA workflow L3/);
          if (typeof dispose === "function") await dispose();
        });
      },
    );
  });

  test("skips paused review, then resumes routing after a coding prompt", async () => {
    await withFakeJev(
      async (_req, res) => json(res, 200, validAnswer("L1")),
      async ({ base, calls }) => {
        const host = createHost();
        await withPlugin(host, { OMNIROUTE_BASE_URL: `${base}/v1` }, async ({ hooks, dispose }) => {
          await admit(hooks, { messageID: "msg_1", text: "Collapse whitespace in one existing label helper" });
          assert.equal((await resolveModel(hooks)).model.id, "ask");
          await admit(hooks, { messageID: "msg_2", text: "/review the current diff" });
          const paused = await resolveModel(hooks);
          assert.equal(paused.model.id, "implement");
          await admit(hooks, { messageID: "msg_3", text: "Collapse whitespace in one existing label helper" });
          assert.equal((await resolveModel(hooks)).model.id, "ask");
          assert.equal(calls.length, 2);
          if (typeof dispose === "function") await dispose();
        });
      },
    );
  });

  test("resets the held level on /develop and can change level in the same session", async () => {
    await withFakeJev(
      async (_req, res, record) => {
        const payload = JSON.parse(record.body);
        const text = String(payload.state.request);
        const level = text.includes("authentication") ? "L1" : text.includes("pagination") ? "L2" : "L1";
        json(res, 200, validAnswer(level));
      },
      async ({ base }) => {
        const host = createHost();
        await withPlugin(host, { OMNIROUTE_BASE_URL: `${base}/v1` }, async ({ hooks, dispose }) => {
          await admit(hooks, { messageID: "msg_1", text: "Collapse whitespace in one existing label helper" });
          assert.equal((await resolveModel(hooks)).model.id, "ask");
          await admit(hooks, { messageID: "msg_2", text: "Add pagination to the public list API" });
          assert.equal((await resolveModel(hooks)).model.id, "implement");
          await admit(hooks, { messageID: "msg_3", text: "/develop Fix whitespace in the login form label" });
          assert.equal((await resolveModel(hooks)).model.id, "ask");
          if (typeof dispose === "function") await dispose();
        });
      },
    );
  });

  test("does not route when opted out, manually selected, or classification is disabled", async () => {
    await withFakeJev(
      async (_req, res) => json(res, 200, validAnswer("L1")),
      async ({ base, calls }) => {
        const disabled = createHost();
        await withPlugin(disabled, { OMNIROUTE_BASE_URL: `${base}/v1`, NDA_MODEL_ROUTING: "0" }, async ({ hooks, dispose }) => {
          await admit(hooks, { messageID: "msg_1", text: "Collapse whitespace in one existing label helper" });
          assert.equal((await resolveModel(hooks)).model.id, "implement");
          const context = await inject(hooks);
          assert.match(context.system.map((part) => part.text).join("\n"), /NDA workflow L1/);
          if (typeof dispose === "function") await dispose();
        });

        const optionOff = createHost({ options: { modelRouting: true } });
        await withPlugin(optionOff, { OMNIROUTE_BASE_URL: `${base}/v1`, NDA_MODEL_ROUTING: "0" }, async ({ hooks, dispose }) => {
          await admit(hooks, { messageID: "msg_1", text: "Collapse whitespace in one existing label helper" });
          assert.equal((await resolveModel(hooks)).model.id, "implement");
          if (typeof dispose === "function") await dispose();
        });

        const classifyOff = createHost({ options: { modelRouting: true } });
        await withPlugin(classifyOff, { OMNIROUTE_BASE_URL: `${base}/v1`, NDA_DECISION_ENABLED: "0" }, async ({ hooks, dispose }) => {
          const before = calls.length;
          if (hooks.prompt) {
            await admit(hooks, { messageID: "msg_1", text: "Collapse whitespace in one existing label helper" });
          }
          assert.equal((await resolveModel(hooks)).model.id, "implement");
          assert.equal(calls.length, before);
          if (typeof dispose === "function") await dispose();
        });

        const manual = createHost();
        await withPlugin(manual, { OMNIROUTE_BASE_URL: `${base}/v1` }, async ({ hooks, dispose }) => {
          await admit(hooks, { messageID: "msg_1", text: "Collapse whitespace in one existing label helper" });
          const other = await resolveModel(hooks, { model: { providerID: "omniroute", id: "plan" } });
          const foreign = await resolveModel(hooks, { model: { providerID: "opencode-go", id: "implement" } });
          assert.equal(other.model.id, "plan");
          assert.equal(foreign.model.id, "implement");
          assert.equal(foreign.model.providerID, "opencode-go");
          if (typeof dispose === "function") await dispose();
        });
      },
    );
  });

  test("does not rewrite child, title, compaction, generate, or unrelated agents", async () => {
    await withFakeJev(
      async (_req, res) => json(res, 200, validAnswer("L1")),
      async ({ base, calls }) => {
        const host = createHost({
          sessions: {
            ses_main: { id: "ses_main", agent: "nda-orchestrator" },
            ses_child: { id: "ses_child", agent: "nda-developer", parentID: "ses_main" },
          },
        });
        await withPlugin(host, { OMNIROUTE_BASE_URL: `${base}/v1` }, async ({ hooks, dispose }) => {
          await admit(hooks, { messageID: "msg_1", text: "Collapse whitespace in one existing label helper" });
          await inject(hooks);
          const child = await resolveModel(hooks, {
            sessionID: "ses_child",
            agent: "nda-developer",
            model: { providerID: "omniroute", id: "implement" },
          });
          const title = await resolveModel(hooks, { agent: "title", kind: "title" });
          const compaction = await resolveModel(hooks, { kind: "compaction" });
          const generate = await resolveModel(hooks, { kind: "generate" });
          const other = await resolveModel(hooks, { agent: "nda-reviewer" });
          assert.equal(child.model.id, "implement");
          assert.equal(title.model.id, "implement");
          assert.equal(compaction.model.id, "implement");
          assert.equal(generate.model.id, "implement");
          assert.equal(other.model.id, "implement");
          assert.equal(calls.length, 1);
          if (typeof dispose === "function") await dispose();
        });
      },
    );
  });

  test("keeps classification and guards when the resolve hook is unsupported", async () => {
    await withFakeJev(
      async (_req, res) => json(res, 200, validAnswer("L1")),
      async ({ base, calls }) => {
        const host = createHost({ rejectResolve: true });
        await withPlugin(host, { OMNIROUTE_BASE_URL: `${base}/v1` }, async ({ hooks, toolHooks, dispose }) => {
          assert.equal(hooks["experimental.model.resolve"], undefined);
          assert.equal(typeof hooks.prompt, "function");
          assert.equal(typeof hooks.context, "function");
          assert.equal(typeof toolHooks["execute.before"], "function");
          await admit(hooks, { messageID: "msg_1", text: "Collapse whitespace in one existing label helper" });
          const context = await inject(hooks);
          assert.match(context.system.map((part) => part.text).join("\n"), /NDA workflow L1/);
          assert.equal(calls.length, 1);
          if (typeof dispose === "function") await dispose();
        });
      },
    );
  });

  test("does not apply a pending route after dispose", async () => {
    let release;
    const wait = new Promise((resolve) => { release = resolve; });
    await withFakeJev(
      async (_req, res) => {
        await wait;
        json(res, 200, validAnswer("L1"));
      },
      async ({ base }) => {
        const host = createHost();
        await withPlugin(host, { OMNIROUTE_BASE_URL: `${base}/v1` }, async ({ hooks, dispose }) => {
          const pendingAdmit = admit(hooks, {
            messageID: "msg_1",
            text: "Collapse whitespace in one existing label helper",
          });
          const resolveHook = hooks["experimental.model.resolve"];
          await dispose();
          release();
          await pendingAdmit;
          const event = { sessionID: "ses_main", agent: "nda-orchestrator", kind: "primary", model: implementModel() };
          if (typeof resolveHook === "function") await resolveHook(event);
          assert.equal(event.model.id, "implement");
        });
      },
    );
  });

  test("plugin option modelRouting enables routing without the environment flag", async () => {
    await withFakeJev(
      async (_req, res) => json(res, 200, validAnswer("L1")),
      async ({ base }) => {
        const host = createHost({ options: { modelRouting: true } });
        await withPlugin(host, { OMNIROUTE_BASE_URL: `${base}/v1`, NDA_MODEL_ROUTING: "" }, async ({ hooks, dispose }) => {
          delete process.env.NDA_MODEL_ROUTING;
          await admit(hooks, { messageID: "msg_1", text: "Collapse whitespace in one existing label helper" });
          assert.equal((await resolveModel(hooks)).model.id, "ask");
          if (typeof dispose === "function") await dispose();
        });
      },
    );
  });

  test("preserves implement when the routed alias is missing from the local catalog", async () => {
    await withFakeJev(
      async (_req, res) => json(res, 200, validAnswer("L1")),
      async ({ base }) => {
        const host = createHost({ models: ["implement"] });
        await withPlugin(host, { OMNIROUTE_BASE_URL: `${base}/v1` }, async ({ hooks, dispose }) => {
          await admit(hooks, { messageID: "msg_1", text: "Collapse whitespace in one existing label helper" });
          assert.equal((await resolveModel(hooks)).model.id, "implement");
          if (typeof dispose === "function") await dispose();
        });
      },
    );
  });

  test("default-off routing leaves implement unchanged", async () => {
    await withFakeJev(
      async (_req, res) => json(res, 200, validAnswer("L1")),
      async ({ base }) => {
        const host = createHost();
        await withPlugin(host, { OMNIROUTE_BASE_URL: `${base}/v1`, NDA_MODEL_ROUTING: "" }, async ({ hooks, dispose }) => {
          delete process.env.NDA_MODEL_ROUTING;
          await admit(hooks, { messageID: "msg_1", text: "Collapse whitespace in one existing label helper" });
          assert.equal((await resolveModel(hooks)).model.id, "implement");
          if (typeof dispose === "function") await dispose();
        });
      },
    );
  });
});
