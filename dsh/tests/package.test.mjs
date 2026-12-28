import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build, CORE_MODULES, stage } from "../scripts/build.mjs";
import { tempDir } from "./helpers/host.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
let root;
let pkg;
let files;
let archive;

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? walk(path) : [path];
  });
}

before(() => {
  root = tempDir("nda-dsh-package-");
  archive = build({ outDir: join(root, "out") });
  execFileSync("tar", ["-xzf", archive, "-C", root]);
  pkg = join(root, "package");
  files = walk(pkg).map((path) => relative(pkg, path).split(sep).join("/"));
});
after(() => rmSync(root, { recursive: true, force: true }));

test("archive paths stay inside the package and contain no links", () => {
  const listing = execFileSync("tar", ["-tvzf", archive], { encoding: "utf8" }).trim().split("\n");
  for (const line of listing) assert.match(line, /^[-d]/, line);
  for (const name of execFileSync("tar", ["-tzf", archive], { encoding: "utf8" }).trim().split("\n")) {
    assert.ok(name.startsWith("package/") && !name.split("/").includes(".."), name);
  }
  for (const file of files) assert.ok(lstatSync(join(pkg, file)).isFile(), file);
});

test("manifest declares a DSH bundle and every relative import resolves", () => {
  const manifest = JSON.parse(readFileSync(join(pkg, "package.json"), "utf8"));
  assert.equal(manifest.name, "nda-harness-dsh");
  assert.equal(manifest.engines.dsh, "^0.4.0-rc.1");
  assert.ok(existsSync(join(pkg, manifest.dsh.bundle.patch)));
  assert.equal(manifest.dependencies, undefined);
  assert.ok(manifest.peerDependencies["@deepseek-ai/dsh-tools"]);
  for (const file of files.filter((name) => name.endsWith(".mjs"))) {
    const source = readFileSync(join(pkg, file), "utf8");
    for (const [, spec] of source.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)) {
      if (spec.startsWith("node:")) continue;
      assert.ok(spec.startsWith("."), `${file} imports ${spec}`);
      const target = resolve(dirname(join(pkg, file)), spec);
      assert.ok(target.startsWith(pkg + sep) && existsSync(target), `${file} -> ${spec}`);
    }
  }
});

test("shared core is copied unchanged from the OpenCode pack", () => {
  for (const name of CORE_MODULES) {
    assert.deepEqual(
      readFileSync(join(pkg, "core", `${name}.mjs`)),
      readFileSync(join(REPO, "opencode/plugins/nda-decision/lib", `${name}.mjs`)),
    );
  }
  assert.ok(!files.includes("core/connection.mjs"));
});

test("workflow assets and the Superpowers license are packaged", () => {
  for (const file of [
    "assets/roles/nda-orchestrator.md", "assets/roles/nda-reviewer.md", "assets/commands/develop.md",
    "assets/skills/nda-develop/SKILL.md", "assets/templates/spec.md", "assets/templates/plan.md",
    "assets/templates/task-report.md", "assets/vendor/superpowers/LICENSE", "assets/vendor/superpowers/SOURCE.json",
    "assets/vendor/superpowers/skills/test-driven-development/SKILL.md", "locale/en.json", "icon.svg", "README.md",
  ]) assert.ok(files.includes(file), file);
  assert.deepEqual(
    readFileSync(join(pkg, "assets/vendor/superpowers/LICENSE")),
    readFileSync(join(REPO, "opencode/vendor/superpowers/LICENSE")),
  );
  for (const file of files.filter((name) => /^assets\/(roles|commands|skills|templates)\//.test(name))) {
    const text = readFileSync(join(pkg, file), "utf8");
    assert.doesNotMatch(text, /omniroute\/(main|small|specialist)|^model:|OpenCode/m, file);
  }
});

test("archive excludes tests, dependencies, profiles, secrets and checkout paths", () => {
  for (const file of files) {
    assert.doesNotMatch(file, /(^|\/)(tests|node_modules|profiles|\.dsh|\.env|env\.example|opencode\.jsonc)(\/|$)/, file);
    assert.doesNotMatch(file, /^scripts\//, file);
    const text = readFileSync(join(pkg, file), "utf8");
    assert.ok(!text.includes(REPO), file);
    assert.doesNotMatch(text, /\bsk-[A-Za-z0-9]{20,}|ovrk_[A-Fa-f0-9]{16,}|fixture-omni-key/, file);
  }
});

test("staging is deterministic and the entry point loads outside the checkout", async () => {
  const a = stage(join(root, "a"));
  const b = stage(join(root, "b"));
  assert.deepEqual(a, b);
  for (const file of a) assert.deepEqual(readFileSync(join(root, "a", file)), readFileSync(join(root, "b", file)));
  const entry = await import(pathToFileURL(join(pkg, "index.mjs")).href);
  assert.equal(entry.name, "nda-harness");
  assert.equal(typeof entry.apply, "function");
  assert.deepEqual(entry.inject, ["agents", "tools", "systemPrompt"]);
});
