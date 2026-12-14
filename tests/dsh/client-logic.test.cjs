const fs=require('fs')
const src=fs.readFileSync(require('path').join(__dirname,'../../plugin/dsh/client.js'),'utf8')
// Extract pure helpers: buildRows, statusOf, issueKey, renderMarkdown, inline, splitRow
const grab=(from,to)=>{const a=src.indexOf(from),b=src.indexOf(to);if(a<0||b<0)throw new Error('markers '+from);return src.slice(a,b)}
const body =
  grab('    function issueKey(', '    /* ------------------------------------------------------- markdown render */') +
  grab('    function inline(', '    /* ----------------------------------------------------------- file reads */') +
  grab('    /** One issue row:', '    return {\n      inject:')
const React={createElement:(type,props,...kids)=>({type,props:props||{},kids:kids.flat().filter(x=>x!=null&&x!==false)})}
const h=React.createElement
const fn=new Function('React','h','MAX_SPECS','ISSUE_URL','SHA256','DATE',
  body + '\nreturn { issueKey, buildRows, statusOf, renderMarkdown, ageOf };')
const K=fn(React,h,200,/x/,/x/,/x/)
const t=k=>({'status.done':'merged','status.implementing':'implementing','status.specMerged':'spec merged',
 'status.specApproved':'spec approved','status.specReview':'spec in review','status.specDraft':'spec drafted',
 'status.noSpec':'no spec','review.CHANGES_REQUESTED':'changes requested','checks.FAILURE':'checks failed'}[k]||k)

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
