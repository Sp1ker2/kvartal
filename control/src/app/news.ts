import type { City, Courier, Snapshot } from '@scene/types';

export interface News {
  text: string;
  kind: 'bad' | 'good' | 'plain';
}

const ordersOf = (c?: Courier) => (c?.orders ?? []).map((o) => o.order);

/** What happened in the city between two reports, in words. */
export function newsBetween(before: Snapshot, after: Snapshot, city: City): News[] {
  const news: News[] = [];
  const was = new Map(before.couriers.map((c) => [c.id, c]));
  const handovers = new Map(before.waiting.map((w) => [w.order, w.handovers]));

  for (const c of after.couriers) {
    const old = was.get(c.id);
    if (!old) continue;
    if (c.state === 'lost' && old.state !== 'lost') {
      const had = ordersOf(old);
      const what = had.length > 1 ? `, при себе заказы ${had.join(', ')}` : had.length ? `, при себе заказ ${had[0]}` : '';
      news.push({ text: `${c.name} не отвечает${what}`, kind: 'bad' });
    }
    if (c.state !== 'lost' && old.state === 'lost') news.push({ text: `${c.name} снова на связи`, kind: 'good' });
  }
  // A lost order may get a new courier within the same second, so look in both places.
  const lostOrders = new Set(after.couriers.filter((c) => c.state === 'lost').flatMap((c) => ordersOf(was.get(c.id))));
  for (const c of after.couriers) {
    const had = ordersOf(was.get(c.id));
    for (const order of ordersOf(c).filter((o) => !had.includes(o))) {
      if (lostOrders.has(order) || handovers.get(order)) news.push({ text: `Заказ ${order} передан другому курьеру: ${c.name}`, kind: 'good' });
    }
  }
  const name = (id: number) => city.edges.find((e) => e.id === id)?.bridge ?? 'Улица';
  for (const id of after.closed) if (!before.closed.includes(id)) news.push({ text: `${name(id)} закрыт, курьеры едут в объезд`, kind: 'bad' });
  for (const id of before.closed) if (!after.closed.includes(id)) news.push({ text: `${name(id)} снова открыт`, kind: 'good' });
  return news;
}
