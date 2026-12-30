<script setup lang="ts">
import { uah } from '@scene/format'
import { isDark, onSystemTheme, toggleTheme } from '@scene/theme'
import { computed, onMounted, ref } from 'vue'
import CityMap from './components/CityMap.vue'
import HouseSwitch from './components/HouseSwitch.vue'
import Goods from './components/Goods.vue'
import OrderCard from './components/OrderCard.vue'
import { city, houseById, useStore } from './store'

const base = import.meta.env.BASE_URL
const store = useStore()
const dark = ref(isDark())
onSystemTheme((on) => (dark.value = on))
onMounted(store.start)

const addresses = [...city.houses].sort((a, b) => a.address.localeCompare(b.address, 'uk', { numeric: true }))
const short = computed(() => store.balance !== null && store.total > store.balance)
const recent = computed(() => store.orders.filter((o) => !store.active.includes(o)).slice(0, 3))
const canBuy = computed(() => store.lines.length > 0 && store.house !== null && !short.value && !store.busy)
const hint = computed(() => (!store.lines.length ? 'Додайте щось до кошика' : !store.house ? 'Виберіть будинок на карті' : `Замовити за ${uah(store.total)}`))
</script>

<template>
  <header>
    <h1><svg viewBox="0 0 32 32" aria-hidden="true"><path d="M16 3 29 10 16 17 3 10z" fill="#ff7d55" /><path d="M3 10v11l13 8V17z" fill="#d8432a" /><path d="M29 10v11l-13 8V17z" fill="#8f2716" /></svg>Квартал</h1>
    <p class="about">Живе місто, навчальні гроші</p>
    <a :href="`${base}control/`">Пульт</a>
    <a :href="`${base}docs/`">API</a>
    <a href="https://github.com/Sp1ker2/kvartal">Код</a>
    <HouseSwitch :dark="dark" @toggle="dark = toggleTheme()" />
  </header>

  <main>
    <CityMap :dark="dark" />

    <div class="panel">
      <div class="scroll">
        <section v-if="store.active.length" class="orders" aria-label="Мої замовлення">
          <TransitionGroup name="card"><OrderCard v-for="o in store.active" :key="o.id" :order="o" /></TransitionGroup>
        </section>

        <section>
          <label for="address"><h2>Куди везти</h2></label>
          <select id="address" v-model="store.house">
            <option :value="null" disabled>Натисніть на будинок або виберіть адресу</option>
            <option v-for="h in addresses" :key="h.id" :value="h.id">{{ h.address }}</option>
          </select>
        </section>

        <section>
          <h2>Що привезти</h2>
          <div class="shops" role="group" aria-label="Крамниці">
            <button v-for="s in store.shops" :key="s.id" type="button" :aria-pressed="s.id === store.shopId" @click="store.choose(s.id)">{{ s.name }}</button>
          </div>
          <ul :key="store.shopId ?? 0" class="goods">
            <li v-for="(p, n) in store.goods" :key="p.id" :class="{ taken: store.cart[p.id] }" :style="{ '--n': n }">
              <Goods :id="p.id" />
              <div class="name">
                <p>{{ p.name }}</p>
                <p class="price">{{ uah(p.price) }}<span v-if="p.available > 0 && p.available < 10"> · залишилося {{ p.available }}</span></p>
              </div>
              <span v-if="p.available < 1 && !store.cart[p.id]" class="none">Розкупили</span>
              <div v-else-if="store.cart[p.id]" class="count">
                <button type="button" :aria-label="`Прибрати: ${p.name}`" @click="store.setQuantity(p, store.cart[p.id]! - 1)">−</button>
                <output :key="store.cart[p.id]">{{ store.cart[p.id] }}</output>
                <button type="button" :aria-label="`Ще: ${p.name}`" :disabled="store.cart[p.id]! >= Math.min(p.available, 20)" @click="store.setQuantity(p, store.cart[p.id]! + 1)">+</button>
              </div>
              <button v-else type="button" class="add" :aria-label="`До кошика: ${p.name}`" @click="store.setQuantity(p, 1)">До кошика</button>
            </li>
          </ul>
        </section>

        <section v-if="recent.length" class="orders" aria-label="Минулі замовлення">
          <h2>Недавні замовлення</h2>
          <OrderCard v-for="o in recent" :key="o.id" :order="o" />
        </section>
      </div>

      <footer>
        <p v-if="store.problem" class="problem" role="alert">{{ store.problem }}</p>
        <p class="wallet">
          <span>У гаманці {{ store.balance === null ? '…' : uah(store.balance) }}</span>
          <button type="button" class="link" :disabled="store.busy" @click="store.topUp">{{ short ? 'Бракує: додати 3 000 ₴' : 'Додати 3 000 ₴' }}</button>
        </p>
        <button type="button" class="button buy" :disabled="!canBuy" @click="store.buy">{{ hint }}</button>
        <p v-if="store.house && store.lines.length" class="to">Привеземо: {{ houseById.get(store.house)?.address }}</p>
      </footer>
    </div>
  </main>
</template>

<style scoped>
header { display: flex; align-items: center; gap: 24px; height: 64px; padding: 0 24px; }
h1 { display: flex; align-items: center; gap: 10px; font-size: 22px; font-weight: 750; letter-spacing: -.01em; }
h1 svg { width: 30px; }
.about { flex: 1; color: var(--soft); }
header a { color: var(--ink); text-underline-offset: 4px; padding: 10px 0; }
main { display: grid; grid-template-columns: minmax(0, 1fr) 420px; height: calc(100dvh - 64px - var(--note, 0px)); }
.panel { display: flex; flex-direction: column; min-height: 0; margin: 0 16px 16px 0; border-radius: 16px; background: var(--panel); overflow: hidden; }
.scroll { flex: 1; min-height: 0; overflow-y: auto; padding: 24px; display: grid; gap: 28px; align-content: start; }
.orders { display: grid; gap: 12px; }
select { width: 100%; margin-top: 12px; padding: 12px; border: 1px solid var(--soft); border-radius: var(--radius); background: var(--panel); }
.shops { display: flex; flex-wrap: wrap; gap: 8px; margin: 12px 0 8px; }
.shops button { padding: 9px 13px; border: 0; border-radius: var(--radius); background: var(--inset); font-size: 15px; }
.shops [aria-pressed='true'] { background: var(--ink); color: var(--panel); }
.goods li { display: grid; grid-template-columns: 56px 1fr auto; gap: 14px; align-items: center; padding: 10px 0; }
.goods li + li { border-top: 1px solid var(--line); }
.goods svg { width: 56px; }
@media (prefers-reduced-motion: no-preference) {
  .goods li { animation: arrive .4s cubic-bezier(.2, .9, .3, 1) calc(var(--n) * 45ms) backwards; }
  .goods svg { transition: transform .3s cubic-bezier(.4, 1.9, .5, 1); }
  .goods li:hover svg { transform: rotate(-5deg) scale(1.08); }
  .goods .taken svg { animation: hop .45s cubic-bezier(.3, 1.6, .5, 1); }
  output { animation: pop .25s cubic-bezier(.3, 1.8, .5, 1); }
  .card-enter-active, .card-leave-active, .card-move { transition: transform .45s cubic-bezier(.3, 1.3, .5, 1), opacity .3s; }
  .card-enter-from, .card-leave-to { opacity: 0; transform: translateY(-24px) scale(.96); }
}
@keyframes arrive { from { opacity: 0; transform: translateY(18px); } }
@keyframes hop { 40% { transform: translateY(-16px) rotate(8deg); } }
@keyframes pop { from { transform: scale(1.7); } }
.name { line-height: 1.3; }
.price, .none { font-size: 14px; color: var(--soft); }
.add, .count { border-radius: var(--radius); background: var(--inset); }
.add { height: 42px; padding: 0 14px; border: 0; font-size: 15px; font-weight: 550; }
.add:hover { background: var(--line); }
.count { display: grid; grid-template-columns: 42px 24px 42px; align-items: center; text-align: center; }
.count button { height: 42px; border: 0; background: none; font-size: 20px; }
footer { padding: 14px 24px 20px; border-top: 1px solid var(--line); }
.wallet { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; font-size: 14px; font-variant-numeric: tabular-nums; }
.buy { width: 100%; min-height: 50px; }
.to { margin-top: 8px; font-size: 14px; color: var(--soft); text-align: center; }
.problem { margin-bottom: 8px; color: var(--accent); font-size: 15px; }
@media (max-width: 860px) {
  header { height: 56px; padding: 0 16px; gap: 14px; }
  .about { display: none; }
  h1 { flex: 1; font-size: 20px; }
  main { display: block; height: auto; }
  main > :first-child { height: 46dvh; }
  .panel { margin: 0; border-radius: 16px 16px 0 0; overflow: visible; }
  .scroll { overflow: visible; padding: 20px 16px; }
  footer { position: sticky; bottom: 0; padding: 10px 16px 14px; background: var(--panel); }
}
@media (max-width: 380px) { header { gap: 10px; padding: 0 10px 0 14px; } h1 { font-size: 18px; gap: 6px; } h1 svg { width: 24px; } }
/* A phone on its side: the city on the left, the order on the right. */
@media (max-width: 1000px) and (max-height: 520px) and (min-width: 560px) {
  header { height: 48px; }
  main { display: grid; grid-template-columns: minmax(0, 1fr) minmax(290px, 44%); height: calc(100dvh - 48px - var(--note, 0px)); }
  main > :first-child { height: auto; }
  .panel { border-radius: 16px 0 0; overflow: hidden; }
  .scroll { overflow-y: auto; padding: 14px; gap: 18px; }
  footer { position: static; padding: 6px 14px 10px; }
  .wallet { margin-bottom: 2px; }
  .buy { min-height: 44px; padding-block: 8px; }
}
</style>
