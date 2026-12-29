import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, expect, test, vi } from 'vitest'
import { nextTick } from 'vue'
import { useStore } from './store'

const product = { id: 101, name: 'Хліб', price: 24000, available: 5 }
let requests: { path: string; method: string; key: string | null }[]
let answer: (path: string, method: string) => [number, unknown]

beforeEach(() => {
  setActivePinia(createPinia())
  requests = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const [path, method] = [url.replace('/api', ''), init.method!]
    requests.push({ path, method, key: new Headers(init.headers).get('Idempotency-Key') })
    const [status, body] = answer(path, method)
    return new Response(JSON.stringify(body), { status })
  })
})

async function ready() {
  const store = useStore()
  answer = () => [200, [product]]
  store.choose(2)
  await vi.waitFor(() => expect(store.goods).toHaveLength(1))
  store.house = 7
  store.setQuantity(product, 2)
  await nextTick()
  requests = []
  return store
}

test('a repeated purchase uses the same key, a changed one does not', async () => {
  const store = await ready()
  answer = () => [502, { error: { code: 'unavailable' } }]
  await store.buy()
  await store.buy()
  expect(store.problem).toContain('не відповідає')
  store.setQuantity(product, 3)
  await nextTick()
  await store.buy()
  const keys = requests.map((r) => r.key)
  expect(keys[0]).toBe(keys[1])
  expect(keys[2]).not.toBe(keys[0])
})

test('a shortage corrects the cart', async () => {
  const store = await ready()
  answer = (_, method) => (method === 'POST' ? [409, { error: { code: 'out_of_stock' } }] : [200, [{ ...product, available: 1 }]])
  await store.buy()
  expect(store.cart).toEqual({ 101: 1 })
  expect(store.busy).toBe(false)
})

test('an old order is repeated with the stock of today', async () => {
  const store = await ready()
  const old = { id: 'x', shopId: 3, address: 9, total: 1, status: 'completed' as const, reason: '', createdAt: '', items: [
    { productId: 101, name: 'Хліб', price: 100, quantity: 2 },
    { productId: 102, name: 'Сир', price: 100, quantity: 4 },
    { productId: 103, name: 'Мед', price: 100, quantity: 1 }, // is not sold any more
  ] }
  answer = () => [200, [product, { ...product, id: 102, name: 'Сир', available: 1 }]]
  await store.repeat(old)
  expect([store.shopId, store.house, store.cart]).toEqual([3, 9, { 101: 2, 102: 1 }])
  expect(store.total).toBe(72000)
  expect(store.problem).toContain('Сир, Мед')
  expect(requests.map((r) => r.method)).toEqual(['GET']) // nothing is bought yet
})
