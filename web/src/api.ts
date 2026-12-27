import type { OrderStatus } from '@scene/live'

export interface Product { id: number; name: string; price: number; available: number }
export interface ShopInfo { id: number; name: string }
export interface OrderItem { productId: number; name: string; price: number; quantity: number }
export interface Order {
  id: string
  shopId: number
  address: number
  total: number
  status: OrderStatus
  reason: string
  createdAt: string
  items: OrderItem[]
}

export class ApiError extends Error {
  constructor(public code: string, public details?: unknown) {
    super(code)
  }
}

async function call<T>(method: string, path: string, body?: unknown, key?: string): Promise<T> {
  let response: Response
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers: { ...(body !== undefined && { 'Content-Type': 'application/json' }), ...(key && { 'Idempotency-Key': key }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    })
  } catch {
    throw new ApiError('offline')
  }
  const answer = await response.json().catch(() => null)
  if (!response.ok || answer === null) throw new ApiError(answer?.error?.code ?? 'unavailable', answer?.error?.details)
  return answer
}

export const api = {
  session: () => call<{ id: string; balance: number | null }>('POST', '/session'),
  shops: () => call<ShopInfo[]>('GET', '/shops'),
  products: (shop: number) => call<Product[]>('GET', `/shops/${shop}/products`),
  orders: () => call<Order[]>('GET', '/orders'),
  order: (key: string, body: { shopId: number; address: number; items: { productId: number; quantity: number }[] }) =>
    call<Order>('POST', '/orders', body, key),
  cancel: (id: string) => call<Order>('POST', `/orders/${id}/cancel`),
  topUp: (key: string) => call<{ balance: number }>('POST', '/topup', undefined, key),
}
