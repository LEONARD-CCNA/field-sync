import { afterEach, describe, expect, test } from 'vitest'
import { Device, type Send, type Storage } from '../client/src/device.ts'
import { type Person, Store } from '../server/store.ts'
import { EMPTY, FIELDS, type Field, STATUSES, type SyncRequest, type Values } from '../shared/visits.ts'

const AMINA = { email: 'amina@example.com', name: 'Amina' }
const BRIAN = { email: 'brian@example.com', name: 'Brian' }

let ids = 0
const newId = () => `id-${++ids}`

/** A device's disk. What is written is copied, as a real one would. */
class Disk implements Storage {
  items = new Map<string, string>()
  async all() {
    return new Map([...this.items].map(([k, v]) => [k, JSON.parse(v) as unknown]))
  }
  async write(put: Map<string, unknown>, remove: Iterable<string> = []) {
    for (const [k, v] of put) this.items.set(k, JSON.stringify(v))
    for (const k of remove) this.items.delete(k)
  }
}

const stores: Store[] = []
afterEach(() => stores.splice(0).forEach((s) => s.db.close()))

function server() {
  const store = new Store(':memory:', () => 1000)
  stores.push(store)
  const as = (person: Person): Send => async (request) => structuredClone(store.sync(person, structuredClone(request)))
  return { store, as }
}

const values = (some: Partial<Values>): Values => ({ ...EMPTY, title: 'Pump', ...some })
const only = (d: Device) => d.list()[0]!

async function shared() {
  const { store, as } = server()
  const [a, b] = [await Device.load(new Disk(), newId), await Device.load(new Disk(), newId)]
  const id = await a.add(values({ place: 'Thika', notes: 'one' }))
  await a.sync(as(AMINA))
  await b.sync(as(BRIAN))
  return { store, a, b, id, amina: as(AMINA), brian: as(BRIAN) }
}

describe('two people', () => {
  test('a visit made without internet reaches the other one', async () => {
    const { store, as } = server()
    const a = await Device.load(new Disk(), newId)
    await a.add(values({ place: 'Thika' }))
    expect(only(a)).toMatchObject({ values: { title: 'Pump', place: 'Thika' }, waiting: true })
    expect(a.unsent).toBe(1)
    await a.sync(as(AMINA))
    expect(only(a)).toMatchObject({ waiting: false, by: 'Amina' })
    const b = await Device.load(new Disk(), newId)
    await b.sync(as(BRIAN))
    expect(b.list().map((v) => v.values)).toEqual(a.list().map((v) => v.values))
    expect(store.db.prepare('SELECT count(*) AS n FROM visit').get()).toMatchObject({ n: 1 })
  })

  test('different fields are joined without a question', async () => {
    const { a, b, id, amina, brian } = await shared()
    await a.edit(id, { ...only(a).values, notes: 'two' })
    await b.edit(id, { ...only(b).values, status: 'done' })
    await a.sync(amina)
    await b.sync(brian)
    await a.sync(amina)
    for (const d of [a, b]) expect(only(d)).toMatchObject({ values: { notes: 'two', status: 'done' }, conflict: null, waiting: false })
  })

  test('a conflict names the person who wrote the other version, not the last one who changed anything', async () => {
    const { a, b, id, amina, brian } = await shared()
    await a.edit(id, { ...only(a).values, notes: 'from Amina' })
    await a.sync(amina)
    await b.edit(id, { ...only(b).values, notes: 'from Brian', place: 'Juja' })
    await b.sync(brian)
    expect(only(b)).toMatchObject({ by: 'Brian', conflict: { mine: { notes: 'from Brian' } }, wrote: { notes: { by: 'Amina' }, place: { by: 'Brian' }, title: { by: 'Amina' } } })
  })

  test('the same field is a conflict, and the rest of the change still goes in', async () => {
    const { store, a, b, id, amina, brian } = await shared()
    await a.edit(id, { ...only(a).values, notes: 'from Amina' })
    await b.edit(id, { ...only(b).values, notes: 'from Brian', place: 'Juja' })
    await a.sync(amina)
    await b.sync(brian)
    expect(only(b)).toMatchObject({ values: { notes: 'from Amina', place: 'Juja' }, conflict: { mine: { notes: 'from Brian' } } })
    await b.settle(id, { notes: 'from Amina\nfrom Brian' })
    expect(only(b)).toMatchObject({ conflict: null, waiting: true })
    await b.sync(brian)
    await a.sync(amina)
    expect(only(a).values).toMatchObject({ notes: 'from Amina\nfrom Brian', place: 'Juja' })
    const old = store.db.prepare("SELECT before, editor FROM history WHERE field = 'notes' ORDER BY number").all()
    expect(old.map((o) => ({ ...o }))).toEqual([{ before: 'one', editor: 'Amina' }, { before: 'from Amina', editor: 'Brian' }])
  })

  test('taking the other version sends nothing', async () => {
    const { a, b, id, amina, brian } = await shared()
    await a.edit(id, { ...only(a).values, notes: 'A' })
    await b.edit(id, { ...only(b).values, notes: 'B' })
    await a.sync(amina)
    await b.sync(brian)
    await b.settle(id, {})
    expect(only(b)).toMatchObject({ values: { notes: 'A' }, conflict: null, waiting: false })
  })

  test('writing the same thing twice is no conflict', async () => {
    const { a, b, id, amina, brian } = await shared()
    for (const d of [a, b]) await d.edit(id, { ...only(d).values, status: 'done' })
    await a.sync(amina)
    await b.sync(brian)
    expect(only(b)).toMatchObject({ values: { status: 'done' }, conflict: null })
  })

  test('deleting a visit that someone is still working on asks first', async () => {
    const { a, b, id, amina, brian } = await shared()
    await a.remove(id)
    await b.edit(id, { ...only(b).values, notes: 'still needed' })
    await a.sync(amina)
    expect(a.list()).toEqual([])
    await b.sync(brian)
    expect(only(b).conflict).toEqual({ visit: id, mine: { notes: 'still needed' }, clash: 'deleted' })
    await b.settle(id, {}, 'mine')
    await b.sync(brian)
    await a.sync(amina)
    expect(only(a).values).toMatchObject({ notes: 'still needed', place: 'Thika' })

    await a.edit(id, { ...only(a).values, notes: 'news' })
    await b.remove(id)
    await a.sync(amina)
    await b.sync(brian)
    expect(only(b)).toMatchObject({ values: { notes: 'news' }, conflict: { clash: 'changed' } })
    await b.settle(id, {}, 'mine')
    await b.sync(brian)
    await a.sync(amina)
    expect([a.list(), b.list()]).toEqual([[], []])
  })
})

test('a visit with an open conflict has to be settled before anything else', async () => {
  const { a, b, id, amina, brian } = await shared()
  await a.edit(id, { ...only(a).values, notes: 'A' })
  await b.edit(id, { ...only(b).values, notes: 'B' })
  await a.sync(amina)
  await b.sync(brian)
  await expect(b.edit(id, { ...only(b).values, notes: 'C' })).rejects.toThrow('Settle the conflict first.')
  await expect(b.remove(id)).rejects.toThrow('Settle the conflict first.')
})

describe('a bad connection', () => {
  test('a change is carried out once when the answer gets lost', async () => {
    const { a, b, id, amina, brian } = await shared()
    await a.edit(id, { ...only(a).values, notes: 'two' })
    await expect(a.sync(async (r) => { await amina(r); throw new Error('lost') })).rejects.toThrow('lost')
    expect(only(a).waiting).toBe(true)
    // Meanwhile Brian has seen it and written more. Sending the old change again must not undo that.
    await b.sync(brian)
    await b.edit(id, { ...only(b).values, notes: 'three' })
    await b.sync(brian)
    await a.sync(amina)
    expect(only(a)).toMatchObject({ values: { notes: 'three' }, conflict: null, waiting: false })
  })

  test('typing on after a lost answer, on top of a change nobody told us about, is a conflict', async () => {
    const { a, b, id, amina, brian } = await shared()
    await a.edit(id, { ...only(a).values, notes: 'two' })
    await expect(a.sync(async (r) => { await amina(r); throw new Error('lost') })).rejects.toThrow()
    await b.sync(brian)
    await b.edit(id, { ...only(b).values, notes: 'three' })
    await b.sync(brian)
    await a.edit(id, { ...only(a).values, notes: 'two and a half' })
    await a.sync(amina)
    expect(only(a)).toMatchObject({ values: { notes: 'three' }, conflict: { mine: { notes: 'two and a half' } } })
  })

  test('typing during a sync is kept, and does not clash with itself', async () => {
    const { a, id, amina } = await shared()
    await a.edit(id, { ...only(a).values, notes: 'two' })
    let typed = false
    await a.sync(async (request) => {
      if (!typed) await a.edit(id, { ...only(a).values, notes: 'three' })
      typed = true
      return amina(request)
    })
    expect(only(a)).toMatchObject({ values: { notes: 'three' }, conflict: null, waiting: false })
  })

  test('a new visit that is deleted before it was sent never leaves the device', async () => {
    const { as } = server()
    const a = await Device.load(new Disk(), newId)
    await a.remove(await a.add(values({})))
    expect(a.unsent).toBe(0)
    const sent: SyncRequest[] = []
    await a.sync(async (r) => { sent.push(r); return as(AMINA)(r) })
    expect(sent.flatMap((r) => r.changes)).toEqual([])
  })

  test('many visits come in pages', async () => {
    const { as } = server()
    const a = await Device.load(new Disk(), newId)
    for (let i = 0; i < 230; i++) await a.add(values({ title: `Visit ${i}` }))
    await a.sync(as(AMINA))
    const b = await Device.load(new Disk(), newId)
    let requests = 0
    await b.sync(async (r) => { requests++; return as(BRIAN)(r) })
    expect([b.list().length, requests]).toEqual([230, 2])
  })
})

test('the server refuses what makes no sense, and the device says so', async () => {
  const { as, store } = server()
  const a = await Device.load(new Disk(), newId)
  await a.add({ ...EMPTY })
  await a.sync(as(AMINA))
  expect([a.refused, a.list(), a.unsent]).toEqual([['Give the visit a title.'], [], 0])
  const answer = store.sync(AMINA, { since: 0, changes: [{ id: 'x', visit: 'y', set: { title: 'T', price: '5' } as never, seen: {} }] })
  expect(answer.outcomes[0]!.refused).toBe('There is no field called price.')
})

/**
 * Four devices make changes at random for a while. Requests and answers get lost, and apps are closed at bad moments.
 * Then everyone comes online and settles their conflicts. Everybody has to end up with the same visits, and nothing that
 * someone wrote may vanish without that person or somebody else replacing it on purpose.
 */
test.each(Array.from({ length: 150 }, (_, i) => i))('everyone ends up the same, whatever happens (%i)', async (seed) => {
  let state = seed + 1
  const random = () => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff
    return (state >> 8) / 0x800000
  }
  const pick = <T,>(items: readonly T[]) => items[Math.floor(random() * items.length)]!
  const { store, as } = server()
  const people = [AMINA, AMINA, BRIAN, { email: 'cate@example.com', name: 'Cate' }]
  const disks = people.map(() => new Disk())
  const devices = await Promise.all(disks.map((d) => Device.load(d, newId)))
  let word = 0
  const written = new Set<string>()
  const letGo = new Set<string>() // on purpose: typed over, deleted, or given up in a conflict
  const write = () => {
    const text = `w${seed}-${++word}`
    written.add(text)
    return text
  }

  const flaky = (person: Person): Send => async (request) => {
    if (random() < 0.25) throw new Error('never arrived')
    const answer = await as(person)(request)
    if (random() < 0.25) throw new Error('answer lost')
    return answer
  }

  for (let step = 0; step < 120; step++) {
    const i = Math.floor(random() * 4)
    const device = devices[i]!
    const visits = device.list().filter((v) => !v.conflict)
    const chance = random()
    if (chance < 0.12 || !visits.length) await device.add(values({ title: write() }))
    else if (chance < 0.6) {
      const visit = pick(visits)
      const field = pick(FIELDS)
      letGo.add(visit.values[field])
      await device.edit(visit.id, { ...visit.values, [field]: field === 'status' ? pick(STATUSES) : field === 'date' ? `2027-01-${10 + Math.floor(random() * 9)}` : write() })
    } else if (chance < 0.65) {
      const visit = pick(visits)
      for (const text of Object.values(visit.values)) letGo.add(text)
      await device.remove(visit.id)
    } else if (chance < 0.95) await device.sync(flaky(people[i]!)).catch(() => {})
    else devices[i] = await Device.load(disks[i]!, newId) // closed, and opened again
  }

  for (let round = 0; round < 6; round++) {
    for (const [i, device] of devices.entries()) {
      await device.sync(as(people[i]!))
      for (const { id, conflict, values: theirs } of device.list()) {
        if (!conflict) continue
        if (conflict.clash) {
          const side = pick(['mine', 'theirs'] as const)
          if (side === 'theirs') for (const text of Object.values(conflict.mine)) letGo.add(text)
          await device.settle(id, {}, side)
        } else {
          const both = Object.fromEntries(Object.entries(conflict.mine).map(([f, mine]) => [f, f === 'notes' ? `${theirs[f as Field]} ${mine}` : mine]))
          await device.settle(id, both)
        }
      }
    }
  }
  const [first, ...rest] = devices.map((d) => d.list().map((v) => ({ id: v.id, values: v.values })).sort((a, b) => a.id.localeCompare(b.id)))
  for (const other of rest) expect(other).toEqual(first)
  for (const device of devices) expect([device.unsent, device.list().filter((v) => v.conflict).length]).toEqual([0, 0])

  // Every word anyone wrote is in a visit now, or in the history, or was let go by a person who had it in front of them.
  const now = store.db.prepare('SELECT data FROM visit').all().map((r) => r.data as string)
  const past = store.db.prepare('SELECT before FROM history').all().map((r) => r.before as string)
  const found = new Set([...now, ...past, ...letGo].join(' ').match(/w\d+-\d+/g))
  expect([...written].filter((w) => !found.has(w))).toEqual([])
  expect(devices.flatMap((d) => d.refused)).toEqual([])
})
