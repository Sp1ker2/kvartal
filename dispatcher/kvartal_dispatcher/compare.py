"""Are the rules of the dispatcher better than "the nearest courier"?

Replays the same random rush hours with every rule: python -m kvartal_dispatcher.compare
"""

import random
from concurrent.futures import ProcessPoolExecutor
from dataclasses import replace
from statistics import mean, quantiles

import numpy as np

from .assign import Parcel, join, match, nearest, plan
from .city import City

RULES = ("nearest", "match", "join")


def replay(city: City, rule: str, seed: int, per_second: float, couriers: int = 24, rush: int = 60) -> list[float]:
    """Seconds from order to door for every order of one rush hour. Couriers act once a second, as in life."""
    rnd, roads = random.Random(seed), city.roads(frozenset())
    ride = roads.seconds
    orders = sorted(
        (t + rnd.random(), rnd.choice(list(city.shops.values())), rnd.choice(list(city.houses.values())))
        for t in range(rush)
        for _ in range(int(per_second) + (rnd.random() < per_second % 1))
    )
    created = [o[0] for o in orders]
    place = [rnd.choice(list(city.points)) for _ in range(couriers)]
    left = [0.0] * couriers  # seconds until the place
    bags: list[list[Parcel]] = [[] for _ in range(couriers)]
    ahead = [Parcel(i, shop, house) for i, (_, shop, house) in enumerate(orders)]
    took, now = [], 0
    while len(took) < len(orders):
        now += 1
        for c, bag in enumerate(bags):
            time = 1.0
            while bag and time >= left[c]:
                stop = plan(ride, place[c], bag)[0]
                time, left[c] = time - left[c], 0.0
                if stop.node == place[c]:  # one parcel a second is taken or given
                    i = next(i for i, p in enumerate(bag) if p.order == stop.order)
                    if stop.pickup:
                        bag[i] = replace(bag[i], pickup=None)
                    else:
                        took.append(now - created[stop.order])
                        del bag[i]
                    time = 0.0
                    break
                start, place[c] = place[c], roads.route(place[c], stop.node)[1]
                left[c] = float(ride[start, place[c]])
            left[c] = max(0.0, left[c] - time)
        seen = [p for p in ahead if created[p.order] <= now]
        free = [c for c, bag in enumerate(bags) if not bag]
        given = set()
        if seen and free:
            times = ride[np.ix_([place[c] for c in free], [p.pickup for p in seen])]
            pairs = nearest(times) if rule == "nearest" else match(times, np.array([now - created[p.order] for p in seen]))
            given = {seen[o].order for _, o in pairs}
            for c, o in pairs:
                bags[free[c]].append(seen[o])
        if rule == "join":
            rest = {p.order: p for p in seen if p.order not in given}
            for c, order in join(ride, {c: (place[c], bag) for c, bag in enumerate(bags)}, list(rest.values())):
                bags[c].append(rest[order])
                given.add(order)
        ahead = [p for p in ahead if p.order not in given]
    return took


def _all(job: tuple[str, float, int]) -> list[float]:
    rule, load, seeds = job
    city = City.load()
    return [s for seed in range(seeds) for s in replay(city, rule, seed, load)]


def main(seeds: int = 10) -> None:
    loads = (0.5, 1, 1.5, 2, 3)
    with ProcessPoolExecutor(4) as pool:
        result = dict(zip(jobs := [(r, load, seeds) for load in loads for r in RULES], pool.map(_all, jobs), strict=True))
    print("mean and p95, seconds from order to door")
    print("orders/s " + "".join(f"{r:>16}" for r in RULES) + "   join against match")
    for load in loads:
        rows = [result[r, load, seeds] for r in RULES]
        better = 1 - mean(rows[2]) / mean(rows[1])
        print(f"{load:8} " + "".join(f"{mean(r):9.1f} {quantiles(r, n=20)[-1]:6.1f}" for r in rows) + f"{better:21.0%}")


if __name__ == "__main__":
    main()
