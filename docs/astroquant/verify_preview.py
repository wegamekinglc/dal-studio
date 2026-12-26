"""Exercise the review app in a fresh process using DAL Studio's backend venv."""

import json
import math
import re
import time

from fastapi.testclient import TestClient
from preview import ROOT, review_app


def require(condition: object, message: object) -> None:
    if not condition:
        raise AssertionError(message)


def check_contract(client: TestClient, html: str) -> None:
    source = (ROOT / "frontend/src/App.tsx").read_text(encoding="utf-8")
    paths = re.findall(r'<Route path="([^"]+)"', source)
    require(len(paths) >= 9, "Check the main routes in App.tsx")
    for path in paths:
        if path != "/":
            require(f"'{path}'" in html, f"Missing from the review navigation: {path}")
        response = client.get(path.replace(":runId", "sample"))
        require(response.is_success and 'id="root"' in response.text, path)

    snapshot = ROOT / "backend/openapi/dal-studio.openapi.json"
    contract = json.loads(snapshot.read_text(encoding="utf-8"))
    require(
        contract == client.get("/openapi.json").json(),
        "OpenAPI differs from repository",
    )
    count = sum(map(len, contract["paths"].values()))
    print(f"{len(paths) - 1} Studio pages plus root, {count} API operations")


def check_templates(client: TestClient, html: str) -> dict:
    health = client.get("/api/health").raise_for_status().json()
    require(health["is_native"] and health["evaluation_date"] == "2022-09-15", health)
    raw = html.split("const originalTemplates=", 1)[1]
    samples = json.JSONDecoder().raw_decode(raw)[0]
    live = client.get("/api/products/templates").raise_for_status().json()
    require(
        [dict(t, debug=None) for t in samples] == [dict(t, debug=None) for t in live],
        "Preview templates differ from the live products API",
    )
    counts = {t["key"]: len(t["rows"]) for t in live}
    for key, count in (("european_call", 2), ("up_and_out_call", 5), ("snowball", 7)):
        require(counts[key] == count, (key, counts))
    check_debug(client, samples)
    return next(t for t in live if t["key"] == "european_call")


def check_debug(client: TestClient, samples: list[dict]) -> None:
    for sample in samples:
        response = client.post("/api/products/debug", json={"rows": sample["rows"]})
        debug = response.raise_for_status().json()["debug"]
        require(debug and debug == sample["debug"], sample["key"])
        print(
            sample["name"],
            len(sample["rows"]),
            "rows,",
            debug.count("EventTime_:"),
            "events",
        )


def price(client: TestClient, target: str) -> float:
    config = {"num_paths": 2048, "evaluation_date": "2022-09-15", "enable_aad": True}
    run = client.post(f"/api/{target}/value", json=config).raise_for_status().json()
    end = time.monotonic() + 30
    while run["status"] == "running":
        if time.monotonic() > end:
            raise TimeoutError(run["id"])
        time.sleep(0.05)
        run = client.get("/api/valuations/" + run["id"]).raise_for_status().json()
    require(run["status"] == "completed" and run["total_greeks"], run)
    require(len(run["trades"]) == 1, "Expected a single trade")
    trade = run["trades"][0]
    require(trade["error"] is None and trade["pv"] > 0, trade)
    require(
        math.isclose(trade["pv"] * 2000, run["total_pv"]),
        "Trade PV does not match the notional and quantity",
    )
    return run["total_pv"]


def check_product_flow(client: TestClient, example: dict) -> None:
    rows = [{**example["rows"][0], "event": "110.00"}, *example["rows"][1:]]
    payload = {
        "name": "Review call",
        "description": "Roundtrip",
        "rows": rows,
        "template": None,
    }
    product = client.post("/api/products", json=payload).raise_for_status().json()
    path = "/api/products/" + product["id"]
    require(client.get(path).json() == product, "Saved product did not round-trip")
    require(
        product["rows"][0]["event"] == "110.00",
        "Edited schedule was lost",
    )
    model = client.get("/api/models").raise_for_status().json()[0]
    spec = {
        "name": "Review trade",
        "product_id": product["id"],
        "model_id": model["id"],
        "notional": 1000,
        "quantity": 2,
    }
    trade = client.post("/api/trades", json=spec).raise_for_status().json()
    duplicate = client.post("/api/products", json=payload).raise_for_status().json()
    require(product["id"] != duplicate["id"], "Copy reused the original product ID")
    require(
        client.delete("/api/products/" + duplicate["id"]).status_code == 204,
        "Could not delete the unused copy",
    )
    require(
        client.delete(path).status_code == 409, "Referenced product was not protected"
    )
    require(
        client.get("/api/trades/" + trade["id"]).json()["product_id"] == product["id"],
        "Trade lost the original product reference",
    )
    book = (
        client.post("/api/portfolios", json={"name": "Review book"})
        .raise_for_status()
        .json()
    )
    target = f"portfolios/{book['id']}"
    client.post(f"/api/{target}/trades/{trade['id']}").raise_for_status()
    pv = price(client, "trades/" + trade["id"])
    book_pv = price(client, target)
    require(math.isclose(pv, book_pv, rel_tol=1e-8), (pv, book_pv))
    print(
        f"Product copy, 409 protection, trade PV {pv:.6f}, portfolio PV {book_pv:.6f}"
    )


if __name__ == "__main__":
    with TestClient(review_app(), base_url="http://127.0.0.1") as client:
        html = client.get("/prototype.html").raise_for_status().text
        check_contract(client, html)
        check_product_flow(client, check_templates(client, html))
