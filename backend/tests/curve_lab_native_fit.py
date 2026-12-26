"""Run outside pytest's fake-DAL process to verify the installed binding."""

from unittest.mock import patch

from fastapi.testclient import TestClient

from app.main import app, create_app
from app.services.dal_gateway import get_gateway
from tests.curve_lab_helpers import DISCOUNT_KEY, completed_build, single_ois_document


def single_curve_quotes() -> tuple[dict, list[dict]]:
    doc = single_ois_document()
    first = doc["instruments"][0]
    deposit = [
        {
            **first,
            "maturity_date": day,
            "raw_quote": quote,
            "terms": {"forecast_tenor": tenor, "day_basis": "ACT_365F", "collateral": "OIS"},
        }
        for day, quote, tenor in [
            ("2026-02-16", "0.038", "1M"),
            ("2026-04-16", "0.0375", "3M"),
            ("2026-07-16", "0.0365", "6M"),
        ]
    ]
    swaps = [
        {
            **first,
            "instrument_type": "OIS",
            "maturity_date": f"{year}-01-16",
            "raw_quote": quote,
            "terms": {
                "fixed_payment_frequency": "12M",
                "fixed_day_basis": "ACT_365F",
                "float_payment_frequency": "12M",
                "float_day_basis": "ACT_365F",
                "float_forecast_tenor": "12M",
                "float_collateral": "OIS",
            },
        }
        for year, quote in [
            (2027, "0.035"),
            (2028, "0.0355"),
            (2029, "0.0365"),
            (2031, "0.037"),
        ]
    ]
    quotes = list(reversed(deposit + swaps))
    data = {**doc, "instruments": [{**first, "included": False}, *quotes]}
    return data, quotes


def check_quote_edit(client: TestClient, draft: dict, run: dict) -> None:
    draft_url = "/api/curve-lab/drafts/" + draft["id"]
    identity = {"revision": 1, "fingerprint": draft["fingerprint"]}
    csv_text = client.get(draft_url + "/quotes.csv", params=identity).raise_for_status().text
    preview = (
        client.post(
            draft_url + "/quote-previews",
            json={
                **identity,
                "operation": "CSV",
                "csv_text": csv_text.replace(
                    "2027-01-16,DECIMAL,0.035,", "2027-01-16,PERCENT,3.51,"
                ),
            },
        )
        .raise_for_status()
        .json()
    )
    assert preview["changed_count"] == 1 and preview["unchanged_count"] == 7
    client.put(draft_url, headers={"If-Match": '"1"'}, json=preview["document"]).raise_for_status()
    new = completed_build(client, draft["id"])
    old_zero, new_zero = [
        next(p["zero_rate"] for p in r["curve_views"] if p["node_date"] == "2027-01-16")
        for r in (run, new)
    ]
    assert abs((new_zero - old_zero) * 1e4 - 0.974124) < 0.0001


def check_templates(client: TestClient, gateway) -> None:
    original_date = gateway.get_evaluation_date()
    for template in client.get("/api/products/templates").json():
        result = client.post(
            "/api/products/debug?evaluation_date=2022-09-15", json={"rows": template["rows"]}
        )
        assert result.is_success and "EventTime_" in result.json()["debug"], result.text
        assert original_date == gateway.get_evaluation_date()


def main() -> None:
    gateway = get_gateway()
    with TestClient(app) as client:
        check_templates(client, gateway)
        data, quotes = single_curve_quotes()
        draft = client.post("/api/curve-lab/drafts", json=data).raise_for_status().json()
        with patch.object(
            gateway._dal, "CalibrateSingleCurve", wraps=gateway._dal.CalibrateSingleCurve
        ) as solve:
            run = completed_build(client, draft["id"])
            path = f"/api/curve-lab/build-runs/{run['id']}/fit"
            evidence = client.get(path).raise_for_status().json()
            assert solve.call_count == 1
        rows = evidence["fit"]["rows"]
        assert evidence["fit"]["status"] == "PASS" and len(rows) == 7, evidence
        assert [r["instrument_id"] for r in rows] == [q["instrument_id"] for q in run["quote_axis"]]
        assert [r["market_rate"] for r in rows] == [q["raw_quote"] for q in quotes]
        assert [r["native_index"] for r in rows] == list(reversed(range(7)))
        assert len(run["curve_views"]) == 8
        check_quote_edit(client, draft, run)
        test_multi(client, gateway)
        test_xccy(client, gateway)
    with TestClient(create_app()) as reopened:
        assert reopened.get(path).json() == evidence


def test_multi(client, gateway):
    doc = single_ois_document()
    projection = "clab/v1/local/projection/USD/3M"
    first = doc["instruments"][0]
    doc["mode"] = "MULTI_CURVE"
    doc["declarations"].append(
        {**doc["declarations"][0], "component_key": projection, "role": "PROJECTION"}
    )
    # Interleaved components with identical maturities and equal deposit quotes.
    doc["instruments"] = [
        {
            **first,
            "instrument_type": family,
            "maturity_date": maturity,
            "raw_quote": quote,
            "terms": {"component_key": key, **terms},
        }
        for key, family, maturity, quote, terms in [
            (
                projection,
                "IRS",
                "2027-01-16",
                "0.0415",
                {"float_use_projection_curve": True, "float_payment_frequency": "3M"},
            ),
            (DISCOUNT_KEY, "OIS", "2027-01-16", "0.038", {"float_forecast_tenor": "12M"}),
            (projection, "DEPOSIT", "2026-07-16", "0.042", {"use_projection_curve": True}),
            (DISCOUNT_KEY, "DEPOSIT", "2026-07-16", "0.039", {}),
            (projection, "DEPOSIT", "2026-04-16", "0.04", {"use_projection_curve": True}),
            (DISCOUNT_KEY, "DEPOSIT", "2026-04-16", "0.04", {}),
        ]
    ]
    draft = client.post("/api/curve-lab/drafts", json=doc).raise_for_status().json()
    with patch.object(
        gateway._dal, "CalibrateMultiCurveBundle", wraps=gateway._dal.CalibrateMultiCurveBundle
    ) as solve:
        run = completed_build(client, draft["id"])
        fit = client.get("/api/curve-lab/build-runs/" + run["id"] + "/fit").json()["fit"]
        assert solve.call_count == 1
    assert fit["passed_count"] == 6, fit
    assert [r["native_index"] for r in fit["rows"]] == [2, 1, 0, 2, 1, 0]
    assert [r["component_key"] for r in fit["rows"]] == [DISCOUNT_KEY] * 3 + [projection] * 3
    assert [r["instrument_id"] for r in fit["rows"]] == [
        q["instrument_id"] for q in run["quote_axis"]
    ]


def xccy_doc(mode):
    doc = single_ois_document(start_date="2026-01-15", maturity_date="2027-01-15")
    doc["mode"] = mode
    usd = doc["declarations"][0]
    eur = DISCOUNT_KEY.replace("USD", "EUR")
    basis = "clab/v1/local/basis/USD-EUR"
    doc["declarations"] = [
        usd,
        {**usd, "component_key": eur, "currency": "EUR"},
        {**usd, "component_key": basis, "role": "BASIS"},
    ]
    first = doc["instruments"][0]
    local = {
        "day_basis": "ACT_365F",
        "forecast_tenor": "3M",
        "collateral": "OIS",
        "use_projection_curve": False,
    }
    terms = {
        f"{leg}_{key}": value
        for leg in ("domestic", "foreign")
        for key, value in {**local, "payment_frequency": "3M"}.items()
    }
    terms.update(
        component_key=basis,
        domestic_notional="1000000",
        foreign_notional="900000",
        fx_spot=1.1,
        fx_forward_collateral="OIS",
    )
    doc["instruments"] = [
        {**first, "terms": {**local, "component_key": DISCOUNT_KEY}},
        {**first, "currency_or_pair": "EUR", "terms": {**local, "component_key": eur}},
        {
            **first,
            "instrument_type": "XCCY",
            "currency_or_pair": "USD-EUR",
            "raw_quote": "0.001",
            "terms": terms,
        },
    ]
    return doc


def test_xccy(client, gateway):
    for mode, method in [
        ("STAGED_XCCY", "CalibrateXccyMarket"),
        ("JOINT_XCCY", "CalibrateJointXccyMarket"),
    ]:
        doc = xccy_doc(mode)
        doc["instruments"] = [
            {
                **r,
                "raw_quote": "0.0012" if r["instrument_type"] == "XCCY" else "0.0402",
                "maturity_date": "2028-01-15",
            }
            for r in doc["instruments"]
        ][::-1] + doc["instruments"][::-1]
        doc["declarations"].reverse()
        draft = client.post("/api/curve-lab/drafts", json=doc).raise_for_status().json()
        with patch.object(gateway._dal, method, wraps=getattr(gateway._dal, method)) as solve:
            run = completed_build(client, draft["id"])
            path = f"/api/curve-lab/build-runs/{run['id']}"
            fit = client.get(path + "/fit").raise_for_status().json()["fit"]
            assert fit["status"] == "PASS", fit
            assert [r["native_index"] for r in fit["rows"]] == [1, 0, 1, 0, 0, 1]
            assert [r["instrument_id"] for r in fit["rows"]] == [
                q["instrument_id"] for q in run["quote_axis"]
            ]
            assert client.get(path + "/exports/bundle").status_code == 200
            assert solve.call_count == 1


if __name__ == "__main__":
    main()
