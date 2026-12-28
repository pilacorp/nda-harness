// Install, diagnose and remove the NDA Harness bundle in one DSH profile.
// Usage: node dsh/scripts/profile.mjs <install|diagnose|remove> --profile <name> [--dsh <path>] [--tarball <path>]
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const PACKAGE = "nda-harness-dsh";
const MEMORY = "@openviking/dsh-memory-plugin";
const DSH_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function dsh(bin, args, env) {
  const result = spawnSync(bin, args, { encoding: "utf8", env, maxBuffer: 64 * 1024 * 1024 });
  if (result.error) throw new Error(`Cannot run ${bin}: ${result.error.message}`);
  return { code: result.status ?? 1, stdout: result.stdout || "", stderr: result.stderr || "" };
}

function profileManifest(env, profile) {
  const home = env.DSH_HOME || join(env.HOME || homedir(), ".dsh");
  const path = join(home, "profiles", profile, "package.json");
  return existsSync(path) ? { path, data: JSON.parse(readFileSync(path, "utf8")) } : { path, data: undefined };
}

function installedVersion(manifestPath) {
  const path = join(dirname(manifestPath), "node_modules", PACKAGE, "package.json");
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")).version : undefined;
}

export function diagnose({ bin = "dsh", profile, env = process.env }) {
  const version = dsh(bin, ["--version"], env).stdout.trim();
  const { path, data } = profileManifest(env, profile);
  const bundles = data?.dsh?.profile?.bundles || [];
  const installed = Boolean(data?.dependencies?.[PACKAGE]);
  const report = {
    dsh: version,
    compatible: /^0\.4\.\d+/.test(version),
    profile,
    profileExists: Boolean(data),
    installed,
    enabled: bundles.includes(PACKAGE),
    version: installed ? installedVersion(path) : undefined,
    classification: env.NDA_DECISION_ENABLED === "0" ? "disabled" : env.OMNIROUTE_BASE_URL && env.OMNIROUTE_API_KEY ? "configured" : "local-fallback",
    memory: bundles.includes(MEMORY) ? "official-plugin-present" : "absent",
  };
  if (installed && profile !== "desktop") {
    const dump = dsh(bin, ["--profile", profile, "--dump-config"], env);
    const row = /^- id: nda-harness\n((?: {2}.*\n?)*)/m.exec(dump.stdout);
    report.composed = Boolean(row);
    if (row && /^ {2}disabled: true/m.test(row[1])) report.enabled = false;
  }
  return report;
}

export function install({ bin = "dsh", profile, tarball, env = process.env }) {
  const { data } = profileManifest(env, profile);
  if (data?.dependencies?.[PACKAGE]) return { changed: false, message: `${PACKAGE} is already installed in ${profile}. Remove it before upgrading.` };
  const manifest = JSON.parse(readFileSync(join(DSH_ROOT, "package.json"), "utf8"));
  const archive = resolve(tarball || join(DSH_ROOT, "dist", `${PACKAGE}-${manifest.version}.tgz`));
  if (!existsSync(archive)) throw new Error(`Missing ${archive}. Run node dsh/scripts/build.mjs first.`);
  const result = dsh(bin, ["plugin", "--profile", profile, "add", archive], env);
  if (result.code !== 0) throw new Error(`Install failed: ${result.stderr.trim() || result.stdout.trim()}`);
  return { changed: true, message: `Installed ${PACKAGE} in ${profile}.` };
}

export function remove({ bin = "dsh", profile, env = process.env }) {
  const { data } = profileManifest(env, profile);
  if (!data?.dependencies?.[PACKAGE]) return { changed: false, message: `${PACKAGE} is not installed in ${profile}.` };
  const result = dsh(bin, ["plugin", "--profile", profile, "remove", PACKAGE], env);
  if (result.code !== 0) throw new Error(`Removal failed: ${result.stderr.trim() || result.stdout.trim()}`);
  return { changed: true, message: `Removed ${PACKAGE} from ${profile}.` };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { profile: { type: "string" }, dsh: { type: "string", default: "dsh" }, tarball: { type: "string" } },
  });
  const action = { install, diagnose, remove }[positionals[0]];
  if (!action || !values.profile) {
    console.error("Usage: node dsh/scripts/profile.mjs <install|diagnose|remove> --profile <name> [--dsh <path>] [--tarball <path>]");
    process.exit(2);
  }
  try {
    const result = action({ bin: values.dsh, profile: values.profile, tarball: values.tarball });
    console.log(result.message ?? JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
