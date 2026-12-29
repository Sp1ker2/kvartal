import random
from pathlib import Path

import numpy as np
import pytest

from kvartal_dispatcher.assign import CAPACITY, MAX_DELAY, UNREACHABLE, Parcel, join, match, nearest, plan
from kvartal_dispatcher.city import City
from kvartal_dispatcher.compare import replay
from kvartal_dispatcher.life import Courier, Life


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


def table(*points):
    """Ride times along one straight street."""
    return np.abs(np.subtract.outer(points, points)).astype(float)


def test_plan_takes_everything_and_visits_the_nearest_door_first():
    ride = table(0, 10, 12, 30)  # courier, shop, house, far house
    stops = plan(ride, 0, [Parcel("far", 1, 3), Parcel("near", 1, 2)])
    assert [(s.order, s.pickup, s.at) for s in stops[2:]] == [("near", False, 12), ("far", False, 30)]
    assert {s.order for s in stops[:2]} == {"far", "near"} and all(s.pickup and s.at == 10 for s in stops[:2])
    assert plan(ride, 0, []) == []


def test_plan_goes_around_a_house_that_is_cut_off():
    ride = table(0, 5, 9)
    ride[:, 1] = np.inf
    stops = plan(ride, 0, [Parcel("cut", None, 1), Parcel("open", None, 2)])
    assert [s.order for s in stops] == ["open", "cut"] and stops[0].at == 9 and stops[1].at >= UNREACHABLE


def test_join_only_on_the_way():
    ride = table(0, 10, 30, 33, -20)  # courier, shop, house, its neighbour, the other side
    busy = {7: (0, [Parcel("a", 1, 2)])}
    assert join(ride, busy, [Parcel("b", 1, 3)]) == [(7, "b")]
    assert join(ride, busy, [Parcel("b", 1, 4)]) == [], "the other side is not on the way"
    assert join(ride, {7: (0, [])}, [Parcel("b", 1, 3)]) == [], "free couriers are for match()"
    far = {7: (2, [Parcel("a", None, 3)])}
    assert join(ride, far, [Parcel("b", 1, 2)]) == [], "will be free before coming back to the shop"


def test_join_keeps_promises(city):
    ride, rnd = city.roads(frozenset()).seconds, random.Random(2)
    shops, houses, nodes = list(city.shops.values()), list(city.houses.values()), list(city.points)
    joined = 0
    for _ in range(40):
        busy = {
            c: (
                rnd.choice(nodes),
                [Parcel((c, i), rnd.choice([None, rnd.choice(shops)]), rnd.choice(houses)) for i in range(1 + c % 3)],
            )
            for c in range(9)
        }
        waiting = [Parcel(i, rnd.choice(shops), rnd.choice(houses)) for i in range(15)]
        bags = {c: list(bag) for c, (_, bag) in busy.items()}
        for c, order in join(ride, busy, waiting):
            bags[c].append(waiting[order])
            joined += 1
        for c, (node, before) in busy.items():
            assert len(bags[c]) <= CAPACITY
            promised = {s.order: s.at for s in plan(ride, node, before) if not s.pickup}
            now = {s.order: s.at for s in plan(ride, node, bags[c]) if not s.pickup}
            assert all(now[o] <= at + MAX_DELAY for o, at in promised.items())
    assert joined > 40


def test_joining_helps_in_a_rush_and_changes_nothing_in_quiet_time(city):
    def average(rule, load):
        took = [s for seed in range(4) for s in replay(city, rule, seed, load)]
        return sum(took) / len(took)

    assert average("join", 3) < 0.7 * average("match", 3)
    assert average("join", 0.5) == average("match", 0.5)


def test_the_courier_who_gets_lost_carries_something(city):
    life = Life(city, None, None, None)
    for courier in life.couriers[:20]:
        courier.follow({"action": "pickup", "route": [1, 2, 3, 4, 5]})
    life.couriers[7].follow({"action": "deliver", "route": [1, 2]})
    assert life.break_courier(None, 5) is life.couriers[7]
