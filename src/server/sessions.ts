import { randomUUID } from 'node:crypto'
import type { RequestHandler } from 'express'
import { SandboxWorkspace } from './sandbox.ts'

const TTL = 30 * 60_000
type Session = { workspace: SandboxWorkspace; touched: number; active: number }

export function createSessions() {
  const sessions = new Map<string, Session>()
  function sweep() {
    for (const [key, session] of sessions) {
      if (!session.active && Date.now() - session.touched >= TTL) {
        sessions.delete(key)
        session.workspace.dispose()
      }
    }
  }
  const timer = setInterval(sweep, 60_000)
  timer.unref()

  const attach: RequestHandler = (req, res, next) => {
    res.set('Cache-Control', 'private, no-store')
    sweep()
    const token = req.headers.cookie?.match(/(?:^|;\s*)undoai_sid=([a-f0-9-]{36})(?:;|$)/)?.[1]
    let session = token && sessions.get(token)
    const expected = req.get('X-UndoAI-Workspace')
    if (expected && (!session || session.workspace.workspaceId !== expected)) {
      res.status(409).json({ error: 'Workspace changed. Reload the workbench before continuing.' })
      return
    }
    if (!session) {
      if (req.path.includes('/proposals/') || req.path.includes('/restore/')) {
        res.status(409).json({ error: 'Session expired. Reload the workbench.' })
        return
      }
      if (sessions.size >= 64) {
        res.status(503).json({ error: 'All demo workspaces are busy. Try again later.' })
        return
      }
      const id = randomUUID()
      session = { workspace: new SandboxWorkspace(), active: 0, touched: Date.now() }
      sessions.set(id, session)
      res.cookie('undoai_sid', id, {
        httpOnly: true,
        sameSite: req.secure ? 'none' : 'lax',
        secure: req.secure,
        path: '/api'
      })
    }
    const current = session
    current.active++
    res.locals.workspace = current.workspace
    res.once('close', () => {
      current.active--
      current.touched = Date.now()
    })
    next()
  }
  function dispose() {
    clearInterval(timer)
    for (const session of sessions.values()) session.workspace.dispose()
    sessions.clear()
  }
  return { attach, dispose }
}
