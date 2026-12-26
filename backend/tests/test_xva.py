import math

import pytest

from app.services.store import get_store
from app.services.templates import seed_demo_data

CSV = "snapshot,as_of,currency,date,scenario,trade_id,mtm\n"


def payload():
    return dict(
        selection=None,
        netting_set="Sample",
        currency="USD",
        as_of="2026-01-15",
        counterparty_hazard=0.02,
        own_hazard=0.01,
        counterparty_recovery=0.4,
        own_recovery=0.2,
        discount_rate=0.03,
        funding_spread=0.01,
        collateral_threshold=None,
        csv_text=CSV
        + "".join(
            f"DEMO,2026-01-15,USD,2027-01-15,{path},{trade},{v}\n"
            for path, trade, v in [
                ("A", "LONG", 120),
                ("B", "LONG", 10),
                ("B", "HEDGE", -50),
                ("A", "HEDGE", -20),
            ]
        ),
    )


def test_hand_check_signed_exposure_credit_and_margin(client):
    def preview(**overrides):
        return (
            client.post("/api/xva/previews", json={**payload(), **overrides})
            .raise_for_status()
            .json()
        )

    result = preview()
    row = result["profile"][0]
    assert result["source"] == "SYNTHETIC" and result["snapshot"] is None
    assert (row["positive"], row["negative"], row["gross_positive"], row["pfe95"]) == (
        50,
        -20,
        65,
        100,
    )
    d = math.exp(-0.03)
    assert row["cva"] == pytest.approx(-30 * d * (1 - math.exp(-0.02)))
    assert row["dva"] == pytest.approx(16 * d * (1 - math.exp(-0.01)))
    assert row["funding_cost"] == pytest.approx(-0.5 * d)
    assert result["totals"]["total"] == pytest.approx(row["cva"] + row["dva"] + row["funding_cost"])
    assert preview(collateral_threshold=0)["totals"]["total"] == 0
    margin = preview(collateral_threshold=30)["profile"][0]
    assert (margin["positive"], margin["negative"], margin["pfe95"]) == (15, -15, 30)
    assert preview(counterparty_recovery=1, own_hazard=0, funding_spread=0)["totals"]["total"] == 0
    rows = payload()["csv_text"].splitlines()
    more = preview(
        csv_text=payload()["csv_text"] + "\n".join(r.replace("2027", "2028") for r in rows[1:])
    )
    assert more["profile"][1]["counterparty_pd"] == pytest.approx(math.exp(-0.02) - math.exp(-0.04))
    assert more["totals"]["cva"] == pytest.approx(sum(r["cva"] for r in more["profile"]))


@pytest.mark.parametrize(
    ("old", "new"),
    [
        ("120", "nan"),
        ("120", "1e500"),
        ("2027-01-15", "2025-01-15"),
        ("A,LONG", "A,HEDGE"),
        ("A,LONG", "C,LONG"),
        ("A,LONG", "A,OTHER"),
        ("USD", "EUR"),
        ("trade_id", "asset"),
    ],
)
def test_rejects_invalid_scenarios(client, old, new):
    request = payload()
    request["csv_text"] = request["csv_text"].replace(old, new, 1)
    assert client.post("/api/xva/previews", json=request).status_code == 422


def test_product_and_model_snapshots_and_changed_position(client):
    store = get_store()
    seed_demo_data(store)
    book = store.list_portfolios()[0]
    trade = store.portfolio_trades(book.id)[0]
    selection = {"portfolio_id": book.id, "trade_ids": [trade.id]}
    result = client.post("/api/xva/snapshots", json=selection).raise_for_status().json()
    fp = result["fingerprint"]
    request = {
        **payload(),
        "selection": selection,
        "csv_text": CSV + f"{fp},2026-01-15,USD,2027-01-15,path1,{trade.id},100",
    }
    data = client.post("/api/xva/previews", json=request).raise_for_status().json()
    assert data["profile"][0]["positive"] == 100
    assert data["snapshot"]["products"][0]["rows"]
    assert data["snapshot"]["models"][0]["id"] == trade.model_id
    assert data["source"] == "PORTFOLIO_SCENARIOS"
    store.update_trade(trade.id, {"quantity": 2})
    assert client.post("/api/xva/previews", json=request).status_code == 409
    store.update_trade(trade.id, {"counterparty": ""})
    assert client.post("/api/xva/snapshots", json=selection).status_code == 422
    assert store.list_valuations() == []


def test_mixed_counterparties_and_foreign_ids_are_blocked(client):
    from app.schemas import Trade

    store = get_store()
    seed_demo_data(store)
    book = store.list_portfolios()[0]
    trade = store.portfolio_trades(book.id)[0]
    other = store.add_trade(
        Trade(
            name="Credit B",
            counterparty="Other",
            model_id=trade.model_id,
            product_id=trade.product_id,
        )
    )
    selection = {"portfolio_id": book.id, "trade_ids": [trade.id, other.id]}
    assert client.post("/api/xva/snapshots", json=selection).status_code == 422
    store.add_trade_to_portfolio(book.id, other.id)
    response = client.post("/api/xva/snapshots", json=selection)
    assert response.status_code == 422 and "counterparty" in response.json()["detail"]
    store.update_trade(other.id, {"counterparty": trade.counterparty})
    a = client.post("/api/xva/snapshots", json=selection).raise_for_status().json()
    assert len(a["products"]) == len(a["models"]) == 1
    store.update_product(trade.product_id, {"name": "Updated terms"})
    b = client.post("/api/xva/snapshots", json=selection).raise_for_status().json()
    assert a["fingerprint"] != b["fingerprint"]
    store.update_model(trade.model_id, {"name": "Updated model"})
    c = client.post("/api/xva/snapshots", json=selection).raise_for_status().json()
    assert b["fingerprint"] != c["fingerprint"]


def test_large_outlier_nearest_rank_includes_zero_and_no_csv_echo(client):
    rows = "".join(
        f"DEMO,2026-01-15,USD,2027-01-15,s{i},{name},{value}\n"
        for i in range(20)
        for name, value in (("LONG", 100 if i == 19 else 0), ("HEDGE", 0))
    )
    request = {**payload(), "csv_text": CSV + rows}
    result = client.post("/api/xva/previews", json=request).raise_for_status().json()
    assert result["profile"][0]["positive"] == 5 and result["profile"][0]["pfe95"] == 0
    response = client.post("/api/xva/previews", json={**request, "own_recovery": 1.1})
    assert response.status_code == 422
    assert "own_recovery" in response.text and "HEDGE" not in response.text
