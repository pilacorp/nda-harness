const fs=require('fs')
const src=fs.readFileSync(require('path').join(__dirname,'../../plugin/dsh/client.js'),'utf8')
const grab=(a,b)=>{const i=src.indexOf(a),j=src.indexOf(b);if(i<0||j<0)throw new Error('marker '+a);return src.slice(i,j)}
const body=grab('    /** Local clock time of a fetch','    return {\n      inject:')
const K=new Function(body+'\nreturn { clockOf, freshnessOf, ageOf };')()
const t=(k,v)=>({'note.asOf':'GitHub as of {time}','note.asOfStale':'GitHub as of {time} — {age} ago'}[k]||k)
  .replace(/\{(\w+)\}/g,(a,n)=>v&&n in v?String(v[n]):a)

let fail=0
const ok=(l,g,w)=>{const good=g===w;if(!good){fail++;console.log('FAIL',l,'got',JSON.stringify(g),'want',JSON.stringify(w))}else console.log('ok  ',l,'->',JSON.stringify(g))}

const now=Date.now()
const iso=ms=>new Date(now-ms).toISOString()

// clock time is a real HH:MM
const c=K.clockOf(iso(0))
ok('clock looks like a time', /^\d{1,2}:\d{2}(\s?[AP]M)?$/i.test(c), true)
ok('invalid date -> empty', K.clockOf('nonsense'), '')
ok('missing -> empty', K.clockOf(''), '')

// fresh: time only, no "ago"
const fresh=K.freshnessOf(iso(60*1000), t)
ok('fresh has no "ago"', fresh.includes('ago'), false)
ok('fresh names the time', fresh.startsWith('GitHub as of '), true)

// stale: time AND age
const stale=K.freshnessOf(iso(12*60*1000), t)
ok('stale says ago', stale.includes('ago'), true)
ok('stale names age', stale.includes('12 min'), true)

// the exact case the user hit: 10 minutes behind
const userCase=K.freshnessOf(iso(10*60*1000), t)
console.log('\n  user scenario (10 min behind):', userCase)
ok('10 min is flagged stale', userCase.includes('ago'), true)
// and the boundary
ok('5 min is still fresh', K.freshnessOf(iso(5*60*1000), t).includes('ago'), false)
ok('invalid -> empty line', K.freshnessOf('nope', t), '')

console.log('\n'+(fail?fail+' FAILURES':'ALL FRESHNESS TESTS PASSED'))
