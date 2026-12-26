"""End-to-end read-only previews, stale draft checks and safe quote edits."""

from copy import deepcopy

import pytest

from tests.curve_lab_helpers import DISCOUNT_KEY, single_ois_document

ROOT = "/api/curve-lab"
DRAFTS = ROOT + "/drafts"
_ID = "0" * 31 + "5"
_PROJECTION = "clab/v1/local/projection/USD/3M"


def _doc():
    doc = single_ois_document()
    item = doc["instruments"][0]
    return {
        **doc,
        "instruments": [
            {**item, "instrument_id": _ID},
            {
                **item,
                "instrument_type": "FUTURE",
                "maturity_date": "2027-01-16",
                "raw_quote": "95.8225",
                "terms": {"component_key": DISCOUNT_KEY},
            },
        ],
    }


@pytest.fixture
def saved(client):
    draft = client.post(DRAFTS, json=_doc()).raise_for_status().json()
    path = DRAFTS + "/" + draft["id"]
    identity = {"revision": draft["revision"], "fingerprint": draft["fingerprint"]}
    csv = client.get(path + "/quotes.csv", params=identity).raise_for_status()
    assert csv.headers["content-type"].startswith("text/csv")
    assert _ID in csv.text
    return path, draft, identity, csv.text


def _preview(client, path, identity, text):
    return client.post(
        path + "/quote-previews", json={**identity, "operation": "CSV", "csv_text": text}
    )


def test_partial_csv_preserves_order_and_requires_explicit_save(client, saved):
    path, draft, identity, text = saved
    header, near, _ = text.splitlines()
    edited = near.replace("DECIMAL,0.04,true", "PERCENT,4.010,false")
    preview = (
        _preview(client, path, identity, "\ufeff" + header + "\n" + edited)
        .raise_for_status()
        .json()
    )
    assert preview["changed_count"] == preview["unchanged_count"] == 1
    assert preview["rows"][0]["old_quote"] == "0.04"
    assert preview["rows"][0]["raw_quote"] == "0.0401"
    assert preview["checks"]["components"][0]["excluded"] == 1
    assert client.get(path).json() == draft
    assert client.get(ROOT + "/build-runs").json()["items"] == []
    updated = (
        client.put(path, headers={"If-Match": '"1"'}, json=preview["document"])
        .raise_for_status()
        .json()
    )
    a, b = updated["document"]["instruments"]
    assert a["instrument_id"] == _ID and not a["included"] and a["normalized_quote"] == "0.0401"
    assert b == draft["document"]["instruments"][1]
    assert _preview(client, path, identity, text).status_code == 409
    assert client.get(path + "/quotes.csv", params=identity).status_code == 409
    assert client.post(path + "/build-runs", headers={"If-Match": '"1"'}).status_code == 409
    assert client.get(ROOT + "/build-runs").json()["items"] == []


def test_csv_collects_row_errors_and_never_returns_partial_document(client, saved):
    path, draft, identity, text = saved
    header, near, far = text.splitlines()
    bad = "\n".join(
        [header, near, far.replace("PRICE_POINTS", "PERCENT"), near, near.replace(_ID, "e" * 32)]
    )
    result = _preview(client, path, identity, bad).raise_for_status().json()
    assert [row["error"] for row in result["rows"]] == [
        "DUPLICATE_INSTRUMENT",
        "QUOTE_INPUT_CONVENTION_MISMATCH",
        "DUPLICATE_INSTRUMENT",
        "UNKNOWN_INSTRUMENT",
    ]
    assert result["error_count"] == 4
    assert "document" not in result
    assert client.get(path).json() == draft


@pytest.mark.parametrize(
    ("old", "new", "code"),
    [
        ("2026-04-16", "2028-01-16", "TERMS_MISMATCH"),
        ("DEPOSIT", "OIS", "TERMS_MISMATCH"),
        (",1,", ",2,", "STALE_TEMPLATE"),
        ("true", "1", "INVALID_INCLUSION"),
        ("0.04", "4e-2", None),
        ("DECIMAL", "PRICE_POINTS", "QUOTE_INPUT_CONVENTION_MISMATCH"),
    ],
)
def test_csv_one_bad_row_blocks_valid_edits(client, saved, old, new, code):
    path, _, identity, text = saved
    bad = text.replace(old, new, 1).replace("95.8225", "95.8125")
    result = _preview(client, path, identity, bad).raise_for_status().json()
    assert result["rows"][0]["status"] == "ERROR"
    if code:
        assert result["rows"][0]["error"] == code
    assert result["rows"][1]["status"] == "CHANGED"
    assert "document" not in result


def test_inclusion_cannot_leave_an_empty_component(client, saved):
    path, _, identity, text = saved
    result = (
        _preview(client, path, identity, text.replace("true", "false")).raise_for_status().json()
    )
    assert not result["checks"]["can_build"]
    assert "document" not in result


def test_file_shape_limits_and_fingerprint(client, saved):
    path, _, identity, text = saved
    header, near, _ = text.splitlines()
    for invalid in [
        header,
        header + "\nshort",
        header + "\n" + (near + "\n") * 501,
        header + '\n"bad',
        text.replace("revision", "rev"),
        "中" * 700000,
    ]:
        assert _preview(client, path, identity, invalid).status_code == 422
    assert _preview(client, path, {**identity, "fingerprint": "0" * 64}, text).status_code == 409
    unmodified = _preview(client, path, identity, text).raise_for_status().json()
    assert unmodified["unchanged_count"] == 2 and unmodified["changed_count"] == 0


@pytest.mark.parametrize(
    ("direction", "expected"), [("UP", ["0.0401", "95.8125"]), ("DOWN", ["0.0399", "95.8325"])]
)
def test_exact_rate_and_futures_bumps(client, saved, direction, expected):
    path, draft, identity, _ = saved
    for index, item in enumerate(draft["document"]["instruments"]):
        result = (
            client.post(
                path + "/quote-previews",
                json={
                    **identity,
                    "operation": "BUMP",
                    "direction": direction,
                    "instrument_id": item["instrument_id"],
                },
            )
            .raise_for_status()
            .json()
        )
        assert result["document"]["instruments"][index]["raw_quote"] == expected[index]
        assert result["changed_count"] == 1
    assert client.get(path).json() == draft


def test_checks_group_by_component_and_do_not_solve(client):
    doc = _doc()
    a, b = doc["instruments"]
    doc["instruments"] = [a, {**b, "maturity_date": a["maturity_date"]}]
    path = ROOT + "/draft-checks"
    checked = client.post(path, json=doc).raise_for_status().json()
    assert checked["can_build"]
    assert checked["issues"][0]["instrument_indexes"] == [0, 1]
    assert checked["components"][0]["distinct_maturities"] == 1
    multi = deepcopy(doc)
    multi["mode"] = "MULTI_CURVE"
    multi["declarations"].append(
        {**doc["declarations"][0], "component_key": _PROJECTION, "role": "PROJECTION"}
    )
    multi["instruments"][1]["terms"]["component_key"] = _PROJECTION
    checked = client.post(path, json=multi).raise_for_status().json()
    assert checked["can_build"] and not checked["issues"]
    assert [c["included"] for c in checked["components"]] == [1, 1]
    missing = (
        client.post(path, json={**doc, "dependency_version_ids": ["a" * 32]})
        .raise_for_status()
        .json()
    )
    assert not missing["can_build"] and {issue["code"] for issue in missing["issues"]} == {
        "SHARED_MATURITY",
        "DEPENDENCY_VERSION_NOT_FOUND",
    }
    assert client.post(path, json={**doc, "instruments": []}).status_code == 422
    assert client.get(ROOT + "/build-runs").json()["items"] == []
