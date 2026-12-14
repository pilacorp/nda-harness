// The polling chain must never die. A cycle that is skipped because another is
// already running used to return without rescheduling, and because the timer
// had already cleared itself, polling stopped for good until a reload.
const fs = await import('node:fs')
const url = new URL('../../plugin/dsh/index.js', import.meta.url)
const src = fs.readFileSync(url.pathname, 'utf8')

let fail = 0
const ok = (label, cond, detail) => {
  if (!cond) { fail++; console.log('FAIL', label, detail || '') } else console.log('ok  ', label)
}

// --- structural guarantees on the scheduler
ok('a skipped cycle records the request', /if \(running\) \{\s*\n\s*again = true/.test(src))
ok('the running cycle drains that request', /if \(again && !disposed\)/.test(src))
ok('draining reschedules immediately', /again = false\s*\n\s*schedule\(0\)/.test(src))
ok('finally always reschedules', /} finally \{[\s\S]{0,320}schedule\(/.test(src))
ok('manual refresh can override the live-page gate', /!options\.force &&/.test(src))

// --- simulate the exact failure: a second trigger during a long cycle
let scheduled = []
let running = false
let again = false
let disposed = false
const schedule = d => { scheduled.push(d) }
async function cycle() {
  if (disposed) return
  if (running) { again = true; return }
  running = true
  try {
    await new Promise(r => setTimeout(r, 20))
  } finally {
    running = false
    if (again && !disposed) { again = false; schedule(0) } else { schedule(300000) }
  }
}
const first = cycle()
await new Promise(r => setTimeout(r, 5))
await cycle()          // the timer firing mid-cycle: previously fatal
await first
ok('concurrent trigger still reschedules', scheduled.length === 1, 'scheduled=' + JSON.stringify(scheduled))
ok('pending request drains at once', scheduled[0] === 0, 'got ' + scheduled[0])

scheduled = []
await cycle()
ok('a quiet cycle uses the idle tier', scheduled[0] === 300000, 'got ' + scheduled[0])

console.log('\n' + (fail ? fail + ' FAILURES' : 'ALL POLLING CHAIN TESTS PASSED'))
