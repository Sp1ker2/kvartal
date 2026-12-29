<script setup lang="ts">
import { reasonText, uah } from '@scene/format'
import { computed } from 'vue'
import type { Order } from '../api'
import { houseById, useStore } from '../store'

const props = defineProps<{ order: Order }>()
const store = useStore()
const steps = ['Оплата', 'Курьер едет в лавку', 'Везёт вам', 'Доставлен']
const at = computed(() => ({ awaiting_payment: 0, paid: 1, delivering: 2, delivered: 3, completed: 3, cancelling: -1, cancelled: -1 })[props.order.status])
const ride = computed(() => store.rideOf(props.order))
const waiting = computed(() => store.snapshot?.waiting.find((w) => w.order === props.order.id.slice(0, 8)))
const done = computed(() => at.value === 3)

const news = computed(() => {
  const o = props.order
  const c = ride.value
  if (o.status === 'awaiting_payment') return 'Ждём ответа платёжной системы'
  if (o.status === 'cancelling') return 'Отменяем и возвращаем деньги'
  if (o.status === 'cancelled') return `Отменён: ${reasonText[o.reason] ?? 'не получилось оформить'}. Деньги не списаны или уже вернулись`
  if (done.value) return `Доставлен: ${houseById.get(o.address)?.address}`
  if (waiting.value?.handovers) return 'Курьер пропал со связи. Посылку заберёт другой'
  if (!c) return 'Ищем свободного курьера'
  const eta = c.eta == null ? 'ищет объезд' : `будет через ${c.eta} с`
  const first = c.before === 0 ? '' : c.before === 1 ? '. По пути завезёт ещё один заказ' : `. По пути завезёт ещё ${c.before} заказа`
  return (o.status === 'paid' ? `К лавке едет курьер ${c.name}, у вас ${eta}` : `Курьер ${c.name} ${eta}`) + first
})
</script>

<template>
  <article class="order" :class="{ off: at < 0 }">
    <p class="news" aria-live="polite">{{ news }}</p>
    <ol v-if="at >= 0" class="steps" :aria-label="`Шаг ${at + 1} из 4: ${steps[at]}`">
      <li v-for="(step, i) in steps" :key="step" :class="{ past: i < at || done, now: i === at && !done }"></li>
    </ol>
    <p class="what">{{ order.items.map((i) => (i.quantity > 1 ? `${i.name} × ${i.quantity}` : i.name)).join(', ') }}</p>
    <div class="foot">
      <span class="sum">{{ uah(order.total) }}</span>
      <button v-if="order.status === 'awaiting_payment' || order.status === 'paid'" class="link" type="button" :disabled="store.busy" @click="store.cancel(order.id)">Отменить заказ</button>
      <button v-else-if="done || order.status === 'cancelled'" class="link" type="button" :disabled="store.busy" @click="store.repeat(order)">Повторить</button>
    </div>
  </article>
</template>

<style scoped>
.order { padding: 16px; border-radius: var(--radius); background: var(--inset); }
.news { font-weight: 600; line-height: 1.35; font-variant-numeric: tabular-nums; }
.steps { display: grid; grid-template-columns: repeat(4, 1fr); gap: 4px; margin: 12px 0; }
.steps li { height: 6px; border-radius: 3px; background: var(--line); overflow: hidden; }
.steps .past { background: var(--good); }
.steps .now { background: var(--accent); animation: wait 1.2s ease-in-out infinite alternate; }
@keyframes wait { to { opacity: .35; } }
.what, .sum { font-size: 14px; color: var(--soft); }
.foot { display: flex; justify-content: space-between; align-items: center; min-height: 36px; }
.off .news { font-weight: 500; }
.off .what { margin-top: 8px; }
</style>
