"""Deterministic review files from one stored run. No live draft or re-solve."""

import csv
import hashlib
import io
import re
from typing import Literal
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

from app.services.canonical_json import canonical_json_bytes, canonical_json_hash
from app.services.curve_lab_lifecycle import CurveLabLifecycleError, _build_record, _stored_fit
from app.services.store import StoreProtocol

ExportKind = Literal["quotes", "nodes", "fit", "bundle"]


def _cell(value: object) -> object:
    if isinstance(value, bool):
        return str(value).lower()
    if (
        isinstance(value, str)
        and re.match(r"^[=+@\s-]", value)
        and not re.fullmatch(r"-\d+(?:\.\d+)?", value)
    ):
        return "'" + value
    return value


def _csv(run: dict, kind: str, fit: dict) -> bytes:
    out = io.StringIO(newline="")
    writer = csv.writer(out)
    prefix = [run["id"], run["draft_fingerprint"]]

    def header(*names):
        writer.writerow(["run_id", "draft_fingerprint", *names])

    def row(*cells):
        writer.writerow([*prefix, *map(_cell, cells)])

    if kind == "quotes":
        header(
            "instrument_id",
            "component_key",
            "stage_id",
            "global_quote_index",
            "quote_id",
            "label",
            "raw_quote",
            "raw_unit",
            "normalized_quote",
            "normalized_unit",
            "raw_bump_per_bp",
        )
        for q in run["quote_axis"]:
            row(
                q["instrument_id"],
                q["component_key"],
                q["stage_id"],
                q["global_quote_index"],
                q["quote_id"],
                q["display_label"],
                q["raw_quote"],
                q["canonical_raw_unit"],
                q["normalized_quote"],
                q["normalized_unit"],
                q["exact_risk_raw_bump"],
            )
    elif kind == "nodes":
        header(
            "parameter_id",
            "component_key",
            "coordinate_kind",
            "node_date",
            "side",
            "discount_factor",
            "zero_decimal",
            "one_day_forward_decimal",
        )
        axis = {p["parameter_id"]: p["coordinate_kind"] for p in run["parameter_axis"]}
        for p in run["diagnostics"].get("curve_views", []):
            row(
                p["parameter_id"],
                p["component_key"],
                axis.get(p["parameter_id"]),
                p["node_date"],
                p.get("side"),
                p["discount_factor"],
                p["zero_rate"],
                p["one_day_forward_rate"],
            )
    else:
        header(
            "instrument_id",
            "type",
            "maturity_date",
            "native_index",
            "market_decimal",
            "model_decimal",
            "native_residual",
            "error_bp",
            "tolerance_bp",
            "passed",
            "component_key",
        )
        for r in fit["rows"]:
            row(
                r["instrument_id"],
                r["instrument_type"],
                r["maturity_date"],
                r["native_index"],
                r["market_rate"],
                r["model_rate"],
                r["native_residual"],
                r["error_bp"],
                fit["tolerance_bp"],
                r["passed"],
                r["component_key"],
            )
    return out.getvalue().removesuffix("\r\n").encode("utf-8")


def export_build(store: StoreProtocol, run_id: str, kind: ExportKind) -> bytes:
    run = _build_record(store, run_id)
    if run["state"] != "SUCCEEDED":
        raise CurveLabLifecycleError(
            409,
            "BUILD_EXPORT_UNAVAILABLE",
            "Only successful builds have review files.",
            "build_run_id",
            run_id,
        )
    if canonical_json_hash(run["request"]) != run["draft_fingerprint"]:
        raise CurveLabLifecycleError(
            409,
            "BUILD_SNAPSHOT_MISMATCH",
            "Saved input differs from its fingerprint.",
            "build_run_id",
            run_id,
        )
    evidence = _stored_fit(run).model_dump(mode="json")
    fit = evidence["fit"]
    if kind == "fit" and fit["status"] == "UNAVAILABLE":
        raise CurveLabLifecycleError(
            409, "BUILD_FIT_UNAVAILABLE", "No verified fit for this run.", "build_run_id", run_id
        )
    if kind != "bundle":
        return _csv(run, kind, fit)
    return _bundle(run, run_id, evidence)


def _bundle(run: dict, run_id: str, evidence: dict) -> bytes:
    fit = evidence["fit"]
    files = {
        "input.json": canonical_json_bytes(run["request"]),
        "plan.json": canonical_json_bytes(run["resolved_plan"]),
        "axes.json": canonical_json_bytes({k: run[k] for k in ("quote_axis", "parameter_axis")}),
        "diagnostics.json": canonical_json_bytes(run["diagnostics"]),
        "fit.json": canonical_json_bytes(evidence),
        "quotes.csv": _csv(run, "quotes", fit),
        "nodes.csv": _csv(run, "nodes", fit),
    }
    if fit["status"] != "UNAVAILABLE":
        files["fit.csv"] = _csv(run, "fit", fit)
    manifest = {
        "schema_version": 1,
        "purpose": "REVIEW_ONLY",
        "run_id": run_id,
        **{
            k: run[k]
            for k in (
                "draft_id",
                "draft_revision",
                "draft_fingerprint",
                "created_at",
                "finished_at",
                "native_payload_hash",
                "dependency_manifest",
            )
        },
        "engine": run["resolved_plan"].get("engine"),
        "mode": run["request"]["mode"],
        "as_of_date": run["request"]["as_of_date"],
        "market_snapshot_id": run["request"]["market_snapshot_id"],
        "units": {
            "normalized_quote": "decimal rate or spread",
            "zero_decimal": "ACT/365F continuous",
            "one_day_forward_decimal": "ACT/365F continuous",
            "error_bp": "(model - market) x 10000",
        },
        "fit_status": fit["status"],
        "fit_reason": fit["reason"],
        "excluded": ["native archive", "dependency payloads", "fixing snapshots", "risk runs"],
        "sha256": {name: hashlib.sha256(data).hexdigest() for name, data in files.items()},
    }
    output = io.BytesIO()
    with ZipFile(output, "w") as archive:
        for name, data in {"manifest.json": canonical_json_bytes(manifest), **files}.items():
            archive.writestr(ZipInfo(name), data, compress_type=ZIP_DEFLATED)
    return output.getvalue()
