import cityData from '@city'
import { openLive } from '@scene/live'
import type { City, Snapshot } from '@scene/types'
import { defineStore } from 'pinia'
import { computed, ref, shallowRef, watch } from 'vue'
import { api, ApiError, type Order, type Product, type ShopInfo } from './api'

export const city = cityData as unknown as City
export const houseById = new Map(city.houses.map((h) => [h.id, h]))

const messages: Record<string, string> = {
  offline: 'Нет связи с сервером. Проверьте интернет и повторите.',
  out_of_stock: 'Часть товаров только что раскупили. Мы поправили корзину, проверьте её.',
  unavailable: 'Один из сервисов не отвечает. Повторите через несколько секунд.',
  wrong_status: 'Курьер уже забрал заказ, отменить нельзя.',
}
export const explain = (e: unknown) =>
  (e instanceof ApiError && messages[e.code]) || 'Не получилось. Повторите ещё раз.'

const finished = new Set(['delivered', 'completed', 'cancelled'])

export const useStore = defineStore('kvartal', () => {
  const shops = ref<ShopInfo[]>([])
  const products = ref<Record<number, Product[]>>({})
  const shopId = ref(1)
  const cart = ref<Record<number, number>>({}) // product id -> quantity
  const house = ref<number | null>(null)
  const balance = ref<number | null>(null)
  const orders = ref<Order[]>([])
  const snapshot = shallowRef<Snapshot | null>(null)
  const online = ref(true)
  const busy = ref(false)
  const problem = ref('')

  const goods = computed(() => products.value[shopId.value] ?? [])
  const lines = computed(() => goods.value.filter((p) => cart.value[p.id]).map((p) => ({ ...p, quantity: cart.value[p.id]! })))
  const total = computed(() => lines.value.reduce((sum, l) => sum + l.price * l.quantity, 0))
  const active = computed(() => orders.value.filter((o) => !finished.has(o.status)))
  /** Who carries the order, and which place it has among the other doors of this courier. */
  const rideOf = (o: Order) => {
    for (const c of snapshot.value?.couriers ?? []) {
      const place = c.orders?.find((x) => x.order === o.id.slice(0, 8))
      if (place) return { name: c.name, ...place }
    }
    return undefined
  }

  // One key per attempt to buy. It changes only when the purchase changes or
  // succeeds, so pressing the button again after a timeout cannot buy twice.
  let key = crypto.randomUUID()
  watch([cart, house, shopId], () => (key = crypto.randomUUID()), { deep: true })

  async function loadProducts(id: number) {
    products.value[id] = await api.products(id)
  }

  function choose(id: number) {
    if (id === shopId.value) return
    shopId.value = id
    cart.value = {} // an order is from one shop
    loadProducts(id).catch(() => {})
  }

  function setQuantity(p: Product, quantity: number) {
    const next = Math.max(0, Math.min(quantity, p.available, 20))
    if (next) cart.value[p.id] = next
    else delete cart.value[p.id]
  }

  async function refresh() {
    const [me, list] = await Promise.all([api.session(), api.orders()])
    balance.value = me.balance
    orders.value = list
  }

  // Several events often come together: one request is enough for all.
  let planned: ReturnType<typeof setTimeout> | undefined
  function refreshSoon() {
    clearTimeout(planned)
    planned = setTimeout(() => refresh().catch(() => {}), 120)
  }

  async function run(action: () => Promise<void>) {
    if (busy.value) return
    busy.value = true
    problem.value = ''
    try {
      await action()
    } catch (e) {
      problem.value = explain(e)
      if (e instanceof ApiError && e.code === 'out_of_stock') {
        await loadProducts(shopId.value).catch(() => {})
        for (const p of goods.value) if (cart.value[p.id]) setQuantity(p, cart.value[p.id]!)
      }
    } finally {
      busy.value = false
    }
  }

  const buy = () =>
    run(async () => {
      const order = await api.order(key, {
        shopId: shopId.value,
        address: house.value!,
        items: lines.value.map((l) => ({ productId: l.id, quantity: l.quantity })),
      })
      cart.value = {}
      key = crypto.randomUUID()
      orders.value = [order, ...orders.value.filter((o) => o.id !== order.id)]
      refreshSoon()
      loadProducts(shopId.value).catch(() => {})
    })

  /** Fills the cart as it was. Prices and stock are of today, so the person sees them before paying. */
  const repeat = (o: Order) =>
    run(async () => {
      await loadProducts(o.shopId)
      shopId.value = o.shopId
      cart.value = {}
      house.value = o.address
      const missing: string[] = []
      for (const i of o.items) {
        const p = goods.value.find((g) => g.id === i.productId)
        if (p) setQuantity(p, i.quantity)
        if ((cart.value[i.productId] ?? 0) < i.quantity) missing.push(i.name)
      }
      if (missing.length) problem.value = `Сейчас не хватает: ${missing.join(', ')}. Остальное в корзине.`
    })

  const cancel = (id: string) => run(async () => void (await api.cancel(id), await refresh()))
  const topUp = () => run(async () => void (balance.value = (await api.topUp(crypto.randomUUID())).balance))

  async function start() {
    const load = async () => {
      // The session comes first: the live stream needs it to show own orders.
      balance.value = (await api.session()).balance
      const [list] = await Promise.all([api.shops(), loadProducts(shopId.value)])
      shops.value = list
    }
    for (;;) {
      try {
        await load()
        break
      } catch (e) {
        problem.value = explain(e)
        await new Promise((done) => setTimeout(done, 3000))
      }
    }
    problem.value = ''
    openLive('/api/live', {
      city: (s) => (snapshot.value = s),
      order: refreshSoon,
      connected: () => ((online.value = true), refreshSoon()),
      lost: () => (online.value = false),
    })
  }

  return { shops, goods, shopId, cart, house, balance, orders, active, snapshot, online, busy, problem, lines, total,
    rideOf, choose, setQuantity, buy, repeat, cancel, topUp, start, refresh }
})
