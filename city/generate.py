"""Draws the city once and for all: python3 city/generate.py > city/city.json

The result is committed, so every service and both sites share one map.
Coordinates are in blocks: streets run along whole numbers.
"""

import json
import random

W, H = 14, 10
SEED = 11
WATER = {(6, y) for y in range(5)} | {(7, y) for y in range(4, H)}
BRIDGES = {(6, 2): "Старый мост", (7, 5): "Рыбный мост", (7, 8): "Новый мост"}
AVENUES_X, AVENUES_Y = {3, 10}, {2, 5, 8}
SHOPS = {(2, 3): 1, (10, 6): 2, (4, 7): 3}
PARKS = {(1, 6), (2, 6), (11, 2), (12, 2), (11, 3), (9, 8)}
STREETS_X = ["Западная", "Льняная", "Кленовая", "Заречный проспект", "Гончарная", "Тихая", "Набережная",
             "Лодочная", "Береговая", "Мельничная", "Рыночный проспект", "Вишнёвая", "Полевая", "Школьная", "Восточная"]
STREETS_Y = ["Северная", "Садовая", "Старомостовая", "Почтовая", "Каменная", "Рыбная", "Часовая",
             "Медовая", "Новомостовая", "Ткацкая", "Южная"]

rnd = random.Random(SEED)


def node(x, y):
    return y * (W + 1) + x


def over_water(cells):
    cells = [c for c in cells if 0 <= c[0] < W and 0 <= c[1] < H]
    return all(c in WATER for c in cells)


def build_edges():
    edges, optional = [], []
    for y in range(H + 1):
        for x in range(W + 1):
            for dx, dy, cells in ((1, 0, [(x, y - 1), (x, y)]), (0, 1, [(x - 1, y), (x, y)])):
                if x + dx > W or y + dy > H:
                    continue
                bridge = BRIDGES.get((x, y)) if dx else None
                if over_water(cells) and not bridge:
                    continue
                avenue = y in AVENUES_Y if dx else x in AVENUES_X
                edge = {"id": 0, "a": node(x, y), "b": node(x + dx, y + dy),
                        "seconds": 1.2 if bridge else 1.0 if avenue else 1.6, "wide": avenue}
                if bridge:
                    edge["bridge"] = bridge
                edges.append(edge)
                # A park has no streets inside; some blocks are joined at random.
                if all(c in PARKS for c in cells):
                    optional.insert(0, edge)
                elif not avenue and 0 < x < W and 0 < y < H and rnd.random() < 0.14:
                    optional.append(edge)
    for edge in optional:
        rest = [e for e in edges if e is not edge]
        if connected(rest):
            edges = rest
    for i, edge in enumerate(edges, 1):
        edge["id"] = i
    return edges


def connected(edges):
    near = {}
    for e in edges:
        near.setdefault(e["a"], []).append(e["b"])
        near.setdefault(e["b"], []).append(e["a"])
    seen, queue = {0}, [0]
    while queue:
        for n in near.get(queue.pop(), []):
            if n not in seen:
                seen.add(n)
                queue.append(n)
    return len(seen) == (W + 1) * (H + 1)


def build_houses():
    houses, shops, trees = [], [], []
    margin = 0.17
    size = 1 - 2 * margin
    numbers = {}
    for cy in range(H):
        for cx in range(W):
            if (cx, cy) in WATER:
                continue
            if (cx, cy) in PARKS:
                trees += [{"x": round(cx + rnd.uniform(0.12, 0.88), 2), "y": round(cy + rnd.uniform(0.12, 0.88), 2)} for _ in range(7)]
                continue
            x0, y0 = cx + margin, cy + margin
            if (cx, cy) in SHOPS:
                shops.append({"id": SHOPS[cx, cy], "node": node(cx, cy + 1), "x": x0, "y": y0, "w": size, "d": size, "h": 0.42})
                continue
            plan = rnd.choice(["one", "cols", "rows", "four", "four"])
            gap = 0.06
            half = (size - gap) / 2
            lots = {"one": [(0, 0, size, size)],
                    "cols": [(0, 0, half, size), (half + gap, 0, half, size)],
                    "rows": [(0, 0, size, half), (0, half + gap, size, half)],
                    "four": [(i * (half + gap), j * (half + gap), half, half) for j in (0, 1) for i in (0, 1)]}[plan]
            centre = 1 - min(1, abs(cx + 0.5 - W / 2) / 7)  # taller near the river
            for lx, ly, w, d in lots:
                x, y = x0 + lx, y0 + ly
                if len(lots) == 4 and rnd.random() < 0.18:
                    trees.append({"x": round(x + w / 2, 2), "y": round(y + d / 2, 2)})
                    continue
                gate = node(cx + (lx > 0 or (w > half and rnd.random() < 0.5)), cy + (ly > 0 or (d > half and rnd.random() < 0.5)))
                gx, gy = gate % (W + 1), gate // (W + 1)
                street = STREETS_Y[gy] if (gx + gy) % 2 else STREETS_X[gx]
                numbers[street] = numbers.get(street, 0) + rnd.choice([1, 1, 2, 3])
                houses.append({"id": len(houses) + 1, "node": gate, "address": f"{street}, {numbers[street]}",
                               "x": round(x, 3), "y": round(y, 3), "w": round(w, 3), "d": round(d, 3),
                               "h": round(rnd.uniform(0.22, 0.5) + centre * rnd.uniform(0, 0.55), 2),
                               "tone": rnd.randrange(5), "gable": len(lots) == 4 and rnd.random() < 0.6})
    return houses, shops, trees


houses, shops, trees = build_houses()
print(json.dumps({
    "width": W, "height": H,
    "nodes": [{"id": node(x, y), "x": x, "y": y} for y in range(H + 1) for x in range(W + 1)],
    "edges": build_edges(),
    "water": [list(c) for c in sorted(WATER)],
    "parks": [list(c) for c in sorted(PARKS)],
    "shops": sorted(shops, key=lambda s: s["id"]), "houses": houses, "trees": trees,
}, ensure_ascii=False, separators=(",", ":")))
