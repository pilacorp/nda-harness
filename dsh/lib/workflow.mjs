import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isSensitive, sanitizeRequest } from "../core/sanitize.mjs";
import { messageText } from "./routing.mjs";
import { createScheduler, jobFor } from "./schedule.mjs";

export const ASSETS = fileURLToPath(new URL("../assets/", import.meta.url));
export const DELEGATE_TOOL = "nda_delegate";
export const ORCHESTRATOR = "nda-orchestrator";
export const CHILD_ROLES = ["nda-spec-author", "nda-explorer", "nda-developer", "nda-reviewer"];
export const ROLES = [ORCHESTRATOR, ...CHILD_ROLES];
export const ENTRY_POINTS = ["develop", "review", "verify"];
export const DEFAULT_PRESETS = ["standard", "cordis"];

const READ_ONLY = ["read", "read_image", "glob", "grep", "skill"];
const OV_PREFIX = "mcp__openviking__";
const OV_READS = new Set(["search", "find", "read", "list", "tree", "grep", "glob", "stat", "abstract", "overview", "session_history", "search_experience", "read_experience", "rule_search"]);
export const MEMORY_WRITES = ["remember", "write", "edit", "rm", "mv", "cp", "mkdir", "forget", "add_resource", "add_skill", "link", "unlink", "commit", "batch_write", "set_tags", "batch_set_tags", "reindex", "privacy_upsert", "invoke_mcp_tool"].map((tool) => `${OV_PREFIX}${tool}`);
export const DELEGATION_TOOLS = ["subagent", "subagent_fork", "send_message", "interrupt_agent", "team_task_create", "team_task_update"];
const OV_SKILL = /^(openviking|ov)-/;
const DELEGATION = /^(subagent|subagent_.*|nda_delegate|send_message|interrupt_agent|team_task_.*|session_send_message)$/;
const SHELL = /^(bash|pwsh|terminal_.*|user_terminal_.*|job_.*|cua_.*|plugin_manager|plugin_market|enter_worktree|exit_worktree|change_host)$/;

export const PERMISSIONS = {
  "nda-orchestrator": { kind: "lead" },
  "nda-spec-author": { kind: "allow", tools: [...READ_ONLY, "write", "edit", "apply_patch", "todo_write"] },
  "nda-explorer": { kind: "allow", tools: READ_ONLY },
  "nda-developer": { kind: "deny", deny: ["ask_user_question", "create_goal", "update_goal", "schedule_create", "schedule_edit", "plugin_manager", "plugin_market", "exit_plan_mode", "cua_run_code", "change_host"] },
  "nda-reviewer": { kind: "allow", tools: READ_ONLY },
};

export const HANDOFFS = {
  "nda-spec-author": ["intent", "decisions"],
  "nda-explorer": ["question"],
  "nda-developer": ["spec", "constraints"],
  "nda-reviewer": ["intent", "spec", "diff", "tests"],
};
const FIELD_LABELS = {
  intent: "Intent",
  decisions: "Relevant decisions",
  question: "Read-only question",
  spec: "Spec",
  constraints: "Repository constraints",
  diff: "Diff",
  tests: "Test results",
};
const MAX_FIELD = 60_000;

export function parseMarkdown(text) {
  const match = /^---\n([\s\S]*?)\n---\n?/.exec(text);
  if (!match) return { meta: {}, body: text.trim() };
  const meta = {};
  for (const line of match[1].split("\n")) {
    const field = /^([A-Za-z][\w-]*):\s*(.+)$/.exec(line);
    if (!field) continue;
    let value = field[2].trim();
    if (value.startsWith('"') && value.endsWith('"')) {
      try { value = JSON.parse(value); } catch { value = value.slice(1, -1); }
    }
    meta[field[1]] = value;
  }
  return { meta, body: text.slice(match[0].length).trim() };
}

export function loadAssets(root = ASSETS) {
  const read = (rel) => parseMarkdown(readFileSync(join(root, rel), "utf8"));
  const roles = Object.fromEntries(ROLES.map((name) => [name, read(`roles/${name}.md`)]));
  const commands = Object.fromEntries(ENTRY_POINTS.map((name) => [name, read(`commands/${name}.md`)]));
  const templates = Object.fromEntries(["spec.md", "plan.md", "task-report.md"].map((name) => [name, readFileSync(join(root, "templates", name), "utf8")]));
  const skills = [];
  for (const dir of ["skills", "vendor/superpowers/skills"]) {
    const base = join(root, dir);
    for (const entry of readdirSync(base, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (!entry.isDirectory()) continue;
      const path = join(base, entry.name, "SKILL.md");
      const { meta, body } = parseMarkdown(readFileSync(path, "utf8"));
      if (!meta.name || !meta.description) continue;
      skills.push({ name: meta.name, description: meta.description, content: body, path, dir: join(base, entry.name) });
    }
  }
  return { root, roles, commands, templates, skills };
}

const CHILD_ID = /^nda-harness--(spec-author|explorer|developer|reviewer)--[0-9a-f-]{36}$/;

export function childIdFor(role) {
  if (!CHILD_ROLES.includes(role)) throw new Error(`Unknown NDA child role: ${role}`);
  return `nda-harness--${role.slice(4)}--${randomUUID()}`;
}

export function childRoleOf(sessionId) {
  const match = CHILD_ID.exec(String(sessionId || ""));
  return match ? `nda-${match[1]}` : "";
}

export function isChildSession(session) {
  const header = session?.header || {};
  return header.origin === "subagent" || Number(header.delegationDepth || 0) > 0;
}

/** Resolve the NDA role of a session. Descendants of a child role inherit its limits. */
export function roleOf(session, { preset, presets = DEFAULT_PRESETS, lookup } = {}) {
  if (!session) return "";
  const own = childRoleOf(session.id);
  if (own) return own;
  const header = session.header || {};
  let parent = header.parentSession;
  for (let depth = 0; parent && depth < 16; depth += 1) {
    const inherited = childRoleOf(parent);
    if (inherited) return inherited;
    parent = lookup?.(parent)?.header?.parentSession;
  }
  if (isChildSession(session) || header.origin === "side") return "";
  const active = preset ?? header.agentPreset;
  if (active && !presets.includes(active)) return "";
  return ORCHESTRATOR;
}

function isOvTool(name) {
  return name.startsWith(OV_PREFIX);
}

/** Return a denial reason, or undefined when the role may run the tool. */
export function toolDenial(role, name, args = {}, { delegation = true } = {}) {
  const policy = PERMISSIONS[role];
  if (!policy) return undefined;
  const deny = (why) => `NDA Harness: ${role} cannot use ${name} (${why}).`;
  if (policy.kind === "lead") {
    if (delegation && /^subagent(_.*)?$/.test(name)) return deny(`use ${DELEGATE_TOOL} with an NDA role`);
    if (isOvTool(name) && !OV_READS.has(name.slice(OV_PREFIX.length))) return deny("model-initiated memory writes are disabled");
    return undefined;
  }
  if (DELEGATION.test(name)) return deny("child roles cannot delegate or message other agents");
  if (isOvTool(name)) return deny("child roles cannot use memory tools");
  if (name === "skill" && OV_SKILL.test(String(args?.name || ""))) return deny("child roles cannot load memory skills");
  if (policy.kind === "allow") {
    return policy.tools.includes(name) ? undefined : deny(SHELL.test(name) ? "shell access is disabled" : "outside this role's tool allowlist");
  }
  return policy.deny.includes(name) ? deny("outside this role's scope") : undefined;
}

function cleanField(value) {
  let text = String(value ?? "").replace(/<(openviking-context|system-reminder)\b[^>]*>[\s\S]*?(<\/\1>|$)/gi, "").trim();
  text = text.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, "[redacted]");
  text = text.replace(/\b(password|passwd|secret|api[_-]?key|token|authorization)\b(\s*[:=]\s*)\S+/gi, "$1$2[redacted]");
  text = text.replace(/(sk-[A-Za-z0-9_-]{8,}|ovrk_[A-Fa-f0-9]{16,}|Bearer\s+[A-Za-z0-9._\-]{8,})/g, "[redacted]");
  if (isSensitive(text)) text = sanitizeRequest(text, MAX_FIELD);
  return text.length > MAX_FIELD ? `${text.slice(0, MAX_FIELD)}\n[truncated]` : text;
}

function listedFiles(files) {
  if (files === undefined || files === "") return [];
  if (!Array.isArray(files) || files.some((item) => typeof item !== "string")) {
    throw new Error("nda-developer files must be a list of paths.");
  }
  return files.map((item) => cleanField(item)).filter(Boolean);
}

export function reviewEvidence(args = {}) {
  return ["intent", "spec", "diff", "tests"].map((key) => cleanField(args[key])).join("\n");
}

export function buildHandoff(role, args = {}) {
  const fields = HANDOFFS[role];
  if (!fields) throw new Error(`role must be one of: ${CHILD_ROLES.join(", ")}`);
  const allowed = new Set(["role", "description", ...fields]);
  if (role === "nda-developer") allowed.add("files");
  if (role === "nda-reviewer") allowed.add("phase");
  const extra = Object.keys(args).filter((key) => !allowed.has(key) && args[key] !== undefined && args[key] !== "");
  if (extra.length) throw new Error(`${role} accepts only ${fields.join(", ")}; remove ${extra.join(", ")}.`);
  if (role === "nda-reviewer" && args.phase !== undefined && args.phase !== "" && args.phase !== "spec" && args.phase !== "code") {
    throw new Error("nda-reviewer phase must be spec or code.");
  }
  const source = { ...args };
  if (role === "nda-developer") {
    const files = listedFiles(args.files);
    if (files.length) {
      source.constraints = [cleanField(args.constraints), `Write scope:\n${files.join("\n")}`].filter(Boolean).join("\n\n");
    }
  }
  const parts = fields
    .map((key) => [key, cleanField(source[key])])
    .filter(([, value]) => value)
    .map(([key, value]) => `## ${FIELD_LABELS[key]}\n${value}`);
  if (!parts.length) throw new Error(`${role} needs at least one of: ${fields.join(", ")}.`);
  return parts.join("\n\n");
}

export function roleInstructions(assets, role, { delegation = true } = {}) {
  const entry = assets.roles[role];
  if (!entry) return "";
  const lines = [`NDA role: ${role}.`, entry.body];
  if (role === ORCHESTRATOR) {
    lines.push(delegation
      ? `Delegate with \`${DELEGATE_TOOL}\` (role: ${CHILD_ROLES.join(", ")}). It returns the child's final answer. Templates live in ${join(assets.root, "templates")}.`
      : "DSH subagents are unavailable in this profile. Do L1 work directly and report that independent review is unavailable.");
    lines.push("L1 work stays in this session. For L2 and L3, list the files, contracts, inputs, dependencies and acceptance checks before writing. Prefer one response with several nda_delegate calls when at least two parts are independent. Keep at most three concurrent children on this parent. Independent reads may run together. Freeze contracts before splitting writers. Pass files with each developer call. Disjoint verified files may run together. Missing, overlapping, dependent or unverified scopes write sequentially. Keep shared files, lockfiles, integration and regression in the parent. If a child fails, inspect partial work and block dependents. Children cannot delegate. Declared-file locks are not a sandbox for arbitrary shell writes. DSH provides no worktree isolation.");
    lines.push("L2 needs one independent code review. L3 needs a spec review and a code review. Pass phase as spec or code. Each phase allows two logical reviews in one user turn, including one recheck after a fix. Do not repeat the same evidence. A technical retry when a reviewer is unavailable does not consume a second logical review. Never invent a PASS or skip a remaining blocker.");
    lines.push("Superpowers skills keep their upstream wording. Map their tool names to the DSH equivalents: read, write, edit, glob, grep, bash, skill, todo_write, ask_user_question and nda_delegate.");
  } else if (role === "nda-spec-author") {
    lines.push(`Use the spec template at ${join(assets.root, "templates/spec.md")}.`);
  }
  return lines.join("\n\n");
}

export function commandPrompt(assets, name, input = "") {
  const entry = assets.commands[name];
  const body = entry.body.split("\n\nIf slash commands are unavailable")[0].trim();
  const value = String(input || "").trim();
  const fallback = {
    develop: "",
    review: "the current intent, spec, diff, and test results",
    verify: "every AC with fresh command output",
  }[name];
  if (!value && !fallback) return "";
  return body.replace("$ARGUMENTS", () => value || fallback);
}

export function promptEquivalent(assets, name) {
  const tail = assets.commands[name].body.split("If slash commands are unavailable, paste this prompt instead:")[1] || "";
  return tail.trim().replace(/^`|`$/g, "");
}

export function createSkillProvider(assets, name = "nda-harness") {
  const byName = new Map(assets.skills.map((skill) => [skill.name, skill]));
  const summary = (skill) => ({
    name: skill.name,
    description: skill.description,
    path: skill.path,
    invocation: { modelInvocable: true, userInvocable: true },
    source: "bundled",
    provider: name,
    resourceBase: { kind: "directory", path: skill.dir },
  });
  return {
    name,
    list: async () => assets.skills.map((skill) => ({ ...summary(skill), rank: 600, locator: skill.name })),
    get: async (candidate) => {
      const skill = byName.get(candidate?.locator);
      return skill ? { ...summary(skill), content: skill.content } : undefined;
    },
  };
}

async function runChild({ subagents, parent, role, prompt, label, signal, provider = "spawn" }) {
  const backend = subagents.getProvider(provider);
  if (!backend || backend.continuable !== true || backend.inheritsParentContext) {
    throw new Error("NDA delegation needs the local spawn subagent provider.");
  }
  const childId = childIdFor(role);
  const maxDepth = subagents.resolveMaxDepth?.();
  const activation = await subagents.startActivation({
    provider,
    childId,
    label: label || role,
    prompt: [{ type: "text", text: prompt }],
    parent,
    signal,
    delivery: "caller",
    ...(maxDepth !== undefined && backend.capabilities?.depthLimit ? { maxDepth } : {}),
  });
  const abort = () => { activation.dispose().catch(() => {}); };
  signal.addEventListener("abort", abort, { once: true });
  try {
    const result = await activation.result;
    return { childId, stopReason: result.stopReason, output: messageText({ content: result.output }), diagnostic: result.diagnostic };
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

/** Run one child role. A failed reviewer is retried once, then reported as degraded. */
export async function delegate(options) {
  const { role, args, signal } = options;
  const prompt = buildHandoff(role, args);
  const label = String(args.description || role).slice(0, 80);
  const attempts = role === "nda-reviewer" ? 2 : 1;
  let last;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    signal.throwIfAborted();
    try {
      last = await runChild({ ...options, prompt, label });
    } catch (error) {
      signal.throwIfAborted();
      last = { stopReason: "error", output: "", diagnostic: error instanceof Error ? error.message : String(error) };
    }
    signal.throwIfAborted();
    if (last.stopReason === "completed" && last.output.trim()) {
      return { role, status: "completed", attempts: attempt, output: last.output };
    }
  }
  const reason = `${last.stopReason}${last.diagnostic ? `: ${last.diagnostic}` : ""}`;
  if (role === "nda-reviewer") {
    return {
      role,
      status: "degraded",
      attempts,
      output: `Independent review unavailable after ${attempts} attempts (${reason}). Report degraded self-review and unresolved risks. Never invent a PASS.`,
    };
  }
  throw new Error(`${role} failed (${reason}).${last.output ? `\nPartial output:\n${last.output}` : ""}`);
}

export function createDelegateTool({ subagents, roleFor, cwdFor, turnFor, scheduler } = {}) {
  const owned = scheduler || createScheduler();
  const properties = {
    role: { type: "string", enum: CHILD_ROLES, description: "NDA child role to start in a fresh context." },
    description: { type: "string", description: "Short label for the delegated task." },
  };
  for (const [key, label] of Object.entries(FIELD_LABELS)) {
    const users = CHILD_ROLES.filter((role) => HANDOFFS[role].includes(key));
    properties[key] = { type: "string", description: `${label}. Accepted by ${users.join(", ")}.` };
  }
  properties.files = {
    type: "array",
    items: { type: "string" },
    description: "Declared write paths for nda-developer. Omit to run that writer exclusively. Other roles must not pass files.",
  };
  properties.phase = {
    type: "string",
    enum: ["spec", "code"],
    description: "Review stage for nda-reviewer. Use spec or code. Older calls may omit phase.",
  };
  return {
    name: DELEGATE_TOOL,
    host: "independent",
    description: "Start an NDA child role in a fresh, isolated context and wait for its final answer. "
      + "Pass only that role's handoff fields: nda-spec-author (intent, decisions), nda-explorer (question), "
      + "nda-developer (spec, constraints, optional files), nda-reviewer (intent, spec, diff, tests, optional phase). "
      + "Never include credentials, transcripts or memory. Independent readers may overlap. "
      + "Developers overlap only when files lists are present, verified and disjoint. "
      + "Missing or overlapping write scopes run sequentially. At most three children run on one parent.",
    parameters: { type: "object", properties, required: ["role"], additionalProperties: false },
    output: {
      schema: {
        type: "object",
        properties: {
          role: { type: "string" },
          status: { type: "string" },
          attempts: { type: "integer" },
          output: { type: "string" },
        },
        required: ["role", "status", "attempts", "output"],
        additionalProperties: false,
      },
      render: (_args, value) => [{ type: "text", text: `${value.role} (${value.status}):\n${value.output}` }],
    },
    isConcurrencySafe: () => true,
    scheduler: owned,
    async execute(args, exec) {
      const parent = exec.agent;
      if (!parent || roleFor(parent) !== ORCHESTRATOR) throw new Error(`${DELEGATE_TOOL} is available only to ${ORCHESTRATOR}.`);
      if (!args || typeof args !== "object") throw new Error("Expected an arguments object.");
      const parentId = String(parent.session?.id || "");
      const cwd = cwdFor?.(exec) || parent.session?.header?.cwd || process.cwd();
      const turn = turnFor?.(exec) ?? exec.turn ?? 0;
      let admitted;
      if (args.role === "nda-reviewer") {
        admitted = owned.admitReview(parentId, turn, args.phase, reviewEvidence(args));
        if (!admitted.ok && admitted.reason === "repeat") {
          throw new Error("nda-reviewer cannot repeat the same evidence in this turn.");
        }
        if (!admitted.ok) {
          return {
            role: "nda-reviewer",
            status: "blocked",
            attempts: 0,
            output: "Review budget exhausted for this stage in the current user turn. Remaining blockers are unresolved. Do not invent a PASS.",
          };
        }
      }
      let release;
      try {
        release = await owned.acquire(parentId, jobFor(args.role, args, cwd), exec.signal);
        return await delegate({ subagents, parent, role: args.role, args, signal: exec.signal });
      } catch (error) {
        if (admitted?.ok && !release) owned.refundReview(parentId, turn, args.phase, reviewEvidence(args));
        throw error;
      } finally {
        release?.();
      }
    },
  };
}
