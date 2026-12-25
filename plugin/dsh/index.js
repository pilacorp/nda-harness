/**
 * Host half of the NDA Harness SDD bundle.
 *
 * Reads GitHub through the `gh` CLI already signed in on this machine and
 * caches the result where the Client half can read it. The browser cannot
 * reach GitHub itself, and an installed bundle cannot declare a Remote, so a
 * cache file is the bridge: this half writes, the page reads.
 *
 * Read-only against GitHub: every query is a read, and nothing is written to
 * the repository or to GitHub. No token is stored or logged; `gh` owns
 * authentication.
 *
 * Polling follows the shipped forge cadence rather than a flat timer:
 *   - ACTIVE_MS (2 min) while an issue has an open PR whose checks are pending
 *   - IDLE_MS   (5 min) otherwise
 *   - exponential backoff to MAX_BACKOFF_MS (10 min) after failures
 *   - nothing at all while no browser page is connected
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  watch as watchPath,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve as resolvePath } from 'node:path'
import { fileURLToPath } from 'node:url'
import { taskView } from './workflow.js'
import { listCheckouts } from './worktree-manager.js'
import { connectionStatus, panelSnapshot } from './openviking.js'

export { taskView }
export const name = 'nda-harness-host'
/**
 * `subprocess` is the only hard dependency: without it there is no way to run
 * `gh`. The live-page gate and the workspace list are read with `ctx.get` so
 * this half still activates in a composition that lacks them.
 */
export const inject = ['subprocess']
export const REFRESH_COMMAND = 'nda-harness-refresh'
const PATCH_RUNTIME = fileURLToPath(new URL('./runtime', import.meta.url))

async function runPatchRuntime(ctx, root, argv, signal) {
  const executable = await ctx.subprocess.resolveExecutable('python3', undefined, signal)
  const handle = ctx.subprocess.spawn({
    argv: [executable, '-m', 'nda_harness.patch_integration', ...argv],
    cwd: root,
    stdio: {
      stdin: 'ignore',
      stdout: { maxBytes: 512 * 1024 },
      stderr: { maxBytes: 32 * 1024 },
    },
    graceMs: 2_000,
    signal,
    env: {
      ...process.env,
      PYTHONPATH: WORKFLOW_RUNTIME,
      PYTHONDONTWRITEBYTECODE: '1',
      PYTHONIOENCODING: 'utf-8',
    },
  })
  await handle.done
  const stdout = handle.collected.stdout?.readFrom(0)
  try {
    return JSON.parse(String(stdout?.text || ''))
  } catch {
    return { status: 'blocked', reason: 'workflow_runtime_unavailable', kept_patch: true }
  }
}

function gitOutput(cwd, args) {
  return spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' })
}

function collectCheckoutDiff(checkoutPath) {
  const tracked = gitOutput(checkoutPath, ['diff', '--binary', 'HEAD'])
  let diff = tracked.status === 0 ? String(tracked.stdout || '') : ''
  const untracked = gitOutput(checkoutPath, ['ls-files', '--others', '--exclude-standard'])
  for (const name of String(untracked.stdout || '').split('\n').filter(Boolean)) {
    const extra = spawnSync('git', ['diff', '--binary', '--no-index', '--', '/dev/null', name], {
      cwd: checkoutPath,
      encoding: 'utf8',
    })
    if (extra.stdout) diff += extra.stdout
  }
  return diff
}

function collectWorkspacePatches(root) {
  const result = spawnSync('python3', ['-m', 'nda_harness.patch_integration', 'collect', '--project', root], {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...process.env,
      PYTHONPATH: PATCH_RUNTIME,
      PYTHONDONTWRITEBYTECODE: '1',
      PYTHONIOENCODING: 'utf-8',
    },
  })
  try {
    const collected = JSON.parse(String(result.stdout || ''))
    if (collected && Array.isArray(collected.patches)) return collected
  } catch {
    /* workspace collection keeps going with an empty patch list */
  }
  return { base: '', patches: [] }
}

export function collectReadyPatches(root, options = {}) {
  let resolved = ''
  try {
    resolved = realpathSync(root)
    if (!statSync(resolved).isDirectory()) resolved = ''
  } catch {
    resolved = typeof root === 'string' ? root : ''
  }
  if (!resolved) return { base: '', patches: [] }
  const project = {
    root: resolved,
    storeRoot: options.storeRoot || process.env.NDA_SCHEDULER_HOME || undefined,
  }
  const patches = []
  for (const checkout of listCheckouts(project)) {
    if (checkout.owner !== 'harness' || !checkout.path || !existsSync(checkout.path)) continue
    if (!checkout.dirty) continue
    const diff = collectCheckoutDiff(checkout.path)
    if (!String(diff || '').trim()) continue
    patches.push({
      id: String(checkout.leaseId || checkout.workItemId || 'checkout'),
      source: 'agent',
      agent_id: String(checkout.actor || checkout.leaseId || ''),
      scope: Array.isArray(checkout.scope) ? checkout.scope : [],
      diff,
    })
  }
  if (!patches.length) {
    const workspace = collectWorkspacePatches(resolved)
    if (Array.isArray(workspace.patches) && workspace.patches.length) {
      return {
        base: workspace.base || '',
        patches: workspace.patches,
      }
    }
  }
  const head = gitOutput(resolved, ['rev-parse', 'HEAD'])
  return {
    base: head.status === 0 ? String(head.stdout || '').trim() : '',
    patches,
  }
}

export async function integrateReadyPatches(ctx, root, request = {}, signal) {
  let resolved = ''
  try {
    resolved = realpathSync(root)
    if (!statSync(resolved).isDirectory()) resolved = ''
  } catch {
    resolved = typeof root === 'string' ? root : ''
  }
  if (!resolved) return { status: 'blocked', reason: 'missing_workspace', kept_patch: true }
  let incoming = request && typeof request === 'object' ? request : {}
  if (!Array.isArray(incoming.patches) || !incoming.patches.length) {
    incoming = { ...collectReadyPatches(resolved), ...incoming, patches: collectReadyPatches(resolved).patches }
  }
  if (!Array.isArray(incoming.patches) || !incoming.patches.length) {
    return { status: 'blocked', reason: 'missing_patches', kept_patch: true }
  }
  const requestPath = join(tmpdir(), 'nda-patch-prepare-' + Date.now() + '.json')
  writeFileSync(requestPath, JSON.stringify({
    base: incoming.base || '',
    patches: incoming.patches || [],
    current: resolved,
  }), { mode: 0o600 })
  try {
    const prepared = await runPatchRuntime(ctx, resolved, ['prepare', '--project', resolved, '--request', requestPath], signal)
    if (prepared.status === 'ready') {
      const applied = await runPatchRuntime(ctx, resolved, ['apply', '--project', resolved], signal)
      return { ...prepared, ...applied, prepared: prepared.status }
    }
    return prepared
  } finally {
    try { unlinkSync(requestPath) } catch { /* best-effort cleanup */ }
  }
}

const CACHE_VERSION = 1
const ACTIVE_MS = 120_000
const IDLE_MS = 300_000
const MAX_BACKOFF_MS = 600_000
const GH_TIMEOUT_MS = 30_000
const MAX_REPOS = 8
const MAX_PRS = 30
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024
/** Closed issues stay listed this long so a finished sprint is still readable. */
const RECENT_CLOSED_MS = 14 * 24 * 60 * 60 * 1000
/** Spec directories, in the order `pack/workflow.md` names them. */
const SPEC_DIRS = ['docs/sdd/', 'specs/', 'docs/superpowers/specs/']
const WORKFLOW_RUNTIME = fileURLToPath(new URL('./runtime', import.meta.url))
/**
 * Issue references in a pull request body. NDA spec PRs use `Refs #N` on
 * purpose, so that merging a spec does not close its issue; GitHub's own
 * `closingIssuesReferences` therefore resolves only the implementation PRs.
 */
const BODY_REF = /(?:closes|closed|close|fixes|fixed|fix|resolves|resolved|resolve|refs|ref|part of)\s+#([1-9][0-9]*)/gi
const REMOTE_URL = /url\s*=\s*(\S+)/
const ORIGIN_SECTION = /^\s*\[remote\s+"([^"]+)"\]\s*$/

const QUERY = `query($owner:String!,$name:String!,$me:String!,$prs:Int!) {
  repository(owner:$owner,name:$name) {
    nameWithOwner
    issues(first:25, filterBy:{assignee:$me}, orderBy:{field:UPDATED_AT,direction:DESC}) {
      nodes { number title url state updatedAt closedAt lastEditedAt
        labels(first:8){ nodes { name } }
        assignees(first:5){ nodes { login } } }
    }
    pullRequests(first:$prs, states:[OPEN,MERGED,CLOSED], orderBy:{field:UPDATED_AT,direction:DESC}) {
      nodes { number title url body headRefName isDraft state reviewDecision updatedAt
        closingIssuesReferences(first:5){ nodes { number } }
        files(first:100){ nodes { path } }
        latestReviews(first:10){ nodes { state author { login } } }
        commits(last:1){ nodes { commit { statusCheckRollup { state } } } } }
    }
  }
}`

/** The cache directory, under the private state root NDA Harness already uses. */
export function cacheDir() {
  return join(homedir(), '.nda-harness', 'dsh-sdd')
}

/** One cache file per workspace root, named by digest so no path leaks into a filename. */
export function cachePathFor(root) {
  return join(cacheDir(), createHash('sha256').update(root).digest('hex').slice(0, 32) + '.json')
}

/** Parse `owner/name` out of a GitHub remote URL; other hosts return undefined. */
export function repoFromRemote(url) {
  const text = String(url || '').trim()
  const match =
    /^(?:https?:\/\/|git:\/\/)(?:[^@/]*@)?github\.com\/(.+?)(?:\.git)?\/?$/i.exec(text) ||
    /^(?:ssh:\/\/)?(?:[^@/]*@)?github\.com[:/](.+?)(?:\.git)?\/?$/i.exec(text)
  if (!match) return undefined
  const parts = match[1].split('/').filter(Boolean)
  if (parts.length !== 2) return undefined
  if (parts.some(part => part === '.' || part === '..')) return undefined
  return { owner: parts[0], name: parts[1], nameWithOwner: parts[0] + '/' + parts[1] }
}

/** Read `origin` (preferred) or the first GitHub remote from a `.git/config`. */
export function repoFromGitConfig(text) {
  const remotes = new Map()
  let current = null
  for (const line of String(text || '').split('\n')) {
    const section = ORIGIN_SECTION.exec(line)
    if (section) {
      current = section[1]
      continue
    }
    if (/^\s*\[/.test(line)) {
      current = null
      continue
    }
    if (current === null) continue
    const url = REMOTE_URL.exec(line)
    if (url && !remotes.has(current)) remotes.set(current, url[1])
  }
  const ordered = [...remotes.entries()].sort(([a], [b]) =>
    a === 'origin' ? -1 : b === 'origin' ? 1 : 0,
  )
  for (const [, url] of ordered) {
    const repo = repoFromRemote(url)
    if (repo) return repo
  }
  return undefined
}

/** The checked-out branch of a worktree, read from `.git/HEAD` without Git. */
export function branchFromHead(text) {
  const match = /^ref:\s*refs\/heads\/(.+)$/m.exec(String(text || '').trim())
  return match ? match[1].trim() : ''
}

function readIfPresent(path) {
  try {
    return existsSync(path) ? readFileSync(path, 'utf8') : undefined
  } catch {
    return undefined
  }
}

/**
 * The repositories a workspace contains: its own root plus each child folder
 * that is a checkout. A `.git` file (a linked worktree) is followed one hop.
 */
export function discoverRepos(root, listDir) {
  const found = []
  const seen = new Set()
  const consider = prefix => {
    if (found.length >= MAX_REPOS) return
    const dir = prefix ? join(root, prefix) : root
    let gitDir = join(dir, '.git')
    const marker = readIfPresent(gitDir)
    if (marker !== undefined) {
      const pointer = /^gitdir:\s*(.+)$/m.exec(marker.trim())
      if (!pointer) return
      gitDir = resolvePath(dir, pointer[1].trim())
    }
    const config = readIfPresent(join(gitDir, 'config'))
    if (config === undefined) return
    const repo = repoFromGitConfig(config)
    if (!repo || seen.has(repo.nameWithOwner)) return
    seen.add(repo.nameWithOwner)
    found.push({
      prefix,
      dir,
      headPath: join(gitDir, 'HEAD'),
      branch: branchFromHead(readIfPresent(join(gitDir, 'HEAD'))),
      ...repo,
    })
  }
  consider('')
  for (const child of listDir(root)) consider(child)
  return found
}

/** Whether every changed path of a pull request lies in a spec directory. */
export function isSpecPr(paths) {
  return paths.length > 0 && paths.every(path => SPEC_DIRS.some(dir => path.startsWith(dir)))
}

const ISSUE_URL = /https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/([1-9][0-9]*)/i

/** GitHub issue named by a local task's `issue_url`, or null when none is linked. */
export function linkedIssue(task) {
  const match = ISSUE_URL.exec(typeof task?.issue_url === 'string' ? task.issue_url : '')
  if (!match) return null
  return { repo: match[1], number: Number(match[2]) }
}

/** A leftover local task is done once its linked GitHub issue is closed. */
export function shouldCompleteLocalTask(task, issueState) {
  if (!task || task.stage === 'completed' || !linkedIssue(task)) return false
  return String(issueState || '').toUpperCase() === 'CLOSED'
}

/**
 * Mark unfinished local tasks completed when their linked GitHub issue is closed.
 * `lookupIssue` returns the GitHub state for `{ repo, number }`.
 */
export async function completeClosedLocalTasks(projectRoot, lookupIssue) {
  const tasksDir = join(projectRoot, '.nda-harness', 'tasks')
  let names = []
  try {
    names = readdirSync(tasksDir, { withFileTypes: true })
      .filter(item => item.isDirectory() && !item.name.startsWith('.'))
      .map(item => item.name)
  } catch {
    return []
  }
  const closed = []
  for (const name of names) {
    const statePath = join(tasksDir, name, 'state.json')
    let state
    try {
      state = JSON.parse(readFileSync(statePath, 'utf8'))
    } catch {
      continue
    }
    const issue = linkedIssue(state)
    if (!issue || state.stage === 'completed') continue
    let issueState
    try {
      issueState = await lookupIssue(issue)
    } catch {
      continue
    }
    if (!shouldCompleteLocalTask(state, issueState)) continue
    const next = {
      ...state,
      stage: 'completed',
      revision: Number(state.revision || 0) + 1,
      updated_at: Math.floor(Date.now() / 1000),
      blocker_reason: null,
      pending_governance: null,
    }
    const temporary = statePath + '.' + process.pid + '.tmp'
    writeFileSync(temporary, JSON.stringify(next) + '\n', { mode: 0o600 })
    renameSync(temporary, statePath)
    closed.push(typeof state.task_id === 'string' ? state.task_id : name)
  }
  return closed
}

/** Issue numbers a pull request references, from GitHub's own link and its body. */
export function issuesOf(pr) {
  const numbers = new Set()
  for (const node of pr.closingIssuesReferences?.nodes ?? []) {
    if (Number.isSafeInteger(node?.number)) numbers.add(node.number)
  }
  const body = String(pr.body || '')
  BODY_REF.lastIndex = 0
  for (const match of body.matchAll(BODY_REF)) {
    const value = Number(match[1])
    if (Number.isSafeInteger(value)) numbers.add(value)
  }
  return [...numbers].sort((a, b) => a - b)
}

function reviewersOf(pr) {
  const out = []
  for (const node of pr.latestReviews?.nodes ?? []) {
    const login = node?.author?.login
    if (typeof login === 'string' && login) out.push({ login, state: String(node.state || '') })
  }
  return out
}

function prView(pr) {
  const paths = (pr.files?.nodes ?? []).map(node => String(node?.path || '')).filter(Boolean)
  const rollup = pr.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state
  return {
    number: pr.number,
    title: String(pr.title || ''),
    url: String(pr.url || ''),
    branch: String(pr.headRefName || ''),
    draft: pr.isDraft === true,
    state: String(pr.state || ''),
    reviewDecision: pr.reviewDecision ? String(pr.reviewDecision) : '',
    checks: rollup ? String(rollup) : '',
    updatedAt: String(pr.updatedAt || ''),
    kind: isSpecPr(paths) ? 'spec' : 'implementation',
    fileCount: paths.length,
    reviewers: reviewersOf(pr),
  }
}

/**
 * Join assigned issues to their pull requests.
 * Body text beyond the title is never retained: only the references are read.
 */
export function buildIssues(repo, data, now) {
  const issues = []
  const byIssue = new Map()
  for (const pr of data.pullRequests?.nodes ?? []) {
    if (!Number.isSafeInteger(pr?.number)) continue
    const view = prView(pr)
    for (const number of issuesOf(pr)) {
      if (!byIssue.has(number)) byIssue.set(number, [])
      byIssue.get(number).push(view)
    }
  }
  for (const issue of data.issues?.nodes ?? []) {
    if (!Number.isSafeInteger(issue?.number)) continue
    const state = String(issue.state || '')
    const closedAt = issue.closedAt ? Date.parse(issue.closedAt) : NaN
    // Open issues always; a closed one only while it is recent.
    if (state !== 'OPEN' && !(Number.isFinite(closedAt) && now - closedAt <= RECENT_CLOSED_MS)) continue
    const related = (byIssue.get(issue.number) ?? []).slice().sort((a, b) => b.number - a.number)
    issues.push({
      repo: repo.nameWithOwner,
      number: issue.number,
      title: String(issue.title || ''),
      url: String(issue.url || ''),
      state,
      updatedAt: String(issue.updatedAt || ''),
      // Null unless the title or body was actually edited; an assignment or a
      // label changes `updatedAt` but not this.
      lastEditedAt: issue.lastEditedAt ? String(issue.lastEditedAt) : '',
      closedAt: issue.closedAt ? String(issue.closedAt) : '',
      labels: (issue.labels?.nodes ?? []).map(node => String(node?.name || '')).filter(Boolean),
      assignees: (issue.assignees?.nodes ?? []).map(node => String(node?.login || '')).filter(Boolean),
      specPr: related.find(pr => pr.kind === 'spec') ?? null,
      implementationPr: related.find(pr => pr.kind === 'implementation') ?? null,
    })
  }
  return issues
}

/** The next delay: active while checks are pending, idle otherwise. */
export function nextDelay(issues, failures) {
  if (failures > 0) return Math.min(MAX_BACKOFF_MS, ACTIVE_MS * 2 ** failures)
  const active = issues.some(issue =>
    [issue.specPr, issue.implementationPr].some(
      pr => pr && pr.state === 'OPEN' && (pr.checks === 'PENDING' || pr.checks === 'EXPECTED'),
    ),
  )
  return active ? ACTIVE_MS : IDLE_MS
}

export function apply(ctx) {
  const roots = new Map()
  let timer = null
  let failures = 0
  let running = false
  let disposed = false
  /** Another cycle was requested while one was in flight. */
  let again = false
  /** The in-flight cycle, aborted when the plugin unloads. */
  let pending = null

  const log = ctx.logger ? ctx.logger('nda-harness') : console

  /** Run `gh` once with a scrubbed, non-interactive environment. */
  async function gh(args, signal) {
    const executable = await ctx.subprocess.resolveExecutable('gh', undefined, signal)
    const handle = ctx.subprocess.spawn({
      argv: [executable, ...args],
      cwd: tmpdir(),
      stdio: {
        stdin: 'ignore',
        stdout: { maxBytes: MAX_OUTPUT_BYTES },
        stderr: { maxBytes: 64 * 1024 },
      },
      graceMs: 2_000,
      signal,
      env: {
        ...process.env,
        GH_PROMPT_DISABLED: '1',
        GH_NO_UPDATE_NOTIFIER: '1',
        GH_PAGER: '',
        CLICOLOR: '0',
      },
    })
    const outcome = await handle.done
    const stdout = handle.collected.stdout?.readFrom(0)
    const stderr = handle.collected.stderr?.readFrom(0)
    if (outcome.exitCode !== 0) {
      // `gh` prints credentials nowhere, but keep only the first line regardless.
      const reason = String(stderr?.text || '').split('\n')[0].slice(0, 200)
      throw new Error(reason || 'gh exited with ' + outcome.exitCode)
    }
    return JSON.parse(String(stdout?.text || ''))
  }

  async function viewerLogin(signal) {
    const data = await gh(['api', 'graphql', '-f', 'query=query { viewer { login } }'], signal)
    const login = data?.data?.viewer?.login
    if (typeof login !== 'string' || !login) throw new Error('gh did not report a signed-in user')
    return login
  }

  async function lookupIssueState(issue, signal) {
    const [owner, name] = String(issue.repo || '').split('/')
    if (!owner || !name || !Number.isSafeInteger(issue.number)) {
      throw new Error('linked issue is not readable')
    }
    const data = await gh(['api', 'repos/' + owner + '/' + name + '/issues/' + issue.number], signal)
    return data?.state
  }

  async function queryRepo(repo, login, signal) {
    const data = await gh(
      [
        'api', 'graphql',
        '-f', 'query=' + QUERY,
        '-f', 'owner=' + repo.owner,
        '-f', 'name=' + repo.name,
        '-f', 'me=' + login,
        '-F', 'prs=' + MAX_PRS,
      ],
      signal,
    )
    if (Array.isArray(data?.errors) && data.errors.length) {
      throw new Error(String(data.errors[0]?.message || 'GitHub refused the query').slice(0, 200))
    }
    const repository = data?.data?.repository
    if (!repository) throw new Error('repository is not readable')
    return repository
  }

  /** Resolve committed governance locally. Assigned-issue polling stays off for autonomous repos. */
  async function localGovernance(repo, signal) {
    const executable = await ctx.subprocess.resolveExecutable('python3', undefined, signal)
    const handle = ctx.subprocess.spawn({
      argv: [executable, '-m', 'nda_harness.task_state', 'resolve', '--project', repo.dir],
      cwd: repo.dir,
      stdio: {
        stdin: 'ignore',
        stdout: { maxBytes: 128 * 1024 },
        stderr: { maxBytes: 32 * 1024 },
      },
      graceMs: 2_000,
      signal,
      env: {
        ...process.env,
        PYTHONPATH: WORKFLOW_RUNTIME,
        PYTHONDONTWRITEBYTECODE: '1',
        PYTHONIOENCODING: 'utf-8',
      },
    })
    await handle.done
    const stdout = handle.collected.stdout?.readFrom(0)
    try {
      return JSON.parse(String(stdout?.text || ''))
    } catch {
      return { status: 'blocked', diagnostic: 'workflow_runtime_unavailable' }
    }
  }

  function writeCache(root, payload) {
    const path = cachePathFor(root)
    mkdirSync(cacheDir(), { recursive: true, mode: 0o700 })
    const temporary = path + '.' + process.pid + '.tmp'
    const status = connectionStatus()
    const snapshot = panelSnapshot()
    const openviking = {
      connection: status.connection,
      reason: status.reason,
      sourceCount: snapshot.sourceCount || 0,
      sources: Array.isArray(snapshot.sources) ? snapshot.sources.slice(0, 5) : [],
      capture: snapshot.capture || 'off',
      captureMode: snapshot.captureMode || 'off',
      preview: snapshot.preview || '',
      receipt: snapshot.receipt || '',
      skillHub: snapshot.skillHub || 'off',
      captureUser: snapshot.captureUser || '',
      captureProject: snapshot.captureProject || '',
      candidate: snapshot.candidate || null,
    }
    writeFileSync(temporary, JSON.stringify({ ...payload, openviking }), { mode: 0o600 })
    renameSync(temporary, path)
    return path
  }

  async function refresh(root, signal) {
    const entry = roots.get(root)
    if (!entry) return
    const repos = discoverRepos(root, dir => {
      try {
        return readdirSync(dir, { withFileTypes: true })
          .filter(item => item.isDirectory() && !item.name.startsWith('.'))
          .map(item => item.name)
      } catch {
        return []
      }
    })
    entry.repos = repos
    if (!repos.length) {
      writeCache(root, {
        version: CACHE_VERSION,
        fetchedAt: new Date().toISOString(),
        root,
        repos: [],
        issues: [],
        failures: [],
        signedIn: null,
      })
      return
    }
    const githubRepos = []
    const modes = new Map()
    const problems = []
    for (const repo of repos) {
      if (signal.aborted) return
      let governance
      try {
        governance = await localGovernance(repo, signal)
      } catch (error) {
        governance = { status: 'blocked', diagnostic: 'workflow_runtime_unavailable' }
      }
      if (governance.status === 'autonomous' && governance.workflow_mode === 'autonomous') {
        modes.set(repo.nameWithOwner, 'autonomous')
      } else if (governance.status === 'strict' && governance.workflow_mode === 'strict') {
        modes.set(repo.nameWithOwner, 'strict')
        githubRepos.push(repo)
      } else {
        problems.push({
          repo: repo.nameWithOwner,
          reason: String(governance.diagnostic || governance.reason || 'workflow_baseline_blocked').slice(0, 200),
        })
      }
    }
    // Linked local tasks follow GitHub even in autonomous mode: a closed issue
    // must not leave a leftover local record sitting in the open list.
    for (const repo of repos) {
      if (signal.aborted) return
      try {
        await completeClosedLocalTasks(repo.dir, issue => lookupIssueState(issue, signal))
      } catch (error) {
        problems.push({
          repo: repo.nameWithOwner,
          reason: String(error?.message || error).slice(0, 200),
        })
      }
    }
    if (!githubRepos.length) {
      writeCache(root, {
        version: CACHE_VERSION,
        fetchedAt: new Date().toISOString(),
        root,
        signedIn: null,
        repos: repos.map(repo => ({
          nameWithOwner: repo.nameWithOwner,
          prefix: repo.prefix,
          branch: repo.branch,
          workflowMode: modes.get(repo.nameWithOwner) || 'blocked',
        })),
        issues: [],
        failures: problems,
      })
      entry.issues = []
      return
    }
    const login = await viewerLogin(signal)
    const issues = []
    const now = Date.now()
    for (const repo of githubRepos) {
      if (signal.aborted) return
      try {
        const data = await queryRepo(repo, login, signal)
        issues.push(...buildIssues(repo, data, now))
      } catch (error) {
        problems.push({ repo: repo.nameWithOwner, reason: String(error?.message || error).slice(0, 200) })
      }
    }
    issues.sort((a, b) => {
      if ((a.state === 'OPEN') !== (b.state === 'OPEN')) return a.state === 'OPEN' ? -1 : 1
      return String(b.updatedAt).localeCompare(String(a.updatedAt))
    })
    writeCache(root, {
      version: CACHE_VERSION,
      fetchedAt: new Date().toISOString(),
      root,
      signedIn: login,
      repos: repos.map(repo => ({
        nameWithOwner: repo.nameWithOwner,
        prefix: repo.prefix,
        branch: repo.branch,
        workflowMode: modes.get(repo.nameWithOwner) || 'blocked',
      })),
      issues,
      failures: problems,
    })
    entry.issues = issues
  }

  function schedule(delay) {
    if (disposed) return
    if (timer !== null) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      void cycle()
    }, delay)
    if (typeof timer?.unref === 'function') timer.unref()
  }

  async function cycle(options = {}) {
    if (disposed) return
    // A cycle already in flight: remember that another was asked for, and let
    // the running one reschedule. Returning without this flag once cost the
    // whole polling chain, because the timer had already cleared itself.
    if (running) {
      again = true
      return
    }
    // Nothing is polled while no page is connected: the shipped panels stop
    // polling a code host for a page nobody is looking at. A manual refresh
    // overrides the gate, because the person asking for it is the page.
    const gateway = ctx.get('typertGateway')
    if (!options.force && gateway && typeof gateway.hasLiveClient === 'function' && !gateway.hasLiveClient()) {
      schedule(IDLE_MS)
      return
    }
    running = true
    // A Workspace may have been created since the last cycle. Discovery is a
    // registry read, so this costs nothing when the list has not changed.
    followAll(knownRoots())
    const controller = new AbortController()
    pending = controller
    let observed = []
    try {
      for (const root of [...roots.keys()]) {
        if (disposed) break
        await refresh(root, controller.signal)
        observed = observed.concat(roots.get(root)?.issues ?? [])
      }
      failures = 0
    } catch (error) {
      failures += 1
      log.warn?.('nda-harness: GitHub read failed: ' + String(error?.message || error).slice(0, 200))
    } finally {
      running = false
      pending = null
      syncWatchers()
      if (again && !disposed) {
        again = false
        schedule(0)
      } else {
        schedule(nextDelay(observed, failures))
      }
    }
  }

  /**
   * The manual refresh. An installed bundle cannot declare a Remote, so the
   * page reaches this half through the session command bus: the button runs
   * `/nda-harness-refresh`, which awaits a real GitHub read and reports its
   * outcome, so the UI can show a spinner and then the truth.
   */
  const commands = ctx.get('commands')
  if (commands && typeof commands.register === 'function') {
    ctx.effect(
      () =>
        commands.register({
          name: REFRESH_COMMAND,
          description: 'Re-read assigned GitHub issues for this workspace now',
          handler: async invocation => {
            if (disposed) return { kind: 'error', text: 'NDA Harness is not running' }
            // Rediscover before refusing: a Workspace opened after activation,
            // or a registry that was not ready then, is exactly the case this
            // button used to answer with "No workspace is being followed yet".
            followAll(knownRoots(invocation))
            if (!roots.size) {
              return {
                kind: 'error',
                text: 'No workspace is being followed yet: this Session reports no directory, and the Host lists no Workspace',
              }
            }
            const controller = new AbortController()
            const stop = () => controller.abort()
            invocation.signal?.addEventListener('abort', stop, { once: true })
            try {
              // Wait for any in-flight cycle so two reads never overlap.
              const started = Date.now()
              while (running && !controller.signal.aborted && Date.now() - started < GH_TIMEOUT_MS) {
                await new Promise(resolve => setTimeout(resolve, 100))
              }
              if (controller.signal.aborted) return { kind: 'error', text: 'Refresh cancelled' }
              running = true
              pending = controller
              let total = 0
              const problems = []
              try {
                for (const root of [...roots.keys()]) {
                  if (disposed || controller.signal.aborted) break
                  try {
                    await refresh(root, controller.signal)
                    total += roots.get(root)?.issues?.length ?? 0
                  } catch (error) {
                    problems.push(String(error?.message || error).slice(0, 160))
                  }
                }
                failures = problems.length ? failures + 1 : 0
              } finally {
                running = false
                pending = null
                schedule(nextDelay([], failures))
              }
              if (problems.length) {
                return { kind: 'error', text: 'GitHub read failed: ' + problems[0] }
              }
              return {
                kind: 'success',
                text: total === 1 ? '1 issue assigned to you' : total + ' issues assigned to you',
              }
            } finally {
              invocation.signal?.removeEventListener('abort', stop)
            }
          },
        }),
      'nda-sdd: refresh command',
    )
  }

  /** HEAD watches, keyed by path, kept in step with what each refresh found. */
  const watchers = new Map()

  /**
   * Watch the checked-out branch of every discovered repository. A branch
   * change is the cheapest signal that the active task may have changed.
   * Called after each refresh, because the repository list is only known then.
   */
  function syncWatchers() {
    const wanted = new Set()
    for (const entry of roots.values()) {
      for (const repo of entry.repos ?? []) wanted.add(repo.headPath)
    }
    for (const [path, watcher] of watchers) {
      if (wanted.has(path)) continue
      try {
        watcher.close()
      } catch {
        /* already closed */
      }
      watchers.delete(path)
    }
    for (const path of wanted) {
      if (watchers.has(path) || disposed) continue
      try {
        const watcher = watchPath(path, { persistent: false }, () => void cycle())
        watchers.set(path, watcher)
      } catch {
        /* a missing HEAD simply contributes no watch */
      }
    }
  }

  /**
   * The absolute form of a root, or '' when it is not a directory that exists.
   * A workspace that was deleted would otherwise make every read fail instead
   * of simply contributing nothing.
   */
  function normalizeRoot(path) {
    if (typeof path !== 'string' || !path) return ''
    try {
      // `realpath` and not just `resolve`: the registry canonicalizes the same
      // way, and the cache file is named by a digest of this exact string, so
      // a symlinked spelling would read a different cache than the page writes.
      const root = realpathSync(path)
      return statSync(root).isDirectory() ? root : ''
    } catch {
      return ''
    }
  }

  /**
   * Every root worth following: what the Host reports as a Workspace, plus the
   * directory of the Session asking. The Session's own directory matters
   * because a refresh is pressed from a page that knows where it is looking,
   * and the Workspace list can legitimately be empty in a fresh profile.
   */
  function nestedTaskRoot(root, taskId) {
    const hasTask = candidate => existsSync(join(candidate, '.nda-harness', 'tasks', taskId, 'state.json'))
    if (hasTask(root)) return root
    try {
      const children = readdirSync(root, { withFileTypes: true })
        .filter(entry => entry.isDirectory() && !entry.name.startsWith('.'))
        .map(entry => join(root, entry.name))
        .filter(hasTask)
      return children.length === 1 ? children[0] : root
    } catch {
      return root
    }
  }

  function invocationWorkspace(invocation, taskId) {
    const cwd = invocation?.agent?.session?.header?.cwd
    const sessionRoot = typeof cwd === 'string' && cwd ? (normalizeRoot(cwd) || cwd) : ''
    if (sessionRoot) return nestedTaskRoot(sessionRoot, taskId)
    return ''
  }

  function knownRoots(invocation) {
    const paths = []
    // `ctx.get` is the service store, not a snapshot: it resolves the registry
    // once that plugin has activated, which is what the inject below waits for.
    const registry = ctx.get('workspaceRegistry')
    for (const workspace of registry?.list?.() ?? []) paths.push(workspace?.path)
    const cwd = invocation?.agent?.session?.header?.cwd
    if (typeof cwd === 'string' && cwd) paths.push(cwd)
    return paths
  }

  /**
   * Follow every root not followed yet, and report whether one was added.
   *
   * This used to run once, inside the activation effect, reading the registry
   * through `ctx.get`. `workspaceRegistry` only becomes active after its own
   * persistence bootstrap, so a composition that loaded this half first saw an
   * empty list and followed nothing — for the life of the process. Refresh then
   * answered "No workspace is being followed yet" however many Workspaces were
   * open. Every place that can learn about a workspace — activation, the
   * registry becoming available, each polling cycle, and the manual refresh —
   * therefore calls this again.
   */
  function followAll(paths) {
    let added = false
    for (const path of paths) {
      const root = normalizeRoot(path)
      if (!root || roots.has(root)) continue
      roots.set(root, { issues: [], repos: [] })
      added = true
    }
    return added
  }

  ctx.effect(() => {
    // A cycle is started even when no root is known yet. It reads nothing, but
    // it reschedules, and each cycle rediscovers: a Workspace created after
    // activation is then picked up by the chain instead of waiting for a click.
    followAll(knownRoots())
    void cycle()
    return () => {
      for (const watcher of watchers.values()) {
        try {
          watcher.close()
        } catch {
          /* already closed */
        }
      }
      watchers.clear()
    }
  }, 'nda-harness: follow workspaces')

  /**
   * Wait for the registry instead of sampling it once at activation. This is
   * the load-order half of the fix: the effect above can run before the
   * registry is active, and `ctx.get` would then return nothing at all.
   */
  if (typeof ctx.inject === 'function') {
    ctx.inject(['workspaceRegistry'], scope => {
      scope.effect(
        () => {
          // The registry is active now, so its Workspaces are finally readable.
          // `cycle` is idempotent while one is in flight: it records the wish.
          followAll(knownRoots())
          void cycle()
          return () => {}
        },
        'nda-harness: follow the workspace registry',
      )
    })
  }

  ctx.effect(() => () => {
    disposed = true
    if (timer !== null) clearTimeout(timer)
    timer = null
    // Abort an in-flight `gh` read so unload does not wait on the network.
    if (pending !== null) pending.abort()
    pending = null
  }, 'nda-harness: polling')
}
