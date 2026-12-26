"""Check curve inputs and prepare exact quote edits without writing drafts or running DAL."""

import csv
from collections import Counter, defaultdict
from io import StringIO

from pydantic import ValidationError

from app.schemas.curve_authoring import (
    CSV_MAX_BYTES,
    CSV_MAX_ROWS,
    BumpPreviewRequest,
    ComponentCheck,
    CsvPreviewRequest,
    DraftChecks,
    DraftIdentity,
    DraftIssue,
    QuoteChange,
    QuotePreview,
)
from app.schemas.curve_lab import CurveDraftDocumentInputV2
from app.services.curve_lab_lifecycle import (
    CurveLabLifecycleError,
    _canonical_document,
    _resolve_build_dependencies,
    editable_document,
    get_draft,
)
from app.services.curve_lab_plan import resolved_declaration_order
from app.services.quote_canonicalization import (
    QuoteCanonicalizationError,
    apply_exact_decimal_bump,
    canonicalize_quote,
)
from app.services.store import StoreProtocol

_COLUMNS = (
    "draft_id",
    "revision",
    "instrument_id",
    "instrument_type",
    "maturity_date",
    "input_convention",
    "input_lexeme",
    "included",
)


def check_draft(store: StoreProtocol, request: CurveDraftDocumentInputV2) -> DraftChecks:
    document = _canonical_document(request)
    components = [d["component_key"] for d in document["declarations"]]
    issues: list[DraftIssue] = []
    included: dict[str, list[int]] = defaultdict(list)
    excluded: Counter[str] = Counter()
    nodes: dict[tuple[str, str], list[int]] = defaultdict(list)
    for index, row in enumerate(document["instruments"]):
        key = row["terms"].get("component_key", components[0])
        if not row["included"]:
            excluded[key] += 1
            continue
        included[key].append(index)
        nodes[key, row["maturity_date"]].append(index)

    # DAL may accept repeated maturities in some modes. Flag the ambiguity
    # without silently removing a quote or disallowing those calibrations.
    for (key, maturity), indexes in nodes.items():
        if len(indexes) > 1:
            issues.append(
                DraftIssue(
                    severity="WARNING",
                    code="SHARED_MATURITY",
                    field="maturity_date",
                    message=f"{key} has {len(indexes)} quotes at {maturity}. Repricing may be unavailable.",
                    instrument_indexes=tuple(indexes),
                )
            )
    try:
        resolved_declaration_order(document)
    except ValueError as exc:
        issues.append(
            DraftIssue(
                severity="ERROR",
                code="INVALID_COMPONENT_ORDER",
                field="declarations",
                message=str(exc),
            )
        )
    dependencies = document["dependency_version_ids"]
    if dependencies:
        _, _, error = _resolve_build_dependencies(store, list(dependencies), "")
        if error is not None:
            issues.append(
                DraftIssue(
                    severity="ERROR",
                    code=error["code"],
                    field=error["field"],
                    message=f"{error['message']} ({error['value']})",
                )
            )
    dates = Counter(key for key, _ in nodes)
    return DraftChecks(
        can_build=not any(issue.severity == "ERROR" for issue in issues),
        components=tuple(
            ComponentCheck(
                component_key=key,
                included=len(included[key]),
                excluded=excluded[key],
                distinct_maturities=dates[key],
            )
            for key in dict.fromkeys([*components, *excluded])
        ),
        dependencies=len(dependencies),
        issues=tuple(issues),
    )


def _snapshot(store: StoreProtocol, draft_id: str, identity: DraftIdentity) -> dict:
    draft = get_draft(store, draft_id)
    if (draft["revision"], draft["fingerprint"]) != (identity.revision, identity.fingerprint):
        raise CurveLabLifecycleError(
            409,
            "DRAFT_REVISION_CONFLICT",
            "The saved draft changed. Reload it and download a new template.",
            "revision",
            identity.revision,
            resource_id=draft_id,
        )
    return draft


def _csv_row(draft: dict, row: dict) -> dict[str, str]:
    return {
        "draft_id": draft["id"],
        "revision": str(draft["revision"]),
        "instrument_id": row["instrument_id"],
        "instrument_type": row["instrument_type"],
        "maturity_date": row["maturity_date"],
        "input_convention": row["canonical_raw_unit"],
        "input_lexeme": row["raw_quote"],
        "included": str(row["included"]).lower(),
    }


def quote_template(store: StoreProtocol, draft_id: str, identity: DraftIdentity) -> str:
    draft = _snapshot(store, draft_id, identity)
    output = StringIO(newline="")
    writer = csv.DictWriter(output, fieldnames=_COLUMNS)
    writer.writeheader()
    writer.writerows(_csv_row(draft, row) for row in draft["document"]["instruments"])
    return output.getvalue()


def _csv_error(message: str) -> CurveLabLifecycleError:
    return CurveLabLifecycleError(422, "INVALID_QUOTE_CSV", message, "csv_text")


def _csv_rows(text: str) -> list[tuple[int, dict[str, str]]]:
    if len(text.encode("utf-8")) > CSV_MAX_BYTES:
        raise _csv_error("CSV exceeds 2 MiB.")
    reader = csv.reader(StringIO(text.removeprefix("\ufeff"), newline=""), strict=True)
    try:
        if next(reader, None) != list(_COLUMNS):
            raise _csv_error("Use the exact header and column order from Download CSV.")
        rows = []
        for cells in reader:
            if not cells:
                continue
            if len(rows) >= CSV_MAX_ROWS:
                raise _csv_error(f"CSV must contain at most {CSV_MAX_ROWS} data rows.")
            if len(cells) != len(_COLUMNS):
                raise _csv_error(f"Line {reader.line_num} must contain {len(_COLUMNS)} columns.")
            rows.append((reader.line_num, dict(zip(_COLUMNS, cells, strict=True))))
    except csv.Error as exc:
        raise _csv_error(f"Malformed CSV at line {reader.line_num}.") from exc
    if not rows:
        raise _csv_error("CSV contains no data rows.")
    return rows


def _bump_row(draft: dict, instruments: dict[str, dict], request: BumpPreviewRequest) -> dict:
    item = instruments.get(request.instrument_id)
    if item is None:
        raise CurveLabLifecycleError(
            422,
            "UNKNOWN_INSTRUMENT",
            "Unknown instrument ID.",
            "instrument_id",
            request.instrument_id,
        )
    bump = item["exact_risk_raw_bump"]
    if request.direction == "DOWN":
        bump = bump[1:] if bump.startswith("-") else "-" + bump
    return {
        **_csv_row(draft, item),
        "input_lexeme": apply_exact_decimal_bump(item["raw_quote"], bump),
    }


def _change(
    draft: dict, line: int, row: dict[str, str], item: dict | None, duplicate: bool
) -> QuoteChange:
    fields = {
        "line": line,
        **{
            key: row[key]
            for key in (
                "instrument_id",
                "instrument_type",
                "maturity_date",
                "input_convention",
                "input_lexeme",
            )
        },
        "included": {"true": True, "false": False}.get(row["included"].lower()),
        "old_quote": item["raw_quote"] if item else None,
        "old_included": item["included"] if item else None,
        "canonical_raw_unit": item["canonical_raw_unit"] if item else None,
    }

    def reject(code: str, message: str) -> QuoteChange:
        return QuoteChange(**fields, status="ERROR", error=code, message=message)

    if row["draft_id"] != draft["id"] or row["revision"] != str(draft["revision"]):
        return reject("STALE_TEMPLATE", "Draft ID or revision differs. Download the current CSV.")
    if item is None:
        return reject("UNKNOWN_INSTRUMENT", "Unknown instrument ID. Keep IDs as text.")
    if duplicate:
        return reject("DUPLICATE_INSTRUMENT", "Instrument occurs more than once in this CSV.")
    if any(row[key] != item[key] for key in ("instrument_type", "maturity_date")):
        return reject("TERMS_MISMATCH", "Instrument type and maturity must match the saved draft.")
    if fields["included"] is None:
        return reject("INVALID_INCLUSION", "Included must be true or false.")
    try:
        quote = canonicalize_quote(
            item["instrument_type"], row["input_lexeme"], row["input_convention"]
        )
    except QuoteCanonicalizationError as exc:
        return reject(exc.code, exc.message)
    changed = item["raw_quote"] != quote.raw_quote or item["included"] != fields["included"]
    return QuoteChange(
        **fields, status="CHANGED" if changed else "UNCHANGED", raw_quote=quote.raw_quote
    )


def preview_quotes(
    store: StoreProtocol, draft_id: str, request: CsvPreviewRequest | BumpPreviewRequest
) -> QuotePreview:
    draft = _snapshot(store, draft_id, request)
    doc = draft["document"]
    by_id = {item["instrument_id"]: item for item in doc["instruments"]}
    inputs = (
        _csv_rows(request.csv_text)
        if isinstance(request, CsvPreviewRequest)
        else [(1, _bump_row(draft, by_id, request))]
    )
    counts = Counter(row["instrument_id"] for _, row in inputs)
    rows = tuple(
        _change(draft, line, row, by_id.get(row["instrument_id"]), counts[row["instrument_id"]] > 1)
        for line, row in inputs
    )
    changes = {r.instrument_id: r for r in rows if r.status == "CHANGED"}
    invalid = [r for r in rows if r.status == "ERROR"]
    unchanged = by_id.keys() - changes.keys() - {r.instrument_id for r in invalid}
    summary = {
        "draft_id": draft_id,
        "revision": request.revision,
        "fingerprint": request.fingerprint,
        "rows": rows,
        "changed_count": len(changes),
        "unchanged_count": len(unchanged),
        "error_count": len(invalid),
    }
    if invalid:
        return QuotePreview(**summary)
    authored = editable_document(doc)
    candidate = {
        **authored,
        "instruments": [
            {**item, "raw_quote": change.raw_quote, "included": change.included}
            if (change := changes.get(item["instrument_id"])) is not None
            else item
            for item in authored["instruments"]
        ],
    }
    try:
        document = CurveDraftDocumentInputV2.model_validate(candidate)
    except ValidationError as exc:
        error = exc.errors()[0]
        issue = DraftIssue(
            severity="ERROR",
            code="DRAFT_TOPOLOGY_INVALID",
            field=error.get("ctx", {}).get("field", "document"),
            message=error["msg"],
        )
        return QuotePreview(
            **summary,
            checks=DraftChecks(
                can_build=False,
                components=(),
                dependencies=len(doc["dependency_version_ids"]),
                issues=(issue,),
            ),
        )
    checks = check_draft(store, document)
    return QuotePreview(**summary, checks=checks, document=document if checks.can_build else None)
