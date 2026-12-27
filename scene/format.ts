import type { OrderStatus } from './live'

const money = new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB', trailingZeroDisplay: 'stripIfInteger' })
export const rub = (kopecks: number) => money.format(kopecks / 100)

/** plural(5, 'заказ', 'заказа', 'заказов') */
export function plural(n: number, one: string, few: string, many: string): string {
  const [last, two] = [n % 10, n % 100]
  if (last === 1 && two !== 11) return one
  return last >= 2 && last <= 4 && (two < 12 || two > 14) ? few : many
}

export const statusText: Record<OrderStatus, string> = {
  awaiting_payment: 'ждёт оплаты',
  paid: 'оплачен',
  delivering: 'в пути',
  delivered: 'доставлен',
  completed: 'магазин получил деньги',
  cancelling: 'возвращаем деньги',
  cancelled: 'отменён',
}
export const reasonText: Record<string, string> = {
  customer: 'отменил покупатель',
  not_enough_money: 'не хватило денег',
  payment_timeout: 'оплата не прошла вовремя',
  payment_cancelled: 'оплата отменена',
}
