import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";

const PLUGIN_ROOT = new URL("../plugins/nda-decision/", import.meta.url);

async function load(rel) {
  return import(new URL(rel, PLUGIN_ROOT).href);
}

function displayFor(path, raw, offset = 1) {
  const lines = splitDisplayLines(raw);
  if (lines.length === 0) return `Read file ${path}, 0 lines`;
  const end = offset + lines.length - 1;
  return [`Read file ${path}, lines ${offset}-${end}`, ...lines.map((line, i) => `${offset + i}: ${line}`)].join("\n");
}

function splitDisplayLines(raw) {
  if (raw === "") return [];
  const parts = String(raw).split("\n");
  if (String(raw).endsWith("\n")) parts.pop();
  return parts;
}

function readResult(path, raw, { offset = 1, truncated = false, next } = {}) {
  const text = truncated
    ? `${displayFor(path, raw, offset)}\n[Output truncated. Continue reading with offset: ${next}]`
    : displayFor(path, raw, offset);
  return {
    output: { type: "text", offset, content: raw, ...(next ? { next } : {}) },
    content: [{ type: "text", text }],
    metadata: { truncated },
  };
}

describe("OpenCode read display parsing", async () => {
  const guard = await load("lib/numbered-write.mjs");

  test("parses the OpenCode 2.5.1 Read file header and numbered lines", () => {
    const path = "/tmp/sample.py";
    const raw = "def add(a, b):\n    return a + b\n";
    const parsed = guard.parseReadDisplay(displayFor(path, raw));
    assert.equal(parsed.path, path);
    assert.equal(parsed.start, 1);
    assert.equal(parsed.end, 2);
    assert.equal(parsed.truncated, false);
    assert.deepEqual(parsed.lines, ["def add(a, b):", "    return a + b"]);
  });

  test("reconstructs display lines for LF, CRLF, missing newline, blank tail, and empty files", () => {
    assert.deepEqual(guard.displayLines("alpha\nbeta"), ["alpha", "beta"]);
    assert.deepEqual(guard.displayLines("alpha\nbeta\n"), ["alpha", "beta"]);
    assert.deepEqual(guard.displayLines("alpha\n\n"), ["alpha", ""]);
    assert.deepEqual(guard.displayLines(""), []);
    assert.deepEqual(guard.displayLines("def add(a, b):\r\n    return a + b\r\n"), [
      "def add(a, b):\r",
      "    return a + b\r",
    ]);
  });
});

describe("safe raw read supply", async () => {
  const guard = await load("lib/numbered-write.mjs");
  const dirs = [];
  after(async () => {
    await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
  });

  async function fixture(name, bytes) {
    const dir = await mkdtemp(join(tmpdir(), "nda-nw-"));
    dirs.push(dir);
    const path = join(dir, name);
    await writeFile(path, bytes);
    return path;
  }

  test("accepts a complete read only when header, path, range, raw output, and disk bytes match", async () => {
    const raw = "class Labels:\n    def one(self):\n        return 1\n";
    const path = await fixture("labels.py", raw);
    const result = readResult(path, raw);
    const proof = await guard.proveSafeRawRead({
      input: { path },
      result,
    });
    assert.equal(proof.safe, true);
    assert.equal(proof.raw, raw);
    assert.equal(proof.complete, true);
  });

  test("keeps the range header on partial reads", async () => {
    const path = await fixture("plain.py", "alpha\nbeta");
    const result = readResult(path, "beta", { offset: 2 });
    const proof = await guard.proveSafeRawRead({
      input: { path, offset: 2, limit: 1 },
      result,
    });
    assert.equal(proof.safe, false);
    assert.equal(proof.reason, "partial");
  });

  test("refuses truncated, mismatched, directory, and stale reads", async () => {
    const raw = "line-1\nline-2\n";
    const path = await fixture("stale.py", raw);
    const truncated = await guard.proveSafeRawRead({
      input: { path },
      result: readResult(path, "line-1\n", { truncated: true, next: 2 }),
    });
    assert.equal(truncated.safe, false);

    const mismatch = await guard.proveSafeRawRead({
      input: { path: path + ".other" },
      result: readResult(path, raw),
    });
    assert.equal(mismatch.safe, false);

    const directory = await guard.proveSafeRawRead({
      input: { path },
      result: {
        output: { type: "directory", entries: ["a"] },
        content: [{ type: "text", text: `Read directory ${path}, entries 1-1\na` }],
        metadata: { truncated: false },
      },
    });
    assert.equal(directory.safe, false);

    await writeFile(path, "changed\n");
    const stale = await guard.proveSafeRawRead({
      input: { path },
      result: readResult(path, raw),
    });
    assert.equal(stale.safe, false);
  });

  test("does not strip genuine numbered source while proving correspondence", async () => {
    const raw = "1: genuine numbered prose\n2: second line\n";
    const path = await fixture("numbered.txt", raw);
    const proof = await guard.proveSafeRawRead({
      input: { path },
      result: readResult(path, raw),
    });
    assert.equal(proof.safe, true);
    assert.equal(proof.raw, raw);
    assert.match(proof.raw, /^1: genuine numbered prose/m);
  });
});

describe("contaminated write detection", async () => {
  const guard = await load("lib/numbered-write.mjs");

  test("blocks exact decorated writes, appended reads, and one-line replacements", () => {
    const path = "/tmp/test_labels.py";
    const raw = "def test_one():\n    assert True\n";
    const decorated = displayFor(path, raw);
    const snapshot = guard.snapshotFromDisplay(path, decorated);
    assert.equal(guard.isContaminatedWrite(decorated, snapshot).blocked, true);
    assert.equal(guard.isContaminatedWrite(`${decorated}\n    def extra(self):\n        return 2\n`, snapshot).blocked, true);
    const replaced = decorated.replace("    assert True", "    assert False");
    assert.equal(guard.isContaminatedWrite(replaced, snapshot).blocked, true);
  });

  test("allows clean writes, legitimate numbered prose, nested numbered source, and unrelated files", () => {
    const path = "/tmp/test_labels.py";
    const raw = "def test_one():\n    assert True\n";
    const snapshot = guard.snapshotFromDisplay(path, displayFor(path, raw));
    assert.equal(guard.isContaminatedWrite("def test_one():\n    assert True\n    assert 1 == 1\n", snapshot).blocked, false);
    assert.equal(guard.isContaminatedWrite("1: genuine numbered prose\n2: second line\n", snapshot).blocked, false);
    const nested = "items = [\n    '1: nested numbered source',\n]\n";
    assert.equal(guard.isContaminatedWrite(nested, snapshot).blocked, false);
    const other = displayFor("/tmp/other.py", raw);
    assert.equal(guard.isContaminatedWrite(other, snapshot).blocked, false);
  });

  test("retry guidance tells the agent to resubmit raw content and never silently rewrite", () => {
    const message = guard.retryGuidance("/tmp/test_labels.py");
    assert.match(message, /raw/i);
    assert.match(message, /Read file/);
    assert.match(message, /retry/i);
    assert.doesNotMatch(message, /stripped|rewrote|auto-fixed/i);
  });
});

describe("plugin hooks", async () => {
  const plugin = (await load("index.mjs")).default;

  async function setupPlugin(options = {}) {
    const hooks = { tool: {}, session: {} };
    const ctx = {
      location: { directory: process.cwd() },
      options,
      tool: {
        hook: async (name, fn) => {
          hooks.tool[name] = fn;
        },
      },
      session: {
        hook: async (name, fn) => {
          hooks.session[name] = fn;
        },
        get: async ({ sessionID }) => ({ id: sessionID, agent: "nda-orchestrator" }),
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
    const dispose = await plugin.setup(ctx);
    return { hooks, ctx, dispose };
  }

  test("registers read and write guards even when classification is disabled", async () => {
    const previous = process.env.NDA_DECISION_ENABLED;
    process.env.NDA_DECISION_ENABLED = "0";
    try {
      const { hooks, dispose } = await setupPlugin();
      assert.equal(typeof hooks.tool["execute.after"], "function");
      assert.equal(typeof hooks.tool["execute.before"], "function");
      if (typeof dispose === "function") await dispose();
    } finally {
      if (previous === undefined) delete process.env.NDA_DECISION_ENABLED;
      else process.env.NDA_DECISION_ENABLED = previous;
    }
  });

  test("rewrites a proven complete read to raw source and leaves truncated reads decorated", async () => {
    const dir = await mkdtemp(join(tmpdir(), "nda-nw-hook-"));
    const path = join(dir, "sample.py");
    const raw = "def add(a, b):\n    return a + b\n";
    await writeFile(path, raw);
    const { hooks, dispose } = await setupPlugin();
    try {
      const complete = {
        tool: "read",
        status: "completed",
        sessionID: "ses_main",
        agent: "nda-orchestrator",
        input: { path },
        result: readResult(path, raw),
      };
      await hooks.tool["execute.after"](complete);
      const outbound = complete.result.content[0].text;
      assert.equal(outbound, raw);
      assert.doesNotMatch(outbound, /^Read file /);

      const truncated = {
        tool: "read",
        status: "completed",
        sessionID: "ses_main",
        agent: "nda-orchestrator",
        input: { path },
        result: readResult(path, "def add(a, b):\n", { truncated: true, next: 2 }),
      };
      const before = truncated.result.content[0].text;
      await hooks.tool["execute.after"](truncated);
      assert.equal(truncated.result.content[0].text, before);
    } finally {
      if (typeof dispose === "function") await dispose();
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("blocks contaminated write and edit without mutating caller input", async () => {
    const dir = await mkdtemp(join(tmpdir(), "nda-nw-block-"));
    const path = join(dir, "sample.py");
    const raw = "def add(a, b):\n    return a + b\n";
    await writeFile(path, raw);
    const { hooks, dispose } = await setupPlugin();
    try {
      await hooks.tool["execute.after"]({
        tool: "read",
        status: "completed",
        sessionID: "ses_child",
        agent: "nda-developer",
        input: { path },
        result: readResult(path, raw),
      });
      const decorated = displayFor(path, raw);
      const writeEvent = {
        tool: "write",
        sessionID: "ses_child",
        agent: "nda-developer",
        input: { path, content: `${decorated}\nprint('x')\n` },
      };
      await assert.rejects(() => hooks.tool["execute.before"](writeEvent), /retry/i);
      assert.equal(writeEvent.input.content, `${decorated}\nprint('x')\n`);

      const editEvent = {
        tool: "edit",
        sessionID: "ses_child",
        agent: "nda-developer",
        input: { path, oldString: "return a + b", newString: decorated },
      };
      await assert.rejects(() => hooks.tool["execute.before"](editEvent), /retry/i);

      await hooks.tool["execute.before"]({
        tool: "write",
        sessionID: "ses_child",
        agent: "nda-developer",
        input: { path, content: "def add(a, b):\n    return a + b + 0\n" },
      });
      await hooks.tool["execute.before"]({
        tool: "write",
        sessionID: "ses_child",
        agent: "nda-developer",
        input: { path: join(dir, "notes.txt"), content: "1: keep numbered prose\n" },
      });
    } finally {
      if (typeof dispose === "function") await dispose();
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("does not persist raw source in plugin storage", async () => {
    const dir = await mkdtemp(join(tmpdir(), "nda-nw-store-"));
    const path = join(dir, "secretish.py");
    const raw = "TOKEN = 'fixture-not-a-real-secret'\n";
    await writeFile(path, raw);
    const { hooks, ctx, dispose } = await setupPlugin();
    try {
      await hooks.tool["execute.after"]({
        tool: "read",
        status: "completed",
        sessionID: "ses_main",
        agent: "nda-orchestrator",
        input: { path },
        result: readResult(path, raw),
      });
      const dumped = JSON.stringify([...ctx.storage.store.values()]);
      assert.equal(dumped.includes("fixture-not-a-real-secret"), false);
      assert.equal(dumped.includes(raw), false);
    } finally {
      if (typeof dispose === "function") await dispose();
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("guard sources stay free of secrets", () => {
  test("numbered-write sources do not embed credentials", async () => {
    const files = ["index.mjs", "lib/numbered-write.mjs"];
    for (const rel of files) {
      const text = await readFile(new URL(rel, PLUGIN_ROOT), "utf8");
      assert.equal(text.includes("fixture-omni-key"), false, rel);
      assert.equal(/sk-[A-Za-z0-9_-]{8,}/.test(text), false, rel);
    }
  });
});

test("a second session cannot inherit another session's read", async () => {
  const guard = await load("lib/numbered-write.mjs");
  const cache = guard.createReadCache();
  const path = "/tmp/a.py";
  cache.remember("first", guard.snapshotFromDisplay(path, displayFor(path, "x")));
  assert.equal(cache.lookup("second", path), null);
});

test("a single matching line inside legitimate prose is insufficient", async () => {
  const guard = await load("lib/numbered-write.mjs");
  const path = "/tmp/notes";
  const snapshot = guard.snapshotFromDisplay(path, displayFor(path, "intro"));
  assert.equal(guard.isContaminatedWrite("Chapter 1: introduction", snapshot).blocked, false);
});
