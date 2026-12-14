const m = await import(new URL('../../plugin/dsh/index.js', import.meta.url).href)
const fs = await import('node:fs')
let fail = 0
const eq = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) { fail++; console.log('FAIL', label, '\n   got ', JSON.stringify(got), '\n   want', JSON.stringify(want)) }
  else console.log('ok  ', label)
}

// --- remote URL parsing
eq('https remote', m.repoFromRemote('https://github.com/pilacorp/nda-harness.git')?.nameWithOwner, 'pilacorp/nda-harness')
eq('ssh remote', m.repoFromRemote('git@github.com:pilacorp/nda-harness.git')?.nameWithOwner, 'pilacorp/nda-harness')
eq('no .git suffix', m.repoFromRemote('https://github.com/a/b')?.nameWithOwner, 'a/b')
eq('gitlab rejected', m.repoFromRemote('https://gitlab.com/a/b.git'), undefined)
eq('traversal rejected', m.repoFromRemote('https://github.com/../b'), undefined)

// --- real .git/config
const cfg = fs.readFileSync(new URL('../../.git/config', import.meta.url).pathname, 'utf8')
eq('real git config', m.repoFromGitConfig(cfg)?.nameWithOwner, 'pilacorp/nda-harness')
eq('origin preferred', m.repoFromGitConfig(
  '[remote "upstream"]\n\turl = https://github.com/x/up.git\n[remote "origin"]\n\turl = https://github.com/y/orig.git\n'
)?.nameWithOwner, 'y/orig')

// --- HEAD
eq('branch from HEAD', m.branchFromHead(fs.readFileSync(new URL('../../.git/HEAD', import.meta.url).pathname,'utf8')), 'dev')
eq('detached HEAD', m.branchFromHead('a1b2c3d4\n'), '')

// --- spec PR classification
eq('spec only', m.isSpecPr(['specs/a.md']), true)
eq('docs/sdd', m.isSpecPr(['docs/sdd/a.md','specs/b.md']), true)
eq('mixed is impl', m.isSpecPr(['specs/a.md','scripts/x.py']), false)
eq('empty is impl', m.isSpecPr([]), false)

// --- issue refs: the Refs-vs-Closes rule
eq('Refs #57', m.issuesOf({ body: 'Refs #57.\n\nAdds the spec.' }), [57])
eq('Closes #27', m.issuesOf({ body: '## Summary\n\nx\n\nCloses #27.' }), [27])
eq('graphql link wins too', m.issuesOf({ body: '', closingIssuesReferences: { nodes: [{ number: 28 }] } }), [28])
eq('union + dedupe', m.issuesOf({ body: 'Closes #27 and refs #27, part of #9', closingIssuesReferences: { nodes: [{ number: 28 }] } }), [9, 27, 28])
eq('no refs', m.issuesOf({ body: 'nothing here' }), [])

// --- join against the live snapshot
const snapPath = new URL('./fixtures/gh-snapshot.json', import.meta.url).pathname
const snap = JSON.parse(fs.readFileSync(snapPath,'utf8')).data.repository
const now = Date.parse('2026-12-14T09:00:00Z')
const issues = m.buildIssues({ nameWithOwner: 'pilacorp/nda-harness' }, snap, now)
console.log('\n--- buildIssues against live snapshot ---')
for (const i of issues) {
  console.log(`  #${i.number} ${i.state} spec=${i.specPr ? '#'+i.specPr.number : '-'} impl=${i.implementationPr ? '#'+i.implementationPr.number : '-'} labels=${i.labels}`)
}
eq('open #55 listed', issues.some(i => i.number === 55 && i.state === 'OPEN'), true)
eq('#55 impl PR is 56', issues.find(i => i.number === 55)?.implementationPr?.number, 56)
eq('old closed dropped', issues.some(i => i.number === 3 || i.number === 4), false)
eq('no issue body retained', issues.every(i => !('body' in i)), true)

// --- recent-closed window
const recent = { issues: { nodes: [{ number: 9, title: 't', state: 'CLOSED', closedAt: new Date(now - 3*24*3600*1000).toISOString() }] }, pullRequests: { nodes: [] } }
eq('recent closed kept', m.buildIssues({nameWithOwner:'a/b'}, recent, now).length, 1)
const old = { issues: { nodes: [{ number: 9, title: 't', state: 'CLOSED', closedAt: new Date(now - 30*24*3600*1000).toISOString() }] }, pullRequests: { nodes: [] } }
eq('old closed dropped', m.buildIssues({nameWithOwner:'a/b'}, old, now).length, 0)

// --- polling tiers
eq('idle when quiet', m.nextDelay([], 0), 300000)
eq('active when checks pending', m.nextDelay([{ specPr: { state: 'OPEN', checks: 'PENDING' }, implementationPr: null }], 0), 120000)
eq('merged PR is idle', m.nextDelay([{ specPr: { state: 'MERGED', checks: 'PENDING' }, implementationPr: null }], 0), 300000)
eq('backoff 1', m.nextDelay([], 1), 240000)
eq('backoff caps at 10min', m.nextDelay([], 9), 600000)

console.log('\n' + (fail ? fail + ' FAILURES' : 'ALL HOST TESTS PASSED'))
