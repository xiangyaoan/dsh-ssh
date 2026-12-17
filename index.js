/**
 * Host half of the SSH terminal.
 *
 * The page owns the saved connection profiles and mirrors the ticked ones to
 * `$DSH_HOME/dsh-ssh/connections.json` without their secrets; secrets live in
 * the DSH credential store. The same JSON endpoint serves the page (connect,
 * stream, input) and four model tools act on the shared set:
 * ssh_connections, ssh_sessions, ssh_run and ssh_input.
 *
 * Every command the agent runs passes a confirmation gate first: the tool
 * call waits until the user approves or rejects it in the panel.
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { readSecrets, syncSecrets, withSecrets } from './credentials.js'
import { SshSessions } from './ssh.js'
import { ConfirmGate } from './gate.js'

/** Path the page posts its one JSON operation to. */
const ROUTE_PATH = '/dsh-plugin-ssh/api'

/** Largest accepted request body; the shared catalog travels with each request. */
const BODY_LIMIT = 128 * 1024

/** Longest accepted identifier. */
const MAX_IDENTIFIER = 128

/** Longest command the agent may submit in one call. */
const MAX_COMMAND = 8_000

const DSH_HOME = process.env.DSH_HOME ?? path.join(os.homedir(), '.dsh')

/** Shared connections, mirrored from the page. */
const CONNECTIONS_PATH = path.join(DSH_HOME, 'dsh-ssh', 'connections.json')

/** Signature of the last catalog written, so an unchanged set is not rewritten. */
let catalogSignature = null

/** The credential store, set in `apply` from the injected service. */
let credentialStore

/** Live SSH sessions. */
const sessions = new SshSessions()

/** Pending agent commands awaiting the user's decision. */
const gate = new ConfirmGate()

/**
 * The endpoint requires the page's authenticated Peer; the tools need the
 * registry. `credentials` is a hard dependency: without a store there is
 * nowhere to keep passwords or key passphrases.
 */
export const inject = ['webServer', 'tools', 'credentials']

function requireText(value, field) {
  if (typeof value !== 'string' || value.trim().length === 0) throw new Error(`${field} is required`)
  return value.trim()
}

/**
 * Validate the page-supplied connection settings.
 * @param {unknown} input
 */
function normalizeConnection(input) {
  if (typeof input !== 'object' || input === null) throw new Error('connection is required')
  const source = /** @type {Record<string, unknown>} */ (input)
  const host = requireText(source.host, 'host')
  if (/[\s/]/.test(host)) throw new Error('host is invalid')
  const port = typeof source.port === 'string' ? Number(source.port) : source.port
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('port must be between 1 and 65535')
  const username = requireText(source.username, 'username')
  const auth = source.auth === 'key' ? 'key' : 'password'
  const privateKeyPath = typeof source.privateKeyPath === 'string' ? source.privateKeyPath.trim() : ''
  if (auth === 'key' && privateKeyPath === '') throw new Error('privateKeyPath is required for key authentication')
  if (privateKeyPath.length > 1024) throw new Error('privateKeyPath is too long')
  return {
    host, port, username, auth, privateKeyPath,
    password: typeof source.password === 'string' ? source.password : '',
    passphrase: typeof source.passphrase === 'string' ? source.passphrase : '',
  }
}

/**
 * Validate one catalog entry and keep the fields the tools need to name it.
 * @param {unknown} input
 */
function normalizeCatalogEntry(input) {
  if (typeof input !== 'object' || input === null) return null
  const source = /** @type {Record<string, unknown>} */ (input)
  try {
    const config = normalizeConnection(source)
    const idText = typeof source.id === 'string' && source.id.trim() !== '' ? source.id.trim() : ''
    const id = idText !== '' ? idText : `ssh:${config.username}@${config.host}:${config.port}`
    const nameText = typeof source.name === 'string' ? source.name.trim() : ''
    const name = nameText !== '' ? nameText.slice(0, 100) : `${config.username}@${config.host}`
    // Writing through ssh_run / ssh_input is opt-in per connection.
    const writable = source.writable === true
    return { ...config, id, name, writable }
  } catch {
    return null
  }
}

/**
 * Normalize the shared catalog the page sent, dropping unusable entries.
 * @param {unknown} input
 */
function normalizeCatalog(input) {
  if (!Array.isArray(input)) return []
  const entries = []
  for (const item of input) {
    const entry = normalizeCatalogEntry(item)
    if (entry !== null) entries.push(entry)
  }
  return entries
}

/**
 * Mirror the shared connections to disk, owner-readable only, replacing the
 * file atomically. An unchanged catalog is not rewritten. Secrets never enter
 * the file: they are written to the credential store as one record per
 * connection.
 * @param {Array<object>} entries
 */
function syncCatalog(entries) {
  const safe = entries.map(({ password: _password, passphrase: _passphrase, ...rest }) => rest)
  const json = JSON.stringify(safe)
  if (json === catalogSignature) return
  catalogSignature = json
  try {
    fs.mkdirSync(path.dirname(CONNECTIONS_PATH), { recursive: true })
    const temporary = `${CONNECTIONS_PATH}.tmp`
    fs.writeFileSync(temporary, json, { encoding: 'utf8', mode: 0o600 })
    fs.renameSync(temporary, CONNECTIONS_PATH)
  } catch {
    // A read-only home keeps the tools working for this process; only the
    // restart case is lost.
  }
}

/**
 * Read the shared connections and merge their stored secrets. A catalog file
 * an earlier version left with plaintext secrets is migrated on first read.
 */
async function readConnections() {
  let fromFile = []
  try {
    const parsed = JSON.parse(fs.readFileSync(CONNECTIONS_PATH, 'utf8'))
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        const entry = normalizeCatalogEntry(item)
        if (entry !== null) fromFile.push(entry)
      }
    }
  } catch {
    // Missing or malformed: no shared connections yet.
  }
  const hasPlaintext = fromFile.some((entry) =>
    (typeof entry.password === 'string' && entry.password !== '')
    || (typeof entry.passphrase === 'string' && entry.passphrase !== ''))
  if (credentialStore === undefined) {
    // No credential store in this composition: keep the file as it is so a
    // later composition that provides one can still migrate it.
    return fromFile
  }
  const entries = await withSecrets(credentialStore, fromFile)
  if (hasPlaintext) {
    const allStored = entries.every((entry, index) => {
      const before = fromFile[index]
      const passwordOk = before.password === '' || entry.password === before.password
      const passphraseOk = before.passphrase === '' || entry.passphrase === before.passphrase
      return passwordOk && passphraseOk
    })
    if (allStored) {
      catalogSignature = null
      syncCatalog(entries)
      await syncSecrets(credentialStore, entries)
    }
  }
  return entries
}

/** One connection shown to the model, without its secrets. */
function publicConnection(entry) {
  return {
    id: entry.id,
    name: entry.name,
    host: entry.host,
    port: entry.port,
    username: entry.username,
    auth: entry.auth,
    writable: entry.writable === true,
  }
}

/** One connection named in an error message. */
function describeEntry(entry) {
  return `「${entry.name}」(id ${entry.id}，${entry.username}@${entry.host}:${entry.port}，${entry.auth === 'key' ? '私钥' : '密码'})`
}

/** Every shared connection listed in one sentence. */
function describeAll(entries) {
  return entries.map(describeEntry).join('；')
}

/**
 * Resolve which shared connection a tool call acts on.
 * With exactly one shared connection no argument is needed; with several the
 * caller must name one (id, alias, host or user@host).
 * @param {unknown} query
 */
async function resolveConnection(query) {
  const entries = await readConnections()
  if (entries.length === 0) {
    throw new Error('还没有共享给 AI 的 SSH 连接：请在「SSH 终端」页保存连接并勾选「允许 AI 工具使用此连接」。')
  }
  const text = typeof query === 'string' ? query.trim() : ''
  if (text === '') {
    if (entries.length === 1) return entries[0]
    throw new Error(
      `当前有 ${entries.length} 个可用连接：${describeAll(entries)}。请先询问用户要使用哪一个，再把 connection 参数设为对应的 id、别名或 host。`,
    )
  }
  const needle = text.toLowerCase()
  const exact = entries.filter((entry) =>
    entry.id.toLowerCase() === needle
    || entry.name.toLowerCase() === needle
    || entry.host.toLowerCase() === needle
    || `${entry.username}@${entry.host}`.toLowerCase() === needle)
  if (exact.length === 1) return exact[0]
  const partial = entries.filter((entry) =>
    entry.id.toLowerCase().includes(needle)
    || entry.name.toLowerCase().includes(needle)
    || entry.host.toLowerCase().includes(needle))
  if (partial.length === 1) return partial[0]
  if (partial.length === 0) {
    throw new Error(`没有与「${text}」匹配的已保存连接。可用连接：${describeAll(entries)}`)
  }
  throw new Error(
    `「${text}」匹配到多个连接：${describeAll(partial)}。请询问用户要使用哪一个，并用完整的别名或 id 重试。`,
  )
}

/** Read and parse the JSON request body. */
async function readJson(request) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > BODY_LIMIT) throw new Error('request body is too large')
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  if (text.trim().length === 0) throw new Error('request body is empty')
  const value = JSON.parse(text)
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('request body must be a JSON object')
  }
  return value
}

/**
 * Open a session for one page request, resolving secrets from the store when
 * the page no longer holds them.
 */
async function connectFor(body) {
  const config = normalizeConnection(body.connection)
  const id = typeof body.connection?.id === 'string' ? body.connection.id : ''
  // normalizeConnection keeps only the wire fields; the session needs the
  // catalog id so later tool calls can resolve the connection by it.
  config.id = id !== '' ? id : `ssh:${config.username}@${config.host}:${config.port}`
  if (config.password === '' && config.passphrase === '') {
    Object.assign(config, await readSecrets(credentialStore, id))
  }
  return sessions.open(config, { cols: body.cols, rows: body.rows })
}

/** Perform one requested page operation and return the response payload. */
async function runOperation(body) {
  const action = String(body.action ?? '')
  // The page pushes its shared set without needing a live connection.
  if (action === 'catalog') return { ok: true }
  if (action === 'connect') return { ok: true, ...(await connectFor(body)) }
  if (action === 'close') return { ok: true, ...(sessions.close(body.sessionId)) }
  if (action === 'resize') {
    sessions.resize(body.sessionId, Number(body.cols), Number(body.rows))
    return { ok: true }
  }
  if (action === 'input') {
    // The user typed into the terminal. This is a direct human action and
    // never passes the agent's confirmation gate.
    sessions.write(body.sessionId, String(body.data ?? ''))
    return { ok: true }
  }
  if (action === 'read') {
    return { ok: true, ...sessions.read(body.sessionId, body.since) }
  }
  if (action === 'sessions') {
    // The Host is the source of truth for open sessions; the page only renders
    // this list. Name each session after its saved connection so a remounted
    // page (the user left the panel and came back) shows real titles instead
    // of "undefined", and never has to reconnect to find its sessions again.
    const live = sessions.list().filter((session) => !session.closed)
    const byId = new Map((await readConnections()).map((entry) => [entry.id, entry]))
    return {
      ok: true,
      sessions: live.map((session) => {
        const entry = byId.get(session.connectionId)
        const fallback = session.connectionId.startsWith('ssh:') ? session.connectionId.slice(4) : session.connectionId
        return { ...session, name: entry ? entry.name : fallback }
      }),
    }
  }
  if (action === 'gateList') return { ok: true, pending: gate.listPending() }
  if (action === 'gateDecide') {
    const result = gate.decide(body.id, body.approved === true)
    if (!result.ok) throw new Error(result.alreadyDecided ? '该确认已处理或已过期' : '未找到该确认请求')
    return { ok: true }
  }
  throw new Error('unsupported action')
}

/** Write one JSON response. */
function send(response, status, payload) {
  const text = JSON.stringify(payload)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  response.end(text)
}

/** Describe one failure for the page without leaking anything but its reason. */
function describeFailure(error) {
  if (error instanceof Error) {
    const code = /** @type {{ code?: unknown }} */ (error).code
    return { message: error.message, ...(typeof code === 'string' ? { code } : {}) }
  }
  return { message: String(error) }
}

/** Render any tool value as one JSON text block. */
function renderJson(_args, value) {
  return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
}

/** Output declaration shared by the tools: one JSON object, shown as text. */
const TEXT_OUTPUT = { schema: { type: 'object' }, render: renderJson }

/** The connection argument shared by the data tools. */
const CONNECTION_PARAMETER = {
  type: 'string',
  description: 'Saved connection to use: its id, alias, host, or user@host. Omit it only when exactly one connection is shared; when several exist, ask the user which one and pass their answer here.',
}

/** Validate a command string and keep it within one tool call. */
function commandText(value) {
  const command = requireText(value, 'command')
  if (command.length > MAX_COMMAND) throw new Error(`command is too long (over ${MAX_COMMAND} characters)`)
  return command
}

/** List the shared connections so the model can choose one. */
const CONNECTIONS_TOOL = {
  name: 'ssh_connections',
  description: 'List the SSH connections the user shared with the agent from the SSH terminal page: id, alias, host, port, username, auth method and whether agent commands are allowed. Never shows passwords or key passphrases. Use it when you do not know which connections exist; pass one of them as the connection argument of ssh_sessions, ssh_run or ssh_input.',
  parameters: { type: 'object', additionalProperties: false, properties: {} },
  output: TEXT_OUTPUT,
  async execute() {
    return { connections: (await readConnections()).map(publicConnection) }
  },
}

/**
 * Open or list interactive sessions.
 *
 * A session is a real shell on the host that the user can also type into.
 * Opening one is visible to the user in the terminal panel.
 */
const SESSIONS_TOOL = {
  name: 'ssh_sessions',
  description: 'Open a new interactive SSH session on a shared connection, or list the sessions that are currently open. A session is a real shell shared with the user: whatever you run in it is echoed in the terminal the user is watching, and the user can type into the same shell. Opening a session does not run any command.',
  parameters: {
    type: 'object',
    additionalProperties: false,
    properties: {
      connection: CONNECTION_PARAMETER,
      open: { type: 'boolean', description: 'True to open a new session; omit or false to only list the open ones.' },
    },
    required: [],
  },
  output: TEXT_OUTPUT,
  async execute(args) {
    if (args.open !== true) return { sessions: sessions.list().map(publicSession) }
    const connection = await resolveConnection(args.connection)
    const { session } = await sessions.open(connection, {})
    return { session: publicSession(session), sessions: sessions.list().map(publicSession) }
  },
}

/** One session shown to the model. */
function publicSession(session) {
  return {
    id: String(session.id),
    connectionId: String(session.connectionId),
    ready: session.ready === true,
    closed: session.closed === true,
    exit: typeof session.exit === 'string' ? session.exit : '',
  }
}

/**
 * Run one command in a session after the user confirms it.
 *
 * The call blocks until the user approves or rejects the command in the
 * panel; a rejection returns a refusal rather than running anything.
 */
const RUN_TOOL = {
  name: 'ssh_run',
  description: 'Run one shell command inside an open SSH session and return the output it produced. The command is typed into the same terminal the user is watching, and it only runs after the user approves it in the panel — the call waits for that decision, so tell the user what you intend to run and why before calling this. The session must already exist (open one with ssh_sessions). Output is collected until the shell goes quiet; a command that keeps producing output is reported with timedOut true and keeps running.',
  parameters: {
    type: 'object',
    additionalProperties: false,
    properties: {
      sessionId: { type: 'string', description: 'Session to run in, from ssh_sessions.' },
      command: { type: 'string', description: 'The shell command to run, exactly as typed. It is sent to the interactive shell followed by a newline.' },
      connection: CONNECTION_PARAMETER,
    },
    required: ['sessionId', 'command'],
  },
  output: TEXT_OUTPUT,
  async execute(args) {
    const session = sessions.list().find((item) => item.id === String(args.sessionId ?? ''))
    if (session === undefined) throw new Error(`会话 ${args.sessionId} 不存在或已关闭；先用 ssh_sessions 打开一个`)
    const connection = await resolveConnection(args.connection ?? session.connectionId)
    if (connection.writable !== true) {
      throw new Error(
        `连接「${connection.name}」未允许 AI 执行命令：请在「SSH 终端」页勾选「允许 AI 工具使用此连接」后再试。`,
      )
    }
    const command = commandText(args.command)
    const decision = await gate.ask({
      sessionId: session.id, connectionId: connection.id,
      connectionName: connection.name, command,
    })
    if (!decision.approved) {
      return { sessionId: session.id, command, approved: false, output: '', message: '用户拒绝了这条命令，未执行。' }
    }
    const result = await sessions.run(session.id, command)
    return {
      sessionId: result.sessionId, command, approved: true,
      output: result.output, timedOut: result.timedOut,
    }
  },
}

/**
 * Send raw input to a session.
 *
 * Used for keystrokes that are not a command — answering a prompt the
 * previous command raised, sending Ctrl+C, or tab-completing. Also gated.
 */
const INPUT_TOOL = {
  name: 'ssh_input',
  description: 'Send raw keystrokes to an open SSH session: answer a prompt a command is waiting on (such as "are you sure?"), send a control character like \\u0003 for Ctrl+C, or tab-complete. Like ssh_run this waits for the user to approve it in the panel. Prefer ssh_run for a whole command; use this only for input a running command is waiting for.',
  parameters: {
    type: 'object',
    additionalProperties: false,
    properties: {
      sessionId: { type: 'string', description: 'Session to write to, from ssh_sessions.' },
      data: { type: 'string', description: 'The exact text to send. Control characters may be escaped such as \\u0003 for Ctrl+C and \\u0004 for Ctrl+D.' },
      connection: CONNECTION_PARAMETER,
    },
    required: ['sessionId', 'data'],
  },
  output: TEXT_OUTPUT,
  async execute(args) {
    const session = sessions.list().find((item) => item.id === String(args.sessionId ?? ''))
    if (session === undefined) throw new Error(`会话 ${args.sessionId} 不存在或已关闭；先用 ssh_sessions 打开一个`)
    const connection = await resolveConnection(args.connection ?? session.connectionId)
    if (connection.writable !== true) {
      throw new Error(`连接「${connection.name}」未允许 AI 执行命令：请在「SSH 终端」页勾选「允许 AI 工具使用此连接」后再试。`)
    }
    const data = String(args.data ?? '')
    if (data.length === 0) throw new Error('data is required')
    if (data.length > MAX_COMMAND) throw new Error('data is too long')
    const decision = await gate.ask({
      sessionId: session.id, connectionId: connection.id,
      connectionName: connection.name, command: `<input> ${JSON.stringify(data)}`,
    })
    if (!decision.approved) {
      return { sessionId: session.id, data, approved: false, message: '用户拒绝了这次输入，未发送。' }
    }
    sessions.write(session.id, data)
    return { sessionId: session.id, data, approved: true }
  },
}

/**
 * Register the package's HTTP endpoint and model tools for the lifetime of this plugin.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 */
export function apply(ctx) {
  // `credentials` is declared in `inject`, so the service is present here.
  credentialStore = ctx.credentials
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: ROUTE_PATH,
    auth: 'required',
    handler: async (request, response) => {
      if (request.method !== 'POST') {
        response.writeHead(405, { allow: 'POST', 'cache-control': 'no-store' })
        response.end()
        return
      }
      let body
      try {
        body = await readJson(request)
      } catch (error) {
        send(response, 400, { ok: false, error: describeFailure(error) })
        return
      }
      try {
        const result = await runOperation(body)
        // Every page request carries the shared catalog, so the model tools see
        // exactly what the page currently shares, including deletions.
        if (Array.isArray(body.catalog)) {
          const entries = normalizeCatalog(body.catalog)
          syncCatalog(entries)
          await syncSecrets(credentialStore, entries)
        }
        send(response, 200, result)
      } catch (error) {
        // A refused connection, a server error, or an unknown session is a
        // normal answer the page shows; nothing is retried.
        send(response, 200, { ok: false, error: describeFailure(error) })
      }
    },
  }), 'dsh-ssh: api route')

  ctx.effect(() => ctx.tools.register(CONNECTIONS_TOOL), 'dsh-ssh: ssh_connections tool')
  ctx.effect(() => ctx.tools.register(SESSIONS_TOOL), 'dsh-ssh: ssh_sessions tool')
  ctx.effect(() => ctx.tools.register(RUN_TOOL), 'dsh-ssh: ssh_run tool')
  ctx.effect(() => ctx.tools.register(INPUT_TOOL), 'dsh-ssh: ssh_input tool')

  ctx.effect(() => () => {
    gate.rejectAll()
    gate.dispose()
    sessions.dispose()
  }, 'dsh-ssh: dispose')
}
