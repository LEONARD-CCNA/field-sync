import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { createApp } from '../server/app.ts'
import { Store } from '../server/store.ts'

let now: number
let url: string
let close: () => Promise<void>

beforeEach(async () => {
  now = 1_000_000
  const store = new Store(':memory:', () => now)
  store.addUser('Amina@example.com ', 'Amina', 'demo-password')
  const app = createApp(store, null, () => now)
  await new Promise<void>((resolve) => app.listen(0, '127.0.0.1', resolve))
  url = `http://127.0.0.1:${(app.address() as AddressInfo).port}`
  close = () => new Promise((resolve) => app.close(() => { store.db.close(); resolve() }))
})
afterEach(() => close())

async function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(url + path, { method: 'POST', headers: { 'content-type': 'application/json', connection: 'close', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) })
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}
const signIn = async (password = 'demo-password') => post('/api/sign-in', { email: 'amina@EXAMPLE.com', password })

test('signing in, for thirty days', async () => {
  expect((await post('/api/sync', { since: 0, changes: [] })).status).toBe(401)
  const { status, body } = await signIn()
  expect([status, body.name, body.email]).toEqual([200, 'Amina', 'amina@example.com'])
  const headers = { authorization: `Bearer ${String(body.token)}` }
  expect((await post('/api/sync', { since: 0, changes: [] }, headers)).body).toEqual({ outcomes: [], visits: [], upTo: 0, more: false })
  now += 30 * 24 * 3600 * 1000
  expect((await post('/api/sync', { since: 0, changes: [] }, headers)).status).toBe(401)
})

test('signing out ends it at once', async () => {
  const headers = { authorization: `Bearer ${String((await signIn()).body.token)}` }
  expect((await post('/api/sign-out', {}, headers)).status).toBe(200)
  expect((await post('/api/sync', { since: 0, changes: [] }, headers)).status).toBe(401)
})

test('guessing is stopped after five tries, for a quarter of an hour', async () => {
  for (let i = 0; i < 5; i++) expect((await signIn('wrong')).status).toBe(401)
  expect((await signIn()).status).toBe(429)
  now += 15 * 60 * 1000 + 1
  expect((await signIn()).status).toBe(200)
})

test('nonsense is refused', async () => {
  const headers = { authorization: `Bearer ${String((await signIn()).body.token)}` }
  const change = { id: 'a', visit: 'b', set: {}, seen: {} }
  for (const body of ['', '[]', '{', { since: -0.5, changes: [] }, { since: 0 }, { since: 0, changes: [{}] }, { since: 0, changes: [{ ...change, delete: 'yes' }] }, { since: 0, changes: [{ ...change, seen: { title: 'x' } }] }, { since: 0, changes: Array(101).fill(change) }]) {
    expect((await post('/api/sync', body, headers)).status, JSON.stringify(body)?.slice(0, 80)).toBe(400)
  }
  expect((await post('/api/sync', { since: 0, changes: [], junk: 'x'.repeat(2_000_001) }, headers)).status).toBe(413)
  expect((await post('/api/sync', '{}', { ...headers, 'content-type': 'text/plain' })).status).toBe(415)
  expect((await fetch(`${url}/api/sync`)).status).toBe(405)
  expect((await fetch(`${url}/anything`)).status).toBe(404)
})
