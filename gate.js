/**
 * Confirmation gate for agent commands.
 *
 * Every command the agent wants to run is held here until the user approves or
 * rejects it in the panel. The agent's tool call stays pending meanwhile, so
 * the model cannot proceed until a decision exists. A gate expires so a
 * forgotten prompt does not hold a tool call open forever.
 */

/** How long an undecided command waits before it is reported as pending. */
const DEFAULT_TTL_MS = 120_000

export class ConfirmGate {
  constructor() {
    /** @type {Map<string, object>} */
    this.pending = new Map()
    this.listeners = new Set()
    this.seq = 0
  }

  /** Subscribe to gate events (created / decided). Returns an unsubscribe. */
  subscribe(listener) {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  _emit(event) {
    for (const listener of [...this.listeners]) { try { listener(event) } catch { /* ignore */ } }
  }

  /**
   * Hold one command and resolve when the user decides.
   * @returns {Promise<{ approved: boolean, decisionId: string }>}
   */
  async ask({ sessionId, connectionId, connectionName, command, ttlMs = DEFAULT_TTL_MS }) {
    const id = `g-${++this.seq}-${Date.now().toString(36)}`
    const entry = {
      id, sessionId, connectionId, connectionName, command,
      createdAt: Date.now(), decided: false, approved: null,
      resolve: null, timer: null,
    }
    return new Promise((resolve) => {
      entry.resolve = resolve
      this.pending.set(id, entry)
      entry.timer = setTimeout(() => {
        if (entry.decided) return
        entry.decided = true
        entry.approved = false
        entry.resolve = null
        this.pending.delete(id)
        this._emit({ type: 'gate', action: 'expired', ...this.describe(entry) })
        resolve({ approved: false, decisionId: id })
      }, Math.max(1000, ttlMs))
      // Announce only after `resolve` is wired: a listener that decides
      // synchronously on `created` must be able to settle the promise.
      this._emit({ type: 'gate', action: 'created', ...this.describe(entry) })
    })
  }

  describe(entry) {
    return {
      id: entry.id, sessionId: entry.sessionId, connectionId: entry.connectionId,
      connectionName: entry.connectionName, command: entry.command, createdAt: entry.createdAt,
    }
  }

  /** List commands still waiting for a decision. */
  listPending() {
    return [...this.pending.values()].map((entry) => this.describe(entry))
  }

  /**
   * Record the user's decision. The first decision wins; a repeat is a no-op.
   * @returns {{ ok: boolean, alreadyDecided?: boolean }}
   */
  decide(id, approved) {
    const entry = this.pending.get(String(id ?? ''))
    if (entry === undefined) return { ok: false, alreadyDecided: true }
    if (entry.decided) return { ok: false, alreadyDecided: true }
    entry.decided = true
    entry.approved = Boolean(approved)
    clearTimeout(entry.timer)
    this.pending.delete(id)
    this._emit({ type: 'gate', action: 'decided', approved: entry.approved, ...this.describe(entry) })
    const resolve = entry.resolve
    entry.resolve = null
    if (resolve) resolve({ approved: entry.approved, decisionId: entry.id })
    return { ok: true }
  }

  /** Reject everything still waiting; used when a session closes. */
  rejectAll(sessionId) {
    for (const [id, entry] of [...this.pending.entries()]) {
      if (sessionId !== undefined && entry.sessionId !== sessionId) continue
      this.decide(id, false)
    }
  }

  dispose() {
    for (const id of [...this.pending.keys()]) this.decide(id, false)
    this.listeners.clear()
  }
}
