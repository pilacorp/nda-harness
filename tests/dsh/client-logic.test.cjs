const fs=require('fs')
const src=fs.readFileSync(require('path').join(__dirname,'../../plugin/dsh/client.js'),'utf8')
// Extract pure helpers: buildRows, statusOf, issueKey, renderMarkdown, inline, splitRow
const grab=(from,to)=>{const a=src.indexOf(from),b=src.indexOf(to);if(a<0||b<0)throw new Error('markers '+from);return src.slice(a,b)}
const body =
  grab('    function issueKey(', '    function inline(') +
  grab('    function inline(', '    function isMissing(') +
  grab('    function buildRows(', '    return {\n      inject:')
const React={createElement:(type,props,...kids)=>({type,props:props||{},kids:kids.flat().filter(x=>x!=null&&x!==false)})}
const h=React.createElement
// The stage sets live beside the other module constants in client.js, outside
// the extracted helper regions, so they are injected the same way MAX_SPECS is.
const grabConst=name=>{
  const m=new RegExp('const '+name+' = new Set\\(\\[([\\s\\S]*?)\\]\\)').exec(src)
  if(!m)throw new Error('constant '+name)
  return new Function('return new Set(['+m[1]+'])')()
}
const parsers =
  grab('    function headerFields(', '    function issueKey(') +
  grab('    function joinPath(', '    function inline(')
const ISSUE_URL=/https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/([1-9][0-9]*)/
const SHA256=/\b[0-9a-f]{64}\b/
const DATE=/^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?Z?)?$/
const fn=new Function('React','h','MAX_SPECS','ISSUE_URL','SHA256','DATE','DONE_STAGES',
  body + '\nreturn { issueKey, buildRows, statusOf, stageLabel, badgeOf, rowAria, renderMarkdown, ageOf };')
const K=fn(React,h,200,ISSUE_URL,SHA256,DATE,grabConst('DONE_STAGES'))
const P=new Function('TASK_DIR','TASK_LINES','HEADER_LINES','ISSUE_URL','SHA256','DATE',
  parsers + '\nreturn { parseTask, parseLocalTask, taskView, staleWrite };')('.nda-harness/tasks',60,40,ISSUE_URL,SHA256,DATE)
// The real dictionary for the stage keys, and the plugin's own fallback for
// everything else: `t` returns the key it was given when nothing is registered.
const STAGE_TEXT={'stage.spec_review':'Spec review','stage.spec_drafting':'Spec drafting',
 'stage.implementation_review':'Implementation review','stage.completed':'Completed',
 'stage.blocked':'Blocked','stage.implementing':'Implementing'}
const t=k=>({'status.done':'merged','status.implementing':'implementing','status.specMerged':'spec merged',
 'status.specApproved':'spec approved','status.specReview':'spec in review','status.specDraft':'spec drafted',
 'status.noSpec':'no spec','review.CHANGES_REQUESTED':'changes requested','checks.FAILURE':'checks failed',
 ...STAGE_TEXT}[k]||k)

let fail=0
const eq=(l,g,w)=>{const ok=JSON.stringify(g)===JSON.stringify(w);if(!ok){fail++;console.log('FAIL',l,'\n  got ',JSON.stringify(g),'\n  want',JSON.stringify(w))}else console.log('ok  ',l)}

// ---- buildRows: cache is the source of rows, specs only enrich
const cache={issues:[
  {repo:'pilacorp/nda-harness',number:55,title:'Fix Jev',state:'OPEN',updatedAt:'2026-11-09T08:00:00Z',labels:['bug'],specPr:null,implementationPr:{number:56,state:'MERGED'}},
  {repo:'pilacorp/nda-harness',number:57,title:'Header',state:'CLOSED',updatedAt:'2026-11-10T00:00:00Z',labels:[],specPr:{number:58,state:'MERGED'},implementationPr:{number:59,state:'MERGED'}},
]}
const specs=[
  {repo:'pilacorp/nda-harness',number:57,path:'docs/superpowers/specs/x.md',updatedAt:'2026-11-09T09:13:32Z'},
  {repo:'pilacorp/nda-harness',number:99,path:'specs/unassigned.md'},
]
const tasks=[{repo:'pilacorp/nda-harness',number:55,stage:'implementation',type:'bugfix',spec:'',next:'run tests'}]
const rows=K.buildRows(cache,specs,tasks)
eq('row count = assigned issues only', rows.length, 2)
eq('unassigned spec #99 excluded', rows.some(r=>r.number===99), false)
eq('#57 got its spec attached', rows.find(r=>r.number===57)?.spec?.path, 'docs/superpowers/specs/x.md')
eq('#55 got its task attached', rows.find(r=>r.number===55)?.task?.stage, 'implementation')
eq('#55 has no spec', rows.find(r=>r.number===55)?.spec, null)
const localRows=K.buildRows({issues:[]},[],[],[{localKey:'local:t1',id:'t1',title:'Local setting',
  mode:'autonomous',stage:'spec_review',type:'feature',spec:'.nda-harness/tasks/t1/spec.md',root:'',blocker:''}])
eq('local task row is visible without GitHub', localRows.length, 1)
eq('local row shows mode', localRows[0].localTask.mode, 'autonomous')
eq('local row status uses stage', K.statusOf(localRows[0],t).text, 'Spec review')
eq('local row badge never says null', K.badgeOf(localRows[0]), 'autonomous')
const tt=(k,v)=>k==='aria.openLocal'?`${v.mode}: ${v.title} — ${v.status}`:t(k)
eq('local row accessible name includes stage', K.rowAria(localRows[0],tt,{text:'Spec review'}).includes('Spec review'), true)
const noSpec=K.buildRows({issues:[]},[],[],[{localKey:'local:t2',id:'t2',title:'Draft',mode:'autonomous',
  stage:'spec_drafting',type:'feature',spec:'',root:'',blocker:''}])
eq('task without spec exposes no spec path', noSpec[0].spec, null)
const mergedStrict=K.buildRows(cache,specs,tasks,[{localKey:'local:t3',id:'t3',title:'Strict local',
  repo:'pilacorp/nda-harness',number:55,url:'https://github.com/pilacorp/nda-harness/issues/55',
  mode:'strict',stage:'implementing',type:'bugfix',spec:'.nda-harness/tasks/t3/spec.md',root:'',blocker:''}])
eq('strict local task merges with GitHub issue row', mergedStrict.length, 2)
eq('merged row keeps GitHub link', mergedStrict.find(r=>r.number===55).url, 'https://github.com/pilacorp/nda-harness/issues/55')
eq('merged row exposes local stage', mergedStrict.find(r=>r.number===55).localTask.stage, 'implementing')

// ---- statusOf
eq('merged impl -> merged', K.statusOf({implementationPr:{state:'MERGED'}},t).text, 'merged')
eq('open impl -> implementing', K.statusOf({implementationPr:{state:'OPEN',checks:'SUCCESS'}},t).text, 'implementing')
eq('failed checks', K.statusOf({implementationPr:{state:'OPEN',checks:'FAILURE'}},t).tone, 'failed')
eq('changes requested', K.statusOf({implementationPr:{state:'OPEN',reviewDecision:'CHANGES_REQUESTED'}},t).tone, 'attention')
eq('spec in review', K.statusOf({specPr:{state:'OPEN'}},t).text, 'spec in review')
eq('spec approved', K.statusOf({specPr:{state:'OPEN',reviewDecision:'APPROVED'}},t).text, 'spec approved')
eq('spec merged', K.statusOf({specPr:{state:'MERGED'}},t).text, 'spec merged')
eq('local spec only -> drafted', K.statusOf({spec:{path:'a'}},t).text, 'spec drafted')
eq('nothing -> no spec', K.statusOf({},t).text, 'no spec')
eq('no spec is attention', K.statusOf({},t).tone, 'attention')

// ---- stage parsing: current workflow stages must survive Markdown and JSON records
eq('empty stage label is blank', K.stageLabel('', t), '')
eq('unknown stage is readable, not a raw key', K.stageLabel('triage', t), 'Triage')
eq('empty local stage does not print stage.', K.statusOf({localTask:{stage:''}}, t).text, 'no spec')
eq('unknown local stage stays readable', K.statusOf({localTask:{stage:'triage'}}, t).text, 'Triage')
for (const stage of ['spec_drafting','spec_review','planning','implementing','implementation_review','verifying','completed','blocked','specification','implementation']) {
  const parsed=P.parseTask('.nda-harness/tasks/x.md', 'Issue: https://github.com/pilacorp/nda-harness/issues/63\nStage: '+stage+'\n', '')
  eq('markdown stage '+stage+' is kept', parsed && parsed.stage, stage)
}
eq('placeholder markdown stage is dropped', P.parseTask('.nda-harness/tasks/x.md', 'Issue: https://github.com/pilacorp/nda-harness/issues/63\nStage: <stage>\nSpec: specs/x.md\n', '').stage, '')
const local=P.parseLocalTask('.nda-harness/tasks/demo/state.json', JSON.stringify({
  schema_version:1, task_id:'demo', intent_title:'Demo', workflow_mode:'autonomous', task_type:'feature',
  stage:'implementation_review', spec_digest:'abc', updated_at:1797458112
}), '')
eq('json local task keeps implementation_review', local && local.stage, 'implementation_review')
eq('json local task status uses translated stage', K.statusOf(K.buildRows({issues:[]},[],[],[local])[0], t).text, 'Implementation review')

// ---- Task 1B: panel reads revision; old session and other workspace stay isolated
const localeEn=JSON.parse(fs.readFileSync(require('path').join(__dirname,'../../plugin/dsh/locale/en.json'),'utf8'))
const localeVi=JSON.parse(fs.readFileSync(require('path').join(__dirname,'../../plugin/dsh/locale/vi.json'),'utf8'))
eq('en locale names revision', localeEn.panel && localeEn.panel.revision, 'Revision')
eq('vi locale names revision', localeVi.panel && localeVi.panel.revision, 'Phiên bản')
eq('en locale names Full SDD', localeEn.panel && localeEn.panel.fullSdd, 'Full SDD')
eq('vi locale names Full SDD', localeVi.panel && localeVi.panel.fullSdd, 'Full SDD')
eq('en rendered revision string', src.includes("'row.revision': 'Revision'"), true)
eq('vi rendered revision string', src.includes("'row.revision': 'Phiên bản'"), true)
eq('en rendered Full SDD string', src.includes("'level.fullSdd': 'Full SDD'"), true)
eq('vi rendered Full SDD string', src.includes("'level.fullSdd': 'Full SDD'"), true)
eq('en rendered stale string', src.includes("'note.stale': 'This task changed. Refresh before writing.'"), true)
eq('vi rendered stale string', src.includes("'note.stale': 'Tác vụ này đã đổi. Hãy làm mới trước khi ghi.'"), true)

const oldSessionState={
  schema_version:1, task_id:'legacy', intent_title:'Legacy', workflow_mode:'autonomous',
  task_type:'feature', stage:'planning', revision:4, spec_digest:'abc',
  spec_review_verdict:'PASS', spec_reviewed_digest:'abc', updated_at:1797458112
}
const oldLocal=P.parseLocalTask('.nda-harness/tasks/legacy/state.json', JSON.stringify(oldSessionState), '')
eq('old session v1 state stays readable', oldLocal && oldLocal.stage, 'planning')
eq('old session v1 keeps revision', oldLocal && oldLocal.revision, 4)
const oldView=P.taskView('', 'legacy', oldSessionState)
eq('old session taskView revision', oldView && oldView.revision, 4)
eq('old session missing level keeps Full SDD', oldView && oldView.level, 'L2')
eq('old session does not auto-grant L1', oldView && oldView.level === 'L1', false)
eq('old session taskView stage', oldView && oldView.stage, 'planning')
eq('old session taskView has assignments', Array.isArray(oldView && oldView.assignments), true)
eq('old session taskView has blockers', Array.isArray(oldView && oldView.blockers), true)
eq('old session taskView has reasons', Array.isArray(oldView && oldView.reasons), true)

const otherRootState={
  schema_version:1, task_id:'legacy', intent_title:'Other workspace', workflow_mode:'autonomous',
  task_type:'feature', stage:'implementing', revision:9, spec_digest:'def', updated_at:1797458112
}
const otherLocal=P.parseLocalTask('other-repo/.nda-harness/tasks/legacy/state.json', JSON.stringify(otherRootState), 'other-repo')
eq('other workspace task keeps its prefix', otherLocal && otherLocal.root, 'other-repo')
eq('other workspace task is not this checkout root', otherLocal && otherLocal.localKey, 'local:other-repo/legacy')
const otherView=P.taskView('other-repo', 'legacy', otherRootState)
eq('other workspace taskView uses that root revision', otherView && otherView.revision, 9)
eq('other workspace taskView does not reuse old session revision', otherView && otherView.revision === oldView.revision, false)
eq('stale UI cannot overwrite newer revision', P.staleWrite(oldView, 3), true)
eq('matching revision may write', P.staleWrite(oldView, 4), false)

// ---- Task 3B: panel shows summary, blockers, and retry status
const summaryState={
  schema_version:2, task_id:'live', intent_title:'Add one setting', workflow_mode:'autonomous',
  task_type:'feature', stage:'implementing', revision:6, spec_digest:'abc',
  blocker_reason:'waiting_review', updated_at:1797458112
}
const summaryView=P.taskView('', 'live', summaryState, {records:[{retry:2, testSummary:'1 failed'}]})
eq('panel taskView summary', summaryView && summaryView.summary, 'Add one setting')
eq('panel taskView blockers', summaryView && summaryView.blockers && summaryView.blockers[0], 'waiting_review')
eq('panel taskView retry count', summaryView && summaryView.retry, 2)
eq('panel taskView retry status', summaryView && summaryView.retryStatus, 'retrying')
const summaryLocal=P.parseLocalTask('.nda-harness/tasks/live/state.json', JSON.stringify(summaryState), '', {records:[{retry:2}]})
eq('local row keeps summary', summaryLocal && summaryLocal.summary, 'Add one setting')
eq('local row keeps retry status', summaryLocal && summaryLocal.retryStatus, 'retrying')
eq('en locale names summary', localeEn.panel && localeEn.panel.summary, 'Summary')
eq('vi locale names summary', localeVi.panel && localeVi.panel.summary, 'Tóm tắt')
eq('en locale names retry', localeEn.panel && localeEn.panel.retry, 'Retry')
eq('vi locale names retry', localeVi.panel && localeVi.panel.retry, 'Thử lại')
eq('en locale names quota', localeEn.panel && localeEn.panel.quota, 'Quota')
eq('vi locale names quota', localeVi.panel && localeVi.panel.quota, 'Hạn mức')
eq('en locale names fallback', localeEn.panel && localeEn.panel.fallback, 'Fallback')
eq('vi locale names fallback', localeVi.panel && localeVi.panel.fallback, 'Dự phòng')
const quotaView=P.taskView('', 'live', summaryState, {records:[{retry:2}]}, {
  quota:{usedBytes:2000, remainingBytes:1000, budgetBytes:3000},
  fallback:{mode:'sequential', reason:'parallel_write_locked'},
  checkouts:[{leaseId:'lease-a', path:'/tmp/checkout'}]
})
eq('panel taskView quota used', quotaView && quotaView.quota && quotaView.quota.usedBytes, 2000)
eq('panel taskView fallback reason', quotaView && quotaView.fallback && quotaView.fallback.reason, 'parallel_write_locked')
eq('panel taskView retained checkouts', quotaView && quotaView.checkouts && quotaView.checkouts.length, 1)
eq('panel renders quota line', src.includes("t('row.quota')"), true)
eq('panel renders fallback line', src.includes("t('row.fallback')"), true)
eq('panel renders checkouts line', src.includes("t('row.checkouts')"), true)
eq('en rendered summary string', src.includes("'row.summary': 'Summary'"), true)
eq('en rendered retry string', src.includes("'row.retry': 'Retry'"), true)
eq('panel renders summary line', src.includes("t('row.summary')"), true)
eq('panel renders retry line', src.includes("t('row.retry')"), true)
eq('panel renders blockers', src.includes("t('row.blocker')") || src.includes("t('row.blockers')"), true)

// ---- sidebar tab registration waits for the sidebar service
eq('issue tab registers through ctx.inject', src.includes("ctx.inject(['sidebarRightTabs']"), true)
eq('issue tab is not registered with a one-shot ctx.get', src.includes("ctx.get('sidebarRightTabs')"), false)
eq('issue tab kind stays nda-harness-issue', src.includes("const TAB_KIND = 'nda-harness-issue'"), true)

// ---- markdown on the real spec
const md=fs.readFileSync(require('path').join(__dirname,'../../docs/superpowers/specs/2026-11-09-hindsight-coding-agent-header.md'),'utf8')
const nodes=K.renderMarkdown(md)
const kinds={}
const walk=n=>{if(!n||typeof n!=='object')return;kinds[n.type]=(kinds[n.type]||0)+1;(n.kids||[]).forEach(walk)}
nodes.forEach(walk)
console.log('\nreal spec node kinds:', JSON.stringify(kinds))
eq('spec renders a table', (kinds.table||0) >= 1, true)
eq('spec renders headings', (kinds.h2||0) >= 2, true)
eq('spec renders links', (kinds.a||0) >= 1, true)
eq('table has header cells', (kinds.th||0) >= 3, true)
eq('table has body cells', (kinds.td||0) >= 3, true)

// ---- markdown safety + structure
const raw=K.renderMarkdown('<script>alert(1)</script>\n\nplain')
eq('raw html is not an element', raw.every(n=>n.type!=='script'), true)
const rel=K.renderMarkdown('[x](javascript:alert(1))')
const flat=[];(function w(n){if(n&&typeof n==='object'){flat.push(n.type);(n.kids||[]).forEach(w)}})({kids:rel})
eq('javascript: link not linked', flat.includes('a'), false)
eq('fenced code', K.renderMarkdown('```\nx=1\n```')[0].type, 'pre')
eq('ordered list', K.renderMarkdown('1. a\n2. b')[0].type, 'ol')
eq('blockquote', K.renderMarkdown('> quoted')[0].type, 'blockquote')

console.log('\n'+(fail?fail+' FAILURES':'ALL CLIENT LOGIC TESTS PASSED'))
