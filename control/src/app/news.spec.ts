import type { City, Courier, Snapshot } from '@scene/types';
import { newsBetween } from './news';

const city = { edges: [{ id: 5, bridge: 'Старий міст' }] } as unknown as City;
const courier = (id: number, state: Courier['state'], ...orders: string[]): Courier => ({
  id, name: `К${id}`, x: 0, y: 0, state, orders: orders.map((order, before) => ({ order, picked: true, eta: 5, before, until: 1 })),
});
const at = (couriers: Courier[], rest: Partial<Snapshot> = {}): Snapshot => ({ couriers, closed: [], waiting: [], ...rest });
const texts = (a: Snapshot, b: Snapshot) => newsBetween(a, b, city).map((n) => n.text);

describe('newsBetween', () => {
  it('is silent when nothing special happens', () => {
    expect(texts(at([courier(1, 'free')]), at([courier(1, 'to_parcel', 'a')]))).toEqual([]);
  });
  it('tells about a lost courier and the handover in the same second', () => {
    const news = texts(at([courier(1, 'to_customer', 'a'), courier(2, 'free')]), at([courier(1, 'lost'), courier(2, 'to_parcel', 'a')]));
    expect(news).toEqual(['К1 не відповідає, при собі замовлення a', 'Замовлення a передано іншому кур’єру: К2']);
  });
  it('names every order of a lost courier, also when they go to different people', () => {
    const news = texts(
      at([courier(1, 'to_customer', 'a', 'b'), courier(2, 'to_customer', 'c'), courier(3, 'free')]),
      at([courier(1, 'lost'), courier(2, 'to_customer', 'c', 'a'), courier(3, 'to_parcel', 'b')]),
    );
    expect(news).toEqual(['К1 не відповідає, при собі замовлення a, b', 'Замовлення a передано іншому кур’єру: К2', 'Замовлення b передано іншому кур’єру: К3']);
  });
  it('tells about a handover that had to wait', () => {
    const before = at([courier(2, 'free')], { waiting: [{ order: 'a', node: 1, handovers: 1 }] });
    expect(texts(before, at([courier(2, 'to_parcel', 'a')]))).toEqual(['Замовлення a передано іншому кур’єру: К2']);
  });
  it('tells about bridges and returns', () => {
    expect(texts(at([courier(1, 'lost')], { closed: [5] }), at([courier(1, 'free')]))).toEqual(['К1 знову на зв’язку', 'Старий міст знову відкрито']);
  });
});
