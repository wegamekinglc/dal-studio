# Portfolio xVA scenarios

Use **Portfolios → xVA scenarios** for a synthetic two-position example. To
review a book, choose **Open** and then **xVA for selected book**. The preview
aggregates future market values provided by the user. It does not generate
paths, call DAL for future revaluation, update current PV or write valuation
history. Results are illustrative and depend on the supplied inputs.

## Review a netting set

1. Select up to 50 trades under one agreement with the same named counterparty.
   Choose **Freeze selected trades** to obtain the trade, Product Builder event
   rows and model definitions. Confirm that the trades may be netted and use
   a consistent reporting currency and valuation date. A shared counterparty
   alone does not establish a legal netting agreement.
2. Enter a set name, valuation date and reporting currency. Replace the
   illustrative annual rates and recoveries. The UI uses percentages and
   the HTTP request uses decimal rates. A blank margin threshold means
   uncollateralized. Zero models full immediate two-way cash collateral.
3. Choose **Download template**. Keep the snapshot identifier, trade IDs,
   valuation date and currency. Replace the date placeholder with a future
   ISO date and provide the signed market value at that date for each position.
   Apply quantity, notional and currency conversion upstream. Keep the value
   undiscounted to the current valuation date. Replicate the rows for each
   scenario and date. Explicitly provide zeros for positions that have expired.
4. Choose **Load CSV** and **Calculate xVA**. Inspect exposure before and after
   netting and collateral. Expand **Frozen trades, products and models** to
   trace the selected positions back to the instrument definitions.
5. **Export inputs & results** saves the request, including the original CSV,
   the snapshot, profile, signed adjustments and calculation method in JSON.
   Keep this file private if it contains portfolio data. The browser clears
   previous results upon editing. Refreshing the page discards unsaved inputs.

### File contract

Use UTF-8, at most 2 MiB, 20,000 data rows and 366 future dates within 100
years. Each date must have exactly the same scenario IDs. Each scenario must
contain exactly one row per selected trade. Use 1–64 letters, numbers, dots,
underscores, colons or hyphens for scenario IDs. Each MTM must be finite,
at most 10¹⁵ in absolute value, with no thousands separators.

The following small input works in the synthetic example. The reserved DEMO
identifier cannot be used for a saved portfolio.

```csv
snapshot,as_of,currency,date,scenario,trade_id,mtm
DEMO,2026-01-15,USD,2027-01-15,A,LONG,120
DEMO,2026-01-15,USD,2027-01-15,A,HEDGE,-20
DEMO,2026-01-15,USD,2027-01-15,B,LONG,10
DEMO,2026-01-15,USD,2027-01-15,B,HEDGE,-50
```

Net outcomes are +100 and −40. With no collateral the mean positive exposure
is 50, the signed mean negative exposure is −20 and the 95th percentile is 100.
A symmetric threshold of 30 leaves +30 and −30, reducing these means to +15 and
−15. With a zero threshold both are zero.

## Method and limits

The method identifier is `ENDPOINT_UNILATERAL_V1`. Time is ACT/365F from the
supplied valuation date, including the first interval from time zero. Each
scenario has equal weight. Let V be the sum of signed MTMs within the selected
netting set on one path at one horizon. With threshold H, residual exposure is
U = min(H, max(−H, V)). Without collateral U = V.

- Gross EE+ averages the sum of positive positions. Net EE+ averages max(V, 0).
- EE+ and EE− average max(U, 0) and min(U, 0) respectively. These are
  date-specific exposures. PFE 95% takes the nearest-rank 95th percentile of
  max(U, 0) across scenarios, counting zeros. A few sample paths are useful for
  arithmetic checks only. See the [BIS exposure definitions](https://www.bis.org/committees/bcbs/basel-framework/standard/cre/50/inforce/2019-12-15/published/2024-07-05).
- For each interval (s, t], the discount factor is exp(−r t). The marginal
  probability of default is exp(−λ s) − exp(−λ t) for each party. The preview
  uses the right endpoint for exposure and discounting. This follows the
  discrete unilateral approach described in [Jon Gregory's xVA reading](https://cvacentral.com/wp-content/uploads/2014/05/xVA-Pre-Course-Reading.pdf#page=20).
- CVA is the negative sum of discounted EE+ times counterparty loss given
  default and counterparty marginal default probability. DVA adds the
  discounted magnitude of EE− times own loss and own marginal default
  probability. Loss given default equals one minus recovery.
- The funding estimate subtracts discounted EE+ times the annual funding spread
  and interval length. The preview adds signed CVA, DVA and this one-sided
  funding estimate without rounding intermediate values.

The assumptions omit first-to-default interaction, wrong-way risk, initial
margin, delayed margin transfers, minimum transfer amounts, funding benefits
and market-dependent funding costs. There is no cross-set offset, automatic FX
conversion, calibration of credit curves or verification of supplied path MTMs.
The resulting adjustment is a scenario estimate, unsuitable for official
valuation or regulatory reporting.

## API and checks

`POST /api/xva/snapshots` accepts a portfolio ID and a list of distinct trade
IDs in `portfolio_id` and `trade_ids`. It returns a content fingerprint and the
selected definitions. `POST /api/xva/previews` takes that same selection or
`null` for the synthetic case, assumptions and CSV text. Both are read-only.
A changed position, product or model invalidates the earlier fingerprint and
returns 409. Regenerate the path values against a new snapshot. Invalid
grids return 422 with a validation message.

See `backend/tests/test_xva.py` for hand-calculated checks and
`frontend/tests/e2e/review.spec.ts` for browser coverage.
