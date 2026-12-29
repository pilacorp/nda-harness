import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { diagnose, install, remove } from "../scripts/profile.mjs";
import { createProfile, drive, fakeJev, tarball } from "./helpers/host.mjs";

const MEMORY = "@openviking/dsh-memory-plugin";
const USER_PATCH = `- id: agent-default-model
  config:
    provider: fixture
    model: fixture-model
- id: session-title
  config:
    fallbackMaxWords: 7
    fallbackMaxBytes: 40
    maxTitleBytes: 80
`;

let profile;
let options;
let archive;

before(async () => {
  profile = createProfile();
  archive = tarball(join(profile.root, "dist"));
  const init = await profile.dsh(["--profile", "web", "--dump-config"]);
  assert.equal(init.code, 0, init.stderr);
  writeFileSync(join(profile.profileDir, "cordis.patch.yml"), USER_PATCH);
  options = { bin: join(profile.host, "node_modules/.bin/dsh"), profile: "web", tarball: archive, env: profile.env };
}, { timeout: 600_000 });
after(() => profile?.cleanup());

const userPatch = () => readFileSync(join(profile.profileDir, "cordis.patch.yml"), "utf8");
const workflow = (report) => report.requests[0].messages.filter((m) => m.source === "nda-harness").map((m) => m.text).join("\n");
const session = [{ op: "open" }, { op: "inventory" }, { op: "prompt", text: "Fix whitespace in the label helper" }];

test("fresh install, repeat install and diagnosis preserve unrelated settings", { timeout: 300_000 }, async () => {
  const before = diagnose(options);
  assert.equal(before.installed, false);
  assert.equal(before.compatible, true);

  assert.equal(install(options).changed, true);
  const manifest = profile.manifest();
  assert.equal(install(options).changed, false);
  const again = await profile.dsh(["plugin", "--profile", "web", "add", archive]);
  assert.equal(again.code, 0, again.stderr);
  assert.deepEqual(profile.manifest().dsh.profile.bundles, manifest.dsh.profile.bundles);
  assert.equal(manifest.dsh.profile.bundles.filter((b) => b === "nda-harness-dsh").length, 1);

  const report = diagnose(options);
  assert.equal(report.installed, true);
  assert.equal(report.enabled, true);
  assert.equal(report.composed, true);
  assert.equal(report.version, "0.1.0");
  assert.equal(report.classification, "local-fallback");
  assert.equal(report.memory, "absent");
  assert.equal(userPatch(), USER_PATCH);

  writeFileSync(join(profile.profileDir, "cordis.patch.yml"), `${USER_PATCH}- id: nda-harness\n  disabled: true\n`);
  assert.equal(diagnose(options).enabled, false);
  writeFileSync(join(profile.profileDir, "cordis.patch.yml"), USER_PATCH);
});

test("S-09 without memory or credentials the workflow falls back locally", { timeout: 300_000 }, async () => {
  const report = await drive(profile, { steps: session });
  assert.match(workflow(report), /NDA workflow L2/);
  assert.match(workflow(report), /NDA classifier: fallback/);
  assert.equal(report.steps[1].memoryLoaded, false);
  assert.ok(!report.steps[1].tools.some((tool) => tool.includes("openviking")));
  assert.ok(!report.steps[1].skills.some((skill) => /^(openviking|ov)-/.test(skill)));
  assert.equal(report.requests[0].model, "fixture-model");
  assert.ok(!existsSync(join(profile.home, ".openviking")));
  assert.ok(!readdirSync(profile.env.DSH_HOME).some((name) => /viking/i.test(name)));
});

test("a project .env cannot supply the classifier endpoint", { timeout: 300_000 }, async () => {
  const jev = await fakeJev();
  const dotenv = join(profile.work, ".env");
  writeFileSync(dotenv, Object.entries(jev.env).map(([k, v]) => `${k}=${v}`).join("\n") + "\n");
  try {
    const report = await drive(profile, { steps: session });
    assert.equal(jev.calls.length, 0);
    assert.match(workflow(report), /NDA classifier: fallback/);
  } finally {
    writeFileSync(dotenv, "");
    await jev.close();
  }
});

test("the user's DSH home .env can configure the classifier", { timeout: 300_000 }, async () => {
  const jev = await fakeJev();
  const dotenv = join(profile.env.DSH_HOME, ".env");
  writeFileSync(dotenv, Object.entries(jev.env).map(([k, v]) => `${k}=${v}`).join("\n") + "\n");
  try {
    const report = await drive(profile, { steps: session });
    assert.equal(jev.calls.length, 1);
    assert.match(workflow(report), /NDA workflow L1/);
  } finally {
    writeFileSync(dotenv, "");
    await jev.close();
  }
});

test("S-10 the official OpenViking plugin coexists offline", { timeout: 300_000 }, async () => {
  const packed = JSON.parse(execFileSync("npm", ["pack", `${MEMORY}@1.0.13`, "--ignore-scripts", "--json", "--pack-destination", profile.root], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }));
  const added = await profile.dsh(["plugin", "--profile", "web", "add", join(profile.root, packed[0].filename)]);
  assert.equal(added.code, 0, added.stderr);
  const seen = [];
  const server = createServer((req, res) => { seen.push(`${req.method} ${req.url}`); res.writeHead(503); res.end("{}"); });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const endpoint = `http://127.0.0.1:${server.address().port}`;
  try {
    const report = await drive(profile, {
      scripts: { "fixture-main": [{ calls: [{ name: "nda_delegate", args: { role: "nda-reviewer", intent: "Check" } }] }] },
      steps: session,
    }, {
      env: { OPENVIKING_AUTO_CAPTURE: "0", OPENVIKING_SKIP_SUBAGENT_SESSIONS: "1", OPENVIKING_URL: endpoint, OPENVIKING_BASE_URL: endpoint },
      patch: `- id: openviking-memory-runtime\n  config:\n    endpoint: ${endpoint}\n    autoCapture: false\n    mcpEnabled: false\n`,
    });
    assert.equal(report.steps[1].memoryLoaded, true);
    assert.match(workflow(report), /NDA workflow L2/);
    assert.ok(report.steps[1].commands.includes("develop"));
    const delegated = report.events.find((e) => e.type === "tools/result" && e.name === "nda_delegate");
    assert.equal(delegated.isError, false, delegated.text);
    assert.equal(diagnose(options).memory, "official-plugin-present");
    assert.equal(profile.manifest().dsh.profile.bundles.filter((b) => b === MEMORY).length, 1);
  } finally {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }
});

test("removal restores the profile and keeps other plugins and settings", { timeout: 300_000 }, async () => {
  assert.equal(remove(options).changed, true);
  assert.equal(remove(options).changed, false);
  const manifest = profile.manifest();
  assert.ok(!manifest.dsh.profile.bundles.includes("nda-harness-dsh"));
  assert.equal(manifest.dependencies["nda-harness-dsh"], undefined);
  assert.ok(manifest.dsh.profile.bundles.includes(MEMORY));
  assert.equal(userPatch(), USER_PATCH);
  assert.equal(diagnose(options).installed, false);
  const dump = await profile.dsh(["--profile", "web", "--dump-config"]);
  assert.doesNotMatch(dump.stdout, /id: nda-harness/);
  assert.match(dump.stdout, /model: fixture-model/);
});
