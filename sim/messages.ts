import type { Answer, Call, LiveEvent } from './city'

/** Pages and the city talk through this channel; the lock and the save have the same name. */
export const CHANNEL = 'kvartal-1' // change it when the messages or the save change

export type ToCity = { kind: 'call'; id: string; call: Call } | { kind: 'watch' }
export type FromCity = { kind: 'ready' } | { kind: 'answer'; id: string; answer: Answer } | { kind: 'event'; event: LiveEvent }
