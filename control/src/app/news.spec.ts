import type { City, Courier, Snapshot } from '@scene/types';
import { newsBetween } from './news';

const city = { edges: [{ id: 5, bridge: 'Старый мост' }] } as unknown as City;
const courier = (id: number, state: Courier['state'], order?: string): Courier => ({ id, name: `К${id}`, x: 0, y: 0, state, order });
const at = (couriers: Courier[], rest: Partial<Snapshot> = {}): Snapshot => ({ couriers, closed: [], waiting: [], ...rest });
const texts = (a: Snapshot, b: Snapshot) => newsBetween(a, b, city).map((n) => n.text);

describe('newsBetween', () => {
  it('is silent when nothing special happens', () => {
    expect(texts(at([courier(1, 'free')]), at([courier(1, 'to_parcel', 'a')]))).toEqual([]);
  });
  it('tells about a lost courier and the handover in the same second', () => {
    const news = texts(at([courier(1, 'to_customer', 'a'), courier(2, 'free')]), at([courier(1, 'lost'), courier(2, 'to_parcel', 'a')]));
    expect(news).toEqual(['К1 не отвечает, при себе заказ a', 'Заказ a передан другому курьеру: К2']);
  });
  it('tells about a handover that had to wait', () => {
    const before = at([courier(2, 'free')], { waiting: [{ order: 'a', node: 1, handovers: 1 }] });
    expect(texts(before, at([courier(2, 'to_parcel', 'a')]))).toEqual(['Заказ a передан другому курьеру: К2']);
  });
  it('tells about bridges and returns', () => {
    expect(texts(at([courier(1, 'lost')], { closed: [5] }), at([courier(1, 'free')]))).toEqual(['К1 снова на связи', 'Старый мост снова открыт']);
  });
});
