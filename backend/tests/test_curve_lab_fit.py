"""Alignment and persistence guards for single-curve repricing."""

import multiprocessing
from types import SimpleNamespace

import pytest

from app.schemas.curve_lab import CurveDraftDocumentInputV2
from app.services.curve_lab_fit import single_curve_fit
from app.services.curve_lab_lifecycle import _canonical_document, get_build_fit
from tests.curve_lab_helpers import completed_build, single_ois_document


def _inputs():
    doc = _canonical_document(CurveDraftDocumentInputV2.model_validate(single_ois_document()))
    near = doc["instruments"][0]
    far = {**near, "instrument_id": "f" * 32, "maturity_date": "2028-01-16"}
    native = SimpleNamespace(
        instrument_names=["Deposit", "Deposit"],
        market_rates=[0.04, 0.04],
        model_rates=[0.0400012, 0.0399998],
        residuals=[1.2e-6, -2e-7],
        used_approximate_fit=True,
    )
    return doc, [far, near], native


def test_same_price_and_reversed_input_preserve_id_and_signed_bp():
    doc, rows, native = _inputs()
    result = single_curve_fit(doc, rows, native)
    assert result.used_approximate_fit and result.status == "OUT_OF_TOLERANCE"
    assert result.passed_count == 1
    assert [r.instrument_id for r in result.rows] == [r["instrument_id"] for r in rows]
    assert [r.native_index for r in result.rows] == [1, 0]
    assert [r.error_bp for r in result.rows] == pytest.approx([-0.002, 0.012])
    assert result.max_abs_error_bp == pytest.approx(0.012)
    assert result.tolerance_bp == pytest.approx(0.01)
    assert [r.passed for r in result.rows] == [True, False]


@pytest.mark.parametrize(
    ("key", "value"),
    [
        ("instrument_names", ["OISSwap", "Deposit"]),
        ("market_rates", [0.03, 0.04]),
        ("model_rates", [0.04]),
        ("residuals", [float("nan"), 0.0]),
    ],
)
def test_native_mismatch_yields_no_rows(key, value):
    doc, rows, native = _inputs()
    result = single_curve_fit(doc, rows, SimpleNamespace(**{**vars(native), key: value}))
    assert result.status == "UNAVAILABLE" and not result.rows


def test_ambiguous_or_unsupported_does_not_invent_rows():
    doc, rows, native = _inputs()
    assert single_curve_fit(doc, [rows[0], rows[0]], native).reason == "AMBIGUOUS_MATURITY"
    assert (
        single_curve_fit(doc, [{**rows[0], "instrument_type": "FUTURE"}], native).reason
        == "UNSUPPORTED_INSTRUMENTS"
    )
    assert single_curve_fit(doc, rows, None).reason == "NO_NATIVE_DIAGNOSTICS"


def test_missing_historical_diagnostics_do_not_trigger_repricing():
    record = {
        "id": "a" * 32,
        "state": "SUCCEEDED",
        "draft_fingerprint": "f" * 64,
        "quote_axis": [{}],
        "diagnostics": {"fit_state": "NATIVE_ARCHIVE_VALIDATED"},
    }
    store = SimpleNamespace(get_curve_lab_build_run=lambda _id: record)
    outcome = get_build_fit(store, "a" * 32)
    assert outcome.fit.reason == "NOT_RECORDED"
    assert not outcome.fit.rows and outcome.quote_count == 1


def test_fit_api_separate_from_archive_status_and_missing_runs(client):
    draft = client.post("/api/curve-lab/drafts", json=single_ois_document()).json()
    run = completed_build(client, draft["id"])
    assert "repricing" not in run["diagnostics"]
    response = client.get(f"/api/curve-lab/build-runs/{run['id']}/fit")
    assert response.status_code == 200
    assert response.json()["fit"]["reason"] == "NO_NATIVE_DIAGNOSTICS"
    assert response.json()["draft_fingerprint"] == draft["fingerprint"]
    assert client.get("/api/curve-lab/build-runs/unknown/fit").status_code == 404


@pytest.mark.native
def test_native_fit_and_template_debug(tmp_path, monkeypatch):
    from tests.curve_lab_native_fit import main

    # Spawn a clean interpreter so the pytest DAL substitute cannot leak into the solve.
    monkeypatch.setenv("DAL_STUDIO_STORE", "sql")
    monkeypatch.setenv("DAL_STUDIO_DB_URL", f"sqlite:///{tmp_path / 'fit.sqlite'}")
    monkeypatch.setenv("WEBUI_SEED_DEMO", "0")
    worker = multiprocessing.get_context("spawn").Process(target=main)
    worker.start()
    try:
        worker.join(timeout=60)
        assert worker.exitcode == 0
    finally:
        if worker.is_alive():
            worker.kill()
            worker.join()
        worker.close()


def test_history_is_scoped_and_pageable_without_loading_archives(client, store):
    from app.services.store import Store

    path = "/api/curve-lab/build-runs"
    first, second = [
        client.post("/api/curve-lab/drafts", json=single_ois_document()).json()["id"]
        for _ in range(2)
    ]
    a = completed_build(client, first)
    b = completed_build(client, first)
    c = completed_build(client, second)
    page = client.get(path, params={"draft_id": first, "limit": 1}).json()
    assert page["next_cursor"] == b["id"]
    assert len(page["items"]) == 1
    assert set(page["items"][0]) == {"id", "draft_id", "draft_revision", "state", "created_at"}
    next_page = client.get(path, params={"draft_id": first, "cursor": b["id"]}).json()
    assert next_page["next_cursor"] is None
    assert [item["id"] for item in next_page["items"]] == [a["id"]]
    assert client.get(path, params={"draft_id": second, "cursor": b["id"]}).status_code == 422
    assert client.get(path, params={"limit": 0}).status_code == 422
    assert client.get(path).json()["items"][0]["id"] == c["id"]

    memory = Store()
    for run in (a, b, c):
        memory.add_curve_lab_build_run(store.get_curve_lab_build_run(run["id"]))
    for draft, cursor in [(None, None), (first, b["id"]), (second, None)]:
        assert memory.list_curve_lab_build_runs(
            draft, cursor, 5
        ) == store.list_curve_lab_build_runs(draft, cursor, 5)
