import type { City, Snapshot } from '@scene/types';

export interface News {
  text: string;
  kind: 'bad' | 'good' | 'plain';
}

/** What happened in the city between two reports, in words. */
export function newsBetween(before: Snapshot, after: Snapshot, city: City): News[] {
  const news: News[] = [];
  const was = new Map(before.couriers.map((c) => [c.id, c]));
  const handovers = new Map(before.waiting.map((w) => [w.order, w.handovers]));

  for (const c of after.couriers) {
    const old = was.get(c.id);
    if (!old) continue;
    if (c.state === 'lost' && old.state !== 'lost') {
      news.push({ text: old.order ? `${c.name} не отвечает, при себе заказ ${old.order}` : `${c.name} не отвечает`, kind: 'bad' });
    }
    if (c.state !== 'lost' && old.state === 'lost') news.push({ text: `${c.name} снова на связи`, kind: 'good' });
  }
  // A lost order may get a new courier within the same second, so look in both places.
  const lostOrders = new Set(after.couriers.filter((c) => c.state === 'lost').map((c) => was.get(c.id)?.order));
  for (const c of after.couriers) {
    const old = was.get(c.id);
    if (!c.order || old?.order === c.order) continue;
    if (lostOrders.has(c.order) || handovers.get(c.order)) news.push({ text: `Заказ ${c.order} передан другому курьеру: ${c.name}`, kind: 'good' });
  }
  const name = (id: number) => city.edges.find((e) => e.id === id)?.bridge ?? 'Улица';
  for (const id of after.closed) if (!before.closed.includes(id)) news.push({ text: `${name(id)} закрыт, курьеры едут в объезд`, kind: 'bad' });
  for (const id of before.closed) if (!after.closed.includes(id)) news.push({ text: `${name(id)} снова открыт`, kind: 'good' });
  return news;
}
