import { type FormEvent, useEffect, useState } from 'react'
import { Connection, NoServer, post } from './connection.ts'
import { Device } from './device.ts'
import { erase, owner, Vault, WrongPassword } from './vault.ts'
import { Visits } from './Visits.tsx'

interface SignedIn {
  token: string
  email: string
  name: string
}

export interface Session {
  vault: Vault
  device: Device
  person: SignedIn
}

type Screen = { is: 'loading' } | { is: 'elsewhere' } | { is: 'sign in' } | { is: 'locked'; email: string } | { is: 'open'; session: Session }

async function openSession(vault: Vault): Promise<Session> {
  const person = (await vault.all()).get('person') as SignedIn
  return { vault, person, device: await Device.load(vault) }
}

/** Two tabs would both think that they know what is on the device, so only one may be open. */
function onlyTab(): Promise<boolean> {
  return new Promise((resolve) => {
    void navigator.locks.request('field-sync', { ifAvailable: true }, (lock) => {
      resolve(lock !== null)
      return lock ? new Promise(() => {}) : undefined
    })
  })
}

let alone: Promise<boolean> | undefined

export function App() {
  const [screen, setScreen] = useState<Screen>({ is: 'loading' })

  useEffect(() => {
    void (async () => {
      if (!(await (alone ??= onlyTab()))) return setScreen({ is: 'elsewhere' })
      const email = await owner()
      setScreen(email ? { is: 'locked', email } : { is: 'sign in' })
    })()
  }, [])

  switch (screen.is) {
    case 'loading':
      return null
    case 'elsewhere':
      return (
        <main className="narrow">
          <h1>Field visits</h1>
          <p>The app is open in another tab. Use that one, or close it and reload this page.</p>
        </main>
      )
    case 'sign in':
      return <SignIn done={(session) => setScreen({ is: 'open', session })} />
    case 'locked':
      return <Unlock email={screen.email} done={(session) => setScreen({ is: 'open', session })} />
    case 'open':
      return <Visits session={screen.session} />
  }
}

function useWork() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const run = (work: () => Promise<void>) => async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      await work()
    } catch (problem) {
      setError((problem as Error).message)
      setBusy(false)
    }
  }
  return { busy, error, run }
}

function SignIn({ done }: { done: (session: Session) => void }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const { busy, error, run } = useWork()
  const signIn = run(async () => {
    let person: SignedIn
    try {
      person = await post<SignedIn>('/api/sign-in', { email, password })
    } catch (e) {
      throw e instanceof NoServer ? new Error('The first sign-in on a device needs internet. After that, none is needed.') : e
    }
    const vault = await Vault.create(person.email, password)
    await vault.write(new Map([['person', person]]))
    // Asks the browser not to clear this away when the device runs out of space.
    void navigator.storage?.persist?.()
    done(await openSession(vault))
  })
  return (
    <main className="narrow">
      <h1>Field visits</h1>
      <form onSubmit={signIn}>
        <label>
          Email
          <input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label>
          Password
          <input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        {error && <p role="alert">{error}</p>}
        <button className="main" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
    </main>
  )
}

function Unlock({ email, done }: { email: string; done: (session: Session) => void }) {
  const [password, setPassword] = useState('')
  const [erasing, setErasing] = useState(false)
  const { busy, error, run } = useWork()
  const unlock = run(async () => {
    try {
      done(await openSession(await Vault.unlock(password)))
    } catch (e) {
      if (e instanceof WrongPassword) await new Promise((r) => setTimeout(r, 1000))
      throw e
    }
  })
  return (
    <main className="narrow">
      <h1>Field visits</h1>
      <form onSubmit={unlock}>
        <p>
          Locked for <strong>{email}</strong>. This works without internet.
        </p>
        <label>
          Password
          <input type="password" autoComplete="current-password" autoFocus required value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        {error && <p role="alert">{error}</p>}
        <button className="main" disabled={busy}>
          {busy ? 'Unlocking…' : 'Unlock'}
        </button>
      </form>
      {erasing ? (
        <div className="box">
          <p>This removes everything on this device. Changes that were not sent yet are lost.</p>
          <button type="button" className="danger" onClick={() => void erase().then(() => location.reload())}>
            Remove everything
          </button>
          <button type="button" onClick={() => setErasing(false)}>
            Keep it
          </button>
        </div>
      ) : (
        <button type="button" className="plain" onClick={() => setErasing(true)}>
          Use this device for someone else
        </button>
      )}
    </main>
  )
}

export function SignInAgain({ session, connection }: { session: Session; connection: Connection }) {
  const [password, setPassword] = useState('')
  const { busy, error, run } = useWork()
  const again = run(async () => {
    const { token } = await post<SignedIn>('/api/sign-in', { email: session.person.email, password })
    session.person.token = token
    await session.vault.write(new Map([['person', session.person]]))
    connection.now()
  })
  return (
    <form className="box" onSubmit={again}>
      <p>Your sign-in has run out. Your changes are safe on this device, and are sent once you sign in again.</p>
      <label>
        Password
        <input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
      </label>
      {error && <p role="alert">{error}</p>}
      <button className="main" disabled={busy}>
        Sign in
      </button>
    </form>
  )
}
