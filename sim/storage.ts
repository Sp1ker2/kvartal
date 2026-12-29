/** One save in IndexedDB. Without it (a private window) the city lives until the tab is closed. */
import { CHANNEL } from './messages'

let opened: Promise<IDBDatabase | null> | undefined
const database = () =>
  (opened ??= new Promise((done) => {
    try {
      indexedDB.deleteDatabase('kvartal-1') // the save of the previous version
      const request = indexedDB.open(CHANNEL)
      request.onupgradeneeded = () => request.result.createObjectStore('city')
      request.onsuccess = () => done(request.result)
      request.onerror = () => done(null)
    } catch {
      done(null)
    }
  }))

async function within<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore, result: (value: T) => void) => void, otherwise: T): Promise<T> {
  const db = await database()
  if (!db) return otherwise
  return new Promise((done) => {
    let value = otherwise
    try {
      const tx = db.transaction('city', mode)
      tx.oncomplete = () => done(value)
      tx.onabort = tx.onerror = () => done(otherwise)
      work(tx.objectStore('city'), (v) => (value = v))
    } catch {
      done(otherwise)
    }
  })
}

/** From now on only this owner may write. */
export const claim = (owner: string) => within<void>('readwrite', (s) => s.put(owner, 'owner'), undefined)

export const load = <T>() =>
  within<T | undefined>('readonly', (s, result) => {
    const r = s.get('state')
    r.onsuccess = () => result(r.result as T | undefined)
  }, undefined)

/** False if another tab owns the city now: the save of a tab that has slept must not replace a newer one. */
export const save = (owner: string, state: unknown) =>
  within<boolean>('readwrite', (s, result) => {
    const r = s.get('owner')
    r.onsuccess = () => {
      if (r.result === owner) s.put(state, 'state')
      else result(false)
    }
  }, true)
