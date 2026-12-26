"""One netting set. Scenarios contain full signed position MTMs in one currency."""

import csv
import math
import re
from datetime import date
from io import StringIO
from statistics import fmean

from app.schemas import Portfolio, Trade
from app.schemas.xva import (
    Adjustments,
    ExposurePoint,
    ExposureSnapshot,
    NettingSet,
    XvaPreview,
    XvaPreviewRequest,
)
from app.services.canonical_json import canonical_json_hash
from app.services.store import ConflictError, StoreProtocol

_HEADER = ["snapshot", "as_of", "currency", "date", "scenario", "trade_id", "mtm"]


def _selected_trades(store: StoreProtocol, selection: NettingSet) -> tuple[Portfolio, list[Trade]]:
    ids = set(selection.trade_ids)
    book = store.get_portfolio(selection.portfolio_id)
    if len(ids) != len(selection.trade_ids) or not ids.issubset(book.trade_ids):
        raise ValueError("Select distinct members of this portfolio.")
    trades = [store.get_trade(key) for key in sorted(ids)]
    counterparties = {t.counterparty.strip() for t in trades}
    if len(counterparties) != 1 or "" in counterparties:
        raise ValueError(
            "The netting set must have one named counterparty. Check the selected trades."
        )
    return book, trades


def snapshot(store: StoreProtocol, selection: NettingSet) -> ExposureSnapshot:
    book, trades = _selected_trades(store, selection)
    products = [store.get_product(key) for key in sorted({t.product_id for t in trades})]
    models = [store.get_model(key) for key in sorted({t.model_id for t in trades})]
    data = {
        "portfolio_id": book.id,
        "portfolio_name": book.name,
        "counterparty": trades[0].counterparty.strip(),
        "trades": [t.model_dump(mode="json") for t in trades],
        "products": [p.model_dump(mode="json") for p in products],
        "models": [m.model_dump(mode="json") for m in models],
    }
    return ExposureSnapshot(**data, fingerprint=canonical_json_hash(data))


type _Scenarios = dict[str, dict[str, float]]
type _Paths = dict[date, _Scenarios]


def _horizon(day: str, as_of: date, line: int) -> date:
    try:
        horizon = date.fromisoformat(day)
    except ValueError as exc:
        raise ValueError(f"Line {line} requires an ISO date.") from exc
    if day != horizon.isoformat() or not 0 < (horizon - as_of).days <= 36525:
        raise ValueError(f"Line {line} needs a future YYYY-MM-DD date within 100 years.")
    return horizon


def _mtm(value: str, line: int) -> float:
    if (
        not re.fullmatch(r"[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?", value)
        or abs(float(value)) > 1e15
    ):
        raise ValueError(
            f"Line {line} needs a finite signed position MTM of at most 1e15 in absolute value."
        )
    return float(value)


def _add_scenario(
    paths: _Paths,
    row: list[str],
    line: int,
    request: XvaPreviewRequest,
    fingerprint: str,
    expected: set[str],
) -> None:
    if line > 20001:
        raise ValueError("Use at most 20,000 data rows.")
    if len(row) != len(_HEADER):
        raise ValueError(f"Line {line} must have seven columns.")
    identity, as_of, currency, day, scenario, trade_id, value = row
    if identity != fingerprint:
        raise ConflictError(
            f"Line {line} does not match this trade snapshot. Refresh the template and regenerate the MTMs."
        )
    if (as_of, currency) != (request.as_of.isoformat(), request.currency):
        raise ValueError(f"Line {line} has a different valuation date or currency.")
    horizon = _horizon(day, request.as_of, line)
    if trade_id not in expected or not re.fullmatch(r"[A-Za-z0-9_.:-]{1,64}", scenario):
        raise ValueError(f"Line {line} has an unknown trade or invalid scenario ID.")
    cell = paths.setdefault(horizon, {}).setdefault(scenario, {})
    if trade_id in cell:
        raise ValueError(f"Duplicate trade on line {line} for the same scenario and date.")
    cell[trade_id] = _mtm(value, line)


def _validate_grid(paths: _Paths, expected: set[str]) -> None:
    if not paths or len(paths) > 366:
        raise ValueError("Supply 1–366 future observation dates.")
    scenarios = next(iter(paths.values())).keys()
    for day, by_scenario in paths.items():
        if by_scenario.keys() != scenarios:
            raise ValueError(f"Scenario IDs differ on {day}. Use the same paths on all dates.")
        for path, values in by_scenario.items():
            missing = expected - values.keys()
            if missing:
                raise ValueError(
                    f"Missing trade {min(missing)} on {day}, scenario {path}. Supply explicit zero MTMs after expiry."
                )


def _paths(request: XvaPreviewRequest, source: ExposureSnapshot | None) -> _Paths:
    if source is None:
        expected, fingerprint = {"LONG", "HEDGE"}, "DEMO"
    else:
        expected, fingerprint = {t.id for t in source.trades}, source.fingerprint
    if len(request.csv_text.encode("utf-8")) > 2097152:
        raise ValueError("Scenario file exceeds 2 MiB.")
    reader = csv.reader(StringIO(request.csv_text.removeprefix("\ufeff"), newline=""), strict=True)
    paths: _Paths = {}
    try:
        if next(reader, None) != _HEADER:
            raise ValueError("Use the exact scenario CSV header from the template.")
        for row in reader:
            if not row:
                continue
            _add_scenario(paths, row, reader.line_num, request, fingerprint, expected)
    except csv.Error as exc:
        raise ValueError(f"Malformed CSV near line {reader.line_num}.") from exc
    _validate_grid(paths, expected)
    return paths


def _gross_positive(scenarios: _Scenarios) -> float:
    return fmean(math.fsum(max(v, 0) for v in row.values()) for row in scenarios.values())


def _exposure(scenarios: _Scenarios, threshold: float | None) -> dict[str, float]:
    # Net pathwise before taking either positive or negative parts. A symmetric
    # instantaneous cash margin agreement leaves at most the threshold on each side.
    net = [math.fsum(row.values()) for row in scenarios.values()]
    unsecured = net if threshold is None else [max(-threshold, min(threshold, v)) for v in net]
    positives = sorted(max(v, 0) for v in unsecured)
    positive = fmean(positives)
    negative = fmean(min(v, 0) for v in unsecured)
    pfe = positives[(95 * len(positives) - 1) // 100]
    return {
        "gross_positive": _gross_positive(scenarios),
        "net_positive": fmean(max(v, 0) for v in net),
        "positive": positive,
        "negative": negative,
        "pfe95": pfe,
    }


def calculate(request: XvaPreviewRequest, source: ExposureSnapshot | None) -> XvaPreview:
    paths = _paths(request, source)
    profile = []
    previous = 0.0
    for horizon, scenarios in sorted(paths.items()):
        t = (horizon - request.as_of).days / 365
        dt = t - previous
        df = math.exp(-request.discount_rate * t)
        cpd = math.exp(-request.counterparty_hazard * previous) * -math.expm1(
            -request.counterparty_hazard * dt
        )
        opd = math.exp(-request.own_hazard * previous) * -math.expm1(-request.own_hazard * dt)
        exposure = _exposure(scenarios, request.collateral_threshold)
        positive, negative = exposure["positive"], exposure["negative"]
        cva = -df * (1 - request.counterparty_recovery) * positive * cpd
        dva = -df * (1 - request.own_recovery) * negative * opd
        funding = -df * positive * request.funding_spread * dt
        profile.append(
            ExposurePoint(
                horizon=horizon,
                discount_factor=df,
                counterparty_pd=cpd,
                own_pd=opd,
                **exposure,
                cva=cva,
                dva=dva,
                funding_cost=funding,
                total=math.fsum((cva, dva, funding)),
            )
        )
        previous = t
    totals = Adjustments(
        **{k: math.fsum(getattr(point, k) for point in profile) for k in Adjustments.model_fields}
    )
    return XvaPreview(
        source="PORTFOLIO_SCENARIOS" if source else "SYNTHETIC",
        snapshot=source,
        request_hash=canonical_json_hash(request.model_dump(mode="json")),
        scenario_count=len(next(iter(paths.values()))),
        profile=tuple(profile),
        totals=totals,
    )
