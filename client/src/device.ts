/**
 * Everything one device knows: the visits as the server last had them, what was changed here and not sent yet, and the
 * conflicts that are waiting for a person. All of it is written down before anything is shown as saved.
 */

import { type Change, EMPTY, type Field, type Outcome, type SyncAnswer, type SyncRequest, type Values, type Visit } from '../../shared/visits.ts'

/** Where a device keeps things. The vault in the app, and something simpler in tests. */
export interface Storage {
  all(): Promise<Map<string, unknown>>
  write(put: Map<string, unknown>, remove?: Iterable<string>): Promise<void>
}

/** A change on its way. Once it has been sent it is never edited, because the server may have it already. */
interface Waiting extends Change {
  order: number
  sent: boolean
}

export interface Conflict {
  visit: string
  /** What this person wrote, for each field that someone else changed too. */
  mine: Partial<Values>
  clash?: 'deleted' | 'changed'
}

export interface Shown {
  id: string
  values: Values
  /** Something about it has not reached the server yet. */
  waiting: boolean
  conflict: Conflict | null
  by: string
  at: number
  wrote: Visit['wrote'] | null
}

/** Sends one request to the server. It throws when there is no answer. */
export type Send = (request: SyncRequest) => Promise<SyncAnswer>

const BATCH = 50

export class Device {
  private readonly visits = new Map<string, Visit>()
  private readonly waiting = new Map<string, Waiting>()
  private readonly conflicts = new Map<string, Conflict>()
  private since = 0
  private order = 0
  private queue: Promise<unknown> = Promise.resolve()
  private readonly storage: Storage
  private readonly newId: () => string
  /** Things the server would not take, in words. They are told once. */
  readonly refused: string[] = []

  private constructor(storage: Storage, newId: () => string) {
    this.storage = storage
    this.newId = newId
  }

  static async load(storage: Storage, newId: () => string = () => crypto.randomUUID()): Promise<Device> {
    const device = new Device(storage, newId)
    for (const [name, value] of await storage.all()) {
      const [kind, id] = name.split(/:(.*)/s) as [string, string]
      if (kind === 'visit') device.visits.set(id, value as Visit)
      if (kind === 'waiting') device.waiting.set(id, value as Waiting)
      if (kind === 'conflict') device.conflicts.set(id, value as Conflict)
      if (name === 'since') device.since = value as number
    }
    device.order = Math.max(0, ...[...device.waiting.values()].map((w) => w.order))
    return device
  }

  get unsent(): number {
    return this.waiting.size
  }

  /** The visits as this person should see them: the server's, with their own changes on top. */
  list(): Shown[] {
    const ids = new Set([...this.visits.keys(), ...[...this.waiting.values()].map((w) => w.visit)])
    return [...ids].map((id) => this.show(id)).filter((s) => s !== null)
  }

  show(id: string): Shown | null {
    const visit = this.visits.get(id)
    const mine = this.changesTo(id)
    if (!visit && !mine.length) return null
    let deleted = visit?.deleted ?? false
    const values: Values = { ...(visit?.values ?? EMPTY) }
    for (const w of mine) {
      Object.assign(values, w.set)
      deleted = w.delete ?? deleted
    }
    const conflict = this.conflicts.get(id) ?? null
    if (deleted && !conflict) return null
    return { id, values, waiting: mine.length > 0, conflict, by: visit?.by ?? '', at: visit?.at ?? 0, wrote: visit?.wrote ?? null }
  }

  private changesTo(id: string): Waiting[] {
    return [...this.waiting.values()].filter((w) => w.visit === id).sort((a, b) => a.order - b.order)
  }

  /** Runs things that change the device one after the other, so that a tap can't fall into the middle of a sync. */
  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work, work)
    this.queue = next.catch(() => {})
    return next
  }

  async add(values: Values): Promise<string> {
    const id = this.newId()
    await this.inTurn(() => this.change(id, { set: { ...values } }))
    return id
  }

  /** Keeps only what is different from what the person was looking at. */
  edit(id: string, values: Values): Promise<void> {
    return this.inTurn(async () => {
      const shown = this.show(id)
      if (!shown) return
      this.checkSettled(id)
      const set = Object.fromEntries(Object.entries(values).filter(([field, value]) => shown.values[field as Field] !== value)) as Partial<Values>
      if (Object.keys(set).length) await this.change(id, { set })
    })
  }

  remove(id: string): Promise<void> {
    return this.inTurn(async () => {
      this.checkSettled(id)
      await this.change(id, { set: {}, delete: true })
    })
  }

  /** More changes on top of an open conflict could push out what this person wrote before they have looked at it. */
  private checkSettled(id: string) {
    if (this.conflicts.has(id)) throw new Error('Settle the conflict first.')
  }

  private async change(id: string, what: { set: Partial<Values>; delete?: boolean }) {
    const visit = this.visits.get(id)
    const before = this.changesTo(id)
    const last = before.at(-1)
    const fields = Object.keys(what.set) as Field[]

    // Nothing has left the device yet, so a new visit that is deleted again was never there.
    if (what.delete && !visit && before.every((w) => !w.sent)) {
      return this.save({ put: [], drop: before })
    }
    if (last && !last.sent && last.delete !== true) {
      const seen = { ...last.seen }
      for (const f of fields) seen[f] ??= visit?.changed[f] ?? 0
      const joined: Waiting = { ...last, set: { ...last.set, ...what.set }, seen }
      if (what.delete !== undefined) Object.assign(joined, { delete: what.delete, seenVisit: visit?.number ?? 0 })
      return this.save({ put: [joined], drop: [] })
    }
    const seen = Object.fromEntries(fields.map((f) => [f, visit?.changed[f] ?? 0])) as Waiting['seen']
    const fresh: Waiting = { id: this.newId(), visit: id, set: what.set, seen, order: ++this.order, sent: false }
    if (what.delete !== undefined) Object.assign(fresh, { delete: what.delete, seenVisit: visit?.number ?? 0 })
    return this.save({ put: [fresh], drop: [] })
  }

  private async save({ put, drop }: { put: Waiting[]; drop: Waiting[] }) {
    await this.storage.write(new Map(put.map((w) => [`waiting:${w.id}`, w])), drop.map((w) => `waiting:${w.id}`))
    for (const w of put) this.waiting.set(w.id, w)
    for (const w of drop) this.waiting.delete(w.id)
  }

  /** Settles a conflict. `keep` says what each field should be. Leaving a field out takes the server's version. */
  settle(id: string, keep: Partial<Values>, clash?: 'mine' | 'theirs'): Promise<void> {
    return this.inTurn(async () => {
      const conflict = this.conflicts.get(id)
      const visit = this.visits.get(id)
      if (!conflict || !visit) return
      const set = Object.fromEntries(Object.entries(keep).filter(([f, v]) => visit.values[f as Field] !== v)) as Partial<Values>
      if (conflict.clash === 'deleted' && clash === 'mine') await this.change(id, { set: { ...conflict.mine, ...set }, delete: false })
      else if (conflict.clash === 'changed' && clash === 'mine') await this.change(id, { set: {}, delete: true })
      else if (!conflict.clash && Object.keys(set).length) await this.change(id, { set })
      await this.storage.write(new Map(), [`conflict:${id}`])
      this.conflicts.delete(id)
    })
  }

  /** Sends what is waiting and fetches what is new, until both are done. Throws if the server can't be reached. */
  async sync(send: Send): Promise<void> {
    for (;;) {
      const changes = await this.inTurn(() => this.pack())
      const answer = await send({ since: this.since, changes })
      await this.inTurn(() => this.takeIn(answer))
      if (!answer.more && ![...this.waiting.values()].some((w) => !w.sent)) return
    }
  }

  /** Picks what to send: the oldest change of each visit, since a later one may build on what comes of it. */
  private async pack(): Promise<Change[]> {
    const first = new Map<string, Waiting>()
    for (const w of [...this.waiting.values()].sort((a, b) => a.order - b.order)) {
      if (!first.has(w.visit)) first.set(w.visit, w)
    }
    const going = [...first.values()].slice(0, BATCH).map((w) => ({ ...w, sent: true }))
    await this.save({ put: going, drop: [] })
    return going.map(({ order: _order, sent: _sent, ...change }) => change)
  }

  private async takeIn(answer: SyncAnswer) {
    const put = new Map<string, unknown>()
    const drop: string[] = []
    const visits = new Map<string, Visit>()
    const keep = (v: Visit) => {
      const known = visits.get(v.id) ?? this.visits.get(v.id)
      if (!known || known.number <= v.number) visits.set(v.id, v)
    }
    const conflicts = new Map<string, Conflict>()
    const later = new Map<string, Waiting>()
    const done: string[] = []
    const refused: string[] = []

    for (const outcome of answer.outcomes) {
      const mine = this.waiting.get(outcome.change)
      if (!mine) continue
      done.push(mine.id)
      drop.push(`waiting:${mine.id}`)
      if (outcome.visit) keep(outcome.visit)
      if (outcome.refused) refused.push(outcome.refused)
      const conflict = this.toConflict(mine, outcome)
      if (conflict) conflicts.set(mine.visit, conflict)
      // What was typed since then was typed on top of this change, so it has seen everything this change did.
      for (const w of this.changesTo(mine.visit).slice(1)) {
        later.set(w.id, rebase(w, outcome))
      }
    }
    for (const v of answer.visits) keep(v)
    for (const [id, v] of visits) put.set(`visit:${id}`, v)
    for (const [id, c] of conflicts) put.set(`conflict:${id}`, c)
    for (const [id, w] of later) put.set(`waiting:${id}`, w)
    put.set('since', answer.upTo)
    await this.storage.write(put, drop)

    for (const id of done) this.waiting.delete(id)
    for (const [id, v] of visits) this.visits.set(id, v)
    for (const [id, c] of conflicts) this.conflicts.set(id, c)
    for (const [id, w] of later) this.waiting.set(id, w)
    this.since = answer.upTo
    this.refused.push(...refused)
  }

  private toConflict(mine: Waiting, outcome: Outcome): Conflict | null {
    const fields = outcome.clash ? (Object.keys(mine.set) as Field[]) : outcome.conflicts
    if (!outcome.clash && !fields.length) return null
    const older = this.conflicts.get(mine.visit)
    const values = Object.fromEntries(fields.map((f) => [f, mine.set[f]])) as Partial<Values>
    const clash = outcome.clash ?? older?.clash
    return { visit: mine.visit, mine: { ...older?.mine, ...values }, ...(clash ? { clash } : {}) }
  }
}

/** Gives a change the numbers that the one before it ended up with. */
function rebase(later: Waiting, outcome: Outcome): Waiting {
  const seen = { ...later.seen }
  for (const f of Object.keys(later.set) as Field[]) seen[f] = outcome.seen[f] ?? seen[f] ?? 0
  // Someone who deletes a visit has only seen all of it if nobody else had changed it before.
  return later.seenVisit === outcome.before ? { ...later, seen, seenVisit: outcome.after } : { ...later, seen }
}
