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


type _Record = Mapping[str, Any]
type _Quotes = dict[str, list[_Record]]


def _group_quotes(document: _Record) -> _Quotes:
    declarations = document["declarations"]
    grouped: dict[str, list[Mapping[str, Any]]] = {d["component_key"]: [] for d in declarations}
    for item in document["instruments"]:
        if item["included"]:
            key = item["terms"].get("component_key", declarations[0]["component_key"])
            grouped[key].append(item)
    return grouped


def multi_curve_fit(document: Mapping[str, Any], diagnostics: Any) -> CurveFitEvidence:
    """Match stages by native curve name, never by stage index or market rate."""
    if diagnostics is None:
        return unavailable_fit("NO_NATIVE_DIAGNOSTICS")
    grouped = _group_quotes(document)
    try:
        stages = list(diagnostics)
        by_name = {str(stage.curve_name): stage for stage in stages}
        if len(stages) != len(by_name) or by_name.keys() != grouped.keys():
            return unavailable_fit("NATIVE_MAPPING_MISMATCH")
    except (AttributeError, TypeError, ValueError, RuntimeError):
        return unavailable_fit("INVALID_NATIVE_DIAGNOSTICS")
    # MULTI_CURVE quote_axis follows declaration order, then original input order.
    return _assemble_fit(
        document["declarations"], grouped, by_name, float(document["solver"]["fit_tolerance"])
    )


def _assemble_fit(
    declarations: Sequence[_Record],
    grouped: _Quotes,
    stages: Mapping[str, Any],
    tolerance: float,
    *,
    xccy: bool = False,
    approximate: bool = False,
) -> CurveFitEvidence:
    rows = []
    for declaration in declarations:
        key = declaration["component_key"]
        part = _component_fit(declaration, grouped[key], stages[key], tolerance, xccy=xccy)
        if part.status == "UNAVAILABLE":
            return part
        rows.extend(part.rows)
        approximate |= bool(part.used_approximate_fit)
    return _summary(tuple(rows), tolerance, approximate)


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


def _supported(
    declaration: _Record, instruments: Sequence[_Record], xccy: bool, basis: bool
) -> bool:
    if not xccy and declaration["currency"] != "USD":
        return False
    if not basis and declaration["role"] not in {"DISCOUNT", "PROJECTION"}:
        return False
    allowed = {"XCCY"} if basis else _FAMILIES.keys() - {"XCCY"}
    return all(item["instrument_type"] in allowed for item in instruments)


def _distinct_maturities(instruments: Sequence[_Record]) -> bool:
    return bool(instruments) and len({r["maturity_date"] for r in instruments}) == len(instruments)


def _component_fit(
    declaration: Mapping[str, Any],
    instruments: Sequence[Mapping[str, Any]],
    diagnostics: Any,
    tolerance: float,
    *,
    xccy: bool = False,
) -> CurveFitEvidence:
    basis = xccy and declaration["role"] == "BASIS"
    if not _supported(declaration, instruments, xccy, basis):
        return unavailable_fit("UNSUPPORTED_INSTRUMENTS")
    if diagnostics is None:
        return unavailable_fit("NO_NATIVE_DIAGNOSTICS")
    if not _distinct_maturities(instruments):
        return unavailable_fit("AMBIGUOUS_MATURITY")

    # DAL keeps XCCY spreads in declaration order. Local instruments are
    # ordered by maturity, start and name. Unique maturities suffice here.
    ordered = instruments if basis else sorted(instruments, key=lambda item: item["maturity_date"])
    return _ordered_fit(ordered, instruments, diagnostics, declaration["component_key"], tolerance)


def _ordered_fit(
    ordered: Sequence[_Record],
    instruments: Sequence[_Record],
    diagnostics: Any,
    component_key: str,
    tolerance: float,
) -> CurveFitEvidence:
    try:
        by_id = _matched_rows(ordered, diagnostics, component_key, tolerance)
        if by_id is None:
            return unavailable_fit("NATIVE_MAPPING_MISMATCH")
        rows = tuple(by_id[item["instrument_id"]] for item in instruments)
        return _summary(rows, tolerance, diagnostics.used_approximate_fit)
    except (AttributeError, KeyError, TypeError, ValueError, ArithmeticError, RuntimeError):
        return unavailable_fit("INVALID_NATIVE_DIAGNOSTICS")


def _matched_rows(
    ordered: Sequence[_Record], diagnostics: Any, component_key: str, tolerance: float
) -> dict[str, CurveFitRow] | None:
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
            return None
        by_id[item["instrument_id"]] = CurveFitRow(
            instrument_id=item["instrument_id"],
            component_key=component_key,
            native_index=index,
            instrument_type=family,
            maturity_date=item["maturity_date"],
            market_rate=item["normalized_quote"],
            model_rate=model,
            native_residual=residual,
            error_bp=error * 10_000,
            passed=abs(error) <= tolerance,
        )
    return by_id


def xccy_fit(document: Mapping[str, Any], local: Sequence[Any], native: Any) -> CurveFitEvidence:
    """Validate the three sources of same-solve diagnostics against the saved quote axis."""
    if native is None:
        return unavailable_fit("NO_NATIVE_DIAGNOSTICS")
    try:
        ordered = resolved_declaration_order(document)
        joint = document["mode"] == "JOINT_XCCY"
        by_key = _xccy_stages(ordered, local, native, joint)
        if by_key is None:
            return unavailable_fit("NATIVE_MAPPING_MISMATCH")
        grouped = _group_quotes(document)
        fit = _assemble_fit(
            ordered,
            grouped,
            by_key,
            float(document["solver"]["fit_tolerance"]),
            xccy=True,
            approximate=joint and bool(native.used_approximate_fit),
        )
        if not joint or fit.status == "UNAVAILABLE":
            return fit
        return _verify_joint_fit(fit, ordered, native, grouped, by_key)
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


def _verify_joint_fit(
    fit: CurveFitEvidence,
    ordered: Sequence[_Record],
    native: Any,
    grouped: _Quotes,
    by_key: Mapping[str, Any],
) -> CurveFitEvidence:
    if not _ranges_match(ordered, native, grouped) or not _vectors_match(ordered, native, by_key):
        return unavailable_fit("NATIVE_MAPPING_MISMATCH")
    return fit


def _xccy_stages(
    ordered: Sequence[_Record], local: Sequence[Any], native: Any, joint: bool
) -> dict[str, Any] | None:
    if joint:
        local = [*native.domestic_diagnostics, *native.foreign_diagnostics]
        spreads = native.xccy_diagnostics
    else:
        spreads = native.diagnostics
    by_key = {str(stage.curve_name): stage for stage in local}
    if len(by_key) != len(local) or set(by_key) != {d["component_key"] for d in ordered[:-1]}:
        return None
    by_key[ordered[-1]["component_key"]] = spreads
    return by_key


def _ranges_match(ordered: Sequence[_Record], native: Any, grouped: _Quotes) -> bool:
    # Verify each block and offset independently of equal cross-currency rates.
    basis = ordered[-1]["component_key"]
    domestic = grouped[basis][0]["currency_or_pair"].replace("/", "-").split("-")[0]
    offset = 0
    for declaration, block in zip(ordered, native.residual_ranges, strict=True):
        key = declaration["component_key"]
        group = (
            "xccy"
            if key == basis
            else ("domestic" if declaration["currency"] == domestic else "foreign")
        )
        if (block.name, block.offset, block.size) != (f"{group}:{key}", offset, len(grouped[key])):
            return False
        offset += block.size
    return True


def _vectors_match(ordered: Sequence[_Record], native: Any, stages: Mapping[str, Any]) -> bool:
    for field in ("market_rates", "model_rates", "residuals"):
        if list(getattr(native, field)) != [
            value for d in ordered for value in getattr(stages[d["component_key"]], field)
        ]:
            return False
    return True
