"""Read-only exposure previews. All rates in the wire contract are decimal."""

from datetime import date
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field

from app.schemas import ModelDefinition, ProductDefinition, Trade

Id = Annotated[str, Field(pattern=r"^[a-f0-9]{32}$")]
Rate = Annotated[float, Field(ge=0, le=1, strict=True)]


class _Contract(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False, frozen=True)


class NettingSet(_Contract):
    portfolio_id: Id
    trade_ids: Annotated[tuple[Id, ...], Field(min_length=1, max_length=50)]


class ExposureSnapshot(_Contract):
    portfolio_id: Id
    portfolio_name: str
    counterparty: str
    trades: tuple[Trade, ...]
    products: tuple[ProductDefinition, ...]
    models: tuple[ModelDefinition, ...]
    fingerprint: str


class XvaPreviewRequest(_Contract):
    selection: NettingSet | None
    netting_set: Annotated[str, Field(min_length=1, max_length=100, pattern=r"\S")]
    as_of: date
    currency: Annotated[str, Field(pattern=r"^[A-Z]{3}$")]
    counterparty_hazard: Rate
    own_hazard: Rate
    counterparty_recovery: Rate
    own_recovery: Rate
    discount_rate: Annotated[float, Field(ge=-0.2, le=1, strict=True)]
    funding_spread: Rate
    collateral_threshold: Annotated[float, Field(ge=0, le=1e15, strict=True)] | None
    csv_text: Annotated[str, Field(min_length=1, max_length=2097152)]


class Adjustments(_Contract):
    cva: float
    dva: float
    funding_cost: float
    total: float


class ExposurePoint(Adjustments):
    horizon: date
    discount_factor: float
    counterparty_pd: float
    own_pd: float
    gross_positive: float
    net_positive: float
    positive: float
    negative: float
    pfe95: float


class XvaPreview(_Contract):
    schema_version: Literal[1] = 1
    source: Literal["SYNTHETIC", "PORTFOLIO_SCENARIOS"]
    snapshot: ExposureSnapshot | None
    request_hash: str
    scenario_count: int
    profile: tuple[ExposurePoint, ...]
    totals: Adjustments
    method: Literal["ENDPOINT_UNILATERAL_V1"] = "ENDPOINT_UNILATERAL_V1"
