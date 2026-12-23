import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Connection } from '../client/src/connection.ts'
import { Device } from '../client/src/device.ts'

const page = new EventTarget()
let online = false
let calls = 0

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('document', new EventTarget())
  vi.stubGlobal('addEventListener', page.addEventListener.bind(page))
  vi.stubGlobal('removeEventListener', page.removeEventListener.bind(page))
  vi.stubGlobal('fetch', async () => {
    calls++
    if (!online) throw new TypeError('no network')
    return Response.json({ outcomes: [], visits: [], upTo: 1, more: false })
  })
  online = false
  calls = 0
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const open = async () => {
  const device = await Device.load({ all: async () => new Map(), write: async () => {} })
  const connection = new Connection(device, () => 'token', () => {})
  connection.now()
  await vi.advanceTimersByTimeAsync(60 * 60_000)
  expect(connection.status).toBe('offline')
  return connection
}

test('it asks less and less often while there is no connection', async () => {
  const connection = await open()
  expect(calls).toBeGreaterThan(10)
  expect(calls).toBeLessThan(35)
  connection.stop()
  const before = calls
  await vi.advanceTimersByTimeAsync(60 * 60_000)
  expect(calls).toBe(before)
})

test('when the connection comes back it is quick, also if the first try is too early', async () => {
  const connection = await open()
  page.dispatchEvent(new Event('online'))
  await vi.advanceTimersByTimeAsync(100)
  expect(connection.status).toBe('offline')
  online = true
  await vi.advanceTimersByTimeAsync(4000)
  expect(connection.status).toBe('idle')
  connection.stop()
})
