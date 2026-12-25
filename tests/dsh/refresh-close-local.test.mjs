// Refresh must close a local task when its linked GitHub issue is already closed.
// The leftover #63 task stayed at implementation_review after the issue closed,
// because autonomous refresh skipped GitHub and never wrote local state.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const host = await import(new URL('../../plugin/dsh/index.js', import.meta.url).href)

let fail = 0
const eq = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) {
    fail++
    console.log('FAIL', label, '\n   got ', JSON.stringify(got), '\n   want', JSON.stringify(want))
  } else console.log('ok  ', label)
}

eq('helpers exist', typeof host.linkedIssue, 'function')
eq('close helper exists', typeof host.completeClosedLocalTasks, 'function')

const leftover = {
  schema_version: 1,
  task_id: 'remove-nonwatch-test-command',
  issue_url: 'https://github.com/pilacorp/nda-harness/issues/63',
  stage: 'implementation_review',
  revision: 19,
  workflow_mode: 'strict',
}

eq(
  'linked issue from leftover task',
  host.linkedIssue(leftover),
  { repo: 'pilacorp/nda-harness', number: 63 },
)
eq('no issue url', host.linkedIssue({ task_id: 't1', issue_url: '' }), null)
eq('closed REST state completes unfinished task', host.shouldCompleteLocalTask(leftover, 'closed'), true)
eq('closed GraphQL state completes unfinished task', host.shouldCompleteLocalTask(leftover, 'CLOSED'), true)
eq('open issue leaves local task', host.shouldCompleteLocalTask(leftover, 'OPEN'), false)
eq(
  'already completed stays put',
  host.shouldCompleteLocalTask({ ...leftover, stage: 'completed' }, 'CLOSED'),
  false,
)

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nda-refresh-close-'))
const taskDir = path.join(root, '.nda-harness', 'tasks', leftover.task_id)
fs.mkdirSync(taskDir, { recursive: true })
fs.writeFileSync(path.join(taskDir, 'state.json'), JSON.stringify(leftover))

const closed = await host.completeClosedLocalTasks(root, async issue => {
  eq('looks up the linked issue', issue, { repo: 'pilacorp/nda-harness', number: 63 })
  return 'CLOSED'
})
eq('refresh reports the closed task', closed, ['remove-nonwatch-test-command'])
const after = JSON.parse(fs.readFileSync(path.join(taskDir, 'state.json'), 'utf8'))
eq('local stage is completed', after.stage, 'completed')
eq('revision advances', after.revision, 20)

const openRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nda-refresh-open-'))
const openDir = path.join(openRoot, '.nda-harness', 'tasks', leftover.task_id)
fs.mkdirSync(openDir, { recursive: true })
fs.writeFileSync(path.join(openDir, 'state.json'), JSON.stringify(leftover))
const stillOpen = await host.completeClosedLocalTasks(openRoot, async () => 'OPEN')
eq('open GitHub issue writes nothing', stillOpen, [])
eq(
  'open GitHub issue keeps implementation_review',
  JSON.parse(fs.readFileSync(path.join(openDir, 'state.json'), 'utf8')).stage,
  'implementation_review',
)

console.log('\n' + (fail ? fail + ' FAILURES' : 'ALL REFRESH CLOSE TESTS PASSED'))
if (fail) process.exit(1)
