<script setup lang="ts">
defineProps<{ id: number }>()
</script>

<template>
  <svg viewBox="0 0 64 64" aria-hidden="true">
    <g v-if="id === 101"><path d="M8 40c0-14 11-22 24-22s24 8 24 22c0 6-4 8-8 8H16c-4 0-8-2-8-8Z" fill="#d99148" /><path d="M20 24l5 12M31 21l4 13M42 24l3 10" stroke="#f7d9a3" stroke-width="4" stroke-linecap="round" /></g>
    <g v-else-if="id === 102"><path d="M6 42c2-16 13-25 26-25s24 9 26 25c-6 3-11 1-14-4-3 3-8 4-12 4s-9-1-12-4c-3 5-8 7-14 4Z" fill="#e3a14e" /><path d="M22 20l-2 18M32 17v25M42 20l2 18" stroke="#b36f27" stroke-width="3" stroke-linecap="round" /></g>
    <g v-else-if="id === 103"><circle cx="32" cy="34" r="22" fill="#dc9a58" /><path d="M32 34c0-5 8-5 8 1s-8 10-14 5-5-17 5-19 20 6 18 17" fill="none" stroke="#8a4b20" stroke-width="4" stroke-linecap="round" /><path d="M20 20c6-5 14-5 20-2" stroke="#fff6e6" stroke-width="4" stroke-linecap="round" fill="none" /></g>
    <g v-else-if="id === 104"><path d="M8 24h48v26H8z" fill="#f3dca6" /><path d="M8 30h48M8 37h48M8 44h48" stroke="#c98a3f" stroke-width="3" /><path d="M8 24l6-8h36l6 8z" fill="#fff4d8" /><circle cx="22" cy="19" r="3" fill="#c93a22" /><circle cx="33" cy="18" r="3" fill="#c93a22" /><circle cx="44" cy="19" r="3" fill="#c93a22" /></g>
    <g v-else-if="id === 201"><circle cx="24" cy="38" r="16" fill="#d8432a" /><circle cx="42" cy="36" r="15" fill="#e85c3e" /><path d="M42 23l-6-4m6 4l6-5m-6 5v-8" stroke="#3f8a45" stroke-width="3.5" stroke-linecap="round" /></g>
    <g v-else-if="id === 202"><path d="M32 22c-6-6-22-3-20 14 1 11 9 20 15 18 3-1 7-1 10 0 6 2 14-7 15-18 2-17-14-20-20-14Z" fill="#8fbf3f" /><path d="M32 22c0-5 1-9 4-12" stroke="#6b4423" stroke-width="3.5" stroke-linecap="round" /><path d="M36 14c5-5 11-4 13-3-2 5-8 7-13 3Z" fill="#4f9a4a" /></g>
    <g v-else-if="id === 203"><path d="M32 54V26M32 40L18 24M32 38l14-16" stroke="#3f8a45" stroke-width="4" stroke-linecap="round" /><circle cx="32" cy="18" r="9" fill="#5fae52" /><circle cx="17" cy="23" r="8" fill="#4f9a4a" /><circle cx="47" cy="21" r="8" fill="#6fbf5f" /><path d="M25 45h14" stroke="#d8432a" stroke-width="5" stroke-linecap="round" /></g>
    <g v-else-if="id === 204"><path d="M6 26h52c0 16-11 27-26 27S6 42 6 26Z" fill="#3f8a45" /><path d="M11 26h42c0 13-9 21-21 21s-21-8-21-21Z" fill="#fbe9d8" /><path d="M14 26h36c0 11-8 18-18 18s-18-7-18-18Z" fill="#e5523c" /><path d="M24 31v3M32 33v3M40 31v3" stroke="#2a1512" stroke-width="3" stroke-linecap="round" /></g>
    <g v-else-if="id === 301"><ellipse cx="32" cy="36" rx="24" ry="15" fill="#e8dcbd" /><ellipse cx="32" cy="31" rx="24" ry="14" fill="#fff7e2" /><path d="M20 26c7-3 16-3 24 0M17 32c9 4 20 4 30 0" stroke="#e8dcbd" stroke-width="3" stroke-linecap="round" fill="none" /></g>
    <g v-else-if="id === 302"><path d="M8 38l40-20c6 3 8 9 8 14L8 46Z" fill="#fffaf0" /><path d="M8 38l48-8v14L8 52Z" fill="#f2dfa8" /><path d="M8 38l48-8" stroke="#d9c48a" stroke-width="2" /></g>
    <g v-else-if="id === 303"><path d="M16 22h32v28c0 3-2 5-5 5H21c-3 0-5-2-5-5Z" fill="#eda52a" /><path d="M14 13h36v9H14z" fill="#8a4b20" /><path d="M22 31h20v14H22z" fill="#fff4d8" /><path d="M32 34l5 3-5 4-5-4z" fill="#d98a1a" /></g>
    <g v-else><ellipse cx="32" cy="42" rx="27" ry="12" fill="#a9743f" /><path d="M12 40l16-10 4 12Z" fill="#f2c33c" /><circle cx="42" cy="36" r="8" fill="#fff7e2" /><circle cx="28" cy="46" r="3.5" fill="#6b3a7d" /><circle cx="35" cy="48" r="3.5" fill="#7d4892" /><circle cx="49" cy="45" r="3.5" fill="#6b3a7d" /></g>
  </svg>
</template>
