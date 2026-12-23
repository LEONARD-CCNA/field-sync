import 'fake-indexeddb/auto'
import { beforeEach, expect, test } from 'vitest'
import { erase, owner, Vault } from '../client/src/vault.ts'

const ROUNDS = 1000 // the app uses many more, which would make this slow
beforeEach(erase)

/** Everything that is on the disk, as text. */
async function raw(): Promise<string> {
  const db = await new Promise<IDBDatabase>((resolve) => { const r = indexedDB.open('field-sync'); r.onsuccess = () => resolve(r.result) })
  const all = await Promise.all(['lock', 'items'].map((name) => new Promise<unknown[]>((resolve) => { const r = db.transaction(name).objectStore(name).getAll(); r.onsuccess = () => resolve(r.result) })))
  db.close()
  const text = (v: unknown): string => (v instanceof ArrayBuffer || ArrayBuffer.isView(v) ? Buffer.from(v as never).toString('latin1') : v && typeof v === 'object' ? Object.values(v).map(text).join() : String(v))
  return text(all)
}

test('gives back what was written, after it was closed', async () => {
  const vault = await Vault.create('amina@example.com', 'correct horse', ROUNDS)
  await vault.write(new Map<string, unknown>([['visit:1', { notes: 'pump is broken' }], ['since', 7]]))
  await vault.write(new Map([['since', 8]]), ['visit:1'])
  await vault.write(new Map([['visit:2', { notes: 'näher am Fluß 🌧' }]]))
  vault.close()
  expect(await owner()).toBe('amina@example.com')
  const again = await Vault.unlock('correct horse')
  expect(await again.all()).toEqual(new Map<string, unknown>([['since', 8], ['visit:2', { notes: 'näher am Fluß 🌧' }]]))
  again.close()
})

test('a wrong password opens nothing', async () => {
  (await Vault.create('amina@example.com', 'correct horse', ROUNDS)).close()
  await expect(Vault.unlock('correct horsf')).rejects.toThrow('That is not the password for this device.')
})

test('nothing can be read from the disk, the password included', async () => {
  const vault = await Vault.create('amina@example.com', 'correct horse', ROUNDS)
  await vault.write(new Map([['visit:1', { notes: 'pump is broken' }], ['person', { token: 'secret-token' }]]))
  vault.close()
  const text = await raw()
  expect(text).toContain('amina@example.com')
  for (const secret of ['pump', 'broken', 'secret-token', 'correct horse']) expect(text).not.toContain(secret)
})

test('an item that was swapped or changed is refused', async () => {
  const vault = await Vault.create('amina@example.com', 'correct horse', ROUNDS)
  await vault.write(new Map([['visit:1', 'one'], ['visit:2', 'two']]))
  const db = await new Promise<IDBDatabase>((resolve) => { const r = indexedDB.open('field-sync'); r.onsuccess = () => resolve(r.result) })
  await new Promise<void>((resolve) => {
    const store = db.transaction('items', 'readwrite').objectStore('items')
    const r = store.get('visit:1')
    r.onsuccess = () => { store.put(r.result, 'visit:2').onsuccess = () => resolve() }
  })
  db.close()
  await expect(vault.all()).rejects.toThrow()
  vault.close()
})

test('a new owner starts with nothing', async () => {
  const first = await Vault.create('amina@example.com', 'correct horse', ROUNDS)
  await first.write(new Map([['visit:1', 'one']]))
  first.close()
  const second = await Vault.create('brian@example.com', 'battery staple', ROUNDS)
  expect(await second.all()).toEqual(new Map())
  second.close()
  await expect(Vault.unlock('correct horse')).rejects.toThrow()
})
