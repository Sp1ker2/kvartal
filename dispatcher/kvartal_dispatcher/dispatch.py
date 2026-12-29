"""The life of a delivery. All state is in the database, so any copy of the
dispatcher can stop at any moment and another one goes on.

    waiting -> assigned -> picked_up -> delivered
       ^          |            |
       +----------+------------+   the courier is lost

A courier may carry several orders. Each of them lives on its own: it has its
own epoch, and is cancelled or handed over without touching the others.
"""

import json
import logging
import time
from collections.abc import Awaitable, Callable
from pathlib import Path
from uuid import UUID

import asyncpg
import httpx
import numpy as np

from .assign import CAPACITY, UNREACHABLE, Parcel, Stop, join, match, plan
from .city import City, Roads

log = logging.getLogger("dispatcher")

LOST_AFTER = 6.0  # seconds without a signal
SCHEMA = (Path(__file__).parent / "schema.sql").read_text()


ACTIVE = """SELECT order_id, epoch, state, pickup_node, house_node, courier_id, slot
            FROM deliveries WHERE state IN ('assigned', 'picked_up')"""


class Stale(Exception):
    """The delivery is not this courier's any more."""


class Unavailable(Exception):
    """The orders service did not answer; the courier has to repeat."""


class Orders:
    """The orders service has the last word on whether an order may move on."""

    def __init__(self, http: httpx.AsyncClient):
        self.http = http

    async def report(self, order_id: UUID, action: str) -> str | None:
        """Returns the new status of the order, or None if it was refused."""
        try:
            response = await self.http.post(f"/api/orders/{order_id}/{action}")
        except httpx.HTTPError as error:
            raise Unavailable from error
        if response.status_code in (404, 409):
            return None
        if response.status_code != 200:
            raise Unavailable
        return response.json()["status"]


class Dispatch:
    def __init__(
        self,
        db: asyncpg.Pool,
        city: City,
        orders: Orders,
        publish: Callable[[bytes], Awaitable[None]] | None = None,
        clock: Callable[[], float] = time.monotonic,
    ):
        self.db, self.city, self.orders, self.publish, self.clock = db, city, orders, publish, clock
        self.started = clock()

    @staticmethod
    async def migrate(db: asyncpg.Pool) -> None:
        async with db.acquire() as conn, conn.transaction():
            await conn.execute("SELECT pg_advisory_xact_lock(4300)")
            await conn.execute(SCHEMA)

    # --- events of the orders service

    async def on_order(self, event: dict) -> None:
        """Safe to call twice and in the wrong order."""
        house = self.city.houses.get(event["address"])
        shop = self.city.shops.get(event["shopId"])
        state = {"paid": "waiting", "cancelling": "cancelled", "cancelled": "cancelled"}.get(event["status"])
        if house is None or shop is None or state is None:
            return  # self-pickup, or a step that does not concern couriers
        await self.db.execute(
            """INSERT INTO deliveries (order_id, order_version, state, pickup_node, house_node) VALUES ($1, $2, $3, $4, $5)
               ON CONFLICT (order_id) DO UPDATE SET order_version = excluded.order_version, state = excluded.state, courier_id = NULL
               WHERE deliveries.order_version < excluded.order_version AND deliveries.state IN ('waiting', 'assigned')""",
            UUID(event["orderId"]),
            event["version"],
            state,
            shop,
            house,
        )

    # --- couriers

    async def heartbeat(self, courier_id: int, name: str, node: int, x: float, y: float) -> dict | None:
        """Remembers where the courier is and answers what to do next."""
        async with self.db.acquire() as conn:
            await conn.execute(
                """INSERT INTO couriers (id, name, node, x, y) VALUES ($1, $2, $3, $4, $5)
                   ON CONFLICT (id) DO UPDATE SET name = $2, node = $3, x = $4, y = $5, last_seen = now(), lost = false""",
                courier_id,
                name,
                node,
                x,
                y,
            )
            rows = await conn.fetch(f"{ACTIVE} AND courier_id = $1 ORDER BY created_at, order_id", courier_id)
            if not rows:
                return None
            roads = await self._roads(conn)
        # The plan and the route are new every time, so a closed bridge is avoided at once.
        stop = plan(roads.seconds, node, [parcel(r) for r in rows])[0]
        return {
            "orderId": str(stop.order),
            "epoch": next(r["epoch"] for r in rows if r["order_id"] == stop.order),
            "action": "pickup" if stop.pickup else "deliver",
            "route": roads.route(node, stop.node) or [],
        }

    async def pickup(self, order_id: UUID, courier_id: int, epoch: int) -> None:
        await self._own(order_id, courier_id, epoch, "assigned", "picked_up")
        status = await self.orders.report(order_id, "pickup")
        if status is None:  # cancelled a moment ago
            await self._finish(order_id, epoch, "cancelled")
            raise Stale
        if status != "delivering":  # the previous courier did deliver it, but the answer was lost
            await self._finish(order_id, epoch, "delivered")
            raise Stale
        await self.db.execute(
            "UPDATE deliveries SET state = 'picked_up' WHERE order_id = $1 AND epoch = $2 AND state = 'assigned'", order_id, epoch
        )

    async def deliver(self, order_id: UUID, courier_id: int, epoch: int) -> None:
        await self._own(order_id, courier_id, epoch, "picked_up", "delivered")
        if await self.orders.report(order_id, "deliver") is None:
            raise Stale
        await self._finish(order_id, epoch, "delivered")

    async def _own(self, order_id: UUID, courier_id: int, epoch: int, *states: str) -> None:
        if not await self.db.fetchval(
            "SELECT true FROM deliveries WHERE order_id = $1 AND courier_id = $2 AND epoch = $3 AND state = ANY($4)",
            order_id,
            courier_id,
            epoch,
            states,
        ):
            raise Stale

    async def _finish(self, order_id: UUID, epoch: int, state: str) -> None:
        await self.db.execute(
            """UPDATE deliveries SET state = $3, delivered_at = CASE WHEN $3 = 'delivered' THEN now() END
               WHERE order_id = $1 AND epoch = $2 AND state IN ('assigned', 'picked_up')""",
            order_id,
            epoch,
            state,
        )

    # --- once a second

    async def tick(self) -> dict | None:
        """One round of work. Only one copy of the dispatcher does it at a time."""
        async with self.db.acquire() as conn, conn.transaction():
            if not await conn.fetchval("SELECT pg_try_advisory_xact_lock(4301)"):
                return None
            # After a restart nobody has reported yet, which does not mean that
            # everybody is lost: give them time to come back.
            if self.clock() - self.started > LOST_AFTER:
                await self._take_from_lost(conn)
            await conn.execute("DELETE FROM closed_roads WHERE until < now()")
            await self._assign(conn)
            state = await self._snapshot(conn)
        if self.publish:
            await self.publish(json.dumps(state, separators=(",", ":"), ensure_ascii=False).encode())
        return state

    async def _take_from_lost(self, conn: asyncpg.Connection) -> None:
        await conn.execute(
            "UPDATE couriers SET lost = true WHERE NOT lost AND last_seen < now() - make_interval(secs => $1)", LOST_AFTER
        )
        # A parcel already picked up waits where its courier was last seen.
        taken = await conn.fetch(
            """UPDATE deliveries d SET state = 'waiting', courier_id = NULL, epoch = epoch + 1, handovers = handovers + 1,
                      pickup_node = CASE d.state WHEN 'picked_up' THEN c.node ELSE d.pickup_node END
               FROM couriers c WHERE c.id = d.courier_id AND c.lost AND d.state IN ('assigned', 'picked_up')
               RETURNING d.order_id, c.id"""
        )
        for row in taken:
            log.warning("courier %s is lost, order %s goes to another one", row["id"], row["order_id"])

    async def _assign(self, conn: asyncpg.Connection) -> None:
        waiting = await conn.fetch(
            """SELECT order_id, pickup_node, house_node, extract(epoch FROM now() - created_at)::float AS age
               FROM deliveries WHERE state = 'waiting' ORDER BY created_at, order_id LIMIT 300 FOR UPDATE"""
        )
        couriers = await conn.fetch(
            "SELECT id, node FROM couriers WHERE NOT lost AND last_seen > now() - make_interval(secs => $1) ORDER BY id",
            LOST_AFTER,
        )
        if not couriers or not waiting:
            return
        bags = await self._bags(conn)
        roads = await self._roads(conn)
        free = [c for c in couriers if c["id"] not in bags]
        ride = roads.seconds[np.ix_([c["node"] for c in free], [w["pickup_node"] for w in waiting])]
        busy = {c["id"]: (c["node"], [parcel(r) for r in bags.get(c["id"], [])]) for c in couriers}
        slots = {c["id"]: set(range(1, CAPACITY + 1)) - {r["slot"] for r in bags.get(c["id"], [])} for c in couriers}
        parcels = [Parcel(w["order_id"], w["pickup_node"], w["house_node"]) for w in waiting]
        changes, given = [], set()
        for c, o in match(ride, np.array([w["age"] for w in waiting])):
            courier, p = free[c]["id"], parcels[o]
            busy[courier][1].append(p)
            given.add(p.order)
            changes.append((p.order, courier, slots[courier].pop(), False))

        # Nobody is free for the rest: maybe somebody rides the same way.
        for courier, order in join(roads.seconds, busy, [p for p in parcels if p.order not in given]):
            changes.append((order, courier, slots[courier].pop(), True))
        await conn.executemany(
            "UPDATE deliveries SET state = 'assigned', courier_id = $2, slot = $3, joined = $4, epoch = epoch + 1 WHERE order_id = $1",
            changes,
        )

    @staticmethod
    async def _bags(conn: asyncpg.Connection) -> dict[int, list[asyncpg.Record]]:
        bags: dict[int, list[asyncpg.Record]] = {}
        for row in await conn.fetch(f"{ACTIVE} ORDER BY created_at, order_id"):
            bags.setdefault(row["courier_id"], []).append(row)
        return bags

    async def _roads(self, conn: asyncpg.Connection):
        rows = await conn.fetch("SELECT edge_id FROM closed_roads WHERE until > now()")
        return self.city.roads(frozenset(r["edge_id"] for r in rows))

    async def _snapshot(self, conn: asyncpg.Connection) -> dict:
        """What the maps show. It is public, so orders are cut to a short tag."""
        roads = await self._roads(conn)
        bags = await self._bags(conn)
        couriers = []
        for c in await conn.fetch("SELECT id, name, node, x, y, lost FROM couriers ORDER BY id"):
            courier = {"id": c["id"], "name": c["name"], "x": round(c["x"], 3), "y": round(c["y"], 3)}
            stops = [] if c["lost"] else plan(roads.seconds, c["node"], [parcel(r) for r in bags.get(c["id"], [])])
            if stops:
                courier |= {"state": "to_parcel" if stops[0].pickup else "to_customer"} | way(roads, c["node"], stops)
            else:
                courier["state"] = "lost" if c["lost"] else "free"
            couriers.append(courier)
        waiting = await conn.fetch(
            "SELECT order_id, pickup_node, handovers FROM deliveries WHERE state = 'waiting' ORDER BY created_at LIMIT 300"
        )
        closed = await conn.fetch("SELECT edge_id FROM closed_roads WHERE until > now() ORDER BY 1")
        return {
            "couriers": couriers,
            "closed": [r["edge_id"] for r in closed],
            "waiting": [{"order": tag(w["order_id"]), "node": w["pickup_node"], "handovers": w["handovers"]} for w in waiting],
        }

    # --- control panel

    async def close_road(self, edge_id: int, seconds: int) -> None:
        await self.db.execute(
            """INSERT INTO closed_roads VALUES ($1, now() + make_interval(secs => $2))
               ON CONFLICT (edge_id) DO UPDATE SET until = excluded.until""",
            edge_id,
            seconds,
        )

    async def stats(self) -> dict:
        row = await self.db.fetchrow(
            """SELECT (SELECT count(*) FROM deliveries WHERE state = 'waiting') AS waiting,
                      (SELECT count(*) FROM deliveries WHERE state IN ('assigned', 'picked_up')) AS active,
                      (SELECT count(*) FROM couriers WHERE NOT lost) AS couriers,
                      (SELECT count(*) FROM couriers WHERE lost) AS lost, r.*
               FROM (SELECT count(*) AS delivered, coalesce(sum(handovers), 0)::int AS handovers,
                            count(*) FILTER (WHERE joined) AS joined,
                            coalesce(percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM delivered_at - created_at)), 0)::float AS median_seconds,
                            coalesce(percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM delivered_at - created_at)), 0)::float AS p95_seconds
                     FROM deliveries WHERE state = 'delivered' AND delivered_at > now() - interval '10 minutes') r"""
        )
        return {
            "waiting": row["waiting"],
            "active": row["active"],
            "couriers": row["couriers"],
            "lost": row["lost"],
            "delivered": row["delivered"],
            "handovers": row["handovers"],
            "joined": row["joined"],
            "medianSeconds": round(row["median_seconds"], 1),
            "p95Seconds": round(row["p95_seconds"], 1),
        }


def tag(order_id: UUID) -> str:
    return str(order_id)[:8]


def parcel(row: asyncpg.Record) -> Parcel:
    return Parcel(row["order_id"], row["pickup_node"] if row["state"] == "assigned" else None, row["house_node"])


def way(roads: Roads, node: int, stops: list[Stop]) -> dict:
    """The whole way through all stops, and for every order the part of it before its door."""
    route, orders, doors, picked = [node], [], 0, {s.order for s in stops} - {s.order for s in stops if s.pickup}
    for stop in stops:
        route += (roads.route(route[-1], stop.node) or [])[1:]
        if not stop.pickup:
            eta = round(stop.at) if stop.at < UNREACHABLE else None
            orders.append(
                {"order": tag(stop.order), "picked": stop.order in picked, "eta": eta, "before": doors, "until": len(route)}
            )
            doors += 1
    return {"route": route, "orders": orders}
