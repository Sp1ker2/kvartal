"""Is matching everybody together better than "the nearest courier"?

Replays the same random rush hours with both rules: python -m kvartal_dispatcher.compare
"""

import random
from statistics import mean, quantiles

import numpy as np

from .assign import match, nearest
from .city import City


def replay(city: City, rule: str, seed: int, per_second: float, couriers: int = 24, rush: int = 60) -> list[float]:
    """Seconds from order to door for every order of one rush hour."""
    rnd, ride = random.Random(seed), city.roads(frozenset()).seconds
    orders = [
        (t + rnd.random(), rnd.choice(list(city.shops.values())), rnd.choice(list(city.houses.values())))
        for t in range(rush)
        for _ in range(int(per_second) + (rnd.random() < per_second % 1))
    ]
    free_at, place = np.zeros(couriers), np.array([rnd.choice(list(city.points)) for _ in range(couriers)])
    waiting, took, now = sorted(orders), [], 0
    while waiting:
        now += 1
        seen = [o for o in waiting if o[0] <= now]
        free = np.flatnonzero(free_at <= now)
        if not seen or not len(free):
            continue
        times = ride[np.ix_(place[free], [o[1] for o in seen])]
        pairs = match(times, np.array([now - o[0] for o in seen])) if rule == "match" else nearest(times)
        for c, o in pairs:
            created, shop, house = seen[o]
            free_at[free[c]] = done = now + ride[place[free[c]], shop] + ride[shop, house]
            place[free[c]] = house
            took.append(done - created)
        waiting = [o for o in waiting if o not in {seen[o] for _, o in pairs}]
    return took


if __name__ == "__main__":
    city = City.load()
    print("orders/s  nearest: mean  p95    match: mean  p95    mean is better by")
    for load in (0.5, 1, 1.5, 2, 3):
        result = {rule: [s for seed in range(20) for s in replay(city, rule, seed, load)] for rule in ("nearest", "match")}
        a, b = result["nearest"], result["match"]
        print(
            f"{load:8}  {mean(a):13.1f}  {quantiles(a, n=20)[-1]:4.1f}  {mean(b):11.1f}  {quantiles(b, n=20)[-1]:4.1f}  {1 - mean(b) / mean(a):18.0%}"
        )
