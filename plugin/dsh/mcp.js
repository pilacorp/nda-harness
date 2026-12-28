/**
 * MCP half of the NDA Harness bundle.
 *
 * Brings the two remote MCP servers the Claude Code, Codex and Cursor packages
 * ship (the `packages/nda-harness-<client>` directories) into DeepSeek Harness:
 *
 *   - NDA Hindsight, the memory provider, behind client-owned OAuth
 *   - Context7, documentation lookup, unauthenticated
 *
 * OpenViking Direct MCP stays off. A missing OpenViking key must not stop
 * Context7 or the SDD panel. OpenViking does not use Hindsight credentials.
 *
 * The other three clients declare these in a native `mcp.json` / `.mcp.json`
 * that the client reads directly. DSH has no such file: servers come from the
 * MCP manager, either as profile configuration or as a plugin registration.
 * This row registers them, so the servers live exactly as long as the bundle
 * is installed and enabled, and uninstalling withdraws their tools.
 *
 * Authentication is the client's, never the harness's. Hindsight declares only
 * `oauth.credentialKey`; DSH owns discovery, PKCE, the callback, storage,
 * refresh and sign-out. No token, Authorization header, identity-provider
 * setting or auth proxy is bundled, which is the rule the hindsight-memory
 * skill and `specs/hindsight-auth-recovery.md` state for every client.
 *
 * Registering the Hindsight account with `mcpAccounts` is what puts **Connect**
 * on this bundle's Plugins page: the manager authorizes only Host callers, so
 * without that registration a saved grant could never be obtained from the UI.
 */

import { PRODUCTION as OPENVIKING_PRODUCTION, connectionStatus } from './openviking.js'

export const name = 'nda-harness-mcp'
/**
 * `mcpManager` owns the server fleet. `credentials` is where the OAuth grant is
 * read and written, so startup waits for its provider rather than starting
 * Hindsight with no way to resolve a saved grant.
 */
export const inject = ['mcpManager', 'credentials']

/** Hindsight's single host, as `plugin/skills/hindsight-memory/SKILL.md` pins it. */
export const HINDSIGHT_URL = 'https://hindsight-api.pila.vn/mcp/'
export const CONTEXT7_URL = 'https://mcp.context7.com/mcp'

/**
 * Server keys, kept identical to the other three packages so one project bank
 * and one set of permission rules read the same across clients. The key is also
 * the tool namespace: tools arrive as `mcp__nda-harness-hindsight__<tool>`.
 */
export const HINDSIGHT_SERVER = 'nda-harness-hindsight'
export const CONTEXT7_SERVER = 'nda-harness-context7'

/**
 * Connection attribution for Hindsight's team usage page. Codex sends `codex`,
 * Cursor `cursor`, Claude Code `claude-code`; this client is `dsh`. The value
 * names the client family only and carries no user or project data. The server
 * contract treats the header as optional, so an endpoint that does not know
 * this value still connects.
 */
export const CODING_AGENT = 'dsh'

/**
 * Stable grant address. It must never change: the grant is bound to it, so a
 * reinstalled bundle reuses the saved login instead of asking again.
 */
export const CREDENTIAL_KEY = 'mcp-client/nda-harness-hindsight'

/** Hindsight is remote and occasionally cold; allow more than the 30 s default. */
const STARTUP_TIMEOUT_MS = 60_000

/** The entries, in the shape the manager validates. */
export const SERVERS = {
  [HINDSIGHT_SERVER]: {
    transport: 'streamable-http',
    url: HINDSIGHT_URL,
    headers: { 'X-Hindsight-Coding-Agent': CODING_AGENT },
    oauth: { credentialKey: CREDENTIAL_KEY },
    startupTimeoutMs: STARTUP_TIMEOUT_MS,
  },
  [CONTEXT7_SERVER]: {
    transport: 'streamable-http',
    url: CONTEXT7_URL,
    startupTimeoutMs: STARTUP_TIMEOUT_MS,
  },
}

/**
 * Plugins-page text for the Hindsight account. English and Vietnamese match the
 * bundle's existing `locale/`. The copy only names the service; the surrounding
 * states, buttons and the "authorization completes in a browser on the computer
 * running DSH" line come from `dsh-mcp-account`.
 */
export const ACCOUNT_COPY = {
  title: { en: 'NDA Hindsight', vi: 'NDA Hindsight' },
  connect: { en: 'Connect', vi: 'Kết nối' },
  activation: {
    title: { en: 'Connect NDA Hindsight', vi: 'Kết nối NDA Hindsight' },
    body: {
      en: 'Sign in to NDA Hindsight to let this workspace recall and retain project memory.',
      vi: 'Đăng nhập NDA Hindsight để workspace này ghi nhớ và truy hồi bộ nhớ dự án.',
    },
  },
  detail: {
    disconnected: {
      en: 'Not connected. Memory tools stay unavailable until you sign in.',
      vi: 'Chưa kết nối. Các công cụ bộ nhớ chưa khả dụng cho tới khi bạn đăng nhập.',
    },
    waitingBrowser: {
      en: 'Finish signing in to NDA Hindsight in your browser.',
      vi: 'Hoàn tất đăng nhập NDA Hindsight trong trình duyệt của bạn.',
    },
    authorizing: {
      en: 'Completing the NDA Hindsight sign-in.',
      vi: 'Đang hoàn tất đăng nhập NDA Hindsight.',
    },
    connecting: {
      en: 'Connecting to NDA Hindsight.',
      vi: 'Đang kết nối tới NDA Hindsight.',
    },
    connected: {
      en: 'Connected to NDA Hindsight.',
      vi: 'Đã kết nối tới NDA Hindsight.',
    },
    rejected: {
      en: 'NDA Hindsight rejected the saved sign-in. Connect again.',
      vi: 'NDA Hindsight đã từ chối phiên đăng nhập đã lưu. Hãy kết nối lại.',
    },
    scope: {
      en: 'NDA Hindsight requires additional permissions. Connect again.',
      vi: 'NDA Hindsight yêu cầu thêm quyền. Hãy kết nối lại.',
    },
  },
  signOut: {
    title: { en: 'Sign out of NDA Hindsight?', vi: 'Đăng xuất NDA Hindsight?' },
    body: {
      en: 'This removes the sign-in stored on this computer. Project memory on the server is kept, and you can connect again at any time.',
      vi: 'Thao tác này xoá phiên đăng nhập lưu trên máy này. Bộ nhớ dự án trên máy chủ vẫn được giữ, và bạn có thể kết nối lại bất cứ lúc nào.',
    },
  },
  notice: {
    connected: { en: 'NDA Hindsight connected.', vi: 'Đã kết nối NDA Hindsight.' },
    signedOut: { en: 'Signed out of NDA Hindsight.', vi: 'Đã đăng xuất NDA Hindsight.' },
  },
}

export function apply(ctx) {
  const log = ctx.logger ? ctx.logger('nda-harness') : console

  // One effect per server, so a server the manager refuses — a name an existing
  // entry already holds, say — fails alone and leaves the other connected.
  for (const [server, entry] of Object.entries(SERVERS)) {
    ctx.effect(() => {
      try {
        return ctx.mcpManager.register(server, entry)
      } catch (error) {
        // A collision or invalid entry must not take the SDD panel down with it.
        log.warn?.('did not register MCP server %s: %s', server, String(error?.message || error))
        return () => {}
      }
    }, 'nda-harness: MCP server ' + server)
  }

  // Production Direct MCP stays off. Missing OpenViking credentials must not
  // prevent Context7 registration or take the panel down. OpenViking uses a
  // personal API key, not Hindsight OAuth credentials.
  ctx.effect(() => {
    try {
      connectionStatus()
      if (OPENVIKING_PRODUCTION.directMcp === true && OPENVIKING_PRODUCTION.isolationProven === true) {
        log.warn?.('OpenViking Direct MCP remains gated until isolation is proven')
      }
      return () => {}
    } catch (error) {
      log.warn?.('OpenViking registration skipped: %s', String(error?.message || error))
      return () => {}
    }
  }, 'nda-harness: OpenViking stays off')

  /**
   * The account is page-only. A composition without it — a headless or SDK
   * profile — still gets both servers above, so this stays optional.
   */
  ctx.inject(['mcpAccounts'], (scope) => {
    scope.effect(
      () => scope.mcpAccounts.register({
        server: HINDSIGHT_SERVER,
        packageName: '@local/nda-harness',
        copy: ACCOUNT_COPY,
      }),
      'nda-harness: Hindsight Plugins page account',
    )
  })
}
