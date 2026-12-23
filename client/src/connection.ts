/** Talks to the server, and decides when to try. */

import type { SyncAnswer } from '../../shared/visits.ts'
import type { Device, Send } from './device.ts'

export class NoServer extends Error {}
export class SignedOut extends Error {}

export async function post<T>(path: string, body: unknown, token = ''): Promise<T> {
  let res: Response
  let answer: { error?: string }
  try {
    res = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    })
    answer = (await res.json()) as { error?: string }
  } catch {
    // No internet, a hotel's sign-in page, a server that is being restarted: all of it means "try again later".
    throw new NoServer("The server can't be reached.")
  }
  if (res.status === 401 && token) throw new SignedOut(answer.error)
  if (res.status >= 500) throw new NoServer(answer.error)
  if (!res.ok) throw new Error(answer.error)
  return answer as T
}

export type Status = 'idle' | 'sending' | 'offline' | 'signed out'

const USUAL = 30_000
const LONGEST = 5 * 60_000

/** Syncs when something changes, when the connection comes back, when the app is opened, and every half a minute. */
export class Connection {
  status: Status = 'idle'
  private timer: ReturnType<typeof setTimeout> | undefined
  private failures = 0
  private running = false
  private again = false
  private stopped = false
  private readonly send: Send
  private readonly device: Device
  private readonly changed: () => void

  constructor(device: Device, token: () => string, changed: () => void) {
    this.device = device
    this.changed = changed
    this.send = (request) => post<SyncAnswer>('/api/sync', request, token())
    addEventListener('online', this.back)
    addEventListener('offline', this.now)
    document.addEventListener('visibilitychange', this.now)
  }

  stop() {
    this.stopped = true
    clearTimeout(this.timer)
    removeEventListener('online', this.back)
    removeEventListener('offline', this.now)
    document.removeEventListener('visibilitychange', this.now)
  }

  readonly now = () => void this.run()

  /** A device often says that it is online a moment before anything gets through, so the long waits start again from short. */
  private readonly back = () => {
    this.failures = 0
    this.now()
  }

  private async run(): Promise<void> {
    if (this.stopped) return
    if (this.running) {
      this.again = true
      return
    }
    this.running = true
    clearTimeout(this.timer)
    this.set('sending')
    try {
      await this.device.sync(this.send)
      this.failures = 0
      this.set('idle')
    } catch (e) {
      this.failures++
      this.set(e instanceof SignedOut ? 'signed out' : 'offline')
    }
    this.running = false
    if (this.stopped) return
    if (this.again) {
      this.again = false
      if (this.status === 'idle') return this.run()
    }
    // Waits longer after each failure, and never exactly as long as everyone else who lost the same mast.
    const wait = this.failures ? Math.min(LONGEST, 2000 * 2 ** this.failures) * (0.5 + Math.random() / 2) : USUAL
    if (this.status !== 'signed out') this.timer = setTimeout(this.now, wait)
  }

  private set(status: Status) {
    this.status = status
    this.changed()
  }
}
