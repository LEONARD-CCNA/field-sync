import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { EMPTY, type Values } from '../shared/visits.js'
import { createApp } from './app.js'
import { Store } from './store.js'

const assets = join(dirname(fileURLToPath(import.meta.url)), '..', 'client')
const [command, ...args] = process.argv.slice(2)
const path = process.env.DB_PATH ?? (command === 'demo' ? 'data/demo.sqlite3' : 'data/field-sync.sqlite3')
mkdirSync(dirname(path), { recursive: true })
const store = new Store(path)

if (command === 'add-user') {
  const [email, ...name] = args
  const password = process.env.PASSWORD ?? ''
  if (!email || !name.length || password.length < 10) {
    console.error('PASSWORD=... npm run add-user -- amina@example.com Amina Noor   (10 characters or more)')
    process.exit(2)
  }
  try {
    store.addUser(email, name.join(' '), password)
    console.log(`Added ${name.join(' ')}.`)
  } catch {
    console.error(`${email} is already here.`)
    process.exit(1)
  }
} else {
  if (command === 'demo') fill(store)
  const port = Number(process.env.PORT ?? 3000)
  createApp(store, assets).listen(port, process.env.HOST ?? '127.0.0.1', () => console.log(`Open http://localhost:${port}`))
}

function fill(demo: Store) {
  if (demo.db.prepare('SELECT 1 FROM user').get()) return // started before
  demo.addUser('amina@example.com', 'Amina', 'demo-password')
  demo.addUser('brian@example.com', 'Brian', 'demo-password')
  const visits: Partial<Values>[] = [
    { title: 'Borehole pump check', place: 'Kitengela', date: '2027-01-12', notes: 'Pump runs. Pressure was low in the morning.', status: 'follow up' },
    { title: 'Seedling count', place: 'Thika', date: '2027-01-14' },
    { title: 'School water tank', place: 'Machakos', date: '2027-01-09', status: 'done', notes: 'Cleaned, and the tap was changed.' },
  ]
  visits.forEach((set, i) => {
    demo.sync({ email: 'amina@example.com', name: 'Amina' }, { since: 0, changes: [{ id: `demo-${i}`, visit: `demo-visit-${i}`, set: { ...EMPTY, ...set }, seen: {} }] })
  })
}
