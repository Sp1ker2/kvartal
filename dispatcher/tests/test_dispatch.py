"""Against a real PostgreSQL: TEST_DATABASE_URL."""

import asyncio
import os
import uuid

import asyncpg
import pytest

from kvartal_dispatcher.dispatch import Dispatch, Stale, Unavailable
from tests.test_city import city  # noqa: F401

SERVER = os.environ.get("TEST_DATABASE_URL")
pytestmark = pytest.mark.skipif(not SERVER, reason="TEST_DATABASE_URL is not set")


class FakeOrders:
    """The rules of the orders service: picked up or cancelled, never both."""

    def __init__(self):
        self.status, self.down = {}, False

    async def report(self, order_id, action):
        if self.down:
            raise Unavailable
        moves = {"pickup": {"paid": "delivering"}, "deliver": {"delivering": "delivered"}}[action]
        now = self.status.get(order_id, "paid")
        if now not in moves and now not in {"pickup": ("delivering", "delivered"), "deliver": ("delivered",)}[action]:
            return None
        self.status[order_id] = moves.get(now, now)
        return self.status[order_id]


class World:
    def __init__(self, db, city):  # noqa: F811
        self.db, self.city, self.orders, self.now = db, city, FakeOrders(), 1000.0
        self.dispatch = self.replica()
        self.now += 60

    def replica(self):
        return Dispatch(self.db, self.city, self.orders, clock=lambda: self.now)

    async def order(self, version=2, status="paid", order_id=None, shop=1, address=10):
        order_id = order_id or uuid.uuid4()
        await self.dispatch.on_order(
            {"orderId": str(order_id), "version": version, "status": status, "shopId": shop, "address": address}
        )
        return order_id

    async def beat(self, courier=1, node=0):
        x, y = self.city.points[node]
        return await self.dispatch.heartbeat(courier, f"c{courier}", node, x, y)

    async def silence(self, courier):
        await self.db.execute("UPDATE couriers SET last_seen = now() - interval '1 minute' WHERE id = $1", courier)

    async def row(self, order_id):
        return await self.db.fetchrow("SELECT * FROM deliveries WHERE order_id = $1", order_id)


@pytest.fixture
def run(city):  # noqa: F811
    def run(scenario):
        async def main():
            name = f"test_{uuid.uuid4().hex}"
            admin = await asyncpg.connect(SERVER)
            await admin.execute(f"CREATE DATABASE {name}")
            try:
                async with asyncpg.create_pool(SERVER.rsplit("/", 1)[0] + "/" + name, min_size=1, max_size=10) as db:
                    await Dispatch.migrate(db)
                    await Dispatch.migrate(db)
                    await scenario(World(db, city))
            finally:
                await admin.execute(f"DROP DATABASE {name} WITH (FORCE)")
                await admin.close()

        asyncio.run(main())

    return run


def test_whole_delivery(run):
    async def scenario(w):
        assert await w.beat() is None
        order = await w.order()
        await w.dispatch.tick()
        task = await w.beat()
        assert task["action"] == "pickup" and task["route"][-1] == w.city.shops[1]
        await w.dispatch.pickup(order, 1, task["epoch"])
        task = await w.beat(node=w.city.shops[1])
        assert task["action"] == "deliver" and task["route"][-1] == w.city.houses[10]
        for _ in range(2):  # the answer was lost, the courier repeats
            await w.dispatch.deliver(order, 1, task["epoch"])
        assert w.orders.status[order] == "delivered"
        assert await w.beat() is None
        assert (await w.dispatch.stats())["delivered"] == 1

    run(scenario)


def test_events_repeated_and_out_of_order(run):
    async def scenario(w):
        order = await w.order(version=3, status="cancelling")
        await w.order(version=2, order_id=order)
        assert (await w.row(order))["state"] == "cancelled"
        other = await w.order()
        await w.beat()
        await w.dispatch.tick()
        await w.order(order_id=other)  # again: must not take the order from the courier
        assert (await w.row(other))["state"] == "assigned"
        await w.order(address=0)
        assert await w.db.fetchval("SELECT count(*) FROM deliveries") == 2

    run(scenario)


def test_lost_courier_with_parcel(run):
    async def scenario(w):
        await w.beat(1)
        order = await w.order()
        await w.dispatch.tick()
        old = (await w.beat(1))["epoch"]
        await w.dispatch.pickup(order, 1, old)
        await w.beat(1, node=50)
        await w.beat(2, node=164)
        await w.silence(1)
        await w.dispatch.tick()
        task = await w.beat(2, node=164)
        assert task["action"] == "pickup" and task["route"][-1] == 50, "takes the parcel where it was left"

        with pytest.raises(Stale):  # the first courier is back and does not know
            await w.dispatch.deliver(order, 1, old)
        assert await w.beat(1) is None
        await w.dispatch.pickup(order, 2, task["epoch"])
        await w.dispatch.deliver(order, 2, task["epoch"])
        row = await w.row(order)
        assert (row["state"], row["courier_id"], row["handovers"]) == ("delivered", 2, 1)

    run(scenario)


def test_old_request_of_the_same_courier(run):
    async def scenario(w):
        await w.beat(1)
        order = await w.order()
        await w.dispatch.tick()
        old = (await w.beat(1))["epoch"]
        await w.dispatch.pickup(order, 1, old)
        await w.silence(1)
        await w.dispatch.tick()
        await w.beat(1)  # back again, and gets the same order
        await w.dispatch.tick()
        new = (await w.beat(1))["epoch"]
        await w.dispatch.pickup(order, 1, new)
        with pytest.raises(Stale):  # "delivered", stuck in the network since the first time
            await w.dispatch.deliver(order, 1, old)
        assert w.orders.status[order] == "delivering"

    run(scenario)


def test_restart_does_not_lose_everybody(run):
    async def scenario(w):
        await w.beat()
        await w.order()
        await w.dispatch.tick()
        await w.silence(1)
        restarted = w.replica()
        await restarted.tick()
        assert not await w.db.fetchval("SELECT lost FROM couriers")
        w.now += 7
        await restarted.tick()
        assert await w.db.fetchval("SELECT lost FROM couriers")

    run(scenario)


def test_cancelled_while_courier_rides_to_the_shop(run):
    async def scenario(w):
        await w.beat()
        order = await w.order()
        await w.dispatch.tick()
        epoch = (await w.beat())["epoch"]
        w.orders.status[order] = "cancelling"  # the event is still on its way
        with pytest.raises(Stale):
            await w.dispatch.pickup(order, 1, epoch)
        assert (await w.row(order))["state"] == "cancelled"
        assert await w.beat() is None

    run(scenario)


def test_orders_service_is_down(run):
    async def scenario(w):
        await w.beat()
        order = await w.order()
        await w.dispatch.tick()
        epoch = (await w.beat())["epoch"]
        w.orders.down = True
        with pytest.raises(Unavailable):
            await w.dispatch.pickup(order, 1, epoch)
        w.orders.down = False
        await w.dispatch.pickup(order, 1, epoch)
        assert (await w.row(order))["state"] == "picked_up"

    run(scenario)


def test_two_dispatchers_and_many_orders(run):
    async def scenario(w):
        for courier in range(1, 9):
            await w.beat(courier, node=courier * 9)
        await asyncio.gather(*(w.order(shop=i % 3 + 1, address=i + 1) for i in range(30)))
        second = w.replica()
        await asyncio.gather(*(d.tick() for d in [w.dispatch, second] * 5))
        busy = await w.db.fetch("SELECT courier_id, count(*) AS n FROM deliveries WHERE state = 'assigned' GROUP BY 1")
        assert len(busy) == 8 and all(b["n"] == 1 for b in busy)

    run(scenario)


def test_closed_bridge_changes_the_route_under_way(run):
    async def scenario(w):
        await w.beat(node=30)
        order = await w.order(shop=2)
        await w.dispatch.tick()
        before = (await w.beat(node=30))["route"]
        crossing = next(e.id for e in w.city.edges.values() if e.id in (65, 142, 218) and e.a in before and e.b in before)
        await w.dispatch.close_road(crossing, 60)
        after = (await w.beat(node=30))["route"]
        edge = w.city.edges[crossing]
        assert after[-1] == before[-1] and not (edge.a in after and edge.b in after)
        snapshot = await w.dispatch.tick()
        assert snapshot["closed"] == [crossing] and snapshot["couriers"][0]["order"] == str(order)[:8]

    run(scenario)
