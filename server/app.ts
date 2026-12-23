import { createReadStream, existsSync, statSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { extname, join, normalize } from 'node:path'
import type { SyncRequest } from '../shared/visits.js'
import type { Store } from './store.js'

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
}
const LARGEST = 2_000_000
const MOST_TRIES = 5
const QUARTER = 15 * 60 * 1000

class Refused extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const parts: Buffer[] = []
  let size = 0
  for await (const part of req) {
    size += (part as Buffer).length
    if (size > LARGEST) throw new Refused(413, 'That is too much at once.')
    parts.push(part as Buffer)
  }
  try {
    const value: unknown = JSON.parse(Buffer.concat(parts).toString('utf8'))
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>
  } catch {
    // answered below
  }
  throw new Refused(400, 'Send JSON.')
}

const isText = (v: unknown, longest = 100): v is string => typeof v === 'string' && v.length > 0 && v.length <= longest
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

function asSync(body: Record<string, unknown>): SyncRequest {
  const { since, changes } = body
  const fine =
    Number.isSafeInteger(since) &&
    Array.isArray(changes) &&
    changes.length <= 100 &&
    changes.every(
      (c) =>
        isRecord(c) && isText(c.id) && isText(c.visit) && isRecord(c.set) && isRecord(c.seen) && Object.values(c.seen).every(Number.isSafeInteger) &&
        (c.delete === undefined || typeof c.delete === 'boolean') && (c.seenVisit === undefined || Number.isSafeInteger(c.seenVisit)),
    )
  if (!fine) throw new Refused(400, 'That is not a sync request.')
  return body as unknown as SyncRequest
}

export function createApp(store: Store, assets: string | null, now = Date.now) {
  const tries = new Map<string, number[]>()

  async function api(req: IncomingMessage, path: string): Promise<unknown> {
    if (req.method !== 'POST') throw new Refused(405, 'Use POST.')
    // A form on another website can't send this type without asking first, and it isn't allowed to.
    if (!req.headers['content-type']?.startsWith('application/json')) throw new Refused(415, 'Send JSON.')
    const body = await readJson(req)
    if (path === '/api/sign-in') {
      if (!isText(body.email, 200) || !isText(body.password, 200)) throw new Refused(400, 'Send an email and a password.')
      const who = body.email.trim().toLowerCase()
      const recent = (tries.get(who) ?? []).filter((t) => t > now() - QUARTER)
      if (recent.length >= MOST_TRIES) throw new Refused(429, 'Too many tries. Wait a quarter of an hour.')
      const person = store.signIn(who, body.password)
      if (person) tries.delete(who)
      else tries.set(who, [...recent, now()])
      if (tries.size > 10_000) tries.clear()
      if (!person) throw new Refused(401, "That email and password don't go together.")
      return person
    }
    const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? ''
    const person = store.who(token)
    if (!person) throw new Refused(401, 'Sign in again.')
    if (path === '/api/sync') return store.sync(person, asSync(body))
    if (path === '/api/sign-out') {
      store.signOut(token)
      return {}
    }
    throw new Refused(404, 'There is nothing here.')
  }

  function file(res: ServerResponse, path: string) {
    if (!assets) throw new Refused(404, 'There is nothing here.')
    const wanted = join(assets, normalize(path))
    const found = wanted.startsWith(assets) && existsSync(wanted) && statSync(wanted).isFile() ? wanted : null
    if (!found && extname(path)) throw new Refused(404, 'There is nothing here.')
    const name = found ?? join(assets, 'index.html')
    res.setHeader('content-type', TYPES[extname(name)] ?? 'application/octet-stream')
    // Built files have their contents in their name, so they never change. The rest is checked every time.
    res.setHeader('cache-control', path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache')
    createReadStream(name).pipe(res)
  }

  return createServer(async (req, res) => {
    res.setHeader('x-content-type-options', 'nosniff')
    res.setHeader('referrer-policy', 'no-referrer')
    res.setHeader('content-security-policy', "default-src 'self'; style-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
    try {
      const path = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname)
      if (!path.startsWith('/api/')) return file(res, path)
      const answer = await api(req, path)
      res.setHeader('cache-control', 'no-store')
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(answer))
    } catch (e) {
      const status = e instanceof Refused ? e.status : e instanceof URIError ? 400 : 500
      if (status === 500) console.error(e)
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify({ error: status === 500 ? 'Something went wrong on the server.' : (e as Error).message }))
    }
  })
}
