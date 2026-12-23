import { useEffect, useReducer, useState } from 'react'
import { EMPTY, type Field, STATUSES, type Values } from '../../shared/visits.ts'
import { type Session, SignInAgain } from './App.tsx'
import { Connection, post } from './connection.ts'
import type { Conflict, Shown } from './device.ts'
import { erase } from './vault.ts'

const IDLE = 10 * 60_000

const count = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`)

export function Visits({ session }: { session: Session }) {
  const { device } = session
  const [, redraw] = useReducer((n: number) => n + 1, 0)
  const [connection, setConnection] = useState<Connection | null>(null)
  const [open, setOpen] = useState<string | 'new' | null>(null)
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('all')

  useEffect(() => {
    const c = new Connection(device, () => session.person.token, redraw)
    setConnection(c)
    c.now()
    return () => c.stop()
  }, [device, session])

  useLockWhenIdle()

  const visits = device.list().sort((a, b) => Number(!!b.conflict) - Number(!!a.conflict) || b.values.date.localeCompare(a.values.date) || a.values.title.localeCompare(b.values.title))
  const words = search.toLowerCase().split(/\s+/)
  const found = visits.filter((v) => (status === 'all' || v.values.status === status) && words.every((w) => Object.values(v.values).join(' ').toLowerCase().includes(w)))
  const current = open && open !== 'new' ? device.show(open) : null

  const after = async (work: Promise<unknown>) => {
    await work
    setOpen(null)
    connection?.now()
  }

  return (
    <>
      <header>
        <h1>Field visits</h1>
        <Menu session={session} />
      </header>
      <StatusLine connection={connection} unsent={device.unsent} />
      <main>
        <NewVersion />
        {connection?.status === 'signed out' && <SignInAgain session={session} connection={connection} />}
        {device.refused.map((why, i) => (
          <p role="alert" key={i}>
            The server did not take a change. {why}
          </p>
        ))}
        {open === 'new' && <Editor title="New visit" values={EMPTY} save={(v) => after(device.add(v))} close={() => setOpen(null)} />}
        {current?.conflict && <Settle me={session.person.name} visit={current} conflict={current.conflict} done={(keep, clash) => after(device.settle(current.id, keep, clash))} close={() => setOpen(null)} />}
        {current && !current.conflict && (
          <Editor key={current.id} title="Edit visit" values={current.values} save={(v) => after(device.edit(current.id, v))} remove={() => after(device.remove(current.id))} close={() => setOpen(null)} />
        )}
        {(open === null || (open !== 'new' && !current)) && (
          <>
            <div className="bar">
              <button type="button" className="main" onClick={() => setOpen('new')}>
                New visit
              </button>
              <label className="search">
                Search
                <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} />
              </label>
              <label>
                Show
                <select value={status} onChange={(e) => setStatus(e.target.value)}>
                  {['all', ...STATUSES].map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </select>
              </label>
            </div>
            {!visits.length && <p>There are no visits yet.</p>}
            {visits.length > 0 && !found.length && <p>Nothing fits that search.</p>}
            <ul className="visits">
              {found.map((v) => (
                <li key={v.id}>
                  <button type="button" onClick={() => setOpen(v.id)}>
                    <strong>{v.values.title || 'Deleted visit'}</strong>
                    <span>{[v.values.place, v.values.date, v.values.status].filter(Boolean).join(', ')}</span>
                    {v.conflict && <span className="badge red">needs a decision</span>}
                    {v.waiting && <span className="badge">not sent yet</span>}
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </main>
    </>
  )
}

function StatusLine({ connection, unsent }: { connection: Connection | null; unsent: number }) {
  const saved = `${count(unsent, 'change is', 'changes are')} saved on this device`
  const text =
    connection?.status === 'offline' || connection?.status === 'signed out'
      ? unsent
        ? `No connection. ${saved}, and will be sent later.`
        : 'No connection. You can go on working.'
      : unsent
        ? `Sending ${count(unsent, 'change', 'changes')}…`
        : connection?.status === 'idle'
          ? 'Everything is sent.'
          : 'Checking for news…'
  return (
    <p role="status" className={`status ${connection?.status === 'offline' ? 'off' : ''}`}>
      {text}
    </p>
  )
}

function Menu({ session }: { session: Session }) {
  const [asking, setAsking] = useState(false)
  const unsent = session.device.unsent
  const signOut = async () => {
    await post('/api/sign-out', {}, session.person.token).catch(() => {}) // without internet, the sign-in runs out by itself
    session.vault.close()
    await erase()
    location.reload()
  }
  if (asking) {
    return (
      <div className="menu">
        <span>{unsent ? `${count(unsent, 'change was', 'changes were')} not sent and would be lost.` : 'This removes the visits from this device.'}</span>
        <button type="button" className="danger" onClick={() => void signOut()}>
          {unsent ? 'Lose them and sign out' : 'Sign out'}
        </button>
        <button type="button" onClick={() => setAsking(false)}>
          Stay
        </button>
      </div>
    )
  }
  return (
    <div className="menu">
      <span>{session.person.name}</span>
      <button type="button" onClick={() => location.reload()}>
        Lock
      </button>
      <button type="button" onClick={() => setAsking(true)}>
        Sign out
      </button>
    </div>
  )
}

function Editor(props: { title: string; values: Values; save: (v: Values) => void; remove?: () => void; close: () => void }) {
  const [values, setValues] = useState(props.values)
  const [removing, setRemoving] = useState(false)
  const field = (name: Field) => ({ name, value: values[name], onChange: (e: { target: { value: string } }) => setValues({ ...values, [name]: e.target.value }) })
  return (
    <form
      className="box"
      onSubmit={(e) => {
        e.preventDefault()
        props.save({ ...values, title: values.title.trim() })
      }}
    >
      <h2>{props.title}</h2>
      <label>
        Title
        <input required maxLength={120} pattern=".*\S.*" {...field('title')} />
      </label>
      <label>
        Place
        <input maxLength={120} {...field('place')} />
      </label>
      <div className="two">
        <label>
          Date
          <input type="date" min="2000-01-01" max="2100-12-31" {...field('date')} />
        </label>
        <label>
          Status
          <select {...field('status')}>
            {STATUSES.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
      </div>
      <label>
        Notes
        <textarea rows={6} maxLength={5000} {...field('notes')} />
      </label>
      <div className="bar">
        <button className="main">Save</button>
        <button type="button" onClick={props.close}>
          Back
        </button>
        {props.remove && !removing && (
          <button type="button" className="plain" onClick={() => setRemoving(true)}>
            Delete
          </button>
        )}
        {props.remove && removing && (
          <button type="button" className="danger" onClick={props.remove}>
            Delete this visit for everyone
          </button>
        )}
      </div>
    </form>
  )
}

const when = (at: number) => new Date(at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })

/** Shows both versions side by side, and lets the person choose for each field. */
function Settle({ me, visit, conflict, done, close }: { me: string; visit: Shown; conflict: Conflict; done: (keep: Partial<Values>, clash?: 'mine' | 'theirs') => void; close: () => void }) {
  const fields = Object.keys(conflict.mine) as Field[]
  const [keep, setKeep] = useState<Partial<Record<Field, 'mine' | 'theirs' | 'both'>>>({})
  const wrote = visit.wrote ?? ({} as NonNullable<Shown['wrote']>)
  const who = (name = 'Someone') => (name === me ? 'another device of yours' : name)

  if (conflict.clash) {
    const deleted = conflict.clash === 'deleted'
    // The visit's last change can be this person's own, so this looks for the last one that is not.
    const changer = Object.values(wrote).filter((w) => w.by !== me).sort((a, b) => b.at - a.at)[0]
    return (
      <section className="box">
        <h2>{visit.values.title}</h2>
        <p>{deleted ? `You changed this visit, and it was deleted by ${who(visit.by)} on ${when(visit.at)}.` : `You deleted this visit, and it was changed by ${who(changer?.by ?? visit.by)} on ${when(changer?.at ?? visit.at)}.`}</p>
        <dl>
          {(deleted ? fields : (['notes', 'status'] as const)).map((f) => (
            <div key={f}>
              <dt>{f}</dt>
              <dd>{(deleted ? conflict.mine[f] : visit.values[f]) || '(empty)'}</dd>
            </div>
          ))}
        </dl>
        <div className="bar">
          <button type="button" className="main" onClick={() => done({}, deleted ? 'mine' : 'theirs')}>
            Keep the visit
          </button>
          <button type="button" className="danger" onClick={() => done({}, deleted ? 'theirs' : 'mine')}>
            Delete it
          </button>
          <button type="button" onClick={close}>
            Decide later
          </button>
        </div>
      </section>
    )
  }

  const chosen = fields.every((f) => keep[f])
  const result = () =>
    Object.fromEntries(
      fields.map((f) => {
        const [mine, theirs] = [conflict.mine[f] ?? '', visit.values[f]]
        return [f, keep[f] === 'mine' ? mine : keep[f] === 'both' ? `${theirs}\n\n${mine}` : theirs]
      }),
    ) as Partial<Values>
  return (
    <form
      className="box"
      onSubmit={(e) => {
        e.preventDefault()
        done(result())
      }}
    >
      <h2>{visit.values.title}</h2>
      <p>
        You and {[...new Set(fields.map((f) => who(wrote[f]?.by)))].join(' and ')} both changed this visit. Everything else you changed has gone in.
      </p>
      {fields.map((f) => (
        <fieldset key={f}>
          <legend>{f}</legend>
          {([['mine', 'Yours', conflict.mine[f]], ['theirs', `From ${who(wrote[f]?.by)}, ${when(wrote[f]?.at ?? visit.at)}`, visit.values[f]]] as const).map(([side, label, value]) => (
            <label key={side} className="choice">
              <input type="radio" name={f} checked={keep[f] === side} onChange={() => setKeep({ ...keep, [f]: side })} />
              <span>
                <b>{label}</b>
                <span className="value">{value || '(empty)'}</span>
              </span>
            </label>
          ))}
          {f === 'notes' && (
            <label className="choice">
              <input type="radio" name={f} checked={keep[f] === 'both'} onChange={() => setKeep({ ...keep, [f]: 'both' })} />
              <span>
                <b>Both, one under the other</b>
              </span>
            </label>
          )}
        </fieldset>
      ))}
      <div className="bar">
        <button className="main" disabled={!chosen}>
          Save
        </button>
        <button type="button" onClick={close}>
          Decide later
        </button>
      </div>
    </form>
  )
}

/** Reloading forgets the key, and the password is needed again. */
function useLockWhenIdle() {
  useEffect(() => {
    let last = Date.now()
    const touch = () => { last = Date.now() }
    const look = () => { if (Date.now() - last > IDLE) location.reload() }
    const timer = setInterval(look, 15_000)
    for (const event of ['pointerdown', 'keydown']) addEventListener(event, touch)
    document.addEventListener('visibilitychange', look)
    return () => {
      clearInterval(timer)
      for (const event of ['pointerdown', 'keydown']) removeEventListener(event, touch)
      document.removeEventListener('visibilitychange', look)
    }
  }, [])
}

/** The new version waits until the person is ready, so that a form is never pulled away while they type. */
function NewVersion() {
  const [waiting, setWaiting] = useState<ServiceWorker | null>(null)
  useEffect(() => {
    if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return
    void navigator.serviceWorker.register('/sw.js').then((registration) => {
      const check = () => { if (registration.waiting && navigator.serviceWorker.controller) setWaiting(registration.waiting) }
      check()
      registration.addEventListener('updatefound', () => registration.installing?.addEventListener('statechange', check))
    })
  }, [])
  if (!waiting) return null
  return (
    <p className="box">
      A new version is ready.{' '}
      <button
        type="button"
        onClick={() => {
          navigator.serviceWorker.addEventListener('controllerchange', () => location.reload())
          waiting.postMessage('take over')
        }}
      >
        Use it now
      </button>
    </p>
  )
}
