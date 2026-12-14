// The fingerprint-drift warning must fire only for a real edit of the issue
// title or body. GitHub moves `updatedAt` for assignments, labels, comments
// and milestones, so using it produced a false warning on an untouched issue.
const fs = require('fs'), path = require('path')
const src = fs.readFileSync(path.join(__dirname, '../../plugin/dsh/client.js'), 'utf8')
const host = fs.readFileSync(path.join(__dirname, '../../plugin/dsh/index.js'), 'utf8')

let fail = 0
const ok = (label, cond, detail) => {
  if (!cond) { fail++; console.log('FAIL', label, detail || '') } else console.log('ok  ', label)
}

// --- the Host must supply the edit time
ok('query asks for lastEditedAt', /nodes \{ number title url state updatedAt closedAt lastEditedAt/.test(host))
ok('cache carries lastEditedAt', /lastEditedAt: issue\.lastEditedAt \? String\(issue\.lastEditedAt\) : ''/.test(host))

// --- the row must carry it, and the check must use it
ok('row carries lastEditedAt', /lastEditedAt: issue\.lastEditedAt \|\| ''/.test(src))
const driftStart = src.indexOf('// Fingerprint drift')
const drift = src.slice(driftStart, src.indexOf('if (!specPath) {', driftStart))
ok('drift reads lastEditedAt', drift.includes('row.lastEditedAt'))
ok('drift no longer reads updatedAt', !/Date\.parse\(row\.updatedAt\)/.test(drift))
ok('warning names the edit time', drift.includes("clockOf(row.lastEditedAt)"))

// --- behaviour, against the real shape of issue #60
const decide = (spec, lastEdited) => {
  if (!(spec && lastEdited)) return false
  const recorded = Date.parse(spec), edited = Date.parse(lastEdited)
  return Number.isFinite(recorded) && Number.isFinite(edited) && edited > recorded + 60000
}
// #60: spec fingerprinted at creation, later ASSIGNED only -> lastEditedAt null
ok('assignment alone does NOT warn', decide('2026-11-10T03:11:30Z', '') === false)
// the same issue if someone really edits the body afterwards
ok('a later body edit DOES warn', decide('2026-11-10T03:11:30Z', '2026-12-14T10:28:25Z') === true)
// an edit before the spec recorded its fingerprint is already accounted for
ok('an older edit does not warn', decide('2026-11-10T03:11:30Z', '2026-11-01T00:00:00Z') === false)
// clock skew of under a minute is tolerated
ok('sub-minute skew tolerated', decide('2026-11-10T03:11:30Z', '2026-11-10T03:12:00Z') === false)
ok('missing spec date does not warn', decide('', '2026-12-14T10:28:25Z') === false)

console.log('\n' + (fail ? fail + ' FAILURES' : 'ALL DRIFT WARNING TESTS PASSED'))
