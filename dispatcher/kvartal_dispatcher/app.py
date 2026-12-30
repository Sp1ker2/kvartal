"""HTTP and NATS around the dispatcher. Internal: reachable only by other services."""

import asyncio
import json
import logging
import os
from contextlib import asynccontextmanager
from typing import Annotated
from uuid import UUID

import asyncpg
import httpx
import nats
from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.responses import JSONResponse
from nats.errors import TimeoutError as NoMessages
from pydantic import BaseModel, Field

from .city import City
from .dispatch import Dispatch, Orders, Stale, Unavailable

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
logging.getLogger("httpx").setLevel(logging.WARNING)
log = logging.getLogger("dispatcher")


async def forever(job, pause: float) -> None:
    while True:
        try:
            await job()
        except Exception:
            log.exception("background job failed, will repeat")
        await asyncio.sleep(pause)


@asynccontextmanager
async def lifespan(app: FastAPI):
    db = await asyncpg.create_pool(os.environ["DATABASE_URL"], min_size=2, max_size=10)
    await Dispatch.migrate(db)
    bus = await nats.connect(os.environ.get("NATS_URL", "nats://nats:4222"), max_reconnect_attempts=-1)
    async with httpx.AsyncClient(base_url=os.environ.get("ORDERS_URL", "http://orders:8000"), timeout=5) as http:
        app.state.dispatch = dispatch = Dispatch(db, City.load(), Orders(http), lambda data: bus.publish("city.state", data))
        messages = await bus.jetstream().pull_subscribe("orders.*", durable="dispatcher", stream="ORDERS")

        async def read_orders():
            try:
                batch = await messages.fetch(50, timeout=5)
            except NoMessages:
                return
            for message in batch:
                await dispatch.on_order(json.loads(message.data))
                await message.ack()  # after saving: a crash in between only repeats the event

        jobs = [asyncio.create_task(forever(read_orders, 0)), asyncio.create_task(forever(dispatch.tick, 1))]
        yield
        for job in jobs:
            job.cancel()
        await asyncio.gather(*jobs, return_exceptions=True)
    await bus.drain()
    await db.close()


app = FastAPI(title="Kvartal dispatcher", lifespan=lifespan)


@app.exception_handler(Stale)
async def stale(_: Request, __: Stale):
    return JSONResponse({"error": {"code": "stale", "message": "this delivery is not yours any more"}}, 409)


@app.exception_handler(Unavailable)
async def unavailable(_: Request, __: Unavailable):
    return JSONResponse({"error": {"code": "unavailable", "message": "orders service does not answer, repeat"}}, 503)


class Position(BaseModel):
    name: str = Field(max_length=50)
    node: int
    x: float
    y: float


class Report(BaseModel):
    courierId: int
    epoch: int


@app.post("/couriers/{courier_id}/heartbeat")
async def heartbeat(courier_id: int, at: Position, request: Request):
    dispatch: Dispatch = request.app.state.dispatch
    if at.node not in dispatch.city.points:
        raise HTTPException(422, "no such crossing")
    return {"task": await dispatch.heartbeat(courier_id, at.name, at.node, at.x, at.y)}


@app.post("/deliveries/{order_id}/pickup", status_code=204)
async def pickup(order_id: UUID, report: Report, request: Request):
    await request.app.state.dispatch.pickup(order_id, report.courierId, report.epoch)


@app.post("/deliveries/{order_id}/deliver", status_code=204)
async def deliver(order_id: UUID, report: Report, request: Request):
    await request.app.state.dispatch.deliver(order_id, report.courierId, report.epoch)


@app.post("/roads/{edge_id}/close", status_code=204)
async def close_road(edge_id: int, request: Request, seconds: Annotated[int, Query(ge=0, le=120)] = 30):
    if edge_id not in request.app.state.dispatch.city.edges:
        return JSONResponse({"error": {"code": "not_found", "message": "no such street"}}, 404)
    await request.app.state.dispatch.close_road(edge_id, seconds)


@app.get("/stats")
async def stats(request: Request):
    return await request.app.state.dispatch.stats()


@app.get("/healthz")
async def health(request: Request):
    await request.app.state.dispatch.db.fetchval("SELECT 1")
    return {"ok": True}
