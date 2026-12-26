"""Turn same-solve component diagnostics into durable, input-ordered evidence."""

import math
from collections.abc import Mapping, Sequence
from typing import Any

from app.schemas.curve_lab import CurveFitEvidence, CurveFitRow
from app.services.curve_lab_plan import resolved_declaration_order
from app.services.instrument_order import native_instrument_name

_FAMILIES = {"DEPOSIT": "DEPOSIT", "OIS": "OIS_SWAP", "IRS": "SWAP", "XCCY": "XCCY_SWAP"}


def unavailable_fit(reason: str) -> CurveFitEvidence:
    return CurveFitEvidence(status="UNAVAILABLE", reason=reason)


def single_curve_fit(
    document: Mapping[str, Any],
    instruments: Sequence[Mapping[str, Any]],
    diagnostics: Any,
) -> CurveFitEvidence:
    """Only admit a provable bijection. A missing optional diagnostic must not spoil an archive."""
    return _component_fit(
        document["declarations"][0],
        instruments,
        diagnostics,
        float(document["solver"]["fit_tolerance"]),
    )


def multi_curve_fit(document: Mapping[str, Any], diagnostics: Any) -> CurveFitEvidence:
    """Match stages by native curve name, never by stage index or market rate."""
    if diagnostics is None:
        return unavailable_fit("NO_NATIVE_DIAGNOSTICS")
    declarations = document["declarations"]
    grouped: dict[str, list[Mapping[str, Any]]] = {d["component_key"]: [] for d in declarations}
    for item in document["instruments"]:
        if item["included"]:
            key = item["terms"].get("component_key", declarations[0]["component_key"])
            grouped[key].append(item)
    try:
        stages = list(diagnostics)
        by_name = {str(stage.curve_name): stage for stage in stages}
        if len(stages) != len(by_name) or by_name.keys() != grouped.keys():
            return unavailable_fit("NATIVE_MAPPING_MISMATCH")
    except (AttributeError, TypeError, ValueError, RuntimeError):
        return unavailable_fit("INVALID_NATIVE_DIAGNOSTICS")
    tolerance = float(document["solver"]["fit_tolerance"])
    parts = []
    for declaration in declarations:
        key = declaration["component_key"]
        part = _component_fit(declaration, grouped[key], by_name[key], tolerance)
        if part.status == "UNAVAILABLE":
            return part
        parts.append(part)
    # MULTI_CURVE quote_axis groups by declaration, then by original input order.
    return _summary(
        tuple(row for part in parts for row in part.rows),
        tolerance,
        any(part.used_approximate_fit for part in parts),
    )


def _summary(
    rows: tuple[CurveFitRow, ...], tolerance: float, approximate: bool
) -> CurveFitEvidence:
    passed = sum(row.passed for row in rows)
    return CurveFitEvidence(
        status="PASS" if passed == len(rows) else "OUT_OF_TOLERANCE",
        used_approximate_fit=approximate,
        passed_count=passed,
        tolerance_bp=tolerance * 10_000,
        max_abs_error_bp=max(abs(row.error_bp) for row in rows),
        rows=rows,
    )


def _component_fit(
    declaration: Mapping[str, Any],
    instruments: Sequence[Mapping[str, Any]],
    diagnostics: Any,
    tolerance: float,
    *,
    xccy: bool = False,
) -> CurveFitEvidence:
    basis = xccy and declaration["role"] == "BASIS"
    if (
        (not xccy and declaration["currency"] != "USD")
        or (not basis and declaration["role"] not in {"DISCOUNT", "PROJECTION"})
        or any(
            item["instrument_type"] not in _FAMILIES or (item["instrument_type"] == "XCCY") != basis
            for item in instruments
        )
    ):
        return unavailable_fit("UNSUPPORTED_INSTRUMENTS")
    if diagnostics is None:
        return unavailable_fit("NO_NATIVE_DIAGNOSTICS")
    if not instruments or len({r["maturity_date"] for r in instruments}) != len(instruments):
        return unavailable_fit("AMBIGUOUS_MATURITY")

    # DAL keeps XCCY spreads in declaration order. Local instruments are
    # ordered by maturity, start and name. Unique maturities suffice here.
    ordered = instruments if basis else sorted(instruments, key=lambda item: item["maturity_date"])
    try:
        names = list(diagnostics.instrument_names)
        market = list(diagnostics.market_rates)
        models = list(diagnostics.model_rates)
        residuals = list(diagnostics.residuals)
        by_id = {}
        for index, (item, name, rate, model, residual) in enumerate(
            zip(ordered, names, market, models, residuals, strict=True)
        ):
            family = item["instrument_type"]
            error = model - rate
            if (
                str(name) != native_instrument_name(_FAMILIES[family])
                or rate != float(item["normalized_quote"])
                or not math.isclose(error, residual, rel_tol=1e-12, abs_tol=1e-15)
                or item["instrument_id"] in by_id
            ):
                return unavailable_fit("NATIVE_MAPPING_MISMATCH")
            by_id[item["instrument_id"]] = CurveFitRow(
                instrument_id=item["instrument_id"],
                component_key=declaration["component_key"],
                native_index=index,
                instrument_type=family,
                maturity_date=item["maturity_date"],
                market_rate=item["normalized_quote"],
                model_rate=model,
                native_residual=residual,
                error_bp=error * 10_000,
                passed=abs(error) <= tolerance,
            )
        rows = tuple(by_id[item["instrument_id"]] for item in instruments)
        return _summary(rows, tolerance, diagnostics.used_approximate_fit)
    except (AttributeError, KeyError, TypeError, ValueError, ArithmeticError, RuntimeError):
        return unavailable_fit("INVALID_NATIVE_DIAGNOSTICS")


def xccy_fit(document: Mapping[str, Any], local: Sequence[Any], native: Any) -> CurveFitEvidence:
    """Validate the three sources of same-solve diagnostics against the saved quote axis."""
    if native is None:
        return unavailable_fit("NO_NATIVE_DIAGNOSTICS")
    try:
        ordered = resolved_declaration_order(document)
        basis = ordered[-1]["component_key"]
        joint = document["mode"] == "JOINT_XCCY"
        if joint:
            local = [*native.domestic_diagnostics, *native.foreign_diagnostics]
            spreads = native.xccy_diagnostics
        else:
            spreads = native.diagnostics
        by_key = {str(stage.curve_name): stage for stage in local}
        if len(by_key) != len(local) or set(by_key) != {d["component_key"] for d in ordered[:-1]}:
            return unavailable_fit("NATIVE_MAPPING_MISMATCH")
        by_key[basis] = spreads
        grouped: dict[str, list[Mapping[str, Any]]] = {key: [] for key in by_key}
        for row in document["instruments"]:
            if row["included"]:
                key = row["terms"].get(
                    "component_key", document["declarations"][0]["component_key"]
                )
                grouped[key].append(row)
        tolerance = float(document["solver"]["fit_tolerance"])
        rows = []
        approximate = bool(native.used_approximate_fit) if joint else False
        for declaration in ordered:
            key = declaration["component_key"]
            part = _component_fit(declaration, grouped[key], by_key[key], tolerance, xccy=True)
            if part.status == "UNAVAILABLE":
                return part
            rows.extend(part.rows)
            approximate |= bool(part.used_approximate_fit)
        if joint:
            # Verify each block and offset independently of equal cross-currency rates.
            offset = 0
            domestic = grouped[basis][0]["currency_or_pair"].replace("/", "-").split("-")[0]
            for declaration, block in zip(ordered, native.residual_ranges, strict=True):
                key = declaration["component_key"]
                group = (
                    "xccy"
                    if key == basis
                    else ("domestic" if declaration["currency"] == domestic else "foreign")
                )
                if (
                    block.name != f"{group}:{key}"
                    or block.offset != offset
                    or block.size != len(grouped[key])
                ):
                    return unavailable_fit("NATIVE_MAPPING_MISMATCH")
                offset += block.size
            for field in ("market_rates", "model_rates", "residuals"):
                if list(getattr(native, field)) != [
                    value for d in ordered for value in getattr(by_key[d["component_key"]], field)
                ]:
                    return unavailable_fit("NATIVE_MAPPING_MISMATCH")
        return _summary(tuple(rows), tolerance, approximate)
    except (
        AttributeError,
        KeyError,
        TypeError,
        ValueError,
        ArithmeticError,
        RuntimeError,
        IndexError,
    ):
        return unavailable_fit("INVALID_NATIVE_DIAGNOSTICS")
