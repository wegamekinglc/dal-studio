# Curve Lab

Curve Lab is DAL Studio's visual workflow for constructing, publishing, importing,
pricing against, and measuring first-order risk on versioned rate-curve
artifacts. The browser drives the same typed C++ and Python surfaces used by the
backend; Advanced JSON is an escape hatch, not a separate execution path.

This guide describes the supported current state. For local service setup, see
the [web application guide](../README.md). For installed native entry
points, see the [public API guide](https://github.com/wegamekinglc/Derivatives-Algorithms-Lib/blob/master/docs/public-api.md). Curve construction and
Jacobian methodology remain in
[yield_curve.md](https://github.com/wegamekinglc/Derivatives-Algorithms-Lib/blob/master/docs/methodology/yield_curve.md) and
[yield_curve_jacobian.md](https://github.com/wegamekinglc/Derivatives-Algorithms-Lib/blob/master/docs/methodology/yield_curve_jacobian.md).

## Supported surface

Curve Lab accepts exactly seven rate-instrument families:

| Family       | Quote coordinate | Canonical raw unit | Exact raw risk bump | Normalized bump |
|--------------|------------------|--------------------|---------------------|-----------------|
| `DEPOSIT`    | `RATE`           | `DECIMAL`          | `0.0001`            | `0.0001`        |
| `FRA`        | `RATE`           | `DECIMAL`          | `0.0001`            | `0.0001`        |
| `FUTURE`     | `PRICE`          | `PRICE_POINTS`     | `-0.01`             | `0.0001`        |
| `OIS`        | `RATE`           | `DECIMAL`          | `0.0001`            | `0.0001`        |
| `IRS`        | `RATE`           | `DECIMAL`          | `0.0001`            | `0.0001`        |
| `BASIS_SWAP` | `SPREAD`         | `DECIMAL`          | `0.0001`            | `0.0001`        |
| `XCCY`       | `SPREAD`         | `DECIMAL`          | `0.0001`            | `0.0001`        |

Rate and spread input may use decimal or percent conventions. Futures use
price points. The quote-canonicalization endpoint receives the exact input
lexeme as a string and returns the family-specific canonical `raw_quote`; it
does not persist a draft. Clients copy that returned value into the selected
instrument instead of reproducing the conversion logic. For example:

```http
POST /api/curve-lab/quote-canonicalizations
Content-Type: application/json

{
  "instrument_type": "FUTURE",
  "input_lexeme": "95.25",
  "input_convention": "PRICE_POINTS"
}
```

Exact display projection is an additive, stateless endpoint. Its closed request
contains only an instrument family, a canonical plain-decimal string, a
family-compatible display convention, and an integer scale from 0 through 12:

```http
POST /api/curve-lab/quote-renderings
Content-Type: application/json

{
  "instrument_type": "IRS",
  "canonical_raw_quote": "0.04",
  "display_convention": "PERCENT",
  "display_scale": 6
}
```

The closed response is string-valued:

```json
{
  "rendered_quote": "4.000000"
}
```

The backend converts and rounds with `Decimal` and round-half-to-even; clients
do not parse the financial string through binary floating point. For canonical
`0.04` displayed as `PERCENT`, scales `0`, `1`, and `12` produce `4`, `4.0`,
and `4.000000000000`. At scale `1`, positive ties `0.0405` and `0.0415`
produce `4.0` and `4.2`; the corresponding negative ties produce `-4.0` and
`-4.2`. Canonical zero renders without a negative sign, and Future
`95.8225 / PRICE_POINTS / 12` renders as `95.822500000000`.

A family/convention mismatch, a scale outside `0..12`, or non-canonical stored
bytes returns structured `422` details such as
`QUOTE_DISPLAY_CONVENTION_MISMATCH`, `QUOTE_DISPLAY_SCALE_INVALID`, or
`QUOTE_PERSISTED_BYTES_NOT_CANONICAL`. Closed-schema and type failures use
`REQUEST_VALIDATION_FAILED`. The endpoint has no store, gateway, queue, draft,
or audit dependency and does not change any existing durable schema.

For the same selected instrument, authoring `4` as `PERCENT` and `0.04` as
`DECIMAL` therefore persists the same `raw_quote`. The two forms have the same
financial document and fingerprint, build and risk quote axes, and replay
result.

The four supported build topologies are closed contracts:

| Mode          | Declaration topology                                                             |
|---------------|----------------------------------------------------------------------------------|
| `SINGLE`      | Exactly one discount component                                                   |
| `MULTI_CURVE` | One-currency discount and projection components; no basis component              |
| `STAGED_XCCY` | Domestic and foreign components plus exactly one basis component, staged         |
| `JOINT_XCCY`  | Domestic and foreign components plus exactly one basis component, solved jointly |

Component roles are `DISCOUNT`, `PROJECTION`, and `BASIS`. Supported native
parameter coordinates are `PIECEWISE_CONSTANT_FWD`,
`PIECEWISE_LINEAR_FWD`, `ZERO_RATE`, and `LOG_DISCOUNT`.

Curve Lab V2 does not add gamma, vega, CS01, binary trade ingestion, approval
workflow, implicit "latest" version resolution, or Excel projection of its
private persistence bridge. Risk requests contain an explicit typed trade list;
they do not reference DAL Studio portfolio IDs.

## Browser workflow

The **Curve Lab** screen has four tabs:

1. **Build** — choose the topology, declare components, add typed instruments
   and version dependencies, then create or save a draft.
2. **Runs** — start an immutable build snapshot, poll it to `SUCCEEDED`,
   `FAILED`, or `TIMED_OUT`, and inspect node-level discount factors,
   continuously compounded ACT/365F zero rates, and one-day forwards.
3. **Pricing & Risk** — price typed trades against a published version and
   request PV, DV01, key-rate DV01, and optional diagnostic matrices.
4. **Versions** — publish a successful, non-stale run; clone a version to a new
   draft; import or export native JSON and runtime metadata; or archive a
   version.

A draft starts at revision 1. Updating it requires the current revision as a
quoted integer in the `If-Match` header, for example `If-Match: "1"`. A
successful update increments the revision, changes the
fingerprint when financial content changes, marks any earlier run stale, and
requires a rebuild before publishing. Concurrent or stale writes return
`409 Conflict`; the UI never silently merges financial documents.

The visual controls and Advanced JSON edit the same version-2 draft document.
Validation rejects extra fields, invalid topology, missing component ownership,
duplicate identities, and unsupported instrument terms before native work is
admitted.

Changing an instrument's **Family** in the visual editor reconstructs that
instrument as a legal template for the selected family. The editor replaces
the currency or currency pair, raw quote, and complete terms object rather than
carrying terms from the previous family. Rate-family templates start from
`0.04`, futures from `95.8225`, and basis/XCCY templates from `0.001`; XCCY
also selects a currency pair and supplies its required notionals and FX terms.
These values are authoring defaults only. The server remains the authority for
quote canonicalization and draft validation.

Quote authoring targets one explicitly selected workspace instrument. A
successful response atomically replaces only that instrument's `raw_quote`.
The input lexeme and convention are local authoring inputs; only the returned
canonical quote crosses into the draft.

Every canonicalization submission receives a monotonic generation, and a newer
same-target request may start while an older one is still in flight. Only the
latest generation with the same family, target token, and draft epoch may
update the durable quote, canonical output, displayed error, or
**Canonicalizing…** state. An older success, failure, or cancellation is
ignored. Changing the target, its family, its draft data, or the authoring input
also invalidates the pending response.

Display rendering uses a separate latest-request-wins generation. Display
convention, scale, rendered string, and rendering error are presentation-only
state: none is passed to the workspace, stored in the draft, included in its
fingerprint, build/risk axes, or replay identity, or used to mark an admitted
build stale.

For build, import, and risk work, the browser retains and displays the admitted
record and ID before polling begins. Polling has no fixed client-side total
timeout: each returned state is displayed until the server reports
`SUCCEEDED`, `FAILED`, or `TIMED_OUT`. If a transport error interrupts polling,
the current workspace session keeps the admitted ID and offers an explicit
resume action that polls that same build run, import job, or risk run. This
client recovery does not create a replacement job or imply recovery of
in-memory UI state after a page reload.

### Reconcile a USD discount curve

1. In **Build**, choose **Load USD example**. It starts a separate draft with
   three deposits and four OIS quotes for 2026-01-15. All seven quotes are
   synthetic. **Check inputs** shows seven included quotes. **Build & Validate**
   checks the inputs, saves the draft and runs DAL.
2. Open **Runs**. Check that all seven rows are within the 0.01 bp limit.
   **Exceptions only** filters the display. **Export fit CSV** downloads every
   included input from the selected run, with decimal market and model rates,
   the native residual, the signed error in bp, the tolerance and the run identity.
3. Choose **Pin as baseline**. In **Build**, pick **#4** (1Y OIS) from the
   quote selector and click **+1 bp**. Review the change from `0.035` to
   `0.0351`, choose **Apply to editor**, then **Build & Validate** again.
4. In **Runs**, choose **Zero rates**. With dal-python 2026.12.14, the market
   rate moved by +1 bp and the 2027-01-16 zero rate by approximately +0.974124 bp.
   Rates are compared in bp and discount factors in absolute units. The plot
   connects dated samples within one component. The table preserves every node
   and displays unavailable values as a dash.
5. **Open saved run** opens a read-only view, for example
   `/curves/build-runs/{runId}?base={baselineId}&view=zero`. A fresh **Runs**
   tab lists saved builds. **Show build history** also works from a run, and
   **Source run** opens the originating build of a published version. Existing
   JSON calibration links under `/curves/runs/{runId}` remain separate.

The archive and the repricing observations come from one native solve. For
**Multi-Curve**, the backend matches each native stage by component name.
Within each component it checks the native order against unique maturities,
instrument names, rates and residuals, then restores the input IDs and order.
Filter **Result component** to review one curve's fit and nodes. The reported error
is `(model_rate - market_rate) * 10000`. The acceptance test is
`abs(model_rate - market_rate) <= solver.fit_tolerance` in decimal rate units.
Archive validation and fit acceptance are distinct. Missing native diagnostics,
ambiguous mappings, builds before this feature and unsupported instrument sets
produce `UNAVAILABLE` with a reason. Loading history never starts a new solve.
Detailed repricing covers eligible USD discount and projection curves in single
and multi-curve builds using DEPOSIT, OIS and IRS. In **Staged XCCY** and
**Joint XCCY**, review local DEPOSIT, OIS and IRS instruments and the XCCY
basis spreads on their own components. Local rows use maturity order while
DAL keeps the basis spreads in input order. For joint runs, Studio also checks
the domestic, foreign and basis residual ranges and their values against the
combined native result. The native index is local to the component. The two
USD/EUR templates have three inputs each. Select the USD-EUR basis component
to isolate the spread. Missing or ambiguous evidence prevents a partial pass.

Comparison requires two successful runs of one draft. Instrument identities,
terms, input order, solver, dependencies and valuation context must agree.
The browser matches nodes by component, coordinate type, date and side.
A previous revision remains readable after editing the draft. Stale builds
cannot be published. A memory store loses all runs on server restart.

Use **Inspect quote** to review dates, source, raw and normalized values, and
the raw bump in the selected snapshot. **Terms and dependencies** lists the
contract terms and the build's dependency versions. The count of nodes on the
same date does not imply a pricing dependency. **Export quotes CSV** and
**Export nodes CSV** download the saved quote axis and unrounded node values
for all components, including run ID and draft fingerprint. Missing values are
empty. Use the editable draft template below for imports.

**Download review ZIP** works on successful builds. The package includes
`manifest.json`, the saved input and plan, axes, diagnostics, fit status and
the quotes and nodes CSV files. Verified fit rows also produce `fit.csv`.
The manifest records units, dependencies, the archive hash, per-file SHA-256
digests and the DAL version recorded at build time. Older runs may have no
recorded engine. Reading the package never fetches current draft edits. Native
archives, dependency payloads, fixing snapshots and risk runs are excluded.
Use the version export workflow for importing curves.

### Check and edit quotes

**Check inputs** accepts unsaved inputs. It checks the draft schema, component
order and dependency versions without saving or calibrating. It also reports
included quotes, excluded quotes and distinct maturities by component. A shared
maturity within one component triggers a warning with links to the affected
rows. No quotes are silently removed. A static pass cannot predict convergence.

1. Choose **Create draft** or save edits. **Download CSV** exports this saved
   revision. Preserve the header and column order, and keep IDs as text.

   ```csv
   draft_id,revision,instrument_id,instrument_type,maturity_date,input_convention,input_lexeme,included
   ```

2. Update `input_lexeme`, its compatible `input_convention`, or `included`
   (`true` or `false`). For example, change `DECIMAL,0.035,true` on the 1Y
   OIS to `PERCENT,3.51,true`. Omitted instruments retain their saved values.
   Use UTF-8 with an optional BOM, at most 2 MiB and 500 data rows.
3. Choose **Preview CSV**. Duplicate or unknown IDs, changed terms, incorrect
   units and stale revisions block the whole batch. Review old and new raw
   quotes, inclusion changes and any row issues. For a single quote, **+1 bp**
   and **−1 bp** use the same preview. The bump is in normalized rate units,
   so +1 bp on a futures rate reduces its quoted price by 0.01 points.
4. **Cancel preview** leaves the editor untouched. **Apply to editor** updates
   local inputs only. Save or build to persist the edits. On a revision
   conflict, preserve any local work before using **Reload saved** and
   downloading a fresh template. **Open latest draft** from a historical build
   opens `/curves?tab=build&draft={draftId}` at the current saved revision.

### Trace a key-rate DV01 to its quote

Publish a successful build and choose **Run pricing & risk** in **Pricing &
Risk**. When a trade-by-quote matrix is available, select a trade under
**Key-rate DV01 by quote** to inspect the signed PV changes, original quote
units, raw bumps, parallel DV01, key-rate sum and their difference. **View
quote** opens the original build with its matching quote highlighted. Imported
versions without a source build have no such link.

**Open saved risk** opens `/curves?tab=risk&version={versionId}&riskRun={riskRunId}`.
It checks the version and loads persisted results and matrices without submitting
another risk request.

## REST and OpenAPI

All Curve Lab endpoints are under `/api/curve-lab`:

| Resource                | Endpoints                                                                                            |
|-------------------------|------------------------------------------------------------------------------------------------------|
| Capabilities and quotes | `GET /capabilities`, `POST /quote-canonicalizations`, `POST /quote-renderings`                       |
| Drafts                  | `POST /drafts`, `GET /drafts/{id}`, `PUT /drafts/{id}`                                               |
| Input checks and edits  | `POST /draft-checks`, `GET /drafts/{id}/quotes.csv`, `POST /drafts/{id}/quote-previews`               |
| Build runs              | `POST /drafts/{id}/build-runs`, `GET /build-runs/{id}`                                               |
| History and repricing   | `GET /build-runs`, `GET /build-runs/{id}/fit`                                                        |
| Review files            | `GET /build-runs/{id}/exports/{kind}` for `quotes`, `nodes`, `fit` or `bundle`                         |
| Versions                | `POST /versions`, `GET /versions`, `GET /versions/{id}`, `POST /versions/{id}/archive`               |
| Version portability     | `POST /versions/{id}/clone`, `GET /versions/{id}/native-json`, `GET /versions/{id}/runtime-manifest` |
| Imports                 | `POST /import-jobs`, `GET /import-jobs/{id}`                                                         |
| Fixing snapshots        | `POST /fixing-snapshots`, `GET /fixing-snapshots/{id}`                                               |
| Pricing and risk        | `POST /risk-runs`, `GET /risk-runs/{id}`                                                             |
| Materialized matrices   | `GET /risk-runs/{id}/matrices/{matrix_id}`                                                           |

Send the editable draft document to `/draft-checks`. Supply `revision` and
`fingerprint` as query parameters for CSV download and in the body for quote
previews. For operation `CSV` include `csv_text`. For `BUMP` include
`instrument_id` and `direction` (`UP` or `DOWN`). Preview does not write a
revision. Persist the returned editable document with the usual conditional
PUT. The workspace sends the saved revision as an `If-Match` header on build
submission too. A stale revision returns 409 before the build is queued.

The build endpoint accepts an optional `Idempotency-Key` with the quoted
revision in `If-Match` and saved fingerprint in `X-Draft-Fingerprint`. Use
a fresh unique key for each intentional solve. After a lost admission response,
**Retry submission** reuses the same key and saved revision without repeating
the draft save. The browser holds this pending key until an edit, successful
submission or reload. Replaying the same key and identity returns the original
run, including its current state and stale flag, even after the draft changes.
Reusing a key for a different identity returns 409. Both stores guard the
draft revision at insert time and enforce a single run for that key using
the build primary key. No client key is required for legacy requests.

The build list accepts optional `draft_id`, `cursor` and `limit` (1–100, default
25). It orders summaries by creation time and ID, newest first. Pass
`next_cursor` back with the same filter until it is null. A cursor outside the
filter returns 422. The fit endpoint returns the stored run ID, draft
fingerprint, quote count and repricing evidence. It uses the existing build
diagnostics JSON, so no database migration is needed.

The live Swagger UI is served at `/docs`. The committed contract is
`backend/openapi/dal-studio.openapi.json`; regenerate it from
`backend` with:

```bash
uv run --no-sync python scripts/generate_openapi.py
```

Build, import, and risk submission returns `202 Accepted` and a persisted
`QUEUED` record. Construct the corresponding build-run, import-job, or risk-run
polling endpoint from the returned ID and poll until its state is terminal. A
new publication returns `201 Created` only after comparing the requested draft
revision, draft fingerprint, build run, dependency hashes, and idempotency key
in one transaction. An identical idempotent replay returns the existing
version with `200 OK`.

Validation failures use structured `422` details. Every numeric JSON value in
a Curve Lab request must be finite: non-finite tokens such as `NaN`,
`Infinity`, or an overflowing number such as `1e999` return
`REQUEST_VALIDATION_FAILED` before draft or audit persistence. Canonical
financial values remain strings and use their family-specific exact grammar.
Resource conflicts use `409`; shared queue exhaustion uses `429` with
`Retry-After` and does not persist a job. A job that exceeds its deadline ends
as `TIMED_OUT`. Errors retain a stable code, message, field, optional value and
resource ID, and structured details; clients should branch on the code rather
than parsing the message.

### Minimal single-curve draft

```json
{
  "schema_version": 2,
  "mode": "SINGLE",
  "as_of_date": "2026-01-15",
  "market_snapshot_id": "market-2026-01-15",
  "declarations": [
    {
      "component_key": "clab/v1/local/discount/USD/OIS",
      "role": "DISCOUNT",
      "currency": "USD",
      "parameterization": "PIECEWISE_CONSTANT_FWD"
    }
  ],
  "instruments": [
    {
      "instrument_type": "DEPOSIT",
      "trade_date": "2026-01-15",
      "start_date": "2026-01-16",
      "maturity_date": "2026-04-16",
      "currency_or_pair": "USD",
      "raw_quote": "0.04",
      "source": "MARKET",
      "observed_at": "2026-01-15T00:00:00Z",
      "included": true,
      "terms": {
        "index": "USD-SOFR"
      }
    }
  ],
  "dependency_version_ids": [],
  "solver": {
    "solve_mode": "EXACT",
    "parameterization": "PIECEWISE_CONSTANT_FWD"
  }
}
```

The response adds the draft ID, revision, fingerprint, state, stable instrument
and quote identities, canonical quote values, and exact risk bumps.

## Versions, archives, and portability

A successful build serializes the native result through `Storable_` JSON:

| Build shape      | REST `root_kind` | Native root                                                     |
|------------------|------------------|-----------------------------------------------------------------|
| Single component | `DISCOUNT_CURVE` | `DiscountCurve_`                                                |
| Multiple roots   | `CURVE_SET`      | `Bag_` containing named `DiscountCurve_` / `CurveBlock_` values |

`CURVE_SET` is the REST vocabulary; `Bag` is the native archive tag. Published
versions are immutable records containing the exact canonical native payload,
SHA-256 content hash, `JSON_MAX_DIGITS10_V1` numeric-format marker, provenance,
and `VERIFIED` validation state. Archiving changes visibility to `ARCHIVED`; it
does not delete bytes or rewrite lineage. Cloning creates a new draft and new
instrument identities.

Export returns the exact stored canonical JSON bytes. Export the runtime
manifest alongside them when the version will be imported for pricing or risk:
the native archive reconstructs curves, while the manifest restores Curve Lab
component keys, roles, parameter axes, mode, date, and market-snapshot context.

Import accepts raw JSON bytes, optional `Content-Encoding: gzip`, and an
optional `X-Curve-Lab-Runtime-Manifest` header. It performs bounded structural
preflight before calling the native reader, then reconstructs and reserializes
through DAL. A successful import publishes an immutable version with validation
state `IMPORT_RECONSTRUCTED`.

A malformed runtime-manifest header returns `422` before admission. A native
JSON structural-preflight rejection persists a failed import job and returns
`422` with its resource ID. Once preflight admits a payload, the endpoint
returns `202`; native reconstruction or runtime-manifest post-validation
failures then appear as a persisted `FAILED` job and must be observed by
polling.

The native allowlist accepts supported discount-curve roots and `Bag` /
`Bag_v1` collections only. Unknown tags, duplicate names, unsupported graphs,
non-finite numerics, malformed references, and trailing tokens are rejected.
The underscore-prefixed Python functions used for this bridge are integration
helpers, not a general public serialization API.

## Pricing, fixings, and risk

Create an immutable fixing snapshot before submitting a risk run. Each
observation is uniquely keyed by `(index_name, fixing_time)` and is either a
decimal rate or a positive domestic-per-foreign FX value. The response adds a
content hash used in every downstream provenance record.

Pricing planning enumerates all required historical rate and FX observations
before valuation. Each trade then returns a closed success or failure variant.
One trade's missing fixing or pricing error does not erase successful rows from
the same run. Successful rows retain PV, currency, normalized plan hash,
required fixing keys, and dependency component keys; failed rows retain their
structured error and missing-fixing set.

Risk measures have the following semantics:

- **PV** is the base valuation for each admitted trade.
- **DV01** is the PV difference after one parallel exact quote-coordinate bump
  and a full recalibration.
- **KEY_RATE_DV01** independently applies the exact bump to each quote and
  performs a full recalibration and repricing for every bucket.
- `key_rate_sum` is reported separately from
  `nonlinear_reconciliation = dv01 - key_rate_sum`; no equality is implied.
- If a required key-rate bump fails, the key-rate matrix is marked failed and
  values and aggregates are not published as if they were complete.

Optional matrix layers are self-describing:

| Layer                       | Mathematical name                          | Orientation       | Method and units                                                                                     |
|-----------------------------|--------------------------------------------|-------------------|------------------------------------------------------------------------------------------------------|
| `TRADE_TO_NODE`             | `trade_to_node_pv_gradient`                | trade × parameter | Native AAD after parity verification, otherwise central parameter bump; PV per native parameter unit |
| `CALIBRATION_JACOBIAN`      | `d_parameter_d_normalized_quote`           | parameter × quote | Central full recalibration; native parameter unit per decimal-rate quote unit                        |
| `COMPOSED_QUOTE_DIAGNOSTIC` | `trade_to_node_times_calibration_jacobian` | trade × quote     | Matrix composition; base-currency PV per decimal-rate quote unit                                     |
| Key-rate result             | independently recalibrated quote risk      | trade × quote     | Full recalibration at the exact family-specific quote bump                                           |

Every matrix response carries row and column axis references, dimensions,
availability and reason, method, unit and bump metadata, version and fixing
hashes, axis hashes, evaluation time, and base currency. Trade-to-node results
also expose per-trade method and AAD parity evidence.

Native `RateTradeNodeSensitivities` currently admits deposit trades only.
Other families return `TRADE_FAMILY_NOT_AAD_ENABLED`; Curve Lab uses the
declared central-parameter fallback where requested and records that method
rather than presenting it as AAD.

## Native C++ and Python

Include `<dal-public/src/curvepricing.hpp>` for the additive typed pricing
surface. Core definitions live in
`<dal/curve/ratecashflowpricing.hpp>`. The principal C++ entry points are:

- `BuildRateCashflowPlan` (trade plus valuation time)
- `PriceRateTrade` and `PriceRateTrades`
- `RateTradeNodeSensitivities`
- `CurvePricingFamilyRegistry`

The public types include `RateTradeDefinition_`, the seven family-specific
terms structs, `RatePricingMarket_`, `RateCashflowPlan_`,
`RatePricingTradeResult_`, and `RateTradeNodeSensitivityResult_`.

Python exports the corresponding enum, typed terms, trade, market, pricing, and
sensitivity types. Pricing and sensitivity calls are keyword-only and release
the GIL while native work runs:

```python
import dal

today = dal.Date_(2026, 1, 15)
maturity = dal.Date_(2027, 1, 15)
curve = dal.DiscountPWC_New("usd", "USD", [maturity], [0.04])
index = dal.RateIndexConvention_New(
    dal.PeriodLength_New("3M"),
    dal.DayBasis_New("ACT_365F"),
    dal.CollateralType_OIS(),
)
terms = dal.DepositTradeTerms_(
    notional=100.0,
    contract_rate=0.05,
    lend=True,
    index=index,
    discount_component_key="discount",
)
trade = dal.RateTradeDefinition_(
    instrument_id="deposit-1",
    instrument_type=dal.RateInstrumentType.DEPOSIT,
    trade_date=today,
    start_date=today,
    maturity_date=maturity,
    currency="USD",
    terms=terms,
)
market = dal.RatePricingMarket_(
    valuation_time=dal.DateTime_(today, 10, 30),
    result_currency="USD",
    curve_components={"discount": curve},
    fixings=dal.MarketFixingSnapshot_New({}),
)

priced = dal.PriceRateTrades(trades=[trade], market=market)
sensitivity = dal.RateTradeNodeSensitivities(
    trade=trade,
    market=market,
    component_key="discount",
)
```

`Storable_` additionally exposes read-only `name` and `type` properties.
`YieldCurve_` / `CurveBlock_` and `Bag_` bindings support the Curve Lab native
object hierarchy. `_StorableToJson`, `_StorableFromJson`, `_BagNew`, and
`_BagContents` are deliberately private web-integration helpers; application
code should use version export/import unless it owns the native compatibility
contract.

## Limits and admission

Build, import, and risk work share one process-local queue with 2 workers and
100 waiting slots. A job has a 15-minute soft deadline checked between native
calls. The risk estimator rejects work before queue admission when any bound is
exceeded:

| Dimension           | Limit      |
|---------------------|------------|
| Trades              | 1,000      |
| Native parameters   | 500        |
| Quotes              | 500        |
| Price evaluations   | 100,000    |
| Calibration solves  | 1,002      |
| AAD recordings      | 1,000      |
| Estimated wall time | 900,000 ms |

Archive import bounds are 10 MiB on the wire, 50 MiB expanded, depth 64,
500,000 values, 10,000 objects, 50,000 references, 1 MiB per string,
250,000 numeric-array items, and 1 KiB per numeric token.

## Persistence, restart, and rollback

The default SQL store persists drafts, build and import runs, versions, audit
events, fixing snapshots, risk runs, and matrix blobs. SQLite uses write-ahead
logging, foreign-key enforcement, and immediate transactions for publication;
PostgreSQL uses row locks. Terminal runs and published versions survive a
backend restart.

Queued or running build, import, and risk rows cannot resume after process
loss. Startup reconciles each to `FAILED` with `SERVER_RESTARTED`, or to
`TIMED_OUT` when its stored deadline has already elapsed. With
`DAL_STUDIO_STORE=memory`, all Curve Lab records disappear on restart.

The V2 schema is additive to the pre-existing `/api/calibrations` workflow.
Existing calibration records and public curve APIs keep their compatibility
contract. To apply migrations explicitly:

```bash
cd backend
uv run alembic upgrade head
```

Before database rollback, stop the backend and take a database backup. The
Curve Lab migration chain starts after revision `c2d8f43a9e71`; downgrading to
that revision drops Curve Lab tables and columns, including published
versions, run history, matrices, and fixing snapshots:

```bash
cd backend
uv run alembic downgrade c2d8f43a9e71
```

Use a restored backup to recover that data. Rolling application code back
without a schema downgrade does not itself delete Curve Lab data, but the
target application's migration compatibility must be validated against a copy
of the database before production rollback.

## Operational checks

Run the checks appropriate to the changed layer. Native build and binding
checks live in the DAL repository:
https://github.com/wegamekinglc/Derivatives-Algorithms-Lib — run
`build_linux.sh` and `ctest` from a DAL checkout, and see `dal-python/tests`
there for the binding tests.

```bash
# Backend
cd backend
uv run --no-sync ruff check app tests scripts
uv run --no-sync pytest -q
uv run --no-sync python scripts/generate_openapi.py

# Frontend
cd ../frontend
npm test
npm run build
DAL_PLAYWRIGHT_TEST_BACKEND=1 npm run test:e2e
```

After generating the API contract, verify
`backend/openapi/dal-studio.openapi.json` is unchanged unless the REST
surface intentionally changed. The canned-DAL Playwright mode retains the real
FastAPI routers and Vite frontend but is a test fixture, not a production
fallback.
