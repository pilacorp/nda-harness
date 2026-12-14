const fs=require('fs'), path=require('path'), crypto=require('crypto')
const src=fs.readFileSync(path.join(__dirname,'../../plugin/dsh/client.js'),'utf8')

// Pull resolveRoot plus its helpers into a sandbox with a filesystem-backed fake API.
const grab=(a,b)=>{const i=src.indexOf(a),j=src.indexOf(b);if(i<0||j<0)throw new Error('marker '+a);return src.slice(i,j)}
const helpers = grab('    function isMissing(code)','    async function mapLimit(') + grab('    function joinPath(','    /* ------------------------------------------------------- markdown render */')
const fn = grab('        async function resolveRoot(api, sessionId, signal) {','        function openIssue(')

const os=require('os')
// Two shapes that matter: a repository root (has top-level files) and a parent
// workspace of repositories (has none, so the search must descend one level).
const base=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'nda-root-')))
fs.mkdirSync(path.join(base,'repo-root'))
fs.writeFileSync(path.join(base,'repo-root','README.md'),'x')
fs.mkdirSync(path.join(base,'parent','child'),{recursive:true})
fs.writeFileSync(path.join(base,'parent','child','README.md'),'x')
fs.mkdirSync(path.join(base,'empty'))
const CASES=[
  ['repository root', path.join(base,'repo-root'), true],
  ['parent of repositories (no top-level file)', path.join(base,'parent'), true],
  ['empty directory', path.join(base,'empty'), false],
]
const ROOTREF = { value: '' }
const api = {
  async list(s, p) {
    try {
      const full = path.resolve(ROOTREF.value, p)
      if (!fs.statSync(full).isDirectory()) return { ok:false, error:{code:'workspace-file/not-directory'} }
      return { ok:true, value:{ entries: fs.readdirSync(full,{withFileTypes:true}).map(e=>({
        name:e.name, type:e.isDirectory()?'directory':e.isFile()?'file':'other' })) } }
    } catch { return { ok:false, error:{code:'workspace-file/not-found'} } }
  },
  async stat(s, p) {
    const full = path.resolve(ROOTREF.value, p)
    const st = fs.statSync(full)
    if (!st.isFile()) throw Object.assign(new Error('not a file'), { code:'workspace-file/not-regular-file' })
    return { ok:true, value:{ absolutePath: full, version: String(st.mtimeMs) } }
  },
}
const make = new Function('MAX_ROOTS', helpers + '\nreturn (api,sessionId,signal) => { ' +
  fn.replace('        async function resolveRoot(api, sessionId, signal) {','return (async () => {').replace(/\}\s*$/,'})()') + ' }')
const resolveRoot = make(24)
;(async () => {
  const signal = new AbortController().signal
  let fail = 0
  for (const [label, dir, shouldResolve] of CASES) {
    ROOTREF.value = dir
    const got = await resolveRoot(api, 's', signal)
    const want = shouldResolve ? fs.realpathSync(dir) : ''
    const ok = got === want
    if (!ok) { fail++; console.log('FAIL', label, '\n  got ', JSON.stringify(got), '\n  want', JSON.stringify(want)) }
    else console.log('ok  ', label, '->', JSON.stringify(got))
  }
  fs.rmSync(base, { recursive: true, force: true })
  console.log('\n' + (fail ? fail + ' FAILURES' : 'ALL ROOT RESOLUTION TESTS PASSED'))
})()
