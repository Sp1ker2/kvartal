<script setup lang="ts">
import { CityScene, type House } from '@scene/scene'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { city, houseById, useStore } from '../store'

const props = defineProps<{ dark: boolean }>()
const store = useStore()
const canvas = ref<HTMLCanvasElement>()
const tip = ref<{ house: House; x: number; y: number } | null>(null)
let scene: CityScene | undefined

const home = computed(() => store.active[0]?.address ?? store.house)
const riding = computed(() => store.snapshot?.couriers.filter((c) => c.state !== 'free' && c.state !== 'lost').length ?? 0)

function centre() {
  const h = home.value ? houseById.get(home.value) : undefined
  if (h) scene?.lookAt(h.x, h.y)
}
function zoom(by: number) {
  scene?.setZoom(scene.getZoom() * by)
}

onMounted(() => {
  scene = new CityScene(canvas.value!, city)
  scene.setNight(props.dark)
  scene.onHouse = (h) => (store.house = h.id)
  scene.onHover = (house, x, y) => (tip.value = house && { house, x, y })
  // On a phone the whole city would be too small to see anybody.
  scene.setZoom(canvas.value!.clientWidth < 600 ? 2 : 1.15)
  watch(() => props.dark, (on) => scene!.setNight(on))
  watch(() => store.snapshot, (s) => s && scene!.update(s), { immediate: true })
  watch([home, () => store.active.map((o) => o.id.slice(0, 8)).join()], () => {
    scene!.setFocus({ house: home.value, orders: store.active.map((o) => o.id.slice(0, 8)) })
  }, { immediate: true })
  watch(home, () => scene!.getZoom() > 1.3 && centre())
})
onBeforeUnmount(() => scene?.destroy())
</script>

<template>
  <div class="map">
    <canvas ref="canvas" role="img" aria-label="Карта міста. Будинок можна вибрати й у списку адрес."
      :class="{ pointing: tip }"></canvas>
    <div v-if="tip" class="tip" :style="{ left: tip.x + 'px', top: tip.y + 'px' }">{{ tip.house.address }}</div>
    <p class="riding" aria-live="off">
      <template v-if="!store.online">Зв’язок втрачено, з’єднуємося…</template>
      <template v-else-if="store.snapshot">У дорозі {{ riding }} із {{ store.snapshot.couriers.length }} кур’єрів</template>
    </p>
    <div class="zoom">
      <button type="button" aria-label="Наблизити" @click="zoom(1.4)">+</button>
      <button type="button" aria-label="Віддалити" @click="zoom(1 / 1.4)">−</button>
    </div>
  </div>
</template>

<style scoped>
.map { position: relative; min-height: 0; overflow: hidden; }
canvas { display: block; width: 100%; height: 100%; cursor: grab; touch-action: pan-y; }
canvas.pointing { cursor: pointer; }
.tip { position: absolute; transform: translate(-50%, calc(-100% - 14px)); padding: 5px 10px; border-radius: 6px; background: var(--ink); color: var(--panel); font-size: 14px; white-space: nowrap; pointer-events: none; }
.riding { position: absolute; left: 24px; bottom: 20px; font-size: 14px; color: var(--soft); font-variant-numeric: tabular-nums; }
.zoom { position: absolute; right: 20px; bottom: 20px; display: grid; border-radius: var(--radius); overflow: hidden; background: var(--panel); }
.zoom button { width: 44px; height: 44px; border: 0; background: none; font-size: 22px; line-height: 1; }
.zoom button:hover { background: var(--inset); }
.zoom button + button { border-top: 1px solid var(--line); }
@media (max-width: 860px) { .riding { left: 16px; bottom: 12px; } .zoom { right: 12px; bottom: 12px; } }
</style>
