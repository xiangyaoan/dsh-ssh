/**
 * SSH session manager.
 *
 * One session is one `ssh2` client with one PTY shell. The user's keystrokes
 * and the agent's commands both land in that same shell, so the working
 * directory, environment variables and any `sudo` the user unlocked carry
 * over between them, and everything either side types is echoed back to the
 * terminal. The agent never owns a private channel.
 */
import { readFileSync } from 'node:fs'
// ssh2 is CommonJS; its named exports are not statically analysable.
import ssh2 from 'ssh2'
const { Client } = ssh2

/** Output retained per session for a late reader; the page streams live. */
const RING_BYTES = 256 * 1024

/** Longest a single agent command may run before it is reported as still running. */
const DEFAULT_TIMEOUT_MS = 60_000

/**
 * @typedef {{ id: string, connectionId: string, createdAt: number, seq: number,
 *   ring: string[], ringBytes: number, ready: boolean, closed: boolean,
 *   exit: string, client: Client|null, shell: import('ssh2').ClientChannel|null,
 *   waiter: { resolve: (v: any) => void, reject: (e: Error) => void, timer: NodeJS.Timeout|null } | null,
 *   settleTimer: NodeJS.Timeout|null, lastOutputAt: number }}
 */
let Session

export class SshSessions {
  constructor() {
    /** @type {Map<string, Session>} */
    this.sessions = new Map()
    this.listeners = new Map()
    this.seq = 0
    this.disposed = false
  }

  /**
   * Authenticate with whichever of password / key the profile carries.
   * @param {object} connection - the catalog entry with secrets merged in.
   */
  _auth(connection) {
    const auth = {}
    if (typeof connection.username === 'string' && connection.username !== '') auth.username = connection.username
    if (typeof connection.password === 'string' && connection.password !== '') auth.password = connection.password
    // A caller may hand over the key material directly instead of a path.
    if (typeof connection.privateKey === 'string' && connection.privateKey !== '') {
      auth.privateKey = connection.privateKey
      if (typeof connection.passphrase === 'string' && connection.passphrase !== '') auth.passphrase = connection.passphrase
    }
    if (typeof connection.privateKeyPath === 'string' && connection.privateKeyPath !== '') {
      try {
        auth.privateKey = readFileSync(connection.privateKeyPath, 'utf8')
        if (typeof connection.passphrase === 'string' && connection.passphrase !== '') auth.passphrase = connection.passphrase
      } catch (error) {
        throw new Error(`无法读取私钥 ${connection.privateKeyPath}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    if (auth.password === undefined && auth.privateKey === undefined) {
      throw new Error('该连接没有可用的认证方式：请填写密码或私钥路径')
    }
    return auth
  }

  /**
   * Open a new session on a connection.
   * @param {object} connection
   * @param {{ cols?: number, rows?: number }} [size]
   * @returns {Promise<{ session: object }>}
   */
  async open(connection, size = {}) {
    if (this.disposed) throw new Error('SSH 服务已停止')
    const id = `s-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
    const client = new Client()
    /** @type {Session} */
    const session = {
      id, connectionId: connection.id, createdAt: Date.now(), seq: 0,
      ring: [], ringBytes: 0, ready: false, closed: false, exit: '',
      client, shell: null, waiter: null, settleTimer: null, lastOutputAt: Date.now(),
    }
    this.sessions.set(id, session)
    this._emit(connection.id, { type: 'session', action: 'open', sessionId: id })

    const fail = (error) => {
      session.closed = true
      session.exit = String(error instanceof Error ? error.message : error)
      this._emit(connection.id, { type: 'session', action: 'error', sessionId: id, error: session.exit })
      this._rejectWaiter(session, new Error(session.exit))
      try { client.end() } catch { /* ignore */ }
    }

    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { client.end(); reject(new Error(`连接 ${connection.host}:${connection.port} 超时`)) }, 20_000)
      client.once('ready', () => {
        clearTimeout(timer)
        client.shell({ term: 'xterm-256color', cols: size.cols ?? 120, rows: size.rows ?? 30 }, (error, stream) => {
          if (error) { fail(error); reject(new Error(session.exit)); return }
          session.shell = stream
          session.ready = true
          stream.on('data', (chunk) => this._push(session, chunk))
          stream.stderr.on('data', (chunk) => this._push(session, chunk))
          stream.on('close', () => {
            session.closed = true
            if (session.exit === '') session.exit = '会话已关闭'
            this._emit(connection.id, { type: 'session', action: 'close', sessionId: id, exit: session.exit })
            this._rejectWaiter(session, new Error(session.exit))
            try { client.end() } catch { /* ignore */ }
          })
          this._emit(connection.id, { type: 'session', action: 'ready', sessionId: id })
          resolve()
        })
      })
      client.once('error', (error) => { clearTimeout(timer); fail(error); reject(new Error(session.exit)) })
      client.once('end', () => { clearTimeout(timer); if (!session.ready) { fail(new Error('服务器关闭了连接')); reject(new Error(session.exit)) } })
      try {
        client.connect({ host: connection.host, port: connection.port, ...this._auth(connection), readyTimeout: 20_000, keepaliveInterval: 15_000 })
      } catch (error) { clearTimeout(timer); fail(error); reject(new Error(session.exit)) }
    })

    return { session: this.describe(session) }
  }

  /** Append output to the ring and notify listeners. */
  _push(session, chunk) {
    const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
    if (text === '') return
    session.seq += 1
    session.ring.push(text)
    session.ringBytes += text.length
    while (session.ringBytes > RING_BYTES && session.ring.length > 1) {
      session.ringBytes -= session.ring[0].length
      session.ring.shift()
    }
    session.lastOutputAt = Date.now()
    this._emit(session.connectionId, { type: 'output', sessionId: session.id, seq: session.seq, data: text })
  }

  _emit(connectionId, event) {
    const set = this.listeners.get(connectionId)
    if (!set) return
    for (const listener of [...set]) { try { listener(event) } catch { /* a listener must not break the stream */ } }
  }

  /** Subscribe to live events for one connection. Returns an unsubscribe. */
  subscribe(connectionId, listener) {
    if (!this.listeners.has(connectionId)) this.listeners.set(connectionId, new Set())
    this.listeners.get(connectionId).add(listener)
    return () => { this.listeners.get(connectionId)?.delete(listener) }
  }

  _get(sessionId) {
    const session = this.sessions.get(String(sessionId ?? ''))
    if (session === undefined) throw new Error(`会话 ${sessionId} 不存在或已关闭`)
    return session
  }

  describe(session) {
    return {
      // Every field is a definite JSON value: the tool protocol rejects a
      // result that carries `undefined`, which JSON.stringify would drop.
      id: String(session.id),
      connectionId: String(session.connectionId),
      ready: session.ready === true,
      closed: session.closed === true,
      exit: typeof session.exit === 'string' ? session.exit : '',
      createdAt: Number.isFinite(session.createdAt) ? session.createdAt : 0,
      seq: Number.isFinite(session.seq) ? session.seq : 0,
    }
  }

  list(connectionId) {
    return [...this.sessions.values()]
      .filter((session) => connectionId === undefined || session.connectionId === connectionId)
      .map((session) => this.describe(session))
  }

  /**
   * Read output since a sequence number.
   * @returns {{ seq: number, data: string, closed: boolean, exit: string }}
   */
  read(sessionId, since = 0) {
    const session = this._get(sessionId)
    const from = Number(since) || 0
    let data = ''
    // The ring holds the newest output; replay what is still there.
    if (from < session.seq) {
      const want = session.seq - from
      const available = session.ring.length
      const start = Math.max(0, available - want)
      data = session.ring.slice(start).join('')
    }
    return {
      seq: Number.isFinite(session.seq) ? session.seq : 0,
      data: typeof data === 'string' ? data : '',
      closed: session.closed === true,
      exit: typeof session.exit === 'string' ? session.exit : '',
    }
  }

  /**
   * Write raw bytes to the shell. Used for the user's keystrokes and for an
   * agent command the user has already confirmed.
   */
  write(sessionId, data) {
    const session = this._get(sessionId)
    if (session.closed || !session.shell) throw new Error('会话已关闭，无法输入')
    session.shell.write(data)
  }

  resize(sessionId, cols, rows) {
    const session = this.sessions.get(String(sessionId ?? ''))
    if (!session || session.closed || !session.shell) return
    try { session.shell.setWindow(Math.max(2, rows | 0), Math.max(10, cols | 0), 0, 0) } catch { /* the server may not support it */ }
  }

  /**
   * Run one command in the shared shell and wait for its output to settle.
   *
   * The command is written to the same PTY the user sees, so it echoes there.
   * Completion is detected by output going quiet, which is the only signal a
   * plain interactive shell gives.
   * @returns {Promise<{ sessionId: string, output: string, timedOut: boolean }>}
   */
  async run(sessionId, command, { timeoutMs = DEFAULT_TIMEOUT_MS, settleMs = 900 } = {}) {
    const session = this._get(sessionId)
    if (session.closed || !session.shell) throw new Error('会话已关闭，无法执行命令')
    const since = session.seq
    session.shell.write(command.endsWith('\n') ? command : command + '\n')
    const deadline = Date.now() + Math.max(1000, Math.min(timeoutMs, 600_000))
    let last = session.seq
    let quiet = 0
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 120))
      if (session.closed) break
      if (session.seq !== last) { last = session.seq; quiet = 0; continue }
      quiet += 120
      if (quiet >= settleMs) break
    }
    const slice = this.read(session.id, since)
    return {
      sessionId: String(session.id),
      output: typeof slice.data === 'string' ? slice.data : '',
      timedOut: session.closed !== true && Date.now() >= deadline,
    }
  }

  _rejectWaiter(session, error) {
    if (session.settleTimer) { clearTimeout(session.settleTimer); session.settleTimer = null }
    const waiter = session.waiter
    session.waiter = null
    if (waiter) { if (waiter.timer) clearTimeout(waiter.timer); waiter.reject(error) }
  }

  close(sessionId) {
    const session = this.sessions.get(String(sessionId ?? ''))
    if (!session) return { ok: true }
    session.closed = true
    session.exit = session.exit || '会话已关闭'
    try { session.shell?.close() } catch { /* ignore */ }
    try { session.client?.end() } catch { /* ignore */ }
    this.sessions.delete(session.id)
    this._emit(session.connectionId, { type: 'session', action: 'close', sessionId: session.id, exit: session.exit })
    return { ok: true }
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    for (const id of [...this.sessions.keys()]) this.close(id)
    this.listeners.clear()
  }
}
