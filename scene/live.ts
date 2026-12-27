import type { Snapshot } from './types'

export interface OrderEvent {
  orderId: string
  shopId: number
  total: number
  status: OrderStatus
  reason: string
  version: number
  at: string
}
export type OrderStatus = 'awaiting_payment' | 'paid' | 'delivering' | 'delivered' | 'completed' | 'cancelling' | 'cancelled'

export interface LiveHandlers {
  city(snapshot: Snapshot): void
  order(event: OrderEvent): void
  /** After every connection, the first one too: events may have been missed. */
  connected(): void
  lost(): void
}

/** The live stream. Reconnects by itself, also when the server refused. */
export function openLive(url: string, handlers: LiveHandlers): () => void {
  let source: EventSource
  let retry: ReturnType<typeof setTimeout> | undefined
  const open = () => {
    source = new EventSource(url)
    source.onopen = () => handlers.connected()
    source.onerror = () => {
      handlers.lost()
      // The browser retries a broken connection, but gives up after an HTTP error.
      if (source.readyState === EventSource.CLOSED) retry = setTimeout(open, 3000)
    }
    source.addEventListener('city', (e) => handlers.city(JSON.parse(e.data)))
    source.addEventListener('order', (e) => handlers.order(JSON.parse(e.data)))
  }
  open()
  return () => {
    clearTimeout(retry)
    source.close()
  }
}
