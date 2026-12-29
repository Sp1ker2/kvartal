/**
 * The ledger of services/internal/payments without the database.
 * Every operation may be repeated: the money moves at most once.
 */
import { Fail, type World } from './clock'

export type PaymentStatus = 'captured' | 'declined' | 'cancelled' | 'refunded' | 'settled'
export interface Charge { orderId: string; customerId: string; shopId: number; amount: number }
interface Payment { status: PaymentStatus; charge?: Charge; heldIn: string } // no charge: a tombstone
interface Entry { account: string; amount: number }
interface Transfer { kind: 'topup' | 'capture' | 'refund' | 'settle'; reference: string; at: number; entries: Entry[] }

const PARTS = 16
const FEE_BPS = 1000 // commission, 10%

export const emptyLedger = () => ({
  accounts: new Map<string, number>(),
  payments: new Map<string, Payment>(),
  transfers: new Map<string, Transfer>(),
  /** Old finished orders are kept as sums only, see fold. */
  past: { balances: new Map<string, number>(), transfers: 0, settled: 0 },
})
export type Ledger = ReturnType<typeof emptyLedger>

/** Escrow and revenue have 16 parts each; the last byte of the order id chooses one. */
const part = (account: string, order: string) => `${account}:${String(parseInt(order.slice(-2), 16) % PARTS).padStart(2, '0')}`
const customer = (id: string) => `customer:${id}`

/** Rounds the commission down: the odd kopeck goes to the shop, nothing is lost. */
export function split(amount: number): { fee: number; share: number } {
  const fee = Math.floor((amount * FEE_BPS) / 10000)
  return { fee, share: amount - fee }
}

export class Payments {
  outage: { mode: 'refuse' | 'lose_response'; until: number } | null = null

  constructor(private world: World, readonly db: Ledger = emptyLedger()) {}

  /** Every call of another service comes through here and may be broken on purpose. */
  call<T>(action: () => T): T {
    const broken = this.outage && this.world.now() < this.outage.until
    if (broken && this.outage!.mode === 'refuse') throw new Fail(503, 'unavailable')
    const answer = action()
    if (broken) throw new Fail(503, 'unavailable') // the money has moved, the caller does not know
    return answer
  }

  capture(c: Charge): PaymentStatus {
    const old = this.db.payments.get(c.orderId)
    if (old) {
      const was = old.charge
      if (old.status !== 'cancelled' && (was?.customerId !== c.customerId || was.shopId !== c.shopId || was.amount !== c.amount)) throw new Fail(409, 'mismatch')
      return old.status
    }
    const heldIn = part('escrow', c.orderId)
    const enough = this.balance(c.customerId) >= c.amount
    if (enough) this.transfer('capture', c.orderId, [{ account: customer(c.customerId), amount: -c.amount }, { account: heldIn, amount: c.amount }])
    const status = enough ? 'captured' : 'declined'
    this.db.payments.set(c.orderId, { status, charge: { ...c }, heldIn })
    return status
  }

  /** After this the customer is not charged, whatever came before or comes later. */
  cancel(orderId: string): PaymentStatus {
    const p = this.db.payments.get(orderId)
    if (!p) {
      this.db.payments.set(orderId, { status: 'cancelled', heldIn: '' })
      return 'cancelled'
    }
    if (p.status === 'settled') throw new Fail(409, 'settled')
    if (p.status === 'captured') {
      this.transfer('refund', orderId, [{ account: p.heldIn, amount: -p.charge!.amount }, { account: customer(p.charge!.customerId), amount: p.charge!.amount }])
      p.status = 'refunded'
    }
    return p.status
  }

  /** Pays the shop after delivery and keeps the commission. */
  settle(orderId: string): void {
    const p = this.db.payments.get(orderId)
    if (p?.status === 'settled') return
    if (p?.status !== 'captured') throw new Fail(409, 'not_held')
    const { amount, shopId } = p.charge!
    const { fee, share } = split(amount)
    this.transfer('settle', orderId, [
      { account: p.heldIn, amount: -amount }, { account: `shop:${shopId}`, amount: share }, { account: part('revenue', orderId), amount: fee }])
    p.status = 'settled'
  }

  topUp(customerId: string, reference: string, amount: number): number {
    if (!this.db.transfers.has(`topup/${customerId}:${reference}`)) {
      this.transfer('topup', `${customerId}:${reference}`, [{ account: 'world', amount: -amount }, { account: customer(customerId), amount }])
    }
    return this.balance(customerId)
  }

  balance = (customerId: string) => this.db.accounts.get(customer(customerId)) ?? 0

  /** Checks first and writes after, so a refused transfer leaves no trace. */
  private transfer(kind: Transfer['kind'], reference: string, entries: Entry[]) {
    const id = `${kind}/${reference}`
    entries = entries.filter((e) => e.amount !== 0) // the commission of a tiny order rounds to nothing
    if (this.db.transfers.has(id)) throw new Error(`${id} is already done`)
    if (entries.reduce((sum, e) => sum + e.amount, 0) !== 0) throw new Error(`${id} is not balanced`)
    for (const e of entries) {
      if (e.account !== 'world' && (this.db.accounts.get(e.account) ?? 0) + e.amount < 0) throw new Error(`${e.account} would be overdrawn`)
    }
    for (const e of entries) this.db.accounts.set(e.account, (this.db.accounts.get(e.account) ?? 0) + e.amount)
    this.db.transfers.set(id, { kind, reference, at: this.world.now(), entries })
  }

  /** Recomputes everything from the entries. The balances are not trusted. */
  audit() {
    const { accounts, payments, transfers, past } = this.db
    const sums = new Map(past.balances)
    for (const t of transfers.values()) for (const e of t.entries) sums.set(e.account, (sums.get(e.account) ?? 0) + e.amount)
    const total = (list: Iterable<number>) => [...list].reduce((a, b) => a + b, 0)
    const like = (name: string) => total([...accounts].filter(([id]) => id.startsWith(name)).map(([, balance]) => balance))
    const paid = (status: PaymentStatus) => total([...payments.values()].filter((p) => p.status === status).map((p) => p.charge!.amount))
    const a = {
      totalBalance: total(accounts.values()),
      wrongBalances: [...new Set([...accounts.keys(), ...sums.keys()])].filter((id) => (accounts.get(id) ?? 0) !== (sums.get(id) ?? 0)).length,
      escrow: like('escrow:'),
      escrowExpected: paid('captured'),
      settled: past.settled + paid('settled'),
      revenue: like('revenue:'),
      transfers: past.transfers + transfers.size,
    }
    return { ok: a.totalBalance === 0 && a.wrongBalances === 0 && a.escrow === a.escrowExpected, ...a }
  }

  /**
   * A browser is not a place for years of history: finished orders and old
   * top-ups become part of the opening balances. No balance changes.
   */
  fold(orders: ReadonlySet<string>, keep: string | null, before: number) {
    const { payments, transfers, past } = this.db
    for (const [id, t] of transfers) {
      const old = t.kind === 'topup' ? t.at < before && !(keep && t.reference.startsWith(keep)) : orders.has(t.reference)
      if (!old) continue
      for (const e of t.entries) past.balances.set(e.account, (past.balances.get(e.account) ?? 0) + e.amount)
      past.transfers++
      transfers.delete(id)
    }
    for (const id of orders) {
      const p = payments.get(id)
      if (p?.status === 'settled') past.settled += p.charge!.amount
      payments.delete(id)
    }
  }
}
