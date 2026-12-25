const fs=require('fs')
const src=fs.readFileSync(require('path').join(__dirname,'../../plugin/dsh/client.js'),'utf8')
let fail=0
const ok=(l,c,d)=>{ if(!c){fail++;console.log('FAIL',l,d||'')} else console.log('ok  ',l) }

// Structure: the card must be ONE flex line, no nested column.
const card = src.slice(src.indexOf('const card = row => {'), src.indexOf('if (open.length) {'))
ok('no nested column wrapper', !card.includes('card-main') && !card.includes('card-sub'))
ok('title is a direct child', /h\('span', \{ className: 'nda-harness-card-title' \}, row\.title/.test(card))
ok('metadata are sibling cells', card.includes("nda-harness-cell-spec") && card.includes("nda-harness-cell-stage"))
ok('status is last', card.lastIndexOf('nda-harness-status') > card.lastIndexOf('nda-harness-cell'))

// CSS: only the title flexes; cells are fixed; nothing wraps.
const css = src.slice(src.indexOf('const CSS'), src.indexOf("].join('')"))
ok('card is a single row (no column direction)', !/nda-harness-card\{[^}]*flex-direction:column/.test(css))
ok('title is the flexible cell', /nda-harness-card-title\{flex:1 1 auto/.test(css))
ok('cells do not grow', /nda-harness-cell\{flex:0 0 auto/.test(css))
ok('no wrapping in the row', !/nda-harness-card\{[^}]*flex-wrap:wrap/.test(css))

// Essential Text Truncation (CRITICAL): clipped text stays reachable.
ok('full title in tooltip', /title: badgeOf\(row\).*row\.title/.test(card))
ok('accessible name independent of clipping', /'aria-label': rowAria\(row, t, status\)/.test(card)
  && /function rowAria[\s\S]*aria\.openIssue/.test(src) && src.includes('row.title'))
ok('spec cell keeps full path in title', /title: row\.spec\.path/.test(card))

// Text Reflow (CRITICAL): no fixed heights clipping text.
ok('row uses min-height, not height', /nda-harness-card\{[^}]*min-height:36px/.test(css) && !/nda-harness-card\{[^}]*[^-]height:36px/.test(css))

// CLS: skeleton must match the new row height.
ok('skeleton height matches row', /nda-harness-skeleton\{[^}]*min-height:36px/.test(css))

// Narrow panels: columns drop by importance instead of squeezing the title.
ok('container-type declared', css.includes('container-type:inline-size'))
ok('labels drop first', /@container \(max-width: 700px\)\{\.nda-harness-cell-labels\{display:none/.test(css))
ok('spec drops last', /@container \(max-width: 480px\)\{\.nda-harness-cell-spec\{display:none/.test(css))
ok('title never dropped', !/nda-harness-card-title\{display:none/.test(css))
ok('title keeps a floor', /nda-harness-card-title\{[^}]*min-width:6ch/.test(css))

console.log('\n'+(fail?fail+' LAYOUT CHECKS FAILED':'ALL ROW LAYOUT CHECKS PASSED'))
