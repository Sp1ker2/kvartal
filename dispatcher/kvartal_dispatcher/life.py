"""The life of the city: couriers with phones and customers who buy.

It is not a part of the dispatcher. It talks to the services over HTTP, just as
real phones would, and knows nothing about their databases.
"""

import asyncio
import logging
import os
import random
import time
import uuid
from contextlib import asynccontextmanager

import httpx
import nats
from fastapi import FastAPI
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from .city import City

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
logging.getLogger("httpx").setLevel(logging.WARNING)
log = logging.getLogger("life")

NAMES = [
    "Оленка",
    "Богдан",
    "Віра",
    "Гліб",
    "Дарина",
    "Остап",
    "Женя",
    "Зоряна",
    "Ігор",
    "Катря",
    "Левко",
    "Марічка",
    "Назар",
    "Оля",
    "Павло",
    "Роксолана",
    "Сашко",
    "Тарас",
    "Уляна",
    "Федір",
    "Еля",
    "Юрко",
    "Яна",
    "Артем",
]


class Courier:
    """A rider on the street graph. Moves only along streets."""

    def __init__(self, city: City, courier_id: int, node: int):
        self.id, self.name = courier_id, NAMES[courier_id - 1]
        self.city, self.node = city, node  # node: where we are or what we are riding to
        self.x, self.y = city.points[node]
        self.left = 0.0  # seconds until node
        self.origin = node
        self.task: dict | None = None
        self.broken_until = 0.0
        self.seconds = {(a, b): e.seconds for e in city.edges.values() for a, b in ((e.a, e.b), (e.b, e.a))}

    def follow(self, task: dict | None) -> None:
        self.task = task

    def ride(self, dt: float) -> bool:
        """Rides for dt seconds. True when the goal is reached."""
        route = self.task["route"] if self.task else []
        while True:
            if self.left > dt:
                self.left -= dt
                break
            dt -= self.left
            self.left = 0
            if self.node not in route or route[-1] == self.node:
                break  # nothing to do, or arrived
            self.origin, self.node = self.node, route[route.index(self.node) + 1]
            self.left = self.seconds[self.origin, self.node]
        self._place()
        return self.left == 0 and bool(route) and route[-1] == self.node

    def _place(self) -> None:
        (ax, ay), (bx, by) = self.city.points[self.origin], self.city.points[self.node]
        done = 1.0 if self.left == 0 else 1 - self.left / self.seconds[self.origin, self.node]
        self.x, self.y = ax + (bx - ax) * done, ay + (by - ay) * done

    @property
    def broken(self) -> bool:
        return time.monotonic() < self.broken_until


class Life:
    def __init__(self, city: City, dispatcher: httpx.AsyncClient, orders: httpx.AsyncClient, payments: httpx.AsyncClient):
        self.city, self.dispatcher, self.orders, self.payments = city, dispatcher, orders, payments
        nodes = random.Random(5).sample(sorted(city.points), len(NAMES))
        self.couriers = [Courier(city, i, node) for i, node in enumerate(nodes, 1)]
        self.customers = [uuid.uuid4() for _ in range(60)]
        self.rush_until = 0.0
        self.watched_until = 0.0

    async def run_courier(self, courier: Courier) -> None:
        await asyncio.sleep(random.random())  # phones do not report all at the same moment
        last = time.monotonic()
        while True:
            now = time.monotonic()
            dt, last = min(now - last, 3), now
            if not courier.broken:
                try:
                    if courier.ride(dt):
                        await self.arrive(courier)
                    answer = await self.dispatcher.post(
                        f"/couriers/{courier.id}/heartbeat",
                        json={"name": courier.name, "node": courier.node, "x": courier.x, "y": courier.y},
                    )
                    answer.raise_for_status()
                    courier.follow(answer.json()["task"])
                except httpx.HTTPError:
                    pass  # no connection: keep riding by the last known route and try again
            await asyncio.sleep(max(0.0, last + 1 - time.monotonic()))

    async def arrive(self, courier: Courier) -> None:
        task = courier.task
        answer = await self.dispatcher.post(
            f"/deliveries/{task['orderId']}/{task['action']}", json={"courierId": courier.id, "epoch": task["epoch"]}
        )
        if answer.status_code == 409:
            log.info("courier %s came too late, the order belongs to somebody else", courier.id)
            courier.follow(None)

    async def run_customers(self) -> None:
        """Buys only while somebody is looking at the city, to not fill the disk."""
        while True:
            now = time.monotonic()
            pace = 0.35 if now < self.rush_until else 2.8 if now < self.watched_until else None
            if pace:
                task = asyncio.create_task(self.buy())
                task.add_done_callback(lambda t: t.cancelled() or t.exception())
            await asyncio.sleep(random.expovariate(1 / pace) if pace else 1)

    async def buy(self) -> None:
        customer, key = str(random.choice(self.customers)), str(uuid.uuid4())
        shop = random.choice(sorted(self.city.shops))
        goods = (await self.orders.get(f"/api/shops/{shop}/products")).json()
        goods = random.sample([g for g in goods if g["available"] > 3], k=random.randint(1, 3))
        amount = 1_000 if random.random() < 0.03 else 1_000_000  # now and then a card has no money
        await self.payments.post(f"/customers/{customer}/topup", json={"reference": key, "amount": amount})
        order = await self.orders.post(
            "/api/orders",
            headers={"Idempotency-Key": key},
            json={
                "customerId": customer,
                "shopId": shop,
                "address": random.choice(list(self.city.houses)),
                "items": [{"productId": g["id"], "quantity": random.randint(1, 2)} for g in goods],
            },
        )
        if order.status_code == 201 and random.random() < 0.05:
            await asyncio.sleep(random.uniform(0.5, 6))
            await self.orders.post(f"/api/orders/{order.json()['id']}/cancel")

    async def run_supplier(self) -> None:
        while True:
            try:
                await self.orders.post("/api/restock")
            except httpx.HTTPError as error:
                log.warning("supplier could not deliver: %r", error)
            await asyncio.sleep(60)

    def break_courier(self, courier_id: int | None, seconds: float) -> Courier | None:
        """Switches a phone off. By default somebody who carries a parcel."""
        working = [c for c in self.couriers if not c.broken]
        if courier_id is not None:
            working = [c for c in working if c.id == courier_id]
        busy = [c for c in working if c.task]
        loaded = [c for c in busy if c.task["action"] == "deliver"]
        far = [c for c in loaded if len(c.task["route"]) > 3]  # will not be at the door in a moment
        chosen = random.choice(far or loaded or busy or working or [None])
        if chosen:
            chosen.broken_until = time.monotonic() + seconds
        return chosen


@asynccontextmanager
async def lifespan(app: FastAPI):
    def client(name: str, default: str) -> httpx.AsyncClient:
        return httpx.AsyncClient(base_url=os.environ.get(name, default), timeout=5)

    async with (
        client("DISPATCHER_URL", "http://dispatcher:8002") as dispatcher,
        client("ORDERS_URL", "http://orders:8000") as orders,
        client("PAYMENTS_URL", "http://payments:8001") as payments,
    ):
        app.state.life = life = Life(City.load(), dispatcher, orders, payments)
        bus = await nats.connect(os.environ.get("NATS_URL", "nats://nats:4222"), max_reconnect_attempts=-1)

        async def watched(_):
            life.watched_until = time.monotonic() + 30

        await bus.subscribe("city.watched", cb=watched)
        jobs = [
            asyncio.create_task(job) for job in (*map(life.run_courier, life.couriers), life.run_customers(), life.run_supplier())
        ]
        yield
        for job in jobs:
            job.cancel()
        await asyncio.gather(*jobs, return_exceptions=True)
        await bus.drain()


app = FastAPI(title="Kvartal life", lifespan=lifespan)


class Rush(BaseModel):
    seconds: int = Field(30, ge=0, le=60)


class Break(BaseModel):
    courierId: int | None = None
    seconds: int = Field(25, ge=0, le=60)


@app.post("/rush", status_code=204)
async def rush(body: Rush):
    app.state.life.rush_until = time.monotonic() + body.seconds


@app.post("/break")
async def break_courier(body: Break):
    courier = app.state.life.break_courier(body.courierId, body.seconds)
    if courier is None:
        return JSONResponse({"error": {"code": "nobody", "message": "nobody to stop"}}, 409)
    return {"courierId": courier.id, "name": courier.name}


@app.get("/healthz")
async def health():
    return {"ok": True}
