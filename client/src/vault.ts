/**
 * Keeps everything on the device encrypted.
 *
 * Each item is sealed with AES-GCM under a random key. That key is itself sealed with one made from the password, so the
 * password never has to be stored, and a phone that is lost gives away how many visits there are and not what they say.
 */

const ROUNDS = 600_000 // of PBKDF2, to make guessing slow
const NAME = 'field-sync'

interface Lock {
  email: string
  salt: Uint8Array<ArrayBuffer>
  rounds: number
  iv: Uint8Array<ArrayBuffer>
  key: ArrayBuffer
}

interface Sealed {
  iv: Uint8Array<ArrayBuffer>
  data: ArrayBuffer
}

export class WrongPassword extends Error {}

const bytes = (n: number) => crypto.getRandomValues(new Uint8Array(n))
const encode = (text: string) => new TextEncoder().encode(text)

function wait<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

function open(): Promise<IDBDatabase> {
  const request = indexedDB.open(NAME, 1)
  request.onupgradeneeded = () => {
    request.result.createObjectStore('lock')
    request.result.createObjectStore('items')
  }
  return wait(request)
}

async function passwordKey(password: string, salt: Uint8Array<ArrayBuffer>, rounds: number) {
  const base = await crypto.subtle.importKey('raw', encode(password), 'PBKDF2', false, ['deriveKey'])
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: rounds }, base, { name: 'AES-GCM', length: 256 }, false, ['wrapKey', 'unwrapKey'])
}

/** Whose device this is, or null on a new one. */
export async function owner(): Promise<string | null> {
  const db = await open()
  try {
    return ((await wait(db.transaction('lock').objectStore('lock').get('lock'))) as Lock | undefined)?.email ?? null
  } finally {
    db.close()
  }
}

export async function erase(): Promise<void> {
  await wait(indexedDB.deleteDatabase(NAME))
}

export class Vault {
  private readonly db: IDBDatabase
  private readonly key: CryptoKey

  private constructor(db: IDBDatabase, key: CryptoKey) {
    this.db = db
    this.key = key
  }

  /** Sets up an empty device for someone. */
  static async create(email: string, password: string, rounds = ROUNDS): Promise<Vault> {
    await erase()
    const db = await open()
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt'])
    const lock = { email, salt: bytes(16), rounds, iv: bytes(12) }
    const sealed = await crypto.subtle.wrapKey('raw', key, await passwordKey(password, lock.salt, rounds), { name: 'AES-GCM', iv: lock.iv })
    const tx = db.transaction('lock', 'readwrite')
    tx.objectStore('lock').put({ ...lock, key: sealed } satisfies Lock, 'lock')
    await finished(tx)
    db.close()
    return Vault.unlock(password) // the key above can be copied out of memory, and the one this returns can't
  }

  static async unlock(password: string): Promise<Vault> {
    const db = await open()
    const lock = (await wait(db.transaction('lock').objectStore('lock').get('lock'))) as Lock
    try {
      const key = await crypto.subtle.unwrapKey('raw', lock.key, await passwordKey(password, lock.salt, lock.rounds), { name: 'AES-GCM', iv: lock.iv }, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
      return new Vault(db, key)
    } catch {
      db.close()
      throw new WrongPassword('That is not the password for this device.')
    }
  }

  async all(): Promise<Map<string, unknown>> {
    const store = this.db.transaction('items').objectStore('items')
    const [names, items] = await Promise.all([wait(store.getAllKeys()), wait(store.getAll())])
    const values = await Promise.all((items as Sealed[]).map((item, i) => this.unseal(String(names[i]), item)))
    return new Map(names.map((name, i) => [String(name), values[i]]))
  }

  /** Writes and removes together: either all of it is kept, or none, also if the phone dies halfway. */
  async write(put: Map<string, unknown>, remove: Iterable<string> = []): Promise<void> {
    const sealed = await Promise.all([...put].map(async ([name, value]) => [name, await this.seal(name, value)] as const))
    const tx = this.db.transaction('items', 'readwrite', { durability: 'strict' })
    const store = tx.objectStore('items')
    for (const [name, item] of sealed) store.put(item, name)
    for (const name of remove) store.delete(name)
    await finished(tx)
  }

  close() {
    this.db.close()
  }

  /** The name goes into the seal, so an item can't be passed off as another one. */
  private async seal(name: string, value: unknown): Promise<Sealed> {
    const iv = bytes(12)
    return { iv, data: await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encode(name) }, this.key, encode(JSON.stringify(value))) }
  }

  private async unseal(name: string, item: Sealed): Promise<unknown> {
    return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: item.iv, additionalData: encode(name) }, this.key, item.data)))
  }
}

function finished(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onabort = tx.onerror = () => reject(tx.error ?? new Error('The device could not save it.'))
  })
}
