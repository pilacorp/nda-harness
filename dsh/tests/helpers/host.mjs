import { execFile, execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { build, stage } from "../../scripts/build.mjs";

const run = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
export const DSH_VERSION = "0.4.0-rc.1";
export const PNPM_VERSION = "10.34.10";

export function tempDir(prefix = "nda-dsh-") {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}

/** Install the pinned DSH CLI and pnpm into a temp cache shared by the test files. */
export function hostInstall() {
  const root = process.env.NDA_DSH_HOST_DIR || join(realpathSync(tmpdir()), `nda-dsh-host-${DSH_VERSION}`);
  const manifest = join(root, "node_modules/@deepseek-ai/dsh/package.json");
  const ready = () => existsSync(manifest) && JSON.parse(readFileSync(manifest, "utf8")).version === DSH_VERSION
    && existsSync(join(root, "node_modules/.bin/pnpm"));
  if (!ready()) {
    const scratch = tempDir("nda-dsh-install-");
    writeFileSync(join(scratch, "package.json"), '{"private":true}');
    execFileSync("npm", ["install", "--no-audit", "--no-fund", "--ignore-scripts", `@deepseek-ai/dsh@${DSH_VERSION}`, `pnpm@${PNPM_VERSION}`], {
      cwd: scratch, stdio: "pipe", timeout: 600_000,
    });
    try { renameSync(scratch, root); } catch { rmSync(scratch, { recursive: true, force: true }); }
    if (!ready()) throw new Error(`Could not install @deepseek-ai/dsh@${DSH_VERSION}`);
  }
  return root;
}

export function stagedPackage() {
  const root = tempDir("nda-dsh-stage-");
  const dir = join(root, "package");
  mkdirSync(dir);
  stage(dir);
  return {
    dir,
    load: (rel) => import(pathToFileURL(join(dir, rel)).href),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

export function tarball(dir) {
  return build({ outDir: dir });
}

export function createProfile(extraEnv = {}) {
  const host = hostInstall();
  const root = tempDir("nda-dsh-profile-");
  const home = join(root, "home");
  const work = join(root, "work");
  mkdirSync(home);
  mkdirSync(work);
  const env = {
    PATH: [join(host, "node_modules/.bin"), dirname(process.execPath), "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":"),
    HOME: home,
    DSH_HOME: join(home, ".dsh"),
    DSH_AGENTS_HOME: join(home, ".agents"),
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_DATA_HOME: join(home, ".local/share"),
    XDG_CACHE_HOME: join(home, ".cache"),
    XDG_STATE_HOME: join(home, ".local/state"),
    TMPDIR: root,
    LANG: "en_US.UTF-8",
    DSH_TELEMETRY_DISABLED: "1",
    DSH_TELEMETRY_OTLP_URL: "http://127.0.0.1:9/v1/logs",
    DSH_PRODUCT_ANALYTICS_OTLP_URL: "http://127.0.0.1:9/v1/logs",
    npm_config_cache: join(root, "npm-cache"),
    npm_config_store_dir: join(root, "pnpm-store"),
    npm_config_update_notifier: "false",
    ...extraEnv,
  };
  const dsh = async (args, options = {}) => {
    try {
      const { stdout, stderr } = await run(join(host, "node_modules/.bin/dsh"), args, {
        cwd: work, env: { ...env, ...options.env }, timeout: options.timeout || 120_000, maxBuffer: 64 * 1024 * 1024,
      });
      return { code: 0, stdout, stderr };
    } catch (error) {
      return { code: error.code ?? 1, stdout: error.stdout || "", stderr: error.stderr || String(error) };
    }
  };
  const profileDir = join(env.DSH_HOME, "profiles/web");
  return {
    root, home, work, env, dsh, profileDir, host,
    manifest: () => JSON.parse(readFileSync(join(profileDir, "package.json"), "utf8")),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

/** Boot the disposable web profile with a scripted in-process model and return the driver's report. */
export async function drive(profile, scenario, { env = {}, patch = "", args = ["--profile", "web", "--no-open", "--port", "0"] } = {}) {
  const driver = join(profile.host, `nda-driver-${process.pid}-${Date.now()}.mjs`);
  copyFileSync(join(HERE, "driver.mjs"), driver);
  const input = join(profile.root, "scenario.json");
  const output = join(profile.root, "report.json");
  const overlay = join(profile.root, "driver.patch.yml");
  rmSync(output, { force: true });
  writeFileSync(input, JSON.stringify({ ...scenario, output }));
  const web = args[1] === "web" ? "- id: desktop-product-telemetry\n  disabled: true\n- id: product-analytics\n  disabled: true\n" : "";
  writeFileSync(overlay, `- id: session-title-llm
  disabled: true
${web}${patch}- insert:
    - id: nda-test-driver
      name: ${JSON.stringify(driver)}
      config:
        scenario: ${JSON.stringify(input)}
`);
  try {
    const result = await profile.dsh([args[0], args[1], "--patch", overlay, ...args.slice(2)], { env });
    if (!existsSync(output)) throw new Error(`Driver produced no report (exit ${result.code}): ${result.stderr.slice(-3000)}`);
    const report = JSON.parse(readFileSync(output, "utf8"));
    if (report.failure) throw new Error(report.failure);
    return { ...report, stderr: result.stderr };
  } finally {
    rmSync(driver, { force: true });
  }
}

export function answer(level = "L1", clarify = "no", confidence = 0.93) {
  return { answers: { level: { choice: level, confidence }, clarify: { choice: clarify, confidence: 0.91 } } };
}

export async function fakeJev(handler = () => answer()) {
  const calls = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", async () => {
      const body = Buffer.concat(chunks).toString("utf8");
      const call = { url: req.url, headers: req.headers, body, json: JSON.parse(body || "{}") };
      calls.push(call);
      const reply = await handler(call, calls.length);
      if (reply === undefined) return;
      res.writeHead(reply.status || 200, { "content-type": "application/json", ...reply.headers });
      res.end(JSON.stringify(reply.status ? {} : reply));
    });
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base,
    calls,
    env: { OMNIROUTE_BASE_URL: base, OMNIROUTE_API_KEY: "fixture-omni-key", NDA_DECISION_ALLOW_LOOPBACK: "1", NDA_DECISION_TIMEOUT_MS: "2000" },
    close: () => new Promise((done) => { server.closeAllConnections(); server.close(done); }),
  };
}
