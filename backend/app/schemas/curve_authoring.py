"""Read-only authoring contracts. Persisted V2 input remains unchanged."""

from typing import Annotated, Literal

from pydantic import Field

from app.schemas.curve_lab import CurveDraftDocumentInputV2, CurveLabWireModel

CSV_MAX_BYTES = 2 * 1024 * 1024
CSV_MAX_ROWS = 500


class DraftIssue(CurveLabWireModel, frozen=True):
    severity: Literal["ERROR", "WARNING"]
    code: str
    field: str
    message: str
    instrument_indexes: tuple[int, ...] = ()


class ComponentCheck(CurveLabWireModel, frozen=True):
    component_key: str
    included: int
    excluded: int
    distinct_maturities: int


class DraftChecks(CurveLabWireModel, frozen=True):
    can_build: bool
    components: tuple[ComponentCheck, ...]
    dependencies: int
    issues: tuple[DraftIssue, ...]


class DraftIdentity(CurveLabWireModel, frozen=True):
    revision: Annotated[int, Field(strict=True, ge=1)]
    fingerprint: Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]


class CsvPreviewRequest(DraftIdentity):
    operation: Literal["CSV"]
    csv_text: Annotated[str, Field(min_length=1, max_length=CSV_MAX_BYTES)]


class BumpPreviewRequest(DraftIdentity):
    operation: Literal["BUMP"]
    instrument_id: Annotated[str, Field(pattern=r"^[0-9a-f]{32}$")]
    direction: Literal["UP", "DOWN"]


class QuoteChange(CurveLabWireModel, frozen=True):
    line: int
    instrument_id: str
    instrument_type: str
    maturity_date: str
    input_convention: str
    input_lexeme: str
    included: bool | None = None
    old_included: bool | None = None
    old_quote: str | None = None
    raw_quote: str | None = None
    canonical_raw_unit: str | None = None
    status: Literal["CHANGED", "UNCHANGED", "ERROR"]
    error: str | None = None
    message: str | None = None


class QuotePreview(DraftIdentity):
    draft_id: str
    rows: tuple[QuoteChange, ...]
    changed_count: int
    unchanged_count: int
    error_count: int
    checks: DraftChecks | None = None
    document: CurveDraftDocumentInputV2 | None = None
