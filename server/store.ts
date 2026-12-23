import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { type Change, EMPTY, FIELDS, type Field, type Outcome, problem, type SyncAnswer, type SyncRequest, type Values, type Visit } from '../shared/visits.js'

const DAY = 24 * 3600 * 1000
const PAGE = 200

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS user (email TEXT PRIMARY KEY, name TEXT NOT NULL, salt BLOB NOT NULL, password BLOB NOT NULL) STRICT;
  CREATE TABLE IF NOT EXISTS session (token BLOB PRIMARY KEY, email TEXT NOT NULL REFERENCES user, expires INTEGER NOT NULL) STRICT;
  CREATE TABLE IF NOT EXISTS visit (
    id TEXT PRIMARY KEY, number INTEGER NOT NULL UNIQUE, data TEXT NOT NULL, changed TEXT NOT NULL, wrote TEXT NOT NULL,
    deleted INTEGER NOT NULL, editor TEXT NOT NULL, at INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS done (change TEXT PRIMARY KEY, email TEXT NOT NULL, outcome TEXT NOT NULL) STRICT;
  -- Every value that was ever replaced, so that nothing anyone wrote is lost for good.
  CREATE TABLE IF NOT EXISTS history (number INTEGER NOT NULL, visit TEXT NOT NULL, field TEXT NOT NULL, before TEXT NOT NULL, editor TEXT NOT NULL, at INTEGER NOT NULL) STRICT;
  CREATE INDEX IF NOT EXISTS history_visit ON history (visit, number);
`

type Result = Omit<Outcome, 'visit'>

const hash = (text: string) => createHash('sha256').update(text).digest()

export interface Person {
  email: string
  name: string
}

export class Store {
  readonly db: DatabaseSync
  private readonly now: () => number

  constructor(path: string, now = Date.now) {
    this.db = new DatabaseSync(path)
    this.now = now
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA synchronous = FULL')
    this.db.exec(SCHEMA)
  }

  private transaction<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = work()
      this.db.exec('COMMIT')
      return result
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }

  addUser(email: string, name: string, password: string) {
    const salt = randomBytes(16)
    this.db.prepare('INSERT INTO user VALUES (?, ?, ?, ?)').run(email.trim().toLowerCase(), name.trim(), salt, scryptSync(password, salt, 32))
  }

  /** Returns a token, or null if the two don't go together. It takes as long for an address that isn't here. */
  signIn(email: string, password: string): (Person & { token: string }) | null {
    const row = this.db.prepare('SELECT name, salt, password FROM user WHERE email = ?').get(email.trim().toLowerCase()) as
      | { name: string; salt: Uint8Array; password: Uint8Array }
      | undefined
    const given = scryptSync(password, row?.salt ?? Buffer.alloc(16), 32)
    if (!row || !timingSafeEqual(given, row.password)) return null
    const token = randomBytes(32).toString('base64url')
    this.db.prepare('DELETE FROM session WHERE expires < ?').run(this.now())
    this.db.prepare('INSERT INTO session VALUES (?, ?, ?)').run(hash(token), email.trim().toLowerCase(), this.now() + 30 * DAY)
    return { token, email: email.trim().toLowerCase(), name: row.name }
  }

  signOut(token: string) {
    this.db.prepare('DELETE FROM session WHERE token = ?').run(hash(token))
  }

  who(token: string): Person | null {
    const row = this.db.prepare('SELECT u.email, u.name FROM session s JOIN user u USING (email) WHERE token = ? AND expires > ?').get(hash(token), this.now())
    return (row as Person | undefined) ?? null
  }

  visit(id: string): Visit | null {
    const row = this.db.prepare('SELECT * FROM visit WHERE id = ?').get(id)
    return row ? toVisit(row) : null
  }

  /** Carries out what a device sends, and answers with what it hasn't seen. */
  sync(person: Person, request: SyncRequest): SyncAnswer {
    const outcomes = request.changes.map((change) => this.transaction(() => this.carryOut(person, change)))
    const rows = this.db.prepare('SELECT * FROM visit WHERE number > ? ORDER BY number LIMIT ?').all(request.since, PAGE + 1).map(toVisit)
    const visits = rows.slice(0, PAGE)
    return { outcomes, visits, upTo: visits.at(-1)?.number ?? request.since, more: rows.length > PAGE }
  }

  private carryOut(person: Person, change: Change): Outcome {
    const done = this.db.prepare('SELECT outcome FROM done WHERE change = ? AND email = ?').get(change.id, person.email) as { outcome: string } | undefined
    if (done) return { ...(JSON.parse(done.outcome) as Result), visit: this.visit(change.visit) }

    const now = this.visit(change.visit)
    const refused = check(change, now)
    const nothing = { change: change.id, conflicts: [], seen: {}, before: now?.number ?? 0, after: now?.number ?? 0 }
    if (refused) return { ...nothing, refused, visit: now }

    const outcome: Result = { ...nothing, ...(now ? this.merge(person, change, now) : this.create(person, change)) }
    this.db.prepare('INSERT INTO done VALUES (?, ?, ?)').run(change.id, person.email, JSON.stringify(outcome))
    return { ...outcome, visit: this.visit(change.visit) }
  }

  private nextNumber(): number {
    return (this.db.prepare('SELECT coalesce(max(number), 0) + 1 AS next FROM visit').get() as { next: number }).next
  }

  private create(person: Person, change: Change): Partial<Result> {
    const number = this.nextNumber()
    const changed = Object.fromEntries(FIELDS.map((f) => [f, number])) as Visit['changed']
    const [by, at] = [person.name, this.now()]
    const wrote = Object.fromEntries(FIELDS.map((f) => [f, { by, at }])) as Visit['wrote']
    this.save({ id: change.visit, number, values: { ...EMPTY, ...change.set }, changed, wrote, deleted: change.delete === true, by, at })
    return { seen: changed, after: number }
  }

  private merge(person: Person, change: Change, now: Visit): Partial<Result> {
    if (change.delete === true) {
      if (now.deleted) return {}
      if (now.number > (change.seenVisit ?? 0)) return { clash: 'changed' }
    }
    if (now.deleted && change.delete === undefined) return { clash: 'deleted' }

    const conflicts: Field[] = []
    const seen: Result['seen'] = {}
    const number = this.nextNumber()
    const next: Visit = { ...now, number, values: { ...now.values }, changed: { ...now.changed }, wrote: { ...now.wrote }, deleted: change.delete ?? now.deleted, by: person.name, at: this.now() }
    for (const [field, value] of Object.entries(change.set) as [Field, string][]) {
      if (now.values[field] === value) {
        seen[field] = now.changed[field] // both wrote the same, which is no conflict
        continue
      }
      if (now.changed[field] > (change.seen[field] ?? 0)) {
        conflicts.push(field)
        continue
      }
      this.db.prepare('INSERT INTO history VALUES (?, ?, ?, ?, ?, ?)').run(number, now.id, field, now.values[field], person.name, this.now())
      next.values[field] = value
      next.changed[field] = seen[field] = number
      next.wrote[field] = { by: next.by, at: next.at }
    }
    if (next.deleted === now.deleted && !FIELDS.some((f) => next.changed[f] === number)) return { conflicts, seen }
    this.save(next)
    return { conflicts, seen, after: number }
  }

  private save(v: Visit) {
    this.db
      .prepare('INSERT OR REPLACE INTO visit VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(v.id, v.number, JSON.stringify(v.values), JSON.stringify(v.changed), JSON.stringify(v.wrote), v.deleted ? 1 : 0, v.by, v.at)
  }
}

function toVisit(row: Record<string, unknown>): Visit {
  return {
    id: row.id as string,
    number: row.number as number,
    values: JSON.parse(row.data as string) as Values,
    changed: JSON.parse(row.changed as string) as Visit['changed'],
    wrote: JSON.parse(row.wrote as string) as Visit['wrote'],
    deleted: row.deleted === 1,
    by: row.editor as string,
    at: row.at as number,
  }
}

function check(change: Change, now: Visit | null): string | null {
  for (const [field, value] of Object.entries(change.set)) {
    if (!FIELDS.includes(field as Field)) return `There is no field called ${field}.`
    const wrong = problem(field as Field, value)
    if (wrong) return wrong
  }
  return now || change.set.title ? null : 'A new visit needs a title.'
}
