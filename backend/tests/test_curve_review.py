import hashlib
import io
import json
import zipfile
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch

import pytest

from app.schemas.curve_lab import CurveDraftDocumentInputV2
from app.services.curve_lab_lifecycle import (
    _BUILD_FUTURES,
    CurveLabLifecycleError,
    create_build_run,
    create_draft,
    update_draft,
)
from app.services.dal_gateway import get_gateway
from app.services.store import Store
from tests.curve_lab_helpers import single_ois_document, wait_for_job

ROOT = "/api/curve-lab"


def test_review_package_is_an_immutable_record_of_the_selected_revision(client):
    draft = client.post(ROOT + "/drafts", json=single_ois_document()).json()
    url = ROOT + "/drafts/" + draft["id"]
    headers = {
        "If-Match": '"1"',
        "Idempotency-Key": "first-solve",
        "X-Draft-Fingerprint": draft["fingerprint"],
    }
    assert client.post(url + "/build-runs", headers={"Idempotency-Key": "bad"}).status_code == 422
    assert (
        client.post(
            url + "/build-runs", headers={**headers, "X-Draft-Fingerprint": "f" * 64}
        ).status_code
        == 409
    )
    run = client.post(url + "/build-runs", headers=headers).raise_for_status().json()
    assert (
        wait_for_job(client, "build-runs", run["id"], {"SUCCEEDED", "FAILED"})["state"]
        == "SUCCEEDED"
    )
    path = ROOT + "/build-runs/" + run["id"] + "/exports/"
    original = client.get(path + "bundle").raise_for_status()
    assert original.headers["content-type"] == "application/zip"
    with zipfile.ZipFile(io.BytesIO(original.content)) as archive:
        manifest = json.loads(archive.read("manifest.json"))
        assert manifest["purpose"] == "REVIEW_ONLY" and manifest["run_id"] == run["id"]
        assert manifest["engine"]["native"] is False
        assert manifest["fit_status"] == "UNAVAILABLE" and "fit.csv" not in archive.namelist()
        assert json.loads(archive.read("input.json")) == draft["document"]
        for name, digest in manifest["sha256"].items():
            assert hashlib.sha256(archive.read(name)).hexdigest() == digest
        for kind in ("quotes", "nodes"):
            assert client.get(path + kind).content == archive.read(kind + ".csv")
        assert client.get(path + "fit").status_code == 409
    edited = (
        client.put(url, headers={"If-Match": '"1"'}, json=single_ois_document("0.045"))
        .raise_for_status()
        .json()
    )
    replay = client.post(url + "/build-runs", headers=headers).raise_for_status().json()
    assert replay["id"] == run["id"] and replay["stale"]
    assert client.get(path + "bundle").content == original.content
    request = client.post(
        url + "/build-runs",
        headers={**headers, "If-Match": '"2"', "X-Draft-Fingerprint": edited["fingerprint"]},
    )
    assert request.status_code == 409 and request.json()["detail"]["code"] == "BUILD_KEY_CONFLICT"
    assert len(client.get(ROOT + "/build-runs").json()["items"]) == 1


@pytest.mark.parametrize("memory", [True, False])
def test_concurrent_delivery_creates_one_solve(store, memory):
    db = Store() if memory else store
    draft = create_draft(db, CurveDraftDocumentInputV2.model_validate(single_ois_document()))
    gateway = get_gateway()

    def submit(_):
        return create_build_run(
            db,
            gateway,
            draft["id"],
            expected_revision=1,
            expected_fingerprint=draft["fingerprint"],
            submission_key="retry",
        )["id"]

    with patch.object(
        gateway, "build_curve_lab_archive", wraps=gateway.build_curve_lab_archive
    ) as solve:
        with ThreadPoolExecutor(max_workers=6) as pool:
            ids = list(pool.map(submit, range(8)))
        assert len(set(ids)) == 1
        future = _BUILD_FUTURES.get(ids[0])
        if future:
            future.result(timeout=10)
        assert db.get_curve_lab_build_run(ids[0])["state"] == "SUCCEEDED"
        assert solve.call_count == 1
    assert len(db.list_curve_lab_build_runs(None, None, 10)) == 1
    before = db.add_curve_lab_build_run

    def race(record, **kwargs):
        update_draft(
            db,
            draft["id"],
            1,
            CurveDraftDocumentInputV2.model_validate(single_ois_document("0.05")),
        )
        return before(record, **kwargs)

    with (
        patch.object(db, "add_curve_lab_build_run", side_effect=race),
        pytest.raises(CurveLabLifecycleError) as exc,
    ):
        create_build_run(db, gateway, draft["id"], expected_revision=1)
    assert exc.value.status_code == 409
    assert len(db.list_curve_lab_build_runs(None, None, 10)) == 1


def test_key_survives_sql_store_reopen(store, tmp_path):
    from app.services.curve_exports import export_build
    from app.services.db.store_db import DbStore

    draft = create_draft(store, CurveDraftDocumentInputV2.model_validate(single_ois_document()))
    gateway = get_gateway()
    args = {
        "expected_revision": 1,
        "expected_fingerprint": draft["fingerprint"],
        "submission_key": "restart",
    }
    run = create_build_run(store, gateway, draft["id"], **args)
    future = _BUILD_FUTURES.get(run["id"])
    if future:
        future.result(timeout=10)
    package = export_build(store, run["id"], "bundle")
    store.close()
    reopened = DbStore(url=f"sqlite:///{tmp_path / 'test.db'}")
    try:
        with patch("app.services.curve_lab_lifecycle._reserve_job", side_effect=AssertionError):
            replay = create_build_run(reopened, gateway, draft["id"], **args)
            assert replay["id"] == run["id"] and replay["state"] == "SUCCEEDED"
            assert export_build(reopened, replay["id"], "bundle") == package
    finally:
        reopened.close()
