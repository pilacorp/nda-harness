// Following a Workspace must survive the load order.
//
// `workspaceRegistry` becomes active only after its own persistence bootstrap,
// which can be later than this plugin's activation. The Host half used to read
// the registry exactly once, inside its activation effect, so a plugin that
// loaded first followed nothing and Refresh answered "No workspace is being
// followed yet" for the life of the process — however many Workspaces were
// open. These tests drive `apply()` with a registry that appears late, and with
// a Session directory but no registry at all.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// cacheDir() resolves through os.homedir(), so a temporary HOME keeps the
// refresh cache out of the real one.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'nda-follow-home-'))
process.env.HOME = home
process.env.USERPROFILE = home

const rootA = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nda-follow-a-')))
const rootB = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nda-follow-b-')))
for (const root of [rootA, rootB]) fs.writeFileSync(path.join(root, 'README.md'), 'x\n')

const host = await import(new URL('../../plugin/dsh/index.js', import.meta.url).href)

let fail = 0
const ok = (label, cond, detail) => {
  if (!cond) { fail++; console.log('FAIL', label, detail || '') } else console.log('ok  ', label)
}

const NO_WORKSPACE = 'No workspace is being followed yet'

/** A Context stub: only what `apply` reads, and a switch for late activation. */
function makeContext() {
  const state = { registry: undefined, commands: [], effects: [], injections: [] }
  const ctx = {
    get(name) {
      if (name === 'workspaceRegistry') return state.registry
      if (name === 'commands') {
        return {
          register(definition) {
            state.commands.push(definition)
            return () => {}
          },
        }
      }
      return undefined
    },
    effect(fn) {
      const disposer = fn()
      state.effects.push(disposer)
      return () => {
        if (typeof disposer === 'function') disposer()
      }
    },
    inject(deps, callback) {
      state.injections.push({ deps, callback })
    },
    logger() {
      return { debug() {}, info() {}, warn() {}, error() {} }
    },
    subprocess: {
      async resolveExecutable() {
        throw new Error('this test never runs a subprocess')
      },
      spawn() {
        throw new Error('this test never runs a subprocess')
      },
    },
  }
  /** Emulate the service becoming available after activation. */
  const activate = workspaces => {
    state.registry = { list: () => workspaces }
    for (const { callback } of state.injections) {
      callback({
        effect(fn) {
          const disposer = fn()
          state.effects.push(disposer)
          return () => {
            if (typeof disposer === 'function') disposer()
          }
        },
      })
    }
  }
  const handler = () => {
    const definition = state.commands.find(item => item.name === host.REFRESH_COMMAND)
    return definition ? definition.handler : undefined
  }
  return { ctx, state, activate, handler }
}

function invocation(cwd) {
  const controller = new AbortController()
  return {
    commandId: 'test-command',
    agent: cwd ? { session: { header: { cwd } } } : {},
    rawInput: '',
    attachments: [],
    signal: controller.signal,
  }
}

// --- the load-order case: activation first, the registry afterwards
{
  const { ctx, activate, handler } = makeContext()
  host.apply(ctx)
  ok('a refresh before any registry is refused', (await handler()(invocation(undefined))).text.includes(NO_WORKSPACE))
  activate([{ path: rootA }])
  const result = await handler()(invocation(undefined))
  ok('a registry that arrives late is followed', result.kind === 'success', JSON.stringify(result))
  ok('the late workspace is the one read', result.kind === 'success' && result.text.includes('0 issues'), result.text)
}

// --- the fresh-profile case: no Workspace at all, only the Session directory
{
  const { ctx, handler } = makeContext()
  host.apply(ctx)
  const result = await handler()(invocation(rootB))
  ok('the Session directory is followed without a registry', result.kind === 'success', JSON.stringify(result))
}

// --- a path that is not a directory contributes nothing rather than failing
{
  const { ctx, activate, handler } = makeContext()
  host.apply(ctx)
  activate([{ path: path.join(rootA, 'missing') }])
  const result = await handler()(invocation(undefined))
  ok('a missing workspace is not followed', result.text.includes(NO_WORKSPACE), result.text)
}

// --- a path that is a regular file contributes nothing either
{
  const { ctx, activate, handler } = makeContext()
  host.apply(ctx)
  activate([{ path: path.join(rootA, 'README.md') }])
  const result = await handler()(invocation(undefined))
  ok('a file is not followed as a workspace', result.text.includes(NO_WORKSPACE), result.text)
}

// --- the same root twice is followed once
{
  const { ctx, activate, handler } = makeContext()
  host.apply(ctx)
  activate([{ path: rootA }, { path: rootA + '/' }, { path: rootB }])
  const result = await handler()(invocation(undefined))
  ok('a repeated root is not read twice', result.kind === 'success' && result.text.includes('0 issues'), result.text)
}

// --- structural: the registry is waited for, not sampled once
const source = fs.readFileSync(new URL('../../plugin/dsh/index.js', import.meta.url), 'utf8')
ok('the registry is injected, not only read', /ctx\.inject\(\['workspaceRegistry'\]/.test(source))
ok('the refresh handler rediscovers first', /followAll\(knownRoots\(invocation\)\)/.test(source))
ok('every cycle rediscovers', /followAll\(knownRoots\(\)\)/.test(source))
ok('a refresh never depends on the activation sample', !/if \(!roots\.size\) return \{ kind: 'error', text: 'No workspace is being followed yet' \}/.test(source))
// A Workspace created after activation must be found by the chain itself, not
// only by a click, so activation starts polling even with nothing followed yet.
ok('activation starts the chain with no root known', /followAll\(knownRoots\(\)\)\s*\n\s*void cycle\(\)/.test(source))

console.log(fail ? 'FAILURES: ' + fail : 'ALL WORKSPACE FOLLOW TESTS PASSED')
