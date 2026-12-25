const fs=require('fs')
const src=fs.readFileSync(require('path').join(__dirname,'../../plugin/dsh/client.js'),'utf8')
const React={createElement:(type,props,...kids)=>({type,props:props||{},kids:kids.flat().filter(Boolean)})}
const h=React.createElement
const i=src.indexOf('    function StatusGlyph(props) {')
const j=src.indexOf('    function ageOf(iso) {')
const Glyph=new Function('h', src.slice(i,j)+'\nreturn StatusGlyph;')(h)
const shapes=['done','failed','attention','approved','review','active','draft']
console.log('shape      root  children  aria-hidden  focusable  class')
let fail=0
for (const sh of shapes) {
  const n=Glyph({shape:sh, tone:'open'})
  const ok = n.type==='svg' && n.kids.length>=1 && n.props['aria-hidden']===true && n.props.focusable===false
  if(!ok) fail++
  console.log(sh.padEnd(10), n.type.padEnd(5), String(n.kids.length).padEnd(9), String(n.props['aria-hidden']).padEnd(12), String(n.props.focusable).padEnd(10), n.props.className)
}
// Each shape must be visually distinct: compare serialized geometry.
const sig = sh => JSON.stringify(Glyph({shape:sh,tone:'open'}).kids.map(k=>[k.type,k.props.d||k.props.r||k.props.width||'',k.props.strokeDasharray||'']))
const sigs = new Map()
for (const sh of shapes) { const g=sig(sh); if(!sigs.has(g)) sigs.set(g,[]); sigs.get(g).push(sh) }
console.log('\ndistinct geometries:', sigs.size, 'of', shapes.length)
for (const [,group] of sigs) if (group.length>1) console.log('  shared:', group.join(' = '))
console.log('\n'+(fail?fail+' GLYPH FAILURES':'ALL GLYPHS RENDER CORRECTLY'))
