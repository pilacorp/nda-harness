// The manual refresh: the page cannot call the Host directly, so the button
// goes through the session command bus and must report the real outcome.
const fs = require('fs'), path = require('path')
const dir = path.join(__dirname, '../../plugin/dsh')
const client = fs.readFileSync(path.join(dir, 'client.js'), 'utf8')
const host = fs.readFileSync(path.join(dir, 'index.js'), 'utf8')

let fail = 0
const ok = (label, cond, detail) => {
  if (!cond) { fail++; console.log('FAIL', label, detail || '') } else console.log('ok  ', label)
}

// --- the two halves must agree on the command name
const hostName = (/REFRESH_COMMAND = '([^']+)'/.exec(host) || [])[1]
const clientName = (/REFRESH_COMMAND = '([^']+)'/.exec(client) || [])[1]
ok('both halves name the command', Boolean(hostName) && hostName === clientName, hostName + ' vs ' + clientName)
ok('host registers it', host.includes('commands.register({') && host.includes('name: REFRESH_COMMAND'))
ok('client executes it', client.includes("bus.execute(sessionId, '/' + REFRESH_COMMAND"))

// --- optional dependency: a composition without `commands` still activates
ok('commands is optional', host.includes("ctx.get('commands')") && !/inject = \[[^\]]*'commands'/.test(host))

// --- the handler must await a real read and report its outcome
ok('handler awaits the read', /await refresh\(root, controller\.signal\)/.test(host))
ok('handler reports success count', host.includes("kind: 'success'") && host.includes('issues assigned to you'))
ok('handler reports failure', host.includes("kind: 'error'") && host.includes('GitHub read failed'))
ok('handler honours cancellation', host.includes("invocation.signal?.addEventListener('abort'"))
ok('handler never overlaps a cycle', /while \(running && !controller\.signal\.aborted/.test(host))
ok('handler always reschedules', /} finally \{[\s\S]{0,200}schedule\(nextDelay/.test(host))

// --- the control: disabled while busy, accessible, and honest on failure
ok('button disabled while busy', client.includes('disabled: busy'))
ok('busy announced', client.includes("'aria-busy': busy ? 'true' : undefined"))
ok('busy label changes', client.includes("busy ? t('refresh.busy') : t('refresh.action')"))
ok('failure surfaced to the user', client.includes("t('refresh.failed'"))
ok('missing bus explained', client.includes("t('refresh.unavailable')"))
ok('spinner respects reduced motion', /prefers-reduced-motion: no-preference\)\{\s*',\s*\n\s*'\.nda-harness-spin/.test(client) || client.includes("'.nda-harness-spin{animation"))
ok('target size >= 24px', /nda-harness-refresh\{[^}]*min-height:28px/.test(client))
ok('focus ring present', /nda-harness-refresh:focus-visible/.test(client))

console.log('\n' + (fail ? fail + ' FAILURES' : 'ALL REFRESH CONTROL TESTS PASSED'))
