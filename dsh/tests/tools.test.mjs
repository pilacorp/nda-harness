import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { createProfile, drive, stagedPackage, tarball } from "./helpers/host.mjs";

let pkg;
let tools;
before(async () => {
  pkg = stagedPackage();
  tools = await pkg.load("lib/tools.mjs");
});
after(() => pkg.cleanup());

const FILE = "/repo/sample.py";
const SOURCE = "def add(a, b):\n    return a + b\n\nprint(add(1, 2))\n";

// Mirrors formatReadOutput in @deepseek-ai/dsh-tool-fs@0.4.0-rc.1.
function readResult(path, source, { offset = 1, limit = 2000, capped = false } = {}) {
  const all = source.split("\n");
  if (source.endsWith("\n")) all.pop();
  const lines = all.slice(offset - 1, offset - 1 + limit).map((text, i) => ({ number: offset + i, text: text.replace(/\r$/, "") }));
  const end = lines.at(-1).number;
  const footer = capped ? `(Output capped. Showing lines ${offset}-${end}. Use offset=${end + 1} to continue.)`
    : end < all.length ? `(Showing lines ${offset}-${end} of ${all.length}. Use offset=${end + 1} to continue.)`
      : `(End of file - total ${all.length} lines)`;
  const body = lines.map((line) => `${line.number}: ${line.text}`).join("\n");
  return {
    isError: false,
    value: { path, offset, lines, totalLines: all.length },
    content: [{ type: "text", text: `<path>${path}</path>\n<type>file</type>\n<content>\n${body}\n\n${footer}\n</content>` }],
  };
}

async function guardWith(source = SOURCE, options) {
  const guard = tools.createWriteGuard({ resolvePath: async (path) => resolve("/repo", path) });
  const result = readResult(FILE, source, options);
  assert.equal(await guard.observe({ sessionId: "s1", name: "read", args: { file_path: "sample.py" }, result }), true);
  const write = (content, extra = {}) => guard.check({ sessionId: "s1", name: "write", args: { file_path: "sample.py", content }, ...extra });
  const body = result.value.lines.map((line) => `${line.number}: ${line.text}`).join("\n");
  return { guard, result, write, body, display: result.content[0].text };
}

test("raw round trips pass and decorated copies are blocked", async () => {
  const { write, body, display } = await guardWith();
  assert.equal((await write(SOURCE)).blocked, false);
  assert.equal((await write(SOURCE.replace("a + b", "b + a"))).blocked, false);
  for (const content of [display, body, `${body}\n5: extra`, body.replace("a + b", "b + a"), `header\n${display}`]) {
    const verdict = await write(content);
    assert.equal(verdict.blocked, true, content);
    assert.match(verdict.guidance, /Retry with the raw file content only/);
  }
});

test("genuine numbered prose and nested numbered text are preserved", async () => {
  const prose = "1: first item\n2: second item\n3: third item\n";
  const { write, body } = await guardWith(prose);
  assert.equal((await write(prose)).blocked, false);
  assert.equal((await write(`${prose}4: fourth item\n`)).blocked, false);
  assert.equal((await write(body)).blocked, true);
  const nested = await guardWith('const doc = "1: alpha";\nconst more = `2: beta`;\n');
  assert.equal((await nested.write('const doc = "1: alpha";\nconst more = `2: beta`;\nconst x = 1;\n')).blocked, false);
});

test("CRLF content is compared without losing line endings", async () => {
  const crlf = SOURCE.replace(/\n/g, "\r\n");
  const { write, body } = await guardWith(crlf);
  assert.equal((await write(crlf)).blocked, false);
  assert.equal((await write(body.replace(/\n/g, "\r\n"))).blocked, true);
});

test("partial and truncated reads are still protected", async () => {
  for (const options of [{ offset: 2, limit: 2 }, { limit: 2, capped: true }]) {
    const { write, body, display, result } = await guardWith(SOURCE, options);
    assert.equal(tools.snapshotFromRead(result).partial, true);
    assert.equal((await write(display)).blocked, true);
    assert.equal((await write(body)).blocked, true);
    assert.equal((await write(SOURCE)).blocked, false);
  }
});

test("stale snapshots still block decoration and allow new raw content", async () => {
  const { write, body } = await guardWith();
  assert.equal((await write("entirely new content\n")).blocked, false);
  assert.equal((await write(body)).blocked, true);
});

test("snapshots are scoped to one session and one file", async () => {
  const { guard, body, display } = await guardWith();
  const other = (sessionId, file_path, content) => guard.check({ sessionId, name: "write", args: { file_path, content } });
  assert.equal((await other("s2", "sample.py", body)).blocked, false);
  assert.equal((await other("s1", "other.py", body)).blocked, false);
  assert.equal((await other("s1", "other.py", display)).blocked, false);
  assert.equal((await other("s2", "sample.py", display)).blocked, true);
  guard.dispose();
  assert.equal((await other("s1", "sample.py", body)).blocked, false);
});

test("contaminated edit and patch replacements are blocked", async () => {
  const { guard, body } = await guardWith();
  const excerpt = body.split("\n").slice(0, 2).join("\n");
  const edit = (old_string, new_string) => guard.check({ sessionId: "s1", name: "edit", args: { file_path: FILE, old_string, new_string } });
  assert.equal((await edit("return a + b", excerpt)).blocked, true);
  assert.equal((await edit("return a + b", "return b + a")).blocked, false);
  const patch = (lines) => guard.check({ sessionId: "s1", name: "apply_patch", args: { input: `*** Begin Patch\n*** Update File: sample.py\n@@\n${lines.map((l) => `+${l}`).join("\n")}\n*** End Patch` } });
  assert.equal((await patch(body.split("\n"))).blocked, true);
  assert.equal((await patch(["x = 1"])).blocked, false);
});

test("raw or ambiguous read outputs are ignored", async () => {
  const guard = tools.createWriteGuard();
  const raw = { isError: false, value: { path: FILE, offset: 1, lines: [{ number: 1, text: "x" }], totalLines: 1 }, content: [{ type: "text", text: "x" }] };
  assert.equal(await guard.observe({ sessionId: "s1", name: "read", args: {}, result: raw }), false);
  const mismatched = readResult(FILE, SOURCE);
  mismatched.value.lines[0].text = "changed";
  assert.equal(tools.snapshotFromRead(mismatched), null);
  assert.equal(tools.snapshotFromRead({ isError: true, content: [] }), null);
});

test("str_replace_editor views are protected", async () => {
  const guard = tools.createWriteGuard();
  const view = "Here's the content of /repo/sample.py with line numbers (which has a total of 2 lines):\n     1  alpha\n     2  beta\n";
  await guard.observe({ sessionId: "s1", name: "str_replace_editor", args: { command: "view", path: FILE }, result: { isError: false, value: view, content: [{ type: "text", text: view }] } });
  const replace = (new_str) => guard.check({ sessionId: "s1", name: "str_replace_editor", args: { command: "str_replace", path: FILE, old_str: "alpha", new_str } });
  assert.equal((await replace("     1  alpha\n     2  beta")).blocked, true);
  assert.equal((await replace("gamma")).blocked, false);
});

test("real DSH read, write and edit keep destination bytes intact", { timeout: 600_000 }, async () => {
  const profile = createProfile({ NDA_DECISION_ENABLED: "0" });
  try {
    const file = join(profile.work, "sample.py");
    writeFileSync(file, SOURCE);
    const added = await profile.dsh(["plugin", "--profile", "web", "add", tarball(join(profile.root, "dist"))]);
    assert.equal(added.code, 0, added.stderr);
    const body = SOURCE.trimEnd().split("\n").map((line, i) => `${i + 1}: ${line}`).join("\n");
    const updated = SOURCE.replace("a + b", "b + a");
    const report = await drive(profile, {
      steps: [
        { op: "open" },
        { op: "tool", name: "read", args: { file_path: "sample.py" } },
        { op: "tool", name: "write", args: { file_path: "sample.py", content: body } },
        { op: "tool", name: "edit", args: { file_path: "sample.py", old_string: "return a + b", new_string: body } },
        { op: "tool", name: "read", args: { file_path: "sample.py" } },
        { op: "tool", name: "write", args: { file_path: "sample.py", content: updated } },
      ],
    });
    const [, read, blockedWrite, blockedEdit, reread, clean] = report.steps;
    assert.equal(read.text, readResult(file, SOURCE).content[0].text);
    assert.equal(blockedWrite.isError, true);
    assert.match(blockedWrite.text, /numbered-write guard/);
    assert.equal(blockedEdit.isError, true);
    assert.match(blockedEdit.text, /numbered-write guard/);
    assert.equal(reread.text, read.text);
    assert.equal(clean.isError, false, clean.text);
    assert.equal(readFileSync(file, "utf8"), updated);
  } finally {
    profile.cleanup();
  }
});
