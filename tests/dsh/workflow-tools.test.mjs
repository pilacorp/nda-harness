/**
 * DSH workflow host contract: registered tools, isolated role handoffs and
 * request mapping through the bundled shared runtime.
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, inject, taskView } from '../../plugin/dsh/workflow.js'
import { taskView as hostTaskView } from '../../plugin/dsh/index.js'

const root = mkdtempSync(join(tmpdir(), 'nda-dsh-workflow-'))
try {
  const dir = join(root, '.nda-harness', 'tasks', 't1')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'state.json'), JSON.stringify({
    schema_version: 1, task_id: 't1', workflow_mode: 'autonomous',
    stage: 'spec_review', workflow_state: 'x', target_branch: 'main',
    target_revision: 'a'.repeat(40), policy_digest: 'b'.repeat(64),
    spec_digest: 'c'.repeat(64), spec_review_verdict: null,
  }))
  writeFileSync(join(dir, 'intent.md'), 'User wants one small setting.\n')
  writeFileSync(join(dir, 'spec.md'), '# Setting\n\n## Intent\nOne small setting.\n')
  writeFileSync(join(dir, 'spec-review.md'), 'Verdict: REVISE\nBlocking: remove extra factory.\n')

  const tools = []
  const sections = []
  let capturedRequest
  const ctx = {
    effect(fn) { fn(); return () => {} },
    get(name) {
      if (name === 'tools') return { register(tool) { tools.push(tool); return () => {} } }
      if (name === 'systemPrompt') return { section(section) { sections.push(section); return () => {} } }
      return undefined
    },
    subprocess: {
      async resolveExecutable() { return '/usr/bin/python3' },
      spawn(spec) {
        const index = spec.argv.indexOf('--request')
        if (index >= 0) capturedRequest = JSON.parse(readFileSync(spec.argv[index + 1], 'utf8'))
        const body = JSON.stringify({ status: 'ok', stage: 'spec_review' })
        return {
          done: Promise.resolve({ exitCode: 0 }),
          collected: { stdout: { readFrom: () => ({ text: body }) }, stderr: { readFrom: () => ({ text: '' }) } },
        }
      },
    },
  }
  assert.deepEqual(inject, ['subprocess', 'subagents'])
  const patch = readFileSync(new URL('../../plugin/dsh/cordis.patch.yml', import.meta.url), 'utf8')
  assert.match(patch, /id: nda-harness-workflow\n(?:.*\n)*?      inject: \[subprocess, subagents\]/)
  apply(ctx)
  assert.deepEqual(tools.map(tool => tool.name).sort(), ['nda_handoff', 'nda_workflow'])
  const handoff = tools.find(tool => tool.name === 'nda_handoff')
  const workflowTool = tools.find(tool => tool.name === 'nda_workflow')
  const exec = { agent: { id: 'child-reviewer' }, host: { cwd: root }, signal: new AbortController().signal }

  const specReview = await handoff.execute({ task_id: 't1', role: 'spec-reviewer' }, exec)
  assert.equal(specReview.status, 'blocked')
  assert.equal(specReview.reason, 'spawn_unavailable')
  assert.equal(specReview.delegation, 'dispatch')
  assert.match(specReview.prompt, /User wants one small setting/)
  assert.match(specReview.prompt, /One small setting/)
  assert.match(specReview.prompt, /review_spec/)
  assert.doesNotMatch(specReview.prompt, /subagent_fork/)

  const implReview = await handoff.execute({ task_id: 't1', role: 'implementation-reviewer' }, exec)
  assert.equal(implReview.status, 'blocked')
  assert.equal(implReview.reason, 'spawn_unavailable')
  assert.match(implReview.prompt, /review_implementation/)

  const workspace = join(root, 'workspace')
  const child = join(workspace, 'project')
  const childTask = join(child, '.nda-harness', 'tasks', 'nested')
  mkdirSync(childTask, { recursive: true })
  writeFileSync(join(childTask, 'state.json'), JSON.stringify({
    schema_version: 1, task_id: 'nested', workflow_mode: 'autonomous',
    stage: 'spec_review', target_branch: 'main', target_revision: 'a'.repeat(40),
    policy_digest: 'b'.repeat(64), spec_digest: 'c'.repeat(64),
  }))
  writeFileSync(join(childTask, 'intent.md'), 'Nested workspace intent.\n')
  writeFileSync(join(childTask, 'spec.md'), '# Nested spec\n')
  const nestedExec = { ...exec, host: { cwd: workspace } }
  const nestedHandoff = await handoff.execute({ task_id: 'nested', role: 'spec-reviewer' }, nestedExec)
  assert.equal(nestedHandoff.status, 'blocked')
  assert.equal(nestedHandoff.reason, 'spawn_unavailable')
  assert.match(nestedHandoff.prompt, /Nested workspace intent/)
  assert.match(nestedHandoff.prompt, new RegExp(`Repository root: ${child.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`))

  const view = taskView(root, 't1')
  assert.equal(view.revision, 0)
  assert.equal(view.level, 'L2')
  assert.equal(view.stage, 'spec_review')
  assert.ok(Array.isArray(view.reasons))
  assert.ok(Array.isArray(view.assignments))
  assert.ok(Array.isArray(view.blockers))
  assert.deepEqual(hostTaskView(root, 't1'), view)

  const missingRevision = await workflowTool.execute({
    action: 'review_spec', task_id: 't1', role: 'spec-reviewer',
    verdict: 'PASS', content: 'Verdict: PASS',
  }, exec)
  assert.equal(missingRevision.status, 'blocked')
  assert.equal(missingRevision.reason, 'expected_revision_required')
  assert.equal(capturedRequest, undefined, 'stale or incomplete UI writes never reach the runtime')

  capturedRequest = undefined
  await workflowTool.execute({
    action: 'review_spec', task_id: 't1', role: 'spec-reviewer',
    verdict: 'PASS', content: 'Verdict: PASS', expected_revision: 0,
  }, exec)
  assert.equal(capturedRequest.action, 'review_spec')
  assert.equal(capturedRequest.role, 'reviewer', 'reviewer variants map to the runtime reviewer role')
  assert.equal(capturedRequest.actor, 'child-reviewer', 'actor comes from the DSH agent, not model input')
  assert.equal(capturedRequest.expected_revision, 0)

  capturedRequest = undefined
  const stale = await workflowTool.execute({
    action: 'review_spec', task_id: 't1', role: 'spec-reviewer',
    verdict: 'PASS', content: 'Verdict: PASS', expected_revision: 99,
  }, exec)
  assert.equal(stale.status, 'blocked')
  assert.equal(stale.reason, 'stale_state')
  assert.equal(capturedRequest, undefined, 'stale UI must not overwrite newer state')

  writeFileSync(join(dir, 'state.json'), JSON.stringify({
    schema_version: 2, task_id: 't1', workflow_mode: 'autonomous',
    stage: 'spec_review', revision: 5, level: 'L2', target_branch: 'main',
    target_revision: 'a'.repeat(40), policy_digest: 'b'.repeat(64),
    spec_digest: 'c'.repeat(64), spec_review_verdict: null,
  }))
  writeFileSync(join(dir, 'revision.json'), JSON.stringify({ revision: 2 }))
  const durableView = taskView(root, 't1')
  assert.equal(durableView.revision, 5, 'Host taskView must use durable state.json revision')
  assert.equal(hostTaskView(root, 't1').revision, 5)
  capturedRequest = undefined
  const staleSidecar = await workflowTool.execute({
    action: 'review_spec', task_id: 't1', role: 'spec-reviewer',
    verdict: 'PASS', content: 'Verdict: PASS', expected_revision: 2,
  }, exec)
  assert.equal(staleSidecar.status, 'blocked')
  assert.equal(staleSidecar.reason, 'stale_state')
  assert.equal(staleSidecar.revision, 5)
  assert.equal(capturedRequest, undefined, 'stale checks must not trust a sidecar revision')
  capturedRequest = undefined
  await workflowTool.execute({
    action: 'review_spec', task_id: 't1', role: 'spec-reviewer',
    verdict: 'PASS', content: 'Verdict: PASS', expected_revision: 5,
  }, exec)
  assert.equal(capturedRequest.expected_revision, 5)

  capturedRequest = undefined
  await workflowTool.execute({ action: 'resolve' }, exec)
  assert.equal(capturedRequest, undefined, 'resolve does not need a request file')

  assert.equal(sections.length, 1)
  assert.match(sections[0].text, /fresh independent spec reviewer/)
  assert.match(sections[0].text, /Host dispatch is the only spawn point/)
  assert.match(sections[0].text, /Do not call subagent or subagent_fork/)
  assert.match(sections[0].text, /no self-review/)
  assert.match(sections[0].text, /Host dispatch starts a local child/)
  assert.match(sections[0].text, /Host dispatch continues that existing child/)
  assert.doesNotMatch(sections[0].text, /send_message/)
  assert.match(sections[0].text, /Plan mode and goal mode stay on this chat's model/)
  assert.doesNotMatch(sections[0].text, /may be started with subagent_fork/)
  assert.match(sections[0].text, /reopen_review/)
  assert.match(sections[0].text, /review_limit/)

  writeFileSync(join(dir, 'state.json'), JSON.stringify({
    schema_version: 2, task_id: 't1', workflow_mode: 'autonomous',
    stage: 'blocked', revision: 31, level: 'L2', target_branch: 'main',
    target_revision: 'a'.repeat(40), policy_digest: 'b'.repeat(64),
    spec_digest: 'c'.repeat(64), spec_review_verdict: 'REVISE',
    blocker_reason: 'review_limit', blocked_stage: 'spec_review',
    spec_author: 'author', orchestrator: 'root',
  }))
  const blockedHandoff = await handoff.execute({
    task_id: 't1', role: 'spec-author', expected_revision: 31, revise: true,
  }, { agent: { id: 'root' }, host: { cwd: root }, signal: new AbortController().signal })
  assert.equal(blockedHandoff.status, 'blocked')
  assert.equal(blockedHandoff.reason, 'review_limit')
  assert.equal(blockedHandoff.stage, 'blocked')
  assert.equal(blockedHandoff.childId, undefined)

  capturedRequest = undefined
  const unknown = await workflowTool.execute({
    action: 'reopen_review', task_id: 't1', role: 'orchestrator',
    reason: 'Try another spec-author revision', expected_revision: 31,
  }, { agent: { id: 'root' }, host: { cwd: root }, signal: new AbortController().signal })
  assert.notEqual(unknown.reason, 'unknown_action')
  assert.equal(capturedRequest.action, 'reopen_review')
  assert.equal(capturedRequest.reason, 'Try another spec-author revision')
  assert.equal(capturedRequest.actor, 'root')
} finally {
  rmSync(root, { recursive: true, force: true })
}

console.log('ALL workflow-tools TESTS PASSED')
