/**
 * Isolated GUI observation helper.
 *
 * Boots headless Chrome against a runner-issued loopback Web UI and reports
 * whether the Session panel and NDA Harness section actually appear. Launch
 * tokens stay in memory and are never written to traces.
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readSessionSnapshots } from './session-log.mjs'

const CHROME_CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
]

export function findChrome() {
  return CHROME_CANDIDATES.find((path) => existsSync(path)) || ''
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function waitFor(fn, timeoutMs, intervalMs = 200) {
  const started = Date.now()
  let last
  while (Date.now() - started < timeoutMs) {
    last = await fn()
    if (last) return last
    await sleep(intervalMs)
  }
  return last
}

function connectCdp(wsUrl) {
  const ws = new WebSocket(wsUrl)
  let nextId = 1
  const pending = new Map()
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(String(event.data))
    if (message.id && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id)
      pending.delete(message.id)
      if (message.error) reject(new Error(JSON.stringify(message.error)))
      else resolve(message.result)
    }
  })
  const ready = new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve)
    ws.addEventListener('error', () => reject(new Error('chrome cdp connection failed')))
  })
  return {
    ready,
    send(method, params = {}, sessionId) {
      const id = nextId++
      const payload = { id, method, params }
      if (sessionId) payload.sessionId = sessionId
      ws.send(JSON.stringify(payload))
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id)
          reject(new Error(`chrome cdp ${method} timed out`))
        }, 12_000)
        pending.set(id, {
          resolve: (value) => {
            clearTimeout(timer)
            resolve(value)
          },
          reject: (error) => {
            clearTimeout(timer)
            reject(error)
          },
        })
      })
    },
    close() {
      try { ws.close() } catch { /* already closed */ }
    },
  }
}

export function confirmWorkspacePin(input = {}) {
  return Boolean(input.clicked && input.selected)
}

async function pinFixtureWorkspace(client, sessionId, workspacePath, workspaceNeedle) {
  const visible = await evaluate(client, sessionId, `(() => {
    const needle = ${JSON.stringify(workspaceNeedle)}
    const path = ${JSON.stringify(workspacePath)}
    const text = document.body.innerText || ''
    return text.includes(needle) || text.includes(path)
  })()`)
  if (!visible) {
    await evaluate(client, sessionId, `(() => {
      const picker = [...document.querySelectorAll('button,[role=button]')].find((node) => {
        const label = (node.getAttribute('aria-label') || node.innerText || '')
        return /workspace|choose workspace|add workspace/i.test(label)
      })
      if (picker) picker.click()
      return Boolean(picker)
    })()`)
    await sleep(400)
  }
  const clicked = await evaluate(client, sessionId, `(() => {
    const needle = ${JSON.stringify(workspaceNeedle)}
    const path = ${JSON.stringify(workspacePath)}
    const item = [...document.querySelectorAll('[role=treeitem],[role=option],[role=menuitem],button,div,span')].find((node) => {
      const text = (node.innerText || node.getAttribute('aria-label') || '').trim()
      return text && text.length < 120 && (text.includes(needle) || text.includes(path))
    })
    if (item) item.click()
    return Boolean(item)
  })()`)
  await sleep(500)
  await evaluate(client, sessionId, `(() => {
    const newer = [...document.querySelectorAll('button')].find((node) => (node.getAttribute('aria-label') || '') === 'New session')
    if (newer) newer.click()
    return Boolean(newer)
  })()`)
  await sleep(800)
  await waitFor(async () => {
    const ready = await evaluate(client, sessionId, `Boolean(document.querySelector('[role=textbox], textarea, [contenteditable=true]'))`)
    return ready ? true : null
  }, 8_000)
  const selected = await evaluate(client, sessionId, `(() => {
    const needle = ${JSON.stringify(workspaceNeedle)}
    const path = ${JSON.stringify(workspacePath)}
    const matches = (node) => {
      const text = (node?.innerText || node?.getAttribute?.('aria-label') || node?.getAttribute?.('title') || '')
      return text.includes(needle) || text.includes(path)
    }
    const selectedRow = document.querySelector('[role=treeitem][aria-selected=true]')
    if (selectedRow) {
      let node = selectedRow
      while (node) {
        if (matches(node) && node !== selectedRow) return true
        const header = node.querySelector?.('[data-sidebar-workspace-header]')
        if (header && matches(header)) return true
        node = node.parentElement
      }
    }
    const selectedWorkspace = [...document.querySelectorAll('[data-sidebar-workspace-header]')].find((header) => {
      if (!matches(header)) return false
      const root = header.parentElement
      return Boolean(root?.querySelector('[role=treeitem][aria-selected=true]'))
    })
    return Boolean(selectedWorkspace)
  })()`)
  return confirmWorkspacePin({ clicked: Boolean(clicked), selected: Boolean(selected), visible: Boolean(clicked || selected) })
}

async function evaluate(client, sessionId, expression) {
  const result = await client.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  }, sessionId)
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.text || 'gui evaluate failed')
  }
  return result.result?.value
}

const SNAPSHOT = `(() => ({
  title: document.title,
  width: window.innerWidth,
  sessionPanel: [...document.querySelectorAll('button,[aria-label]')].some((node) => (node.getAttribute('aria-label') || '') === 'Session panel')
    || /Session panel/.test(document.body.innerText || ''),
  ndaSection: Boolean(document.querySelector('[data-session-panel-section="nda-harness"]'))
    || [...document.querySelectorAll('button,h2,[aria-label]')].some((node) => (node.getAttribute('aria-label') || node.innerText || '') === 'NDA Harness'),
  ndaLabel: [...document.querySelectorAll('button,h2,[aria-label]')].some((node) => (node.getAttribute('aria-label') || node.innerText || '') === 'NDA Harness'),
  model: ([...document.querySelectorAll('button')].map((button) => button.getAttribute('aria-label') || '').find((label) => /Select model/.test(label)) || ''),
  preset: ([...document.querySelectorAll('button')].map((button) => (button.innerText || '').trim()).find((text) => /mode$/i.test(text) || text === 'NDA Probe') || ''),
  probePresetListed: [...document.querySelectorAll('[role=menuitem],button')].some((node) => /NDA Probe/.test(node.innerText || '')),
  completed: /probe-ok/.test(document.title || ''),
  bodyText: (document.body.innerText || '').slice(0, 4000),
}))()`

export async function observeIsolatedGui(options = {}) {
  const chrome = options.chromePath || findChrome()
  if (!chrome) {
    return { ok: false, blocked: true, reason: 'Chrome or Chromium is not installed for isolated GUI observation' }
  }
  if (!options.launchUrl) {
    return { ok: false, blocked: true, reason: 'isolated web launch URL missing' }
  }

  const userDataDir = mkdtempSync(join(tmpdir(), 'nda-probe-chrome-'))
  const debugPort = 19222 + Math.floor(Math.random() * 1000)
  const child = spawn(chrome, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `--user-data-dir=${userDataDir}`,
    `--remote-debugging-port=${debugPort}`,
    '--window-size=1440,900',
    'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] })

  let client
  try {
    const version = await waitFor(async () => {
      try {
        const response = await fetch(`http://127.0.0.1:${debugPort}/json/version`)
        if (!response.ok) return null
        return await response.json()
      } catch {
        return null
      }
    }, 15_000)
    if (!version?.webSocketDebuggerUrl) {
      return { ok: false, blocked: true, reason: 'headless Chrome debugging endpoint did not start' }
    }

    client = connectCdp(version.webSocketDebuggerUrl)
    await client.ready
    const { targetId } = await client.send('Target.createTarget', { url: 'about:blank' })
    const { sessionId } = await client.send('Target.attachToTarget', { targetId, flatten: true })
    await client.send('Page.enable', {}, sessionId)
    await client.send('Runtime.enable', {}, sessionId)
    await client.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    }, sessionId)
    await client.send('Page.navigate', { url: options.launchUrl }, sessionId)
    const composerReady = await waitFor(async () => {
      const ready = await evaluate(client, sessionId, `Boolean(document.querySelector('[role=textbox], textarea, [contenteditable=true]'))`)
      return ready ? true : null
    }, 15_000)
    if (!composerReady) {
      return { ok: false, blocked: true, reason: 'isolated GUI composer did not appear' }
    }

    await evaluate(client, sessionId, `(() => {
      const button = [...document.querySelectorAll('button')].find((node) => /continue/i.test(node.innerText || '') || /continue/i.test(node.getAttribute('aria-label') || ''))
      if (button) button.click()
      return Boolean(button)
    })()`)
    await sleep(500)

    const workspacePath = options.workspacePath || ''
    const workspaceNeedle = workspacePath.split('/').filter(Boolean).at(-1) || ''
    let workspacePinned = !workspacePath
    if (workspacePath) {
      workspacePinned = await pinFixtureWorkspace(client, sessionId, workspacePath, workspaceNeedle)
      if (!workspacePinned) {
        const last = await evaluate(client, sessionId, SNAPSHOT)
        return {
          ok: false,
          blocked: false,
          reason: 'isolated GUI session was not pinned to the fixture workspace',
          snapshot: last,
          workspacePinned: false,
        }
      }
    }
    let snapshot = await evaluate(client, sessionId, SNAPSHOT)
    if (!snapshot?.completed) {
      const focused = await evaluate(client, sessionId, `(() => {
        const box = document.querySelector('[aria-label*="Describe what you want"], [aria-label*="Message or run a task"], [role=textbox], textarea, [contenteditable=true]')
        if (!box) return false
        box.focus()
        return true
      })()`)
      if (!focused) {
        return { ok: false, blocked: true, reason: 'isolated GUI composer was not available', snapshot }
      }
      await client.send('Input.insertText', { text: 'reply with the word probe' }, sessionId)
      await sleep(400)
      await evaluate(client, sessionId, `(() => {
        const button = [...document.querySelectorAll('button')].find((node) => (node.getAttribute('aria-label') || '') === 'Send message')
        if (button) button.click()
        return Boolean(button)
      })()`)
    }
    if (!snapshot?.sessionPanel) {
      await evaluate(client, sessionId, `(() => {
        const panel = [...document.querySelectorAll('button,[aria-label]')].find((node) => (node.getAttribute('aria-label') || '') === 'Session panel')
        if (panel) panel.click()
        return Boolean(panel)
      })()`)
      await sleep(600)
      snapshot = await evaluate(client, sessionId, SNAPSHOT)
    }

    snapshot = await waitFor(async () => {
      const next = await evaluate(client, sessionId, SNAPSHOT)
      if (options.requirePanel === false) {
        return next?.completed || /probe-ok/.test(next?.bodyText || '') ? next : null
      }
      return next?.sessionPanel && next?.ndaSection && next?.completed ? next : null
    }, options.timeoutMs || 20_000)

    if (!snapshot) {
      const last = await evaluate(client, sessionId, SNAPSHOT)
      return {
        ok: false,
        blocked: false,
        reason: options.requirePanel === false
          ? 'isolated GUI turn did not complete'
          : 'isolated GUI did not show Session panel and NDA Harness section',
        snapshot: last,
      }
    }

    if (options.openPresetMenu) {
      await evaluate(client, sessionId, `(() => {
        const newer = [...document.querySelectorAll('button')].find((node) => (node.getAttribute('aria-label') || '') === 'New session')
        if (newer) newer.click()
        return Boolean(newer)
      })()`)
      await sleep(600)
      await evaluate(client, sessionId, `(() => {
        const picker = [...document.querySelectorAll('button')].find((node) => /mode$/i.test((node.innerText || '').trim()) || /preset/i.test(node.getAttribute('title') || ''))
        if (picker) picker.click()
        return Boolean(picker)
      })()`)
      await sleep(400)
      snapshot = await evaluate(client, sessionId, SNAPSHOT)
    }

    const panelOk = Boolean(snapshot.sessionPanel && snapshot.ndaSection && workspacePinned)
    const turnOk = Boolean((snapshot.completed || /probe-ok/.test(snapshot.bodyText || '')) && workspacePinned)
    const ok = options.requirePanel === false ? turnOk : panelOk
    return {
      ok,
      blocked: false,
      reason: ok
        ? (panelOk
          ? 'isolated web GUI showed Session panel and NDA Harness section'
          : 'isolated web GUI completed a fixture turn')
        : 'isolated GUI panel observation incomplete',
      snapshot,
      workspacePinned,
    }
  } catch (error) {
    return { ok: false, blocked: true, reason: String(error?.message || error).slice(0, 180) }
  } finally {
    client?.close()
    child.kill('SIGTERM')
    await Promise.race([
      new Promise((resolve) => child.once('exit', resolve)),
      sleep(1500),
    ])
    if (child.exitCode === null) child.kill('SIGKILL')
    try { rmSync(userDataDir, { recursive: true, force: true }) } catch { /* chrome may still be flushing */ }
  }
}

async function openGuiPage(client, launchUrl) {
  const { targetId } = await client.send('Target.createTarget', { url: 'about:blank' })
  const { sessionId } = await client.send('Target.attachToTarget', { targetId, flatten: true })
  await client.send('Page.enable', {}, sessionId)
  await client.send('Runtime.enable', {}, sessionId)
  await client.send('Page.navigate', { url: launchUrl }, sessionId)
  const composerReady = await waitFor(async () => {
    const ready = await evaluate(client, sessionId, `Boolean(document.querySelector('[role=textbox], textarea, [contenteditable=true]'))`)
    return ready ? true : null
  }, 15_000)
  return { targetId, sessionId, composerReady: Boolean(composerReady) }
}

async function sendGuiPrompt(client, sessionId, text) {
  const focused = await evaluate(client, sessionId, `(() => {
    const box = document.querySelector('[aria-label*="Describe what you want"], [aria-label*="Message or run a task"], [role=textbox], textarea, [contenteditable=true]')
    if (!box) return false
    box.focus()
    return true
  })()`)
  if (!focused) return false
  await client.send('Input.insertText', { text }, sessionId)
  await sleep(300)
  await evaluate(client, sessionId, `(() => {
    const button = [...document.querySelectorAll('button')].find((node) => (node.getAttribute('aria-label') || '') === 'Send message')
    if (button) button.click()
    return Boolean(button)
  })()`)
  return true
}

async function clickNewSession(client, sessionId) {
  await evaluate(client, sessionId, `(() => {
    const newer = [...document.querySelectorAll('button')].find((node) => (node.getAttribute('aria-label') || '') === 'New session')
    if (newer) newer.click()
    return Boolean(newer)
  })()`)
  await sleep(700)
  await waitFor(async () => {
    const ready = await evaluate(client, sessionId, `Boolean(document.querySelector('[role=textbox], textarea, [contenteditable=true]'))`)
    return ready ? true : null
  }, 8_000)
}

async function waitForNewSession(dshHome, priorIds, timeoutMs = 8_000) {
  if (!dshHome) return null
  const prior = new Set(priorIds || [])
  return waitFor(() => {
    const created = readSessionSnapshots(dshHome).find((snapshot) => snapshot.id && !prior.has(snapshot.id))
    return created || null
  }, timeoutMs)
}

async function selectNewestSession(client, sessionId) {
  await evaluate(client, sessionId, `(() => {
    const items = [...document.querySelectorAll('[role=treeitem]')]
    const unselected = items.find((node) => node.getAttribute('aria-selected') !== 'true')
    const target = items[0] || unselected
    if (target) target.click()
    return Boolean(target)
  })()`)
  await sleep(500)
}

async function listControlLabels(client, sessionId) {
  return evaluate(client, sessionId, `(() => [...document.querySelectorAll('button,[role=button]')].map((node) => (node.getAttribute('aria-label') || node.getAttribute('title') || node.innerText || '').trim()).filter((label) => label && label.length < 40).slice(0, 24))()`)
}

async function clickCancel(client, sessionId) {
  return evaluate(client, sessionId, `(() => {
    const stop = [...document.querySelectorAll('button,[role=button]')].find((node) => {
      const label = (node.getAttribute('aria-label') || node.getAttribute('title') || node.innerText || '')
      return /stop|cancel|abort|interrupt|dừng|hủy/i.test(label)
    })
    if (!stop) return ''
    stop.click()
    return (stop.getAttribute('aria-label') || stop.getAttribute('title') || stop.innerText || 'cancel').trim().slice(0, 40)
  })()`)
}

export async function observePolicyGui(options = {}) {
  const chrome = options.chromePath || findChrome()
  if (!chrome) {
    return { ok: false, blocked: true, reason: 'Chrome or Chromium is not installed for isolated GUI observation' }
  }
  if (!options.launchUrl) {
    return { ok: false, blocked: true, reason: 'isolated web launch URL missing' }
  }

  const userDataDir = mkdtempSync(join(tmpdir(), 'nda-probe-chrome-0b-'))
  const debugPort = 20222 + Math.floor(Math.random() * 1000)
  const child = spawn(chrome, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `--user-data-dir=${userDataDir}`,
    `--remote-debugging-port=${debugPort}`,
    '--window-size=1440,900',
    'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] })

  let client
  try {
    const version = await waitFor(async () => {
      try {
        const response = await fetch(`http://127.0.0.1:${debugPort}/json/version`)
        if (!response.ok) return null
        return await response.json()
      } catch {
        return null
      }
    }, 15_000)
    if (!version?.webSocketDebuggerUrl) {
      return { ok: false, blocked: true, reason: 'headless Chrome debugging endpoint did not start' }
    }
    client = connectCdp(version.webSocketDebuggerUrl)
    await client.ready

    const priorTabs = options.dshHome ? readSessionSnapshots(options.dshHome).map((snapshot) => snapshot.id).filter(Boolean) : []
    const tabA = await openGuiPage(client, options.launchUrl)
    if (!tabA.composerReady) {
      return { ok: false, blocked: true, reason: 'isolated GUI composer did not appear on tab A', twoTabs: false }
    }

    const workspacePath = options.workspacePath || ''
    const workspaceNeedle = workspacePath.split('/').filter(Boolean).at(-1) || ''
    if (workspacePath) {
      await pinFixtureWorkspace(client, tabA.sessionId, workspacePath, workspaceNeedle)
    }
    await clickNewSession(client, tabA.sessionId)
    if (options.dshHome) await waitForNewSession(options.dshHome, priorTabs, 8_000)

    await evaluate(client, tabA.sessionId, `(() => {
      const plan = [...document.querySelectorAll('button,[role=menuitem],[role=option]')].find((node) => /plan mode|^plan$/i.test((node.getAttribute('aria-label') || node.innerText || '').trim()))
      if (plan) plan.click()
      return Boolean(plan)
    })()`)
    await sendGuiPrompt(client, tabA.sessionId, '/plan')
    await client.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }, tabA.sessionId)
    await client.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }, tabA.sessionId)
    await sleep(800)
    await sendGuiPrompt(client, tabA.sessionId, 'reply with the word probe')
    await waitFor(async () => {
      const done = await evaluate(client, tabA.sessionId, `/probe-ok|Plan mode/i.test(document.body.innerText || '')`)
      return done ? true : null
    }, 12_000)
    const planSnap = await evaluate(client, tabA.sessionId, `(() => ({
      plan: /plan mode|planning/i.test(document.body.innerText || ''),
    }))()`)

    await sendGuiPrompt(client, tabA.sessionId, 'reply with the word probe')
    const inFlightLabel = await waitFor(async () => {
      const label = await evaluate(client, tabA.sessionId, `(() => {
        const stop = [...document.querySelectorAll('button,[role=button]')].find((node) => {
          const text = (node.getAttribute('aria-label') || node.getAttribute('title') || node.innerText || '')
          return /stop generating|stop|cancel|abort|interrupt/i.test(text)
        })
        return stop ? (stop.getAttribute('aria-label') || stop.getAttribute('title') || stop.innerText || 'stop') : ''
      })()`)
      return label || null
    }, 4_000)
    const inFlight = Boolean(inFlightLabel)
    let queuedBehindInFlight = false
    if (inFlight) {
      await evaluate(client, tabA.sessionId, `(() => {
        const box = document.querySelector('[aria-label*="Describe what you want"], [aria-label*="Message or run a task"], [role=textbox], textarea, [contenteditable=true]')
        if (!box) return false
        box.focus()
        return true
      })()`)
      await client.send('Input.insertText', { text: 'reply with the word probe' }, tabA.sessionId)
      await client.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }, tabA.sessionId)
      await client.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }, tabA.sessionId)
      queuedBehindInFlight = Boolean(await waitFor(async () => {
        if (!options.dshHome) return null
        const queuedLog = readSessionSnapshots(options.dshHome).some((snapshot) => snapshot.queuedBehindInFlight)
        return queuedLog ? true : null
      }, 2_500))
    }
    const cancelLabels = await listControlLabels(client, tabA.sessionId)
    const cancelLabel = await waitFor(async () => {
      const clicked = await clickCancel(client, tabA.sessionId)
      return clicked || null
    }, 8_000)
    const cancelled = Boolean(cancelLabel)
    await sleep(400)
    await sendGuiPrompt(client, tabA.sessionId, 'reply with the word probe')
    await sendGuiPrompt(client, tabA.sessionId, 'reply with the word probe')
    const tabADone = await waitFor(async () => {
      const ui = await evaluate(client, tabA.sessionId, `/probe-ok/.test(document.body.innerText || '')`)
      if (!ui) return null
      if (!options.dshHome) return true
      const created = readSessionSnapshots(options.dshHome).filter((snapshot) => snapshot.id && !priorTabs.includes(snapshot.id) && snapshot.turns)
      return created.length >= 1 ? true : null
    }, options.timeoutMs || 25_000)
    const tabAUi = Boolean(await evaluate(client, tabA.sessionId, `/probe-ok/.test(document.body.innerText || '')`))
    const tabATurns = options.dshHome
      ? readSessionSnapshots(options.dshHome).filter((snapshot) => snapshot.id && !priorTabs.includes(snapshot.id) && snapshot.turns).length >= 1
      : Boolean(tabADone)

    const priorB = options.dshHome ? readSessionSnapshots(options.dshHome).map((snapshot) => snapshot.id).filter(Boolean) : priorTabs
    const tabB = await openGuiPage(client, options.launchUrl)
    if (!tabB.composerReady) {
      return { ok: false, blocked: true, reason: 'isolated GUI composer did not appear on tab B', twoTabs: true, cancelled, inFlight: Boolean(inFlight), queuedBehindInFlight: Boolean(queuedBehindInFlight), queued: Boolean(queuedBehindInFlight) }
    }
    if (workspacePath) {
      await pinFixtureWorkspace(client, tabB.sessionId, workspacePath, workspaceNeedle)
    }
    await clickNewSession(client, tabB.sessionId)
    if (options.dshHome) await waitForNewSession(options.dshHome, priorB, 8_000)
    await sendGuiPrompt(client, tabB.sessionId, 'reply with the word probe')
    const tabBDone = await waitFor(async () => {
      const ui = await evaluate(client, tabB.sessionId, `/probe-ok/.test(document.body.innerText || '')`)
      if (!ui) return null
      if (!options.dshHome) return true
      const created = readSessionSnapshots(options.dshHome).filter((snapshot) => snapshot.id && !priorTabs.includes(snapshot.id) && snapshot.turns)
      return created.length >= 2 ? true : null
    }, options.timeoutMs || 25_000)
    const tabBUi = Boolean(await evaluate(client, tabB.sessionId, `/probe-ok/.test(document.body.innerText || '')`))
    const tabBTurns = options.dshHome
      ? readSessionSnapshots(options.dshHome).filter((snapshot) => snapshot.id && !priorTabs.includes(snapshot.id) && snapshot.turns).length >= 2
      : Boolean(tabBDone)

    return {
      ok: Boolean(tabADone && tabBDone),
      blocked: false,
      twoTabs: true,
      tabAUi: Boolean(tabAUi),
      tabBUi: Boolean(tabBUi),
      planMode: Boolean(planSnap?.plan),
      cancelled: Boolean(cancelled),
      inFlight: Boolean(inFlight),
      queuedBehindInFlight: Boolean(queuedBehindInFlight),
      queued: Boolean(queuedBehindInFlight),
      cancelLabel: cancelLabel || '',
      cancelLabels: cancelLabel ? [cancelLabel, ...cancelLabels] : cancelLabels,
      reason: tabADone && tabBDone
        ? 'two isolated GUI tabs completed fixture turns'
        : `isolated GUI tabs did not both complete; tabAUi=${Boolean(tabAUi)}; tabBUi=${Boolean(tabBUi)}; tabATurns=${Boolean(tabATurns)}; tabBTurns=${Boolean(tabBTurns)}`,
    }
  } catch (error) {
    return { ok: false, blocked: true, reason: String(error?.message || error).slice(0, 180) }
  } finally {
    client?.close()
    child.kill('SIGTERM')
    await Promise.race([
      new Promise((resolve) => child.once('exit', resolve)),
      sleep(1500),
    ])
    if (child.exitCode === null) child.kill('SIGKILL')
    try { rmSync(userDataDir, { recursive: true, force: true }) } catch { /* chrome may still be flushing */ }
  }
}
