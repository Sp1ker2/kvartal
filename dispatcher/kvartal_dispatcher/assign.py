"""Who takes which order.

Giving each order to the nearest courier looks right but wastes time: the first
order may take the only courier who is close to the second one. Here all free
couriers and all waiting orders are matched together.
"""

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
