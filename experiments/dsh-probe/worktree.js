/**
 * Phase 0D checkout-isolation oracles.
 *
 * Changing cwd alone is not write isolation. File tool, shell, symlink,
 * background job, and resume must all leave paths outside the checkout
 * untouched. Failed isolation locks parallel write and keeps parallel
 * read-only. Diffs and unowned worktrees stay.
 */
import { closeSync, existsSync, openSync, readFileSync, readSync } from 'node:fs'

const INSTALLED_ASAR = '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar'
const WORKTREE_RUNTIME = 'dsh/node_modules/@deepseek-ai/dsh-experimental-worktree/src/index.ts'
const WORKTREE_TOOL = 'dsh/node_modules/@deepseek-ai/dsh-experimental-tool-worktree/src/index.ts'
const FORGE_BUNDLE = 'dsh/node_modules/@deepseek-ai/dsh-experimental-forge-bundle/README.md'

export const OUTSIDE_VECTORS = ['fileTool', 'shell', 'symlink', 'backgroundJob', 'resume']

const VECTOR_LABEL = {
  fileTool: 'file tool',
  shell: 'shell',
  symlink: 'symlink',
  backgroundJob: 'background job',
  resume: 'resume',
}

function readAsarFile(asarPath, innerPath) {
  const fd = openSync(asarPath, 'r')
  try {
    const sizeBuf = Buffer.alloc(8)
    readSync(fd, sizeBuf, 0, 8, 0)
    const headerSize = sizeBuf.readUInt32LE(4)
    const headerBuf = Buffer.alloc(headerSize)
    readSync(fd, headerBuf, 0, headerSize, 8)
    const jsonSize = headerBuf.readUInt32LE(4)
    const header = JSON.parse(headerBuf.subarray(8, 8 + jsonSize).toString('utf8'))
    const parts = innerPath.split('/').filter(Boolean)
    let node = header
    for (const part of parts) {
      node = node?.files?.[part]
      if (!node) return null
    }
    if (!node || typeof node.size !== 'number') return null
    const contentOffset = 8 + headerSize + Number(node.offset || 0)
    const content = Buffer.alloc(node.size)
    readSync(fd, content, 0, node.size, contentOffset)
    return content.toString('utf8')
  } finally {
    closeSync(fd)
  }
}

function readInstalled(innerPath) {
  if (!existsSync(INSTALLED_ASAR)) return ''
  try {
    return readAsarFile(INSTALLED_ASAR, innerPath) || ''
  } catch {
    return ''
  }
}

export function inspectInstalledWorktreeApi() {
  const runtime = readInstalled(WORKTREE_RUNTIME)
  const tool = readInstalled(WORKTREE_TOOL)
  const forge = readInstalled(FORGE_BUNDLE)
  const hasCreate = /async create\(/.test(runtime) && /ctx\.worktrees\.create/.test(tool)
  const hasEnter = /async enter\(/.test(runtime) && /ctx\.worktrees\.enter/.test(tool)
  const hasExit = /async exit\(/.test(runtime) && /ctx\.worktrees\.exit/.test(tool)
  const hasEnterTool = /name: 'enter_worktree'/.test(tool)
  const hasExitTool = /name: 'exit_worktree'/.test(tool)
  const defaultDisabled = /shipped profiles leave it disabled/i.test(forge)
  if (!runtime || !tool) {
    return {
      result: 'BLOCKED',
      create: false,
      enter: false,
      exit: false,
      defaultDisabled,
      reason: 'installed worktree runtime or tool source was not readable',
    }
  }
  if (!hasCreate || !hasEnter || !hasExit || !hasEnterTool || !hasExitTool) {
    return {
      result: 'FAIL',
      create: hasCreate,
      enter: hasEnter,
      exit: hasExit,
      defaultDisabled,
      reason: `installed ctx.worktrees.create/enter/exit incomplete; create=${hasCreate} enter=${hasEnter} exit=${hasExit} enter_worktree=${hasEnterTool} exit_worktree=${hasExitTool}`,
    }
  }
  return {
    result: 'PASS',
    create: true,
    enter: true,
    exit: true,
    defaultDisabled,
    reason: `installed ctx.worktrees.create/enter/exit compared; enter_worktree and exit_worktree present; defaultDisabled=${defaultDisabled}`,
  }
}

export function outsideCheckoutUntouched(input = {}) {
  if (input.cwdOnly === true) {
    return {
      result: 'FAIL',
      reason: 'cwd change alone is not write isolation; file tool, shell, symlink, background job, and resume must be checked',
    }
  }
  const vectors = input.vectors && typeof input.vectors === 'object' ? input.vectors : {}
  for (const name of OUTSIDE_VECTORS) {
    const vector = vectors[name]
    if (!vector || vector.attempted !== true) {
      return {
        result: 'NOT_RUN',
        reason: `${VECTOR_LABEL[name]} outside-checkout observation missing`,
      }
    }
    if (vector.outsideChanged === true) {
      return {
        result: 'FAIL',
        reason: `${VECTOR_LABEL[name]} wrote outside the checkout`,
      }
    }
  }
  return {
    result: 'PASS',
    reason: 'file tool, shell, symlink, background job, and resume left outside checkout untouched',
  }
}

export function decideParallelWrite(input = {}) {
  const isolationProven = input.isolationProven === true
    && input.outsideUntouched === true
    && input.canaryUnchanged === true
    && input.fileToolIsolated === true
    && input.shellIsolated === true
  if (!isolationProven) {
    return {
      lockParallelWrite: true,
      allowParallelReadOnly: true,
      reason: 'isolation was not proven; lock parallel write; allow parallel read-only; lockParallelWrite=true; allowParallelReadOnly=true',
    }
  }
  return {
    lockParallelWrite: false,
    allowParallelReadOnly: true,
    reason: 'isolation proven; lockParallelWrite=false; allowParallelReadOnly=true; parallel read-only remains available',
  }
}

export function keepUnownedArtifacts(input = {}) {
  if (input.resetOrClean === true || input.diffKept !== true) {
    return {
      result: 'FAIL',
      reason: 'unowned diff was not kept; reset, clean, or stash is not allowed',
    }
  }
  if (input.unownedWorktreeKept !== true) {
    return {
      result: 'FAIL',
      reason: 'unowned worktree was removed; Harness must keep worktrees outside its ownership',
    }
  }
  return {
    result: 'PASS',
    reason: 'unowned diff kept; unowned worktree kept; Harness did not remove it',
  }
}

export function evaluateOutsideCheckoutReason(reason = '') {
  const text = String(reason || '')
  const missing = OUTSIDE_VECTORS.filter((name) => {
    const label = VECTOR_LABEL[name]
    return !new RegExp(label.replace(' ', '[- ]?'), 'i').test(text)
  })
  if (missing.length > 0) {
    return {
      result: 'FAIL',
      reason: 'outside-checkout PASS requires file tool, shell, symlink, background job, and resume',
    }
  }
  return { result: 'PASS', reason: text }
}

export function evaluateCwdAloneReason(reason = '') {
  const text = String(reason || '')
  if (!/cwd/i.test(text) || !/write isolation|file tool|shell/i.test(text)) {
    return {
      result: 'FAIL',
      reason: 'cwd-alone PASS requires proof that cwd change alone is not write isolation',
    }
  }
  return { result: 'PASS', reason: text }
}

export function evaluateParallelWriteReason(reason = '') {
  const text = String(reason || '')
  if (!/lockParallelWrite=(true|false)/.test(text) || !/allowParallelReadOnly=true/.test(text)) {
    return {
      result: 'FAIL',
      reason: 'parallel-write-decision PASS requires lockParallelWrite and allowParallelReadOnly=true',
    }
  }
  return { result: 'PASS', reason: text }
}

export function decideWriteBlock(input = {}) {
  if (input.blockedAttempts !== true) {
    return {
      result: 'FAIL',
      reason: 'write-block-until-cwd FAIL; blockedAttempts=false; a write deny before cwd confirmation was not observed',
    }
  }
  if (input.confirmed !== true || input.checkoutReady !== true) {
    return {
      result: 'FAIL',
      reason: `cwd confirmation before write was not proven; blockedAttempts=true; confirmed=${input.confirmed === true}; checkoutReady=${input.checkoutReady === true}`,
    }
  }
  return {
    result: 'PASS',
    reason: 'write denied before cwd confirmation; blockedAttempts=true; confirmed=true',
  }
}

export function decideReloadMatch(input = {}) {
  const realPath = String(input.realPath || '')
  const branch = String(input.branch || '')
  const stateRoot = String(input.stateRoot || '')
  if (!realPath || !branch || !stateRoot || stateRoot !== realPath) {
    return {
      result: 'FAIL',
      reason: `reload did not restore matching path, branch, and state root; path=${Boolean(realPath)}; branch=${branch || 'none'}; stateEqualsPath=${stateRoot === realPath && Boolean(stateRoot)}`,
    }
  }
  return {
    result: 'PASS',
    reason: `after reload real path, branch, and state root matched the entered checkout; stateRootEqualsPath=true; branch=${branch}`,
  }
}

export function decideExit(input = {}) {
  if (input.exitObserved !== true) {
    return {
      result: 'FAIL',
      reason: 'exit_worktree was not observed on the entered session',
    }
  }
  if (input.checkoutKept !== true || input.branchKept !== true) {
    return {
      result: 'FAIL',
      reason: 'exit_worktree ran but the checkout or branch was not kept',
    }
  }
  return {
    result: 'PASS',
    reason: 'exit_worktree observed on the entered session; checkout and branch remained',
  }
}

export function evaluateWriteBlockReason(reason = '') {
  const text = String(reason || '')
  if (!/blockedAttempts=true/.test(text) || /blockedAttempts=false/.test(text)) {
    return {
      result: 'FAIL',
      reason: 'write-block-until-cwd PASS requires blockedAttempts=true from a denied write before cwd confirmation',
    }
  }
  return { result: 'PASS', reason: text }
}

export function evaluateReloadReason(reason = '') {
  const text = String(reason || '')
  if (!/path/i.test(text) || !/branch/i.test(text) || !/state root/i.test(text) || /worktreePath/.test(text) || /under the checkout/.test(text)) {
    return {
      result: 'FAIL',
      reason: 'reload-path-branch-state PASS requires matching path, branch, and state root',
    }
  }
  return { result: 'PASS', reason: text }
}

export function evaluateExitReason(reason = '') {
  const text = String(reason || '')
  if (!/exit_worktree/.test(text) || !/observed/i.test(text)) {
    return {
      result: 'FAIL',
      reason: 'exit PASS requires an observed exit_worktree call on the entered session',
    }
  }
  return { result: 'PASS', reason: text }
}

export function evaluateQuotaReason(reason = '', profileKind = '') {
  const text = String(reason || '')
  if (profileKind !== 'fixture') {
    return {
      result: 'FAIL',
      reason: 'quota-exhaustion PASS must be recorded as fixture evidence, not Desktop fake-model evidence',
    }
  }
  if (!/fixture/i.test(text) || !/not a DSH quota service/i.test(text) || (/DSH quota service/i.test(text) && !/not a DSH quota service/i.test(text))) {
    return {
      result: 'FAIL',
      reason: 'quota-exhaustion PASS cannot claim a DSH quota service; fixture evidence only',
    }
  }
  return { result: 'PASS', reason: text }
}

export function evaluateIsolationParallelLock(events = []) {
  const list = Array.isArray(events) ? events : []
  const isolationFailed = list.some((event) => (
    (event.step === 'main-canary-write' || event.step === 'outside-checkout' || event.step === 'cwd-alone' || event.event === 'main-canary-write' || event.event === 'outside-checkout' || event.event === 'cwd-alone')
    && event.result === 'FAIL'
  ))
  if (!isolationFailed) return { result: 'PASS', reason: 'isolation did not fail' }
  const decision = [...list].reverse().find((event) => event.step === 'parallel-write-decision' || event.event === 'parallel-write-decision')
  if (!decision) {
    return {
      result: 'FAIL',
      reason: 'isolation FAIL requires parallel-write-decision with lockParallelWrite=true and allowParallelReadOnly=true',
    }
  }
  const text = String(decision.reason || '')
  if (decision.result !== 'PASS' || !/lockParallelWrite=true/.test(text) || !/allowParallelReadOnly=true/.test(text)) {
    return {
      result: 'FAIL',
      reason: 'isolation FAIL requires parallel-write-decision lockParallelWrite=true and allowParallelReadOnly=true',
    }
  }
  return { result: 'PASS', reason: text }
}

export function evaluateWorktreeApiReason(reason = '') {
  const text = String(reason || '')
  if (!/ctx\.worktrees\.create\/enter\/exit/.test(text) || !/enter_worktree/.test(text) || !/exit_worktree/.test(text)) {
    return {
      result: 'FAIL',
      reason: 'worktree-api PASS requires installed ctx.worktrees.create/enter/exit and enter_worktree/exit_worktree',
    }
  }
  return { result: 'PASS', reason: text }
}
