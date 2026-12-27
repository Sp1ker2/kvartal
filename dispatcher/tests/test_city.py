import random
from pathlib import Path

import numpy as np
import pytest

from kvartal_dispatcher.assign import match, nearest
from kvartal_dispatcher.city import City
from kvartal_dispatcher.life import Courier


@pytest.fixture(scope="session")
def city():
    import json

    return City(json.loads((Path(__file__).parents[2] / "city" / "city.json").read_text()))


BRIDGES = {65, 142, 218}


def ride_time(city, nodes, closed=frozenset()):
    times = {}
    for e in city.edges.values():
        if e.id not in closed:
            times[e.a, e.b] = times[e.b, e.a] = e.seconds
    return sum(times[pair] for pair in zip(nodes, nodes[1:], strict=False))  # KeyError: not a street


def test_routes_use_real_streets_and_match_the_matrix(city):
    roads, rnd = city.roads(frozenset()), random.Random(1)
    for _ in range(300):
        a, b = rnd.sample(sorted(city.points), 2)
        route = roads.route(a, b)
        assert (route[0], route[-1]) == (a, b)
        assert ride_time(city, route) == pytest.approx(roads.seconds[a, b])
        assert roads.seconds[a, b] == pytest.approx(roads.seconds[b, a])


def test_closed_bridge_is_avoided(city):
    west, east = 30, 44
    closed = frozenset({65})
    usual, detour = city.roads(frozenset()), city.roads(closed)
    ride_time(city, detour.route(west, east), closed)
    assert detour.seconds[west, east] > usual.seconds[west, east]
    assert city.roads(frozenset(BRIDGES)).route(west, east) is None


def test_match_beats_nearest():
    # Courier 0 is close to both orders, courier 1 only to the first one.
    ride = np.array([[1.0, 2.0], [2.0, 50.0]])
    assert match(ride, np.zeros(2)) == [(0, 1), (1, 0)]
    assert nearest(ride) == [(0, 0), (1, 1)]


def test_match_edge_cases():
    assert match(np.zeros((0, 3)), np.zeros(3)) == []
    assert match(np.array([[np.inf, 5.0]]), np.zeros(2)) == [(0, 1)]
    assert match(np.array([[np.inf]]), np.zeros(1)) == []


def test_old_far_order_is_not_starved():
    ride = np.array([[30.0, 1.0]])
    assert match(ride, np.array([10.0, 0.0])) == [(0, 1)]
    assert match(ride, np.array([90.0, 0.0])) == [(0, 0)]


def test_courier_rides_the_route_in_time(city):
    route = city.roads(frozenset()).route(0, 164)
    courier = Courier(city, 1, 0)
    courier.follow({"route": route})
    seconds = 0
    while not courier.ride(0.5):
        seconds += 0.5
        assert float(courier.x).is_integer() or float(courier.y).is_integer(), "left the street"
        assert seconds < 100
    assert (courier.x, courier.y) == city.points[164]
    assert seconds == pytest.approx(ride_time(city, route), abs=0.5)


def test_courier_changes_route_only_at_a_crossing(city):
    courier = Courier(city, 1, 0)
    courier.follow({"route": [0, 1, 2]})
    courier.ride(0.3)
    assert courier.node == 1 and 0 < courier.x < 1
    courier.follow(None)  # cancelled in the middle of a block
    assert not courier.ride(10)
    assert (courier.x, courier.y) == (1, 0)
