"""The street graph and the fastest routes on it."""

import heapq
import json
import os
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

import numpy as np


@dataclass(frozen=True)
class Edge:
    id: int
    a: int
    b: int
    seconds: float


class City:
    def __init__(self, data: dict):
        self.points = {n["id"]: (n["x"], n["y"]) for n in data["nodes"]}
        self.edges = {e["id"]: Edge(e["id"], e["a"], e["b"], e["seconds"]) for e in data["edges"]}
        self.shops = {s["id"]: s["node"] for s in data["shops"]}
        self.houses = {h["id"]: h["node"] for h in data["houses"]}
        # The map of closures changes rarely, so routes are kept between ticks.
        self.roads = lru_cache(maxsize=16)(lambda closed: Roads(self, closed))

    @classmethod
    def load(cls) -> "City":
        return cls(json.loads(Path(os.environ.get("CITY_FILE", "/city/city.json")).read_text()))


class Roads:
    """Fastest routes between all pairs of crossings, with some streets closed.

    The city is small: one Dijkstra per crossing takes about 20 ms in total, and
    after that both a route and a cost matrix are plain lookups.
    """

    def __init__(self, city: City, closed: frozenset[int] = frozenset()):
        size = max(city.points) + 1
        near: dict[int, list[tuple[int, float]]] = {n: [] for n in city.points}
        for edge in city.edges.values():
            if edge.id not in closed:
                near[edge.a].append((edge.b, edge.seconds))
                near[edge.b].append((edge.a, edge.seconds))
        self.seconds = np.full((size, size), np.inf)  # [from, to]
        self._previous = np.full((size, size), -1, dtype=int)
        for start in city.points:
            self._dijkstra(start, near)

    def _dijkstra(self, start: int, near: dict[int, list[tuple[int, float]]]) -> None:
        best, previous = self.seconds[start], self._previous[start]
        best[start] = 0
        queue = [(0.0, start)]
        while queue:
            passed, node = heapq.heappop(queue)
            if passed > best[node]:
                continue
            for neighbour, seconds in near[node]:
                if passed + seconds < best[neighbour]:
                    best[neighbour] = passed + seconds
                    previous[neighbour] = node
                    heapq.heappush(queue, (passed + seconds, neighbour))

    def route(self, start: int, finish: int) -> list[int] | None:
        """Crossings from start to finish, both included, or None if cut off."""
        if not np.isfinite(self.seconds[start, finish]):
            return None
        nodes = [finish]
        while nodes[-1] != start:
            nodes.append(int(self._previous[start, nodes[-1]]))
        return nodes[::-1]
