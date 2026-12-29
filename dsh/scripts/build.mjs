// Materialize the shared NDA decision core and workflow assets into a
// self-contained DSH bundle. The OpenCode pack stays the canonical source.
import { execFileSync } from "node:child_process";
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const DSH_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PACK_ROOT = resolve(DSH_ROOT, "../opencode");

export const CORE_MODULES = ["select", "sanitize", "risk", "policy", "jev", "workflow", "numbered-write"];
export const ROLES = ["nda-orchestrator", "nda-spec-author", "nda-explorer", "nda-developer", "nda-reviewer"];
export const COMMANDS = ["develop", "review", "verify"];
export const TEMPLATES = ["spec.md", "plan.md", "task-report.md"];
const RUNTIME_FILES = ["package.json", "index.mjs", "cordis.patch.yml", "icon.svg", "README.md", "locale/en.json"];
const LIB_FILES = ["routing.mjs", "workflow.mjs", "tools.mjs", "coordinator.mjs", "schedule.mjs"];

function readRegular(path) {
  const info = lstatSync(path);
  if (!info.isFile()) throw new Error(`Refusing non-regular build input: ${path}`);
  return { data: readFileSync(path), mode: info.mode & 0o111 ? 0o755 : 0o644 };
}

function walk(root, rel = "") {
  const out = [];
  for (const entry of readdirSync(join(root, rel), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (entry.name.startsWith(".") || entry.name === "__pycache__" || entry.name === "node_modules") continue;
    const next = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isSymbolicLink()) throw new Error(`Refusing symlinked build input: ${join(root, next)}`);
    if (entry.isDirectory()) out.push(...walk(root, next));
    else if (entry.isFile()) out.push(next);
  }
  return out;
}

export function splitFrontMatter(text) {
  const match = /^---\n([\s\S]*?)\n---\n?/.exec(text);
  if (!match) return { meta: {}, body: text };
  const meta = {};
  for (const line of match[1].split("\n")) {
    const field = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (field && field[2]) meta[field[1]] = field[2].replace(/^"(.*)"$/, "$1");
  }
  return { meta, body: text.slice(match[0].length).trim() };
}

const TRANSLATIONS = [
  [/in OpenCode\b/g, "in DeepSeek Harness"],
  [/the `nda-decision` plugin/g, "the NDA Harness plugin"],
  [/Parallel writers need separate T3 worktrees and disjoint scopes; otherwise write sequentially\./g,
    "On DSH, parallel writers may run in the same turn when each nda_delegate lists disjoint files. DSH provides no worktree isolation. If scopes overlap, are missing, or cannot be verified, write sequentially."],
  [/Parallel writers need separate T3 worktrees and disjoint scopes\./g,
    "On DSH, parallel writers may run together when each lists disjoint files. DSH provides no worktree isolation."],
  [/If isolation is unavailable, write sequentially\./g,
    "If scopes overlap, are missing, or cannot be verified, write sequentially."],
  [/OpenViking is optional and opt-in\. After the pack is applied, the official plugin recalls context and captures session turns, including tool output\./g,
    "OpenViking is optional and separate. NDA Harness installs no memory client. If the official OpenViking plugin is installed, it owns recall and any capture the user enabled."],
  [/OpenViking capture is opt-in through pack apply\./g,
    "OpenViking is optional and installed separately through its official plugin."],
  [/Memory isolation is limited:[\s\S]*?report the limitation\./g,
    "Memory isolation is limited: NDA Harness denies OpenViking tools for this role, but an installed official OpenViking plugin can still recall or capture this child session unless its skip-subagent setting is on. If those tools are still reachable, ignore them and report the limitation."],
  [/Launch fresh subagents only when the selected workflow needs them\./g,
    "Launch fresh subagents with the `nda_delegate` tool only when the selected workflow needs them."],
  [/Launch a fresh `nda-reviewer`\./g, "Launch a fresh `nda-reviewer` with the `nda_delegate` tool."],
  [/3\. Implement directly or ask `nda-developer` once\./g,
    "3. Implement directly or delegate to one or more `nda-developer` children with `nda_delegate` when each lists disjoint files. Otherwise write sequentially. Keep at most three concurrent children."],
  [/4\. Ask `nda-developer` to implement with Superpowers TDD\./g,
    "4. Delegate to one or more `nda-developer` children with `nda_delegate` to implement disjoint file scopes with Superpowers TDD. Keep at most three concurrent children. If scopes overlap, are missing, or cannot be verified, write sequentially."],
  [/ask `nda-developer` once/g, "delegate to one or more `nda-developer` children with `nda_delegate` when each lists disjoint files"],
  [/Implement directly or delegate once\./g, "Implement directly, or delegate to one or more developers when each lists disjoint files. Otherwise write sequentially."],
  [/L3: write a detailed spec and plan\. Use independent spec and code reviews\./g,
    "L3: write a detailed spec and plan. Use independent spec and code reviews. Keep at most three concurrent children. Independent reads may run together. Freeze contracts before splitting writers."],
  [/Ask `nda-spec-author` for a spec/g, "Delegate to `nda-spec-author` with `nda_delegate` for a spec"],
  [/Start `nda-reviewer` on the spec/g, "Delegate the spec review to `nda-reviewer`"],
  [/Ask `nda-developer` to implement/g, "Delegate to one or more `nda-developer` children to implement disjoint file scopes"],
  [/For L2 and L3, write the final task report from `templates\/task-report\.md`\./g,
    "For L2 and L3, write the final task report from `templates/task-report.md` in the `nda-develop` skill directory."],
];

function translate(text) {
  return TRANSLATIONS.reduce((out, [from, to]) => out.replace(from, to), text);
}

function skillFile(name, description, body) {
  return `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n\n${body}\n`;
}

/** Write the staged bundle into `target` and return the sorted relative file list. */
export function stage(target, { dshRoot = DSH_ROOT, packRoot = PACK_ROOT } = {}) {
  const files = new Map();
  const add = (rel, source) => files.set(rel, readRegular(source));
  const put = (rel, text) => files.set(rel, { data: Buffer.from(text), mode: 0o644 });
  const text = (rel) => readRegular(join(packRoot, rel)).data.toString("utf8");

  for (const rel of RUNTIME_FILES) add(rel, join(dshRoot, rel));
  for (const rel of LIB_FILES) add(`lib/${rel}`, join(dshRoot, "lib", rel));
  for (const name of CORE_MODULES) add(`core/${name}.mjs`, join(packRoot, "plugins/nda-decision/lib", `${name}.mjs`));

  for (const role of ROLES) {
    const { meta, body } = splitFrontMatter(text(`agents/${role}.md`));
    put(`assets/roles/${role}.md`, `---\nname: ${role}\ndescription: ${JSON.stringify(meta.description)}\n---\n\n${translate(body)}\n`);
  }

  for (const command of COMMANDS) {
    const { meta, body } = splitFrontMatter(text(`commands/${command}.md`));
    put(`assets/commands/${command}.md`, `---\nname: ${command}\ndescription: ${JSON.stringify(meta.description)}\n---\n\n${translate(body)}\n`);
    const skill = `nda-${command}`;
    const parsed = splitFrontMatter(text(`skills/${skill}/SKILL.md`));
    put(`assets/skills/${skill}/SKILL.md`, skillFile(skill, translate(parsed.meta.description), translate(parsed.body)));
  }

  for (const name of TEMPLATES) {
    const body = translate(text(`templates/${name}`));
    put(`assets/templates/${name}`, body);
    put(`assets/skills/nda-develop/templates/${name}`, body);
  }

  const vendor = join(packRoot, "vendor/superpowers");
  for (const rel of walk(vendor)) add(`assets/vendor/superpowers/${rel}`, join(vendor, rel));

  const names = [...files.keys()].sort();
  for (const rel of names) {
    const path = join(target, rel);
    mkdirSync(dirname(path), { recursive: true });
    const { data, mode } = files.get(rel);
    writeFileSync(path, data);
    chmodSync(path, mode);
  }
  return names;
}

/** Build the tarball under `outDir` and return its absolute path. */
export function build({ outDir = join(DSH_ROOT, "dist") } = {}) {
  const scratch = mkdtempSync(join(tmpdir(), "nda-dsh-build-"));
  try {
    const staged = join(scratch, "package");
    mkdirSync(staged);
    stage(staged);
    mkdirSync(outDir, { recursive: true });
    const output = execFileSync("npm", ["pack", "--ignore-scripts", "--json", "--pack-destination", resolve(outDir)], {
      cwd: staged,
      encoding: "utf8",
      env: { ...process.env, npm_config_cache: join(scratch, "npm-cache"), npm_config_update_notifier: "false" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    return join(resolve(outDir), JSON.parse(output)[0].filename);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  console.log(build());
}
