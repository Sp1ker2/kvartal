"""Who takes which order.

Giving each order to the nearest courier looks right but wastes time: the first
order may take the only courier who is close to the second one. Here all free
couriers and all waiting orders are matched together. An order for which nobody
is free may join a courier who is already on the way, see join().
"""

from collections.abc import Hashable
from dataclasses import dataclass, replace

import numpy as np
from scipy.optimize import linear_sum_assignment

# A second of waiting outweighs this many seconds of riding. Without it, a far
# order could wait forever while closer ones keep coming.
WAITING_WEIGHT = 0.5
UNREACHABLE = 1e6


def match(ride: np.ndarray, waited: np.ndarray) -> list[tuple[int, int]]:
    """Pairs (courier, order) with the smallest total cost.

    ride[courier, order] is the time to the parcel, waited[order] is its age.
    """
    if ride.size == 0:
        return []
    cost = np.where(np.isfinite(ride), ride - WAITING_WEIGHT * waited, UNREACHABLE)
    return [(int(c), int(o)) for c, o in zip(*linear_sum_assignment(cost), strict=True) if np.isfinite(ride[c, o])]


def nearest(ride: np.ndarray) -> list[tuple[int, int]]:
    """The simple way, kept for comparison: orders in turn, nearest courier each."""
    free, pairs = set(range(ride.shape[0])), []
    for order in range(ride.shape[1]):
        reachable = [c for c in free if np.isfinite(ride[c, order])]
        if reachable:
            courier = min(reachable, key=lambda c: ride[c, order])
            free.remove(courier)
            pairs.append((courier, order))
    return pairs


CAPACITY = 3  # parcels in one bag
MAX_DELAY = 8.0  # seconds that a customer may lose because of somebody else's parcel
MAX_DETOUR = 0.7  # of what a separate ride from the shop to the house would take


@dataclass(frozen=True)
class Parcel:
    order: Hashable
    pickup: int | None  # None: already in the bag
    house: int


@dataclass(frozen=True)
class Stop:
    order: Hashable
    node: int
    pickup: bool
    at: float  # seconds from now


def plan(ride: np.ndarray, node: int, bag: list[Parcel]) -> list[Stop]:
    """The order of stops in which customers wait the least in total.

    There are at most three parcels, so all the ways are tried. A place that is
    cut off by closed streets goes to the end instead of stopping the others.
    """
    best, answer = np.inf, []

    def go(node: int, now: float, left: list[Parcel], waited: float, stops: list[Stop]) -> None:
        nonlocal best, answer
        if not left:
            if waited < best:
                best, answer = waited, stops
            return
        # Everybody who is still waiting waits at least until now.
        if waited + now * len(left) >= best:
            return
        for i, p in enumerate(left):
            goal = p.house if p.pickup is None else p.pickup
            at = now + min(float(ride[node, goal]), UNREACHABLE)
            here = goal if np.isfinite(ride[node, goal]) else node
            stop = Stop(p.order, goal, p.pickup is not None, at)
            if stop.pickup:
                go(here, at, [*left[:i], replace(p, pickup=None), *left[i + 1 :]], waited, [*stops, stop])
            else:
                go(here, at, left[:i] + left[i + 1 :], waited + at, [*stops, stop])

    go(node, 0.0, bag, 0.0, [])
    return answer


def join(ride: np.ndarray, couriers: dict[int, tuple[int, list[Parcel]]], waiting: list[Parcel]) -> list[tuple[int, Hashable]]:
    """Pairs (courier, order) for orders that are on the way of somebody busy.

    couriers[id] is where the courier is and what is in the bag; waiting goes
    from the oldest order. A customer who is already promised a courier loses at
    most MAX_DELAY in one call, even if several parcels are added in it.
    """
    couriers = {c: (node, list(bag)) for c, (node, bag) in couriers.items() if 0 < len(bag) < CAPACITY}
    promised = {c: _arrivals(plan(ride, node, bag)) for c, (node, bag) in couriers.items()}
    last = {c: max(at.values()) for c, at in promised.items()}  # when the courier becomes free
    pairs = []
    for p in waiting:
        best, chosen = MAX_DETOUR * float(ride[p.pickup, p.house]), None
        if not np.isfinite(best):
            continue
        for c, (node, bag) in couriers.items():
            if len(bag) == CAPACITY or ride[node, p.pickup] > last[c]:
                continue  # full, or will be free before reaching the parcel
            after = _arrivals(plan(ride, node, [*bag, p]))
            detour = max(after.values()) - last[c]
            if detour < best and all(after[o] <= at + MAX_DELAY for o, at in promised[c].items()):
                best, chosen = detour, c
        if chosen is not None:
            node, bag = couriers[chosen]
            bag.append(p)
            last[chosen] = max(_arrivals(plan(ride, node, bag)).values())
            pairs.append((chosen, p.order))
    return pairs


def _arrivals(stops: list[Stop]) -> dict[Hashable, float]:
    return {s.order: s.at for s in stops if not s.pickup}
