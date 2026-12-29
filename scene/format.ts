import type { OrderStatus } from './live'

// Browsers write the hryvnia in different ways, so the sign is ours.
const money = new Intl.NumberFormat('uk-UA', { minimumFractionDigits: 2, maximumFractionDigits: 2, trailingZeroDisplay: 'stripIfInteger' })
export const uah = (kopecks: number) => `${money.format(kopecks / 100)}\u00a0₴`

/** plural(5, 'замовлення', 'замовлення', 'замовлень') */
export function plural(n: number, one: string, few: string, many: string): string {
  const [last, two] = [n % 10, n % 100]
  if (last === 1 && two !== 11) return one
  return last >= 2 && last <= 4 && (two < 12 || two > 14) ? few : many
}

export const statusText: Record<OrderStatus, string> = {
  awaiting_payment: 'чекає на оплату',
  paid: 'оплачено',
  delivering: 'у дорозі',
  delivered: 'доставлено',
  completed: 'крамниця отримала гроші',
  cancelling: 'повертаємо гроші',
  cancelled: 'скасовано',
}
export const reasonText: Record<string, string> = {
  customer: 'скасував покупець',
  not_enough_money: 'забракло грошей',
  payment_timeout: 'оплата не пройшла вчасно',
  payment_cancelled: 'оплату скасовано',
}
