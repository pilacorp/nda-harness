const fs=require('fs')
const src=fs.readFileSync(require('path').join(__dirname,'../../plugin/dsh/client.js'),'utf8')
let fail=0
const check=(label, cond, detail)=>{ if(!cond){fail++;console.log('FAIL', label, detail||'')} else console.log('ok  ', label) }

// §1 Accessibility
check('color-not-only: shapes per state', /shape: 'done'/.test(src) && /shape: 'failed'/.test(src) && /shape: 'attention'/.test(src))
check('color-not-only: no colour-only dots left', !src.includes('nda-harness-dot'))
check('icon-context: glyph hidden + unfocusable', /'aria-hidden': true/.test(src) && /focusable: false/.test(src))
check('aria-labels on issue buttons', src.includes("'aria-label': rowAria(row, t, status)")
  && src.includes("t('aria.openIssue'") && src.includes("t('aria.openLocal'"))
check('focus-states: visible ring', src.includes('focus-visible') && src.includes('--dsw-alias-focus-ring'))
check('live region atomic + contextual', src.includes("role: 'status'") && src.includes("'aria-atomic': 'true'") && src.includes("live.count"))
check('semantic list (ul/li), not div soup', src.includes("'ul',") && src.includes("'li',") && src.includes('list-style:none'))
check('loading announced', src.includes("'aria-busy': 'true'") && src.includes('note.loading'))

// §2 Touch & interaction
const rowH = Number((/\.nda-harness-card\{[^}]*min-height:(\d+)px/.exec(src)||[])[1])
check('web-target-size: rows >= 24px', rowH >= 24, 'row min-height is ' + rowH + 'px')
check('cursor-pointer on clickables', src.includes('cursor:pointer'))
check('press feedback', src.includes('.nda-harness-card:active'))
check('tap-delay mitigated', src.includes('touch-action:manipulation'))

// §3 Performance / CLS
const skelH = Number((/\.nda-harness-skeleton\{[^}]*min-height:(\d+)px/.exec(src)||[])[1])
check('CLS: skeleton height equals row height', src.includes('nda-harness-skeleton') && skelH === rowH,
      'skeleton ' + skelH + 'px vs row ' + rowH + 'px')

// §7 Animation
check('reduced-motion respected', (src.match(/prefers-reduced-motion/g)||[]).length >= 2)
check('transitions in 150-300ms band', /transition:background-color 200ms/.test(src))

// §8 Forms & feedback
check('empty state is actionable', src.includes('note.noIssuesHint'))

// §4 Style
check('no emoji as icons', !/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(src))
check('theme tokens only (no raw hex in UI css)', !/#[0-9a-fA-F]{6}/.test(src.slice(src.indexOf('const CSS'), src.indexOf("].join('')"))))

console.log('\n'+(fail?fail+' CHECKS FAILED':'ALL UX AUDIT CHECKS PASSED'))
